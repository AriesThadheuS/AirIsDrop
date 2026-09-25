# Product Requirement Document (PRD) — AirIsDrop

## 1. Executive Summary & Zero-Storage Philosophy

**AirIsDrop** is a next-generation, Zero-Knowledge Ephemeral P2P File Sharing Platform designed to eliminate central key storage, user authentication friction, and persistent file hosting risks.

### Core Philosophy
* **Zero-Knowledge Encryption**: Plaintext data is encrypted client-side using a 256-bit AES key derived strictly from the sender's real-time hand biometric landmarks.
* **Zero-Storage Ephemerality**: Cloud infrastructure (Firebase Firestore & Cloud Storage) acts purely as an ephemeral relay buffer. Ciphertext blobs are zero-trace purged immediately upon successful download or session expiration.
* **Ephemeral In-RAM Key Lifecycle**: Cryptographic keys exist exclusively in dynamic RAM as `Uint8List` structures. Keys are explicitly overwritten in memory (`purgeKey()`) immediately post-encryption and post-decryption. No key material or biometric vectors touch local disk storage or server databases.

---

## 2. Core User Flow & Dynamic Residual Timing

```
+-----------------------------------------------------------------------------------+
| SENDER FLOW                                                                       |
| 1. Scan Hand (Open -> Fist Gesture Lock)                                           |
| 2. Sender Timer Starts: SENDER_MAX_SECONDS = 60s                                  |
| 3. Select Payload (Text / File <= 1GB)                                           |
| 4. Encrypt Payload locally in RAM via AES-256-GCM                                 |
| 5. Upload Ciphertext Blob & Stage Metadata to Firebase                            |
| 6. Compute Residual Time: T_receiver = 30s + max(0, 60s - T_sender_used)          |
+-----------------------------------------------------------------------------------+
                                         |
                                         v
+-----------------------------------------------------------------------------------+
| RECEIVER FLOW (GPay-Style Biometric Matching)                                      |
| 1. Enter Session ID (AIR_XXXXXX)                                                  |
| 2. Silent Watchdog monitors dynamic expiration timestamp (expiresAt)             |
| 3. Receiver Scans Hand -> Derives Candidate Key K_AES_rx                          |
| 4. Decrypts Ciphertext Payload in RAM                                             |
|    - SUCCESS: Unlocks File Details (Name, Size) & Active "DOWNLOAD FILE" Button   |
|    - MISMATCH: Displays "Biometric Key Mismatch", Download Button Remains Locked  |
| 5. Click "DOWNLOAD FILE" -> Downloads File & Triggers Atomic Cloud Purge          |
+-----------------------------------------------------------------------------------+
```

### Timing Specification
* **Sender Active Window**: 60-second dynamic countdown (`SENDER_MAX_SECONDS = 60`).
* **Receiver Allowance Formula**:
  $$\text{Allowance}_{\text{receiver}} = 30\text{s} + \max(0, 60\text{s} - T_{\text{sender\_used}})$$
* **Receiver Silent Timer**: The Receiver UI maintains **NO visible clock or countdown timer text** to avoid UI stress while running a silent background watchdog monitoring the `expiresAt` timestamp.

---

## 3. Biometric Encryption Specifications

* **Landmark Capture Engine**: MediaPipe Hands JS Bridge capturing 21 3D coordinates $(x, y, z)$.
* **Scale-Invariant Quantization**:
  1. Wrist-Centric Alignment: All coordinates relative to Landmark 0 (Wrist).
  2. Scale Normalization: Vector scaled by maximum euclidean distance from wrist to palm bounds.
  3. Int16 Quantization: Converted to a 63-element vector $(21 \times 3)$ scaled by $10^4$.
* **Key Derivation (HKDF-SHA256)**:
  $$\text{Raw Bytes} \xrightarrow{\text{Int16 ByteData}} \text{SHA-256} \xrightarrow{\text{Session Salt}} K_{\text{AES-256}}$$

---

## 4. Environment & Branching Strategy

| Environment | Git Branch | UI Code (`lib/ui/`) | API / Service Code (`lib/core/services/`) | Target Endpoint / Pipeline |
| :--- | :--- | :--- | :--- | :--- |
| **Production** | `main` | Production-validated UI components | Validated Firebase & MediaPipe services | `airisdrop.web.app` (Firebase Prod) |
| **User Acceptance Testing** | `uat` | Candidate UI features & experimental views | Staging Firebase & CV pipeline test beds | Firebase Staging Environment |

---

## 5. Non-Functional Requirements (NFRs)

1. **Processing Latency**: Biometric key derivation & frame processing cycle under **100ms** at 15–30 FPS.
2. **Payload Capacity**: Supports confidential text messages and arbitrary binary files up to **1 GB**.
3. **Zero-Trace Security**: Immediate RAM zeroing (`purgeKey()`) and atomic cloud storage blob destruction upon payload download or expiration.
