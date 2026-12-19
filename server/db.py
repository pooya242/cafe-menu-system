"""SQLite persistence layer for site configs, auth, orders, sales ledger, Hami integration, and Mock Hami POS."""

from __future__ import annotations

import atexit
import hashlib
import hmac
import json
import os
import secrets
import sqlite3
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .site_registry import (
    SITES,
    active_sites,
    get_db_path,
    get_hami_config_file,
    get_single_site_id,
    normalize_digits,
    parse_price,
)

DEFAULT_PIN = "1234"
PBKDF2_ITERATIONS = 25000
PBKDF2_KEY_BYTES = 32
REMEMBER_TTL_MS = 24 * 60 * 60 * 1000

WEAK_PINS = {
    "1234", "4321", "0123", "3210",
    "12345", "54321", "123456", "654321",
    "1234567", "7654321", "12345678", "87654321",
    "1122", "2211", "1212",
}

DEFAULT_ENDPOINTS: Dict[str, str] = {
    "health": "/api/v1/health",
    "authToken": "REDACTED",
    "categoriesList": "/api/v1/categories",
    "categoryUpsert": "/api/v1/categories",
    "productsList": "/api/v1/products",
    "productUpsert": "/api/v1/products",
    "productDeactivate": "/api/v1/products/{hamiId}/deactivate",
    "priceUpdate": "/api/v1/products/{hamiId}/price",
    "bulkPriceUpdate": "/api/v1/products/bulk-price",
    "availabilityUpdate": "/api/v1/products/{hamiId}/availability",
    "invoiceCreate": "/api/v1/invoices",
    "invoiceGet": "/api/v1/invoices/{hamiInvoiceId}",
    "invoiceConfirm": "/api/v1/invoices/{hamiInvoiceId}/confirm",
    "invoiceReject": "/api/v1/invoices/{hamiInvoiceId}/reject",
    "invoiceStatus": "/api/v1/invoices/{hamiInvoiceId}/status",
    "invoicesList": "/api/v1/invoices",
    "customerUpsert": "/api/v1/customers",
    "tablesList": "/api/v1/tables",
}

_DB_LOCK = threading.RLock()
_INITIALIZED_PATHS: set[str] = set()
_CONNS: Dict[str, sqlite3.Connection] = {}
_FILE_CONFIG_CACHE: Optional[Dict[str, Any]] = None


class _PooledConn:
    """Thin wrapper over a shared sqlite3.Connection where .close() is a safe no-op."""

    def __init__(self, raw: sqlite3.Connection) -> None:
        self._raw = raw

    def execute(self, sql: str, parameters: Any = ()) -> sqlite3.Cursor:
        return self._raw.execute(sql, parameters)

    def executemany(self, sql: str, seq_of_parameters: Any) -> sqlite3.Cursor:
        return self._raw.executemany(sql, seq_of_parameters)

    def executescript(self, sql_script: str) -> sqlite3.Cursor:
        return self._raw.executescript(sql_script)

    def commit(self) -> None:
        self._raw.commit()

    def rollback(self) -> None:
        self._raw.rollback()

    def cursor(self) -> sqlite3.Cursor:
        return self._raw.cursor()

    def close(self) -> None:
        # Keep pooled connection open across calls; closed cleanly on shutdown.
        pass

    def __getattr__(self, name: str) -> Any:
        return getattr(self._raw, name)


def close_connections() -> None:
    """Close all cached SQLite connections cleanly (e.g. on shutdown or test cleanup)."""
    with _DB_LOCK:
        for conn in list(_CONNS.values()):
            try:
                conn.close()
            except Exception:
                pass
        _CONNS.clear()
        _INITIALIZED_PATHS.clear()


atexit.register(close_connections)


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def now_ms() -> int:
    return int(time.time() * 1000)


def local_date_key(iso_str: Optional[str] = None) -> str:
    if iso_str:
        try:
            dt = datetime.fromisoformat(str(iso_str).replace("Z", "+00:00")).astimezone()
            return dt.strftime("%Y-%m-%d")
        except ValueError:
            pass
    return datetime.now().strftime("%Y-%m-%d")


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def derive_pin_hash(pin: str, salt_hex: str, iterations: int = PBKDF2_ITERATIONS) -> str:
    clean = normalize_digits(pin).strip()
    dk = hashlib.pbkdf2_hmac(
        "sha256",
        clean.encode("utf-8"),
        bytes.fromhex(salt_hex),
        iterations,
        dklen=PBKDF2_KEY_BYTES,
    )
    return dk.hex()


def _connect() -> _PooledConn:
    db_path = get_db_path()
    key = str(db_path)
    with _DB_LOCK:
        raw = _CONNS.get(key)
        if raw is None:
            db_path.parent.mkdir(parents=True, exist_ok=True)
            raw = sqlite3.connect(key, timeout=30.0, check_same_thread=False)
            raw.row_factory = sqlite3.Row
            raw.execute("PRAGMA journal_mode=WAL")
            raw.execute("PRAGMA synchronous=NORMAL")
            raw.execute("PRAGMA busy_timeout=10000")
            raw.execute("PRAGMA wal_autocheckpoint=1000")
            raw.execute("PRAGMA foreign_keys=ON")
            _CONNS[key] = raw
        return _PooledConn(raw)


