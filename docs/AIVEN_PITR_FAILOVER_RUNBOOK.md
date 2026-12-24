# AirIsDrop — Aiven MySQL PITR, Backups & Failover Runbook (P2-A1)

## 1. Scope & Service Coordinates

- **Primary Database:** Aiven for MySQL (`defaultdb`)
- **Non-Secret Host/Port/User:** `mysql-310b6bad-airisdrop-0b35.g.aivencloud.com:16141` (`avnadmin`, `DB_NAME=defaultdb`, `DB_SSL=true`)
- **Backend Service:** Render `srv-dc6fr497lnhs73f1e7hg` (`https://airisdrop-1.onrender.com`)
- **TLS Verification:** Configured via [server/config/dbSsl.js](../server/config/dbSsl.js) using `DB_SSL_CA_PEM` or `DB_SSL_CA_PATH` and `DB_SSL_REJECT_UNAUTHORIZED=true`.

> **Security Rule:** Never store, echo, or commit `DB_PASSWORD`, `DB_SSL_CA_PEM` private keys, or connection strings with embedded credentials.

---

## 2. Recovery Objectives (RPO / RTO)

| Metric | Target | Mechanism |
|---|---|---|
| **RPO** (Recovery Point Objective) | `<= 5 minutes` (or `~0` with Aiven binary log PITR) | Continuous binary log shipping + automated daily full snapshots in Aiven |
| **RTO** (Recovery Time Objective) | `<= 20 minutes` | Aiven fork/PITR restore + Render `DB_HOST`/`DB_PORT` env update + smoke check |

---

## 3. Point-in-Time Recovery (PITR) & Backup Restore Procedure

1. **Identify Incident Timestamp (UTC):**
   - Inspect structured JSON logs (`logStructured` in [server/services/logger.js](../server/services/logger.js)) and `transfer_audit_history` to pinpoint the exact UTC timestamp immediately prior to accidental data loss or bad migration.
2. **Fork / Restore in Aiven Console:**
   - Open Aiven Console → **MySQL Service** → **Backups**.
   - Select **Restore / Fork service** → choose **Point-in-time recovery (PITR)** and enter the target UTC timestamp (or select the latest clean base backup).
   - Wait for the forked Aiven MySQL service to enter **RUNNING** state.
3. **Download & Configure CA Bundle (TLS):**
   - Download `ca.pem` from the restored Aiven service overview.
   - Set `DB_SSL_CA_PEM` (or `DB_SSL_CA_PATH`) and `DB_SSL_REJECT_UNAUTHORIZED=true` in Render Dashboard → `srv-dc6fr497lnhs73f1e7hg` → **Environment**.
4. **Cut Over Backend:**
   - Update `DB_HOST` and `DB_PORT` (and `DB_PASSWORD` if rotated) in Render Dashboard.
   - Trigger **Manual Deploy → Deploy latest commit** so `server.js` drains gracefully (`SIGTERM`) and initializes pools against the restored endpoint.

---

## 4. Read-Replica Promotion Notes

- [server/config/db.js](../server/config/db.js) supports `DB_REPLICA_HOST`, `DB_REPLICA_PORT`, `DB_REPLICA_USER`, and `DB_REPLICA_PASS` (falling back to the master pool when `DB_REPLICA_HOST` is unset).
- If promoting an Aiven standby/read-replica to primary:
  1. Promote the replica in Aiven Console and verify `SHOW MASTER STATUS;` / `read_only = OFF`.
  2. Update `DB_HOST` / `DB_PORT` in Render to the promoted primary.
  3. Clear or update `DB_REPLICA_HOST` so writes and reads do not route to a stale endpoint.

---

## 5. Post-Restore Smoke Verification

1. **Health & DB Connectivity:**
   - `GET https://airisdrop-1.onrender.com/api/health` → expect `HTTP 200` with `"status": "ok"` and database connectivity healthy.
2. **Schema & Core Table Sanity (via `mysql` CLI or read-only check without printing secrets):**
   - Verify presence of `users` (including `firebase_uid`), `hand_biometrics`, `p2p_sessions`, `encrypted_sessions`, `encrypted_file_links`, `transfer_downloads`, `payment_transactions`, and `transfer_audit_history`.
3. **End-to-End Functional Sanity:**
   - Verify manual login (`POST /api/auth/login`), biometric status (`GET /api/user/biometric-status`), and a staged transfer round-trip (`/api/v1/transfer/upload-staged` → `/grab` → `/ungrab` → `/download/:sessionId`).
