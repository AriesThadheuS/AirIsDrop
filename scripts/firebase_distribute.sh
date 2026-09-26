#!/bin/bash
# ─────────────────────────────────────────────────────────────────────────────
# AirIsDrop Firebase App Distribution Automation Script (Linux / macOS)
# Uploads built release APK to Firebase App Distribution & sends Google email
# ─────────────────────────────────────────────────────────────────────────────
set -e

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_ID="1:253583993856:android:f2730fe4582bda35817ce5"
APK_PATH="$ROOT/build/app/outputs/flutter-apk/app-release.apk"

if [ ! -f "$APK_PATH" ]; then
    APK_PATH="$ROOT/build/app/outputs/flutter-apk/app-arm64-v8a-release.apk"
fi

if [ ! -f "$APK_PATH" ]; then
    echo "Release APK not found. Building release APK first..."
    cd "$ROOT"
    flutter build apk --release --no-tree-shake-icons
fi

echo ""
echo "[1/2] Verifying Firebase CLI..."
if ! command -v firebase &> /dev/null; then
    echo "Firebase CLI not found. Installing firebase-tools..."
    npm install -g firebase-tools
fi

echo ""
echo "[2/2] Distributing APK to Firebase App Distribution..."
firebase appdistribution:distribute "$APK_PATH" \
    --app "$APP_ID" \
    --testers "ariesthadeus0@gmail.com" \
    --release-notes "AirIsDrop UAT BUILD100 Signed Release (AES-256 + Ultrasonic Spatial Transfer)"

echo ""
echo "SUCCESS! Firebase download link sent directly to ariesthadeus0@gmail.com!"
