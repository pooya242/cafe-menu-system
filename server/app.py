"""FastAPI application serving all cafe menus, imadmin panels, KDS, Mock Hami simulator, and Hami POS APIs."""

from __future__ import annotations

import asyncio
import json
import mimetypes
import os
import secrets
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, RedirectResponse, StreamingResponse

from . import db, hami_adapter, mock_hami, sync_engine
from .site_registry import (
    SITES,
    active_sites,
    get_merged_catalog,
    get_public_root,
    get_single_site_id,
    get_site_dir,
    normalize_digits,
    parse_price,
)

# Ensure proper Windows mimetypes for fonts/js/css/svg
mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")
mimetypes.add_type("image/svg+xml", ".svg")
mimetypes.add_type("font/woff2", ".woff2")
mimetypes.add_type("font/ttf", ".ttf")

_STOP_EVENT: Optional[asyncio.Event] = None
_WORKER_TASK: Optional[asyncio.Task] = None


@asynccontextmanager
async def lifespan(app: FastAPI):
    global _STOP_EVENT, _WORKER_TASK
    db.init_db()
    for cid in active_sites().keys():
        db.ensure_auth_initialized(cid)
        db.get_hami_settings(cid)
    loop = asyncio.get_running_loop()
    sync_engine.EVENT_HUB.bind_loop(loop)
    _STOP_EVENT = asyncio.Event()
    _WORKER_TASK = asyncio.create_task(sync_engine.background_worker(_STOP_EVENT))
    try:
        yield
    finally:
        if _STOP_EVENT:
            _STOP_EVENT.set()
        if _WORKER_TASK:
            _WORKER_TASK.cancel()
            try:
                await _WORKER_TASK
            except asyncio.CancelledError:
                pass
        db.close_connections()


app = FastAPI(title="Cafe Digital Menu & Hami POS Bridge", version="2.0.0", lifespan=lifespan)

