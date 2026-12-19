"""Configurable Hami POS HTTP/Mock adapter, price currency converter, and financial calculator."""

from __future__ import annotations

import base64
import time
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import quote

import httpx

from . import db, mock_hami
from .site_registry import SITES, parse_price

_TOKEN_CACHE: Dict[str, Tuple[str, float]] = {}


def site_to_hami_price(site_price: Any, settings: Dict[str, Any]) -> int:
    """Convert site's displayed price into Hami's configured currency (rial or toman)."""
    p = parse_price(site_price)
    if p <= 0:
        return 0
    mult = int(settings.get("siteToRialMultiplier") or 10)
    rial = p * mult
    if settings.get("hamiCurrency") == "toman":
        return max(0, int(round(rial / 10)))
    return max(0, int(round(rial)))


def hami_to_site_price(hami_price: Any, settings: Dict[str, Any]) -> int:
    """Convert incoming Hami price back into the site's native price scale."""
    p = parse_price(hami_price)
    if p <= 0:
        return 0
    mult = max(1, int(settings.get("siteToRialMultiplier") or 10))
    rial = p * 10 if settings.get("hamiCurrency") == "toman" else p
    return max(0, int(round(rial / mult)))


def compute_order_financials(
    items: List[Dict[str, Any]],
    settings: Dict[str, Any],
    order_type: str = "dine_in",
    discount_amount: int = 0,
) -> Dict[str, int]:
    """Calculate subtotal, discount, VAT, service charge, packaging, delivery, and net total."""
    subtotal = 0
    total_count = 0
    for it in items or []:
        qty = max(1, int(it.get("qty") or 1))
        unit_price = parse_price(it.get("price", 0))
        subtotal += unit_price * qty
        total_count += qty

    discount = max(0, min(subtotal, parse_price(discount_amount)))
    taxable = max(0, subtotal - discount)

    tax_rate = float(settings.get("taxRatePercent") or 0.0)
    service_rate = float(settings.get("serviceChargePercent") or 0.0)
    tax_amount = int(round(taxable * (tax_rate / 100.0))) if tax_rate > 0 else 0
    service_charge = int(round(taxable * (service_rate / 100.0))) if (order_type == "dine_in" and service_rate > 0) else 0

    packaging_fee = int(settings.get("packagingFee") or 0) if order_type in ("takeaway", "delivery") else 0
    delivery_fee = int(settings.get("deliveryFee") or 0) if order_type == "delivery" else 0

    total_price = max(0, taxable + tax_amount + service_charge + packaging_fee + delivery_fee)
    return {
        "totalCount": total_count,
        "subtotalPrice": subtotal,
        "discountAmount": discount,
        "taxAmount": tax_amount,
        "serviceCharge": service_charge,
        "packagingFee": packaging_fee,
        "deliveryFee": delivery_fee,
        "totalPrice": total_price,
    }


def _to_pascal_key(key: str) -> str:
    if not key:
        return key
    return key[0].upper() + key[1:]


def _transform_payload(obj: Any, style: str, custom_map: Dict[str, str]) -> Any:
    if isinstance(obj, list):
        return [_transform_payload(x, style, custom_map) for x in obj]
    if not isinstance(obj, dict):
        return obj
    out: Dict[str, Any] = {}
    for k, v in obj.items():
        nk = k
        if style == "hami_pascal":
            nk = _to_pascal_key(k)
        elif style == "custom_map" and k in custom_map and custom_map[k]:
            nk = str(custom_map[k])
        out[nk] = _transform_payload(v, style, custom_map)
    return out


def format_outgoing_payload(payload: Dict[str, Any], settings: Dict[str, Any]) -> Dict[str, Any]:
    style = str(settings.get("payloadStyle") or "standard_camel")
    if style == "standard_camel":
        return payload
    custom_map = settings.get("customFieldMap") if isinstance(settings.get("customFieldMap"), dict) else {}
    return _transform_payload(payload, style, custom_map)


