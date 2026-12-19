"""Built-in realistic Mock Hami POS (نرم‌افزار رستورانی حامی) server engine for end-to-end testing."""

from __future__ import annotations

import json
import secrets
import time
from typing import Any, Dict, List, Optional, Tuple

from . import db
from .site_registry import SITES, norm_fa


def _camel_get(d: Dict[str, Any], *keys: str, default: Any = None) -> Any:
    """Case-insensitive lookup supporting both standardCamel and HamiPascal payloads."""
    if not isinstance(d, dict):
        return default
    lowered = {str(k).lower(): v for k, v in d.items()}
    for k in keys:
        if k in d and d[k] is not None:
            return d[k]
        lk = k.lower()
        if lk in lowered and lowered[lk] is not None:
            return lowered[lk]
    return default


def _ensure_state(conn: Any, cafe_id: str) -> Dict[str, Any]:
    row = conn.execute("SELECT * FROM mock_hami_state WHERE cafe_id=?", (cafe_id,)).fetchone()
    if row:
        return dict(row)
    ts = db.now_iso()
    conn.execute(
        "INSERT INTO mock_hami_state (cafe_id, offline, seq, updated_at) VALUES (?, 0, 1000, ?)",
        (cafe_id, ts),
    )
    conn.commit()
    return {"cafe_id": cafe_id, "offline": 0, "seq": 1000, "updated_at": ts}


def _next_seq(conn: Any, cafe_id: str) -> int:
    st = _ensure_state(conn, cafe_id)
    nxt = int(st.get("seq") or 1000) + 1
    conn.execute(
        "UPDATE mock_hami_state SET seq=?, updated_at=? WHERE cafe_id=?",
        (nxt, db.now_iso(), cafe_id),
    )
    return nxt


def is_offline(cafe_id: str) -> bool:
    db.init_db()
    with db._DB_LOCK:
        conn = db._connect()
        try:
            st = _ensure_state(conn, cafe_id)
            return bool(st.get("offline"))
        finally:
            conn.close()


def set_offline(cafe_id: str, offline: bool) -> bool:
    db.init_db()
    with db._DB_LOCK:
        conn = db._connect()
        try:
            _ensure_state(conn, cafe_id)
            conn.execute(
                "UPDATE mock_hami_state SET offline=?, updated_at=? WHERE cafe_id=?",
                (1 if offline else 0, db.now_iso(), cafe_id),
            )
            conn.commit()
            return offline
        finally:
            conn.close()


def get_full_state(cafe_id: str) -> Dict[str, Any]:
    db.init_db()
    with db._DB_LOCK:
        conn = db._connect()
        try:
            st = _ensure_state(conn, cafe_id)
            cats = [
                {
                    "hamiId": r["hami_id"],
                    "localId": r["local_id"],
                    "code": r["code"],
                    "name": r["name"],
                    "hidden": bool(r["hidden"]),
                    "updatedAt": r["updated_at"],
                }
                for r in conn.execute(
                    "SELECT * FROM mock_hami_categories WHERE cafe_id=? ORDER BY updated_at DESC",
                    (cafe_id,),
                ).fetchall()
            ]
            prods = [
                {
                    "hamiId": r["hami_id"],
                    "localId": r["local_id"],
                    "variantKey": r["variant_key"],
                    "code": r["code"],
                    "name": r["name"],
                    "categoryId": r["category_id"],
                    "priceRial": int(r["price_rial"]),
                    "available": bool(r["available"]),
                    "active": bool(r["active"]),
                    "description": r["description"],
                    "updatedAt": r["updated_at"],
                }
                for r in conn.execute(
                    "SELECT * FROM mock_hami_products WHERE cafe_id=? ORDER BY updated_at DESC",
                    (cafe_id,),
                ).fetchall()
            ]
            invs = []
            for r in conn.execute(
                "SELECT * FROM mock_hami_invoices WHERE cafe_id=? ORDER BY created_at DESC",
                (cafe_id,),
            ).fetchall():
                payload = json.loads(r["payload_json"] or "{}")
                invs.append(
                    {
                        "hamiInvoiceId": r["hami_invoice_id"],
                        "invoiceNumber": r["invoice_number"],
                        "localOrderId": r["local_order_id"],
                        "localOrderCode": r["local_order_code"],
                        "status": r["status"],
                        "rejectReason": r["reject_reason"] or "",
                        "confirmedAt": r["confirmed_at"] or "",
                        "rejectedAt": r["rejected_at"] or "",
                        "createdAt": r["created_at"],
                        "updatedAt": r["updated_at"],
                        "payload": payload,
                    }
                )
            custs = [
                {
                    "hamiCustomerId": r["hami_customer_id"],
                    "phone": r["phone"],
                    "name": r["name"],
                    "address": r["address"],
                    "ordersCount": int(r["orders_count"]),
                    "updatedAt": r["updated_at"],
                }
                for r in conn.execute(
                    "SELECT * FROM mock_hami_customers WHERE cafe_id=? ORDER BY updated_at DESC",
                    (cafe_id,),
                ).fetchall()
            ]
            return {
                "cafeId": cafe_id,
                "offline": bool(st.get("offline")),
                "categories": cats,
                "products": prods,
                "invoices": invs,
                "customers": custs,
                "tables": [
                    {"id": f"T-{i}", "name": f"میز {i}", "status": "free"}
                    for i in range(1, 13)
                ],
            }
        finally:
            conn.close()


