# Development Tasks & Roadmap — AirIsDrop

## Milestone Progress Matrix

```
[x] Milestone 1: MediaPipe JS Interop & Web Camera Pipeline
[x] Milestone 2: Multi-Criteria Hand Gesture FSM Engine
[x] Milestone 3: Scale-Invariant Biometric Quantization & Key Derivation
[x] Milestone 4: GPay-Style Biometric Matching & Dynamic Residual Timing Architecture
[ ] Milestone 5: End-to-End Automated E2E Testing & Production Deployment
```

---

## Completed Milestones

### Milestone 1: JS Interop & Web Camera Pipeline
- [x] Implemented `dart:js_util` bridge in `lib/core/js_interop_safe.dart` with defensive `safeLandmarksFromJS()` extraction.
- [x] Bound window callback `onMediaPipeResults` safely connecting CDN JS results to Dart streams.
- [x] Implemented `WebNativeCameraView` with HTML `<video>` element registration for Web platform.

### Milestone 2: Multi-Criteria Gesture FSM Engine
- [x] Developed `ScannerService` dual-state hand gesture detector (Open Palm $\to$ Fist Lock).
- [x] Multi-criteria detection: Wrist-to-finger extension ratio $< 1.28$ or folded PIP joint angles.
- [x] Added 3-frame stabilization filter (`minFistFrames = 3`) to prevent accidental gesture triggers.

### Milestone 3: Scale-Invariant Biometric Quantization
- [x] Created `CryptoBiometricService` with wrist-relative origin alignment and scale normalization.
- [x] Built Int16 quantization packing 21 3D landmarks into a 63-element vector.
- [x] Integrated HKDF SHA-256 key derivation producing 256-bit AES keys strictly in RAM.

### Milestone 4: GPay-Style Biometric Matching & Dynamic Residual Timing
- [x] Implemented Sender 60s dynamic countdown timer and residual Receiver time calculation:
  $$T_{\text{receiver}} = 30\text{s} + \max(0, 60\text{s} - T_{\text{sender\_used}})$$
- [x] Updated `FirebaseEphemeralService` with metadata staging (`expiresAt`, `senderUsedSeconds`, `receiverAllowedSeconds`, `salt`, `handFingerprintHash`).
- [x] Enforced Receiver Silent Expiration Watchdog (NO timer text/clock on Receiver UI).
- [x] Built Receiver GPay matching decryption verification:
  - Valid key $\to$ Unlocks file details (Name, Size) & enables active "DOWNLOAD FILE" button.
  - Invalid key $\to$ Prompts "Biometric Key Mismatch" & keeps download button locked.
- [x] Integrated automated `purgeSession(sessionId)` zero-trace Cloud Storage & Firestore purging upon payload download.

---

## Active & Upcoming Milestones

### Milestone 5: Production Build & Deployment Pipeline
- [ ] Run multi-browser cross-platform verification (Chrome Web, Android, iOS).
- [ ] Execute 1GB payload upload and memory leak audit under Chrome DevTools profile.
- [ ] Push validated candidate code to `uat` branch for final integration testing.
- [ ] Deploy production release build to `main` branch and Firebase Hosting (`airisdrop.web.app`).
