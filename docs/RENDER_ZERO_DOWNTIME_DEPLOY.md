# AirIsDrop — Zero-Downtime Render Deploy & Rollback Guide (P2-A5)

## 1. Pre-Deploy Gates

Before deploying `main` to Render (`srv-db9m48om7kps73dtcb8g` / `https://airisdrop-1.onrender.com`):

1. **Syntax & Security Suites:**
   - `node --check server/server.js ...` → `0` errors
   - `node server/tests/p0_a_hardening.test.cjs` → all passing
   - `node server/tests/p1_a_reliability.test.cjs` → all passing
   - `npm run test:qa` → all passing
   - `node server/tests/deadfall_adversarial_audit.test.cjs` → `CULPRIT : 0`
   - `node server/tests/pin_edit_guard.test.cjs`, `transfer_gaps.test.cjs`, `pipeline_integration.test.cjs` → all passing
2. **Environment Readiness (Render Dashboard → `srv-db9m48om7kps73dtcb8g` → Environment):**
   - Verify non-secret DB coordinates (`DB_HOST`, `DB_PORT`, `DB_USER`, `DB_NAME`, `DB_SSL=true`) and `DB_PASSWORD`.
   - For strict TLS verification ([server/config/dbSsl.js](../server/config/dbSsl.js)): ensure `DB_SSL_CA_PEM` or `DB_SSL_CA_PATH` is set (and `DB_SSL_REJECT_UNAUTHORIZED=true`).
   - Verify `FIREBASE_SERVICE_ACCOUNT_BASE64`, `JWT_SECRET`, `JWT_REFRESH_SECRET`, and `PAYMENT_WEBHOOK_SECRET` are set.
   - For Admin Audit Console: set `ADMIN_PORTAL_EMAIL`, `ADMIN_PORTAL_PASSWORD_HASH` (e.g., `sha256:<hex>` or bcrypt hash), and optional `ADMIN_DEBUG_TOKEN`.
   - **Startup Migrations:** Legacy migration scripts are deferred by default (`RUN_STARTUP_MIGRATIONS` unset/false) so `httpServer.listen()` binds immediately without 30s timeouts.
   - **Single-Instance Fallbacks (Render Free Tier):**
     - `REDIS_HOST` unset / `REDIS_ENABLED=false`: Socket.IO signaling and rate limiters run safely in single-instance / in-memory mode.
     - `STAGING_S3_BUCKET` / `STAGING_GCS_BUCKET` unset: `stagingAdapter` uses in-memory storage (with DB fallback in `encrypted_file_links` for staged links).
     - `RAZORPAY_LIVE_KEY_SECRET` / `STRIPE_LIVE_KEY_SECRET` unset: payment checkout keys remain optional in dev/free mode.

---

## 2. Health-Check Readiness & Graceful Drain Timing

- **Health Endpoint:** `GET /api/health` (configured as `healthCheckPath` in [render.yaml](../render.yaml)).
- **Graceful Shutdown (`SIGTERM` / `SIGINT`):**
  - Implemented in `gracefulShutdown()` inside [server/server.js](../server/server.js):
    1. Sets single-flight `isShuttingDown = true`.
    2. Calls `stopSessionCleanup()` and `defaultWebhookQueue.stop()`.
    3. Calls `_signalingShutdown()` to close Socket.IO cleanly.
    4. Calls `httpServer.close()` to drain in-flight HTTP requests.
    5. Calls `pool.end()` to close MySQL connections cleanly.
    6. Enforces a **12-second** forced exit timeout (`setTimeout(..., 12000)`), safely inside Render's 30-second `SIGTERM` grace window.

---

## 3. Coordinated Deploy & Rollback Procedure

### Standard Deploy
1. Push verified changes to `origin main`.
2. If `public/` changed, run `firebase deploy --only hosting` (`https://airisdrop.web.app`).
3. If `server/` changed, trigger **Manual Deploy → Deploy latest commit** on Render (`srv-db9m48om7kps73dtcb8g`), or rely on `autoDeploy: true`.
4. Confirm `GET https://airisdrop-1.onrender.com/api/health` returns `HTTP 200` and `status: "ok"`.

### Rollback
1. **Backend Rollback (Render):**
   - Open Render Dashboard → `srv-db9m48om7kps73dtcb8g` → **Events / Deploys**.
   - Click **Rollback to this deploy** on the last known-good commit.
   - Verify `GET /api/health` returns `200` and check structured JSON logs (`logStructured`) for startup errors.
2. **Frontend Rollback (Firebase Hosting, if `public/` was deployed):**
   - Open Firebase Console → **Hosting** → **Release history** → **Rollback** to the previous release, or checkout the prior tag/commit and run `firebase deploy --only hosting`.

---

## 4. Post-Deploy 24-Hour Alert Thresholds

| Signal | Warning Threshold | Critical Threshold | Action |
|---|---|---|---|
| `GET /api/health` | 1 non-200 probe | 2+ consecutive non-200 probes | Check Render logs / DB connectivity; rollback if deploy-induced |
| HTTP `5xx` Rate | `> 1%` over 5 min | `> 5%` over 5 min | Inspect `express_error_boundary` JSON logs by `requestId` |
| `unhandledRejection` / `uncaughtException` | Any occurrence | `>= 2` restarts in 15 min | Inspect `FATAL` JSON log entry; rollback offending commit |
| `WEBHOOK_DLQ` Events | `>= 1` event | `>= 5` events in 1 hour | Check Aiven DB latency and `payment_transactions` idempotency state |
| DB Pool Acquire Timeouts | `> 10` / 5 min | Sustained `2000ms` timeouts | Check Aiven CPU/connections (`max_pool=200`) |
