# AirIsDrop — Webcam, Ultrasonic & AWS RDS Verification Report
*Date: 2026-11-28 | Principal QA Architect, Hardware/Media & Cloud Release Engineer*

---

## Executive Summary

| Area | Automated / Code Verification | Real Physical / Cloud Hardware Status | Overall |
|------|-------------------------------|---------------------------------------|---------|
| **1. Webcam + MediaPipe Hand Gesture** | ✅ Verified (`hasCameraClass: true`, `hasHandsClass: true`, `hasHandTracking: true`, `enrollmentComplete` unlocks `#save-biometrics-btn`) | ⚠️ **No physical webcam** attached to this Windows host (`Get-PnpDevice -Class Camera` returned empty) | Code Fixed & Fake-Media Verified |
| **2. Two-Device Acoustic Ultrasonic + WebRTC** | ✅ Verified (`hasFSK: true`, `hasRadar: true`, `fskInitOk: true`, `transmitOk: true` @ `48000 Hz`; WebRTC E2E `89/89` bytes exact match) | ⚠️ **No physical audio endpoint** attached (`Get-PnpDevice -Class AudioEndpoint` returned empty); two-device air-gap speaker→mic test requires two physical devices | Code Fixed & E2E Verified |
| **3. AWS RDS (`database-1`) & Cloud Readiness** | ✅ `init-cloud-db.js` + `sql/setup_canonical.sql` fixed & verified on local MySQL (`15/15 OK`, `0 Fail`); `/api/health` `200 OK` | ❌ **Blocked by VPC/Network:** `database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com:3306` resolves to private VPC IP `172.31.11.97` (`TcpTestSucceeded: False`, `ETIMEDOUT`) | Schema Ready; RDS Public Access / SG Needed |

---

## 1. Physical Webcam + Real MediaPipe Hand Gesture Verification

### Hardware & Environment Observation
- `Get-PnpDevice -Class Camera,AudioEndpoint -Status OK` returned **0 physical camera or audio devices** on this Windows environment.
- Using Chromium with `--use-fake-ui-for-media-stream` and `--use-fake-device-for-media-stream`:
  - `navigator.mediaDevices.enumerateDevices()` detected `fake_device_0` (`videoinput`).
  - On `hand-registration.html` and `receiver.html`: `typeof Camera !== 'undefined'` (`true`), `typeof Hands !== 'undefined'` (`true`), `!!window.HandTracking` (`true`).

### Real Bugs Found & Fixed
1. **`public/hand-registration.html` — `enrollmentComplete` clicked a `disabled` button:**
   - **Root Cause:** `#save-biometrics-btn` starts with `disabled`. When camera enrollment completed (`enrollmentComplete`), the handler called `document.getElementById('save-biometrics-btn')?.click()` without enabling it first. In HTML, `.click()` on a `disabled` button is silently ignored, leaving physical webcam users stuck at `"GESTURES CAPTURED — Saving…"`.
   - **Fix:** Enabled `saveBtn.disabled = false` before calling `saveBtn.click()`.
   - **Verified (`task-1120`):** `Save button disabled before enrollmentComplete: true | after: false`.
2. **`public/js/hand_tracking.js` — `getUserMedia` fallback had no frame detection loop:**
   - **Root Cause:** When `Camera` (`camera_utils.js`) was absent, the `getUserMedia` fallback opened `<video>` but never ran `requestAnimationFrame` to feed frames to `HandTrackingState.hands.send({ image: videoElement })`.
   - **Fix:** Added a `requestAnimationFrame` loop (`pumpFrame`) when `videoElement.readyState >= 2` and cancelled `rafId` inside `HandTrackingState.camera.stop()`.
3. **`public/receiver.html` — Missing MediaPipe scripts & 30fps `open_hand` spam:**
   - **Root Cause:** `receiver.html` did not include `@mediapipe/camera_utils/camera_utils.js` or `@mediapipe/hands/hands.js`, and its `handGesture` listener had no concurrency lock or throttle, firing 30 `/api/v1/transfer/status` or `/ungrab` requests per second while an open hand was held.
   - **Fix:** Added both MediaPipe `<script>` tags to `receiver.html` and added `_ungrabInProgress` + 2000ms `_lastGestureCheckAt` debounce around `validateGestureAndAccept`.

---

## 2. Two-Device Acoustic Ultrasonic Proximity & Transfer Verification

### Real Bugs Found & Fixed
1. **`public/js/ultrasonic.js` — `window.UltrasonicFSK` was never exported:**
   - **Root Cause:** `'use strict'` top-level `class UltrasonicFSK` does not attach to `window`, so `window.UltrasonicFSK` was `undefined` on both `sender.html` and `receiver.html`, silently skipping FSK initialization.
   - **Fix:** Added `if (typeof window !== 'undefined') window.UltrasonicFSK = UltrasonicFSK;`.