def init_db() -> None:
    db_path = str(get_db_path())
    with _DB_LOCK:
        if db_path in _INITIALIZED_PATHS:
            return
        conn = _connect()
        try:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS site_configs (
                    cafe_id TEXT PRIMARY KEY,
                    config_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS admin_auth (
                    cafe_id TEXT PRIMARY KEY,
                    salt TEXT NOT NULL,
                    hash TEXT NOT NULL,
                    iter INTEGER NOT NULL,
                    is_default INTEGER NOT NULL,
                    failed_attempts INTEGER NOT NULL DEFAULT 0,
                    lock_until INTEGER NOT NULL DEFAULT 0,
                    auto_lock_minutes INTEGER NOT NULL DEFAULT 60,
                    audit_log_json TEXT NOT NULL DEFAULT '[]',
                    changed_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS admin_sessions (
                    token_hash TEXT PRIMARY KEY,
                    cafe_id TEXT NOT NULL,
                    expires_at INTEGER NOT NULL,
                    last_active_at INTEGER NOT NULL,
                    is_remember INTEGER NOT NULL DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS idx_admin_sessions_cafe ON admin_sessions (cafe_id);

                CREATE TABLE IF NOT EXISTS orders (
                    id TEXT PRIMARY KEY,
                    cafe_id TEXT NOT NULL,
                    code TEXT NOT NULL,
                    order_json TEXT NOT NULL,
                    status TEXT NOT NULL,
                    hami_invoice_id TEXT DEFAULT '',
                    hami_invoice_number TEXT DEFAULT '',
                    hami_status TEXT DEFAULT 'not_synced',
                    hami_reject_reason TEXT DEFAULT '',
                    hami_confirmed_at TEXT DEFAULT '',
                    hami_rejected_at TEXT DEFAULT '',
                    hami_last_error TEXT DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_orders_cafe_created ON orders (cafe_id, created_at DESC);

                CREATE TABLE IF NOT EXISTS sales_ledger_days (
                    cafe_id TEXT NOT NULL,
                    date_key TEXT NOT NULL,
                    orders_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (cafe_id, date_key)
                );

                CREATE TABLE IF NOT EXISTS hami_settings (
                    cafe_id TEXT PRIMARY KEY,
                    settings_json TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS hami_mappings (
                    cafe_id TEXT NOT NULL,
                    entity_type TEXT NOT NULL,
                    local_id TEXT NOT NULL,
                    variant_key TEXT NOT NULL DEFAULT '',
                    hami_id TEXT DEFAULT '',
                    hami_code TEXT DEFAULT '',
                    meta_json TEXT DEFAULT '{}',
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (cafe_id, entity_type, local_id, variant_key)
                );

                CREATE TABLE IF NOT EXISTS hami_sync_queue (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    cafe_id TEXT NOT NULL,
                    idempotency_key TEXT NOT NULL UNIQUE,
                    entity_type TEXT NOT NULL,
                    entity_id TEXT NOT NULL,
                    action TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'pending',
                    attempts INTEGER NOT NULL DEFAULT 0,
                    max_attempts INTEGER NOT NULL DEFAULT 5,
                    next_retry_at INTEGER NOT NULL DEFAULT 0,
                    last_http_status INTEGER DEFAULT 0,
                    last_error TEXT DEFAULT '',
                    response_json TEXT DEFAULT '{}',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_sync_queue_cafe ON hami_sync_queue (cafe_id, status, next_retry_at);

                CREATE TABLE IF NOT EXISTS hami_sync_logs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    cafe_id TEXT NOT NULL,
                    direction TEXT NOT NULL,
                    action TEXT NOT NULL,
                    method TEXT NOT NULL,
                    url TEXT NOT NULL,
                    request_json TEXT DEFAULT '{}',
                    response_status INTEGER DEFAULT 0,
                    response_json TEXT DEFAULT '{}',
                    duration_ms INTEGER DEFAULT 0,
                    ok INTEGER NOT NULL DEFAULT 0,
                    error TEXT DEFAULT '',
                    created_at TEXT NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_sync_logs_cafe ON hami_sync_logs (cafe_id, id DESC);

                CREATE TABLE IF NOT EXISTS mock_hami_state (
                    cafe_id TEXT PRIMARY KEY,
                    offline INTEGER NOT NULL DEFAULT 0,
                    seq INTEGER NOT NULL DEFAULT 1000,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS mock_hami_categories (
                    cafe_id TEXT NOT NULL,
                    hami_id TEXT NOT NULL,
                    local_id TEXT DEFAULT '',
                    code TEXT DEFAULT '',
                    name TEXT NOT NULL,
                    hidden INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (cafe_id, hami_id)
                );
                CREATE TABLE IF NOT EXISTS mock_hami_products (
                    cafe_id TEXT NOT NULL,
                    hami_id TEXT NOT NULL,
                    local_id TEXT DEFAULT '',
                    variant_key TEXT DEFAULT '',
                    code TEXT DEFAULT '',
                    name TEXT NOT NULL,
                    category_id TEXT DEFAULT '',
                    price_rial INTEGER NOT NULL DEFAULT 0,
                    available INTEGER NOT NULL DEFAULT 1,
                    active INTEGER NOT NULL DEFAULT 1,
                    description TEXT DEFAULT '',
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (cafe_id, hami_id)
                );
                CREATE TABLE IF NOT EXISTS mock_hami_invoices (
                    cafe_id TEXT NOT NULL,
                    hami_invoice_id TEXT NOT NULL,
                    invoice_number TEXT NOT NULL,
                    idempotency_key TEXT DEFAULT '',
                    local_order_id TEXT DEFAULT '',
                    local_order_code TEXT DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'pending_confirmation',
                    reject_reason TEXT DEFAULT '',
                    payload_json TEXT NOT NULL,
                    confirmed_at TEXT DEFAULT '',
                    rejected_at TEXT DEFAULT '',
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (cafe_id, hami_invoice_id)
                );
                CREATE UNIQUE INDEX IF NOT EXISTS idx_mock_inv_idemp ON mock_hami_invoices (cafe_id, idempotency_key) WHERE idempotency_key != '';

                CREATE TABLE IF NOT EXISTS mock_hami_customers (
                    cafe_id TEXT NOT NULL,
                    hami_customer_id TEXT NOT NULL,
                    phone TEXT NOT NULL,
                    name TEXT DEFAULT '',
                    address TEXT DEFAULT '',
                    orders_count INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (cafe_id, hami_customer_id)
                );
                """
            )
            conn.commit()
            _INITIALIZED_PATHS.add(db_path)
        finally:
            conn.close()


def _load_seed_config_file() -> Dict[str, Any]:
    global _FILE_CONFIG_CACHE
    if _FILE_CONFIG_CACHE is not None:
        return _FILE_CONFIG_CACHE
    p = get_hami_config_file()
    if p and p.is_file():
        try:
            _FILE_CONFIG_CACHE = json.loads(p.read_text(encoding="utf-8"))
            return _FILE_CONFIG_CACHE
        except (OSError, json.JSONDecodeError):
            pass
    _FILE_CONFIG_CACHE = {}
    return _FILE_CONFIG_CACHE


def empty_site_config() -> Dict[str, Any]:
    return {
        "v": 2,
        "info": {},
        "appearance": {},
        "ordering": {"enabled": True},
        "categoryOverrides": {},
        "customCategories": [],
        "itemOverrides": {},
        "customItems": [],
        "updatedAt": None,
    }


def normalize_site_config(raw: Any) -> Dict[str, Any]:
    base = empty_site_config()
    if not isinstance(raw, dict):
        return base
    if isinstance(raw.get("info"), dict):
        base["info"] = dict(raw["info"])
    if isinstance(raw.get("appearance"), dict):
        base["appearance"] = dict(raw["appearance"])
    if isinstance(raw.get("ordering"), dict):
        base["ordering"] = {"enabled": raw["ordering"].get("enabled", True) is not False}
    if isinstance(raw.get("categoryOverrides"), dict):
        base["categoryOverrides"] = dict(raw["categoryOverrides"])
    if isinstance(raw.get("customCategories"), list):
        base["customCategories"] = list(raw["customCategories"])
    if isinstance(raw.get("itemOverrides"), dict):
        base["itemOverrides"] = dict(raw["itemOverrides"])
    if isinstance(raw.get("customItems"), list):
        base["customItems"] = list(raw["customItems"])
    base["updatedAt"] = raw.get("updatedAt")
    return base


def get_site_config(cafe_id: str) -> Dict[str, Any]:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            row = conn.execute("SELECT config_json, updated_at FROM site_configs WHERE cafe_id=?", (cafe_id,)).fetchone()
            if row:
                cfg = normalize_site_config(json.loads(row["config_json"]))
                cfg["updatedAt"] = row["updated_at"]
                return cfg
            # Check seed file for initial site info override (used by clone-site.py)
            seed = _load_seed_config_file()
            site_seed = seed.get(cafe_id) if isinstance(seed.get(cafe_id), dict) else {}
            if not site_seed and seed.get("cafeId") == cafe_id:
                site_seed = seed
            cfg = empty_site_config()
            if isinstance(site_seed.get("siteInfo"), dict):
                cfg["info"] = dict(site_seed["siteInfo"])
                cfg["updatedAt"] = now_iso()
                conn.execute(
                    "INSERT INTO site_configs (cafe_id, config_json, updated_at) VALUES (?, ?, ?)",
                    (cafe_id, json.dumps(cfg, ensure_ascii=False), cfg["updatedAt"]),
                )
                conn.commit()
            return cfg
        finally:
            conn.close()


def save_site_config(cafe_id: str, raw_cfg: Dict[str, Any]) -> Dict[str, Any]:
    init_db()
    cfg = normalize_site_config(raw_cfg)
    cfg["updatedAt"] = now_iso()
    with _DB_LOCK:
        conn = _connect()
        try:
            conn.execute(
                """
                INSERT INTO site_configs (cafe_id, config_json, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(cafe_id) DO UPDATE SET config_json=excluded.config_json, updated_at=excluded.updated_at
                """,
                (cafe_id, json.dumps(cfg, ensure_ascii=False), cfg["updatedAt"]),
            )
            conn.commit()
            return cfg
        finally:
            conn.close()


def reset_site_config(cafe_id: str) -> Dict[str, Any]:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            conn.execute("DELETE FROM site_configs WHERE cafe_id=?", (cafe_id,))
            conn.commit()
            return empty_site_config()
        finally:
            conn.close()


# ========= Auth & Sessions =========


def _append_audit(audit_list: List[Dict[str, Any]], event_type: str, detail: str) -> List[Dict[str, Any]]:
    nxt = [{"ts": now_iso(), "type": event_type, "detail": detail}] + list(audit_list or [])
    return nxt[:40]


def ensure_auth_initialized(cafe_id: str) -> Dict[str, Any]:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            row = conn.execute("SELECT * FROM admin_auth WHERE cafe_id=?", (cafe_id,)).fetchone()
            if row:
                return dict(row)
            initial_pin = DEFAULT_PIN
            if get_single_site_id() == cafe_id:
                env_pin = normalize_digits(os.environ.get("ADMIN_INITIAL_PIN", "")).strip()
                if env_pin:
                    initial_pin = env_pin
            salt = secrets.token_hex(16)
            pin_hash = derive_pin_hash(initial_pin, salt, PBKDF2_ITERATIONS)
            is_def = 1 if initial_pin == DEFAULT_PIN else 0
            ts = now_iso()
            conn.execute(
                """
                INSERT INTO admin_auth (cafe_id, salt, hash, iter, is_default, failed_attempts, lock_until, auto_lock_minutes, audit_log_json, changed_at)
                VALUES (?, ?, ?, ?, ?, 0, 0, 60, '[]', ?)
                """,
                (cafe_id, salt, pin_hash, PBKDF2_ITERATIONS, is_def, ts),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM admin_auth WHERE cafe_id=?", (cafe_id,)).fetchone()
            return dict(row)
        finally:
            conn.close()


def get_lock_status(rec: Dict[str, Any]) -> Dict[str, Any]:
    now = now_ms()
    lock_until = int(rec.get("lock_until") or 0)
    failed = int(rec.get("failed_attempts") or 0)
    if lock_until > now:
        return {
            "locked": True,
            "remainingSec": int((lock_until - now + 999) // 1000),
            "failedAttempts": failed,
        }
    return {"locked": False, "remainingSec": 0, "failedAttempts": failed}


def get_auth_meta(cafe_id: str) -> Dict[str, Any]:
    rec = ensure_auth_initialized(cafe_id)
    return {
        "isDefault": bool(rec.get("is_default")),
        "autoLockMinutes": int(rec.get("auto_lock_minutes") if rec.get("auto_lock_minutes") is not None else 60),
        "lockStatus": get_lock_status(rec),
    }


def get_security_meta(cafe_id: str) -> Dict[str, Any]:
    rec = ensure_auth_initialized(cafe_id)
    try:
        audit = json.loads(rec.get("audit_log_json") or "[]")
    except json.JSONDecodeError:
        audit = []
    return {
        "isDefault": bool(rec.get("is_default")),
        "changedAt": rec.get("changed_at"),
        "autoLockMinutes": int(rec.get("auto_lock_minutes") if rec.get("auto_lock_minutes") is not None else 60),
        "failedAttempts": int(rec.get("failed_attempts") or 0),
        "lockStatus": get_lock_status(rec),
        "auditLog": audit,
    }


def _apply_failed_attempt(conn: sqlite3.Connection, cafe_id: str, rec: Dict[str, Any]) -> Dict[str, Any]:
    failed = int(rec.get("failed_attempts") or 0) + 1
    lock_sec = 0
    if failed >= 10:
        lock_sec = 300
    elif failed >= 8:
        lock_sec = 120
    elif failed >= 5:
        lock_sec = 30
    lock_until = now_ms() + lock_sec * 1000 if lock_sec > 0 else 0
    try:
        audit = json.loads(rec.get("audit_log_json") or "[]")
    except json.JSONDecodeError:
        audit = []
    if lock_sec > 0:
        audit = _append_audit(audit, "lockout", f"قفل موقت به مدت {lock_sec} ثانیه پس از {failed} تلاش ناموفق")
    else:
        audit = _append_audit(audit, "login_failed", f"تلاش ورود ناموفق (شماره {failed})")
    conn.execute(
        "UPDATE admin_auth SET failed_attempts=?, lock_until=?, audit_log_json=? WHERE cafe_id=?",
        (failed, lock_until, json.dumps(audit, ensure_ascii=False), cafe_id),
    )
    conn.commit()
    return {
        "ok": False,
        "locked": lock_sec > 0,
        "remainingSec": lock_sec,
        "failedAttempts": failed,
        "attemptsBeforeLock": max(0, 5 - failed),
        "error": f"به دلیل تلاش‌های ناموفق متعدد، ورود به مدت {lock_sec} ثانیه مسدود شد." if lock_sec > 0 else "پین واردشده نادرست است.",
    }


def verify_pin(cafe_id: str, pin: str, remember_device: bool = False) -> Dict[str, Any]:
    clean = normalize_digits(pin).strip()
    rec = ensure_auth_initialized(cafe_id)
    lock = get_lock_status(rec)
    if lock["locked"]:
        return {
            "ok": False,
            "locked": True,
            "remainingSec": lock["remainingSec"],
            "failedAttempts": lock["failedAttempts"],
            "error": f"ورود موقتاً مسدود است. لطفاً {lock['remainingSec']} ثانیه صبر کنید.",
        }
    if not clean:
        return {"ok": False, "locked": False, "remainingSec": 0, "error": "لطفاً پین ورود را وارد کنید."}

    with _DB_LOCK:
        conn = _connect()
        try:
            rec = dict(conn.execute("SELECT * FROM admin_auth WHERE cafe_id=?", (cafe_id,)).fetchone())
            derived = derive_pin_hash(clean, rec["salt"], int(rec["iter"] or PBKDF2_ITERATIONS))
            if not hmac.compare_digest(derived, rec["hash"]):
                return _apply_failed_attempt(conn, cafe_id, rec)

            token = secrets.token_hex(32)
            tok_hash = sha256_hex(token)
            now = now_ms()
            auto_mins = int(rec.get("auto_lock_minutes") if rec.get("auto_lock_minutes") is not None else 60)
            ttl_ms = REMEMBER_TTL_MS if remember_device else (auto_mins * 60000 if auto_mins > 0 else 7 * 24 * 3600 * 1000)
            expires_at = now + ttl_ms

            try:
                audit = json.loads(rec.get("audit_log_json") or "[]")
            except json.JSONDecodeError:
                audit = []
            audit = _append_audit(audit, "login_success", "ورود موفق (با یادآوری ۲۴ ساعته)" if remember_device else "ورود موفق")

            conn.execute(
                "UPDATE admin_auth SET failed_attempts=0, lock_until=0, audit_log_json=? WHERE cafe_id=?",
                (json.dumps(audit, ensure_ascii=False), cafe_id),
            )
            conn.execute(
                "INSERT INTO admin_sessions (token_hash, cafe_id, expires_at, last_active_at, is_remember) VALUES (?, ?, ?, ?, ?)",
                (tok_hash, cafe_id, expires_at, now, 1 if remember_device else 0),
            )
            conn.commit()
            return {
                "ok": True,
                "locked": False,
                "remainingSec": 0,
                "token": token,
                "expiresAt": expires_at,
                "isDefault": bool(rec.get("is_default")),
            }
        finally:
            conn.close()


def verify_pin_only(cafe_id: str, pin: str) -> Dict[str, Any]:
    clean = normalize_digits(pin).strip()
    rec = ensure_auth_initialized(cafe_id)
    lock = get_lock_status(rec)
    if lock["locked"]:
        return {"ok": False, "locked": True, "remainingSec": lock["remainingSec"], "error": f"پنل موقتاً قفل است ({lock['remainingSec']} ثانیه)."}
    with _DB_LOCK:
        conn = _connect()
        try:
            rec = dict(conn.execute("SELECT * FROM admin_auth WHERE cafe_id=?", (cafe_id,)).fetchone())
            derived = derive_pin_hash(clean, rec["salt"], int(rec["iter"] or PBKDF2_ITERATIONS))
            if not hmac.compare_digest(derived, rec["hash"]):
                return _apply_failed_attempt(conn, cafe_id, rec)
            return {"ok": True}
        finally:
            conn.close()


def validate_session_token(cafe_id: str, token: str, touch: bool = True) -> bool:
    if not token:
        return False
    init_db()
    tok_hash = sha256_hex(token)
    with _DB_LOCK:
        conn = _connect()
        try:
            row = conn.execute("SELECT * FROM admin_sessions WHERE token_hash=? AND cafe_id=?", (tok_hash, cafe_id)).fetchone()
            if not row:
                return False
            now = now_ms()
            if int(row["expires_at"]) < now:
                conn.execute("DELETE FROM admin_sessions WHERE token_hash=?", (tok_hash,))
                conn.commit()
                return False
            auth_rec = conn.execute("SELECT auto_lock_minutes FROM admin_auth WHERE cafe_id=?", (cafe_id,)).fetchone()
            auto_mins = int(auth_rec["auto_lock_minutes"]) if auth_rec and auth_rec["auto_lock_minutes"] is not None else 60
            if not row["is_remember"] and auto_mins > 0 and (now - int(row["last_active_at"])) > auto_mins * 60000:
                conn.execute("DELETE FROM admin_sessions WHERE token_hash=?", (tok_hash,))
                conn.commit()
                return False
            if touch:
                conn.execute("UPDATE admin_sessions SET last_active_at=? WHERE token_hash=?", (now, tok_hash))
                conn.commit()
            return True
        finally:
            conn.close()


def validate_any_admin_token(token: str) -> bool:
    if not token:
        return False
    init_db()
    tok_hash = sha256_hex(token)
    with _DB_LOCK:
        conn = _connect()
        try:
            row = conn.execute("SELECT cafe_id, expires_at FROM admin_sessions WHERE token_hash=?", (tok_hash,)).fetchone()
            if not row:
                return False
            if int(row["expires_at"]) < now_ms():
                conn.execute("DELETE FROM admin_sessions WHERE token_hash=?", (tok_hash,))
                conn.commit()
                return False
            return True
        finally:
            conn.close()


def logout_session(cafe_id: str, token: Optional[str], lock_all: bool = False) -> None:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            if lock_all:
                conn.execute("DELETE FROM admin_sessions WHERE cafe_id=?", (cafe_id,))
            elif token:
                conn.execute("DELETE FROM admin_sessions WHERE token_hash=? AND cafe_id=?", (sha256_hex(token), cafe_id))
            rec = conn.execute("SELECT audit_log_json FROM admin_auth WHERE cafe_id=?", (cafe_id,)).fetchone()
            if rec:
                audit = json.loads(rec["audit_log_json"] or "[]")
                detail = "قفل فوری پنل مدیریت" if lock_all else "خروج دستی باریستا از پنل"
                audit = _append_audit(audit, "locked" if lock_all else "logout", detail)
                conn.execute("UPDATE admin_auth SET audit_log_json=? WHERE cafe_id=?", (json.dumps(audit, ensure_ascii=False), cafe_id))
            conn.commit()
        finally:
            conn.close()


def change_pin(cafe_id: str, current_pin: str, new_pin: str) -> Dict[str, Any]:
    clean_cur = normalize_digits(current_pin).strip()
    clean_new = normalize_digits(new_pin).strip()
    if not clean_new.isdigit() or not (4 <= len(clean_new) <= 8):
        return {"ok": False, "error": "پین جدید باید فقط شامل ۴ تا ۸ رقم عددی باشد."}
    if len(set(clean_new)) == 1:
        return {"ok": False, "error": "پین نمی‌تواند از ارقام تکراری (مثل 1111) تشکیل شود."}
    if clean_new in WEAK_PINS:
        return {"ok": False, "error": "این پین بیش از حد ساده است (مثل 1234 یا 123456). لطفاً پین امن‌تری انتخاب کنید."}
    if clean_cur == clean_new:
        return {"ok": False, "error": "پین جدید نباید با پین فعلی یکسان باشد."}

    rec = ensure_auth_initialized(cafe_id)
    lock = get_lock_status(rec)
    if lock["locked"]:
        return {"ok": False, "locked": True, "remainingSec": lock["remainingSec"], "error": f"ورود موقتاً مسدود است ({lock['remainingSec']} ثانیه)."}

    with _DB_LOCK:
        conn = _connect()
        try:
            rec = dict(conn.execute("SELECT * FROM admin_auth WHERE cafe_id=?", (cafe_id,)).fetchone())
            cur_hash = derive_pin_hash(clean_cur, rec["salt"], int(rec["iter"] or PBKDF2_ITERATIONS))
            if not hmac.compare_digest(cur_hash, rec["hash"]):
                fail = _apply_failed_attempt(conn, cafe_id, rec)
                return {"ok": False, "error": fail["error"] if fail["locked"] else "پین فعلی نادرست است."}

            new_salt = secrets.token_hex(16)
            new_hash = derive_pin_hash(clean_new, new_salt, PBKDF2_ITERATIONS)
            audit = json.loads(rec.get("audit_log_json") or "[]")
            audit = _append_audit(audit, "pin_changed", "تغییر پین امنیتی و ابطال نشست‌های قبلی")

            conn.execute(
                """
                UPDATE admin_auth
                SET salt=?, hash=?, iter=?, is_default=0, changed_at=?, failed_attempts=0, lock_until=0, audit_log_json=?
                WHERE cafe_id=?
                """,
                (new_salt, new_hash, PBKDF2_ITERATIONS, now_iso(), json.dumps(audit, ensure_ascii=False), cafe_id),
            )
            conn.execute("DELETE FROM admin_sessions WHERE cafe_id=?", (cafe_id,))

            token = secrets.token_hex(32)
            tok_hash = sha256_hex(token)
            now = now_ms()
            auto_mins = int(rec.get("auto_lock_minutes") if rec.get("auto_lock_minutes") is not None else 60)
            expires_at = now + (auto_mins * 60000 if auto_mins > 0 else 7 * 24 * 3600 * 1000)
            conn.execute(
                "INSERT INTO admin_sessions (token_hash, cafe_id, expires_at, last_active_at, is_remember) VALUES (?, ?, ?, ?, 0)",
                (tok_hash, cafe_id, expires_at, now),
            )
            conn.commit()
            return {"ok": True, "token": token, "expiresAt": expires_at}
        finally:
            conn.close()


def set_auto_lock_minutes(cafe_id: str, minutes: int) -> int:
    ensure_auth_initialized(cafe_id)
    mins = minutes if minutes >= 0 else 60
    with _DB_LOCK:
        conn = _connect()
        try:
            rec = conn.execute("SELECT audit_log_json FROM admin_auth WHERE cafe_id=?", (cafe_id,)).fetchone()
            audit = json.loads(rec["audit_log_json"] or "[]") if rec else []
            detail = "قفل خودکار غیرفعال شد" if mins == 0 else f"تایمر قفل خودکار روی {mins} دقیقه تنظیم شد"
            audit = _append_audit(audit, "autolock_updated", detail)
            conn.execute(
                "UPDATE admin_auth SET auto_lock_minutes=?, audit_log_json=? WHERE cafe_id=?",
                (mins, json.dumps(audit, ensure_ascii=False), cafe_id),
            )
            conn.commit()
            return mins
        finally:
            conn.close()


# ========= Orders & Forever Sales Ledger =========


def _row_to_order(row: sqlite3.Row) -> Dict[str, Any]:
    order = json.loads(row["order_json"])
    order["id"] = row["id"]
    order["cafeId"] = row["cafe_id"]
    order["code"] = row["code"]
    order["status"] = row["status"]
    order["hamiInvoiceId"] = row["hami_invoice_id"] or ""
    order["hamiInvoiceNumber"] = row["hami_invoice_number"] or ""
    order["hamiStatus"] = row["hami_status"] or "not_synced"
    order["hamiRejectReason"] = row["hami_reject_reason"] or ""
    order["hamiConfirmedAt"] = row["hami_confirmed_at"] or ""
    order["hamiRejectedAt"] = row["hami_rejected_at"] or ""
    order["hamiLastError"] = row["hami_last_error"] or ""
    order["createdAt"] = row["created_at"]
    order["updatedAt"] = row["updated_at"]
    return order


def get_orders(cafe_id: Optional[str] = None) -> List[Dict[str, Any]]:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            if cafe_id and cafe_id != "all":
                rows = conn.execute(
                    "SELECT * FROM orders WHERE cafe_id=? ORDER BY created_at DESC",
                    (cafe_id,),
                ).fetchall()
            else:
                enabled = list(active_sites().keys())
                placeholders = ",".join(["?"] * len(enabled))
                rows = conn.execute(
                    f"SELECT * FROM orders WHERE cafe_id IN ({placeholders}) ORDER BY created_at DESC",
                    enabled,
                ).fetchall()
            return [_row_to_order(r) for r in rows]
        finally:
            conn.close()


def get_order(cafe_id: str, order_id: str) -> Optional[Dict[str, Any]]:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            row = conn.execute("SELECT * FROM orders WHERE id=? AND cafe_id=?", (order_id, cafe_id)).fetchone()
            return _row_to_order(row) if row else None
        finally:
            conn.close()


def get_orders_by_ids(cafe_id: str, order_ids: List[str]) -> List[Dict[str, Any]]:
    init_db()
    clean_ids = [str(x).strip() for x in order_ids if str(x).strip()]
    if not clean_ids:
        return []
    placeholders = ",".join(["?"] * len(clean_ids))
    with _DB_LOCK:
        conn = _connect()
        try:
            rows = conn.execute(
                f"SELECT * FROM orders WHERE cafe_id=? AND id IN ({placeholders}) ORDER BY created_at DESC",
                [cafe_id] + clean_ids,
            ).fetchall()
            return [_row_to_order(r) for r in rows]
        finally:
            conn.close()


def next_order_sequence(cafe_id: str) -> int:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            row = conn.execute("SELECT COUNT(*) AS cnt FROM orders WHERE cafe_id=?", (cafe_id,)).fetchone()
            base_cnt = int(row["cnt"] if row else 0)
            return 101 + base_cnt
        finally:
            conn.close()


def save_order(order: Dict[str, Any]) -> Dict[str, Any]:
    init_db()
    cafe_id = str(order["cafeId"])
    oid = str(order["id"])
    created_at = str(order.get("createdAt") or now_iso())
    updated_at = str(order.get("updatedAt") or created_at)
    with _DB_LOCK:
        conn = _connect()
        try:
            conn.execute(
                """
                INSERT INTO orders (
                    id, cafe_id, code, order_json, status,
                    hami_invoice_id, hami_invoice_number, hami_status,
                    hami_reject_reason, hami_confirmed_at, hami_rejected_at,
                    hami_last_error, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                    order_json=excluded.order_json,
                    status=excluded.status,
                    hami_invoice_id=excluded.hami_invoice_id,
                    hami_invoice_number=excluded.hami_invoice_number,
                    hami_status=excluded.hami_status,
                    hami_reject_reason=excluded.hami_reject_reason,
                    hami_confirmed_at=excluded.hami_confirmed_at,
                    hami_rejected_at=excluded.hami_rejected_at,
                    hami_last_error=excluded.hami_last_error,
                    updated_at=excluded.updated_at
                """,
                (
                    oid,
                    cafe_id,
                    str(order.get("code", "")),
                    json.dumps(order, ensure_ascii=False),
                    str(order.get("status", "new")),
                    str(order.get("hamiInvoiceId", "")),
                    str(order.get("hamiInvoiceNumber", "")),
                    str(order.get("hamiStatus", "not_synced")),
                    str(order.get("hamiRejectReason", "")),
                    str(order.get("hamiConfirmedAt", "")),
                    str(order.get("hamiRejectedAt", "")),
                    str(order.get("hamiLastError", "")),
                    created_at,
                    updated_at,
                ),
            )
            conn.commit()
        finally:
            conn.close()
    record_order_in_ledger(order)
    return order


def update_order_fields(cafe_id: str, order_id: str, patch: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    init_db()
    with _DB_LOCK:
        existing = get_order(cafe_id, order_id)
        if not existing:
            return None
        updated = {**existing, **patch, "updatedAt": now_iso()}
        return save_order(updated)


def delete_order(cafe_id: str, order_id: str) -> bool:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            cur = conn.execute("DELETE FROM orders WHERE id=? AND cafe_id=?", (order_id, cafe_id))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


def clear_active_orders(cafe_id: str) -> None:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            conn.execute("DELETE FROM orders WHERE cafe_id=?", (cafe_id,))
            conn.commit()
        finally:
            conn.close()


def _compact_ledger_order(order: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "id": str(order.get("id", "")),
        "code": str(order.get("code", "")),
        "createdAt": str(order.get("createdAt") or now_iso()),
        "updatedAt": str(order.get("updatedAt") or order.get("createdAt") or now_iso()),
        "tableNumber": str(order.get("tableNumber", "")),
        "customerName": str(order.get("customerName", "")),
        "customerPhone": str(order.get("customerPhone", "")),
        "orderType": str(order.get("orderType", "dine_in")),
        "paymentMethod": str(order.get("paymentMethod", "unpaid")),
        "notes": str(order.get("notes", "")),
        "items": [
            {
                "id": str(it.get("id", "")),
                "name": str(it.get("name", "")),
                "variant": str(it.get("variant", "")),
                "price": parse_price(it.get("price", 0)),
                "qty": max(1, int(it.get("qty") or 1)),
                "subtotal": parse_price(it.get("price", 0)) * max(1, int(it.get("qty") or 1)),
            }
            for it in (order.get("items") or [])
        ],
        "totalCount": int(order.get("totalCount") or 0),
        "totalPrice": int(order.get("totalPrice") or 0),
        "currency": str(order.get("currency") or "تومان"),
        "status": str(order.get("status") or "new"),
        "source": "barista" if order.get("source") == "barista" else "menu",
        "hamiInvoiceNumber": str(order.get("hamiInvoiceNumber") or ""),
        "hamiStatus": str(order.get("hamiStatus") or "not_synced"),
    }


def record_order_in_ledger(order: Dict[str, Any]) -> None:
    init_db()
    cafe_id = str(order.get("cafeId") or "")
    oid = str(order.get("id") or "")
    if not cafe_id or not oid:
        return
    dk = local_date_key(order.get("createdAt"))
    compact = _compact_ledger_order(order)
    with _DB_LOCK:
        conn = _connect()
        try:
            row = conn.execute(
                "SELECT orders_json FROM sales_ledger_days WHERE cafe_id=? AND date_key=?",
                (cafe_id, dk),
            ).fetchone()
            orders = json.loads(row["orders_json"]) if row else []
            replaced = False
            for idx, existing in enumerate(orders):
                if existing.get("id") == oid:
                    orders[idx] = compact
                    replaced = True
                    break
            if not replaced:
                orders.insert(0, compact)
            conn.execute(
                """
                INSERT INTO sales_ledger_days (cafe_id, date_key, orders_json, updated_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(cafe_id, date_key) DO UPDATE SET orders_json=excluded.orders_json, updated_at=excluded.updated_at
                """,
                (cafe_id, dk, json.dumps(orders, ensure_ascii=False), now_iso()),
            )
            conn.commit()
        finally:
            conn.close()


def get_ledger(cafe_id: str) -> Dict[str, Any]:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            rows = conn.execute(
                "SELECT date_key, orders_json, updated_at FROM sales_ledger_days WHERE cafe_id=? ORDER BY date_key DESC",
                (cafe_id,),
            ).fetchall()
            days: Dict[str, Any] = {}
            latest_upd = None
            for r in rows:
                days[r["date_key"]] = {
                    "date": r["date_key"],
                    "orders": json.loads(r["orders_json"]),
                }
                if not latest_upd or r["updated_at"] > latest_upd:
                    latest_upd = r["updated_at"]
            return {"v": 2, "cafeId": cafe_id, "days": days, "updatedAt": latest_upd}
        finally:
            conn.close()


def import_merge_ledger(cafe_id: str, incoming: Dict[str, Any]) -> Dict[str, Any]:
    init_db()
    in_days = incoming.get("days") if isinstance(incoming, dict) else {}
    if not isinstance(in_days, dict):
        return get_ledger(cafe_id)
    with _DB_LOCK:
        conn = _connect()
        try:
            for dk, entry in in_days.items():
                if not isinstance(entry, dict) or not isinstance(entry.get("orders"), list):
                    continue
                row = conn.execute(
                    "SELECT orders_json FROM sales_ledger_days WHERE cafe_id=? AND date_key=?",
                    (cafe_id, dk),
                ).fetchone()
                cur_list = json.loads(row["orders_json"]) if row else []
                by_id = {o["id"]: o for o in cur_list if o.get("id")}
                for inc in entry["orders"]:
                    if not isinstance(inc, dict) or not inc.get("id"):
                        continue
                    oid = inc["id"]
                    if oid not in by_id or str(inc.get("updatedAt", "")) >= str(by_id[oid].get("updatedAt", "")):
                        by_id[oid] = _compact_ledger_order(inc)
                merged_list = sorted(by_id.values(), key=lambda x: str(x.get("createdAt", "")), reverse=True)
                conn.execute(
                    """
                    INSERT INTO sales_ledger_days (cafe_id, date_key, orders_json, updated_at)
                    VALUES (?, ?, ?, ?)
                    ON CONFLICT(cafe_id, date_key) DO UPDATE SET orders_json=excluded.orders_json, updated_at=excluded.updated_at
                    """,
                    (cafe_id, dk, json.dumps(merged_list, ensure_ascii=False), now_iso()),
                )
            conn.commit()
        finally:
            conn.close()
    return get_ledger(cafe_id)


# ========= Hami Settings, Mappings, Queue & Logs =========


def default_hami_settings(cafe_id: str) -> Dict[str, Any]:
    site_meta = SITES.get(cafe_id, {})
    single = get_single_site_id()
    seed = _load_seed_config_file()
    site_seed = seed.get(cafe_id) if isinstance(seed.get(cafe_id), dict) else {}
    if not site_seed and seed.get("cafeId") == cafe_id:
        site_seed = seed

    env_override = single == cafe_id
    mode = os.environ.get("HAMI_MODE", "") if env_override else ""
    if not mode:
        mode = str(site_seed.get("mode") or "mock")

    settings: Dict[str, Any] = {
        "mode": mode if mode in ("disabled", "mock", "live") else "mock",
        "baseUrl": (os.environ.get("HAMI_BASE_URL") if env_override else None) or str(site_seed.get("baseUrl") or ""),
        "authType": (os.environ.get("HAMI_AUTH_TYPE") if env_override else None) or str(site_seed.get("authType") or "bearer"),
        "apiKey": (os.environ.get("HAMI_API_KEY") if env_override else None) or str(site_seed.get("apiKey") or ""),
        "apiKeyHeader": (os.environ.get("HAMI_API_KEY_HEADER") if env_override else None) or str(site_seed.get("apiKeyHeader") or "X-Api-Key"),
        "username": (os.environ.get("HAMI_USERNAME") if env_override else None) or str(site_seed.get("username") or ""),
        "password": (os.environ.get("HAMI_PASSWORD") if env_override else None) or str(site_seed.get("password") or ""),
        "customHeaders": site_seed.get("customHeaders") if isinstance(site_seed.get("customHeaders"), dict) else {},
        "branchId": (os.environ.get("HAMI_BRANCH_ID") if env_override else None) or str(site_seed.get("branchId") or "1"),
        "terminalId": (os.environ.get("HAMI_TERMINAL_ID") if env_override else None) or str(site_seed.get("terminalId") or "1"),
        "hamiCurrency": (os.environ.get("HAMI_CURRENCY") if env_override else None) or str(site_seed.get("hamiCurrency") or "rial"),
        "siteToRialMultiplier": int(site_seed.get("siteToRialMultiplier") or site_meta.get("siteToRialMultiplier", 10)),
        "payloadStyle": (os.environ.get("HAMI_PAYLOAD_STYLE") if env_override else None) or str(site_seed.get("payloadStyle") or "standard_camel"),
        "verifySsl": (os.environ.get("HAMI_VERIFY_SSL", "true").lower() != "false") if env_override else bool(site_seed.get("verifySsl", True)),
        "timeoutSeconds": int(site_seed.get("timeoutSeconds") or 12),
        "webhookSecret": (os.environ.get("HAMI_WEBHOOK_SECRET") if env_override else None) or str(site_seed.get("webhookSecret") or f"hami_wh_{cafe_id}_secret"),
        "endpoints": {**DEFAULT_ENDPOINTS, **(site_seed.get("endpoints") if isinstance(site_seed.get("endpoints"), dict) else {})},
        "customFieldMap": site_seed.get("customFieldMap") if isinstance(site_seed.get("customFieldMap"), dict) else {},
        # Sync toggles
        "syncProducts": bool(site_seed.get("syncProducts", True)),
        "syncPrices": bool(site_seed.get("syncPrices", True)),
        "syncAvailability": bool(site_seed.get("syncAvailability", True)),
        "syncCategories": bool(site_seed.get("syncCategories", True)),
        "syncInvoices": bool(site_seed.get("syncInvoices", True)),
        "syncCustomers": bool(site_seed.get("syncCustomers", True)),
        "autoConfirmOnPreparing": bool(site_seed.get("autoConfirmOnPreparing", True)),
        "autoRejectOnCancel": bool(site_seed.get("autoRejectOnCancel", True)),
        "printInKitchen": bool(site_seed.get("printInKitchen", True)),
        "pullIntervalSec": int(site_seed.get("pullIntervalSec") or 0),
        "addNewProductsOnPull": bool(site_seed.get("addNewProductsOnPull", False)),
        # Financials (default 0 so existing menu totals stay identical until configured)
        "taxRatePercent": float(site_seed.get("taxRatePercent") or 0.0),
        "serviceChargePercent": float(site_seed.get("serviceChargePercent") or 0.0),
        "packagingFee": int(site_seed.get("packagingFee") or 0),
        "deliveryFee": int(site_seed.get("deliveryFee") or 0),
        "requirePhoneForDelivery": bool(site_seed.get("requirePhoneForDelivery", True)),
        "lastTestOk": None,
        "lastTestAt": None,
        "lastTestMessage": "",
        "lastSyncAt": None,
    }
    return settings


def normalize_hami_settings(cafe_id: str, raw: Dict[str, Any], existing: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    base = existing if isinstance(existing, dict) else default_hami_settings(cafe_id)
    out = dict(base)
    for k, v in (raw or {}).items():
        if k in ("apiKey", "password", "webhookSecret"):
            # Do not overwrite existing secret when UI sends back a masked placeholder
            if isinstance(v, str) and (v.startswith("****") or v == "__KEEP__"):
                continue
            out[k] = str(v or "")
        elif k == "endpoints" and isinstance(v, dict):
            out["endpoints"] = {**DEFAULT_ENDPOINTS, **base.get("endpoints", {}), **{str(ek): str(ev) for ek, ev in v.items()}}
        elif k == "customFieldMap" and isinstance(v, dict):
            out["customFieldMap"] = dict(v)
        elif k == "customHeaders" and isinstance(v, dict):
            out["customHeaders"] = dict(v)
        elif k in ("siteToRialMultiplier", "timeoutSeconds", "pullIntervalSec", "packagingFee", "deliveryFee"):
            try:
                out[k] = max(0, int(v))
            except (TypeError, ValueError):
                pass
        elif k in ("taxRatePercent", "serviceChargePercent"):
            try:
                out[k] = max(0.0, min(100.0, float(v)))
            except (TypeError, ValueError):
                pass
        elif k in (
            "verifySsl", "syncProducts", "syncPrices", "syncAvailability", "syncCategories",
            "syncInvoices", "syncCustomers", "autoConfirmOnPreparing", "autoRejectOnCancel",
            "printInKitchen", "addNewProductsOnPull", "requirePhoneForDelivery",
        ):
            out[k] = bool(v)
        elif k == "mode":
            if v in ("disabled", "mock", "live"):
                out[k] = v
        elif k == "hamiCurrency":
            if v in ("rial", "toman"):
                out[k] = v
        elif k == "payloadStyle":
            if v in ("standard_camel", "hami_pascal", "custom_map"):
                out[k] = v
        elif k == "authType":
            if v in ("bearer", "api_key_header", "basic", "token_exchange", "custom_headers"):
                out[k] = v
        elif k in ("baseUrl", "apiKeyHeader", "username", "branchId", "terminalId"):
            out[k] = str(v or "").strip()
    if not out.get("siteToRialMultiplier"):
        out["siteToRialMultiplier"] = SITES.get(cafe_id, {}).get("siteToRialMultiplier", 10)
    return out


def get_hami_settings(cafe_id: str) -> Dict[str, Any]:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            row = conn.execute("SELECT settings_json FROM hami_settings WHERE cafe_id=?", (cafe_id,)).fetchone()
            if row:
                saved = json.loads(row["settings_json"])
                return normalize_hami_settings(cafe_id, saved, default_hami_settings(cafe_id))
            defaults = default_hami_settings(cafe_id)
            conn.execute(
                "INSERT INTO hami_settings (cafe_id, settings_json, updated_at) VALUES (?, ?, ?)",
                (cafe_id, json.dumps(defaults, ensure_ascii=False), now_iso()),
            )
            conn.commit()
            return defaults
        finally:
            conn.close()


def save_hami_settings(cafe_id: str, patch: Dict[str, Any]) -> Dict[str, Any]:
    init_db()
    with _DB_LOCK:
        current = get_hami_settings(cafe_id)
        updated = normalize_hami_settings(cafe_id, patch, current)
        conn = _connect()
        try:
            conn.execute(
                """
                INSERT INTO hami_settings (cafe_id, settings_json, updated_at)
                VALUES (?, ?, ?)
                ON CONFLICT(cafe_id) DO UPDATE SET settings_json=excluded.settings_json, updated_at=excluded.updated_at
                """,
                (cafe_id, json.dumps(updated, ensure_ascii=False), now_iso()),
            )
            conn.commit()
            return updated
        finally:
            conn.close()


def update_hami_telemetry(
    cafe_id: str,
    *,
    last_test_ok: Optional[bool] = None,
    last_test_message: Optional[str] = None,
    touch_sync: bool = False,
) -> None:
    init_db()
    with _DB_LOCK:
        cur = get_hami_settings(cafe_id)
        ts = now_iso()
        if last_test_ok is not None:
            cur["lastTestOk"] = bool(last_test_ok)
            cur["lastTestAt"] = ts
        if last_test_message is not None:
            cur["lastTestMessage"] = str(last_test_message)
        if touch_sync:
            cur["lastSyncAt"] = ts
        conn = _connect()
        try:
            conn.execute(
                "UPDATE hami_settings SET settings_json=?, updated_at=? WHERE cafe_id=?",
                (json.dumps(cur, ensure_ascii=False), ts, cafe_id),
            )
            conn.commit()
        finally:
            conn.close()


def _mask_secret(val: str) -> str:
    if not val:
        return ""
    if len(val) <= 4:
        return "****"
    return "****" + val[-4:]


def sanitize_settings_for_admin(settings: Dict[str, Any]) -> Dict[str, Any]:
    out = dict(settings)
    out["hasApiKey"] = bool(settings.get("apiKey"))
    out["hasPassword"] = bool(settings.get("password"))
    out["hasWebhookSecret"] = bool(settings.get("webhookSecret"))
    out["apiKey"] = _mask_secret(str(settings.get("apiKey") or ""))
    out["password"] = _mask_secret(str(settings.get("password") or ""))
    out["webhookSecret"] = _mask_secret(str(settings.get("webhookSecret") or ""))
    return out


def public_hami_config(settings: Dict[str, Any]) -> Dict[str, Any]:
    mode = settings.get("mode", "mock")
    return {
        "enabled": mode != "disabled",
        "mode": mode,
        "modeLabel": "متصل به سرور حامی" if mode == "live" else ("شبیه‌ساز حامی (Mock)" if mode == "mock" else "غیرفعال"),
        "taxRatePercent": float(settings.get("taxRatePercent") or 0.0),
        "serviceChargePercent": float(settings.get("serviceChargePercent") or 0.0),
        "packagingFee": int(settings.get("packagingFee") or 0),
        "deliveryFee": int(settings.get("deliveryFee") or 0),
        "requirePhoneForDelivery": bool(settings.get("requirePhoneForDelivery", True)),
    }


def get_hami_mappings(cafe_id: str) -> List[Dict[str, Any]]:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            rows = conn.execute(
                "SELECT * FROM hami_mappings WHERE cafe_id=? ORDER BY entity_type, local_id, variant_key",
                (cafe_id,),
            ).fetchall()
            return [
                {
                    "entityType": r["entity_type"],
                    "localId": r["local_id"],
                    "variantKey": r["variant_key"],
                    "hamiId": r["hami_id"] or "",
                    "hamiCode": r["hami_code"] or "",
                    "meta": json.loads(r["meta_json"] or "{}"),
                    "updatedAt": r["updated_at"],
                }
                for r in rows
            ]
        finally:
            conn.close()


def get_mapping(cafe_id: str, entity_type: str, local_id: str, variant_key: str = "") -> Optional[Dict[str, Any]]:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            r = conn.execute(
                "SELECT * FROM hami_mappings WHERE cafe_id=? AND entity_type=? AND local_id=? AND variant_key=?",
                (cafe_id, entity_type, local_id, variant_key),
            ).fetchone()
            if not r:
                return None
            return {
                "entityType": r["entity_type"],
                "localId": r["local_id"],
                "variantKey": r["variant_key"],
                "hamiId": r["hami_id"] or "",
                "hamiCode": r["hami_code"] or "",
                "meta": json.loads(r["meta_json"] or "{}"),
                "updatedAt": r["updated_at"],
            }
        finally:
            conn.close()


def find_local_by_hami_ref(cafe_id: str, entity_type: str, hami_id: str = "", hami_code: str = "") -> Optional[Dict[str, Any]]:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            r = None
            if hami_id:
                r = conn.execute(
                    "SELECT * FROM hami_mappings WHERE cafe_id=? AND entity_type=? AND hami_id=?",
                    (cafe_id, entity_type, str(hami_id)),
                ).fetchone()
            if not r and hami_code:
                r = conn.execute(
                    "SELECT * FROM hami_mappings WHERE cafe_id=? AND entity_type=? AND hami_code=?",
                    (cafe_id, entity_type, str(hami_code)),
                ).fetchone()
            if not r:
                return None
            return {
                "entityType": r["entity_type"],
                "localId": r["local_id"],
                "variantKey": r["variant_key"],
                "hamiId": r["hami_id"] or "",
                "hamiCode": r["hami_code"] or "",
                "meta": json.loads(r["meta_json"] or "{}"),
            }
        finally:
            conn.close()


def upsert_mapping(
    cafe_id: str,
    entity_type: str,
    local_id: str,
    variant_key: str = "",
    hami_id: str = "",
    hami_code: str = "",
    meta: Optional[Dict[str, Any]] = None,
) -> None:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            conn.execute(
                """
                INSERT INTO hami_mappings (cafe_id, entity_type, local_id, variant_key, hami_id, hami_code, meta_json, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(cafe_id, entity_type, local_id, variant_key) DO UPDATE SET
                    hami_id=CASE WHEN excluded.hami_id != '' THEN excluded.hami_id ELSE hami_mappings.hami_id END,
                    hami_code=CASE WHEN excluded.hami_code != '' THEN excluded.hami_code ELSE hami_mappings.hami_code END,
                    meta_json=excluded.meta_json,
                    updated_at=excluded.updated_at
                """,
                (
                    cafe_id,
                    entity_type,
                    str(local_id),
                    str(variant_key or ""),
                    str(hami_id or ""),
                    str(hami_code or ""),
                    json.dumps(meta or {}, ensure_ascii=False),
                    now_iso(),
                ),
            )
            conn.commit()
        finally:
            conn.close()


def bulk_save_mappings(cafe_id: str, rows: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            ts = now_iso()
            for r in rows:
                conn.execute(
                    """
                    INSERT INTO hami_mappings (cafe_id, entity_type, local_id, variant_key, hami_id, hami_code, meta_json, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(cafe_id, entity_type, local_id, variant_key) DO UPDATE SET
                        hami_id=excluded.hami_id,
                        hami_code=excluded.hami_code,
                        meta_json=excluded.meta_json,
                        updated_at=excluded.updated_at
                    """,
                    (
                        cafe_id,
                        str(r.get("entityType") or "product"),
                        str(r.get("localId") or ""),
                        str(r.get("variantKey") or ""),
                        str(r.get("hamiId") or ""),
                        str(r.get("hamiCode") or ""),
                        json.dumps(r.get("meta") or {}, ensure_ascii=False),
                        ts,
                    ),
                )
            conn.commit()
        finally:
            conn.close()
    return get_hami_mappings(cafe_id)


def enqueue_sync_job(
    cafe_id: str,
    entity_type: str,
    entity_id: str,
    action: str,
    payload: Dict[str, Any],
    idempotency_key: str,
    max_attempts: int = 5,
) -> Dict[str, Any]:
    init_db()
    ts = now_iso()
    with _DB_LOCK:
        conn = _connect()
        try:
            existing = conn.execute(
                "SELECT * FROM hami_sync_queue WHERE idempotency_key=?",
                (idempotency_key,),
            ).fetchone()
            if existing:
                return _row_to_job(existing)
            cur = conn.execute(
                """
                INSERT INTO hami_sync_queue (
                    cafe_id, idempotency_key, entity_type, entity_id, action,
                    payload_json, status, attempts, max_attempts, next_retry_at,
                    created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?, 0, ?, ?)
                """,
                (
                    cafe_id,
                    idempotency_key,
                    entity_type,
                    str(entity_id),
                    action,
                    json.dumps(payload, ensure_ascii=False),
                    max_attempts,
                    ts,
                    ts,
                ),
            )
            conn.commit()
            row = conn.execute("SELECT * FROM hami_sync_queue WHERE id=?", (cur.lastrowid,)).fetchone()
            return _row_to_job(row)
        finally:
            conn.close()


def _row_to_job(r: sqlite3.Row) -> Dict[str, Any]:
    return {
        "id": r["id"],
        "cafeId": r["cafe_id"],
        "idempotencyKey": r["idempotency_key"],
        "entityType": r["entity_type"],
        "entityId": r["entity_id"],
        "action": r["action"],
        "payload": json.loads(r["payload_json"] or "{}"),
        "status": r["status"],
        "attempts": int(r["attempts"]),
        "maxAttempts": int(r["max_attempts"]),
        "nextRetryAt": int(r["next_retry_at"]),
        "lastHttpStatus": int(r["last_http_status"] or 0),
        "lastError": r["last_error"] or "",
        "response": json.loads(r["response_json"] or "{}"),
        "createdAt": r["created_at"],
        "updatedAt": r["updated_at"],
    }


def get_sync_queue(cafe_id: str, limit: int = 80) -> List[Dict[str, Any]]:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            rows = conn.execute(
                "SELECT * FROM hami_sync_queue WHERE cafe_id=? ORDER BY id DESC LIMIT ?",
                (cafe_id, limit),
            ).fetchall()
            return [_row_to_job(r) for r in rows]
        finally:
            conn.close()


def get_sync_job(cafe_id: str, job_id: int) -> Optional[Dict[str, Any]]:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            r = conn.execute("SELECT * FROM hami_sync_queue WHERE id=? AND cafe_id=?", (job_id, cafe_id)).fetchone()
            return _row_to_job(r) if r else None
        finally:
            conn.close()


def get_due_sync_jobs(limit: int = 20) -> List[Dict[str, Any]]:
    init_db()
    now = now_ms()
    with _DB_LOCK:
        conn = _connect()
        try:
            rows = conn.execute(
                """
                SELECT * FROM hami_sync_queue
                WHERE status IN ('pending', 'retrying')
                  AND attempts < max_attempts
                  AND next_retry_at <= ?
                ORDER BY id ASC LIMIT ?
                """,
                (now, limit),
            ).fetchall()
            return [_row_to_job(r) for r in rows]
        finally:
            conn.close()


def update_sync_job(
    job_id: int,
    status: str,
    attempts: int,
    next_retry_at: int = 0,
    last_http_status: int = 0,
    last_error: str = "",
    response: Optional[Dict[str, Any]] = None,
) -> None:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            conn.execute(
                """
                UPDATE hami_sync_queue
                SET status=?, attempts=?, next_retry_at=?, last_http_status=?, last_error=?, response_json=?, updated_at=?
                WHERE id=?
                """,
                (
                    status,
                    attempts,
                    next_retry_at,
                    last_http_status,
                    last_error,
                    json.dumps(response or {}, ensure_ascii=False),
                    now_iso(),
                    job_id,
                ),
            )
            conn.commit()
        finally:
            conn.close()


def delete_sync_job(cafe_id: str, job_id: int) -> bool:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            cur = conn.execute("DELETE FROM hami_sync_queue WHERE id=? AND cafe_id=?", (job_id, cafe_id))
            conn.commit()
            return cur.rowcount > 0
        finally:
            conn.close()


def add_sync_log(
    cafe_id: str,
    direction: str,
    action: str,
    method: str,
    url: str,
    request_data: Any,
    response_status: int,
    response_data: Any,
    duration_ms: int,
    ok: bool,
    error: str = "",
) -> None:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            conn.execute(
                """
                INSERT INTO hami_sync_logs (
                    cafe_id, direction, action, method, url, request_json,
                    response_status, response_json, duration_ms, ok, error, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    cafe_id,
                    direction,
                    action,
                    method,
                    url,
                    json.dumps(request_data if request_data is not None else {}, ensure_ascii=False),
                    int(response_status),
                    json.dumps(response_data if response_data is not None else {}, ensure_ascii=False),
                    int(duration_ms),
                    1 if ok else 0,
                    str(error or ""),
                    now_iso(),
                ),
            )
            # Keep most recent 250 logs per cafe
            conn.execute(
                """
                DELETE FROM hami_sync_logs
                WHERE cafe_id=? AND id NOT IN (
                    SELECT id FROM hami_sync_logs WHERE cafe_id=? ORDER BY id DESC LIMIT 250
                )
                """,
                (cafe_id, cafe_id),
            )
            conn.commit()
        finally:
            conn.close()


def get_sync_logs(cafe_id: str, limit: int = 80) -> List[Dict[str, Any]]:
    init_db()
    with _DB_LOCK:
        conn = _connect()
        try:
            rows = conn.execute(
                "SELECT * FROM hami_sync_logs WHERE cafe_id=? ORDER BY id DESC LIMIT ?",
                (cafe_id, limit),
            ).fetchall()
            return [
                {
                    "id": r["id"],
                    "cafeId": r["cafe_id"],
                    "direction": r["direction"],
                    "action": r["action"],
                    "method": r["method"],
                    "url": r["url"],
                    "request": json.loads(r["request_json"] or "{}"),
                    "responseStatus": int(r["response_status"] or 0),
                    "response": json.loads(r["response_json"] or "{}"),
                    "durationMs": int(r["duration_ms"] or 0),
                    "ok": bool(r["ok"]),
                    "error": r["error"] or "",
                    "createdAt": r["created_at"],
                }
                for r in rows
            ]
        finally:
            conn.close()
