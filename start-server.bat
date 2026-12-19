@echo off
chcp 65001 >nul
cd /d "%~dp0"

echo ========================================================
echo   سرور یکپارچه ۶ منوی دیجیتال کافه + API نرم‌افزار حامی
echo ========================================================
echo.
echo پورتال اصلی:          http://127.0.0.1:8080/
echo نمایشگر زنده سفارش:   http://127.0.0.1:8080/kitchen.html
echo شبیه‌ساز حامی (Mock):  http://127.0.0.1:8080/hami-simulator.html
echo.
echo منوهای مشتری و پنل مدیریت (پین پیش‌فرض: 1234):
echo   1. ansoo     : http://127.0.0.1:8080/ansoo-menu/index.html        ^| /ansoo-menu/imadmin/
echo   2. august    : http://127.0.0.1:8080/august-menu/index.html       ^| /august-menu/imadmin/
echo   3. naya      : http://127.0.0.1:8080/naya-menu/index.html         ^| /naya-menu/imadmin/
echo   4. florence  : http://127.0.0.1:8080/florence-menu/index.html     ^| /florence-menu/imadmin/
echo   5. template  : http://127.0.0.1:8080/cafe-menu-template/index.html^| /cafe-menu-template/imadmin/
echo   6. brioche   : http://127.0.0.1:8080/brioche-reference/index.html ^| /brioche-reference/imadmin/
echo ========================================================
echo.

python -m uvicorn server.app:app --host 127.0.0.1 --port 8080
pause
