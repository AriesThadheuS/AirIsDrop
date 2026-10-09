# AirIsDrop — Developer Onboarding Guide

> **Version:** 1.0 | **Date:** 2026-10-09 | **Audience:** New engineers joining the AirIsDrop platform team

---

## Table of Contents

1. [Platform Overview](#1-platform-overview)
2. [Prerequisites](#2-prerequisites)
3. [Repository Setup](#3-repository-setup)
4. [Environment Configuration](#4-environment-configuration)
5. [Backend (Node.js) — Local Dev](#5-backend-nodejs--local-dev)
6. [Backend (Python/Django) — Local Dev](#6-backend-pythondjango--local-dev)
7. [Flutter Frontend — Local Dev](#7-flutter-frontend--local-dev)
8. [Database Setup (MySQL + Redis)](#8-database-setup-mysql--redis)
9. [Observability Stack (Prometheus + Grafana + Sentry)](#9-observability-stack-prometheus--grafana--sentry)
10. [Running Tests](#10-running-tests)
11. [Deployment — Production](#11-deployment--production)
12. [Sprint 4 — Offline Transfer (BLE + Wi-Fi Direct)](#12-sprint-4--offline-transfer-ble--wi-fi-direct)
13. [Architecture Quick Reference](#13-architecture-quick-reference)
14. [Common Issues & Troubleshooting](#14-common-issues--troubleshooting)
15. [Team Contacts & Resources](#15-team-contacts--resources)

---

## 1. Platform Overview

AirIsDrop is a **zero-trust ephemeral spatial data transfer platform**. Files are:
- Encrypted client-side with **AES-GCM-256** before upload
- Stored ephemerally in MySQL for a maximum of **60 seconds**
- Purged atomically after download (zero-trace guarantee)
- Authenticated via **biometric gesture recognition** (MediaPipe hand tracking + ultrasonic FSK handshake)

### Tech Stack at a Glance

| Layer | Technology |
|-------|-----------|
| Mobile Frontend | Flutter 3.x (iOS + Android + Web) |
| Web Spatial Engine | MediaPipe Hands + Web Audio API |
| Backend API | Node.js 18+ / Express + Python FastAPI |
| Database | Cloud MySQL 8.0 (AWS RDS or local) |
| File Storage | AWS S3 (AES-GCM encrypted at rest) |
| Auth | Firebase Auth (JWT) |
| Real-time | WebSocket (SSE fallback) |
| Monitoring | Prometheus + Grafana + Sentry |
| Process Manager | PM2 (cluster mode) |
| Offline Transfer | BLE (flutter_reactive_ble) + Wi-Fi Direct (Sprint 4) |

---

## 2. Prerequisites

Install these tools before cloning the repository:

### Required

```bash
# Node.js 18+
node --version   # must be >= 18.0.0
npm --version    # must be >= 9.0.0

# Flutter 3.x
flutter --version   # must be >= 3.0.0
dart --version      # must be >= 3.0.0

# Python 3.10+
python --version   # or python3 --version

# MySQL 8.0 client
mysql --version

# Git
git --version
```

### Recommended

```bash
# PM2 (Node.js process manager)
npm install -g pm2

# Docker + Docker Compose (for observability stack)
docker --version
docker compose version  # v2+

# Playwright (E2E testing)
npx playwright install  # run after npm install

# Firebase CLI (deployment)
npm install -g firebase-tools
```

### IDE Setup

- **Flutter**: Use VS Code with the Flutter/Dart extension, or Android Studio
- **Node.js**: VS Code with Prettier + ESLint extensions
- **Python**: VS Code with Pylance + Black formatter

---

## 3. Repository Setup

```bash
# Clone the repository
git clone https://github.com/your-org/airisdrop.git
cd airisdrop

# Install Node.js dependencies
npm install

# Install Python dependencies
pip install -r requirements.txt

# Install Flutter dependencies
flutter pub get

# Install Playwright browsers (for E2E tests)
npx playwright install --with-deps
```

---

## 4. Environment Configuration

Copy the example environment file and fill in your credentials:

```bash
cp .env.example .env
```

Then edit `.env` with your values:

```env
# ── Database ───────────────────────────────────────────────────────────
DB_HOST=localhost
DB_PORT=3306
DB_NAME=airisdrop
DB_USER=root
DB_PASSWORD=your_local_mysql_password
DB_POOL_MAX=15
DB_POOL_MIN=2

# ── AWS S3 (for file storage) ──────────────────────────────────────────
AWS_ACCESS_KEY_ID=AKIA...
AWS_SECRET_ACCESS_KEY=...
AWS_REGION=us-east-1
S3_BUCKET_NAME=airisdrop-encrypted-payloads

# ── Firebase Admin ─────────────────────────────────────────────────────
FIREBASE_PROJECT_ID=your-firebase-project
GOOGLE_APPLICATION_CREDENTIALS=./serviceAccountKey.json

# ── Security ───────────────────────────────────────────────────────────
JWT_SECRET=<generate with: openssl rand -hex 32>
ENCRYPTION_MASTER_KEY=<generate with: openssl rand -hex 32>

# ── Observability ──────────────────────────────────────────────────────
SENTRY_DSN=https://...@o123456.ingest.sentry.io/123456
METRICS_TOKEN=<generate with: openssl rand -hex 16>

# ── Server ─────────────────────────────────────────────────────────────
PORT=5000
CORS_ORIGIN=http://localhost:3000
NODE_ENV=development
```

> **⚠️ IMPORTANT:** Never commit `.env` to git. It is in `.gitignore`. Ask the team lead for production credentials via 1Password.

---

## 5. Backend (Node.js) — Local Dev

```bash
# Start in development mode (auto-reload on file changes)
npm run dev

# Or start with PM2 in staging mode
pm2 start ecosystem.config.js --env staging
pm2 logs airisdrop-backend

# Health check
curl http://localhost:5000/health
# Expected: { "status": "ok", "db": "ok", ... }

# Prometheus metrics
curl -H "Authorization: Bearer $METRICS_TOKEN" http://localhost:5000/metrics
```

### Key Files

| File | Purpose |
|------|---------|
| `server/server.js` | Express app entrypoint |
| `server/metrics.js` | Prometheus gauges/counters/histograms |
| `server/sentry.js` | Sentry SDK initialization + helpers |
| `server/tracing.js` | OpenTelemetry OTLP tracing setup |
| `server/routes/` | API route handlers |
| `server/config/mysql.js` | MySQL pool configuration |
| `ecosystem.config.js` | PM2 process configuration |

---

## 6. Backend (Python/Django) — Local Dev

```bash
# Start the Python backend (storage processing layer)
cd backend
python main.py

# Or with gunicorn for production-like environment
gunicorn backend.main:app --workers 4 --bind 0.0.0.0:8000 --reload

# Health check
curl http://localhost:8000/health
```

---

## 7. Flutter Frontend — Local Dev

```bash
# Run on Chrome (web mode — primary development target)
flutter run -d chrome --dart-define=API_BASE_URL=http://localhost:5000

# Run on iOS simulator
flutter run -d "iPhone 15 Pro"

# Run on Android emulator
flutter run -d emulator-5554

# Run all Flutter unit tests
flutter test

# Analyze for linting issues
flutter analyze
```

### Key Files

| File | Purpose |
|------|---------|
| `lib/main.dart` | App entrypoint, error boundaries |
| `lib/screens/sender_screen.dart` | Sender gesture + file upload UI |
| `lib/screens/receiver_screen.dart` | Receiver QR / session polling |
| `lib/services/` | Business logic services |
| `lib/services/offline_transfer_service.dart` | BLE/Wi-Fi Direct abstraction (Sprint 4) |
| `web/index.html` | Web bootstrap + MediaPipe JS loader |

---

## 8. Database Setup (MySQL + Redis)

### MySQL

```bash
# Start MySQL locally (macOS with Homebrew)
brew services start mysql

# Windows (PowerShell)
Start-Service -Name MySQL80

# Create database + run schema
mysql -u root -p < schema.sql

# Verify tables created
mysql -u root -p airisdrop -e "SHOW TABLES;"
# Expected: encrypted_sessions, transfer_audit_log, users, ...
```

### Redis (for session/rate-limit caching)

```bash
# macOS
brew services start redis

# Windows: Use Docker
docker run -d -p 6379:6379 --name airisdrop-redis redis:7-alpine

# Test
redis-cli PING   # Expected: PONG
```

---

## 9. Observability Stack (Prometheus + Grafana + Sentry)

### Start the full observability stack with Docker Compose

```bash
# Start Prometheus + Grafana + Loki + Alertmanager
cd observability
docker compose -f docker-compose.grafana.yml up -d

# Verify
docker compose -f docker-compose.grafana.yml ps
```

### Access dashboards

| Service | URL | Default Credentials |
|---------|-----|---------------------|
| Grafana | http://localhost:3000 | admin / airisdrop-admin |
| Prometheus | http://localhost:9090 | — |
| Alertmanager | http://localhost:9093 | — |

### Import Grafana Dashboard

1. Open Grafana → Dashboards → Import
2. Upload `grafana/airisdrop_production_v2.json`
3. Select the **Prometheus** datasource
4. Click **Import**

### Sentry

1. Create a project at https://sentry.io
2. Copy the DSN and add to `.env` as `SENTRY_DSN`
3. Errors will automatically appear in your Sentry dashboard

### Prometheus Alert Rules

```bash
# Copy alert rules to Prometheus config directory
cp observability/prometheus_rules.yml /etc/prometheus/rules/airisdrop.yml

# Or in Docker Compose the rules are mounted automatically
# via docker-compose.grafana.yml volumes section
```

---

## 10. Running Tests

### Backend Unit Tests

```bash
# Node.js API tests
npm test

# Python tests
pytest tests/ -v
```

### Playwright E2E Tests

```bash
# All browsers (headed mode for debugging)
npx playwright test --headed

# Specific browser
npx playwright test --project=chromium
npx playwright test --project=firefox
npx playwright test --project=webkit   # Safari

# Beta edge-case suite (Module 2)
npx playwright test tests/beta_edge_cases.spec.ts

# Cross-browser audit
npx playwright test tests/strict_cross_browser_audit.spec.ts

# View HTML report
npx playwright show-report
```

### Flutter Tests

```bash
# Unit + widget tests
flutter test

# Integration tests (requires running device/emulator)
flutter test integration_test/
```

### Load Tests (k6)

```bash
# Run 100K VU load test
k6 run k6/100k_spatial_transfer.js --vus 1000 --duration 60s

# Chaos engineering
bash run-chaos-tests.sh
```

---

## 11. Deployment — Production

### Using PM2

```bash
# Full production deploy
pm2 start ecosystem.config.js --env production
pm2 save
pm2 startup   # configure system service for auto-start on reboot

# Zero-downtime rolling reload
pm2 reload ecosystem.config.js --env production

# Monitor
pm2 monit               # live CPU/memory dashboard
pm2 describe airisdrop-backend  # detailed process info
pm2 logs airisdrop-backend      # tail logs
```

### Using Docker

```bash
# Build production image
docker build -t airisdrop-backend:1.2.0 .

# Start full stack
docker compose up -d

# View logs
docker compose logs -f backend
```

### Firebase (Flutter Web)

```bash
# Build Flutter web
flutter build web --release --dart-define=API_BASE_URL=https://api.airisdrop.com

# Deploy to Firebase Hosting
firebase deploy --only hosting
```

---

## 12. Sprint 4 — Offline Transfer (BLE + Wi-Fi Direct)

See `SPRINT4_DEPENDENCIES.md` for the full setup guide.

### Quick Start

1. Add dependencies to `pubspec.yaml` (see `SPRINT4_DEPENDENCIES.md`)
2. Add permissions to `AndroidManifest.xml` and `ios/Runner/Info.plist`
3. Import and use the service:

```dart
import 'package:air_is_drop/services/offline_transfer_service.dart';

// Get best available transport
final discovery = await OfflineTransferService.getBestAvailable();

// Start discovering peers
final stream = discovery.discoverPeers(timeout: Duration(seconds: 30));
stream.listen((peers) {
  for (final peer in peers) {
    print('Found: ${peer.displayName} via ${peer.protocol.name}');
  }
});

// Connect to a peer
final session = await discovery.connectToPeer(peers.first);
print('Session started: ${session.sessionId}');
```

---

## 13. Architecture Quick Reference

```
┌─────────────────────────────────────────────────────────────────────┐
│                         CLIENT (Flutter/Web)                         │
│  MediaPipe Hands → FSM → Biometric Key → AES-GCM Encrypt → Upload  │
└───────────────────────────────┬─────────────────────────────────────┘
                                │ HTTPS + WebSocket
┌───────────────────────────────▼─────────────────────────────────────┐
│                    NODE.JS EXPRESS API (:5000)                       │
│  Routes: /api/stage, /api/session, /api/download, /api/cleanup      │
│  Middleware: JWT auth, rate-limit, Sentry tracing, metrics          │
└───────────┬───────────────────────────────────────────┬─────────────┘
            │ SQL                                       │ S3 API
┌───────────▼────────────┐              ┌──────────────▼──────────────┐
│   MySQL 8.0 (AWS RDS)  │              │   AWS S3 (encrypted blobs)  │
│  ephemeral_sessions 60s│              │  AES-GCM-256 ciphertext      │
└────────────────────────┘              └─────────────────────────────┘
            │
┌───────────▼────────────────────────────────────────────────────────┐
│                 OBSERVABILITY STACK                                  │
│  Prometheus (metrics) → Grafana (dashboards) → Alertmanager (pages)│
│  Sentry (exceptions) → PagerDuty (on-call escalation)              │
└────────────────────────────────────────────────────────────────────┘
```

---

## 14. Common Issues & Troubleshooting

### `ECONNREFUSED` connecting to MySQL

```bash
# Check MySQL is running
mysql -u root -p -e "SELECT 1"

# Verify .env DB_HOST matches your MySQL bind address
grep DB_HOST .env
```

### Flutter `camera` package errors on Chrome

Chrome requires HTTPS for `getUserMedia`. For local dev, use:

```bash
flutter run -d chrome --web-browser-flag="--use-fake-ui-for-media-stream"
```

### PM2 crashes immediately

```bash
pm2 logs airisdrop-backend --err --lines 50
# Check for missing .env variables or port conflicts
```

### Prometheus can't scrape metrics

1. Verify `METRICS_TOKEN` in `.env` matches `metrics_token.txt` mounted to Prometheus
2. Check scrape target is reachable: `curl http://localhost:5000/metrics`

### BLE not discovering peers (Android)

1. Ensure `ACCESS_FINE_LOCATION` is granted (required for BLE scan on Android < 12)
2. For Android 12+: ensure `BLUETOOTH_SCAN` and `NEARBY_WIFI_DEVICES` are granted
3. Check device has BLE 4.0+ support: Settings → About Phone → Bluetooth

---

## 15. Team Contacts & Resources

| Resource | Link |
|---------|------|
| GitHub Repository | https://github.com/your-org/airisdrop |
| Grafana Production | http://grafana.airisdrop.com:3000 |
| Sentry Dashboard | https://sentry.io/organizations/airisdrop |
| PagerDuty | https://airisdrop.pagerduty.com |
| Architecture Wiki | https://github.com/your-org/airisdrop/wiki |
| Notion Roadmap | https://notion.so/airisdrop/roadmap |
| Slack Channel | #airisdrop-engineering |
| On-Call Runbooks | https://github.com/your-org/airisdrop/wiki/runbooks |

---

*Last updated: 2026-10-09 by AirIsDrop Platform Team*