def dispatch(cafe_id: str, action: str, payload: Optional[Dict[str, Any]] = None) -> Tuple[int, Dict[str, Any]]:
    """Execute an operation against the in-process Mock Hami POS database."""
    db.init_db()
    data = payload if isinstance(payload, dict) else {}

    with db._DB_LOCK:
        conn = db._connect()
        try:
            st = _ensure_state(conn, cafe_id)
            if st.get("offline"):
                return 503, {
                    "ok": False,
                    "error": "شبیه‌ساز حامی در حالت آفلاین است (Simulated POS Offline)",
                    "code": "POS_OFFLINE",
                }

            ts = db.now_iso()

            if action == "health":
                return 200, {
                    "ok": True,
                    "service": "HamiPOS-Mock-Gateway",
                    "version": "2.4.0",
                    "cafeId": cafe_id,
                    "branchId": str(_camel_get(data, "branchId", default="1")),
                    "timestamp": ts,
                }

            if action == "list_categories":
                rows = conn.execute(
                    "SELECT * FROM mock_hami_categories WHERE cafe_id=? ORDER BY name",
                    (cafe_id,),
                ).fetchall()
                return 200, {
                    "ok": True,
                    "categories": [
                        {
                            "hamiId": r["hami_id"],
                            "localId": r["local_id"],
                            "code": r["code"],
                            "name": r["name"],
                            "hidden": bool(r["hidden"]),
                        }
                        for r in rows
                    ],
                }

            if action == "upsert_category":
                local_id = str(_camel_get(data, "localId", "externalId", default=""))
                hami_id = str(_camel_get(data, "hamiId", "categoryId", default=""))
                code = str(_camel_get(data, "code", "hamiCode", default=""))
                name = str(_camel_get(data, "name", "title", default="دسته‌بندی"))
                hidden = 1 if _camel_get(data, "hidden", default=False) else 0

                if not hami_id and local_id:
                    existing = conn.execute(
                        "SELECT hami_id FROM mock_hami_categories WHERE cafe_id=? AND local_id=?",
                        (cafe_id, local_id),
                    ).fetchone()
                    if existing:
                        hami_id = existing["hami_id"]
                if not hami_id:
                    seq = _next_seq(conn, cafe_id)
                    hami_id = f"HCAT-{cafe_id[:3].upper()}-{seq}"
                if not code:
                    code = hami_id

                conn.execute(
                    """
                    INSERT INTO mock_hami_categories (cafe_id, hami_id, local_id, code, name, hidden, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(cafe_id, hami_id) DO UPDATE SET
                        local_id=CASE WHEN excluded.local_id != '' THEN excluded.local_id ELSE mock_hami_categories.local_id END,
                        code=excluded.code,
                        name=excluded.name,
                        hidden=excluded.hidden,
                        updated_at=excluded.updated_at
                    """,
                    (cafe_id, hami_id, local_id, code, name, hidden, ts),
                )
                conn.commit()
                return 200, {
                    "ok": True,
                    "hamiId": hami_id,
                    "code": code,
                    "name": name,
                    "hidden": bool(hidden),
                }

            if action == "list_products":
                rows = conn.execute(
                    "SELECT * FROM mock_hami_products WHERE cafe_id=? ORDER BY updated_at DESC",
                    (cafe_id,),
                ).fetchall()
                return 200, {
                    "ok": True,
                    "products": [
                        {
                            "hamiId": r["hami_id"],
                            "localId": r["local_id"],
                            "variantKey": r["variant_key"],
                            "code": r["code"],
                            "name": r["name"],
                            "categoryId": r["category_id"],
                            "price": int(r["price_rial"]),
                            "available": bool(r["available"]),
                            "active": bool(r["active"]),
                            "description": r["description"],
                        }
                        for r in rows
                    ],
                }

            if action == "upsert_product":
                local_id = str(_camel_get(data, "localId", "externalId", default=""))
                variant_key = str(_camel_get(data, "variantKey", default=""))
                hami_id = str(_camel_get(data, "hamiId", "productId", default=""))
                code = str(_camel_get(data, "code", "hamiCode", "sku", default=""))
                name = str(_camel_get(data, "name", "title", default="کالا"))
                cat_id = str(_camel_get(data, "hamiCategoryId", "categoryId", default=""))
                price_rial = int(_camel_get(data, "price", "priceRial", "unitPrice", default=0) or 0)
                available = 1 if _camel_get(data, "available", default=True) is not False else 0
                active = 1 if _camel_get(data, "active", default=True) is not False else 0
                desc = str(_camel_get(data, "description", default=""))

                if not hami_id and local_id:
                    existing = conn.execute(
                        "SELECT hami_id, code FROM mock_hami_products WHERE cafe_id=? AND local_id=? AND variant_key=?",
                        (cafe_id, local_id, variant_key),
                    ).fetchone()
                    if existing:
                        hami_id = existing["hami_id"]
                        if not code:
                            code = existing["code"]
                if not hami_id:
                    seq = _next_seq(conn, cafe_id)
                    hami_id = f"HPRD-{cafe_id[:3].upper()}-{seq}"
                if not code:
                    code = hami_id

                conn.execute(
                    """
                    INSERT INTO mock_hami_products (
                        cafe_id, hami_id, local_id, variant_key, code, name,
                        category_id, price_rial, available, active, description, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(cafe_id, hami_id) DO UPDATE SET
                        local_id=CASE WHEN excluded.local_id != '' THEN excluded.local_id ELSE mock_hami_products.local_id END,
                        variant_key=excluded.variant_key,
                        code=excluded.code,
                        name=excluded.name,
                        category_id=excluded.category_id,
                        price_rial=excluded.price_rial,
                        available=excluded.available,
                        active=excluded.active,
                        description=excluded.description,
                        updated_at=excluded.updated_at
                    """,
                    (cafe_id, hami_id, local_id, variant_key, code, name, cat_id, price_rial, available, active, desc, ts),
                )
                conn.commit()
                return 200, {
                    "ok": True,
                    "hamiId": hami_id,
                    "code": code,
                    "name": name,
                    "price": price_rial,
                    "available": bool(available),
                    "active": bool(active),
                }

            if action == "deactivate_product":
                hami_id = str(_camel_get(data, "hamiId", "productId", default=""))
                local_id = str(_camel_get(data, "localId", default=""))
                if hami_id:
                    conn.execute(
                        "UPDATE mock_hami_products SET active=0, updated_at=? WHERE cafe_id=? AND hami_id=?",
                        (ts, cafe_id, hami_id),
                    )
                elif local_id:
                    conn.execute(
                        "UPDATE mock_hami_products SET active=0, updated_at=? WHERE cafe_id=? AND local_id=?",
                        (ts, cafe_id, local_id),
                    )
                conn.commit()
                return 200, {"ok": True, "hamiId": hami_id, "active": False}

            if action == "update_price":
                hami_id = str(_camel_get(data, "hamiId", "productId", default=""))
                local_id = str(_camel_get(data, "localId", default=""))
                variant_key = str(_camel_get(data, "variantKey", default=""))
                new_price = int(_camel_get(data, "price", "priceRial", default=0) or 0)
                if hami_id:
                    cur = conn.execute(
                        "UPDATE mock_hami_products SET price_rial=?, updated_at=? WHERE cafe_id=? AND hami_id=?",
                        (new_price, ts, cafe_id, hami_id),
                    )
                else:
                    cur = conn.execute(
                        "UPDATE mock_hami_products SET price_rial=?, updated_at=? WHERE cafe_id=? AND local_id=? AND variant_key=?",
                        (new_price, ts, cafe_id, local_id, variant_key),
                    )
                if cur.rowcount == 0 and _camel_get(data, "name"):
                    # Auto-create product if not yet pushed
                    return dispatch(cafe_id, "upsert_product", data)
                conn.commit()
                return 200, {"ok": True, "hamiId": hami_id, "price": new_price}

            if action == "bulk_update_prices":
                entries = _camel_get(data, "items", "prices", default=[])
                updated = 0
                for ent in entries or []:
                    if not isinstance(ent, dict):
                        continue
                    hid = str(_camel_get(ent, "hamiId", "productId", default=""))
                    lid = str(_camel_get(ent, "localId", default=""))
                    vk = str(_camel_get(ent, "variantKey", default=""))
                    pr = int(_camel_get(ent, "price", "priceRial", default=0) or 0)
                    if hid:
                        cur = conn.execute(
                            "UPDATE mock_hami_products SET price_rial=?, updated_at=? WHERE cafe_id=? AND hami_id=?",
                            (pr, ts, cafe_id, hid),
                        )
                    else:
                        cur = conn.execute(
                            "UPDATE mock_hami_products SET price_rial=?, updated_at=? WHERE cafe_id=? AND local_id=? AND variant_key=?",
                            (pr, ts, cafe_id, lid, vk),
                        )
                    if cur.rowcount == 0 and _camel_get(ent, "name"):
                        seq = _next_seq(conn, cafe_id)
                        new_hid = hid or f"HPRD-{cafe_id[:3].upper()}-{seq}"
                        conn.execute(
                            """
                            INSERT INTO mock_hami_products (
                                cafe_id, hami_id, local_id, variant_key, code, name,
                                category_id, price_rial, available, active, description, updated_at
                            )
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, '', ?)
                            """,
                            (
                                cafe_id,
                                new_hid,
                                lid,
                                vk,
                                str(_camel_get(ent, "code", default=new_hid)),
                                str(_camel_get(ent, "name", default="کالا")),
                                str(_camel_get(ent, "hamiCategoryId", "categoryId", default="")),
                                pr,
                                1 if _camel_get(ent, "available", default=True) is not False else 0,
                                ts,
                            ),
                        )
                        updated += 1
                    else:
                        updated += cur.rowcount
                conn.commit()
                return 200, {"ok": True, "updatedCount": updated}

            if action == "update_availability":
                hami_id = str(_camel_get(data, "hamiId", "productId", default=""))
                local_id = str(_camel_get(data, "localId", default=""))
                variant_key = str(_camel_get(data, "variantKey", default=""))
                avail = 1 if _camel_get(data, "available", default=True) else 0
                if hami_id:
                    cur = conn.execute(
                        "UPDATE mock_hami_products SET available=?, updated_at=? WHERE cafe_id=? AND hami_id=?",
                        (avail, ts, cafe_id, hami_id),
                    )
                else:
                    cur = conn.execute(
                        "UPDATE mock_hami_products SET available=?, updated_at=? WHERE cafe_id=? AND local_id=? AND variant_key=?",
                        (avail, ts, cafe_id, local_id, variant_key),
                    )
                if cur.rowcount == 0 and _camel_get(data, "name"):
                    return dispatch(cafe_id, "upsert_product", data)
                conn.commit()
                return 200, {"ok": True, "hamiId": hami_id, "available": bool(avail)}

            if action == "create_invoice":
                idemp = str(_camel_get(data, "idempotencyKey", "externalOrderId", default=""))
                local_order_id = str(_camel_get(data, "externalOrderId", "localOrderId", default=""))
                local_order_code = str(_camel_get(data, "externalOrderCode", "orderCode", default=""))
                if idemp:
                    existing = conn.execute(
                        "SELECT * FROM mock_hami_invoices WHERE cafe_id=? AND idempotency_key=?",
                        (cafe_id, idemp),
                    ).fetchone()
                    if existing:
                        return 200, {
                            "ok": True,
                            "duplicate": True,
                            "hamiInvoiceId": existing["hami_invoice_id"],
                            "invoiceNumber": existing["invoice_number"],
                            "status": existing["status"],
                        }

                seq = _next_seq(conn, cafe_id)
                hami_inv_id = f"HINV-{cafe_id[:3].upper()}-{seq}"
                inv_number = f"H-{seq}"
                initial_status = str(_camel_get(data, "initialStatus", default="pending_confirmation"))
                if initial_status not in ("pending_confirmation", "confirmed"):
                    initial_status = "pending_confirmation"
                conf_at = ts if initial_status == "confirmed" else ""
                conn.execute(
                    """
                    INSERT INTO mock_hami_invoices (
                        cafe_id, hami_invoice_id, invoice_number, idempotency_key,
                        local_order_id, local_order_code, status, reject_reason,
                        payload_json, confirmed_at, rejected_at, created_at, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, '', ?, ?)
                    """,
                    (
                        cafe_id,
                        hami_inv_id,
                        inv_number,
                        idemp,
                        local_order_id,
                        local_order_code,
                        initial_status,
                        json.dumps(data, ensure_ascii=False),
                        conf_at,
                        ts,
                        ts,
                    ),
                )
                conn.commit()
                return 201, {
                    "ok": True,
                    "hamiInvoiceId": hami_inv_id,
                    "invoiceNumber": inv_number,
                    "status": initial_status,
                    "createdAt": ts,
                }

            if action == "get_invoice":
                hid = str(_camel_get(data, "hamiInvoiceId", "invoiceId", default=""))
                row = conn.execute(
                    "SELECT * FROM mock_hami_invoices WHERE cafe_id=? AND hami_invoice_id=?",
                    (cafe_id, hid),
                ).fetchone()
                if not row:
                    return 404, {"ok": False, "error": "فاکتور در شبیه‌ساز حامی پیدا نشد."}
                return 200, {
                    "ok": True,
                    "hamiInvoiceId": row["hami_invoice_id"],
                    "invoiceNumber": row["invoice_number"],
                    "localOrderId": row["local_order_id"],
                    "status": row["status"],
                    "rejectReason": row["reject_reason"] or "",
                    "confirmedAt": row["confirmed_at"] or "",
                    "rejectedAt": row["rejected_at"] or "",
                }

            if action == "list_invoices":
                rows = conn.execute(
                    "SELECT * FROM mock_hami_invoices WHERE cafe_id=? ORDER BY created_at DESC LIMIT 100",
                    (cafe_id,),
                ).fetchall()
                return 200, {
                    "ok": True,
                    "invoices": [
                        {
                            "hamiInvoiceId": r["hami_invoice_id"],
                            "invoiceNumber": r["invoice_number"],
                            "localOrderId": r["local_order_id"],
                            "localOrderCode": r["local_order_code"],
                            "status": r["status"],
                            "rejectReason": r["reject_reason"] or "",
                            "confirmedAt": r["confirmed_at"] or "",
                            "rejectedAt": r["rejected_at"] or "",
                            "updatedAt": r["updated_at"],
                        }
                        for r in rows
                    ],
                }

            if action == "confirm_invoice":
                hid = str(_camel_get(data, "hamiInvoiceId", "invoiceId", default=""))
                row = conn.execute(
                    "SELECT * FROM mock_hami_invoices WHERE cafe_id=? AND hami_invoice_id=?",
                    (cafe_id, hid),
                ).fetchone()
                if not row:
                    return 404, {"ok": False, "error": "فاکتور در حامی پیدا نشد."}
                conn.execute(
                    """
                    UPDATE mock_hami_invoices
                    SET status='confirmed', confirmed_at=?, reject_reason='', updated_at=?
                    WHERE cafe_id=? AND hami_invoice_id=?
                    """,
                    (ts, ts, cafe_id, hid),
                )
                conn.commit()
                return 200, {
                    "ok": True,
                    "hamiInvoiceId": hid,
                    "invoiceNumber": row["invoice_number"],
                    "status": "confirmed",
                    "confirmedAt": ts,
                    "printInKitchen": bool(_camel_get(data, "printInKitchen", default=True)),
                }

            if action == "reject_invoice":
                hid = str(_camel_get(data, "hamiInvoiceId", "invoiceId", default=""))
                reason_code = str(_camel_get(data, "reasonCode", default="other"))
                reason_text = str(_camel_get(data, "reasonText", "reason", default=reason_code))
                row = conn.execute(
                    "SELECT * FROM mock_hami_invoices WHERE cafe_id=? AND hami_invoice_id=?",
                    (cafe_id, hid),
                ).fetchone()
                if not row:
                    return 404, {"ok": False, "error": "فاکتور در حامی پیدا نشد."}
                full_reason = reason_text or reason_code
                conn.execute(
                    """
                    UPDATE mock_hami_invoices
                    SET status='rejected', reject_reason=?, rejected_at=?, updated_at=?
                    WHERE cafe_id=? AND hami_invoice_id=?
                    """,
                    (full_reason, ts, ts, cafe_id, hid),
                )
                conn.commit()
                return 200, {
                    "ok": True,
                    "hamiInvoiceId": hid,
                    "invoiceNumber": row["invoice_number"],
                    "status": "rejected",
                    "rejectReason": full_reason,
                    "rejectedAt": ts,
                }

            if action == "update_invoice_status":
                hid = str(_camel_get(data, "hamiInvoiceId", "invoiceId", default=""))
                new_status = str(_camel_get(data, "status", default="confirmed"))
                row = conn.execute(
                    "SELECT * FROM mock_hami_invoices WHERE cafe_id=? AND hami_invoice_id=?",
                    (cafe_id, hid),
                ).fetchone()
                if not row:
                    return 404, {"ok": False, "error": "فاکتور در حامی پیدا نشد."}
                conn.execute(
                    "UPDATE mock_hami_invoices SET status=?, updated_at=? WHERE cafe_id=? AND hami_invoice_id=?",
                    (new_status, ts, cafe_id, hid),
                )
                conn.commit()
                return 200, {"ok": True, "hamiInvoiceId": hid, "status": new_status}

            if action == "upsert_customer":
                phone = str(_camel_get(data, "phone", "mobile", default="")).strip()
                if not phone:
                    return 400, {"ok": False, "error": "شماره موبایل الزامی است."}
                name = str(_camel_get(data, "name", "fullName", default=""))
                address = str(_camel_get(data, "address", default=""))
                existing = conn.execute(
                    "SELECT * FROM mock_hami_customers WHERE cafe_id=? AND phone=?",
                    (cafe_id, phone),
                ).fetchone()
                if existing:
                    cid = existing["hami_customer_id"]
                    cnt = int(existing["orders_count"]) + 1
                    conn.execute(
                        """
                        UPDATE mock_hami_customers
                        SET name=CASE WHEN ? != '' THEN ? ELSE name END,
                            address=CASE WHEN ? != '' THEN ? ELSE address END,
                            orders_count=?, updated_at=?
                        WHERE cafe_id=? AND hami_customer_id=?
                        """,
                        (name, name, address, address, cnt, ts, cafe_id, cid),
                    )
                else:
                    seq = _next_seq(conn, cafe_id)
                    cid = f"HCST-{cafe_id[:3].upper()}-{seq}"
                    conn.execute(
                        """
                        INSERT INTO mock_hami_customers (cafe_id, hami_customer_id, phone, name, address, orders_count, updated_at)
                        VALUES (?, ?, ?, ?, ?, 1, ?)
                        """,
                        (cafe_id, cid, phone, name, address, ts),
                    )
                conn.commit()
                return 200, {"ok": True, "hamiCustomerId": cid, "phone": phone, "name": name}

            if action == "list_tables":
                return 200, {
                    "ok": True,
                    "tables": [
                        {"hamiTableId": f"HTBL-{i}", "name": f"میز {i}", "status": "free"}
                        for i in range(1, 13)
                    ],
                }

            return 400, {"ok": False, "error": f"Unknown mock action: {action}"}
        finally:
            conn.close()
