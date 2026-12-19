"""Comprehensive End-to-End Test Suite for All 6 Cafe Menus + Hami POS Bridge + Standalone Cloner."""

from __future__ import annotations

import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from typing import Any, Dict, Tuple

import httpx

REPO_ROOT = Path(__file__).resolve().parent.parent

SITE_EXPECTATIONS = {
    "ansoo": {"folder": "ansoo-menu", "mult": 1, "test_price": 2500000, "extra_page": "en.html"},
    "august": {"folder": "august-menu", "mult": 10000, "test_price": 145, "extra_page": "products.html"},
    "naya": {"folder": "naya-menu", "mult": 10000, "test_price": 160, "extra_page": "products.html"},
    "florence": {"folder": "florence-menu", "mult": 10, "test_price": 125000, "extra_page": None},
    "template": {"folder": "cafe-menu-template", "mult": 10, "test_price": 95000, "extra_page": None},
    "brioche": {"folder": "brioche-reference", "mult": 10, "test_price": 210000, "extra_page": "about.html"},
}


def find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def wait_for_server(base_url: str, timeout: float = 15.0) -> None:
    deadline = time.time() + timeout
    last_err = ""
    while time.time() < deadline:
        try:
            r = httpx.get(f"{base_url}/", timeout=2.0)
            if r.status_code == 200:
                return
            last_err = f"HTTP {r.status_code}"
        except Exception as exc:
            last_err = str(exc)
        time.sleep(0.25)
    raise RuntimeError(f"Server at {base_url} failed to start: {last_err}")


def start_uvicorn(cwd: Path, env_extra: Dict[str, str]) -> Tuple[subprocess.Popen, str]:
    port = find_free_port()
    env = os.environ.copy()
    env.update(env_extra)
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", "server.app:app", "--host", "127.0.0.1", "--port", str(port), "--log-level", "warning"],
        cwd=str(cwd),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
    )
    base_url = f"http://127.0.0.1:{port}"
    try:
        wait_for_server(base_url)
    except Exception:
        proc.terminate()
        out, _ = proc.communicate(timeout=5)
        raise RuntimeError(f"Uvicorn failed to boot in {cwd}:\n{out}")
    return proc, base_url


def login_admin(client: httpx.Client, cafe_id: str, pin: str = "1234") -> str:
    r = client.post(f"/api/sites/{cafe_id}/admin/login", json={"pin": pin})
    assert r.status_code == 200, f"Login failed for {cafe_id}: {r.status_code} {r.text}"
    data = r.json()
    assert data.get("ok") and data.get("token"), f"Expected ok+token for {cafe_id}, got {data}"
    return data["token"]


