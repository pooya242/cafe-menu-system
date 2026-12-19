"""Standalone site cloner and deployment packager for each cafe + its dedicated Hami POS API.

Usage example:
    python tools/clone-site.py ^
        --site brioche ^
        --out C:\\deploy\\cafe-brioche ^
        --cafe-name "کافه رشد" ^
        --domain menu.example-cafe.ir ^
        --port 8091 ^
        --hami-mode live ^
        --hami-url https://pos.example-cafe.ir:8443 ^
        --hami-auth bearer ^
        --hami-key YOUR_SECRET_TOKEN ^
        --hami-branch 1 ^
        --hami-terminal 1 ^
        --hami-currency rial ^
        --admin-pin 4829
"""

from __future__ import annotations

import argparse
import json
import secrets
import shutil
import sys
from pathlib import Path
from typing import Any, Dict

REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from server.db import DEFAULT_ENDPOINTS  # noqa: E402
from server.site_registry import SITES  # noqa: E402


def _ignore_copy(_src: str, names: list[str]) -> set[str]:
    ignored = set()
    for n in names:
        if n in ("__pycache__", "data", ".git", ".pytest_cache", ".mypy_cache"):
            ignored.add(n)
        elif n.endswith(".pyc") or n.endswith(".pyo"):
            ignored.add(n)
    return ignored


