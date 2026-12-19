"""Site registry, environment loader, and base catalog parser for all 6 cafe menus."""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional

SERVER_DIR = Path(__file__).resolve().parent
WORKSPACE_ROOT = SERVER_DIR.parent


def _load_dotenv() -> None:
    """Load key=value pairs from .env if present without overriding existing env vars."""
    candidates = [WORKSPACE_ROOT / ".env", SERVER_DIR / ".env"]
    for env_path in candidates:
        if not env_path.is_file():
            continue
        try:
            text = env_path.read_text(encoding="utf-8")
        except OSError:
            continue
        for raw_line in text.splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, val = line.split("=", 1)
            key = key.strip()
            val = val.strip()
            if len(val) >= 2 and ((val[0] == val[-1] == '"') or (val[0] == val[-1] == "'")):
                val = val[1:-1]
            if key and key not in os.environ:
                os.environ[key] = val


_load_dotenv()


def get_public_root() -> Path:
    custom = os.environ.get("PUBLIC_ROOT", "").strip()
    if custom:
        return Path(custom).resolve()
    cloned_public = WORKSPACE_ROOT / "public"
    if (cloned_public / "shared-admin").is_dir():
        return cloned_public.resolve()
    return WORKSPACE_ROOT.resolve()


def get_single_site_id() -> str:
    return os.environ.get("SINGLE_SITE_ID", "").strip()


def get_db_path() -> Path:
    raw = os.environ.get("CAFE_DB_PATH", "").strip()
    if raw:
        return Path(raw).resolve()
    return (SERVER_DIR / "data" / "cafe_hami.db").resolve()


def get_hami_config_file() -> Optional[Path]:
    raw = os.environ.get("HAMI_CONFIG_FILE", "").strip()
    if raw:
        p = Path(raw).resolve()
        if p.is_file():
            return p
    default_p = WORKSPACE_ROOT / "hami-config.json"
    if default_p.is_file():
        return default_p
    return None


SITES: Dict[str, Dict[str, Any]] = {
    "ansoo": {
        "cafeId": "ansoo",
        "folder": "ansoo-menu",
        "name": "کافه نمونه ۱",
        "enName": "Sample Cafe 1",
        "prefix": "C1",
        "currency": "ریال",
        "siteToRialMultiplier": 1,
        "catalogType": "ansoo_json",
        "catalogRelPath": "assets/js/admin-catalog.js",
        "pages": ["index.html", "en.html"],
        "supportsVariants": False,
        "bilingual": True,
    },
    "august": {
        "cafeId": "august",
        "folder": "august-menu",
        "name": "کافه نمونه ۲",
        "enName": "Sample Cafe 2",
        "prefix": "C2",
        "currency": "تومان",
        "siteToRialMultiplier": 10000,
        "catalogType": "august_js",
        "catalogRelPath": "assets/js/menu-data.js",
        "pages": ["index.html", "products.html"],
        "supportsVariants": False,
        "bilingual": False,
    },
    "naya": {
        "cafeId": "naya",
        "folder": "naya-menu",
        "name": "کافه نمونه ۳",
        "enName": "Sample Cafe 3",
        "prefix": "C3",
        "currency": "تومان",
        "siteToRialMultiplier": 10000,
        "catalogType": "naya_js",
        "catalogRelPath": "assets/js/menu-data.js",
        "pages": ["index.html", "products.html", "basket.html", "orders.html"],
        "supportsVariants": False,
        "bilingual": False,
    },
    "florence": {
        "cafeId": "florence",
        "folder": "florence-menu",
        "name": "کافه نمونه ۴",
        "enName": "Sample Cafe 4",
        "prefix": "C4",
        "currency": "تومان",
        "siteToRialMultiplier": 10,
        "catalogType": "florence_json",
        "catalogRelPath": "assets/js/admin-catalog.js",
        "pages": ["index.html"],
        "supportsVariants": False,
        "bilingual": False,
    },
    "template": {
        "cafeId": "template",
        "folder": "cafe-menu-template",
        "name": "کافه نمونه ۵",
        "enName": "Sample Cafe 5",
        "prefix": "C5",
        "currency": "تومان",
        "siteToRialMultiplier": 10,
        "catalogType": "template_js",
        "catalogRelPath": "data.js",
        "pages": ["index.html"],
        "supportsVariants": True,
        "bilingual": False,
    },
    "brioche": {
        "cafeId": "brioche",
        "folder": "brioche-reference",
        "name": "کافه نمونه ۶",
        "enName": "Sample Cafe 6",
        "prefix": "C6",
        "currency": "تومان",
        "siteToRialMultiplier": 10,
        "catalogType": "brioche_json",
        "catalogRelPath": "assets/js/admin-catalog.js",
        "pages": ["index.html", "about.html"],
        "supportsVariants": True,
        "bilingual": False,
    },
}