def run_unified_server_tests(tmp_root: Path) -> None:
    db_file = tmp_root / "unified_test.db"
    proc, base_url = start_uvicorn(
        REPO_ROOT,
        {
            "CAFE_DB_PATH": str(db_file),
            "PYTHONUTF8": "1",
        },
    )
    try:
        with httpx.Client(base_url=base_url, timeout=45.0) as client:
            # 1. Portal & Tool pages
            for p in ("/", "/kitchen.html", "/hami-simulator.html"):
                r = client.get(p)
                assert r.status_code == 200, f"GET {p} -> {r.status_code}"

            tokens: Dict[str, str] = {}

            # 2. Check all 6 sites storefront, public config, secret non-leakage, 401 checks & login
            for cid, meta in SITE_EXPECTATIONS.items():
                folder = meta["folder"]
                r_menu = client.get(f"/{folder}/index.html")
                assert r_menu.status_code == 200
                assert "__CAFE_SERVER_BOOT__" in r_menu.text
                for forbidden in ("hami_wh_", "apiKey", "password", "webhookSecret"):
                    assert forbidden not in r_menu.text, f"Secret key '{forbidden}' leaked into {cid} HTML!"

                if meta["extra_page"]:
                    r_ext = client.get(f"/{folder}/{meta['extra_page']}")
                    assert r_ext.status_code == 200, f"GET /{folder}/{meta['extra_page']} -> {r_ext.status_code}"

                r_adm = client.get(f"/{folder}/imadmin/")
                assert r_adm.status_code == 200

                r_pub = client.get(f"/api/sites/{cid}/config")
                assert r_pub.status_code == 200
                pub_json = r_pub.json()
                assert "hamiPublic" in pub_json
                assert "apiKey" not in json.dumps(pub_json)
                assert "webhookSecret" not in json.dumps(pub_json)

                # Unauthenticated checks MUST fail cleanly
                assert client.put(f"/api/sites/{cid}/config", json={"config": {}}).status_code == 401
                assert client.get(f"/api/sites/{cid}/hami/settings").status_code == 401
                assert client.post(f"/api/sites/{cid}/hami/sync/push-catalog").status_code == 401
                assert client.get(f"/api/sites/{cid}/orders").status_code == 401

                # Bad PIN rejected
                bad_login = client.post(f"/api/sites/{cid}/admin/login", json={"pin": "0000"})
                assert not bad_login.json().get("ok")

                # Good PIN succeeds
                tokens[cid] = login_admin(client, cid, "1234")

            print("[PASS] 1. All 6 sites HTTP/auth/secret isolation verified.")

            # 3. Test Connection, Push Catalog & Currency Price Multipliers for all 6 sites
            first_items: Dict[str, Dict[str, Any]] = {}
            for cid, meta in SITE_EXPECTATIONS.items():
                hdr = {"X-Admin-Token": tokens[cid]}

                rt = client.post(f"/api/sites/{cid}/hami/test", headers=hdr)
                assert rt.status_code == 200 and rt.json().get("ok"), f"Test failed on {cid}: {rt.text}"

                rp = client.post(f"/api/sites/{cid}/hami/sync/push-catalog", headers=hdr)
                assert rp.status_code == 200
                rp_data = rp.json()
                assert rp_data.get("ok") and rp_data["categoriesSynced"] > 0 and rp_data["productsSynced"] > 0, (
                    f"Push catalog failed on {cid}: {rp_data}"
                )

                # Verify Mock Hami populated
                ms = client.get(f"/api/mock-hami/{cid}/state").json()["state"]
                assert len(ms["categories"]) >= rp_data["categoriesSynced"]
                assert len(ms["products"]) >= rp_data["productsSynced"]

                # Pick a single-price product (or fallback to first variant) from synced catalog state
                ms_prods = ms["products"]
                chosen = None
                for mp in ms_prods:
                    if not mp.get("variantKey"):
                        chosen = mp
                        break
                if not chosen:
                    chosen = ms_prods[0]
                first_items[cid] = chosen

                # Update single price via admin config PUT -> check currency multiplier in Mock Hami
                cur_cfg = client.get(f"/api/sites/{cid}/config").json()["config"]
                if chosen.get("variantKey"):
                    same_item_vars = [
                        {
                            "label": p["name"].split("(", 1)[-1].rstrip(")") if "(" in p["name"] else p["variantKey"],
                            "price": meta["test_price"] if p["variantKey"] == chosen["variantKey"] else max(1, int(p["priceRial"] / meta["mult"])),
                        }
                        for p in ms_prods
                        if p["localId"] == chosen["localId"]
                    ]
                    cur_cfg["itemOverrides"][chosen["localId"]] = {"variants": same_item_vars}
                    expected_local_id = chosen["localId"]
                    expected_vk = chosen["variantKey"]
                else:
                    cur_cfg["itemOverrides"][chosen["localId"]] = {"price": meta["test_price"]}
                    expected_local_id = chosen["localId"]
                    expected_vk = ""

                rcfg = client.put(f"/api/sites/{cid}/config", headers=hdr, json={"config": cur_cfg})
                assert rcfg.status_code == 200 and rcfg.json().get("ok")

                ms2 = client.get(f"/api/mock-hami/{cid}/state").json()["state"]
                matched = [
                    p for p in ms2["products"]
                    if p["localId"] == expected_local_id and p["variantKey"] == expected_vk
                ]
                assert matched, f"Updated product {expected_local_id}:{expected_vk} missing in mock hami for {cid}"
                expected_rial = meta["test_price"] * meta["mult"]
                assert matched[0]["priceRial"] == expected_rial, (
                    f"{cid} multiplier mismatch: got {matched[0]['priceRial']}, expected {expected_rial}"
                )

            print("[PASS] 2. Push catalog & Rial/Toman multipliers verified across all 6 sites.")

            # 4. Product create, edit, bulk price update, availability=False, hide & category upsert on brioche
            bhdr = {"X-Admin-Token": tokens["brioche"]}
            b_cfg = client.get("/api/sites/brioche/config").json()["config"]
            b_cfg["customCategories"].append({"id": "c_hami_special", "name": "اسپشیال حامی"})
            b_cfg["customItems"].append({
                "id": "ci_hami_1",
                "categoryId": "c_hami_special",
                "name": "کمکس ویژه تست",
                "price": 185000,
                "available": True,
                "hidden": False,
                "hamiCode": "SKU-CHEMEX-99",
            })
            b_ms_init = client.get("/api/mock-hami/brioche/state").json()["state"]
            simple_items = [mp for mp in b_ms_init["products"] if not mp.get("variantKey") and mp["localId"] != first_items["brioche"]["localId"]][:3]
            for idx, sit in enumerate(simple_items):
                b_cfg["itemOverrides"][sit["localId"]] = {"price": 150000 + idx * 10000}

            r_bulk = client.put("/api/sites/brioche/config", headers=bhdr, json={"config": b_cfg})
            assert r_bulk.status_code == 200 and r_bulk.json()["syncSummary"]["categories"] >= 1
            b_ms = client.get("/api/mock-hami/brioche/state").json()["state"]
            assert any(c["name"] == "اسپشیال حامی" for c in b_ms["categories"])
            custom_mock = [p for p in b_ms["products"] if p["localId"] == "ci_hami_1"]
            assert custom_mock and custom_mock[0]["code"] == "SKU-CHEMEX-99" and custom_mock[0]["priceRial"] == 1850000

            b_logs = client.get("/api/sites/brioche/hami/logs", headers=bhdr).json()["logs"]
            assert any(lg["action"] == "bulk_update_prices" for lg in b_logs), "Expected bulk_update_prices log!"

            # Toggle custom item out of stock -> customer order MUST return 409
            b_cfg["customItems"][0]["available"] = False
            client.put("/api/sites/brioche/config", headers=bhdr, json={"config": b_cfg})
            r_oos = client.post(
                "/api/sites/brioche/orders",
                json={"orderType": "dine_in", "tableNumber": "3", "items": [{"id": "ci_hami_1", "name": "کمکس ویژه تست", "price": 185000, "qty": 1}]},
            )
            assert r_oos.status_code == 409, f"Expected 409 for out-of-stock item, got {r_oos.status_code}"

            print("[PASS] 3. Product CRUD, custom SKU, bulk prices, category sync & OOS guard verified.")

            # 5. Settings secret masking + VAT/Fees + Delivery order + Idempotency + Confirm & Reject
            client.put(
                "/api/sites/brioche/hami/settings",
                headers=bhdr,
                json={
                    "settings": {
                        "apiKey": "REDACTED",
                        "taxRatePercent": 10.0,
                        "packagingFee": 20000,
                        "deliveryFee": 50000,
                    }
                },
            )
            s_chk = client.get("/api/sites/brioche/hami/settings", headers=bhdr).json()["settings"]
            assert s_chk["apiKey"] == "****1234" and s_chk["hasApiKey"] is True
            # Updating unrelated setting without apiKey preserves secret
            client.put("/api/sites/brioche/hami/settings", headers=bhdr, json={"settings": {"branchId": "7"}})
            s_chk2 = client.get("/api/sites/brioche/hami/settings", headers=bhdr).json()["settings"]
            assert s_chk2["apiKey"] == "****1234" and s_chk2["branchId"] == "7"

            # Order creation with financials + idempotency
            ord_item = first_items["brioche"]
            ord_price = 210000
            ord_payload = {
                "id": "ord_e2e_fixed_1",
                "orderType": "delivery",
                "tableNumber": "پیک",
                "customerName": "پویا تستی",
                "customerPhone": "09121112233",
                "deliveryAddress": "تهران، خیابان ولیعصر",
                "items": [{"id": ord_item["localId"], "name": ord_item["name"], "price": ord_price, "qty": 2}],
            }
            r_o1 = client.post("/api/sites/brioche/orders", json=ord_payload)
            assert r_o1.status_code == 200
            o1 = r_o1.json()["order"]
            assert o1["subtotalPrice"] == 420000
            assert o1["taxAmount"] == 42000
            assert o1["packagingFee"] == 20000
            assert o1["deliveryFee"] == 50000
            assert o1["totalPrice"] == 532000
            assert o1["hamiInvoiceNumber"], "Expected Hami invoice number!"

            # Idempotent duplicate submit must NOT create a second Hami invoice
            inv_count_before = len(client.get("/api/mock-hami/brioche/state").json()["state"]["invoices"])
            r_o1_dup = client.post("/api/sites/brioche/orders", json=ord_payload)
            assert r_o1_dup.status_code == 200
            inv_count_after = len(client.get("/api/mock-hami/brioche/state").json()["state"]["invoices"])
            assert inv_count_before == inv_count_after

            # Confirm invoice from Admin -> verify Mock Hami invoice & customer club
            r_conf = client.post(f"/api/sites/brioche/orders/{o1['id']}/hami/confirm", headers=bhdr, json={"note": "تایید تست"})
            assert r_conf.status_code == 200 and r_conf.json()["ok"]
            assert r_conf.json()["order"]["hamiStatus"] == "confirmed"
            b_ms2 = client.get("/api/mock-hami/brioche/state").json()["state"]
            assert any(inv["localOrderId"] == o1["id"] and inv["status"] == "confirmed" for inv in b_ms2["invoices"])
            assert any(cu["phone"] == "09121112233" for cu in b_ms2["customers"])

            # Create 2nd order & reject from KDS
            r_o2 = client.post(
                "/api/sites/brioche/orders",
                json={
                    "orderType": "dine_in",
                    "tableNumber": "5",
                    "items": [{"id": ord_item["localId"], "name": ord_item["name"], "price": ord_price, "qty": 1}],
                },
            )
            o2 = r_o2.json()["order"]
            r_rej = client.post(
                f"/api/kds/orders/brioche/{o2['id']}/hami/reject",
                json={"reasonCode": "kitchen_busy", "reasonText": "بار شلوغ است"},
            )
            assert r_rej.status_code == 200 and r_rej.json()["ok"]
            assert r_rej.json()["order"]["hamiStatus"] == "rejected"
            assert r_rej.json()["order"]["status"] == "cancelled"

            print("[PASS] 4. Secret masking, order financials, idempotency, invoice confirm & reject verified.")

            # 6. Live HTTP Adapter mode (PascalCase + API key header) against /mock-hami/template
            thdr = {"X-Admin-Token": tokens["template"]}
            client.put(
                "/api/sites/template/hami/settings",
                headers=thdr,
                json={
                    "settings": {
                        "mode": "live",
                        "baseUrl": f"{base_url}/mock-hami/template",
                        "authType": "api_key_header",
                        "apiKey": "REDACTED",
                        "payloadStyle": "hami_pascal",
                    }
                },
            )
            assert client.post("/api/sites/template/hami/test", headers=thdr).json()["ok"]
            r_tord = client.post(
                "/api/sites/template/orders",
                json={
                    "tableNumber": "2",
                    "items": [{"id": first_items["template"]["localId"], "name": first_items["template"]["name"], "price": 95000, "qty": 1}],
                },
            )
            assert r_tord.status_code == 200 and r_tord.json()["order"]["hamiStatus"] == "pending_confirmation"
            t_logs = client.get("/api/sites/template/hami/logs", headers=thdr).json()["logs"]
            latest_inv_log = [lg for lg in t_logs if lg["action"] == "create_invoice"][0]
            assert "ExternalOrderId" in latest_inv_log["request"], "Expected PascalCase keys in Hami Live mode!"

            print("[PASS] 5. Live HTTP adapter with PascalCase payload verified.")

            # 7. Reverse Webhooks & Anti-Echo-Loop Verification on naya
            nhdr = {"X-Admin-Token": tokens["naya"]}
            naya_item = first_items["naya"]
            # Bad secret rejected
            r_bad_wh = client.post(
                "/api/sites/naya/hami/webhook",
                headers={"X-Hami-Secret": "REDACTED"},
                json={"event": "price.updated", "data": {}},
            )
            assert r_bad_wh.status_code == 401

            # Create order on naya so we can test simulator webhook confirm/reject
            r_no = client.post(
                "/api/sites/naya/orders",
                json={
                    "orderType": "takeaway",
                    "items": [{"id": naya_item["localId"], "name": naya_item["name"], "price": 160, "qty": 1}],
                },
            )
            naya_ord = r_no.json()["order"]
            naya_ms = client.get("/api/mock-hami/naya/state").json()["state"]
            naya_inv = [i for i in naya_ms["invoices"] if i["localOrderId"] == naya_ord["id"]][0]
            r_sim_conf2 = client.post(f"/api/mock-hami/naya/invoices/{naya_inv['hamiInvoiceId']}/confirm")
            assert r_sim_conf2.status_code == 200 and r_sim_conf2.json()["webhookResult"]["ok"]
            naya_ord_after = client.get(f"/api/sites/naya/orders/track?ids={naya_ord['id']}").json()["orders"][0]
            assert naya_ord_after["hamiStatus"] == "confirmed"

            # Reverse price update + stock out via webhook -> check no outbound echo loop
            outbound_before = len([lg for lg in client.get("/api/sites/naya/hami/logs", headers=nhdr).json()["logs"] if lg["direction"] == "outbound"])
            naya_prod = [p for p in naya_ms["products"] if p["localId"] == naya_item["localId"]][0]
            client.post("/api/mock-hami/naya/products/update-price", json={"hamiId": naya_prod["hamiId"], "priceRial": 2250000})
            client.post("/api/mock-hami/naya/products/toggle-stock", json={"hamiId": naya_prod["hamiId"], "available": False})
            time.sleep(0.2)
            outbound_after = len([lg for lg in client.get("/api/sites/naya/hami/logs", headers=nhdr).json()["logs"] if lg["direction"] == "outbound"])
            assert outbound_after == outbound_before, f"Echo loop detected! Outbound jumped {outbound_before} -> {outbound_after}"

            naya_cfg_after = client.get("/api/sites/naya/config").json()["config"]
            assert naya_cfg_after["itemOverrides"][naya_item["localId"]]["price"] == 225  # 2250000 / 10000
            assert naya_cfg_after["itemOverrides"][naya_item["localId"]]["available"] is False

            print("[PASS] 6. Reverse webhooks (confirm, price, stock) with zero echo loop verified.")

            # 8. Offline Queue + Retry Recovery on ansoo
            ahdr = {"X-Admin-Token": tokens["ansoo"]}
            client.post("/api/mock-hami/ansoo/offline", json={"offline": True})
            r_ao = client.post(
                "/api/sites/ansoo/orders",
                json={
                    "tableNumber": "8",
                    "items": [{"id": first_items["ansoo"]["localId"], "name": first_items["ansoo"]["name"], "price": 2500000, "qty": 1}],
                },
            )
            ao = r_ao.json()["order"]
            assert ao["hamiStatus"] == "queued", f"Expected queued when Hami offline, got {ao['hamiStatus']}"
            q_list = client.get("/api/sites/ansoo/hami/queue", headers=ahdr).json()["queue"]
            assert any(j["entityId"] == ao["id"] and j["status"] == "retrying" for j in q_list)

            # Recover back online & retry
            client.post("/api/mock-hami/ansoo/offline", json={"offline": False})
            r_ret = client.post("/api/sites/ansoo/hami/queue/retry", headers=ahdr, json={})
            assert r_ret.status_code == 200
            ao_after = client.get(f"/api/sites/ansoo/orders/track?ids={ao['id']}").json()["orders"][0]
            assert ao_after["hamiStatus"] == "pending_confirmation" and ao_after["hamiInvoiceNumber"]

            print("[PASS] 7. Offline outbox queue + retry recovery verified.")

    finally:
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()


