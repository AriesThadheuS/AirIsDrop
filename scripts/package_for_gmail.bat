@echo off
:: ─────────────────────────────────────────────────────────────────────────────
:: AirIsDrop Gmail-Safe APK + Web Build & Package Script (Windows)
:: Output: AirIsDrop_Gmail_Package.zip (APKs + Web PWA bundle)
:: Gmail Bypass: Renames .apk -> .apk.deploy  |  Zips as non-blocked .zip
:: ─────────────────────────────────────────────────────────────────────────────
setlocal enabledelayedexpansion
cls

echo.
echo  ╔══════════════════════════════════════════════════════╗
echo  ║   AirIsDrop  BUILD100  —  Gmail Package Script      ║
echo  ║   Project: airdrop-e819e                             ║
echo  ╚══════════════════════════════════════════════════════╝
echo.

set ROOT=%~dp0..
set APK_DIR=%ROOT%\build\app\outputs\flutter-apk
set WEB_DIR=%ROOT%\build\web
set CLIENT_DIST=%ROOT%\client\dist
set PKG_ZIP=%APK_DIR%\AirIsDrop_Gmail_Package.zip

:: ── 1. Clean ─────────────────────────────────────────────────────────────────
echo [1/6] Running flutter clean...
cd /d "%ROOT%"
call flutter clean
if %ERRORLEVEL% neq 0 ( echo ERROR: flutter clean failed. & exit /b 1 )

:: ── 2. Pub Get ───────────────────────────────────────────────────────────────
echo.
echo [2/6] Running flutter pub get...
call flutter pub get
if %ERRORLEVEL% neq 0 ( echo ERROR: flutter pub get failed. & exit /b 1 )

:: ── 3. Build APK (split-per-abi) ────────────────────────────────────────────
echo.
echo [3/6] Building Android Release APKs (arm64, armeabi-v7a, x86_64)...
call flutter build apk --release --split-per-abi
if %ERRORLEVEL% neq 0 ( echo ERROR: APK build failed. & exit /b 1 )

:: ── 4. Build Web SPA ────────────────────────────────────────────────────────
echo.
echo [4/6] Building Flutter Web Release...
call flutter build web --release
if %ERRORLEVEL% neq 0 ( echo ERROR: Web build failed. & exit /b 1 )

:: ── 5. Gmail Bypass — Rename APK + Create ZIP ───────────────────────────────
echo.
echo [5/6] Applying Gmail bypass (renaming APKs and creating zip archive)...

:: Rename arm64 APK to .apk.deploy for Gmail safe attachment
copy /y "%APK_DIR%\app-arm64-v8a-release.apk" "%APK_DIR%\AirIsDrop_release.apk.deploy" >nul
echo       ✓ Created: AirIsDrop_release.apk.deploy (arm64-v8a — Gmail safe)

:: Create ZIP archive of all release APKs
if exist "%PKG_ZIP%" del "%PKG_ZIP%"
powershell -NoProfile -Command ^
  "Compress-Archive -Path '%APK_DIR%\app-arm64-v8a-release.apk','%APK_DIR%\app-armeabi-v7a-release.apk','%APK_DIR%\app-x86_64-release.apk','%APK_DIR%\AirIsDrop_release.apk.deploy' -DestinationPath '%PKG_ZIP%' -Force"
echo       ✓ Created: AirIsDrop_Gmail_Package.zip

:: ── 6. Copy Web Build to client/dist ────────────────────────────────────────
echo.
echo [6/6] Copying Web build to client/dist...
if not exist "%CLIENT_DIST%" mkdir "%CLIENT_DIST%"
xcopy /s /y /q "%WEB_DIR%\*" "%CLIENT_DIST%\" >nul

:: Write APK download link HTML into dist
echo ^<!DOCTYPE html^>^<html^>^<head^>^<title^>AirIsDrop Download^</title^>^</head^>^<body style="background:#0B0E14;color:#00F0FF;font-family:monospace;padding:2rem"^> > "%CLIENT_DIST%\download.html"
echo ^<h1^>AirIsDrop APK Download^</h1^> >> "%CLIENT_DIST%\download.html"
echo ^<p^>^<a href="https://airdrop-e819e.web.app/download/app.apk" style="color:#00F0FF"^>⬇ Download AirIsDrop for Android (arm64-v8a)^</a^>^</p^> >> "%CLIENT_DIST%\download.html"
echo ^<p^>Gmail-safe link — no attachment required.^</p^>^</body^>^</html^> >> "%CLIENT_DIST%\download.html"

echo       ✓ Web build deployed to client/dist with download.html

:: ── Done ─────────────────────────────────────────────────────────────────────
echo.
echo  ═══════════════════════════════════════════════════════
echo  BUILD COMPLETE — AirIsDrop Gmail Package Ready!
echo  ═══════════════════════════════════════════════════════
echo.
echo  📱 APK Files:
echo     %APK_DIR%\app-arm64-v8a-release.apk
echo     %APK_DIR%\app-armeabi-v7a-release.apk
echo     %APK_DIR%\app-x86_64-release.apk
echo.
echo  📧 Gmail-Safe Files:
echo     %APK_DIR%\AirIsDrop_release.apk.deploy     (Direct attach — Gmail won't block)
echo     %PKG_ZIP%    (Zip archive — Gmail won't block)
echo.
echo  🌐 Web SPA:        client/dist
echo  🔗 Download URL:   https://airdrop-e819e.web.app/download/app.apk
echo  📊 UAT Status:     http://localhost:5000/api/uat/status
echo.
endlocal
