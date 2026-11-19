# 🌌 AIRISDROP SENDER-TO-RECEIVER SPATIAL TRANSFER MASTER TEST MATRIX

**Platform:** AirIsDrop Zero-Trust Spatial Data Transfer Infrastructure (`airisdrop.web.app`)  
**Protocol Version:** `v1.0.0-GA` (WebRTC P2P + WebSocket Fallback + Ultrasonic FSK + MediaPipe 3D Biometrics)  
**Author:** Principal WebRTC/WebSocket Protocol Architect & SDET Lead  

---

## 📋 EXECUTIVE SUMMARY & ARCHITECTURAL PIPELINE

This Master Test Matrix provides an exhaustive, millisecond-accurate testing specification for the AirIsDrop **Sender-to-Receiver Spatial Handoff Pipeline**. The flow spans 8 chronological phases—from initial client-side AES-GCM-256 payload encryption on the Sender node, through invisible 3D gesture lock and ultrasonic acoustic triangulation, down to WebRTC/WebSocket binary chunk streaming, checksum verification, and zero-trace database purging.

```mermaid
sequenceDiagram
    autonumber
    actor Sender as Sender Device (A)
    participant Edge as MediaPipe + Web Audio Engine
    participant WS as Backend Relay / Redis Cache
    participant RecvEdge as Receiver Mic + Vision AI
    actor Receiver as Receiver Device (B)

    Note over Sender, Edge: Phase 1: Payload Staging & Biometric Lock
    Sender->>Edge: Select File (AES-GCM-256 Encrypt & Stream Chunking)
    Sender->>Edge: Perform "GRAB" Gesture (Pinch Distance < 0.085)
    Edge->>WS: Post Biometric Hash (USR_A-§¶∆-8#@!-X9) + 60s TTL
    Edge->>Sender: Emit 18.5kHz-20kHz Ultrasonic FSK Chirp

    Note over WS, RecvEdge: Phase 2 & 3: Spatial Triangulation & Receiver Discovery
    RecvEdge->>WS: Mic Listens & Detects FSK Chirp (ultrasonicMatch)
    WS->>Receiver: Push Session Discovery Toast ("Sender A wants to send payload")
    Receiver->>RecvEdge: Perform "UN-GRAB" (Open Hand) Gesture / Click Accept

    Note over Sender, Receiver: Phase 4 & 5: Real-Time Data Streaming & Reassembly
    Sender->>Receiver: Direct WebRTC DataChannel (or WS Fallback) 64KB Chunks
    Receiver->>Receiver: Reassemble Chunks in Memory / IndexedDB Blob & Verify SHA-256
    Receiver->>Sender: ACK Download Complete

    Note over Receiver, WS: Phase 6, 7 & 8: Zero-Trace Ephemeral Purge & UI Reset
    Receiver->>WS: POST /api/session/cleanup (Purge DB & Storage)
    WS-->>Sender: Session Terminated Signal
    Sender->>Sender: Reset Workspace to IDLE (Confetti + Haptics)
    Receiver->>Receiver: Reset Workspace to IDLE
```

---

## 📑 8-PHASE CHRONOLOGICAL PLAYWRIGHT TEST MATRIX

### PHASE 1: SENDER PAYLOAD STAGING & BIOMETRIC LOCK ("GRAB" GESTURE)