_DIGIT_MAP = str.maketrans("۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩", "01234567890123456789")
_BASE_CATALOG_CACHE: Dict[str, Dict[str, Any]] = {}


def normalize_digits(text: Any) -> str:
    return str(text or "").translate(_DIGIT_MAP)


def norm_fa(text: Any) -> str:
    s = normalize_digits(text)
    s = s.replace("ي", "ی").replace("ك", "ک").replace("ة", "ه")
    s = re.sub(r"[أإآ]", "ا", s)
    s = s.replace("\u200c", " ")
    s = re.sub(r"\s+", " ", s).strip().lower()
    return s


def parse_price(value: Any) -> int:
    if isinstance(value, bool):
        return 0
    if isinstance(value, (int, float)):
        return int(round(value)) if value > 0 else 0
    clean = re.sub(r"[,،\s\u200c]+", "", normalize_digits(value))
    if not clean or "رایگان" in clean or "free" in clean.lower():
        return 0
    m = re.search(r"\d+", clean)
    if not m:
        return 0
    try:
        v = int(m.group(0))
        return v if v > 0 else 0
    except ValueError:
        return 0


def active_sites() -> Dict[str, Dict[str, Any]]:
    single = get_single_site_id()
    if single and single in SITES:
        return {single: SITES[single]}
    return SITES


def get_site_dir(cafe_id: str) -> Path:
    meta = SITES[cafe_id]
    public_root = get_public_root()
    single = get_single_site_id()
    if single == cafe_id and (public_root / "site").is_dir():
        return public_root / "site"
    return public_root / meta["folder"]


def _js_object_to_json(src: str) -> Any:
    """Convert a clean JS object literal (single-quoted strings, comments, unquoted keys, trailing commas) to JSON."""
    out: List[str] = []
    i = 0
    n = len(src)
    in_str: Optional[str] = None
    while i < n:
        ch = src[i]
        if in_str:
            if ch == "\\" and i + 1 < n:
                nxt = src[i + 1]
                if in_str == "'" and nxt == "'":
                    out.append("'")
                else:
                    out.append(ch + nxt)
                i += 2
                continue
            if ch == in_str:
                out.append('"')
                in_str = None
            elif ch == '"' and in_str == "'":
                out.append('\\"')
            else:
                out.append(ch)
            i += 1
            continue
        if ch in ('"', "'"):
            in_str = ch
            out.append('"')
            i += 1
            continue
        if ch == "/" and i + 1 < n and src[i + 1] == "*":
            end = src.find("*/", i + 2)
            i = n if end == -1 else end + 2
            continue
        if ch == "/" and i + 1 < n and src[i + 1] == "/":
            end = src.find("\n", i + 2)
            i = n if end == -1 else end + 1
            continue
        out.append(ch)
        i += 1

    s = "".join(out)
    res: List[str] = []
    i = 0
    n = len(s)
    in_str_b = False
    while i < n:
        ch = s[i]
        if in_str_b:
            res.append(ch)
            if ch == "\\" and i + 1 < n:
                i += 1
                res.append(s[i])
            elif ch == '"':
                in_str_b = False
            i += 1
            continue
        if ch == '"':
            in_str_b = True
            res.append(ch)
            i += 1
            continue
        if ch in ("{", ","):
            res.append(ch)
            i += 1
            m = re.match(r"(\s*)([A-Za-z_][A-Za-z0-9_]*)(\s*:)", s[i:])
            if m:
                res.append(m.group(1) + '"' + m.group(2) + '"' + m.group(3))
                i += len(m.group(0))
            continue
        res.append(ch)
        i += 1

    s2 = "".join(res)
    res2: List[str] = []
    i = 0
    n = len(s2)
    in_str_b = False
    while i < n:
        ch = s2[i]
        if in_str_b:
            res2.append(ch)
            if ch == "\\" and i + 1 < n:
                i += 1
                res2.append(s2[i])
            elif ch == '"':
                in_str_b = False
            i += 1
            continue
        if ch == '"':
            in_str_b = True
            res2.append(ch)
            i += 1
            continue
        if ch == ",":
            j = i + 1
            while j < n and s2[j] in " \t\r\n":
                j += 1
            if j < n and s2[j] in "}]":
                i += 1
                continue
        res2.append(ch)
        i += 1

    return json.loads("".join(res2))


