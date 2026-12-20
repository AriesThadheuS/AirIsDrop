# AirIsDrop — Real-Device QA Checklist

> Covers `hand-registration.html` biometric enrollment and `receiver.html` download/cleanup.
> Run on physical devices (not emulators) — MediaPipe Hands degrades on simulated camera feeds.

---

## 1. Hand Registration (`hand-registration.html`) — 1,000-Sample Reject Taxonomy

### 1.1 Test Matrix

| Device class | OS | Browser | Camera | Expected pass rate |
|---|---|---|---|---|
| Flagship Android | Android 14 | Chrome 125 | Rear 12 MP | ≥ 95% |
| Mid-range Android | Android 12 | Chrome 120 | Rear 8 MP | ≥ 88% |
| Budget Android | Android 11 | Chrome 118 | Rear 5 MP | ≥ 75% |
| iPhone 15 Pro | iOS 17 | Safari 17 | TrueDepth | ≥ 95% |
| iPhone 12 | iOS 16 | Safari 16 | Wide 12 MP | ≥ 90% |
| iPad Air | iPadOS 17 | Safari 17 | Rear 12 MP | ≥ 92% |
| MacBook (dev) | macOS 14 | Chrome 125 | FaceTime HD | ≥ 90% |
| Windows laptop | Win 11 | Edge 125 | 720p webcam | ≥ 85% |

### 1.2 Rejection Reason Codes

Each rejection must be assigned one of the following codes and logged (without PII).

#### Category A — Landmark Detection Failures

| Code | Name | Description | Mitigation |
|---|---|---|---|
| `A01` | LOW_LANDMARK_COUNT | MediaPipe returns < 21 landmarks | Prompt: "Move your hand into full view" |
| `A02` | LOW_DETECTION_CONFIDENCE | `minDetectionConfidence` < 0.7 | Prompt: "Improve lighting or slow down" |
| `A03` | LOW_TRACKING_CONFIDENCE | `minTrackingConfidence` < 0.7 | Prompt: "Hold still for 3 seconds" |
| `A04` | MULTI_HAND_DETECTED | More than 1 hand in frame | Prompt: "Show only one hand" |
| `A05` | NO_HAND_IN_FRAME | 0 hands detected for > 3 s | Prompt: "Place your hand in the camera view" |
| `A06` | FRAME_DROP_TOO_HIGH | > 50% frames dropped during capture | Prompt: "Close other apps and retry" |

#### Category B — Occlusion

| Code | Name | Description | Mitigation |
|---|---|---|---|
| `B01` | WRIST_OCCLUDED | Wrist landmarks (0–1) not visible | Prompt: "Show your full wrist" |
| `B02` | FINGER_TIP_OCCLUDED | Fingertip landmarks (4,8,12,16,20) missing | Prompt: "Extend all fingers fully" |
| `B03` | SLEEVE_OCCLUSION | Sleeve covers lower palm | Prompt: "Roll up sleeve or use short sleeves" |
| `B04` | PARTIAL_FRAME | Hand partially outside camera frame | Prompt: "Centre your hand in the frame" |
| `B05` | JEWELLERY_OCCLUSION | Ring/bracelet disrupts landmark detection | Prompt: "Remove jewellery before registration" |

#### Category C — Lighting

| Code | Name | Description | Mitigation |
|---|---|---|---|
| `C01` | TOO_DARK | Low lux → landmark positions unreliable | Prompt: "Move to a brighter area" |
| `C02` | TOO_BRIGHT | Overexposure washes out skin texture | Prompt: "Avoid direct sunlight or glare" |
| `C03` | BACK_LIT | Strong backlight (window behind hand) | Prompt: "Face the light source" |
| `C04` | HARSH_SHADOW` | Deep shadow across palm/fingers | Prompt: "Use diffuse overhead lighting" |
| `C05` | FLICKERING_LIGHT` | Fluorescent flicker (50/60 Hz) causes motion artifacts | Prompt: "Move to natural or LED lighting" |