| Scenario ID | Test Title & Description | Pre-conditions | Input Actions | Expected Result | Failure Assertion |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **STG-101** | **Small Payload Encryption & Chunking (1KB)** | Sender authenticated on `https://airisdrop.web.app/sender`; Web Crypto API active. | Upload 1KB plain text payload via file picker. | Client encrypts payload using AES-GCM-256 in < 5ms; splits into single 1KB binary chunk with valid initialization vector (IV). | `expect(encryptTimeMs).toBeLessThan(5); expect(chunkCount).toBe(1);` |
| **STG-102** | **Large Payload Encryption & Chunking (500MB Video)** | Sender browser with 1GB RAM budget; ReadableStream active. | Drag & drop 500MB `.mp4` file into Sender workspace. | Stream-chunking divides payload into 7,812 discrete 64KB chunks without loading 500MB into memory simultaneously; RAM spike < 45MB. | `expect(memoryDeltaMB).toBeLessThan(45); expect(chunkCount).toEqual(7812);` |
| **STG-103** | **"GRAB" Gesture Detection Latency** | Invisible webcam stream active (`spatial-video-stream` hidden). | Bring thumb [4] and index tip [8] together (Euclidean distance $d < 0.085$). | MediaPipe processes frame; fires `spatial_hand_move` CustomEvent with `isGrabbing: true` in < 50ms from gesture start. | `expect(gestureLatencyMs).toBeLessThan(50); expect(detail.isGrabbing).toBe(true);` |
| **STG-104** | **Biometric Hash Generation** | Pinch gesture active ($d < 0.085$). | Read 3D landmark array $L_{21 \times 3}$. | Generates deterministic, sanitized 64-char biometric hash matching pattern `/^[a-zA-Z0-9§¶∆!@#$%^&*)(+=._\-]+$/`. | `expect(hashRegex.test(biometricHash)).toBe(true);` |
| **STG-105** | **Redis TTL Countdown Initiation** | Spatial session staged on backend. | Send POST `/api/stage` with biometric hash and payload metadata. | Backend creates Redis key `session:USR_A...` with `EXPIRE 60`; UI displays 60-second animated radial countdown timer. | `expect(redisTtlSeconds).toBeGreaterThan(58); expect(uiTimerVisible).toBe(true);` |
| **STG-106** | **Ultrasonic FSK Tone & Radar Pulse Start** | Payload staged; Web Audio API active. | Trigger `window.emitUltrasonicPing(sessionId)`. | AudioContext outputs 18.5kHz–20.0kHz FSK acoustic chirp at ~0.04 gain for 800ms; Proximity Radar scanning pulse activates on canvas UI. | `expect(audioContext.state).toBe('running'); expect(fskFreqHz).toBeGreaterThanOrEqual(18500);` |

---

### PHASE 2: SPATIAL TRIANGULATION & MATCHING RELAY

| Scenario ID | Test Title & Description | Pre-conditions | Input Actions | Expected Result | Failure Assertion |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **TRI-201** | **WebSocket Staging Connection Stability** | Sender connected to `/ws/biometrics`. | Hold "GRAB" gesture for 10 seconds without moving offscreen. | Connection maintains ping/pong heartbeat (interval 5s); zero packet loss or unexpected socket disconnects (`closeCode === 1000`). | `expect(wsState).toBe(WebSocket.OPEN); expect(droppedPackets).toBe(0);` |
| **TRI-202** | **3-Factor Spatial Match Triangulation** | Sender A staged; Receiver B active within 3 meters. | Receiver microphone detects 18.5kHz chirp + spatial coordinates match ($d \le 10\text{m}$). | Cosine similarity $\ge 0.92$ AND Ultrasonic tone match TRUE AND Radar distance $\le 10\text{m} \implies$ Triangulation verified. | `expect(cosineSim).toBeGreaterThanOrEqual(0.92); expect(triangulationSuccess).toBe(true);` |
| **TRI-203** | **Multi-Sender Room Isolation (3 Senders)** | 3 Senders (A, B, C) staging payloads simultaneously in the same room. | Sender A (18.5kHz), Sender B (19.0kHz), Sender C (19.5kHz) emit chirps concurrently. | Receiver FFT spectrograph differentiates discrete FSK frequencies; sessions remain strictly isolated in Redis. | `expect(sessionMap.size).toBe(3); expect(receiverMatchedId).toBe(senderA.sessionId);` |
| **TRI-204** | **Closest Sender Proximity Selection** | Sender A (2m away, confidence 0.95), Sender B (8m away, confidence 0.78). | Both Senders emit ultrasonic pings simultaneously. | Receiver UI highlights Sender A as primary transfer target with prominent "Nearby" badge. | `expect(primarySenderId).toBe(senderA.id); expect(distanceDeltaM).toBeGreaterThan(5.0);` |

