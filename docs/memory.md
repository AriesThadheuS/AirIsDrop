# Project Memory & Architecture Context — AirIsDrop

## 1. Architectural Context & Technical Decisions

### Core Architectural Decisions
* **Zero-Storage Ephemerality**: AirIsDrop operates without user accounts, auth tokens, or persistent database records.
* **Separation of Concerns**:
  - `lib/core/services/`: API code, Firebase signaling, MediaPipe pipeline, Isolate crypto processing.
  - `lib/ui/`: Presentation views, viewfinder HUD, screen state management.
* **Dynamic Residual Timing**:
  - Sender has 60 seconds (`SENDER_MAX_SECONDS = 60`) to select and stage encrypted payload.
  - Receiver allowance is calculated dynamically: $30\text{s} + \max(0, 60\text{s} - T_{\text{sender\_used}})$.
  - Receiver UI enforces a **Strict Silent Timer Policy** (no countdown text or clock rendered).

---

## 2. Bug Resolutions & Technical Learnings

### 1. MediaPipe JS Array Extraction Fix
* **Problem**: Passing nested JavaScript landmark objects across `dart:html` caused type cast errors (`List<dynamic>` vs `Map<String, dynamic>`).
* **Solution**: Developed `safeLandmarksFromJS` using `dart:js_util` properties (`hasProperty`, `getProperty`, `dartify`) to handle both nested `multiHandLandmarks` arrays and single hand maps defensively.

### 2. Multi-Criteria Gesture FSM Calibration
* **Problem**: Single-ratio threshold (distance ratio $< 1.28$) yielded false positives on partially closed hands or diagonal camera angles.
* **Solution**: Combined distance ratio check with individual finger PIP joint angle calculations and 3-frame temporal smoothing (`minFistFrames = 3`).

### 3. Background Isolate Encryption
* **Problem**: Large file encryption (up to 1GB) on the main thread dropped frame rates below 10 FPS.
* **Solution**: Offloaded AES-256-GCM encryption and payload packing to Flutter background isolates via `IsolateCryptoService.encryptInBackground()`.

---

## 3. Deployed Environment Snapshot

| Parameter | Current Value |
| :--- | :--- |
| **Live Deployed Endpoint** | `https://airisdrop.web.app` |
| **Production Branch** | `main` |
| **Testing / Staging Branch** | `uat` |
| **Sender Countdown Maximum** | `60s` |
| **Base Receiver Window** | `30s` |
| **Gesture FSM Threshold** | `extensionRatio < 1.28` OR `PIP folded` |
| **Key Derivation Algorithm** | HKDF SHA-256 (Scale-Invariant 63-Int16 Vector) |
| **Cloud Self-Destruct Trigger**| Immediate post-download (`purgeSession`) or TTL expiration watchdog |

---

## 4. Key Build & Utility Commands

```bash
# Run local Web development server
flutter run -d chrome --web-renderer canvaskit

# Execute codebase static analysis
flutter analyze

# Build Web production bundle for Firebase deployment
flutter build web --release --web-renderer canvaskit

# Deploy to Production (main branch pipeline)
firebase deploy --only hosting
```