#### Category D — Motion / Camera Angle

| Code | Name | Description | Mitigation |
|---|---|---|---|
| `D01` | MOTION_BLUR | Landmark jitter > 5 px/frame | Prompt: "Hold your hand completely still" |
| `D02` | CAMERA_ANGLE_FLAT | Hand parallel to lens (depth ambiguity) | Prompt: "Tilt hand slightly toward camera" |
| `D03` | CAMERA_ANGLE_STEEP | Hand nearly perpendicular (> 75°) | Prompt: "Face your palm toward the camera" |
| `D04` | HAND_TOO_CLOSE | Hand fills > 90% of frame | Prompt: "Move your hand back 20–30 cm" |
| `D05` | HAND_TOO_FAR | Landmark size < 20 px | Prompt: "Move your hand closer to camera" |
| `D06` | ROTATION_INSTABILITY` | Wrist rotation > 15°/s during capture | Prompt: "Keep your wrist level" |

#### Category E — Biometric Comparison (Server-Side)

| Code | Name | Description | Mitigation |
|---|---|---|---|
| `E01` | SIMILARITY_BELOW_THRESHOLD | Computed similarity < 0.85 | Retry; re-enroll if persistent |
| `E02` | WRONG_CHIRALITY` | Left hand presented vs. right enrolled | Prompt: "Use your registered hand" |
| `E03` | BIOMETRIC_NOT_REGISTERED` | No enrolled template for user | Redirect to hand-registration.html |
| `E04` | BIOMETRIC_CORRUPT` | Stored landmark vector invalid | Re-enroll; support ticket if persistent |
| `E05` | LANDMARK_NORMALIZATION_FAIL` | Normalization throws (degenerate input) | Retry with better lighting/position |

#### Category F — Network / API

| Code | Name | Description | Mitigation |
|---|---|---|---|
| `F01` | ENROLL_API_TIMEOUT | POST `/api/user/hand-biometrics` > 10 s | Check Render cold-start; retry |
| `F02` | ENROLL_API_401 | Token expired mid-registration | Auto-refresh token and retry |
| `F03` | ENROLL_API_429 | Rate limit hit | Wait 60 s; show countdown |
| `F04` | MEDIAPIPE_CDN_FAIL | Both jsDelivr + unpkg CDN unreachable | Show "Hand tracking unavailable" banner |

### 1.3 Minimum Acceptance Criteria (1,000-sample run)

| Metric | Target |
|---|---|
| Overall enrollment success rate | ≥ 85% across all device classes |
| A-category rejections | < 10% of total attempts |
| B-category rejections | < 5% (most are user-correctable with prompts) |
| C-category rejections | < 3% (lighting varies by environment) |
| E01 false rejections | < 2% (biometric threshold too strict) |
| Median enrollment time (open + closed) | < 12 s |
| P95 enrollment time | < 25 s |

### 1.4 Test Protocol

1. 50 participants across device matrix above.
2. Each participant performs 20 registration attempts (10 open hand, 10 closed fist) under varied conditions (indoor/outdoor, day/night, seated/standing).
3. Record: `(deviceClass, OS, browser, lightingCondition, attemptNumber, rejectCode, durationMs)` — no biometric data, no names.
4. Aggregate by reject code; file GitHub issues for any code > 5% prevalence.

---

## 2. Receiver (`receiver.html`) — Download & Camera Cleanup

### 2.1 `pagehide` Camera Track Cleanup

**What to verify:** when the receiver closes the tab, navigates away, or the browser background-kills the page, all active `MediaStreamTrack` objects are stopped and IndexedDB chunk stores are destroyed.

| Test case | Steps | Expected |
|---|---|---|
| Tab close during active scan | Open receiver.html → camera starts → close tab | No camera LED remains on; IDB `airisdrop_transfer_*` DB deleted |
| Navigate away (back button) | Open receiver.html → camera starts → press back | Same as above |
| iOS Safari background | Open receiver.html → switch app → return | Camera re-initializes on return; no leaked track |
| `pagehide` with pending IDB write | Simulate mid-chunk receive → close tab | IDB `destroy()` called; no orphaned DB |

**How to verify camera cleanup:**
```js
// In browser DevTools console before closing tab:
navigator.mediaDevices.getUserMedia({video:true}).then(s => {
  window._testStream = s;
  console.log('tracks:', s.getTracks().map(t => t.readyState));
});
// After pagehide fires, tracks should be 'ended'
```

**IndexedDB cleanup verification:**
```js
// In browser DevTools Application → IndexedDB
// After pagehide: no airisdrop_transfer_* databases should remain
indexedDB.databases().then(dbs => console.log(dbs));
```

### 2.2 OPFS Receipt Export

**What to verify:** after a successful download, the receiver can export a local receipt to OPFS (Origin Private File System) or trigger a local SQLite WASM download.

| Test case | Steps | Expected |
|---|---|---|
| Receipt export to OPFS | Complete UNGRAB → download succeeds → tap "Export Receipt" (if present) | OPFS file created: `airisdrop_receipt_{sessionId}.json` |
| Receipt content — no secrets | Open exported receipt | Contains: `sessionId`, `fileName`, `fileSizeBytes`, `mimeType`, `downloadedAt`, `senderPlanTier` — NO session key, NO PIN hash |
| Receipt export — 404 fallback | Receipt export when OPFS unavailable (iOS 15) | Falls back to `Blob` download (`Content-Disposition: attachment`) |

### 2.3 Download Integrity

| Test case | Steps | Expected |
|---|---|---|
| MD5 checksum match | Complete UNGRAB → trigger download | `fileMd5` from server matches SparkMD5 of decrypted plaintext |
| Tampered ciphertext | Modify `encryptedPayload` in DB (test env only) → trigger download | AES-GCM tag validation fails → `Decryption failed` toast |
| Wrong session key | Use wrong `sessionKeyB64` → decrypt | Same error — no crash, no partial file |
| Large file (> 12 MB P2P path) | Stage 20 MB file → complete pipeline | File delivered via WebRTC DataChannel; `/download` returns 404 → `fallbackToP2P: true` |

### 2.4 PRO Window Boundary

| Test case | Steps | Expected |
|---|---|---|
| Ungrab at T=55 s (5 s before expiry) | PRO grab → wait 55 s → ungrab | Succeeds; `PRO_DOWNLOAD` |
| Ungrab at T=61 s (1 s after expiry) | PRO grab → wait 61 s → ungrab | `410 LINK_EXPIRED` (window closed) |
| 50 s warning received | PRO grab → listen for `pro_window_tick` | At `secondsLeft=10` warning emitted with `isWarning: true` |
| Re-grab after expiry | Ungrab fails (expired) → sender re-grabs | New PRO window registered; countdown resets to 60 s |

---

## 3. Cross-Device Biometric Scoping

| Test case | Expected |
|---|---|
| Register on Device A, verify on Device A | Pass (same `user_id`) |
| Register on Device A (Firebase), verify on Device B (email auth) | Pass if `WHERE id=? OR firebase_uid=?` matches same user |
| Register as User A, verify as User B | Fail — `WRONG_USER_HAND` (403) |
| Register right hand, present left hand | Fail — similarity < 0.85 (different chirality) |
| Re-register (overwrite) on Device B | New template stored; old Device A template superseded |

---

## 4. Render Cold-Start Impact

The Render free tier spins down after 15 min of inactivity. Cold starts take 20–60 s.

| Test case | Expected |
|---|---|
| First request after cold-start | `/api/health` returns 200 within 90 s |
| `/upload-staged` during cold-start | Client retries with exponential backoff; no silent failure |
| Socket.io reconnect after cold-start | Client reconnects; session re-established within 5 s |

Mitigation: use a UptimeRobot or Render-native health-check ping every 10 min to prevent cold-start (requires paid Render plan to be permanent).