---

### PHASE 3: RECEIVER DISCOVERY & ACCEPTANCE UI/UX

| Scenario ID | Test Title & Description | Pre-conditions | Input Actions | Expected Result | Failure Assertion |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **RCV-301** | **Receiver "UN-GRAB" Open-Hand Gesture** | Receiver on `https://airisdrop.web.app/receiver`; invisible mic/cam running. | Perform open-hand gesture (5 finger tips extended, palm facing screen). | MediaPipe detects open hand; triggers `startUltrasonicListener()` and highlights drop zone on UI. | `expect(isHandOpen).toBe(true); expect(dropZoneActive).toBe(true);` |
| **RCV-302** | **Sender Discovery Toast Trigger** | Ultrasonic match event `ultrasonicMatch` received by Receiver JS. | Event detail contains `sessionId: 'tok_spatial_99'`. | Receiver UI slides in glassmorphic card: *"User A wants to send you [Project_Report.pdf - 12MB]. Accept / Reject?"*. | `expect(toastLocator).toBeVisible(); expect(toastText).toContain('User A');` |
| **RCV-303** | **Receiver Explicit Rejection** | Discovery toast visible on Receiver screen. | Receiver clicks "Reject" button on toast card. | WS sends `TRANSFER_REJECTED` signal to Sender; Sender displays "Transfer Cancelled by Receiver" toast; Redis session deleted immediately. | `expect(senderToastText).toContain('Cancelled'); expect(redisKeyExists).toBe(false);` |
| **RCV-304** | **Receiver Proximity Timeout Expiration** | Discovery toast visible; Receiver takes no action. | Wait 15 seconds without clicking Accept or Reject. | Session automatically expires; UI displays "Session Expired"; Redis status transitions to `EXPIRED` and self-cleans. | `expect(sessionStatus).toBe('EXPIRED'); expect(uiState).toBe('IDLE');` |
| **RCV-305** | **Receiver Acceptance & WebRTC Handshake** | Discovery toast visible on Receiver screen. | Receiver clicks "Accept" or performs "UN-GRAB" gesture release. | WebRTC SDP Offer/Answer exchange completes in < 150ms; RTCDataChannel `airisdrop-channel` opens with state `open`. | `expect(dataChannel.readyState).toBe('open'); expect(handshakeTimeMs).toBeLessThan(150);` |

---

### PHASE 4: REAL-TIME DATA STREAMING & CHUNKING (P2P / WS FALLBACK)

| Scenario ID | Test Title & Description | Pre-conditions | Input Actions | Expected Result | Failure Assertion |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **STR-401** | **64KB Binary Streaming & Backpressure Control** | RTCDataChannel active; `bufferedAmountLowThreshold` set to 1MB. | Sender streams 100MB payload via 64KB chunks. | When `dataChannel.bufferedAmount > 1MB`, Sender pauses read loop until `bufferedamountlow` event fires; Sender RAM stays < 50MB. | `expect(maxBufferedAmount).toBeLessThanOrEqual(1048576); expect(senderRamSpikeMB).toBeLessThan(50);` |
| **STR-402** | **Synchronized Dual-Screen Progress Bar** | Active 50MB file transfer in progress. | Stream chunks 0 to 800 (out of 800 total). | Real-time percentage indicator updates smoothly at 60fps on both Sender and Receiver screens simultaneously ($\pm 1\%$ drift max). | `expect(senderPercent).toEqual(receiverPercent); expect(fps).toBeGreaterThanOrEqual(55);` |
| **STR-403** | **Network Disconnect Mid-Transfer (50%)** | Active file transfer at 50% completion. | Toggle Receiver Wi-Fi OFF (Simulate socket drop / ICE disconnect). | RTCDataChannel state changes to `closed`; Sender receives `TRANSFER_ABORTED` within 200ms and displays retry toast. | `expect(abortLatencyMs).toBeLessThan(200); expect(senderState).toBe('ABORTED');` |
| **STR-404** | **Tab Switch / Background Worker Processing** | Sender transferring payload at 80% completion. | Sender switches browser tab (Document visibility -> `hidden`). | Service Worker / Offscreen Canvas continues pumping binary chunks without browser background throttling or stream freeze. | `expect(transferCompleted).toBe(true); expect(totalTimeMs).toBeLessThan(5000);` |
| **STR-405** | **Hand Removal Mid-Transfer** | Active payload transfer at 40% completion after acceptance. | Sender removes hand from camera view. | Since handshake was previously accepted, transfer CONTINUES to 100% completion without interruption. | `expect(transferState).toBe('COMPLETED'); expect(receivedBytes).toEqual(totalBytes);` |

