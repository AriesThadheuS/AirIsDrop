# AirIsDrop — E2E Camera, Biometric & Sender-to-Receiver Transfer Report

**Date:** 2026-11-27  
**Role:** Principal QA & Browser Automation Lead (Playwright)  
**Target:** `http://localhost:3000` (Express + Socket.io `/signal` + MySQL 8.0)  
**Browser Flags:** `--use-fake-ui-for-media-stream --use-fake-device-for-media-stream --autoplay-policy=no-user-gesture-required --disable-features=WebRtcHideLocalIpsWithMdns`  
**Result:** 🟢 **FULL E2E PASS — 89-byte encrypted file transferred over WebRTC DataChannel & verified byte-for-byte on download**

---

## 1. Real vs Simulated in Automation

| Component | Real vs Simulated | Detail |
|---|---|---|
| Camera & `getUserMedia` Stream | **Real Browser MediaStream (Fake Device)** | Chromium `--use-fake-device-for-media-stream` (`fake_device_0`, `640x480`, `readyState: "live"`) |
| 21-Point Hand Landmarks | **Simulated (Deterministic Vectors)** | Chromium's fake video pattern has no physical human hand for MediaPipe Hands WASM, so deterministic 21-point normalized vectors were injected via `window.HandTracking.setEnrolledLandmarks()` & `handGesture` events |
| Biometric Normalization, Hashing & Similarity | **Real Backend + WebCrypto** | Server `normalizeHandLandmarks()`, SHA-256 hash, PBKDF2/HKDF 96-char cipher key, MySQL `hand_biometrics` persistence, `/grab` & `/ungrab` 100.0% similarity verification |
| Signaling & WebRTC DataChannel | **Real Socket.io + Real RTCPeerConnection** | Socket.io `/signal` namespace, SDP Offer/Answer, ICE candidate exchange, AES-256-GCM encryption, IndexedDB `ChunkStore`, SHA-256 integrity verification, browser Blob download |

---

## 2. Phase-by-Phase Execution Results

### Phase 1: Hand Registration + Camera (3s Wait) + Unique ID Save
- **Sender (`hand-registration.html`):**
  - Camera activated (`#bio-video` `srcObject` active, `fake_device_0`, `640x480`, `isDetecting: true`).
  - Waited **3.0 seconds** with live video stream active.
  - Saved via `POST /api/user/hand-biometrics` → **HTTP 200** (`cipherKeyLength: 96`, `handDetected: "RIGHT"`).
  - Assigned & persisted Unique ID: **`AIR_HAND_16C3FDC3CC87`** in `sessionStorage`, `localStorage`, and `#toast-hash`.
- **Receiver (`hand-registration.html`):**
  - Camera activated (`fake_device_0`, `640x480`, `isDetecting: true`), waited **3.0 seconds**.
  - Saved via `POST /api/user/hand-biometrics` → **HTTP 200** (`AIR_HAND_2E9702C471A2`, distinct landmark seed to pass Global Unique Hand Lock).

### Phase 2: Receiver Listening + Camera Active (`receiver.html`)
- Opened in a separate Playwright `BrowserContext` (`acceptDownloads: true`).
- Camera active (`hasCameraStream: true` on `#rx-video`), IndexedDB (`AirIsDrop_ReceiverHandshake`) initialized, Socket.io connected (`signalingReady: true`), status: `LISTENING FOR SENDER SIGNAL`.
- Background polling (`GET /api/v1/transfer/status`) ran continuously every 2s (`NO_SENDER_PAYLOAD` until Sender staged).

### Phase 3: Sender File Select + Unique ID + GRAB + WebRTC Offer (`sender.html`)
- Camera active (`hasCameraStream: true` on `#sender-video`), Socket.io connected (`signalingReady: true`), saved Unique ID loaded: `AIR_HAND_16C3FDC3CC87`.
- Staged synthetic file `airisdrop_e2e_test.txt` (89 bytes) via `#file-input` (`queue-count: 1`).
- Clicked `#hand-grab-btn` → status updated to `BIOMETRIC ID: AIR_HAND_16C3FDC3CC87 — AWAITING GRAB`.
- Dispatched `closed_fist` gesture →
  1. `POST /api/v1/transfer/upload-staged` → **HTTP 200** (`session_1795755596042_qehc79`).
  2. `POST /api/v1/transfer/grab` → **HTTP 200** (`status: "GRABBED"`, `similarity: 100`).
  3. `POST /api/p2p/stage` → **HTTP 200** (ephemeral AES-256-GCM key staged).
  4. Emitted `join_session` + `sdp_offer` on Socket.io `/signal`.

### Phase 4: Receiver Reaction + UNGRAB + WebRTC Transfer + Download
- Receiver polling detected `READY` and displayed `#incoming-request-panel` (`filename: "airisdrop_e2e_test.txt"`, `filesize: "1 KB"`).
- Dispatched `open_hand` gesture →
  1. `POST /api/v1/transfer/ungrab` → **HTTP 200** (`status: "TRANSFERRED"`, `similarity: "100.0"`).
  2. `GET /api/p2p/session/session_1795755596042_qehc79` → **HTTP 200** (receiver claimed `receiver_uid` and fetched AES key).
  3. Joined `/signal` room, received replayed `sdp_offer` + 10 buffered ICE candidates, emitted `sdp_answer`.
  4. WebRTC ICE: `ice:checking` → `ice:connected` → DataChannel `connected` → Sender computed SHA-256 & sent encrypted chunks → Receiver verified `SHA-256 integrity verified ✓`.
  5. Playwright `download` event fired for **`airisdrop_e2e_test.txt`**: **89 / 89 bytes**, **`Exact content match: true`**.

