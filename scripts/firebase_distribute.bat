@echo off
:: ─────────────────────────────────────────────────────────────────────────────
:: AirIsDrop Firebase App Distribution Automation Script (Windows)
:: Uploads built release APK to Firebase App Distribution & sends Google email
:: ─────────────────────────────────────────────────────────────────────────────
setlocal enabledelayedexpansion

echo.
echo  ╔══════════════════════════════════════════════════════╗
echo  ║   AirIsDrop Firebase App Distribution Distributor    ║
echo  ║   Target Tester: ariesthadeus0@gmail.com             ║
echo  ╚══════════════════════════════════════════════════════╝
echo.

set ROOT=%~dp0..
set APP_ID=1:253583993856:android:f2730fe4582bda35817ce5
set APK_PATH=%ROOT%\build\app\outputs\flutter-apk\app-release.apk

if not exist "%APK_PATH%" (
    set APK_PATH=%ROOT%\build\app\outputs\flutter-apk\app-arm64-v8a-release.apk
)

if not exist "%APK_PATH%" (
    echo ERROR: Release APK not found. Building release APK first...
    cd /d "%ROOT%"
    call flutter build apk --release --no-tree-shake-icons
)

echo.
echo [1/2] Verifying Firebase CLI...
call firebase --version >nul 2>&1
if %ERRORLEVEL% neq 0 (
    echo Firebase CLI not found. Installing firebase-tools via npm...
    call npm install -g firebase-tools
)

echo.
echo [2/2] Distributing APK to Firebase App Distribution...
call firebase appdistribution:distribute "%APK_PATH%" ^
    --app "%APP_ID%" ^
    --testers "ariesthadeus0@gmail.com" ^
    --release-notes "AirIsDrop UAT BUILD100 Signed Release (AES-256 + Ultrasonic Spatial Transfer)"

if %ERRORLEVEL% equ 0 (
    echo.
    echo  SUCCESS! Firebase download link sent directly to ariesthadeus0@gmail.com via Google Firebase!
) else (
    echo.
    echo  Firebase login required. Please run: npx firebase login
)

endlocal