def load_base_catalog(cafe_id: str) -> Dict[str, Any]:
    if cafe_id in _BASE_CATALOG_CACHE:
        return _BASE_CATALOG_CACHE[cafe_id]

    meta = SITES.get(cafe_id)
    if not meta:
        return {"info": {}, "categories": [], "items": []}

    file_path = get_site_dir(cafe_id) / meta["catalogRelPath"]
    if not file_path.is_file():
        return {"info": {"name": meta["name"]}, "categories": [], "items": []}

    raw = file_path.read_text(encoding="utf-8")
    ctype = meta["catalogType"]
    categories: List[Dict[str, Any]] = []
    items: List[Dict[str, Any]] = []
    info: Dict[str, Any] = {"name": meta["name"], "currency": meta["currency"]}

    if ctype in ("ansoo_json", "florence_json", "brioche_json"):
        m = re.search(r"=\s*(\{.*\})\s*;?\s*$", raw, re.S)
        data = json.loads(m.group(1)) if m else {}
        info = dict(data.get("info") or info)
        info.setdefault("currency", meta["currency"])
        for c in data.get("categories") or []:
            categories.append({
                "id": str(c.get("id", "")),
                "name": str(c.get("name", "")),
                "enName": str(c.get("enName", "")),
                "subtitle": str(c.get("subtitle", "")),
                "image": str(c.get("image", "")),
            })
        for it in data.get("items") or []:
            raw_vars = it.get("variants") or []
            norm_vars: List[Dict[str, Any]] = []
            for idx, v in enumerate(raw_vars):
                vp = parse_price(v.get("price", 0))
                if vp == 0:
                    # Handle brioche br_2 where price is embedded inside label (e.g. "367,000 تومان")
                    vp = parse_price(v.get("label", ""))
                norm_vars.append({
                    "key": f"v{idx}",
                    "label": str(v.get("label", "")),
                    "price": vp,
                    "icon": str(v.get("icon", "☕")),
                })
            base_price = parse_price(it.get("price", 0))
            if base_price == 0 and norm_vars:
                base_price = norm_vars[0]["price"]
            items.append({
                "id": str(it.get("id", "")),
                "categoryId": str(it.get("categoryId", "")),
                "name": str(it.get("name", "")),
                "enName": str(it.get("enName", "")),
                "description": str(it.get("description", "")),
                "enDescription": str(it.get("enDescription", "")),
                "price": base_price,
                "variants": norm_vars,
                "image": str(it.get("image", "")),
                "available": it.get("available", True) is not False,
            })

    elif ctype == "august_js":
        m = re.search(r"window\.AUGUST_MENU_DATA\s*=\s*(\{.*\})\s*;?", raw, re.S)
        data = _js_object_to_json(m.group(1)) if m else {}
        for c in data.get("categories") or []:
            cid = str(c.get("id", ""))
            categories.append({
                "id": cid,
                "name": str(c.get("name", "")),
                "enName": "",
                "subtitle": "",
                "image": str(c.get("image", "")),
            })
            for it in c.get("items") or []:
                items.append({
                    "id": str(it.get("id", "")),
                    "categoryId": cid,
                    "name": str(it.get("name", "")),
                    "enName": "",
                    "description": str(it.get("description", "")),
                    "enDescription": "",
                    "price": parse_price(it.get("price", 0)),
                    "variants": [],
                    "image": str(it.get("image", "")),
                    "available": it.get("available", True) is not False,
                })

    elif ctype == "naya_js":
        m = re.search(r"var\s+data\s*=\s*(\{.*?\})\s*;\s*var\s+byId", raw, re.S)
        data = _js_object_to_json(m.group(1)) if m else {}
        for c in data.get("categories") or []:
            cid = str(c.get("id", ""))
            categories.append({
                "id": cid,
                "name": str(c.get("name", "")),
                "enName": "",
                "subtitle": "",
                "image": str(c.get("image", "")),
            })
            for it in c.get("items") or []:
                items.append({
                    "id": str(it.get("id", "")),
                    "categoryId": cid,
                    "name": str(it.get("name", "")),
                    "enName": "",
                    "description": str(it.get("description", "")),
                    "enDescription": "",
                    "price": parse_price(it.get("price", 0)),
                    "variants": [],
                    "image": str(it.get("image", "")),
                    "available": it.get("available", True) is not False,
                })

    elif ctype == "template_js":
        m = re.search(r"window\.CAFE_MENU_DATA\s*=\s*(\{.*\})\s*;?", raw, re.S)
        data = _js_object_to_json(m.group(1)) if m else {}
        info = dict(data.get("cafe") or info)
        info.setdefault("currency", meta["currency"])
        for c in data.get("categories") or []:
            if c.get("id") == "all":
                continue
            categories.append({
                "id": str(c.get("id", "")),
                "name": str(c.get("title", "")),
                "enName": str(c.get("subtitle", "")),
                "subtitle": str(c.get("subtitle", "")),
                "icon": str(c.get("icon", "")),
                "image": "",
            })
        for p in data.get("products") or []:
            raw_vars = p.get("variants") or []
            norm_vars = [
                {
                    "key": f"v{idx}",
                    "label": str(v.get("label", "")),
                    "price": parse_price(v.get("price", 0)),
                    "icon": str(v.get("icon", "☕")),
                }
                for idx, v in enumerate(raw_vars)
            ]
            base_price = norm_vars[0]["price"] if norm_vars else parse_price(p.get("price", 0))
            items.append({
                "id": "tpl_" + str(p.get("id", "")),
                "rawId": str(p.get("id", "")),
                "categoryId": str(p.get("category", "")),
                "name": str(p.get("title", "")),
                "enName": str(p.get("enTitle", "")),
                "description": str(p.get("description", "")),
                "enDescription": "",
                "price": base_price,
                "variants": norm_vars,
                "image": str(p.get("image", "")),
                "available": p.get("available", True) is not False,
            })

    result = {"info": info, "categories": categories, "items": items}
    _BASE_CATALOG_CACHE[cafe_id] = result
    return result


