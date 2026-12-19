@echo off
chcp 65001 >nul
set "DIR=%~dp0"

set "CHROME="
if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "CHROME=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined CHROME if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "CHROME=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
if not defined CHROME if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "CHROME=%LocalAppData%\Google\Chrome\Application\chrome.exe"

if defined CHROME (
    start "" "%CHROME%" ^
        "%DIR%ansoo-menu\index.html" ^
        "%DIR%august-menu\index.html" ^
        "%DIR%naya-menu\index.html" ^
        "%DIR%florence-menu\index.html" ^
        "%DIR%cafe-menu-template\index.html" ^
        "%DIR%brioche-reference\index.html" ^
        "%DIR%kitchen.html"
) else (
    start chrome "%DIR%ansoo-menu\index.html"
    start chrome "%DIR%august-menu\index.html"
    start chrome "%DIR%naya-menu\index.html"
    start chrome "%DIR%florence-menu\index.html"
    start chrome "%DIR%cafe-menu-template\index.html"
    start chrome "%DIR%brioche-reference\index.html"
    start chrome "%DIR%kitchen.html"
)
