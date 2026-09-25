# System Architecture & Technical Specification — AirIsDrop

## 1. High-Level Architecture Overview

AirIsDrop is organized into four clean, decoupled architectural layers:

```
+-----------------------------------------------------------------------------------+
| 1. PRESENTATION LAYER (UI Code - lib/ui/)                                         |
|    - SenderScreen & ReceiverScreen (Flutter Responsive Layouts)                   |
|    - Viewfinder & HandLandmarkPainter (HUD Overlays)                              |
+-----------------------------------------------------------------------------------+
                                         |
                                         v
+-----------------------------------------------------------------------------------+
| 2. PROCESSING ENGINE (Core Services - lib/core/services/)                          |
|    - MediaPipeController: JS Bridge, Web/Mobile Frame Loop & Telemetry            |
|    - ScannerService: Dual-State FSM (Open -> Fist Gesture Detection)             |
|    - CryptoBiometricService: Scale-Invariant Quantization & HKDF AES-256          |
|    - IsolateCryptoService: Background Worker Thread Encryption/Decryption        |
+-----------------------------------------------------------------------------------+
                                         |
                                         v
+-----------------------------------------------------------------------------------+
| 3. EPHEMERAL SIGNALING LAYER (Firestore - lib/core/services/)                      |
|    - Path: /encrypted_sessions/{sessionId}                                        |
|    - Metadata: status, salt, handFingerprintHash, expiresAt, payloadUrl           |
+-----------------------------------------------------------------------------------+
                                         |
                                         v
+-----------------------------------------------------------------------------------+
| 4. ENCRYPTED BLOB VAULT (Cloud Storage - lib/core/services/)                       |
|    - Path: /encrypted_transfers/{sessionId}/payload.enc                           |
|    - Ephemeral Storage Blob (Zero-trace purged post-download)                      |
+-----------------------------------------------------------------------------------+
```

---

## 2. Branch & Environment Architecture

AirIsDrop enforces strict environment mapping across Git branches:

### `Main` Branch Workflow (Production)
* **Target Environment**: Production (`airisdrop.web.app`)
* **UI Code (`lib/ui/`)**: Production-tested, accessibility-verified Flutter responsive views.
* **API & Service Code (`lib/core/services/`)**: Connected to Production Firebase (`encrypted_sessions` collection) and live MediaPipe CDN interop.
* **Release Pipeline**: Automated deployment via GitHub Actions / Firebase Hosting on merge to `main`.

### `UAT` Branch Workflow (User Acceptance Testing)
* **Target Environment**: Staging Firebase Sandbox
* **UI Code (`lib/ui/`)**: Candidate features, visual HUD experiments, testing state indicators.
* **API & Service Code (`lib/core/services/`)**: Staging Firebase endpoints, synthetic landmark generators, and diagnostic telemetry testbeds.

---

## 3. Dynamic Residual Timing Algorithm

To ensure the Receiver has adequate time to authenticate without imposing rigid deadline constraints, the Sender's unused scan time is credited to the Receiver:

```math
T_{\text{sender\_used}} = \text{Elapsed seconds when Sender uploads payload}
```

```math
T_{\text{remaining\_sender}} = \max(0, 60\text{s} - T_{\text{sender\_used}})
```

```math
T_{\text{receiver\_allowance}} = 30\text{s} + T_{\text{remaining\_sender}}
```

```math
\text{expiresAt} = \text{Timestamp}_{\text{now}} + T_{\text{receiver\_allowance}}
```

### Protocol Invariants
1. Sender timeout occurs if $T_{\text{sender\_used}} \ge 60\text{s}$ before upload completing.
2. Minimum Receiver window is $30\text{s}$ (if Sender uses all $60\text{s}$).
3. Maximum Receiver window is $90\text{s}$ (if Sender uploads instantly at $0\text{s}$).

---

## 4. Key Derivation & Decryption Security Boundary (GPay Paradigm)

```
[ Sender Hand ] ---> Quantization ---> HKDF ---> K_AES_tx ---> Encrypt Payload ---> Stage Blob
                                                                                        |
                                                                                        v
[ Receiver Hand ] -> Quantization ---> HKDF ---> K_AES_rx ---> Decrypt Payload <--- Fetch Blob
                                                                   |
                                                   +---------------+---------------+
                                                   |                               |
                                            (Tag Valid)                     (Tag Mismatch)
                                                   v                               v
                                         Unlock File Details              Lock Download Button
                                        & "DOWNLOAD FILE" Btn             Prompt "Key Mismatch"
```

1. **Zero-Knowledge Protocol**: Raw landmark arrays, biometric vectors, and plaintext AES keys are NEVER stored on disk, transmitted over network, or logged to Firestore.
2. **Key Erasure**: Calling `purgeKey()` fills key byte buffers with zeros (`Uint8List(32)` fill) immediately following isolate cryptographic operations.