def build_clone(args: argparse.Namespace) -> Path:
    cafe_id = args.site.strip().lower()
    if cafe_id not in SITES:
        raise SystemExit(f"سایت نامعتبر: {cafe_id}. گزینه‌های مجاز: {', '.join(SITES.keys())}")

    meta = SITES[cafe_id]
    out_dir = Path(args.out).resolve()
    if out_dir.exists() and any(out_dir.iterdir()):
        if not args.overwrite:
            raise SystemExit(f"پوشه مقصد خالی نیست: {out_dir}\nبرای جایگزینی، کلید --overwrite را اضافه کنید.")
        shutil.rmtree(out_dir)

    out_dir.mkdir(parents=True, exist_ok=True)
    pub_dir = out_dir / "public"
    pub_dir.mkdir(parents=True, exist_ok=True)

    # 1. Copy selected cafe folder as public/site/
    src_site = REPO_ROOT / meta["folder"]
    if not src_site.is_dir():
        raise SystemExit(f"پوشه مبدا سایت پیدا نشد: {src_site}")
    shutil.copytree(src_site, pub_dir / "site", ignore=_ignore_copy)

    # 2. Copy shared web assets & root utility tools
    for shared_name in ("shared-admin", "shared-order", "shared-images"):
        src_shared = REPO_ROOT / shared_name
        if src_shared.is_dir():
            shutil.copytree(src_shared, pub_dir / shared_name, ignore=_ignore_copy)

    for tool_html in ("kitchen.html", "hami-simulator.html"):
        src_html = REPO_ROOT / tool_html
        if src_html.is_file():
            shutil.copy2(src_html, pub_dir / tool_html)

    # 3. Copy bundled Vazir fonts referenced by shared stylesheets (/naya-menu/assets/fonts/...)
    src_fonts = REPO_ROOT / "naya-menu" / "assets" / "fonts"
    if src_fonts.is_dir():
        dst_fonts = pub_dir / "naya-menu" / "assets" / "fonts"
        dst_fonts.parent.mkdir(parents=True, exist_ok=True)
        shutil.copytree(src_fonts, dst_fonts, ignore=_ignore_copy)

    # 4. Copy server/ package (clean, without dev DB or __pycache__)
    shutil.copytree(REPO_ROOT / "server", out_dir / "server", ignore=_ignore_copy)
    (out_dir / "server" / "data").mkdir(parents=True, exist_ok=True)

    webhook_secret = args.webhook_secret.strip() if args.webhook_secret else secrets.token_urlsafe(24)
    cafe_display = args.cafe_name.strip() if args.cafe_name else meta["name"]

    # 5. Generate hami-config.json
    hami_cfg: Dict[str, Any] = {
        "cafeId": cafe_id,
        "mode": args.hami_mode,
        "baseUrl": args.hami_url.strip(),
        "authType": args.hami_auth,
        "apiKey": args.hami_key.strip(),
        "apiKeyHeader": args.hami_key_header.strip() or "X-Api-Key",
        "username": args.hami_username.strip(),
        "password": args.hami_password.strip(),
        "branchId": args.hami_branch.strip() or "1",
        "terminalId": args.hami_terminal.strip() or "1",
        "hamiCurrency": args.hami_currency,
        "siteToRialMultiplier": int(meta["siteToRialMultiplier"]),
        "payloadStyle": args.hami_style,
        "verifySsl": not args.no_verify_ssl,
        "timeoutSeconds": 12,
        "webhookSecret": webhook_secret,
        "syncProducts": True,
        "syncPrices": True,
        "syncAvailability": True,
        "syncCategories": True,
        "syncInvoices": True,
        "syncCustomers": True,
        "autoConfirmOnPreparing": True,
        "autoRejectOnCancel": True,
        "printInKitchen": True,
        "pullIntervalSec": 0,
        "addNewProductsOnPull": False,
        "taxRatePercent": float(args.tax_rate or 0.0),
        "serviceChargePercent": 0.0,
        "packagingFee": 0,
        "deliveryFee": 0,
        "endpoints": dict(DEFAULT_ENDPOINTS),
    }
    if args.cafe_name.strip():
        hami_cfg["siteInfo"] = {"name": cafe_display, "currency": meta["currency"]}

    (out_dir / "hami-config.json").write_text(
        json.dumps(hami_cfg, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    # 6. Generate .env
    env_lines = [
        f"# Standalone Deployment Configuration for {cafe_id} ({cafe_display})",
        f"SINGLE_SITE_ID={cafe_id}",
        f"PORT={args.port}",
        f"HAMI_MODE={args.hami_mode}",
        f"HAMI_BASE_URL={args.hami_url.strip()}",
        f"HAMI_AUTH_TYPE={args.hami_auth}",
        f"HAMI_API_KEY={args.hami_key.strip()}",
        f"HAMI_API_KEY_HEADER={args.hami_key_header.strip() or 'X-Api-Key'}",
        f"HAMI_USERNAME={args.hami_username.strip()}",
        f"HAMI_PASSWORD={args.hami_password.strip()}",
        f"HAMI_BRANCH_ID={args.hami_branch.strip() or '1'}",
        f"HAMI_TERMINAL_ID={args.hami_terminal.strip() or '1'}",
        f"HAMI_CURRENCY={args.hami_currency}",
        f"HAMI_PAYLOAD_STYLE={args.hami_style}",
        f"HAMI_VERIFY_SSL={'false' if args.no_verify_ssl else 'true'}",
        f"HAMI_WEBHOOK_SECRET={webhook_secret}",
    ]
    if args.admin_pin.strip():
        env_lines.append(f"ADMIN_INITIAL_PIN={args.admin_pin.strip()}")
    else:
        env_lines.append("# ADMIN_INITIAL_PIN=1234  (default initial PIN; change after first login)")
    if args.kds_pin.strip():
        env_lines.append(f"KDS_PIN={args.kds_pin.strip()}")
    else:
        env_lines.append("# KDS_PIN=  (optional extra token for remote KDS stations)")

    (out_dir / ".env").write_text("\n".join(env_lines) + "\n", encoding="utf-8")

    # 7. Start scripts
    (out_dir / "start.bat").write_text(
        f"""@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo ====================================================
echo   {cafe_id} Standalone Menu + Hami Server
echo ====================================================
echo   Customer Menu : http://127.0.0.1:{args.port}/
echo   Admin + Hami  : http://127.0.0.1:{args.port}/imadmin/
echo   Kitchen KDS   : http://127.0.0.1:{args.port}/kitchen.html
echo   Hami Mock POS : http://127.0.0.1:{args.port}/hami-simulator.html
echo ====================================================
python -m uvicorn server.app:app --host 0.0.0.0 --port {args.port}
pause
""",
        encoding="utf-8",
    )

    (out_dir / "start.sh").write_text(
        f"""#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
echo "Customer Menu : http://127.0.0.1:{args.port}/"
echo "Admin + Hami  : http://127.0.0.1:{args.port}/imadmin/"
echo "Kitchen KDS   : http://127.0.0.1:{args.port}/kitchen.html"
echo "Hami Simulator: http://127.0.0.1:{args.port}/hami-simulator.html"
exec python3 -m uvicorn server.app:app --host 0.0.0.0 --port {args.port}
""",
        encoding="utf-8",
    )

    # 8. Dockerfile & docker-compose.yml
    (out_dir / "Dockerfile").write_text(
        f"""FROM python:3.12-slim

WORKDIR /app
COPY server/requirements.txt ./server/requirements.txt
RUN pip install --no-cache-dir -r ./server/requirements.txt

COPY server ./server
COPY public ./public
COPY hami-config.json ./hami-config.json

ENV SINGLE_SITE_ID={cafe_id}
ENV PUBLIC_ROOT=/app/public
ENV CAFE_DB_PATH=/app/server/data/cafe_hami.db
EXPOSE {args.port}

CMD ["uvicorn", "server.app:app", "--host", "0.0.0.0", "--port", "{args.port}"]
""",
        encoding="utf-8",
    )

    (out_dir / "docker-compose.yml").write_text(
        f"""services:
  cafe-menu-hami:
    build: .
    container_name: cafe-{cafe_id}-hami
    restart: unless-stopped
    env_file:
      - .env
    environment:
      SINGLE_SITE_ID: "{cafe_id}"
      PUBLIC_ROOT: "/app/public"
      CAFE_DB_PATH: "/app/server/data/cafe_hami.db"
    ports:
      - "{args.port}:{args.port}"
    volumes:
      - ./server/data:/app/server/data
      - ./hami-config.json:/app/hami-config.json
""",
        encoding="utf-8",
    )

    # 9. Nginx reverse proxy example (with SSE streaming support)
    (out_dir / "nginx.conf.example").write_text(
        f"""server {{
    listen 80;
    server_name {args.domain};

    client_max_body_size 10M;

    # SSE real-time updates (Admin, Kitchen KDS, Order Tracking)
    location ~ ^/api/sites/.+/events$ {{
        proxy_pass http://127.0.0.1:{args.port};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Connection "";
        proxy_buffering off;
        proxy_cache off;
        proxy_read_timeout 3600s;
    }}

    location / {{
        proxy_pass http://127.0.0.1:{args.port};
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }}
}}
""",
        encoding="utf-8",
    )

    # 10. Systemd service template
    (out_dir / "cafe-hami.service").write_text(
        f"""[Unit]
Description=Cafe Menu & Hami POS API Server ({cafe_id})
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/cafe-{cafe_id}
EnvironmentFile=/opt/cafe-{cafe_id}/.env
ExecStart=/usr/bin/python3 -m uvicorn server.app:app --host 127.0.0.1 --port {args.port}
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
""",
        encoding="utf-8",
    )

    # 11. Deployment README (Persian)
    pin_display = args.admin_pin.strip() or "1234 (پین پیش‌فرض — پس از ورود تغییر دهید)"
    (out_dir / "DEPLOY.md").write_text(
        f"""# راهنمای استقرار اختصاصی — {cafe_display} (`{cafe_id}`)

این بسته یک کلون کامل و مستقل فقط برای سایت **{cafe_display}** (`{cafe_id}`) همراه با سرور اتصال دوطرفه به نرم‌افزار حامی است.

## مسیرهای سرویس
- **منوی مشتری:** `https://{args.domain}/` (یا `http://127.0.0.1:{args.port}/`)
- **پنل مدیریت + تنظیمات حامی:** `https://{args.domain}/imadmin/`
- **پین اولیه مدیریت:** `{pin_display}`
- **نمایشگر زنده سیستم کافی‌شاپ (KDS):** `https://{args.domain}/kitchen.html`
- **شبیه‌ساز تست حامی (در حالت Mock):** `https://{args.domain}/hami-simulator.html`
- **آدرس وب‌هوک برای ثبت در نرم‌افزار حامی مشتری:**
  - URL: `https://{args.domain}/api/sites/{cafe_id}/hami/webhook`
  - Header: `X-Hami-Secret: {webhook_secret}`

## روش ۱: اجرای مستقیم روی سرور ویندوز / لینوکس
```bash
pip install -r server/requirements.txt
# ویندوز:
start.bat
# لینوکس:
chmod +x start.sh && ./start.sh
```

## روش ۲: اجرا با Docker Compose
```bash
docker compose up -d --build
```

## اتصال به سرور واقعی حامی مشتری
می‌توانید تنظیمات اتصال حامی را به هر یک از ۳ روش زیر وارد کنید:
1. از داخل پنل مدیریت (`/imadmin/` ← تب `🔌 اتصال حامی (API)`) به‌صورت گرافیکی و بدون ری‌استارت.
2. ویرایش فایل `.env` (در صورتی که هنوز از داخل پنل ذخیره نشده باشد) یا `hami-config.json`.
3. با تغییر حالت به `live` و زدن دکمه **«🔌 تست اتصال حامی»**، از برقراری ارتباط مطمئن شوید و یک بار **«⬆️ ارسال کل منو به حامی»** یا تطبیق کد کالاها (SKU) را انجام دهید.
""",
        encoding="utf-8",
    )

    return out_dir


def main() -> None:
    p = argparse.ArgumentParser(description="Clone one cafe menu + dedicated FastAPI/Hami server package.")
    p.add_argument("--site", required=True, choices=list(SITES.keys()), help="Target cafe site ID")
    p.add_argument("--out", required=True, help="Destination directory for standalone cloned server")
    p.add_argument("--cafe-name", default="", help="Optional custom display name for this cloned customer cafe")
    p.add_argument("--domain", default="menu.example.ir", help="Target domain for nginx.conf.example & webhook docs")
    p.add_argument("--port", type=int, default=8080, help="HTTP server port (default: 8080)")
    p.add_argument("--hami-mode", default="live", choices=["mock", "live", "disabled"], help="Hami mode (default: live)")
    p.add_argument("--hami-url", default="", help="Customer Hami API base URL")
    p.add_argument("--hami-auth", default="bearer", choices=["bearer", "api_key_header", "basic", "token_exchange", "custom_headers"])
    p.add_argument("--hami-key", default="", help="Customer Hami API key or bearer token")
    p.add_argument("--hami-key-header", default="X-Api-Key", help="API key header name if auth=api_key_header")
    p.add_argument("--hami-username", default="", help="Hami API username (basic/token_exchange)")
    p.add_argument("--hami-password", default="", help="Hami API password (basic/token_exchange)")
    p.add_argument("--hami-branch", default="1", help="Hami Branch ID")
    p.add_argument("--hami-terminal", default="1", help="Hami Terminal ID")
    p.add_argument("--hami-currency", default="rial", choices=["rial", "toman"], help="Currency expected by customer Hami server")
    p.add_argument("--hami-style", default="standard_camel", choices=["standard_camel", "hami_pascal", "custom_map"])
    p.add_argument("--no-verify-ssl", action="store_true", help="Disable TLS certificate check for self-signed POS hosts")
    p.add_argument("--tax-rate", type=float, default=0.0, help="Default VAT percent (default: 0)")
    p.add_argument("--webhook-secret", default="", help="Inbound Hami webhook secret (auto-generated if omitted)")
    p.add_argument("--admin-pin", default="", help="Initial admin PIN for the cloned cafe")
    p.add_argument("--kds-pin", default="", help="Optional KDS token/PIN for remote kitchen screens")
    p.add_argument("--overwrite", action="store_true", help="Overwrite destination folder if non-empty")

    args = p.parse_args()
    out_dir = build_clone(args)
    print(f"[OK] Cloned '{args.site}' standalone server package at: {out_dir}")
    print(f"     Entry URLs once started: /  and  /imadmin/  (port {args.port})")


if __name__ == "__main__":
    main()
