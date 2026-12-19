#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

echo "========================================================"
echo "  Cafe Digital Menus + Hami POS Unified API Server"
echo "========================================================"
echo "Portal:          http://127.0.0.1:8080/"
echo "Kitchen Display: http://127.0.0.1:8080/kitchen.html"
echo "Hami Simulator:  http://127.0.0.1:8080/hami-simulator.html"
echo ""
echo "Menus & Admins (Default PIN: 1234):"
echo "  1. ansoo     -> /ansoo-menu/index.html         | /ansoo-menu/imadmin/"
echo "  2. august    -> /august-menu/index.html        | /august-menu/imadmin/"
echo "  3. naya      -> /naya-menu/index.html          | /naya-menu/imadmin/"
echo "  4. florence  -> /florence-menu/index.html      | /florence-menu/imadmin/"
echo "  5. template  -> /cafe-menu-template/index.html | /cafe-menu-template/imadmin/"
echo "  6. brioche   -> /brioche-reference/index.html  | /brioche-reference/imadmin/"
echo "========================================================"

exec python3 -m uvicorn server.app:app --host 127.0.0.1 --port 8080
