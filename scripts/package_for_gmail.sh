#!/bin/bash
# ─────────────────────────────────────────────────────────────────────────────
# AirIsDrop Gmail-Safe APK + Web Build & Package Script (Linux / macOS)
# Output: AirIsDrop_Gmail_Package.zip (APKs + Web PWA bundle)
# Gmail Bypass: Renames .apk -> .apk.deploy  |  Zips as non-blocked .zip
# ─────────────────────────────────────────────────────────────────────────────
set -e

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APK_DIR="$ROOT/build/app/outputs/flutter-apk"
WEB_DIR="$ROOT/build/web"
CLIENT_DIST="$ROOT/client/dist"
PKG_ZIP="$APK_DIR/AirIsDrop_Gmail_Package.zip"

echo ""
echo "╔══════════════════════════════════════════════════════╗"
echo "║   AirIsDrop  BUILD100  —  Gmail Package Script      ║"
echo "║   Project: airdrop-e819e                             ║"
echo "╚══════════════════════════════════════════════════════╝"
echo ""

cd "$ROOT"

# ── 1. Clean ─────────────────────────────────────────────────────────────────
echo "[1/6] Running flutter clean..."
flutter clean

# ── 2. Pub Get ───────────────────────────────────────────────────────────────
echo ""
echo "[2/6] Running flutter pub get..."
flutter pub get

# ── 3. Build APK ─────────────────────────────────────────────────────────────
echo ""
echo "[3/6] Building Android Release APKs (arm64-v8a, armeabi-v7a, x86_64)..."
flutter build apk --release --split-per-abi

# ── 4. Build Web ─────────────────────────────────────────────────────────────
echo ""
echo "[4/6] Building Flutter Web Release..."
flutter build web --release

# ── 5. Gmail Bypass — Rename APK + Create ZIP ───────────────────────────────
echo ""
echo "[5/6] Applying Gmail bypass..."

cp "$APK_DIR/app-arm64-v8a-release.apk" "$APK_DIR/AirIsDrop_release.apk.deploy"
echo "      ✓ Created: AirIsDrop_release.apk.deploy (arm64-v8a — Gmail safe)"

rm -f "$PKG_ZIP"
zip -j "$PKG_ZIP" \
  "$APK_DIR/app-arm64-v8a-release.apk" \
  "$APK_DIR/app-armeabi-v7a-release.apk" \
  "$APK_DIR/app-x86_64-release.apk" \
  "$APK_DIR/AirIsDrop_release.apk.deploy"
echo "      ✓ Created: AirIsDrop_Gmail_Package.zip"

# ── 6. Copy Web Build to client/dist ────────────────────────────────────────
echo ""
echo "[6/6] Copying Web build to client/dist..."
mkdir -p "$CLIENT_DIST"
cp -r "$WEB_DIR/"* "$CLIENT_DIST/"

# Write APK download link HTML into dist
cat > "$CLIENT_DIST/download.html" << 'HTML'
<!DOCTYPE html>
<html>
<head><title>AirIsDrop Download</title></head>
<body style="background:#0B0E14;color:#00F0FF;font-family:monospace;padding:2rem">
<h1>AirIsDrop APK Download</h1>
<p><a href="https://airdrop-e819e.web.app/download/app.apk" style="color:#00F0FF">
  ⬇ Download AirIsDrop for Android (arm64-v8a)
</a></p>
<p>Gmail-safe link — no attachment required.</p>
</body>
</html>
HTML
echo "      ✓ Web build deployed to client/dist with download.html"

# ── Done ─────────────────────────────────────────────────────────────────────
echo ""
echo "═══════════════════════════════════════════════════════"
echo "BUILD COMPLETE — AirIsDrop Gmail Package Ready!"
echo "═══════════════════════════════════════════════════════"
echo ""
echo "📱 APK Files:"
echo "   $APK_DIR/app-arm64-v8a-release.apk"
echo "   $APK_DIR/app-armeabi-v7a-release.apk"
echo "   $APK_DIR/app-x86_64-release.apk"
echo ""
echo "📧 Gmail-Safe Files:"
echo "   $APK_DIR/AirIsDrop_release.apk.deploy"
echo "   $PKG_ZIP"
echo ""
echo "🌐 Web SPA:        client/dist"
echo "🔗 Download URL:   https://airdrop-e819e.web.app/download/app.apk"
echo "📊 UAT Status:     http://localhost:5000/api/uat/status"
echo ""