def get_merged_catalog(cafe_id: str, config: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Merge base catalog with saved admin config overrides & custom entries."""
    base = load_base_catalog(cafe_id)
    cfg = config or {}
    meta = SITES.get(cafe_id, {})
    info = {**base.get("info", {}), **(cfg.get("info") or {})}
    info.setdefault("currency", meta.get("currency", "تومان"))

    cat_ov = cfg.get("categoryOverrides") or {}
    categories: List[Dict[str, Any]] = []
    cats_map: Dict[str, Dict[str, Any]] = {}

    for c in base.get("categories", []):
        cid = str(c["id"])
        ov = cat_ov.get(cid) or {}
        mc = {
            "id": cid,
            "name": ov.get("name", c.get("name", "")),
            "enName": ov.get("enName", c.get("enName", "")),
            "subtitle": ov.get("subtitle", c.get("subtitle", "")),
            "image": ov.get("image", c.get("image", "")),
            "hidden": bool(ov.get("hidden", False)),
            "isCustom": False,
        }
        categories.append(mc)
        cats_map[cid] = mc

    for cc in cfg.get("customCategories") or []:
        if not isinstance(cc, dict) or not cc.get("id"):
            continue
        cid = str(cc["id"])
        ov = cat_ov.get(cid) or {}
        mc = {
            "id": cid,
            "name": ov.get("name", cc.get("name", "")),
            "enName": ov.get("enName", cc.get("enName", "")),
            "subtitle": ov.get("subtitle", cc.get("subtitle", "")),
            "image": ov.get("image", cc.get("image", "")),
            "hidden": bool(ov.get("hidden", False)),
            "isCustom": True,
        }
        categories.append(mc)
        cats_map[cid] = mc

    item_ov = cfg.get("itemOverrides") or {}
    items: List[Dict[str, Any]] = []

    for it in base.get("items", []):
        iid = str(it["id"])
        ov = item_ov.get(iid) or {}
        raw_vars = ov.get("variants") if isinstance(ov.get("variants"), list) else it.get("variants", [])
        norm_vars: List[Dict[str, Any]] = []
        for idx, v in enumerate(raw_vars or []):
            vp = parse_price(v.get("price", 0))
            if vp == 0:
                vp = parse_price(v.get("label", ""))
            norm_vars.append({
                "key": f"v{idx}",
                "label": str(v.get("label", "")),
                "price": vp,
                "icon": str(v.get("icon", "☕")),
                "hamiCode": str(v.get("hamiCode", "")),
            })
        price = parse_price(ov["price"]) if "price" in ov and ov["price"] is not None else parse_price(it.get("price", 0))
        if norm_vars and ("price" not in ov or price == 0):
            price = norm_vars[0]["price"]
        cat_id = str(ov.get("categoryId") or it.get("categoryId", ""))
        cat_hidden = bool(cats_map.get(cat_id, {}).get("hidden", False))
        items.append({
            "id": iid,
            "categoryId": cat_id,
            "categoryName": cats_map.get(cat_id, {}).get("name", ""),
            "name": ov.get("name", it.get("name", "")),
            "enName": ov.get("enName", it.get("enName", "")),
            "description": ov.get("description", it.get("description", "")),
            "enDescription": ov.get("enDescription", it.get("enDescription", "")),
            "price": price,
            "variants": norm_vars,
            "image": ov.get("image", it.get("image", "")),
            "available": bool(ov["available"]) if "available" in ov else bool(it.get("available", True)),
            "hidden": bool(ov.get("hidden", False)) or cat_hidden,
            "hamiCode": str(ov.get("hamiCode", "")),
            "isCustom": False,
        })

    for ci in cfg.get("customItems") or []:
        if not isinstance(ci, dict) or not ci.get("id"):
            continue
        iid = str(ci["id"])
        raw_vars = ci.get("variants") if isinstance(ci.get("variants"), list) else []
        norm_vars = [
            {
                "key": f"v{idx}",
                "label": str(v.get("label", "")),
                "price": parse_price(v.get("price", 0)),
                "icon": str(v.get("icon", "☕")),
                "hamiCode": str(v.get("hamiCode", "")),
            }
            for idx, v in enumerate(raw_vars)
        ]
        price = norm_vars[0]["price"] if norm_vars else parse_price(ci.get("price", 0))
        cat_id = str(ci.get("categoryId") or (categories[0]["id"] if categories else "general"))
        cat_hidden = bool(cats_map.get(cat_id, {}).get("hidden", False))
        items.append({
            "id": iid,
            "categoryId": cat_id,
            "categoryName": cats_map.get(cat_id, {}).get("name", ""),
            "name": str(ci.get("name", "")),
            "enName": str(ci.get("enName", "")),
            "description": str(ci.get("description", "")),
            "enDescription": str(ci.get("enDescription", "")),
            "price": price,
            "variants": norm_vars,
            "image": str(ci.get("image", "../shared-images/espresso.jpg")),
            "available": ci.get("available", True) is not False,
            "hidden": bool(ci.get("hidden", False)) or cat_hidden,
            "hamiCode": str(ci.get("hamiCode", "")),
            "isCustom": True,
        })

    return {"info": info, "categories": categories, "catsMap": cats_map, "items": items}