_allowed_origins_raw = os.environ.get("ALLOWED_ORIGINS", "*").strip()
_allowed_origins = ["*"] if _allowed_origins_raw == "*" else [x.strip() for x in _allowed_origins_raw.split(",") if x.strip()]
app.add_middleware(
    CORSMiddleware,
    allow_origins=_allowed_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _validate_cafe_id(cafe_id: str) -> str:
    sites = active_sites()
    if cafe_id not in sites:
        raise HTTPException(status_code=404, detail=f"Site '{cafe_id}' not found or disabled")
    return cafe_id


def _require_admin(cafe_id: str, x_admin_token: Optional[str] = Header(default=None, alias="X-Admin-Token")) -> str:
    _validate_cafe_id(cafe_id)
    if not x_admin_token or not db.validate_session_token(cafe_id, x_admin_token):
        raise HTTPException(status_code=401, detail="نشست مدیریت معتبر نیست یا منقضی شده است.")
    return x_admin_token


def _require_kds_or_local(
    request: Request,
    x_admin_token: Optional[str] = Header(default=None, alias="X-Admin-Token"),
    x_kds_token: Optional[str] = Header(default=None, alias="X-Kds-Token"),
) -> None:
    kds_pin = os.environ.get("KDS_PIN", "").strip()
    if not kds_pin:
        return
    if x_admin_token and db.validate_any_admin_token(x_admin_token):
        return
    if x_kds_token and db.validate_any_admin_token(x_kds_token):
        return
    raise HTTPException(status_code=401, detail="دسترسی به نمایشگر آشپزخانه نیاز به احراز هویت دارد.")


# ========= Health & Sites =========


@app.get("/api/health")
async def api_health() -> Dict[str, Any]:
    db.init_db()
    return {
        "ok": True,
        "singleSiteId": get_single_site_id() or None,
        "sites": list(active_sites().keys()),
        "ts": db.now_iso(),
    }


@app.get("/api/sites")
async def api_sites() -> Dict[str, Any]:
    out = []
    for cid, meta in active_sites().items():
        cfg = db.get_site_config(cid)
        settings = db.get_hami_settings(cid)
        info = cfg.get("info") or {}
        out.append({
            "cafeId": cid,
            "folder": meta["folder"],
            "name": info.get("name") or meta["name"],
            "currency": info.get("currency") or meta["currency"],
            "siteToRialMultiplier": settings.get("siteToRialMultiplier", meta["siteToRialMultiplier"]),
            "hamiPublic": db.public_hami_config(settings),
        })
    return {"ok": True, "singleSiteId": get_single_site_id() or None, "sites": out}


# ========= Public Menu Config, SSE & Customer Orders =========


@app.get("/api/sites/{cafe_id}/config")
async def api_get_public_config(cafe_id: str) -> Dict[str, Any]:
    _validate_cafe_id(cafe_id)
    cfg = db.get_site_config(cafe_id)
    settings = db.get_hami_settings(cafe_id)
    return {
        "ok": True,
        "cafeId": cafe_id,
        "config": cfg,
        "hamiPublic": db.public_hami_config(settings),
    }


@app.get("/api/sites/{cafe_id}/events")
async def api_sse_events(cafe_id: str, request: Request):
    if cafe_id != "all":
        _validate_cafe_id(cafe_id)
    channel = "*" if cafe_id == "all" else cafe_id
    q = sync_engine.EVENT_HUB.subscribe(channel)

    async def gen():
        try:
            yield f"data: {json.dumps({'type': 'connected', 'cafeId': cafe_id})}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    evt = await asyncio.wait_for(q.get(), timeout=20.0)
                    yield f"data: {json.dumps(evt, ensure_ascii=False)}\n\n"
                except asyncio.TimeoutError:
                    yield ": keepalive\n\n"
        finally:
            sync_engine.EVENT_HUB.unsubscribe(channel, q)

    return StreamingResponse(gen(), media_type="text/event-stream", headers={"Cache-Control": "no-cache"})


def _build_order_record(cafe_id: str, body: Dict[str, Any], source: str) -> Dict[str, Any]:
    meta = SITES[cafe_id]
    cfg = db.get_site_config(cafe_id)
    settings = db.get_hami_settings(cafe_id)
    info = cfg.get("info") or {}
    merged = get_merged_catalog(cafe_id, cfg)

    raw_items = body.get("items") or []
    if not isinstance(raw_items, list) or not raw_items:
        raise HTTPException(status_code=400, detail="حداقل یک قلم محصول باید انتخاب شود.")

    # Resolve authoritative prices from merged catalog when matching item ID exists
    by_id = {it["id"]: it for it in merged["items"]}
    clean_items: List[Dict[str, Any]] = []
    for idx, it in enumerate(raw_items):
        if not isinstance(it, dict):
            continue
        iid = str(it.get("id") or f"item_{idx}")
        variant = str(it.get("variant") or "").strip()
        qty = max(1, int(it.get("qty") or 1))
        unit_price = parse_price(it.get("price", 0))

        base_id = iid.rsplit("_v", 1)[0] if "_v" in iid and iid.rsplit("_v", 1)[1].isdigit() else iid
        matched = by_id.get(iid) or by_id.get(base_id)
        if matched:
            if matched.get("available") is False:
                raise HTTPException(status_code=409, detail=f"محصول «{matched['name']}» در حال حاضر ناموجود است.")
            if variant and matched.get("variants"):
                for v in matched["variants"]:
                    if v.get("label") == variant and v.get("price"):
                        unit_price = parse_price(v["price"])
                        break
            elif matched.get("price") and not variant:
                unit_price = parse_price(matched["price"])

        clean_items.append({
            "id": iid,
            "name": str(it.get("name") or (matched["name"] if matched else "")).strip(),
            "variant": variant,
            "price": unit_price,
            "qty": qty,
            "subtotal": unit_price * qty,
        })

    if not clean_items:
        raise HTTPException(status_code=400, detail="اقلام سفارش نامعتبر است.")

    order_type = str(body.get("orderType") or "dine_in")
    if order_type not in ("dine_in", "takeaway", "delivery"):
        order_type = "dine_in"

    discount = parse_price(body.get("discountAmount", 0)) if source == "barista" else 0
    fin = hami_adapter.compute_order_financials(clean_items, settings, order_type=order_type, discount_amount=discount)

    order_id = str(body.get("id") or f"ord_{db.now_ms()}_{secrets.token_hex(3)}")
    existing = db.get_order(cafe_id, order_id)
    if existing:
        return existing

    seq = db.next_order_sequence(cafe_id)
    code = str(body.get("code") or f"{meta['prefix']}-{seq}").strip()
    now_t = db.now_iso()
    status = str(body.get("status") or "new")
    if source != "barista" or status not in ("new", "preparing", "ready", "served"):
        status = "new"

    table_num = normalize_digits(body.get("tableNumber") or "").strip()
    if not table_num:
        if order_type == "takeaway":
            table_num = "بیرون‌بر"
        elif order_type == "delivery":
            table_num = "پیک"

    return {
        "id": order_id,
        "code": code,
        "cafeId": cafe_id,
        "cafeName": str(body.get("cafeName") or info.get("name") or meta["name"]).strip(),
        "currency": str(body.get("currency") or info.get("currency") or meta["currency"]).strip(),
        "orderType": order_type,
        "tableNumber": table_num,
        "customerName": str(body.get("customerName") or "").strip(),
        "customerPhone": normalize_digits(body.get("customerPhone") or "").strip(),
        "deliveryAddress": str(body.get("deliveryAddress") or "").strip(),
        "notes": str(body.get("notes") or "").strip(),
        "paymentMethod": str(body.get("paymentMethod") or "unpaid") if source == "barista" else "unpaid",
        "paymentRefId": str(body.get("paymentRefId") or "").strip() if source == "barista" else "",
        "items": clean_items,
        "totalCount": fin["totalCount"],
        "subtotalPrice": fin["subtotalPrice"],
        "discountAmount": fin["discountAmount"],
        "taxAmount": fin["taxAmount"],
        "serviceCharge": fin["serviceCharge"],
        "packagingFee": fin["packagingFee"],
        "deliveryFee": fin["deliveryFee"],
        "totalPrice": fin["totalPrice"],
        "status": status,
        "source": source,
        "hamiInvoiceId": "",
        "hamiInvoiceNumber": "",
        "hamiStatus": "not_synced",
        "hamiRejectReason": "",
        "hamiConfirmedAt": "",
        "hamiRejectedAt": "",
        "hamiLastError": "",
        "createdAt": now_t,
        "updatedAt": now_t,
    }


def _redact_order_for_customer(ord_obj: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": ord_obj["id"],
        "code": ord_obj["code"],
        "cafeId": ord_obj["cafeId"],
        "cafeName": ord_obj.get("cafeName", ""),
        "currency": ord_obj.get("currency", "تومان"),
        "orderType": ord_obj.get("orderType", "dine_in"),
        "tableNumber": ord_obj.get("tableNumber", ""),
        "customerName": ord_obj.get("customerName", ""),
        "notes": ord_obj.get("notes", ""),
        "items": ord_obj.get("items", []),
        "totalCount": ord_obj.get("totalCount", 0),
        "subtotalPrice": ord_obj.get("subtotalPrice", ord_obj.get("totalPrice", 0)),
        "discountAmount": ord_obj.get("discountAmount", 0),
        "taxAmount": ord_obj.get("taxAmount", 0),
        "serviceCharge": ord_obj.get("serviceCharge", 0),
        "packagingFee": ord_obj.get("packagingFee", 0),
        "deliveryFee": ord_obj.get("deliveryFee", 0),
        "totalPrice": ord_obj.get("totalPrice", 0),
        "status": ord_obj.get("status", "new"),
        "hamiInvoiceNumber": ord_obj.get("hamiInvoiceNumber", ""),
        "hamiStatus": ord_obj.get("hamiStatus", "not_synced"),
        "hamiRejectReason": ord_obj.get("hamiRejectReason", ""),
        "createdAt": ord_obj.get("createdAt", ""),
        "updatedAt": ord_obj.get("updatedAt", ""),
    }


@app.post("/api/sites/{cafe_id}/orders")
async def api_create_customer_order(cafe_id: str, request: Request) -> Dict[str, Any]:
    _validate_cafe_id(cafe_id)
    cfg = db.get_site_config(cafe_id)
    if (cfg.get("ordering") or {}).get("enabled") is False:
        raise HTTPException(status_code=403, detail="ثبت سفارش آنلاین در حال حاضر غیرفعال است.")
    body = await request.json()
    order = _build_order_record(cafe_id, body, source="menu")
    saved = await sync_engine.on_order_created(cafe_id, order)
    return {"ok": True, "order": _redact_order_for_customer(saved)}


@app.get("/api/sites/{cafe_id}/orders/track")
async def api_track_customer_orders(
    cafe_id: str,
    ids: str = Query(default=""),
) -> Dict[str, Any]:
    _validate_cafe_id(cafe_id)
    id_list = [x.strip() for x in ids.split(",") if x.strip()][:50]
    found = db.get_orders_by_ids(cafe_id, id_list)
    return {"ok": True, "orders": [_redact_order_for_customer(o) for o in found]}


# ========= Inbound Hami Webhook =========


@app.post("/api/sites/{cafe_id}/hami/webhook")
async def api_hami_webhook(
    cafe_id: str,
    request: Request,
    x_hami_signature: Optional[str] = Header(default=None, alias="X-Hami-Signature"),
    x_hami_secret: Optional[str] = Header(default=None, alias="X-Hami-Secret"),
) -> Dict[str, Any]:
    _validate_cafe_id(cafe_id)
    raw = await request.body()
    if not sync_engine.verify_webhook_auth(cafe_id, raw, x_hami_signature or "", x_hami_secret or ""):
        raise HTTPException(status_code=401, detail="Invalid webhook signature or secret")
    try:
        data = json.loads(raw.decode("utf-8")) if raw else {}
    except ValueError:
        raise HTTPException(status_code=400, detail="Invalid JSON payload")
    event_type = str(data.get("event") or data.get("type") or "")
    return await sync_engine.handle_webhook_event(cafe_id, event_type, data)


# ========= Admin Auth =========


@app.get("/api/sites/{cafe_id}/admin/auth-meta")
async def api_admin_auth_meta(cafe_id: str) -> Dict[str, Any]:
    _validate_cafe_id(cafe_id)
    return {"ok": True, **db.get_auth_meta(cafe_id)}


@app.post("/api/sites/{cafe_id}/admin/login")
async def api_admin_login(cafe_id: str, request: Request) -> Dict[str, Any]:
    _validate_cafe_id(cafe_id)
    body = await request.json()
    pin = str(body.get("pin") or "")
    remember = bool(body.get("rememberDevice", False))
    return db.verify_pin(cafe_id, pin, remember_device=remember)


@app.post("/api/sites/{cafe_id}/admin/logout")
async def api_admin_logout(
    cafe_id: str,
    request: Request,
    x_admin_token: Optional[str] = Header(default=None, alias="X-Admin-Token"),
) -> Dict[str, Any]:
    _validate_cafe_id(cafe_id)
    lock_all = False
    try:
        body = await request.json()
        lock_all = bool(body.get("lockAll", False))
    except Exception:
        pass
    db.logout_session(cafe_id, x_admin_token, lock_all=lock_all)
    return {"ok": True}


@app.post("/api/sites/{cafe_id}/admin/verify-pin")
async def api_admin_verify_pin(
    cafe_id: str,
    request: Request,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    body = await request.json()
    return db.verify_pin_only(cafe_id, str(body.get("pin") or ""))


@app.post("/api/sites/{cafe_id}/admin/change-pin")
async def api_admin_change_pin(
    cafe_id: str,
    request: Request,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    body = await request.json()
    return db.change_pin(cafe_id, str(body.get("currentPin") or ""), str(body.get("newPin") or ""))


@app.put("/api/sites/{cafe_id}/admin/autolock")
async def api_admin_autolock(
    cafe_id: str,
    request: Request,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    body = await request.json()
    mins = db.set_auto_lock_minutes(cafe_id, int(body.get("minutes", 60)))
    return {"ok": True, "autoLockMinutes": mins}


@app.get("/api/sites/{cafe_id}/admin/security-meta")
async def api_admin_security_meta(
    cafe_id: str,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    return {"ok": True, **db.get_security_meta(cafe_id)}


# ========= Admin Config, Orders & Ledger =========


@app.put("/api/sites/{cafe_id}/config")
async def api_save_config(
    cafe_id: str,
    request: Request,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    body = await request.json()
    raw_cfg = body.get("config") if isinstance(body, dict) and "config" in body else body
    prev_cfg = db.get_site_config(cafe_id)
    saved_cfg = db.save_site_config(cafe_id, raw_cfg)
    sync_summary = await sync_engine.diff_and_sync_config(cafe_id, prev_cfg, saved_cfg, origin="admin")
    return {"ok": True, "config": saved_cfg, "syncSummary": sync_summary}


@app.post("/api/sites/{cafe_id}/config/reset")
async def api_reset_config(
    cafe_id: str,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    prev_cfg = db.get_site_config(cafe_id)
    empty_cfg = db.reset_site_config(cafe_id)
    sync_summary = await sync_engine.diff_and_sync_config(cafe_id, prev_cfg, empty_cfg, origin="admin")
    return {"ok": True, "config": empty_cfg, "syncSummary": sync_summary}


@app.get("/api/sites/{cafe_id}/orders")
async def api_admin_get_orders(
    cafe_id: str,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    return {"ok": True, "orders": db.get_orders(cafe_id)}


@app.post("/api/sites/{cafe_id}/orders/barista")
async def api_admin_barista_order(
    cafe_id: str,
    request: Request,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    body = await request.json()
    order = _build_order_record(cafe_id, body, source="barista")
    saved = await sync_engine.on_order_created(cafe_id, order)
    return {"ok": True, "order": saved}


@app.patch("/api/sites/{cafe_id}/orders/{order_id}/status")
async def api_admin_update_order_status(
    cafe_id: str,
    order_id: str,
    request: Request,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    body = await request.json()
    status = str(body.get("status") or "")
    if status not in ("new", "preparing", "ready", "served", "cancelled"):
        raise HTTPException(status_code=400, detail="وضعیت سفارش نامعتبر است.")
    updated = await sync_engine.on_order_status_changed(cafe_id, order_id, status)
    if not updated:
        raise HTTPException(status_code=404, detail="سفارش پیدا نشد.")
    return {"ok": True, "order": updated}


@app.delete("/api/sites/{cafe_id}/orders/{order_id}")
async def api_admin_delete_order(
    cafe_id: str,
    order_id: str,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    ok = db.delete_order(cafe_id, order_id)
    sync_engine.EVENT_HUB.publish(cafe_id, "orders-updated", {"orderId": order_id, "removed": True})
    return {"ok": ok}


@app.delete("/api/sites/{cafe_id}/orders")
async def api_admin_clear_orders(
    cafe_id: str,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    db.clear_active_orders(cafe_id)
    sync_engine.EVENT_HUB.publish(cafe_id, "orders-updated", {"cleared": True})
    return {"ok": True}


@app.post("/api/sites/{cafe_id}/orders/{order_id}/hami/confirm")
async def api_admin_confirm_hami_invoice(
    cafe_id: str,
    order_id: str,
    request: Request,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    note = ""
    try:
        body = await request.json()
        note = str(body.get("note") or "")
    except Exception:
        pass
    return await sync_engine.confirm_order_in_hami(cafe_id, order_id, note=note)


@app.post("/api/sites/{cafe_id}/orders/{order_id}/hami/reject")
async def api_admin_reject_hami_invoice(
    cafe_id: str,
    order_id: str,
    request: Request,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    body = await request.json()
    reason_code = str(body.get("reasonCode") or "other")
    reason_text = str(body.get("reasonText") or "")
    return await sync_engine.reject_order_in_hami(cafe_id, order_id, reason_code=reason_code, reason_text=reason_text)


@app.post("/api/sites/{cafe_id}/orders/{order_id}/hami/resync")
async def api_admin_resync_hami_invoice(
    cafe_id: str,
    order_id: str,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    return await sync_engine.resync_order_in_hami(cafe_id, order_id)


@app.get("/api/sites/{cafe_id}/ledger")
async def api_admin_get_ledger(
    cafe_id: str,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    return {"ok": True, "ledger": db.get_ledger(cafe_id)}


@app.post("/api/sites/{cafe_id}/ledger/import")
async def api_admin_import_ledger(
    cafe_id: str,
    request: Request,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    body = await request.json()
    incoming = body.get("ledger") if isinstance(body, dict) and "ledger" in body else body
    merged = db.import_merge_ledger(cafe_id, incoming)
    sync_engine.EVENT_HUB.publish(cafe_id, "ledger-updated", {})
    return {"ok": True, "ledger": merged}


# ========= Admin Hami Configuration, Sync, Mappings, Queue & Logs =========


@app.get("/api/sites/{cafe_id}/hami/settings")
async def api_get_hami_settings(
    cafe_id: str,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    settings = db.get_hami_settings(cafe_id)
    queue = db.get_sync_queue(cafe_id, limit=100)
    orders = db.get_orders(cafe_id)
    stats = {
        "queuePending": sum(1 for j in queue if j["status"] in ("pending", "retrying")),
        "queueFailed": sum(1 for j in queue if j["status"] == "failed"),
        "ordersPendingHami": sum(1 for o in orders if o.get("hamiStatus") == "pending_confirmation"),
        "ordersConfirmedHami": sum(1 for o in orders if o.get("hamiStatus") == "confirmed"),
        "ordersRejectedHami": sum(1 for o in orders if o.get("hamiStatus") == "rejected"),
        "ordersFailedHami": sum(1 for o in orders if o.get("hamiStatus") == "failed"),
    }
    return {"ok": True, "settings": db.sanitize_settings_for_admin(settings), "stats": stats}


@app.put("/api/sites/{cafe_id}/hami/settings")
async def api_save_hami_settings(
    cafe_id: str,
    request: Request,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    body = await request.json()
    patch = body.get("settings") if isinstance(body, dict) and "settings" in body else body
    updated = db.save_hami_settings(cafe_id, patch)
    sync_engine.EVENT_HUB.publish(cafe_id, "config-updated", {"origin": "hami-settings"})
    return {
        "ok": True,
        "settings": db.sanitize_settings_for_admin(updated),
        "hamiPublic": db.public_hami_config(updated),
    }


@app.post("/api/sites/{cafe_id}/hami/test")
async def api_test_hami(
    cafe_id: str,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    return await hami_adapter.test_connection(cafe_id)


@app.post("/api/sites/{cafe_id}/hami/sync/push-catalog")
async def api_hami_push_catalog(
    cafe_id: str,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    return await sync_engine.push_full_catalog_to_hami(cafe_id)


@app.post("/api/sites/{cafe_id}/hami/sync/pull-catalog")
async def api_hami_pull_catalog(
    cafe_id: str,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    return await sync_engine.pull_catalog_from_hami(cafe_id)


@app.post("/api/sites/{cafe_id}/hami/sync/pull-invoices")
async def api_hami_pull_invoices(
    cafe_id: str,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    return await sync_engine.pull_invoices_from_hami(cafe_id)


@app.get("/api/sites/{cafe_id}/hami/mappings")
async def api_hami_get_mappings(
    cafe_id: str,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    return {"ok": True, "mappings": db.get_hami_mappings(cafe_id)}


@app.put("/api/sites/{cafe_id}/hami/mappings")
async def api_hami_save_mappings(
    cafe_id: str,
    request: Request,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    body = await request.json()
    rows = body.get("mappings") if isinstance(body, dict) else body
    if not isinstance(rows, list):
        raise HTTPException(status_code=400, detail="لیست نگاشت‌ها نامعتبر است.")
    saved = db.bulk_save_mappings(cafe_id, rows)
    return {"ok": True, "mappings": saved}


@app.post("/api/sites/{cafe_id}/hami/mappings/auto-match")
async def api_hami_auto_match(
    cafe_id: str,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    mappings = await sync_engine.auto_match_mappings(cafe_id)
    return {"ok": True, "mappings": mappings}


@app.get("/api/sites/{cafe_id}/hami/queue")
async def api_hami_get_queue(
    cafe_id: str,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    return {"ok": True, "queue": db.get_sync_queue(cafe_id, limit=100)}


@app.post("/api/sites/{cafe_id}/hami/queue/retry")
async def api_hami_retry_queue(
    cafe_id: str,
    request: Request,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    job_id = None
    try:
        body = await request.json()
        if isinstance(body, dict) and body.get("jobId") is not None:
            job_id = int(body["jobId"])
    except Exception:
        pass
    return await sync_engine.retry_queue(cafe_id, job_id=job_id)


@app.delete("/api/sites/{cafe_id}/hami/queue/{job_id}")
async def api_hami_delete_queue_job(
    cafe_id: str,
    job_id: int,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    return {"ok": db.delete_sync_job(cafe_id, job_id)}


@app.get("/api/sites/{cafe_id}/hami/logs")
async def api_hami_get_logs(
    cafe_id: str,
    _tok: str = Depends(_require_admin),
) -> Dict[str, Any]:
    return {"ok": True, "logs": db.get_sync_logs(cafe_id, limit=100)}


# ========= Kitchen Display System (KDS) Endpoints =========


@app.get("/api/kds/orders")
async def api_kds_orders(
    cafe: str = Query(default="all"),
    _auth: None = Depends(_require_kds_or_local),
) -> Dict[str, Any]:
    if cafe != "all":
        _validate_cafe_id(cafe)
    return {"ok": True, "orders": db.get_orders(cafe)}


@app.post("/api/kds/orders/{cafe_id}/{order_id}/status")
async def api_kds_update_status(
    cafe_id: str,
    order_id: str,
    request: Request,
    _auth: None = Depends(_require_kds_or_local),
) -> Dict[str, Any]:
    _validate_cafe_id(cafe_id)
    body = await request.json()
    status = str(body.get("status") or "")
    if status not in ("new", "preparing", "ready", "served", "cancelled"):
        raise HTTPException(status_code=400, detail="وضعیت نامعتبر است.")
    updated = await sync_engine.on_order_status_changed(cafe_id, order_id, status)
    if not updated:
        raise HTTPException(status_code=404, detail="سفارش پیدا نشد.")
    return {"ok": True, "order": updated}


@app.post("/api/kds/orders/{cafe_id}/{order_id}/hami/confirm")
async def api_kds_hami_confirm(
    cafe_id: str,
    order_id: str,
    _auth: None = Depends(_require_kds_or_local),
) -> Dict[str, Any]:
    _validate_cafe_id(cafe_id)
    return await sync_engine.confirm_order_in_hami(cafe_id, order_id, note="تایید از نمایشگر سیستم کافی‌شاپ")


@app.post("/api/kds/orders/{cafe_id}/{order_id}/hami/reject")
async def api_kds_hami_reject(
    cafe_id: str,
    order_id: str,
    request: Request,
    _auth: None = Depends(_require_kds_or_local),
) -> Dict[str, Any]:
    _validate_cafe_id(cafe_id)
    body = await request.json()
    return await sync_engine.reject_order_in_hami(
        cafe_id,
        order_id,
        reason_code=str(body.get("reasonCode") or "other"),
        reason_text=str(body.get("reasonText") or ""),
    )


@app.delete("/api/kds/orders/{cafe_id}/{order_id}")
async def api_kds_delete_order(
    cafe_id: str,
    order_id: str,
    _auth: None = Depends(_require_kds_or_local),
) -> Dict[str, Any]:
    _validate_cafe_id(cafe_id)
    ok = db.delete_order(cafe_id, order_id)
    sync_engine.EVENT_HUB.publish(cafe_id, "orders-updated", {"orderId": order_id, "removed": True})
    return {"ok": ok}


# ========= Built-in Mock Hami HTTP API & Simulator Control APIs =========


@app.api_route("/mock-hami/{cafe_id}/api/v1/{subpath:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
async def api_mock_hami_http(cafe_id: str, subpath: str, request: Request) -> JSONResponse:
    """Expose the Mock Hami gateway over real HTTP too (for testing live HTTP mode locally)."""
    _validate_cafe_id(cafe_id)
    body = {}
    if request.method in ("POST", "PUT", "PATCH"):
        try:
            body = await request.json()
        except Exception:
            body = {}

    parts = [p for p in subpath.split("/") if p]
    action = "health"
    if parts == ["health"]:
        action = "health"
    elif parts == ["categories"]:
        action = "list_categories" if request.method == "GET" else "upsert_category"
    elif parts == ["products"]:
        action = "list_products" if request.method == "GET" else "upsert_product"
    elif parts == ["products", "bulk-price"]:
        action = "bulk_update_prices"
    elif len(parts) == 3 and parts[0] == "products" and parts[2] == "price":
        action = "update_price"
        body.setdefault("hamiId", parts[1])
    elif len(parts) == 3 and parts[0] == "products" and parts[2] == "availability":
        action = "update_availability"
        body.setdefault("hamiId", parts[1])
    elif len(parts) == 3 and parts[0] == "products" and parts[2] == "deactivate":
        action = "deactivate_product"
        body.setdefault("hamiId", parts[1])
    elif parts == ["invoices"]:
        action = "list_invoices" if request.method == "GET" else "create_invoice"
    elif len(parts) == 2 and parts[0] == "invoices":
        action = "get_invoice"
        body = {"hamiInvoiceId": parts[1]}
    elif len(parts) == 3 and parts[0] == "invoices" and parts[2] == "confirm":
        action = "confirm_invoice"
        body.setdefault("hamiInvoiceId", parts[1])
    elif len(parts) == 3 and parts[0] == "invoices" and parts[2] == "reject":
        action = "reject_invoice"
        body.setdefault("hamiInvoiceId", parts[1])
    elif len(parts) == 3 and parts[0] == "invoices" and parts[2] == "status":
        action = "update_invoice_status"
        body.setdefault("hamiInvoiceId", parts[1])
    elif parts == ["customers"]:
        action = "upsert_customer"
    elif parts == ["tables"]:
        action = "list_tables"

    status_code, resp_data = mock_hami.dispatch(cafe_id, action, body)
    return JSONResponse(status_code=status_code, content=resp_data)


@app.get("/api/mock-hami/{cafe_id}/state")
async def api_sim_state(cafe_id: str) -> Dict[str, Any]:
    _validate_cafe_id(cafe_id)
    settings = db.get_hami_settings(cafe_id)
    return {
        "ok": True,
        "state": mock_hami.get_full_state(cafe_id),
        "settings": db.public_hami_config(settings),
        "hamiCurrency": settings.get("hamiCurrency", "rial"),
        "siteToRialMultiplier": settings.get("siteToRialMultiplier", 10),
    }


@app.post("/api/mock-hami/{cafe_id}/offline")
async def api_sim_toggle_offline(cafe_id: str, request: Request) -> Dict[str, Any]:
    _validate_cafe_id(cafe_id)
    body = await request.json()
    val = mock_hami.set_offline(cafe_id, bool(body.get("offline", False)))
    sync_engine.EVENT_HUB.publish(cafe_id, "hami-updated", {"offline": val})
    return {"ok": True, "offline": val}


@app.post("/api/mock-hami/{cafe_id}/invoices/{hami_invoice_id}/confirm")
async def api_sim_confirm_invoice(cafe_id: str, hami_invoice_id: str) -> Dict[str, Any]:
    _validate_cafe_id(cafe_id)
    st, resp = mock_hami.dispatch(cafe_id, "confirm_invoice", {"hamiInvoiceId": hami_invoice_id})
    if st >= 400:
        raise HTTPException(status_code=st, detail=resp.get("error", "Error"))
    wh = await sync_engine.handle_webhook_event(
        cafe_id,
        "invoice.confirmed",
        {"hamiInvoiceId": hami_invoice_id, "confirmedAt": resp.get("confirmedAt")},
    )
    return {"ok": True, "hami": resp, "webhookResult": wh}


@app.post("/api/mock-hami/{cafe_id}/invoices/{hami_invoice_id}/reject")
async def api_sim_reject_invoice(cafe_id: str, hami_invoice_id: str, request: Request) -> Dict[str, Any]:
    _validate_cafe_id(cafe_id)
    body = await request.json()
    reason_code = str(body.get("reasonCode") or "other")
    reason_text = str(body.get("reasonText") or sync_engine.HAMI_REJECT_REASONS.get(reason_code, "رد شده توسط صندوق حامی"))
    st, resp = mock_hami.dispatch(
        cafe_id,
        "reject_invoice",
        {"hamiInvoiceId": hami_invoice_id, "reasonCode": reason_code, "reasonText": reason_text},
    )
    if st >= 400:
        raise HTTPException(status_code=st, detail=resp.get("error", "Error"))
    wh = await sync_engine.handle_webhook_event(
        cafe_id,
        "invoice.rejected",
        {"hamiInvoiceId": hami_invoice_id, "rejectReason": reason_text, "rejectedAt": resp.get("rejectedAt")},
    )
    return {"ok": True, "hami": resp, "webhookResult": wh}


@app.post("/api/mock-hami/{cafe_id}/products/update-price")
async def api_sim_update_price(cafe_id: str, request: Request) -> Dict[str, Any]:
    _validate_cafe_id(cafe_id)
    body = await request.json()
    hami_id = str(body.get("hamiId") or "")
    new_price_rial = int(body.get("priceRial") or body.get("price") or 0)
    st, resp = mock_hami.dispatch(cafe_id, "update_price", {"hamiId": hami_id, "price": new_price_rial})
    if st >= 400:
        raise HTTPException(status_code=st, detail=resp.get("error", "Error"))
    wh = await sync_engine.handle_webhook_event(
        cafe_id,
        "price.updated",
        {"hamiId": hami_id, "price": new_price_rial},
    )
    return {"ok": True, "hami": resp, "webhookResult": wh}


@app.post("/api/mock-hami/{cafe_id}/products/toggle-stock")
async def api_sim_toggle_stock(cafe_id: str, request: Request) -> Dict[str, Any]:
    _validate_cafe_id(cafe_id)
    body = await request.json()
    hami_id = str(body.get("hamiId") or "")
    avail = bool(body.get("available", True))
    st, resp = mock_hami.dispatch(cafe_id, "update_availability", {"hamiId": hami_id, "available": avail})
    if st >= 400:
        raise HTTPException(status_code=st, detail=resp.get("error", "Error"))
    wh = await sync_engine.handle_webhook_event(
        cafe_id,
        "product.availability_changed",
        {"hamiId": hami_id, "available": avail},
    )
    return {"ok": True, "hami": resp, "webhookResult": wh}


@app.post("/api/mock-hami/{cafe_id}/products/add")
async def api_sim_add_product(cafe_id: str, request: Request) -> Dict[str, Any]:
    _validate_cafe_id(cafe_id)
    body = await request.json()
    st, resp = mock_hami.dispatch(cafe_id, "upsert_product", body)
    if st >= 400:
        raise HTTPException(status_code=st, detail=resp.get("error", "Error"))
    wh = await sync_engine.handle_webhook_event(
        cafe_id,
        "product.updated",
        {
            "hamiId": resp.get("hamiId"),
            "code": resp.get("code"),
            "name": resp.get("name"),
            "price": resp.get("price"),
            "available": resp.get("available", True),
            "categoryId": body.get("categoryId", ""),
            "description": body.get("description", ""),
        },
    )
    return {"ok": True, "hami": resp, "webhookResult": wh}


# ========= Static & Boot-Injected HTML Serving =========


def _inject_boot_script(html_text: str, boot_payload: Dict[str, Any]) -> str:
    safe_json = json.dumps(boot_payload, ensure_ascii=False).replace("</", "<\\/")
    snippet = f"<script>window.__CAFE_SERVER_BOOT__ = {safe_json};</script>\n"
    idx = html_text.lower().rfind("</head>")
    if idx != -1:
        return html_text[:idx] + snippet + html_text[idx:]
    return snippet + html_text


def _serve_site_html(cafe_id: str, file_path: Path) -> HTMLResponse:
    cfg = db.get_site_config(cafe_id)
    settings = db.get_hami_settings(cafe_id)
    boot = {
        "serverMode": True,
        "apiBase": "",
        "cafeId": cafe_id,
        "singleSiteId": get_single_site_id() or None,
        "config": cfg,
        "hamiPublic": db.public_hami_config(settings),
    }
    html_text = file_path.read_text(encoding="utf-8")
    return HTMLResponse(
        content=_inject_boot_script(html_text, boot),
        headers={"Cache-Control": "no-store"},
    )


def _serve_tool_html(file_path: Path) -> HTMLResponse:
    sites_list = [
        {"cafeId": cid, "folder": m["folder"], "name": (db.get_site_config(cid).get("info") or {}).get("name") or m["name"]}
        for cid, m in active_sites().items()
    ]
    boot = {
        "serverMode": True,
        "apiBase": "",
        "singleSiteId": get_single_site_id() or None,
        "kdsRequiresPin": bool(os.environ.get("KDS_PIN", "").strip()),
        "sites": sites_list,
    }
    html_text = file_path.read_text(encoding="utf-8")
    return HTMLResponse(
        content=_inject_boot_script(html_text, boot),
        headers={"Cache-Control": "no-store"},
    )


def _safe_resolve(base_dir: Path, rel_path: str) -> Optional[Path]:
    clean = rel_path.lstrip("/").replace("\\", "/")
    if ".." in clean.split("/"):
        return None
    target = (base_dir / clean).resolve()
    try:
        target.relative_to(base_dir.resolve())
    except ValueError:
        return None
    return target


@app.get("/", include_in_schema=False)
async def root_entry():
    single = get_single_site_id()
    if single and single in SITES:
        site_dir = get_site_dir(single)
        idx = site_dir / "index.html"
        if idx.is_file():
            return _serve_site_html(single, idx)

    # Multi-site directory portal
    cards = []
    for cid, meta in active_sites().items():
        cfg = db.get_site_config(cid)
        name = (cfg.get("info") or {}).get("name") or meta["name"]
        folder = meta["folder"]
        cards.append(
            f'<div class="card"><h3>{name}</h3>'
            f'<div class="links">'
            f'<a class="btn primary" href="/{folder}/index.html">منوی مشتری ↗</a>'
            f'<a class="btn" href="/{folder}/imadmin/">پنل مدیریت + حامی</a>'
            f'</div></div>'
        )
    portal_html = f"""<!DOCTYPE html>
<html dir="rtl" lang="fa"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>سرور یکپارچه منوهای دیجیتال و حامی</title>
<style>
@font-face {{ font-family: VazirPortal; src: url("/naya-menu/assets/fonts/Vazir-Medium.ttf") format("truetype"); font-display: swap; }}
body {{ margin:0; font-family: VazirPortal, Tahoma, sans-serif; background:#0f141c; color:#f8fafc; padding:28px 18px; }}
.wrap {{ max-width:1100px; margin:0 auto; }}
h1 {{ margin:0 0 8px; font-size:1.5rem; }}
p {{ color:#94a3b8; margin:0 0 22px; }}
.tools {{ display:flex; flex-wrap:wrap; gap:10px; margin-bottom:24px; }}
.grid {{ display:grid; grid-template-columns:repeat(auto-fill,minmax(290px,1fr)); gap:14px; }}
.card {{ background:#171e29; border:1px solid rgba(255,255,255,.1); border-radius:16px; padding:18px; }}
.card h3 {{ margin:0 0 12px; font-size:1.05rem; }}
.links {{ display:flex; flex-wrap:wrap; gap:8px; }}
.btn {{ display:inline-flex; align-items:center; padding:8px 14px; border-radius:10px; text-decoration:none; font-size:.86rem; font-weight:700; background:#1f2836; color:#f8fafc; border:1px solid rgba(255,255,255,.12); }}
.btn.primary {{ background:#f59e0b; color:#0f141c; border-color:#f59e0b; }}
</style></head><body><div class="wrap">
<h1>سرور یکپارچه ۶ منوی کافه + API نرم‌افزار حامی</h1>
<p>تمام ۶ سایت بدون تغییر ظاهری به بک‌اند، پایگاه‌داده و شبیه‌ساز/سرور حامی متصل هستند.</p>
<div class="tools">
<a class="btn primary" href="/kitchen.html">🖥️ سیستم کافی شاپ (نمایشگر زنده سفارش‌ها)</a>
<a class="btn primary" href="/hami-simulator.html">🔌 شبیه‌ساز نرم‌افزار حامی (تست تایید/رد فاکتور و تغییر قیمت)</a>
</div>
<div class="grid">{''.join(cards)}</div>
</div></body></html>"""
    return HTMLResponse(content=portal_html)


@app.get("/{full_path:path}", include_in_schema=False)
async def serve_static_or_site(full_path: str, request: Request):
    if full_path.startswith("api/") or full_path.startswith("mock-hami/"):
        raise HTTPException(status_code=404, detail="API endpoint not found")

    public_root = get_public_root()
    clean = full_path.lstrip("/")

    # Handle shared directories first
    for shared_dir in ("shared-admin", "shared-order", "shared-images"):
        if clean.startswith(shared_dir + "/"):
            fp = _safe_resolve(public_root, clean)
            if fp and fp.is_file():
                return FileResponse(fp)

    # Handle Vazir font reference in admin-app.css / kitchen.html even in single-site clones
    if clean.startswith("naya-menu/assets/fonts/"):
        fp = _safe_resolve(public_root, clean)
        if fp and fp.is_file():
            return FileResponse(fp)

    # Handle root tool pages
    if clean in ("kitchen.html", "hami-simulator.html"):
        fp = _safe_resolve(public_root, clean)
        if fp and fp.is_file():
            return _serve_tool_html(fp)

    single = get_single_site_id()
    if single and single in SITES:
        site_dir = get_site_dir(single)
        folder = SITES[single]["folder"]
        rel = clean
        if rel == folder or rel.startswith(folder + "/"):
            rel = rel[len(folder):].lstrip("/")
        if rel in ("", "imadmin"):
            if rel == "imadmin" and not request.url.path.endswith("/"):
                return RedirectResponse(url=request.url.path + "/")
            rel = "imadmin/index.html" if rel == "imadmin" else "index.html"
        elif rel == "imadmin/":
            rel = "imadmin/index.html"
        fp = _safe_resolve(site_dir, rel)
        if fp and fp.is_file():
            if fp.suffix.lower() == ".html":
                return _serve_site_html(single, fp)
            return FileResponse(fp)
        raise HTTPException(status_code=404, detail="File not found")

    # Multi-site mode: map /<folder>/...
    for cid, meta in active_sites().items():
        folder = meta["folder"]
        if clean == folder:
            return RedirectResponse(url=f"/{folder}/index.html")
        if clean.startswith(folder + "/"):
            rel = clean[len(folder) + 1:]
            if rel == "imadmin":
                return RedirectResponse(url=f"/{folder}/imadmin/")
            if rel == "" or rel == "/":
                rel = "index.html"
            elif rel == "imadmin/":
                rel = "imadmin/index.html"
            site_dir = get_site_dir(cid)
            fp = _safe_resolve(site_dir, rel)
            if fp and fp.is_file():
                if fp.suffix.lower() == ".html":
                    return _serve_site_html(cid, fp)
                return FileResponse(fp)
            raise HTTPException(status_code=404, detail="File not found")

    raise HTTPException(status_code=404, detail="File not found")
