# AirIsDrop — Bluetooth-Free, GPS-Free, Hand-Biometric-Only Architecture Matrix

## 1. Codebase BLE / GPS / Proximity Inventory

| Surface / Module | Current Behavior | Biometric-Only Mode Contract |
|---|---|---|
| [public/receiver.html](file:///d:/AirIsDrop/public/receiver.html#L490-L518) | Optional `navigator.geolocation.getCurrentPosition()` for `FREE` 10m proximity chip. Zero `navigator.bluetooth` / BLE APIs anywhere in `public/`. | When `window.__AIRISDROP_BIOMETRIC_ONLY === true` or `?biometricOnly=1`, skips `navigator.geolocation` and displays `Biometric-Only Mode (No GPS/BLE)`. |
| [server/routes/transferRoutes.js](file:///d:/AirIsDrop/server/routes/transferRoutes.js#L2680-L2700) | `/pending-grabs` applies Haversine 10m gate for `FREE` when both sender & receiver coords are present; skips for `PRO`/`ENTERPRISE`/`SUPER_USER`. | When `BIOMETRIC_ONLY_MODE=true` in env, `withinProximity` resolves to `true` and verification relies solely on 21-point normalized hand biometrics + liveness + challenge nonces. |
| [server/config/webrtcConfig.js](file:///d:/AirIsDrop/server/config/webrtcConfig.js#L285) | Server-side TURN/STUN region lookup only (never exposes client GPS). | Unchanged; TURN `iceTransportPolicy: 'relay'` hides peer IP. |

## 2. Security & Reliability Controls Verified

1. **Hand Normalization & Spoof Resistance:** Wrist-origin + palm-scale (`0 -> 9`) normalization in [hand-normalization.js](file:///d:/AirIsDrop/server/utils/hand-normalization.js), 3D Z-variance + velocity `LivenessDetector` in [biometricLiveness.js](file:///d:/AirIsDrop/server/middleware/biometricLiveness.js), single-use 60s challenge nonces (`GET /api/v1/transfer/biometric-challenge`), and progressive per-user lockout (`429 BIOMETRIC_LOCKED_OUT`) in [biometricTelemetry.js](file:///d:/AirIsDrop/server/services/biometricTelemetry.js).
2. **AES-256-GCM Chunk & Staging Binding:** `p2p-encrypted.js` + `file-decrypt.js` + `/upload-staged` bind AAD `${sessionId}:${chunkIndex}` (`${sessionId}:0` for single-blob), with `bufferedAmountLowThreshold` WebRTC DataChannel backpressure and `STAGING_TTL_HOURS` / `reconcileExpiredSessions()` expiry.
3. **Admin Observability:** `GET /api/admin/audit/backend` exposes masked `biometricTelemetry` (match-band histogram, spoof-block count, lockout/replay counters, average latency) with zero raw embeddings or keys.
