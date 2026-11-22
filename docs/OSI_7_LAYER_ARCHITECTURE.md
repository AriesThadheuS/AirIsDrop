# AirIsDrop — OSI 7-Layer Protocol Architecture

> Sprint: `feat(osi-audit)` — Full 7-layer protocol audit, findings, fixes, and severity ratings.

---

## Before/After OSI Culprit Table

| Layer | Name | Culprit (Before) | Fix Applied | Severity | File(s) |
|-------|------|-----------------|-------------|----------|---------|
| **L1** | Physical | Fixed 44100 Hz sample rate; fixed 12 dB SNR threshold regardless of room noise → Goertzel missed signals on Windows Chrome (48 kHz hardware) and in noisy environments | Dynamic `calibrateNoiseFloor()`: measures ambient dBFS over 1 s, sets SNR threshold = noise + 8 dB; `sampleRate` read from `AudioContext.sampleRate` (not hardcoded) | **P0** | `public/js/ultrasonic.js` |
| **L2** | Data Link | No framing envelope over raw acoustic payload bytes; no SYNC header, no sequence number; CRC8 existed only inside `_buildFrame()` but callers could bypass it | Added `buildDataLinkFrame(slotId, seqId, payload)` and `parseDataLinkFrame(bytes)`: `[0xAA SYNC \| SLOT_ID \| SEQ_ID \| LEN \| PAYLOAD \| CRC8]`; `SYNC_BYTE = 0xAA` for fast scan | **P1** | `public/js/ultrasonic.js` |
| **L3** | Network | No ICE restart on `disconnected`/`failed` states; mobile network transitions (WiFi→LTE) caused permanent transfer abort | Added `restartIce()` with 2 s debounce in `oniceconnectionstatechange`; `_iceRestarting` flag prevents storm; `getNetworkLayerMetrics()` exposed on `window` | **P1** | `public/js/p2p-encrypted.js` |
| **L4** | Transport | DataChannel send loop used only polling (`setTimeout(r, 15)`) against `bufferedAmount > 1 MB`; no `bufferedAmountLowThreshold` → unnecessary 15 ms spin-waits, up to 15 ms latency per chunk | `bufferedAmountLowThreshold = 256 KB`; `onbufferedamountlow` resumes send via Promise resolve; polling retained as safety fallback | **P1** | `public/js/p2p-encrypted.js` |
| **L5** | Session | `signaling-init.js` read only `localStorage` (old key) after V10 migrated tokens to `sessionStorage` → socket auth failed in new tabs; no redirect loop protection → 3+ bounces between `login.html` and `sender.html` possible | (A) `signaling-init.js`: reads `sessionStorage` first. (B) `auth.js` circuit breaker: max 2 redirects in 3 s. (C) `app.v8.js` Client-Auth Mode: valid local token accepted when `/api/auth/verify` unreachable. (D) Landing page CTA upgrade when already authed | **P0** | `signaling-init.js`, `auth.js`, `app.v8.js`, `landingpage.html` |
| **L6** | Presentation | `encryptChunk()` used no `additionalData`; AES-GCM tag authenticated only the ciphertext, not the context (session, chunk index) → chunk-swap / chunk-replay attacks possible in theory | `additionalData = TextEncoder.encode(sessionId + ':' + chunkIndex)`; binary frame packing: `[12-IV \| 4-ChunkIdx \| Ciphertext+Tag]`; backward compatible (defaults to `'default:0'`) | **P1** | `public/js/e2e-crypto.js` |
| **L7** | Application | No public-facing protocol documentation; no interactive stack inspector; no `window.__AIRISDROP_AUTHED_ON_LANDING` logic → authenticated users saw login CTA | Interactive OSI Stack Inspector on `landingpage.html` (7 clickable rows + detail panel); authenticated landing page CTA → "Open Dashboard"; this architecture document | **P2** | `public/landingpage.html`, `docs/` |

---

## Layer 1 — Physical

**Protocol**: 18–22 kHz TDMA 32-channel Acoustic FSK  
**Module**: `public/js/ultrasonic.js` → `UltrasonicFSK`

### Specification

| Parameter | Value |
|-----------|-------|
| Frequency range | 18 000–22 000 Hz |
| Channels | 32 (125 Hz spacing) |
| Bit encoding | FSK: `bit=0` → `channel_base`, `bit=1` → `channel_base + 62 Hz` |
| Bit duration | 10 ms → 100 bits/s per slot |
| TDMA slot | 50 ms |
| Full TDMA cycle | 1 600 ms (32 slots × 50 ms) |
| DSP | Goertzel narrow-band filter (O(N×32), +18 dB SNR vs FFT) |
| Sample rate | Hardware-detected via `AudioContext.sampleRate` (44 100 or 48 000 Hz) |
| SNR threshold | Dynamic: `noiseFloor + 8 dB` (calibrated at session start) |
| Range | ≤ 3 m (consumer smartphone speaker, empirical) |