def _format_endpoint(settings: Dict[str, Any], endpoint_key: str, **params: str) -> str:
    eps = settings.get("endpoints") or db.DEFAULT_ENDPOINTS
    tmpl = eps.get(endpoint_key) or db.DEFAULT_ENDPOINTS.get(endpoint_key) or "/"
    for k, v in params.items():
        tmpl = tmpl.replace("{" + k + "}", quote(str(v or ""), safe=""))
    base = str(settings.get("baseUrl") or "").rstrip("/")
    if not tmpl.startswith("/"):
        tmpl = "/" + tmpl
    return base + tmpl


async def _build_auth_headers(
    client: httpx.AsyncClient,
    cafe_id: str,
    settings: Dict[str, Any],
    force_refresh: bool = False,
) -> Dict[str, str]:
    auth_type = str(settings.get("authType") or "bearer")
    headers: Dict[str, str] = {
        "Accept": "application/json",
        "Content-Type": "application/json",
    }
    extra = settings.get("customHeaders")
    if isinstance(extra, dict):
        for ek, ev in extra.items():
            if ek:
                headers[str(ek)] = str(ev)

    if auth_type == "bearer":
        tok = str(settings.get("apiKey") or "").strip()
        if tok:
            headers["Authorization"] = f"Bearer {tok}"
    elif auth_type == "api_key_header":
        hdr = str(settings.get("apiKeyHeader") or "X-Api-Key").strip() or "X-Api-Key"
        tok = str(settings.get("apiKey") or "").strip()
        if tok:
            headers[hdr] = tok
    elif auth_type == "basic":
        u = str(settings.get("username") or "")
        p = str(settings.get("password") or "")
        b64 = base64.b64encode(f"{u}:{p}".encode("utf-8")).decode("ascii")
        headers["Authorization"] = f"Basic {b64}"
    elif auth_type == "token_exchange":
        cache_key = f"{cafe_id}:{settings.get('baseUrl','')}:{settings.get('username','')}"
        cached = _TOKEN_CACHE.get(cache_key)
        if cached and not force_refresh and cached[1] > time.time():
            headers["Authorization"] = f"Bearer {cached[0]}"
        else:
            auth_url = _format_endpoint(settings, "authToken")
            auth_body = format_outgoing_payload(
                {
                    "username": settings.get("username", ""),
                    "password": settings.get("password", ""),
                    "apiKey": settings.get("apiKey", ""),
                    "branchId": settings.get("branchId", "1"),
                },
                settings,
            )
            resp = await client.post(auth_url, json=auth_body, headers={"Content-Type": "application/json"})
            if resp.status_code < 400:
                rdata = resp.json() if resp.content else {}
                tok = (
                    rdata.get("accessToken")
                    or rdata.get("access_token")
                    or rdata.get("token")
                    or (rdata.get("data") or {}).get("token")
                    or ""
                )
                ttl = int(rdata.get("expiresIn") or rdata.get("expires_in") or 1800)
                if tok:
                    _TOKEN_CACHE[cache_key] = (str(tok), time.time() + max(60, ttl - 30))
                    headers["Authorization"] = f"Bearer {tok}"
    return headers


def _extract_error(resp_data: Any, status_code: int, raw_text: str = "") -> str:
    if isinstance(resp_data, dict):
        for k in ("error", "message", "Message", "detail", "title"):
            if resp_data.get(k):
                return str(resp_data[k])
    if raw_text:
        return f"HTTP {status_code}: {raw_text[:240]}"
    return f"HTTP {status_code}"