def run_clone_site_tests(tmp_root: Path) -> None:
    clone_specs = [
        ("brioche", "کافه کلون بریوش", "7391"),
        ("naya", "کافه کلون نایا", "8420"),
    ]
    for cid, cafe_name, custom_pin in clone_specs:
        out_dir = tmp_root / f"clone_{cid}"
        cmd = [
            sys.executable,
            str(REPO_ROOT / "tools" / "clone-site.py"),
            "--site", cid,
            "--out", str(out_dir),
            "--cafe-name", cafe_name,
            "--domain", f"{cid}.example.ir",
            "--port", "8095",
            "--hami-mode", "mock",
            "--admin-pin", custom_pin,
            "--overwrite",
        ]
        res = subprocess.run(cmd, capture_output=True, text=True, check=True)
        assert out_dir.is_dir(), f"Clone output missing: {res.stdout}\n{res.stderr}"
        for expected_file in (".env", "hami-config.json", "Dockerfile", "docker-compose.yml", "nginx.conf.example", "cafe-hami.service", "start.bat", "start.sh", "DEPLOY.md"):
            assert (out_dir / expected_file).is_file(), f"Missing {expected_file} in {out_dir}"
        assert (out_dir / "public" / "naya-menu" / "assets" / "fonts" / "Vazir-Medium.ttf").is_file()

        clone_db = out_dir / "server" / "data" / "clone_test.db"
        proc, base_url = start_uvicorn(
            out_dir,
            {
                "CAFE_DB_PATH": str(clone_db),
                "PYTHONUTF8": "1",
            },
        )
        try:
            with httpx.Client(base_url=base_url, timeout=45.0) as client:
                for p in (
                    "/",
                    "/imadmin/",
                    "/kitchen.html",
                    "/hami-simulator.html",
                    "/shared-admin/admin-app.js",
                    "/shared-order/menu-order.js",
                    "/shared-images/espresso.jpg",
                    "/naya-menu/assets/fonts/Vazir-Medium.ttf",
                ):
                    r = client.get(p)
                    assert r.status_code == 200, f"Cloned {cid} GET {p} -> {r.status_code}"

                # Check custom cafe name seeded
                cfg = client.get(f"/api/sites/{cid}/config").json()["config"]
                assert cfg["info"].get("name") == cafe_name, f"Expected cafeName={cafe_name}, got {cfg['info']}"

                # Default PIN 1234 rejected, custom PIN accepted
                assert not client.post(f"/api/sites/{cid}/admin/login", json={"pin": "1234"}).json().get("ok")
                tok = login_admin(client, cid, custom_pin)

                # Order flows cleanly to standalone clone's Mock Hami POS
                client.post(f"/api/sites/{cid}/hami/sync/push-catalog", headers={"X-Admin-Token": tok})
                c_ms = client.get(f"/api/mock-hami/{cid}/state").json()["state"]
                it = c_ms["products"][0]
                ro = client.post(
                    f"/api/sites/{cid}/orders",
                    json={"tableNumber": "1", "items": [{"id": it["localId"], "name": it["name"], "price": max(1, int(it.get("priceRial") or 1000) // 10000), "qty": 1}]},
                )
                assert ro.status_code == 200 and ro.json()["order"]["hamiInvoiceNumber"]
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()

        print(f"[PASS] 8. Standalone clone build + live server verified for '{cid}'.")


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="cafe_hami_e2e_") as td:
        tmp_root = Path(td)
        run_unified_server_tests(tmp_root)
        run_clone_site_tests(tmp_root)
    print("\nALL E2E BACKEND + 6-SITE + STANDALONE CLONE TESTS PASSED!")


if __name__ == "__main__":
    main()
