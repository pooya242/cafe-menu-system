"""Two-way Hami POS synchronization engine, outbox queue worker, and SSE event hub."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import secrets
import time
from typing import Any, Dict, List, Optional, Set, Tuple

from . import db, hami_adapter
from .site_registry import SITES, active_sites, get_merged_catalog, norm_fa, parse_price

HAMI_STATUS_LABELS: Dict[str, Dict[str, str]] = {
    "not_synced": {"fa": "ارسال نشده به حامی", "en": "Not Synced"},
    "queued": {"fa": "در صف ارسال حامی", "en": "Queued for Hami"},
    "pending_confirmation": {"fa": "در انتظار تایید حامی", "en": "Awaiting Hami Confirmation"},
    "confirmed": {"fa": "تایید شده در حامی", "en": "Confirmed in Hami"},
    "rejected": {"fa": "رد شده در حامی", "en": "Rejected in Hami"},
    "failed": {"fa": "خطا در ارسال به حامی", "en": "Hami Sync Failed"},
}

HAMI_REJECT_REASONS: Dict[str, str] = {
    "out_of_stock": "اتمام موجودی اقلام / مواد اولیه",
    "kitchen_busy": "شلوغی آشپزخانه یا عدم امکان آماده‌سازی",
    "price_mismatch": "مغایرت قیمت یا جزئیات فاکتور",
    "customer_cancelled": "انصراف یا درخواست مشتری",
    "branch_closed": "خارج از ساعات سرویس‌دهی شعبه",
    "other": "سایر موارد",
}


class EventHub:
    """In-process pub-sub broker pushing SSE notifications to connected browser tabs."""

    def __init__(self) -> None:
        self._subs: Dict[str, Set[asyncio.Queue]] = {}
        self._loop: Optional[asyncio.AbstractEventLoop] = None

    def bind_loop(self, loop: asyncio.AbstractEventLoop) -> None:
        self._loop = loop

    def subscribe(self, channel: str) -> asyncio.Queue:
        q: asyncio.Queue = asyncio.Queue(maxsize=100)
        self._subs.setdefault(channel, set()).add(q)
        return q

    def unsubscribe(self, channel: str, q: asyncio.Queue) -> None:
        bucket = self._subs.get(channel)
        if bucket:
            bucket.discard(q)

    def publish(self, cafe_id: str, event_type: str, data: Optional[Dict[str, Any]] = None) -> None:
        payload = {"type": event_type, "cafeId": cafe_id, "ts": db.now_ms(), **(data or {})}
        loop = self._loop
        if loop is None:
            try:
                loop = asyncio.get_running_loop()
            except RuntimeError:
                loop = None

        def _deliver() -> None:
            for ch in (cafe_id, "*"):
                for q in list(self._subs.get(ch, ())):
                    try:
                        q.put_nowait(payload)
                    except asyncio.QueueFull:
                        try:
                            q.get_nowait()
                            q.put_nowait(payload)
                        except Exception:
                            pass

        if loop and loop.is_running():
            loop.call_soon_threadsafe(_deliver)
        else:
            _deliver()


EVENT_HUB = EventHub()


def _touch_last_sync(cafe_id: str) -> None:
    db.update_hami_telemetry(cafe_id, touch_sync=True)


def _normalize_id(val: Any) -> str:
    return str(val or "").strip()


async def dispatch_job(job: Dict[str, Any]) -> Tuple[bool, Dict[str, Any], str]:
    """Execute one sync queue job and persist status/retries/mapping results."""
    cafe_id = job["cafeId"]
    action = job["action"]
    payload = dict(job.get("payload") or {})
    entity_type = job["entityType"]
    entity_id = job["entityId"]
    settings = db.get_hami_settings(cafe_id)

    if settings.get("mode") == "disabled":
        db.update_sync_job(job["id"], "done", job["attempts"] + 1, 0, 0, "skipped_disabled", {"skipped": True})
        return True, {"skipped": True}, ""

    endpoint_map = {
        "upsert_category": ("POST", "categoryUpsert", {}),
        "upsert_product": ("POST", "productUpsert", {}),
        "deactivate_product": ("POST", "productDeactivate", {"hamiId": _normalize_id(payload.get("hamiId") or entity_id)}),
        "update_price": ("PATCH", "priceUpdate", {"hamiId": _normalize_id(payload.get("hamiId") or entity_id)}),
        "bulk_update_prices": ("POST", "bulkPriceUpdate", {}),
        "update_availability": ("PATCH", "availabilityUpdate", {"hamiId": _normalize_id(payload.get("hamiId") or entity_id)}),
        "upsert_customer": ("POST", "customerUpsert", {}),
        "create_invoice": ("POST", "invoiceCreate", {}),
        "confirm_invoice": ("POST", "invoiceConfirm", {"hamiInvoiceId": _normalize_id(payload.get("hamiInvoiceId") or entity_id)}),
        "reject_invoice": ("POST", "invoiceReject", {"hamiInvoiceId": _normalize_id(payload.get("hamiInvoiceId") or entity_id)}),
        "update_invoice_status": ("PATCH", "invoiceStatus", {"hamiInvoiceId": _normalize_id(payload.get("hamiInvoiceId") or entity_id)}),
    }
    method, ep_key, url_params = endpoint_map.get(action, ("POST", "productUpsert", {}))

    ok, status_code, resp_data, err = await hami_adapter.call_hami(
        cafe_id=cafe_id,
        action=action,
        method=method,
        endpoint_key=ep_key,
        payload=payload,
        url_params=url_params,
        idempotency_key=job["idempotencyKey"],
    )

    attempts = int(job["attempts"]) + 1
    if ok:
        db.update_sync_job(job["id"], "done", attempts, 0, status_code, "", resp_data)
        _touch_last_sync(cafe_id)

        # Save returned Hami IDs into mappings / order records
        if action == "upsert_category" and resp_data.get("hamiId"):
            db.upsert_mapping(
                cafe_id,
                "category",
                str(payload.get("localId") or entity_id),
                "",
                str(resp_data["hamiId"]),
                str(resp_data.get("code") or payload.get("code") or ""),
                {"name": payload.get("name", "")},
            )
        elif action in ("upsert_product", "update_price", "update_availability") and resp_data.get("hamiId"):
            db.upsert_mapping(
                cafe_id,
                "product",
                str(payload.get("localId") or entity_id),
                str(payload.get("variantKey") or ""),
                str(resp_data["hamiId"]),
                str(resp_data.get("code") or payload.get("code") or ""),
                {"name": payload.get("name", "")},
            )
        elif action == "create_invoice":
            order_id = str(payload.get("externalOrderId") or entity_id)
            hami_inv_id = str(resp_data.get("hamiInvoiceId") or resp_data.get("invoiceId") or "")
            hami_inv_num = str(resp_data.get("invoiceNumber") or hami_inv_id)
            hami_st = str(resp_data.get("status") or "pending_confirmation")
            db.update_order_fields(
                cafe_id,
                order_id,
                {
                    "hamiInvoiceId": hami_inv_id,
                    "hamiInvoiceNumber": hami_inv_num,
                    "hamiStatus": hami_st,
                    "hamiLastError": "",
                    "hamiConfirmedAt": db.now_iso() if hami_st == "confirmed" else "",
                },
            )
            EVENT_HUB.publish(cafe_id, "orders-updated", {"orderId": order_id, "hamiStatus": hami_st})
        elif action == "confirm_invoice":
            order_id = str(payload.get("localOrderId") or entity_id)
            db.update_order_fields(
                cafe_id,
                order_id,
                {
                    "hamiStatus": "confirmed",
                    "hamiConfirmedAt": str(resp_data.get("confirmedAt") or db.now_iso()),
                    "hamiRejectReason": "",
                    "hamiLastError": "",
                },
            )
            EVENT_HUB.publish(cafe_id, "orders-updated", {"orderId": order_id, "hamiStatus": "confirmed"})
        elif action == "reject_invoice":
            order_id = str(payload.get("localOrderId") or entity_id)
            db.update_order_fields(
                cafe_id,
                order_id,
                {
                    "hamiStatus": "rejected",
                    "hamiRejectedAt": str(resp_data.get("rejectedAt") or db.now_iso()),
                    "hamiRejectReason": str(payload.get("reasonText") or payload.get("reasonCode") or ""),
                    "hamiLastError": "",
                },
            )
            EVENT_HUB.publish(cafe_id, "orders-updated", {"orderId": order_id, "hamiStatus": "rejected"})

        return True, resp_data, ""

    # Failed: schedule retry with exponential backoff (5s, 15s, 60s, 300s)
    max_att = int(job.get("maxAttempts") or 5)
    backoff_sec = [5, 15, 60, 300, 600][min(attempts - 1, 4)]
    if attempts >= max_att:
        db.update_sync_job(job["id"], "failed", attempts, 0, status_code, err, resp_data)
        if action == "create_invoice":
            order_id = str(payload.get("externalOrderId") or entity_id)
            db.update_order_fields(cafe_id, order_id, {"hamiStatus": "failed", "hamiLastError": err})
            EVENT_HUB.publish(cafe_id, "orders-updated", {"orderId": order_id, "hamiStatus": "failed"})
    else:
        db.update_sync_job(
            job["id"],
            "retrying",
            attempts,
            db.now_ms() + backoff_sec * 1000,
            status_code,
            err,
            resp_data,
        )
        if action == "create_invoice":
            order_id = str(payload.get("externalOrderId") or entity_id)
            db.update_order_fields(cafe_id, order_id, {"hamiStatus": "queued", "hamiLastError": err})
    return False, resp_data, err


async def enqueue_and_dispatch(
    cafe_id: str,
    entity_type: str,
    entity_id: str,
    action: str,
    payload: Dict[str, Any],
    idempotency_key: Optional[str] = None,
) -> Tuple[bool, Dict[str, Any], str]:
    settings = db.get_hami_settings(cafe_id)
    if settings.get("mode") == "disabled":
        return False, {"skipped": True}, "disabled"
    key = idempotency_key or f"{cafe_id}:{action}:{entity_id}:{db.now_ms()}:{secrets.token_hex(4)}"
    job = db.enqueue_sync_job(cafe_id, entity_type, entity_id, action, payload, key)
    if job["status"] == "done":
        return True, job.get("response") or {}, ""
    return await dispatch_job(job)


def _build_product_payload(cafe_id: str, item: Dict[str, Any], settings: Dict[str, Any], variant: Optional[Dict[str, Any]] = None, v_idx: Optional[int] = None) -> Dict[str, Any]:
    vkey = variant["key"] if variant else ""
    mapping = db.get_mapping(cafe_id, "product", item["id"], vkey)
    cat_map = db.get_mapping(cafe_id, "category", item["categoryId"], "")
    raw_price = variant["price"] if variant else item["price"]
    hami_price = hami_adapter.site_to_hami_price(raw_price, settings)
    hami_code = (
        (variant.get("hamiCode") if variant else item.get("hamiCode"))
        or (mapping["hamiCode"] if mapping else "")
        or (f"{item['id']}_{vkey}" if vkey else item["id"])
    )
    name = f"{item['name']} ({variant['label']})" if variant and variant.get("label") else item["name"]
    return {
        "branchId": settings.get("branchId", "1"),
        "localId": item["id"],
        "variantKey": vkey,
        "hamiId": mapping["hamiId"] if mapping else "",
        "code": hami_code,
        "name": name,
        "enName": item.get("enName", ""),
        "categoryId": item["categoryId"],
        "hamiCategoryId": cat_map["hamiId"] if cat_map else item["categoryId"],
        "price": hami_price,
        "currency": settings.get("hamiCurrency", "rial"),
        "available": bool(item.get("available", True)),
        "active": not bool(item.get("hidden", False)),
        "description": item.get("description", ""),
    }


async def diff_and_sync_config(
    cafe_id: str,
    prev_cfg: Dict[str, Any],
    next_cfg: Dict[str, Any],
    origin: str = "admin",
) -> Dict[str, Any]:
    """Compare previous and next site configs; push deltas to Hami unless origin == 'hami'."""
    EVENT_HUB.publish(cafe_id, "config-updated", {"origin": origin, "updatedAt": next_cfg.get("updatedAt")})
    if origin == "hami":
        return {"skipped": True, "reason": "hami_origin"}

    settings = db.get_hami_settings(cafe_id)
    if settings.get("mode") == "disabled":
        return {"skipped": True, "reason": "disabled"}

    # Persist any manual hamiCode entered inside itemOverrides / customItems into hami_mappings
    for iid, ov in (next_cfg.get("itemOverrides") or {}).items():
        if isinstance(ov, dict):
            if ov.get("hamiCode"):
                cur_map = db.get_mapping(cafe_id, "product", str(iid), "")
                db.upsert_mapping(cafe_id, "product", str(iid), "", cur_map["hamiId"] if cur_map else "", str(ov["hamiCode"]), {"source": "product_modal"})
            if isinstance(ov.get("variants"), list):
                for vi, v in enumerate(ov["variants"]):
                    if isinstance(v, dict) and v.get("hamiCode"):
                        cur_map = db.get_mapping(cafe_id, "product", str(iid), f"v{vi}")
                        db.upsert_mapping(cafe_id, "product", str(iid), f"v{vi}", cur_map["hamiId"] if cur_map else "", str(v["hamiCode"]), {"source": "product_modal"})
    for ci in (next_cfg.get("customItems") or []):
        if isinstance(ci, dict) and ci.get("id"):
            if ci.get("hamiCode"):
                cur_map = db.get_mapping(cafe_id, "product", str(ci["id"]), "")
                db.upsert_mapping(cafe_id, "product", str(ci["id"]), "", cur_map["hamiId"] if cur_map else "", str(ci["hamiCode"]), {"source": "product_modal"})
            if isinstance(ci.get("variants"), list):
                for vi, v in enumerate(ci["variants"]):
                    if isinstance(v, dict) and v.get("hamiCode"):
                        cur_map = db.get_mapping(cafe_id, "product", str(ci["id"]), f"v{vi}")
                        db.upsert_mapping(cafe_id, "product", str(ci["id"]), f"v{vi}", cur_map["hamiId"] if cur_map else "", str(v["hamiCode"]), {"source": "product_modal"})

    prev_merged = get_merged_catalog(cafe_id, prev_cfg)
    next_merged = get_merged_catalog(cafe_id, next_cfg)
    synced_counts = {"categories": 0, "products": 0, "prices": 0, "availability": 0, "failed": 0}

    # 1. Categories diff
    if settings.get("syncCategories", True):
        prev_cats = {c["id"]: c for c in prev_merged["categories"]}
        for c in next_merged["categories"]:
            pc = prev_cats.get(c["id"])
            if pc is None or pc["name"] != c["name"] or pc["hidden"] != c["hidden"]:
                cm = db.get_mapping(cafe_id, "category", c["id"], "")
                ok, _, _ = await enqueue_and_dispatch(
                    cafe_id,
                    "category",
                    c["id"],
                    "upsert_category",
                    {
                        "branchId": settings.get("branchId", "1"),
                        "localId": c["id"],
                        "hamiId": cm["hamiId"] if cm else "",
                        "code": (cm["hamiCode"] if cm else "") or c["id"],
                        "name": c["name"],
                        "enName": c.get("enName", ""),
                        "hidden": bool(c.get("hidden", False)),
                    },
                )
                if ok:
                    synced_counts["categories"] += 1
                else:
                    synced_counts["failed"] += 1

    # 2. Items diff
    prev_items = {it["id"]: it for it in prev_merged["items"]}
    next_items = {it["id"]: it for it in next_merged["items"]}
    bulk_price_entries: List[Dict[str, Any]] = []
    avail_jobs: List[Dict[str, Any]] = []
    product_jobs: List[Tuple[str, Dict[str, Any]]] = []

    # Check removed custom items
    for pid, pit in prev_items.items():
        if pid not in next_items and settings.get("syncProducts", True):
            pm = db.get_mapping(cafe_id, "product", pid, "")
            ok, _, _ = await enqueue_and_dispatch(
                cafe_id,
                "product",
                pid,
                "deactivate_product",
                {
                    "branchId": settings.get("branchId", "1"),
                    "localId": pid,
                    "hamiId": pm["hamiId"] if pm else "",
                },
            )
            if ok:
                synced_counts["products"] += 1
            else:
                synced_counts["failed"] += 1

    for iid, it in next_items.items():
        pit = prev_items.get(iid)
        # Flatten variants into sync units
        units: List[Tuple[Optional[Dict[str, Any]], Optional[Dict[str, Any]]]] = []
        if it.get("variants"):
            pvars = pit.get("variants", []) if pit else []
            for idx, v in enumerate(it["variants"]):
                pv = pvars[idx] if idx < len(pvars) else None
                units.append((v, pv))
        else:
            units.append((None, None))

        for v, pv in units:
            vkey = v["key"] if v else ""
            payload = _build_product_payload(cafe_id, it, settings, v, None)
            if pit is None or (v is not None and pv is None):
                if settings.get("syncProducts", True):
                    product_jobs.append((f"{iid}:{vkey}", payload))
                continue

            old_name = f"{pit['name']} ({pv['label']})" if pv and pv.get("label") else pit["name"]
            new_name = payload["name"]
            old_price = pv["price"] if pv else pit["price"]
            new_price = v["price"] if v else it["price"]
            metadata_changed = (
                old_name != new_name
                or pit.get("categoryId") != it.get("categoryId")
                or pit.get("description") != it.get("description")
                or bool(pit.get("hidden")) != bool(it.get("hidden"))
                or (v and pv and v.get("hamiCode") != pv.get("hamiCode"))
                or (not v and pit.get("hamiCode") != it.get("hamiCode"))
            )
            price_changed = old_price != new_price
            avail_changed = bool(pit.get("available", True)) != bool(it.get("available", True))

            if metadata_changed and settings.get("syncProducts", True):
                product_jobs.append((f"{iid}:{vkey}", payload))
            else:
                if price_changed and settings.get("syncPrices", True):
                    bulk_price_entries.append(payload)
                if avail_changed and settings.get("syncAvailability", True):
                    avail_jobs.append(payload)

    for eid, pdata in product_jobs:
        ok, _, _ = await enqueue_and_dispatch(cafe_id, "product", eid, "upsert_product", pdata)
        if ok:
            synced_counts["products"] += 1
        else:
            synced_counts["failed"] += 1

    if len(bulk_price_entries) == 1:
        ent = bulk_price_entries[0]
        eid = f"{ent['localId']}:{ent['variantKey']}" if ent.get("variantKey") else ent["localId"]
        ok, _, _ = await enqueue_and_dispatch(cafe_id, "product", eid, "update_price", ent)
        if ok:
            synced_counts["prices"] += 1
        else:
            synced_counts["failed"] += 1
    elif len(bulk_price_entries) > 1:
        ok, _, _ = await enqueue_and_dispatch(
            cafe_id,
            "product",
            "bulk_prices",
            "bulk_update_prices",
            {"branchId": settings.get("branchId", "1"), "items": bulk_price_entries},
        )
        if ok:
            synced_counts["prices"] += len(bulk_price_entries)
        else:
            synced_counts["failed"] += len(bulk_price_entries)

    for adata in avail_jobs:
        eid = f"{adata['localId']}:{adata['variantKey']}" if adata.get("variantKey") else adata["localId"]
        ok, _, _ = await enqueue_and_dispatch(cafe_id, "product", eid, "update_availability", adata)
        if ok:
            synced_counts["availability"] += 1
        else:
            synced_counts["failed"] += 1

    return synced_counts


def _resolve_hami_code_for_order_item(cafe_id: str, item: Dict[str, Any], merged_items_by_id: Dict[str, Dict[str, Any]]) -> str:
    raw_id = str(item.get("id") or "")
    variant = str(item.get("variant") or "").strip()
    base_id = raw_id
    v_key = ""
    if "_v" in raw_id:
        parts = raw_id.rsplit("_v", 1)
        if parts[1].isdigit():
            base_id = parts[0]
            v_key = "v" + parts[1]

    # Direct mapping check
    m = db.get_mapping(cafe_id, "product", base_id, v_key) or db.get_mapping(cafe_id, "product", raw_id, "")
    if m and (m.get("hamiCode") or m.get("hamiId")):
        return m.get("hamiCode") or m.get("hamiId")

    # Match template variant IDs or name
    src_item = merged_items_by_id.get(base_id) or merged_items_by_id.get(raw_id)
    if src_item:
        if variant and src_item.get("variants"):
            for idx, v in enumerate(src_item["variants"]):
                if norm_fa(v.get("label")) == norm_fa(variant):
                    vm = db.get_mapping(cafe_id, "product", src_item["id"], f"v{idx}")
                    if vm and (vm.get("hamiCode") or vm.get("hamiId")):
                        return vm.get("hamiCode") or vm.get("hamiId")
                    if v.get("hamiCode"):
                        return str(v["hamiCode"])
        if src_item.get("hamiCode"):
            return str(src_item["hamiCode"])

    return raw_id


def _build_invoice_payload(cafe_id: str, order: Dict[str, Any], settings: Dict[str, Any]) -> Dict[str, Any]:
    cfg = db.get_site_config(cafe_id)
    merged = get_merged_catalog(cafe_id, cfg)
    by_id = {it["id"]: it for it in merged["items"]}

    hami_items = []
    for it in order.get("items") or []:
        qty = max(1, int(it.get("qty") or 1))
        unit_site = parse_price(it.get("price", 0))
        unit_hami = hami_adapter.site_to_hami_price(unit_site, settings)
        hami_items.append(
            {
                "localItemId": str(it.get("id") or ""),
                "hamiProductCode": _resolve_hami_code_for_order_item(cafe_id, it, by_id),
                "name": str(it.get("name") or ""),
                "variant": str(it.get("variant") or ""),
                "qty": qty,
                "unitPrice": unit_hami,
                "lineTotal": unit_hami * qty,
            }
        )

    order_type = str(order.get("orderType") or "dine_in")
    initial_status = "confirmed" if order.get("status") in ("preparing", "ready", "served") else "pending_confirmation"
    return {
        "idempotencyKey": f"inv_{cafe_id}_{order['id']}",
        "branchId": settings.get("branchId", "1"),
        "terminalId": settings.get("terminalId", "1"),
        "externalOrderId": order["id"],
        "externalOrderCode": order["code"],
        "source": order.get("source", "menu"),
        "orderType": order_type,
        "tableNumber": order.get("tableNumber", ""),
        "customerName": order.get("customerName", ""),
        "customerPhone": order.get("customerPhone", ""),
        "deliveryAddress": order.get("deliveryAddress", ""),
        "notes": order.get("notes", ""),
        "paymentMethod": order.get("paymentMethod", "unpaid"),
        "paymentRefId": order.get("paymentRefId", ""),
        "currency": settings.get("hamiCurrency", "rial"),
        "subtotal": hami_adapter.site_to_hami_price(order.get("subtotalPrice", order.get("totalPrice", 0)), settings),
        "discountAmount": hami_adapter.site_to_hami_price(order.get("discountAmount", 0), settings),
        "taxAmount": hami_adapter.site_to_hami_price(order.get("taxAmount", 0), settings),
        "serviceCharge": hami_adapter.site_to_hami_price(order.get("serviceCharge", 0), settings),
        "packagingFee": hami_adapter.site_to_hami_price(order.get("packagingFee", 0), settings),
        "deliveryFee": hami_adapter.site_to_hami_price(order.get("deliveryFee", 0), settings),
        "totalPayable": hami_adapter.site_to_hami_price(order.get("totalPrice", 0), settings),
        "printInKitchen": bool(settings.get("printInKitchen", True)),
        "initialStatus": initial_status,
        "items": hami_items,
        "createdAt": order.get("createdAt", db.now_iso()),
    }


async def on_order_created(cafe_id: str, order: Dict[str, Any]) -> Dict[str, Any]:
    """Save order + ledger and register invoice (plus optional customer) in Hami POS."""
    settings = db.get_hami_settings(cafe_id)
    if settings.get("mode") != "disabled" and settings.get("syncInvoices", True):
        order["hamiStatus"] = "queued"
    else:
        order["hamiStatus"] = "not_synced"

    saved = db.save_order(order)
    EVENT_HUB.publish(cafe_id, "orders-updated", {"orderId": saved["id"], "status": saved["status"]})

    if settings.get("mode") != "disabled":
        # Customer loyalty club upsert when phone is provided
        phone = str(saved.get("customerPhone") or "").strip()
        if phone and settings.get("syncCustomers", True):
            await enqueue_and_dispatch(
                cafe_id,
                "customer",
                phone,
                "upsert_customer",
                {
                    "branchId": settings.get("branchId", "1"),
                    "phone": phone,
                    "name": saved.get("customerName", ""),
                    "address": saved.get("deliveryAddress", ""),
                },
                idempotency_key=f"cust_{cafe_id}_{saved['id']}",
            )
        if settings.get("syncInvoices", True):
            inv_payload = _build_invoice_payload(cafe_id, saved, settings)
            await enqueue_and_dispatch(
                cafe_id,
                "invoice",
                saved["id"],
                "create_invoice",
                inv_payload,
                idempotency_key=f"inv_{cafe_id}_{saved['id']}",
            )

    return db.get_order(cafe_id, saved["id"]) or saved


async def confirm_order_in_hami(cafe_id: str, order_id: str, note: str = "") -> Dict[str, Any]:
    order = db.get_order(cafe_id, order_id)
    if not order:
        return {"ok": False, "error": "سفارش پیدا نشد."}

    settings = db.get_hami_settings(cafe_id)
    if settings.get("mode") == "disabled":
        return {"ok": False, "error": "اتصال حامی غیرفعال است."}

    hami_inv_id = order.get("hamiInvoiceId") or ""
    if not hami_inv_id:
        inv_payload = _build_invoice_payload(cafe_id, order, settings)
        ok_cr, resp_cr, err_cr = await enqueue_and_dispatch(
            cafe_id,
            "invoice",
            order_id,
            "create_invoice",
            inv_payload,
            idempotency_key=f"inv_{cafe_id}_{order_id}",
        )
        if not ok_cr:
            return {"ok": False, "error": err_cr or "خطا در ثبت اولیه فاکتور در حامی"}
        order = db.get_order(cafe_id, order_id) or order
        hami_inv_id = order.get("hamiInvoiceId") or str(resp_cr.get("hamiInvoiceId") or "")

    ok, resp, err = await enqueue_and_dispatch(
        cafe_id,
        "invoice",
        order_id,
        "confirm_invoice",
        {
            "branchId": settings.get("branchId", "1"),
            "hamiInvoiceId": hami_inv_id,
            "localOrderId": order_id,
            "printInKitchen": bool(settings.get("printInKitchen", True)),
            "note": note,
        },
        idempotency_key=f"conf_{cafe_id}_{order_id}_{hami_inv_id}",
    )
    if ok:
        next_status = "preparing" if order.get("status") == "new" else order.get("status")
        db.update_order_fields(
            cafe_id,
            order_id,
            {
                "status": next_status,
                "hamiStatus": "confirmed",
                "hamiConfirmedAt": str(resp.get("confirmedAt") or db.now_iso()),
                "hamiRejectReason": "",
                "hamiLastError": "",
            },
        )
        EVENT_HUB.publish(cafe_id, "orders-updated", {"orderId": order_id, "status": next_status, "hamiStatus": "confirmed"})
    return {"ok": ok, "error": err, "order": db.get_order(cafe_id, order_id)}


async def reject_order_in_hami(
    cafe_id: str,
    order_id: str,
    reason_code: str = "other",
    reason_text: str = "",
) -> Dict[str, Any]:
    order = db.get_order(cafe_id, order_id)
    if not order:
        return {"ok": False, "error": "سفارش پیدا نشد."}

    reason_label = reason_text.strip() or HAMI_REJECT_REASONS.get(reason_code, "رد فاکتور")
    settings = db.get_hami_settings(cafe_id)
    hami_inv_id = order.get("hamiInvoiceId") or ""

    ok = True
    err = ""
    if settings.get("mode") != "disabled" and hami_inv_id:
        ok, _, err = await enqueue_and_dispatch(
            cafe_id,
            "invoice",
            order_id,
            "reject_invoice",
            {
                "branchId": settings.get("branchId", "1"),
                "hamiInvoiceId": hami_inv_id,
                "localOrderId": order_id,
                "reasonCode": reason_code,
                "reasonText": reason_label,
            },
            idempotency_key=f"rej_{cafe_id}_{order_id}_{hami_inv_id}",
        )

    updated = db.update_order_fields(
        cafe_id,
        order_id,
        {
            "status": "cancelled",
            "hamiStatus": "rejected" if (ok and hami_inv_id) else (order.get("hamiStatus") or "not_synced"),
            "hamiRejectedAt": db.now_iso() if ok else "",
            "hamiRejectReason": reason_label,
            "hamiLastError": err if not ok else "",
        },
    )
    EVENT_HUB.publish(cafe_id, "orders-updated", {"orderId": order_id, "status": "cancelled", "hamiStatus": updated.get("hamiStatus") if updated else "rejected"})
    return {"ok": ok, "error": err, "order": updated}


async def on_order_status_changed(cafe_id: str, order_id: str, new_status: str) -> Optional[Dict[str, Any]]:
    order = db.get_order(cafe_id, order_id)
    if not order:
        return None
    updated = db.update_order_fields(cafe_id, order_id, {"status": new_status})
    settings = db.get_hami_settings(cafe_id)
    EVENT_HUB.publish(cafe_id, "orders-updated", {"orderId": order_id, "status": new_status})

    if settings.get("mode") == "disabled":
        return updated

    if new_status == "preparing" and settings.get("autoConfirmOnPreparing", True):
        if order.get("hamiStatus") not in ("confirmed",):
            res = await confirm_order_in_hami(cafe_id, order_id, "Auto-confirmed on preparing")
            return res.get("order") or updated
    elif new_status == "cancelled" and settings.get("autoRejectOnCancel", True):
        if order.get("hamiStatus") not in ("rejected",):
            res = await reject_order_in_hami(cafe_id, order_id, "customer_cancelled", "لغو سفارش از پنل")
            return res.get("order") or updated
    elif order.get("hamiInvoiceId") and new_status in ("ready", "served", "new"):
        await enqueue_and_dispatch(
            cafe_id,
            "invoice",
            order_id,
            "update_invoice_status",
            {
                "branchId": settings.get("branchId", "1"),
                "hamiInvoiceId": order["hamiInvoiceId"],
                "localOrderId": order_id,
                "status": new_status,
            },
        )
    return db.get_order(cafe_id, order_id) or updated


async def resync_order_in_hami(cafe_id: str, order_id: str) -> Dict[str, Any]:
    order = db.get_order(cafe_id, order_id)
    if not order:
        return {"ok": False, "error": "سفارش پیدا نشد."}
    settings = db.get_hami_settings(cafe_id)
    if settings.get("mode") == "disabled":
        return {"ok": False, "error": "اتصال حامی غیرفعال است."}
    inv_payload = _build_invoice_payload(cafe_id, order, settings)
    ok, resp, err = await enqueue_and_dispatch(
        cafe_id,
        "invoice",
        order_id,
        "create_invoice",
        inv_payload,
        idempotency_key=f"inv_resync_{cafe_id}_{order_id}_{db.now_ms()}",
    )
    return {"ok": ok, "error": err, "response": resp, "order": db.get_order(cafe_id, order_id)}


async def push_full_catalog_to_hami(cafe_id: str) -> Dict[str, Any]:
    settings = db.get_hami_settings(cafe_id)
    if settings.get("mode") == "disabled":
        return {"ok": False, "error": "اتصال حامی غیرفعال است."}

    cfg = db.get_site_config(cafe_id)
    merged = get_merged_catalog(cafe_id, cfg)
    cat_ok = 0
    prod_ok = 0
    failed = 0

    for c in merged["categories"]:
        cm = db.get_mapping(cafe_id, "category", c["id"], "")
        ok, _, _ = await enqueue_and_dispatch(
            cafe_id,
            "category",
            c["id"],
            "upsert_category",
            {
                "branchId": settings.get("branchId", "1"),
                "localId": c["id"],
                "hamiId": cm["hamiId"] if cm else "",
                "code": (cm["hamiCode"] if cm else "") or c["id"],
                "name": c["name"],
                "enName": c.get("enName", ""),
                "hidden": bool(c.get("hidden", False)),
            },
        )
        if ok:
            cat_ok += 1
        else:
            failed += 1

    for it in merged["items"]:
        units = it["variants"] if it.get("variants") else [None]
        for v in units:
            payload = _build_product_payload(cafe_id, it, settings, v, None)
            eid = f"{it['id']}:{v['key']}" if v else it["id"]
            ok, _, _ = await enqueue_and_dispatch(cafe_id, "product", eid, "upsert_product", payload)
            if ok:
                prod_ok += 1
            else:
                failed += 1

    return {
        "ok": failed == 0,
        "categoriesSynced": cat_ok,
        "productsSynced": prod_ok,
        "failed": failed,
    }


def _apply_incoming_product_patch(
    cafe_id: str,
    cfg: Dict[str, Any],
    merged: Dict[str, Any],
    settings: Dict[str, Any],
    prod_data: Dict[str, Any],
) -> bool:
    """Apply an incoming Hami product/price/availability update onto site config."""
    hid = str(prod_data.get("hamiId") or prod_data.get("id") or "")
    hcode = str(prod_data.get("code") or prod_data.get("hamiCode") or "")
    local_id = str(prod_data.get("localId") or "")
    variant_key = str(prod_data.get("variantKey") or "")
    pname = str(prod_data.get("name") or "")

    # Resolve local item & variant via mapping, localId, or normalized name
    m = None
    if not local_id:
        m = db.find_local_by_hami_ref(cafe_id, "product", hid, hcode)
        if m:
            local_id = m["localId"]
            variant_key = m["variantKey"]
    items_by_id = {it["id"]: it for it in merged["items"]}
    target = items_by_id.get(local_id)

    if not target and pname:
        np = norm_fa(pname)
        for it in merged["items"]:
            if norm_fa(it["name"]) == np:
                target = it
                local_id = it["id"]
                break
            for v in it.get("variants") or []:
                full_vn = norm_fa(f"{it['name']} ({v['label']})")
                if full_vn == np:
                    target = it
                    local_id = it["id"]
                    variant_key = v["key"]
                    break
            if target:
                break

    if not target:
        if not settings.get("addNewProductsOnPull", False) or not pname:
            return False
        new_id = f"hami_{hcode or hid or db.now_ms()}"
        raw_price = prod_data.get("price") if prod_data.get("price") is not None else prod_data.get("priceRial")
        site_price = hami_adapter.hami_to_site_price(raw_price, settings) if raw_price is not None else 0
        cat_id = str(prod_data.get("categoryId") or (merged["categories"][0]["id"] if merged["categories"] else "general"))
        cfg.setdefault("customItems", []).insert(
            0,
            {
                "id": new_id,
                "categoryId": cat_id,
                "name": pname,
                "description": str(prod_data.get("description") or ""),
                "price": site_price,
                "image": "../shared-images/espresso.jpg",
                "available": prod_data.get("available", True) is not False,
                "hidden": prod_data.get("active", True) is False,
                "hamiCode": hcode or hid,
            },
        )
        db.upsert_mapping(cafe_id, "product", new_id, "", hid, hcode or hid, {"name": pname})
        return True

    # Update mapping
    if hid or hcode:
        db.upsert_mapping(cafe_id, "product", target["id"], variant_key, hid, hcode, {"name": target["name"]})

    changed = False
    raw_price = prod_data.get("price") if prod_data.get("price") is not None else prod_data.get("priceRial")
    new_site_price = hami_adapter.hami_to_site_price(raw_price, settings) if raw_price is not None else None
    new_avail = prod_data.get("available") if "available" in prod_data else None
    new_active = prod_data.get("active") if "active" in prod_data else None

    if target.get("isCustom"):
        for ci in cfg.get("customItems") or []:
            if ci.get("id") != target["id"]:
                continue
            if variant_key and isinstance(ci.get("variants"), list):
                vi = int(variant_key[1:]) if variant_key.startswith("v") and variant_key[1:].isdigit() else -1
                if 0 <= vi < len(ci["variants"]) and new_site_price is not None and ci["variants"][vi].get("price") != new_site_price:
                    ci["variants"][vi]["price"] = new_site_price
                    changed = True
            elif new_site_price is not None and ci.get("price") != new_site_price:
                ci["price"] = new_site_price
                changed = True
            if new_avail is not None and bool(ci.get("available", True)) != bool(new_avail):
                ci["available"] = bool(new_avail)
                changed = True
            if new_active is not None and bool(ci.get("hidden", False)) != (not bool(new_active)):
                ci["hidden"] = not bool(new_active)
                changed = True
    else:
        item_ov = cfg.setdefault("itemOverrides", {})
        ov = dict(item_ov.get(target["id"]) or {})
        if variant_key and target.get("variants"):
            cur_vars = [dict(v) for v in (ov.get("variants") if isinstance(ov.get("variants"), list) else target["variants"])]
            vi = int(variant_key[1:]) if variant_key.startswith("v") and variant_key[1:].isdigit() else -1
            if 0 <= vi < len(cur_vars) and new_site_price is not None and parse_price(cur_vars[vi].get("price")) != new_site_price:
                cur_vars[vi]["price"] = new_site_price
                ov["variants"] = cur_vars
                ov["price"] = cur_vars[0]["price"]
                changed = True
        elif new_site_price is not None and parse_price(ov.get("price", target["price"])) != new_site_price:
            ov["price"] = new_site_price
            changed = True
        if new_avail is not None and bool(ov.get("available", target.get("available", True))) != bool(new_avail):
            ov["available"] = bool(new_avail)
            changed = True
        if new_active is not None and bool(ov.get("hidden", target.get("hidden", False))) != (not bool(new_active)):
            ov["hidden"] = not bool(new_active)
            changed = True
        if changed:
            item_ov[target["id"]] = ov

    return changed


async def pull_catalog_from_hami(cafe_id: str) -> Dict[str, Any]:
    settings = db.get_hami_settings(cafe_id)
    if settings.get("mode") == "disabled":
        return {"ok": False, "error": "اتصال حامی غیرفعال است."}

    ok_p, _, resp_p, err_p = await hami_adapter.call_hami(cafe_id, "list_products", "GET", "productsList")
    if not ok_p:
        return {"ok": False, "error": err_p or "خطا در دریافت لیست کالاهای حامی"}

    products = resp_p.get("products") or resp_p.get("items") or resp_p.get("data") or []
    cfg = db.get_site_config(cafe_id)
    merged = get_merged_catalog(cafe_id, cfg)
    updated_count = 0

    for p in products:
        if isinstance(p, dict) and _apply_incoming_product_patch(cafe_id, cfg, merged, settings, p):
            updated_count += 1

    if updated_count > 0:
        saved = db.save_site_config(cafe_id, cfg)
        await diff_and_sync_config(cafe_id, cfg, saved, origin="hami")

    _touch_last_sync(cafe_id)
    return {"ok": True, "fetched": len(products), "updated": updated_count}


async def pull_invoices_from_hami(cafe_id: str) -> Dict[str, Any]:
    settings = db.get_hami_settings(cafe_id)
    if settings.get("mode") == "disabled":
        return {"ok": False, "error": "اتصال حامی غیرفعال است."}

    ok, _, resp, err = await hami_adapter.call_hami(cafe_id, "list_invoices", "GET", "invoicesList")
    if not ok:
        return {"ok": False, "error": err or "خطا در دریافت وضعیت فاکتورها از حامی"}

    invs = resp.get("invoices") or resp.get("data") or []
    local_orders = db.get_orders(cafe_id)
    by_hid = {o["hamiInvoiceId"]: o for o in local_orders if o.get("hamiInvoiceId")}
    by_lid = {o["id"]: o for o in local_orders}
    updated = 0

    for inv in invs:
        if not isinstance(inv, dict):
            continue
        hid = str(inv.get("hamiInvoiceId") or inv.get("invoiceId") or "")
        lid = str(inv.get("localOrderId") or inv.get("externalOrderId") or "")
        ord_obj = by_hid.get(hid) or by_lid.get(lid)
        if not ord_obj:
            continue
        hst = str(inv.get("status") or "")
        patch: Dict[str, Any] = {}
        if hst == "confirmed" and ord_obj.get("hamiStatus") != "confirmed":
            patch["hamiStatus"] = "confirmed"
            patch["hamiConfirmedAt"] = str(inv.get("confirmedAt") or db.now_iso())
            patch["hamiRejectReason"] = ""
            if ord_obj.get("status") == "new":
                patch["status"] = "preparing"
        elif hst == "rejected" and ord_obj.get("hamiStatus") != "rejected":
            patch["hamiStatus"] = "rejected"
            patch["hamiRejectedAt"] = str(inv.get("rejectedAt") or db.now_iso())
            patch["hamiRejectReason"] = str(inv.get("rejectReason") or "رد شده در نرم‌افزار حامی")
            patch["status"] = "cancelled"
        elif hst in ("ready", "served") and ord_obj.get("status") != hst:
            patch["status"] = hst
        if patch:
            db.update_order_fields(cafe_id, ord_obj["id"], patch)
            updated += 1

    if updated > 0:
        EVENT_HUB.publish(cafe_id, "orders-updated", {"origin": "hami", "updated": updated})
    _touch_last_sync(cafe_id)
    return {"ok": True, "checked": len(invs), "updated": updated}


def verify_webhook_auth(cafe_id: str, raw_body: bytes, signature_hdr: str, secret_hdr: str) -> bool:
    settings = db.get_hami_settings(cafe_id)
    expected_secret = str(settings.get("webhookSecret") or "").strip()
    if not expected_secret:
        return True
    if secret_hdr and hmac.compare_digest(secret_hdr.strip(), expected_secret):
        return True
    if signature_hdr:
        sig = signature_hdr.strip()
        if sig.startswith("sha256="):
            sig = sig[7:]
        calc = hmac.new(expected_secret.encode("utf-8"), raw_body, hashlib.sha256).hexdigest()
        if hmac.compare_digest(sig.lower(), calc.lower()):
            return True
    return False


async def handle_webhook_event(cafe_id: str, event_type: str, data: Dict[str, Any]) -> Dict[str, Any]:
    """Process inbound Hami POS webhook (price, stock, product, category, invoice confirm/reject)."""
    t0 = time.perf_counter()
    settings = db.get_hami_settings(cafe_id)
    ev = str(event_type or data.get("event") or "").strip()
    payload = data.get("data") if isinstance(data.get("data"), dict) else data
    result: Dict[str, Any] = {"ok": True, "event": ev, "updated": False}

    if ev in ("product.updated", "price.updated", "product.availability_changed"):
        cfg = db.get_site_config(cafe_id)
        merged = get_merged_catalog(cafe_id, cfg)
        if _apply_incoming_product_patch(cafe_id, cfg, merged, settings, payload):
            saved = db.save_site_config(cafe_id, cfg)
            await diff_and_sync_config(cafe_id, cfg, saved, origin="hami")
            result["updated"] = True
    elif ev == "prices.bulk_updated":
        items = payload.get("items") or []
        cfg = db.get_site_config(cafe_id)
        merged = get_merged_catalog(cafe_id, cfg)
        cnt = 0
        for p in items:
            if isinstance(p, dict) and _apply_incoming_product_patch(cafe_id, cfg, merged, settings, p):
                cnt += 1
        if cnt > 0:
            saved = db.save_site_config(cafe_id, cfg)
            await diff_and_sync_config(cafe_id, cfg, saved, origin="hami")
            result["updated"] = True
            result["count"] = cnt
    elif ev in ("invoice.confirmed", "invoice.rejected", "invoice.status_changed"):
        hid = str(payload.get("hamiInvoiceId") or payload.get("invoiceId") or "")
        lid = str(payload.get("localOrderId") or payload.get("externalOrderId") or "")
        target_order = None
        for o in db.get_orders(cafe_id):
            if (hid and o.get("hamiInvoiceId") == hid) or (lid and o.get("id") == lid):
                target_order = o
                break
        if target_order:
            patch: Dict[str, Any] = {}
            if ev == "invoice.confirmed":
                patch = {
                    "hamiStatus": "confirmed",
                    "hamiConfirmedAt": str(payload.get("confirmedAt") or db.now_iso()),
                    "hamiRejectReason": "",
                    "status": "preparing" if target_order.get("status") == "new" else target_order.get("status"),
                }
            elif ev == "invoice.rejected":
                patch = {
                    "hamiStatus": "rejected",
                    "hamiRejectedAt": str(payload.get("rejectedAt") or db.now_iso()),
                    "hamiRejectReason": str(payload.get("rejectReason") or payload.get("reasonText") or "رد شده توسط حامی"),
                    "status": "cancelled",
                }
            else:
                st = str(payload.get("status") or "")
                if st in ("new", "preparing", "ready", "served", "cancelled"):
                    patch = {"status": st}
            if patch:
                db.update_order_fields(cafe_id, target_order["id"], patch)
                EVENT_HUB.publish(cafe_id, "orders-updated", {"orderId": target_order["id"], "origin": "hami", **patch})
                result["updated"] = True
                result["orderId"] = target_order["id"]

    dur_ms = int((time.perf_counter() - t0) * 1000)
    db.add_sync_log(
        cafe_id=cafe_id,
        direction="inbound",
        action=f"webhook:{ev}",
        method="POST",
        url=f"/api/sites/{cafe_id}/hami/webhook",
        request_data=data,
        response_status=200,
        response_data=result,
        duration_ms=dur_ms,
        ok=True,
    )
    EVENT_HUB.publish(cafe_id, "hami-updated", {"event": ev})
    return result


async def auto_match_mappings(cafe_id: str) -> List[Dict[str, Any]]:
    """Match site products & categories against live/mock Hami items by SKU or normalized Persian name."""
    cfg = db.get_site_config(cafe_id)
    merged = get_merged_catalog(cafe_id, cfg)
    ok_p, _, resp_p, _ = await hami_adapter.call_hami(cafe_id, "list_products", "GET", "productsList")
    ok_c, _, resp_c, _ = await hami_adapter.call_hami(cafe_id, "list_categories", "GET", "categoriesList")

    hami_prods = resp_p.get("products", []) if ok_p else []
    hami_cats = resp_c.get("categories", []) if ok_c else []

    h_cat_by_name = {norm_fa(c.get("name")): c for c in hami_cats if c.get("name")}
    h_prod_by_name = {norm_fa(p.get("name")): p for p in hami_prods if p.get("name")}
    h_prod_by_code = {str(p.get("code") or p.get("hamiCode")): p for p in hami_prods if p.get("code") or p.get("hamiCode")}

    for c in merged["categories"]:
        hc = h_cat_by_name.get(norm_fa(c["name"]))
        if hc:
            db.upsert_mapping(cafe_id, "category", c["id"], "", str(hc.get("hamiId") or ""), str(hc.get("code") or ""), {"name": c["name"]})

    for it in merged["items"]:
        units = it["variants"] if it.get("variants") else [None]
        for v in units:
            vkey = v["key"] if v else ""
            full_name = f"{it['name']} ({v['label']})" if v and v.get("label") else it["name"]
            cur = db.get_mapping(cafe_id, "product", it["id"], vkey)
            code_guess = (cur["hamiCode"] if cur else "") or it.get("hamiCode") or (f"{it['id']}_{vkey}" if vkey else it["id"])
            hp = h_prod_by_code.get(code_guess) or h_prod_by_name.get(norm_fa(full_name))
            if hp:
                db.upsert_mapping(
                    cafe_id,
                    "product",
                    it["id"],
                    vkey,
                    str(hp.get("hamiId") or ""),
                    str(hp.get("code") or code_guess),
                    {"name": full_name},
                )
            elif not cur:
                db.upsert_mapping(cafe_id, "product", it["id"], vkey, "", code_guess, {"name": full_name})

    return db.get_hami_mappings(cafe_id)


async def retry_queue(cafe_id: str, job_id: Optional[int] = None) -> Dict[str, Any]:
    queue = db.get_sync_queue(cafe_id, limit=200)
    targets = [j for j in queue if (job_id is not None and j["id"] == job_id) or (job_id is None and j["status"] in ("pending", "retrying", "failed"))]
    succeeded = 0
    failed = 0
    for j in targets:
        ok, _, _ = await dispatch_job(j)
        if ok:
            succeeded += 1
        else:
            failed += 1
    return {"ok": failed == 0, "processed": len(targets), "succeeded": succeeded, "failed": failed}


async def background_worker(stop_event: asyncio.Event) -> None:
    """Periodic worker for due retry jobs and optional Hami pull polling."""
    last_pull: Dict[str, float] = {}
    while not stop_event.is_set():
        try:
            due = db.get_due_sync_jobs(limit=15)
            for job in due:
                if stop_event.is_set():
                    break
                await dispatch_job(job)

            now_t = time.time()
            for cid in active_sites().keys():
                settings = db.get_hami_settings(cid)
                interval = int(settings.get("pullIntervalSec") or 0)
                if settings.get("mode") != "disabled" and interval >= 15:
                    if now_t - last_pull.get(cid, 0.0) >= interval:
                        last_pull[cid] = now_t
                        await pull_catalog_from_hami(cid)
                        await pull_invoices_from_hami(cid)
        except Exception:
            pass
        try:
            await asyncio.wait_for(stop_event.wait(), timeout=5.0)
        except asyncio.TimeoutError:
            pass