### Key Methods Added (OSI Audit)

```javascript
calibrateNoiseFloor(durationMs = 1000)   // L1 FIX — measures ambient dBFS, sets _dynamicSnrThreshold
getPhysicalLayerMetrics()                // OSI inspector data
```

---

## Layer 2 — Data Link

**Protocol**: TDMA Frame `[SYNC | SLOT_ID | SEQ_ID | LEN | PAYLOAD | CRC8]`  
**Module**: `public/js/ultrasonic.js` → `UltrasonicFSK`

### Frame Format

```
Offset  Length  Field
0       1       SYNC byte  (0xAA)
1       1       SLOT_ID    (0–31)
2       1       SEQ_ID     (0–255, wraps)
3       1       LEN        (payload byte count)
4       LEN     PAYLOAD    (UTF-8 session ID or binary)
4+LEN   1       CRC8       (Dallas/Maxim poly 0x31)
```

**CRC polynomial**: `0x31` (Dallas/Maxim). Detects all single-bit errors and burst errors ≤ 8 bits.

### Key Methods Added (OSI Audit)

```javascript
buildDataLinkFrame(slotId, seqId, payload)  // L2 FIX — framing with CRC8
parseDataLinkFrame(bytes)                   // L2 FIX — parse + CRC verify
getDataLinkMetrics()                        // OSI inspector data
```

---

## Layer 3 — Network

**Protocol**: WebRTC ICE (STUN/TURN)  
**Module**: `public/js/p2p-encrypted.js`, `public/js/signaling-init.js`

### ICE Configuration

- **STUN**: `stun.l.google.com:19302`, `stun1.l.google.com:19302`
- **TURN**: Dynamic HMAC credentials from `GET /api/p2p/turn-credentials` (coturn REST API)
- **IP leak protection**: `iceTransportPolicy: 'relay'` when TURN available — host/srflx candidates gathered but not used

### ICE Restart Logic (L3 FIX)

```javascript
oniceconnectionstatechange → if 'disconnected'|'failed' → restartIce() after 2000ms
_iceRestarting flag prevents restart storm
```

### Key Function Added

```javascript
window.getNetworkLayerMetrics(pc)   // Returns { layer:3, iceState, connectionState, signalingState, candidateType }
```

---

## Layer 4 — Transport

**Protocol**: WebRTC SCTP DataChannel (ordered, 64 KB chunks)  
**Module**: `public/js/p2p-encrypted.js`

### Backpressure Design (L4 FIX)

| Water Mark | Value |
|-----------|-------|
| High water | 1 MB — triggers `_sendPaused = true`, awaits Promise |
| Low water | 256 KB — `onbufferedamountlow` resolves the Promise |

```
Send loop → check bufferedAmount > 1 MB
  → pause (await Promise)
  → onbufferedamountlow fires at 256 KB → resume
  → polling fallback with 30 s timeout if event never fires
```

### Memory Profile

| Scenario | Heap Peak |
|----------|-----------|
| Sending (any file size) | ~2 chunks × 64 KB = 128 KB |
| Receiving (any file size) | ~2 chunks in-flight; rest in IndexedDB |

---

## Layer 5 — Session

**Protocol**: JWT + Firebase Auth state machine  
**Module**: `public/js/auth.js`, `public/js/app.v8.js`, `public/js/signaling-init.js`

### Session Token Storage (V10)

| Storage | Use |
|---------|-----|
| `sessionStorage['airisdrop_token']` | Primary (tab-scoped, cleared on close) |
| `localStorage['airisdrop_token']` | Legacy fallback (read-only, never written post-V10) |
| HTTP-only cookie | Refresh token (silent refresh via `POST /api/auth/refresh`) |

### Redirect Loop Circuit Breaker (L5 FIX)

```
sessionStorage['airisdrop_nav_hops']  — hop counter
sessionStorage['airisdrop_nav_ts']    — timestamp of first hop
If hops ≥ 2 within 3 000 ms → HALT + show recovery banner
```

### Client-Auth Mode (L5 FIX)

If `GET /api/auth/verify` returns a network error (static hosting, no backend):
- Check `sessionStorage` / `localStorage` for a non-expired JWT
- If valid → `window._clientAuthMode = true`, return `{ authenticated: true, clientAuthMode: true }`
- Prevents login redirect on Firebase Hosting when backend tunnel is down

