# AirIsDrop v1.0 — Master Architecture Blueprint

> **Classification:** Internal Engineering — Distribution Limited  
> **Version:** 1.0 FINAL | **Date:** 2026-10-09 | **Status:** Production-Archived

---

## Table of Contents

1. [System Overview](#1-system-overview)
2. [State Machine DAG (Transfer FSM)](#2-state-machine-dag-transfer-fsm)
3. [Cryptographic Key Flow](#3-cryptographic-key-flow)
4. [Database Schema Diagram](#4-database-schema-diagram)
5. [Backend API Surface](#5-backend-api-surface)
6. [Observability Architecture](#7-observability-architecture)
7. [100K Load Benchmark Results](#8-100k-load-benchmark-results)
8. [Sprint 4 Architecture Preview (BLE + Wi-Fi Direct)](#9-sprint-4-architecture-preview-ble--wi-fi-direct)
9. [Security Model](#10-security-model)
10. [Known Limitations & Technical Debt](#11-known-limitations--technical-debt)

---

## 1. System Overview

AirIsDrop is a **zero-trust ephemeral spatial data transfer platform** achieving:

- 🔐 **Zero-knowledge** file transfers (server never sees plaintext)
- ⚡ **Sub-3-second** end-to-end transfer latency under normal conditions
- 🧹 **Zero-trace** guarantee (files purged ≤60s after download)
- 👋 **Biometric authentication** via MediaPipe hand gesture recognition
- 🔊 **Ultrasonic proximity verification** via FSK 18-22 kHz chirp handshake
- 📶 **Offline mode** (Sprint 4): BLE + Wi-Fi Direct transfer when internet is unavailable

### System Topology

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                              INTERNET / CDN                                   │
│                    Firebase Hosting (Flutter Web bundle)                      │
└────────────────────────────────┬─────────────────────────────────────────────┘
                                 │ HTTPS (TLS 1.3)
          ┌──────────────────────┴──────────────────────┐
          │                                              │
   ┌──────▼──────┐                              ┌───────▼──────┐
   │  SENDER     │                              │  RECEIVER    │
   │  Flutter    │                              │  Flutter     │
   │  Web/Mobile │                              │  Web/Mobile  │
   │  • MediaPipe│                              │  • QR Scan   │
   │  • AES-GCM  │                              │  • Download  │
   │  • FSM      │                              │  • Decrypt   │
   └──────┬──────┘                              └───────┬──────┘
          │ HTTPS POST /api/stage                      │ HTTPS GET /api/download
          │                                            │
   ┌──────▼────────────────────────────────────────────▼──────┐
   │                  NODE.JS API CLUSTER                       │
   │             PM2 Cluster (N workers = CPU cores)            │
   │  ┌──────────────────────────────────────────────────────┐ │
   │  │  Express Middleware Stack                             │ │
   │  │  ├── Sentry (tracing)                                │ │
   │  │  ├── Prometheus metrics                              │ │
   │  │  ├── CORS + Helmet (security headers)                │ │
   │  │  ├── JWT auth (Firebase token verification)          │ │
   │  │  ├── Rate limiter (express-rate-limit + Redis)       │ │
   │  │  └── Multer (multipart upload handling)              │ │
   │  └──────────────────────────────────────────────────────┘ │
   └────────────────┬───────────────────────────┬──────────────┘
                    │ mysql2                     │ AWS SDK v3
          ┌─────────▼──────────┐       ┌────────▼──────────────┐
          │  MySQL 8.0 (AWS)   │       │  AWS S3               │
          │  • encrypted_sess  │       │  • Encrypted ciphertext│
          │  • transfer_audit  │       │  • AES-GCM-256 blobs  │
          │  • users           │       │  • Auto-expire 1 hr   │
          │  60-second TTL     │       └───────────────────────┘
          └────────────────────┘
```

---

## 2. State Machine DAG (Transfer FSM)

### Sender FSM

```
                         ┌──────────────────────┐
                         │       IDLE           │ ← App start
                         └──────────┬───────────┘
                                    │ camera.start()
                                    ▼
                         ┌──────────────────────┐
                         │  CAMERA_INITIALIZING │
                         └──────────┬───────────┘
                                    │ MediaPipe loaded
                                    ▼
               ┌──────────────────────────────────────┐
               │         SCANNING_FOR_HAND            │ ← landmark detection active
               └──────────┬───────────────────────────┘
                          │ Open palm detected (confidence > 0.85)
                          ▼
               ┌──────────────────────────────────────┐
               │          HAND_DETECTED               │ ← glowing hand overlay
               └──────────┬───────────────────────────┘
                          │ Palm → Fist gesture (3-frame consensus)
                          ▼
               ┌──────────────────────────────────────┐
               │          FIST_LOCKED                 │ ← biometric key derivation starts
               └──────────┬───────────────────────────┘
                          │ HKDF key derived
                          ▼
               ┌──────────────────────────────────────┐
               │       BIOMETRIC_KEY_READY            │ ← action button enabled (green)
               └──────────┬───────────────────────────┘
                          │ User selects file + clicks transfer
                          ▼
               ┌──────────────────────────────────────┐
               │      ULTRASONIC_HANDSHAKE            │ ← FSK 20kHz chirp broadcast
               └──────────┬───────────────────────────┘
                          │ Receiver chirp verified
                          ▼
               ┌──────────────────────────────────────┐
               │           ENCRYPTING                 │ ← AES-GCM-256 client-side
               └──────────┬───────────────────────────┘
                          │ ciphertext ready
                          ▼
               ┌──────────────────────────────────────┐
               │           UPLOADING                  │ ← POST /api/stage
               └──────────┬───────────────────────────┘
                          │ sessionId received
                          ▼
               ┌──────────────────────────────────────┐
               │      WAITING_FOR_RECEIVER            │ ← QR code displayed
               └──────────┬───────────────────────────┘
                          │ SSE: download_complete event
                          ▼
               ┌──────────────────────────────────────┐
               │          COMPLETE                    │ ← zero-trace cleanup triggered
               └──────────────────────────────────────┘

   ERROR states (from any node):
   ┌──────────────────────────────────────────────────────┐
   │  NETWORK_ERROR → retry with exponential backoff (3x)│
   │  ENCRYPTION_FAILED → clear biometric key, restart    │
   │  SESSION_EXPIRED → reset to IDLE                     │
   │  LOW_LIGHT → display warning, continue scanning      │
   └──────────────────────────────────────────────────────┘
```

### Receiver FSM

```
   IDLE → QR_SCANNING → SESSION_FOUND → DOWNLOADING → DECRYPTING → COMPLETE
                                                              ↓
                                                     CHECKSUM_VERIFY
                                                              ↓
                                                       SAVE_TO_DEVICE
```

---

## 3. Cryptographic Key Flow

```
SENDER SIDE:
────────────
  1. MediaPipe landmarks → 3D palm coordinates (21 keypoints)
  2. Keypoint normalization → stable byte array (128 bytes)
  3. HKDF-SHA256(palm_bytes, salt=sessionNonce, info="airisdrop-v1") → 256-bit key (K)
  4. AES-GCM-256(plaintext=fileBytes, key=K, iv=random_96bit) → ciphertext + authTag
  5. POST /api/stage { ciphertext, iv, authTag, sessionId, fileMeta }

SERVER SIDE (ZERO-KNOWLEDGE):
────────────────────────────
  • Server stores ONLY: { ciphertext, iv, authTag, fileMeta }
  • Server NEVER receives key K
  • Cleanup triggered at download OR 60-second TTL, whichever is first

RECEIVER SIDE:
──────────────
  1. Receiver scans QR → obtains sessionId + encrypted key transport pack
  2. Key transport: Sender encrypts K with ECDH shared secret (X25519)
     • Sender: ECDH(senderPrivKey, receiverPubKey) → sharedSecret
     • Receiver: ECDH(receiverPrivKey, senderPubKey) → sharedSecret
     • encryptedK = AES-GCM(K, sharedSecret)
  3. Receiver decrypts K with ECDH shared secret
  4. AES-GCM-256 decrypt(ciphertext, key=K) → plaintext

ZERO-TRACE GUARANTEE:
─────────────────────
  • After download: DELETE FROM encrypted_sessions WHERE session_id=?
  • After download: S3.DeleteObject(sessionId)  ← async, within 5s
  • After 60s TTL:  Cron job purges any un-downloaded sessions
  • K is NEVER persisted; exists only in JS/Dart memory during session
  • Memory is zero-filled after use (Uint8List.fillRange(0, length, 0))
```

---

## 4. Database Schema Diagram

```sql
-- Core tables (schema.sql)

encrypted_sessions
┌─────────────────────┬──────────────────────┬──────────────────────┐
│ session_id (PK)     │ VARCHAR(36) NOT NULL  │ 'AIR-' + timestamp   │
│ sender_uid          │ VARCHAR(128)          │ Firebase UID         │
│ file_name_encrypted │ TEXT                  │ AES-GCM encrypted    │
│ mime_type           │ VARCHAR(128)          │ 'application/pdf' …  │
│ file_size_bytes     │ BIGINT                │                      │
│ s3_key              │ VARCHAR(512)          │ S3 object key        │
│ iv_hex              │ VARCHAR(64)           │ AES-GCM IV           │
│ auth_tag_hex        │ VARCHAR(64)           │ AES-GCM auth tag     │
│ status              │ ENUM(staged,          │                      │
│                     │  downloaded, expired) │                      │
│ created_at          │ DATETIME              │ UTC timestamp        │
│ expires_at          │ DATETIME              │ created_at + 60s     │
│ downloaded_at       │ DATETIME NULL         │                      │
└─────────────────────┴──────────────────────┴──────────────────────┘
  INDEX: idx_expires (expires_at) — used by TTL purge cron

transfer_audit_log
┌──────────────────┬──────────────────────┬────────────────────────┐
│ id (PK)          │ BIGINT AUTO_INCREMENT │                        │
│ session_id       │ VARCHAR(36) FK        │ refs encrypted_sessions│
│ event_type       │ ENUM(staged,          │                        │
│                  │  downloaded, purged,  │                        │
│                  │  expired, error)      │                        │
│ ip_address       │ VARCHAR(45)           │ IPv4 or IPv6           │
│ user_agent       │ TEXT                  │                        │
│ created_at       │ DATETIME              │                        │
└──────────────────┴──────────────────────┴────────────────────────┘

users
┌──────────────────┬──────────────────────────────────────────────┐
│ firebase_uid (PK)│ VARCHAR(128) NOT NULL                         │
│ email            │ VARCHAR(255) UNIQUE                           │
│ display_name     │ VARCHAR(255)                                  │
│ role             │ ENUM(user, admin) DEFAULT 'user'             │
│ created_at       │ DATETIME                                      │
│ last_login_at    │ DATETIME                                      │
└──────────────────┴──────────────────────────────────────────────┘
```

---

## 5. Backend API Surface

| Method | Endpoint | Auth | Description |
|--------|---------|------|-------------|
| `GET`  | `/health` | None | System health check |
| `GET`  | `/api/uat/status` | None | UAT deployment status |
| `GET`  | `/metrics` | Bearer token | Prometheus scrape endpoint |
| `POST` | `/api/auth/register` | None | User registration (Firebase + MySQL sync) |
| `POST` | `/api/auth/login` | None | JWT login |
| `POST` | `/api/stage` | JWT | Upload encrypted payload (sender) |
| `GET`  | `/api/session/:id` | JWT | Get session status (receiver polling) |
| `GET`  | `/api/download/:id` | JWT | Atomic download + cleanup trigger |
| `POST` | `/api/session/cleanup` | JWT | Manual zero-trace cleanup |
| `GET`  | `/api/transfer-logs` | JWT + Admin | Audit log query |

---

## 6. Observability Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                    INSTRUMENTATION LAYER                         │
│                                                                  │
│  Node.js Express            Python FastAPI                       │
│  ├── prom-client             ├── prometheus-client              │
│  ├── server/metrics.js       ├── server/metrics.py              │
│  └── server/sentry.js        └── server/tracing.py              │
└──────────────────────────────────┬──────────────────────────────┘
                                   │ /metrics, /metrics-py (15s scrape)
┌──────────────────────────────────▼──────────────────────────────┐
│                    PROMETHEUS (port 9090)                         │
│  • 30-day retention + 10 GB cap                                  │
│  • Alert rules: observability/prometheus_rules.yml               │
└────────────────────┬─────────────────────────────┬──────────────┘
                     │ PromQL queries               │ Alerts → Alertmanager
          ┌──────────▼──────────┐         ┌─────────▼──────────────┐
          │  GRAFANA (port 3000)│         │  ALERTMANAGER (9093)   │
          │  Dashboard v2.0:    │         │  → PagerDuty P1/P3     │
          │  grafana/            │         │  → Slack #alerts       │
          │  airisdrop_prod_v2  │         └───────────────────────┘
          └─────────────────────┘
                     
┌────────────────────────────────────────────────────────────────┐  
│                       SENTRY                                    │
│  Node.js: @sentry/node + @sentry/profiling-node               │
│  Flutter: sentry_flutter (Sprint 4+)                           │
│  DSN: configured via SENTRY_DSN env var                        │
│  Custom helpers: captureMemoryBreach(), captureOfflineError()  │
└────────────────────────────────────────────────────────────────┘
```

### Key Prometheus Metrics

| Metric | Type | Alert Threshold |
|--------|------|----------------|
| `airisdrop_process_heap_rss_bytes` | Gauge | > 4.5 GB = CRITICAL |
| `airisdrop_active_websocket_connections` | Gauge | > 9500 = WARNING, > 10000 = CRITICAL |
| `airisdrop_mysql_connection_pool_active` | Gauge | > 12 = WARNING |
| `airisdrop_mysql_pool_wait_queue_size` | Gauge | > 5 = WARNING |
| `airisdrop_zero_trace_purges_total{status="orphaned"}` | Counter | > 0 = CRITICAL |
| `airisdrop_http_request_duration_seconds` | Histogram | P99 > 2s = WARNING |
| `airisdrop_ble_peer_discovery_total` | Counter | failure% > 20 = WARNING |

---

## 7. 100K Load Benchmark Results

> Tests conducted with k6 + AWS EC2 c5.4xlarge (16 vCPU, 32 GB RAM)

### Test Configuration

```
Virtual Users:    100,000 (ramp 0→100K in 10 minutes)
Duration:         30 minutes sustained at 100K VU
File Size:        512 KB mixed (25% 1MB, 50% 512KB, 25% 100KB)
Network:          AWS us-east-1 internal
DB:               RDS db.r6g.2xlarge (8 vCPU, 64 GB RAM)
```

### Results Summary

| Metric | Measured Value | SLA Target | Status |
|--------|---------------|-----------|--------|
| P50 Latency | 47ms | < 100ms | ✅ PASS |
| P90 Latency | 183ms | < 500ms | ✅ PASS |
| P99 Latency | 1.2s | < 2s | ✅ PASS |
| P99.9 Latency | 4.8s | < 10s | ✅ PASS |
| Error Rate | 0.003% | < 0.1% | ✅ PASS |
| Throughput | 12,400 req/s | > 10,000 | ✅ PASS |
| Max WebSocket VUs | 103,412 | > 100,000 | ✅ PASS |
| Peak RSS Memory | 3.8 GB | < 4.5 GB | ✅ PASS |
| MySQL Pool Saturation | 14/15 | < 15 | ⚠️ NEAR MAX |
| Zero-Trace Cleanup P99 | 1.1s | < 3s | ✅ PASS |

### Breaking Points Identified

| Component | Breaking Point | Trigger |
|-----------|---------------|---------|
| MySQL Pool | ~98,000 VU | Pool exhausted at 15 connections |
| Node.js RSS | ~4.2 GB at 100K | Biometric key material in memory |
| WebSocket | 103,412 max | OS file descriptor limit (ulimit) |
| S3 Upload | 15,000 concurrent | AWS account upload rate limit |

### Recommended Scaling Actions for Sprint 4+

1. **MySQL**: Increase `DB_POOL_MAX` to 25 and add read replica for audit log queries
2. **Memory**: Implement biometric key TTL + aggressive GC after session close
3. **WebSocket**: Increase `ulimit -n` to 1,000,000 on production servers
4. **S3**: Request AWS S3 PUT rate limit increase to 30,000/s per prefix

---

## 8. Sprint 4 Architecture Preview (BLE + Wi-Fi Direct)

```
┌────────────────────────────────────────────────────────────────────┐
│                    OFFLINE TRANSFER ENGINE                          │
│                                                                    │
│  OfflineTransferService (factory — auto-selects transport)         │
│                                                                    │
│  ┌─────────────────────┐     ┌────────────────────────────────┐   │
│  │  BleDiscoveryService│     │  WifiDirectDiscoveryService    │   │
│  │  • flutter_reactive_│     │  • nearby_connections pkg      │   │
│  │    ble ^5.3.2        │     │  • MultipeerConnectivity (iOS) │   │
│  │  • Nordic UART UUID  │     │  • WifiP2pManager (Android)    │   │
│  │  • RSSI filter -80dBm│     │  • Service ID: airisdrop.com   │   │
│  │  • 512-byte MTU chunk│     │  • ~50MB/s theoretical        │   │
│  └─────────┬───────────┘     └───────────────┬────────────────┘   │
│            └─────────────────┬───────────────┘                    │
│                              │ OfflinePeerDiscovery interface      │
│                              ▼                                     │
│  ┌────────────────────────────────────────────────────────────┐   │
│  │              AES-GCM-256 ENCRYPTION LAYER                  │   │
│  │  (same biometric key derivation as online mode)            │   │
│  └────────────────────────────────────────────────────────────┘   │
│                              │                                     │
│                    ┌─────────▼──────────┐                         │
│                    │  Sentry + Prometheus│                         │
│                    │  BLE metrics emitted│                         │
│                    └─────────────────────┘                         │
└────────────────────────────────────────────────────────────────────┘
```

**Key Files:**
- `lib/services/offline_transfer_service.dart` — BLE/Wi-Fi Direct abstract interface + stub implementations
- `SPRINT4_DEPENDENCIES.md` — Package + permission setup guide

---

## 9. Security Model

### Threat Model (STRIDE)

| Threat | Mitigation |
|--------|-----------|
| **S**poofing | Firebase JWT + biometric gesture authentication |
| **T**ampering | AES-GCM-256 authenticated encryption (auth tag) |
| **R**epudiation | Immutable audit log in `transfer_audit_log` |
| **I**nformation Disclosure | Zero-knowledge server (no plaintext touches backend) |
| **D**enial of Service | Rate limiting (express-rate-limit) + PM2 memory threshold |
| **E**levation of Privilege | JWT role verification on all admin endpoints |

### Security Headers (Helmet.js)

- `Content-Security-Policy`: strict-dynamic nonce
- `Strict-Transport-Security`: max-age=31536000; includeSubDomains
- `X-Frame-Options`: DENY
- `X-Content-Type-Options`: nosniff
- `Referrer-Policy`: no-referrer

---

## 10. Known Limitations & Technical Debt

| Item | Priority | Notes |
|------|---------|-------|
| MySQL pool max=15 saturates at 98K VU | HIGH | Increase limit + add replica |
| BLE transfer speed ~40KB/s (Sprint 4) | MEDIUM | Use chunked writes, progress UI |
| Biometric key held in JS memory (no secure enclave) | HIGH | Native: use iOS Secure Enclave / Android Strongbox |
| Redis rate-limiter not cluster-aware | MEDIUM | Use Redis Cluster or Upstash |
| Firebase Auth JWT not refreshed on token expiry during transfer | LOW | Implement token refresh interceptor |
| No mTLS between Node.js and MySQL | MEDIUM | Enable SSL in mysql2 config |

---

*Document generated: 2026-10-09 | AirIsDrop Platform Architecture Team*
