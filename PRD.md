# AirIsDrop — Product Requirements Document (PRD)

## 1. Executive Overview
AirIsDrop is an **Ephemeral Spatial File Transfer Platform** engineered for secure, zero-trace, peer-to-peer file sharing between physically proximate users. It eliminates friction associated with manual account pairing, cloud storage links, and traditional bluetooth discovery by pairing real-time **21-Landmark MediaPipe Computer Vision Gesture Control** with a **10-Meter 3D Haversine Geofence** and **Client-Side AES-256 Encryption**.

---

## 2. Target Users & Problem Statement
* **Target Users**: Security-conscious users, enterprise team members, and privacy Advocates needing rapid file sharing without permanent cloud footprints.
* **Problem Statement**: Existing solutions (AirDrop, Nearby Share, WeTransfer) require device pairing, shared contact access, manual recipient selection, or third-party cloud hosting. AirIsDrop solves this by allowing physical proximity and natural hand gestures ("Grab" & "Release") to gate ephemeral transfers.

---

## 3. Core Functional Requirements

### 3.1 21-Landmark Gesture Control
* **Sender (Hand-Grab)**: Scans 21 MediaPipe hand landmarks. Transitions state from `OPEN_PALM` ($R_{\text{curl}} > 1.35$) to `PARTIAL_CLOSE_GRAB` ($1.15 \le R_{\text{curl}} \le 1.30$). Triggers payload staging and starts a 60-second countdown.
* **Receiver (Release)**: Scans 21 MediaPipe hand landmarks. Transitions state from `FIST_CLOSED` ($R_{\text{curl}} < 1.15$) to `OPEN_PALM_RELEASE` ($R_{\text{curl}} > 1.35$). Prompts for 6-digit PIN to trigger payload download.

### 3.2 0–10m Spatial Proximity Filter
* Queries Sender and Receiver GPS coordinates via browser/device location API.
* Backend applies a 3D Haversine distance equation. Only sessions within $0 \le d \le 10$ meters are discoverable by Receivers.

### 3.3 Security & Encryption Constraints
* **Client-Side AES Encryption**: Payloads are encrypted client-side using a key derived via SHA-256 from a 6-digit PIN prior to multipart HTTP upload.
* **Strict 2-Attempt PIN Edit Guard**: Sender may edit the 6-digit PIN at most twice per session (`pin_edit_count <= 2`). Backend rejects further update requests with HTTP `403`.
* **60-Second Ephemeral Lifecycle**: Sessions automatically expire $60$ seconds after creation. MySQL scheduled events and server watchdogs purge expired payloads and DB records atomically.

---

## 4. Non-Functional Requirements
* **Heap Memory Safety**: Zero-heap memory exhaustion on large files up to 1 GB by streaming 5 MB `ArrayBuffer` chunks via IndexedDB (`LocalSQLService`).
* **Zero Lingering Artifacts**: Immediate `fs.unlinkSync` and MySQL row deletion upon stream completion or expiration.
* **Response Latency**: $< 200\text{ms}$ API response latency for nearby session discovery and PIN validation.