---

### PHASE 5: PAYLOAD REASSEMBLY, INTEGRITY & PERSISTENCE

| Scenario ID | Test Title & Description | Pre-conditions | Input Actions | Expected Result | Failure Assertion |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **RSM-501** | **IndexedDB Chunk Aggregation & AES Decryption** | Receiver has received 100% of binary chunks in memory. | Reassemble ArrayBuffer chunks into single Blob; decrypt with session AES key. | Blob reconstructed without byte loss; SHA-256 checksum matches original Sender file checksum (`SHA256_Sender == SHA256_Recv`). | `expect(recvChecksum).toEqual(senderChecksum); expect(decryptionSuccess).toBe(true);` |
| **RSM-502** | **Native Browser Blob Download Trigger** | Payload reassembled and verified on Receiver. | Trigger `downloadFile(blobData, fileName)`. | Browser initiates native file download with exact original filename and MIME type (e.g. `report.pdf`). | `expect(downloadTriggered).toBe(true); expect(downloadFileName).toBe('report.pdf');` |
| **RSM-503** | **IndexedDB Storage Quota Exceeded (99% Full)** | Receiver disk space artificially restricted (Simulate `QuotaExceededError`). | Receiver receives final 64KB chunk of 500MB payload. | Receiver catches `QuotaExceededError`; holds payload in Web Memory RAM buffer for 30s and displays toast: *"Storage full. Holding payload in memory for 30s"*. | `expect(quotaToastVisible).toBe(true); expect(memoryBufferPreserved).toBe(true);` |

---

### PHASE 6: EPHEMERAL PURGE & ZERO-TRACE CLEANUP

| Scenario ID | Test Title & Description | Pre-conditions | Input Actions | Expected Result | Failure Assertion |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **PRG-601** | **Redis Session Eviction (< 100ms)** | File download completed successfully on Receiver. | Receiver invokes POST `/api/session/cleanup`. | Backend deletes Redis key `airisdrop:session:...` within 100ms; subsequent GET requests return 404 Not Found. | `expect(cleanupLatencyMs).toBeLessThan(100); expect(redisKeyExists).toBe(false);` |
| **PRG-602** | **MySQL DB Ephemeral Row Truncation** | Session marked as completed. | POST `/api/session/cleanup` executes DB purge query. | Row in `spatial_biometric_sessions` deleted or zero-out truncated; zero metadata logs remain in persistent SQL store. | `expect(sqlRowsFound).toBe(0); expect(zeroTraceStatus).toBe(true);` |
| **PRG-603** | **Webcam & Memory Garbage Collection** | Transfer completed; workspace resetting to IDLE. | Call `SpatialService().stopInvisibleCamera()`. | Hidden `<video>` and MediaPipe canvas streams closed; video tracks stopped (`track.stop()`); JavaScript RAM heap drops back to baseline. | `expect(mediaStreamActive).toBe(false); expect(heapDeltaMB).toBeLessThan(5);` |

