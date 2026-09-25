# AirIsDrop — Sprint & Delivery Tracker

## Milestone 1: Core System Architecture & Backend Migration (COMPLETED)
- [x] Migrate backend from Cloud Firestore to custom Express + MySQL pool.
- [x] Integrate Firebase Authentication (Email/Password) with server-side ID token verification.
- [x] Implement `users` table auto-sync with latitude/longitude coordinates on login.
- [x] Configure Nginx reverse proxy, PM2 process management, and Certbot SSL.

## Milestone 2: Ephemeral Spatial Hand-Grab Protocol (COMPLETED)
- [x] Hardened 21-Landmark MediaPipe state machine for Sender (Grab) and Receiver (Release).
- [x] 3D Haversine geofencing filter restricting discovery to $0 \le d \le 10$ meters.
- [x] Client-side AES payload encryption using 6-digit PIN SHA-256 derived keys.
- [x] Strict 2-attempt PIN edit limit guard on MySQL `encrypted_sessions` table.
- [x] Zero-heap 5 MB ArrayBuffer chunked IndexedDB storage engine (`LocalSQLService`).
- [x] Automatic 60-second session countdown and atomic disk/DB purging watchdog.

## Milestone 3: CI/CD, Documentation & Infrastructure Hardening (COMPLETED)
- [x] Dual-branch CI/CD GitHub Actions workflows (`deploy_main.yml` & `deploy_uat.yml`).
- [x] System documentation suite (`PRD.md`, `ARCHITECTURE.md`, `RULES.md`, `DESIGN.md`, `TASKS.md`, `MEMORY.md`).
- [x] Automated stress testing suite (`scripts/stress_test.js`) simulating 50 concurrent Senders & Receivers.
- [x] Log rotation hardening script (`scripts/setup_pm2_logrotate.sh`) for production VPS.
