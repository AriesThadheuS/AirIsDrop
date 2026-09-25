# Development & Engineering Rules — AirIsDrop

## 1. Git Branching & Environment Isolation Rules

1. **Branch Strictness**:
   - `main`: Contains only production-ready code. Direct commits to `main` are PROHIBITED. All changes must arrive via PR from `uat` or feature branches.
   - `uat`: Integration and User Acceptance Testing branch. All candidate features and API updates are staging-tested here.
2. **Environment Mapping Verification**:
   - Features targeting `main` MUST use production service configurations (`lib/core/services/`).
   - Experimental logic must be isolated behind feature flags or tested strictly on `uat`.

---

## 2. UI Code vs API Code Architectural Boundary

To preserve strict separation of concerns, the project codebase is organized into two distinct layers:

```
airisdrop/
├── lib/
│   ├── core/           # API Code & Services (MediaPipe, Crypto, Firebase, Isolate)
│   │   └── services/   # Canonical API Service layer implementation
│   └── ui/             # UI Code & Views (Screens, Painters, Overlays)
│       └── screens/    # Screen widgets (SenderScreen, ReceiverScreen)
```

### Mandatory Rules
* **UI Code (`lib/ui/`)**: Responsible ONLY for rendering layout, painters, animations, and handling user gestures. UI code MUST NOT invoke raw JavaScript interop or perform direct cryptographic transforms.
* **API / Service Code (`lib/core/` & `lib/core/services/`)**: Contains all business logic, Firebase signaling, MediaPipe interop, cryptographic key derivation, and isolate management.
* **Path Canonicality**: `lib/core/services/` holds canonical API services. Root re-exports (e.g. `lib/core/firebase_ephemeral_service.dart`) forward cleanly to services to maintain path compatibility across legacy and current imports.

---

## 3. Cryptographic Memory Management & Security Rules

1. **Zero Disk Persistence**: Cryptographic keys (`Uint8List`) must NEVER be written to local storage, Shared Preferences, IndexedDB, or server logs.
2. **Immediate Key Zeroing**:
   - `purgeKey()` MUST be called immediately following encryption on the Sender side and decryption on the Receiver side.
   - RAM key buffers must be overwritten before being garbage-collected.
3. **Isolate Isolation**: Heavy AES-256-GCM encryption/decryption operations must run in background Flutter Isolates (`IsolateCryptoService`) to prevent blocking the 60 FPS UI thread.

---

## 4. UI State & Silent Receiver Timer Policy

1. **Silent Receiver Rule**: **DO NOT render any timer countdown clock, numeric text counter, or visual countdown bar on the Receiver Screen.**
2. **Watchdog Execution**: Expiration monitoring on ReceiverScreen must run silently in the background via a non-UI `Timer.periodic` checking `expiresAt`.
3. **Decryption UI States**:
   - **Initial**: Input Session ID.
   - **Scanning**: Camera active, viewfinder laser scanning, prompt: `"BIOMETRIC VERIFICATION"`.
   - **Matching Success**: Unlocks File Name, File Size, and enables the **"DOWNLOAD FILE"** button.
   - **Mismatch**: Displays `"Biometric Key Mismatch"` prompt while keeping the download button disabled.