async def call_hami(
    cafe_id: str,
    action: str,
    method: str,
    endpoint_key: str,
    payload: Optional[Dict[str, Any]] = None,
    url_params: Optional[Dict[str, str]] = None,
    idempotency_key: str = "",
) -> Tuple[bool, int, Dict[str, Any], str]:
    """Dispatch call to Mock Hami or Live Hami HTTP endpoint and record full audit log."""
    settings = db.get_hami_settings(cafe_id)
    mode = settings.get("mode", "mock")
    if mode == "disabled":
        return False, 0, {"ok": False, "error": "اتصال حامی برای این سایت غیرفعال است."}, "disabled"

    body_to_send = format_outgoing_payload(payload, settings) if isinstance(payload, dict) else None
    t0 = time.perf_counter()

    if mode == "mock":
        mock_url = f"mock://hami/{cafe_id}/{action}"
        status, resp_data = mock_hami.dispatch(cafe_id, action, payload)
        dur_ms = int((time.perf_counter() - t0) * 1000)
        ok = 200 <= status < 300 and resp_data.get("ok", True) is not False
        err = "" if ok else _extract_error(resp_data, status)
        db.add_sync_log(
            cafe_id=cafe_id,
            direction="outbound",
            action=action,
            method=method,
            url=mock_url,
            request_data=body_to_send or {},
            response_status=status,
            response_data=resp_data,
            duration_ms=dur_ms,
            ok=ok,
            error=err,
        )
        return ok, status, resp_data, err

    # Live HTTP mode
    base_url = str(settings.get("baseUrl") or "").strip()
    if not base_url:
        err = "آدرس سرور حامی (Base URL) تنظیم نشده است."
        db.add_sync_log(cafe_id, "outbound", action, method, "", body_to_send or {}, 0, {}, 0, False, err)
        return False, 0, {"ok": False, "error": err}, err

    target_url = _format_endpoint(settings, endpoint_key, **(url_params or {}))
    timeout = max(3, int(settings.get("timeoutSeconds") or 12))
    verify_ssl = bool(settings.get("verifySsl", True))

    try:
        async with httpx.AsyncClient(verify=verify_ssl, timeout=timeout) as client:
            headers = await _build_auth_headers(client, cafe_id, settings, force_refresh=False)
            if idempotency_key:
                headers["Idempotency-Key"] = idempotency_key

            resp = await client.request(method.upper(), target_url, json=body_to_send, headers=headers)
            if resp.status_code == 401 and settings.get("authType") == "token_exchange":
                headers = await _build_auth_headers(client, cafe_id, settings, force_refresh=True)
                if idempotency_key:
                    headers["Idempotency-Key"] = idempotency_key
                resp = await client.request(method.upper(), target_url, json=body_to_send, headers=headers)

            dur_ms = int((time.perf_counter() - t0) * 1000)
            try:
                resp_data = resp.json() if resp.content else {}
            except ValueError:
                resp_data = {"raw": resp.text[:1000]}
            if not isinstance(resp_data, dict):
                resp_data = {"data": resp_data}

            ok = 200 <= resp.status_code < 300 and resp_data.get("ok", True) is not False
            err = "" if ok else _extract_error(resp_data, resp.status_code, resp.text)
            db.add_sync_log(
                cafe_id=cafe_id,
                direction="outbound",
                action=action,
                method=method.upper(),
                url=target_url,
                request_data=body_to_send or {},
                response_status=resp.status_code,
                response_data=resp_data,
                duration_ms=dur_ms,
                ok=ok,
                error=err,
            )
            return ok, resp.status_code, resp_data, err
    except Exception as exc:
        dur_ms = int((time.perf_counter() - t0) * 1000)
        err = f"خطای شبکه حامی: {exc}"
        db.add_sync_log(
            cafe_id=cafe_id,
            direction="outbound",
            action=action,
            method=method.upper(),
            url=target_url,
            request_data=body_to_send or {},
            response_status=0,
            response_data={},
            duration_ms=dur_ms,
            ok=False,
            error=err,
        )
        return False, 0, {"ok": False, "error": err}, err


async def test_connection(cafe_id: str) -> Dict[str, Any]:
    settings = db.get_hami_settings(cafe_id)
    ok, status, data, err = await call_hami(
        cafe_id=cafe_id,
        action="health",
        method="GET",
        endpoint_key="health",
        payload={"branchId": settings.get("branchId", "1")},
    )
    msg = (
        f"اتصال به {'شبیه‌ساز حامی' if settings.get('mode') == 'mock' else 'سرور حامی'} برقرار است."
        if ok
        else (err or "خطا در برقراری ارتباط با حامی")
    )
    db.update_hami_telemetry(cafe_id, last_test_ok=ok, last_test_message=msg)
    return {"ok": ok, "status": status, "message": msg, "data": data}