2. **`public/js/ultrasonic-radar-v6.js` — Export name & method mismatch:**
   - **Root Cause:** File exported `window.UltrasonicRadarV6` with `startBeacon`, whereas `sender.html` checked `window.UltrasonicRadar?.startUltrasonicBeacon`.
   - **Fix:** Added `window.UltrasonicRadar` alias exposing `startUltrasonicBeacon`, `stopUltrasonicBeacon`, `startUltrasonicScanner`, and `stopUltrasonicScanner`.
3. **`public/sender.html` & `public/receiver.html` — Protocol mismatch & session overwrite guard:**
   - **Root Cause:** `sender.html` only started `UltrasonicRadar` (raw sweep without `sessionId`), while `receiver.html` listened on `UltrasonicFSK` (TDMA FSK expecting `sessionId`).
   - **Fix:** Wired `sender.html` `performGrab()` to also broadcast `senderUlt.transmitBeacon(sessionId)` every 2s (cleaned up on `onComplete` / `pagehide`), and guarded `receiver.html` `ult.onDiscovery` so it does not overwrite an already-verified `window._activeStagingSessionId`.

### Verification Results (`task-1120`)
- **Sender (`sender.html`):** `{"hasFSK":true,"hasRadar":true,"fskInitOk":true,"transmitOk":true,"sampleRate":48000}`
- **Receiver (`receiver.html`):** `{"hasCameraClass":true,"hasHandsClass":true,"hasFSK":true,"hasRadar":true,"radarFreq":"19,200 Hz ACTIVE"}`
- **Full Two-Context E2E Transfer (`e2e_camera_biometric_transfer.cjs`):**
  - `✅ DOWNLOAD VERIFIED! Suggested filename: airisdrop_e2e_test.txt`
  - `Saved bytes: 89 | Expected bytes: 89 | Exact content match: true`
  - Zero `404` requests on Sender and Receiver (only 3 expected `401` cold-load checks: `/api/auth/refresh`, `GET/HEAD /api/v1/payments/status`).

---

## 3. AWS RDS MySQL (`database-1`) & Cloud Readiness Check

### Connectivity Test Against `database-1`
- **Endpoint:** `database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com:3306` (`user: admin`)
- **DNS Resolution:** `172.31.11.97` (private VPC IP in `172.31.0.0/16`)
- **TCP Check (`Test-NetConnection -Port 3306`):** `TcpTestSucceeded: False`, `PingSucceeded: False`
- **`mysql2` SSL Connection Test:** `FAILED: connect ETIMEDOUT`
- **Root Cause (External AWS Config):** RDS `database-1` is configured with **Public access: No** (or its VPC Security Group does not allow inbound TCP `3306` from external IPs / Render).

### Code & Schema Bugs Found & Fixed
1. **`server/scripts/init-cloud-db.js` — Failed on fresh RDS before `CREATE DATABASE`:**
   - **Root Cause:** Passed `database` in `mysql.createConnection(...)` before running `setup_canonical.sql`, which would fail with `ER_BAD_DB_ERROR` on a fresh RDS instance where `airisdrop` does not exist yet.
   - **Fix:** Connect without `database` first, execute `CREATE DATABASE IF NOT EXISTS \`airisdrop\`` + `USE \`airisdrop\``, then run `setup_canonical.sql`.
2. **`sql/setup_canonical.sql` — Schema drift vs. live routes:**
   - Fixed `p2p_sessions.receiver_id` → `receiver_uid` (matches `server/routes/p2pRoutes.js` & `server/routes/transferRoutes.js`).
   - Added `transferred_at DATETIME NULL` and `expires_at DATETIME NULL` to `encrypted_sessions`.
   - Added `hand_biometrics` table definition.
- **Verification on Local MySQL (`node scripts/init-cloud-db.js`):** `Total: 15 | ✅ OK: 15 | ⚠️ Skip: 0 | ❌ Fail: 0` (`SSL: enabled`).
- **Health Check (`GET http://localhost:3000/api/health`):** `200 OK` (`{"status":"ok","db":"connected as airisdrop_app@localhost"}`).

### Remaining Cloud Steps for User
1. In AWS RDS Console → `database-1` → **Modify**: enable **Publicly accessible = Yes** (if connecting from Render/local) and add an inbound **Security Group rule** for **MySQL/Aurora (TCP 3306)** from your IP / Render egress IPs.
2. Run `DB_HOST=database-1.cls2i6ii4t0s.ap-southeast-2.rds.amazonaws.com DB_USER=admin DB_PASSWORD=<password> DB_NAME=airisdrop DB_SSL=true node server/scripts/init-cloud-db.js`.
3. Set `DB_HOST`, `DB_PORT=3306`, `DB_USER`, `DB_PASSWORD`, `DB_NAME=airisdrop`, `DB_SSL=true`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, `FIREBASE_SERVICE_ACCOUNT_BASE64`, and `CORS_ORIGIN=https://airisdrop.web.app` in Render Dashboard.