---

## 3. Real Bugs Uncovered & Fixed in This Session

1. **`public/sender.html` Fatal Syntax Error (`}?.(...)` + missing `});`):** Fixed broken syntax after `performGrab()`, wired `upload-staged` → `/grab` (with `Authorization` header) → `P2PTransferEngineEncrypted.initSender()` → Socket.io `join_session`/`sdp_offer`, and removed duplicate `grabHandler`.
2. **`public/receiver.html` Dead `#pin-input` & Missing Camera/Polling/P2P Wiring:** Removed obsolete `#pin-input` blocker, added `#rx-video`/`#rx-canvas` camera startup, added 2s `/api/v1/transfer/status` polling, wired `/ungrab` (with `Authorization` header) → `initReceiver(sessionId)` → Socket.io `join_session`.
3. **`public/js/signaling-init.js` Wrong Namespace & Missing HTML Script Tag:** Loaded `signaling-init.js` on `sender.html` & `receiver.html`, switched Socket.io client CDN to `cdn.jsdelivr.net` (CSP-allowed), connected to `/signal` namespace (`io.of('/signal')`), and fixed `sdp_answer` sending `sessionId: undefined` by reading `sessionId` from `sdp_offer`.
4. **`public/js/p2p-encrypted.js` Missing Global Export & DataChannel Race Condition:** Exported `window.P2PTransferEngineEncrypted = P2PTransferEngineEncrypted` (was `undefined` on `window`!) and serialized `dataChannel.onmessage` through `this._msgQueue` so `END` never races ahead of async IndexedDB `CHUNK` writes (fixed 0-byte SHA-256 mismatch `e3b0c442...`).
5. **`public/js/hand_tracking.js` Camera Track Cleanup, Fallback & Unique ID:** Stored `HandTrackingState._videoElement` for `stopHandDetection()`, added `navigator.mediaDevices.getUserMedia` fallback when `Camera` (`camera_utils.js`) is absent (e.g. `receiver.html`), added `setEnrolledLandmarks()`, and persisted `AIR_HAND_<HASH12>` in `sessionStorage`/`localStorage`.
6. **`server/server.js` MediaPipe CSP `connect-src` Block:** Added `https://cdn.jsdelivr.net` to `connectSrc` so MediaPipe `.tflite`/`.wasm`/`.data` fetches are not blocked by CSP.
7. **`server/middleware/rateLimiter.js` `apiLimiterMiddleware` 429 on Offline Redis:** Added `shouldBypassRateLimit(req)` check and fail-open handling when Redis throws a connection error (`retryAfter: null`) instead of blocking all APIs with HTTP 429.
8. **`server/migrate-hand-biometrics.js` Missing `encrypted_sessions` Table:** Added idempotent `CREATE TABLE IF NOT EXISTS encrypted_sessions` at startup (fixed HTTP 500 `Table 'airisdrop.encrypted_sessions' doesn't exist`).
9. **`server/routes/transferRoutes.js` Multiple Query/Normalization Bugs:** Removed non-existent `AND status = 'REGISTERED'` from `/status`, included `'GRABBED'` and returned `stagingSessionId`/`fileName`/`fileSizeBytes`, fixed `JSON.parse()` crash on auto-parsed `mysql2` JSON `landmark_vector` objects, normalized `openHandLandmarks` in `/ungrab`, and synced `p2p_sessions.receiver_uid`.
10. **`server/utils/hand-normalization.js` `[x, y, z]` Array Handling:** Normalized `[x, y, z]` array points alongside `{x, y, z}` objects (fixed false-rejection 62.4%/75.4% similarity mismatch between DB arrays and MediaPipe objects).
11. **`server/routes/p2pRoutes.js` & `server/routes/socketSignaling.js`:** Fixed `p2p_sessions` column names (`sender_uid`/`receiver_uid`), converted `expires_at` ISO string to JS `Date` for MySQL `TIMESTAMP`, allowed first authenticated non-sender receiver to claim `receiver_uid` for key retrieval, added Firebase/dev-mode token verification to `socketSignaling.js`, and buffered `pendingOffer` for late-joining receivers.

---

## 4. Remaining Gaps Before AWS RDS / Live Deployment

1. **Physical Hand + Webcam Validation:** Automated Chromium `--use-fake-device-for-media-stream` verified real `getUserMedia` stream activation (`640x480`), but a real human hand in front of a physical webcam is still needed to validate live MediaPipe landmark extraction & gesture classification accuracy.
2. **Acoustic Ultrasonic Hardware Test:** `UltrasonicFSK` / `UltrasonicRadar` requires physical speaker → microphone acoustic coupling in the same room; in headless automation, discovery used backend `/api/v1/transfer/status` polling.
3. **Production Cloud Config (Render / AWS RDS / Redis / TURN):**
   - Configure `FIREBASE_SERVICE_ACCOUNT_BASE64`, `DB_HOST`/`DB_PORT`/`DB_USER`/`DB_PASSWORD`/`DB_NAME` (AWS RDS), `REDIS_HOST`, and `TURN_STATIC_SECRET` (`coturn`) for NAT-traversed WebRTC relay (`iceTransportPolicy: 'relay'`).
   - Redeploy updated `server/` and `public/` assets to hosting/Render.