---

### PHASE 7: SECURITY & ATTACK SURFACES DURING TRANSFER

| Scenario ID | Test Title & Description | Pre-conditions | Input Actions | Expected Result | Failure Assertion |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **SEC-701** | **Man-in-the-Middle (MITM) Signal Hijack Attack** | Sender A transferring to Receiver B. | Attacker User C sends forged "UN-GRAB" WS message with fake biometric hash. | Backend rejects User C with `401 Unauthorized` (Biometric Hash Mismatch); Sender A -> Receiver B stream proceeds uninterrupted. | `expect(userCResponseCode).toBe(401); expect(legitimateStreamActive).toBe(true);` |
| **SEC-702** | **In-Transit Binary Chunk Tampering Attack** | Binary chunk stream active between Sender and Receiver. | Inject 1 corrupted byte into chunk #42 (`byte[12] ^= 0xFF`). | AES-GCM tag verification fails during decryption; Receiver drops payload, halts stream, and displays toast: *"Data Corrupted in Transit"*. | `expect(decryptionError).toContain('BAD_TAG'); expect(corruptToastVisible).toBe(true);` |
| **SEC-703** | **Session Replay Attack** | Transfer completed 5 minutes ago; session token expired. | Attacker sends intercepted `sessionId` to `/api/download-direct`. | Backend returns `404 Session Expired or Purged` (Zero-Trace protection); data cannot be retrieved twice. | `expect(res.statusCode).toBe(404); expect(res.body.error).toContain('Purged');` |

---

### PHASE 8: POST-TRANSFER UI FEEDBACK & STATE RESET

| Scenario ID | Test Title & Description | Pre-conditions | Input Actions | Expected Result | Failure Assertion |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **UI-801** | **Success Celebration & Haptic Feedback** | Receiver completes download and checksum validation. | Dispatch transfer success signal to Flutter UI. | Canvas renders glassmorphic confetti particle explosion; mobile device triggers 50ms haptic vibration pulse (`Navigator.vibrate(50)`). | `expect(confettiActive).toBe(true); expect(hapticFired).toBe(true);` |
| **UI-802** | **Automated State Reset to IDLE (3 Seconds)** | Success toast displayed on screen. | Wait 3,000ms after completion. | UI smooth-fades back to default IDLE state; clears payload container; ready for next spatial transfer without page reload. | `expect(uiState).toBe('IDLE'); expect(payloadContainerVisible).toBe(false);` |

---

## ⚡ EDGE-CASE & CHAOS FAILURE MODES MATRIX

| Edge Case Category | Specific Failure Scenario | System Handling Mechanism | Recovery / Final State Assert |
| :--- | :--- | :--- | :--- |
| **Network Chaos** | 99% packet loss / 5,000ms latency spike mid-stream | ICE restart attempt (3s window); fallback to Chunked WebSocket REST endpoint if WebRTC P2P fails. | Transfer completes via WS fallback; progress bar pauses then resumes cleanly. |
| **Storage Chaos** | Receiver disk 100% full before final chunk | Catch `QuotaExceededError`; stream held in IndexedDB RAM Blob buffer for 30s. | User prompted with "Disk full — Download directly to custom path". |
| **Biometric Chaos** | Ambient light drops from 500 Lux to 0 Lux mid-grab | OpenCV CLAHE pre-processing activates within 16ms to boost contrast. | Vision AI maintains landmark tracking without dropping state to IDLE. |
| **Concurrency Chaos** | 1,000 Senders stage payloads simultaneously | MySQL `utf8mb4_bin` non-blocking pool + Redis 60s TTL handles 1,000 parallel writes in 24ms. | Zero deadlock exceptions; all 1,000 sessions assigned isolated tokens. |

---

*Document Certified for Production Deployment:*  
**AirIsDrop Principal WebRTC/WebSocket Protocol Architect & SDET Lead**