---

## Layer 6 — Presentation

**Protocol**: AES-256-GCM + Binary Frame  
**Module**: `public/js/e2e-crypto.js`

### Encryption Parameters

| Parameter | Value |
|-----------|-------|
| Algorithm | AES-GCM |
| Key length | 256 bits (ephemeral per transfer) |
| IV | 96 bits, random per chunk (`crypto.getRandomValues`) |
| Tag length | 128 bits |
| AAD | `TextEncoder.encode(sessionId + ':' + chunkIndex)` |
| Key exchange | Exported as raw 32 bytes, stored in MySQL session, deleted on complete |
| PBKDF2 (biometric) | SHA-256, 600 000 iterations (NIST Jan 2024 recommendation) |

### AAD Binding (L6 FIX)

Before this fix, AES-GCM authenticated only the ciphertext bytes. An attacker who intercepted two chunks could swap them — the GHASH tag would still verify because neither chunk knew its position. Binding `sessionId:chunkIndex` as `additionalData` makes each tag cover the chunk's intended position, so any reorder is detected.

### Binary Frame Format (L6 FIX)

```
Offset  Length  Field
0       12      IV (96-bit nonce)
12      4       ChunkIndex (uint32, big-endian)
16      N       Ciphertext + 16-byte GHASH tag
```

### Backward Compatibility

Existing callers that invoke `encryptChunk(chunk, key)` without `sessionId`/`chunkIndex` get `additionalData = TextEncoder.encode('default:0')`. Matching `decryptChunk` calls with the same defaults continue to work.

---

## Layer 7 — Application

**Protocol**: AirIsDrop SaaS  
**Module**: `public/*.html`, `public/js/ux-engine.js`, `public/js/app.v8.js`

### Transfer FSM

```
IDLE
  → (file staged)         FILE_STAGED
  → (hand gesture)        GESTURE_DETECTED
  → (ultrasonic beacon)   BEACON_SENT / BEACON_RECEIVED
  → (WebRTC connected)    P2P_CONNECTED
  → (transfer done)       COMPLETE
  → (error/timeout)       IDLE
```

### Session Window

- 60-second ephemeral session (countdown warning at 15 s remaining)
- Single-device lock: `POST /api/auth/login` returns 409 `ACTIVE_SESSION_EXISTS` if another session is active
- Force-takeover via `forceTakeover: true` in retry request

### OSI Inspector (L7 FIX)

Added `#osi-stack-inspector` section to `landingpage.html`:
- 7 clickable layer rows with color coding
- Detail panel with per-layer protocol spec and module path
- Rendered by `initOSIInspector()` IIFE — no external dependencies

---

## Code Module Mapping

| OSI Layer | Module File(s) | Key Classes / Functions |
|-----------|----------------|------------------------|
| L1 Physical | `public/js/ultrasonic.js` | `UltrasonicFSK`, `calibrateNoiseFloor()`, `getPhysicalLayerMetrics()` |
| L2 Data Link | `public/js/ultrasonic.js` | `buildDataLinkFrame()`, `parseDataLinkFrame()`, `getDataLinkMetrics()` |
| L3 Network | `public/js/p2p-encrypted.js`, `public/js/signaling-init.js` | `fetchTurnServers()`, `restartIce()`, `getNetworkLayerMetrics()` |
| L4 Transport | `public/js/p2p-encrypted.js` | `P2PTransferEngineEncrypted`, `ChunkStore`, `bufferedAmountLowThreshold` |
| L5 Session | `public/js/auth.js`, `public/js/app.v8.js`, `public/js/signaling-init.js` | `_routeGuard()`, circuit breaker, `_silentTokenRefresh()`, Client-Auth Mode |
| L6 Presentation | `public/js/e2e-crypto.js` | `E2ECrypto.encryptChunk()`, `decryptChunk()`, `packBinaryFrame()`, `unpackBinaryFrame()` |
| L7 Application | `public/*.html`, `public/js/ux-engine.js`, `public/js/app.v8.js` | FSM, biometric gate, OSI inspector, payment checkout |

---

## Severity Definitions

| Level | Description |
|-------|-------------|
| **P0** | Breaks core functionality in production (Goertzel never detects on Windows, auth redirect loop) |
| **P1** | Security or reliability gap affecting subset of users (ICE failure = permanent abort, no AAD binding) |
| **P2** | UX / observability improvement (OSI inspector, landing page CTA) |

---

*Generated by: OSI 7-Layer Audit Sprint — `feat(osi-audit)` commit*
