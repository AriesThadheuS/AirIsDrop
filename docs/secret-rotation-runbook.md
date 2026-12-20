# AirIsDrop — Secret Rotation & Alerting Runbook

> No secret values appear in this document.
> All steps reference Render dashboard, Firebase Console, and Aiven Console by UI path only.

---

## 1. Rotation Triggers

Rotate a secret immediately when any of the following occur:

| Event | Secrets to rotate |
|---|---|
| Team member offboarding | All secrets that person had access to |
| Suspected credential leak (repo, log, Slack) | The specific leaked secret + any derived tokens |
| Firebase service account key download by unknown principal | `FIREBASE_SERVICE_ACCOUNT_BASE64` |
| Render dashboard access by unauthorised party | `JWT_SECRET`, `JWT_REFRESH_SECRET`, `DB_PASSWORD`, `RENDER_API_KEY` |
| Aiven `avnadmin` password exposed | `DB_PASSWORD` |
| Quarterly scheduled rotation | `JWT_SECRET`, `JWT_REFRESH_SECRET` |
| Annual scheduled rotation | `FIREBASE_SERVICE_ACCOUNT_BASE64`, `DB_PASSWORD` |

---

## 2. Rotation Procedures

### 2.1 `FIREBASE_SERVICE_ACCOUNT_BASE64`

**What it is:** base64-encoded Firebase service account JSON. Used by `server/config/firebaseAdmin.js` to verify Firebase ID tokens. Without it the server enters DEGRADED mode — all Firebase-auth users cannot authenticate.

**Zero-downtime procedure:**

1. Firebase Console → Project Settings → Service Accounts → **Generate new private key** → download `serviceAccountKey.json`
2. Encode locally (never on a shared machine):
   - PowerShell: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("serviceAccountKey.json")) | Set-Clipboard`
   - bash: `base64 -w0 serviceAccountKey.json | xclip`
3. Render Dashboard → Service `srv-db9m48om7kps73dtcb8g` → Environment → find `FIREBASE_SERVICE_ACCOUNT_BASE64` → edit → paste new value → **Save Changes**
4. Render will auto-deploy with the new value. Watch deploy logs for `✅ Firebase Admin SDK ready`.
5. Verify: `GET https://airisdrop-1.onrender.com/api/health` returns `200` with no DEGRADED warning.
6. Revoke the old key: Firebase Console → Service Accounts → find the old key by creation date → **Delete**.
7. Shred the downloaded JSON: `shred -u serviceAccountKey.json` (Linux) or manually overwrite and delete.

**Rollback:** if the new key fails, the old key is still valid until revoked. Re-enter its base64 in Render and redeploy. Revoke the broken new key.

---

### 2.2 `JWT_SECRET` and `JWT_REFRESH_SECRET`

**What they are:** HMAC-SHA256 signing keys for access tokens (15 min TTL) and refresh tokens (7 day TTL). Rotating them immediately invalidates all active sessions — all logged-in users will be force-logged-out on their next request.

**Procedure:**

1. Generate new secrets locally (never committed):
   - `node -e "process.stdout.write(require('crypto').randomBytes(64).toString('hex'))"`
   - Run twice — once for `JWT_SECRET`, once for `JWT_REFRESH_SECRET`.
2. Render Dashboard → Environment → update both variables simultaneously → **Save Changes**.
3. Render redeploys. All existing JWTs are immediately invalid (old secret → verification fails → 401).
4. Users see the auth-loop recovery banner (`auth.js`) and are redirected to `/login`.
5. Post-rotation: monitor Render logs for `401 UNAUTHORIZED` spike (expected for ~5 min as users re-login). Spike should drop to baseline within 10 min.

**Scheduled cadence:** quarterly.

**Note:** `render.yaml` uses `generateValue: true` for both secrets — Render will auto-rotate on a fresh Blueprint apply if the variables are deleted first.

---

### 2.3 `DB_PASSWORD` (Aiven `avnadmin`)

**What it is:** password for the `avnadmin` MySQL user connecting to Aiven `defaultdb`.

**Procedure:**

1. Aiven Console → Service `airisdrop-mysql` (or equivalent) → Users → `avnadmin` → **Reset password**.
2. Copy the new password (Aiven shows it once).
3. Render Dashboard → Environment → `DB_PASSWORD` → edit → paste new password → **Save Changes**.
4. Render redeploys. Watch logs for `[DB] MySQL pool connected`. The old password is immediately revoked by Aiven on reset.
5. Verify: `GET /api/health` → `"db":"connected as avnadmin"`.

**Do not** store the new password anywhere except the Render dashboard.

---

### 2.4 `RENDER_API_KEY`

**What it is:** used by any CI/CD scripts that call the Render API (e.g., manual deploy triggers). Not used by the running application.

**Procedure:**

1. Render Dashboard → Account Settings → API Keys → **Revoke** old key → **Create new key**.
2. Update any CI secrets (GitHub Actions → Repository Settings → Secrets → `RENDER_API_KEY`).
3. If `scripts/connect-aiven-and-deploy.ps1` or similar scripts reference it locally, update `.env` on the developer machine (never commit).

---

### 2.5 Aiven SSL CA Certificate (`DB_SSL_CA`)

The Aiven CA certificate (`ca.pem`) is a **public** certificate — not a secret. It does not need rotation unless Aiven rotates their CA (rare; announced in advance). If `DB_SSL_CA_PATH` is set in `server/.env`, update the file when Aiven announces a CA rotation.

---

## 3. Alerting Anchors

### 3.1 Render Service Alerts

Configure in Render Dashboard → Service → Notifications:

| Alert | Condition | Action |
|---|---|---|
| Deploy failed | Any deploy exits non-zero | Page on-call; check logs for missing env var |
| Health check failed | `/api/health` returns non-200 for 2+ consecutive checks | Page on-call; check DB connection |
| Memory > 450 MB | RSS exceeds Render free-tier limit | Scale up or restart |

### 3.2 Application-Level Log Alerts

Search Render logs (or forward to Datadog/Sentry) for these strings:

| Log string | Severity | Meaning |
|---|---|---|
| `[SECURITY] FIREBASE_SERVICE_ACCOUNT_BASE64 not set` | CRITICAL | Firebase Admin SDK absent → DEGRADED auth |
| `[SECURITY] Server will start but auth is in DEGRADED mode` | CRITICAL | Same as above |
| `[DB] Connection error` | HIGH | MySQL pool cannot connect |
| `[RateLimiter] Redis init failed` | MEDIUM | Falling back to in-memory — rate limits not shared |
| `[SocketIO/Redis] Publisher error` | MEDIUM | Socket.io in single-instance mode |
| `PIN_EDIT_LIMIT_EXCEEDED` | LOW | Expected; monitor for spikes (brute-force attempt) |
| `WRONG_USER_HAND` | LOW | Expected; monitor for spikes (biometric replay attempt) |
| `DANGEROUS_FILE_TYPE blocked` | LOW | Expected; monitor for spikes (upload abuse attempt) |

### 3.3 Firebase Console Alerts

Firebase Console → Project → Usage and Billing → Set budget alert at 80% of monthly quota.
Firebase Console → Authentication → Usage → monitor sign-in spikes (possible credential stuffing).

### 3.4 Aiven Console Alerts

Aiven Console → Service → Metrics → enable alerts for:
- Connections > 80% of `max_connections`
- Replication lag (if read replicas are added)
- Disk usage > 70%

---

## 4. Secret Inventory (presence only — no values)

| Secret | Location | `render.yaml` entry | Rotation cadence |
|---|---|---|---|
| `FIREBASE_SERVICE_ACCOUNT_BASE64` | Render dashboard | `sync: false` | Annual / on breach |
| `JWT_SECRET` | Render dashboard | `generateValue: true` | Quarterly |
| `JWT_REFRESH_SECRET` | Render dashboard | `generateValue: true` | Quarterly |
| `DB_PASSWORD` | Render dashboard | `sync: false` | Annual / on breach |
| `RENDER_API_KEY` | Render dashboard + CI secrets | Not in `render.yaml` | On breach / offboarding |
| `PAYMENT_WEBHOOK_SECRET` | Render dashboard | `sync: false` | On breach / Stripe rotation |

All other `render.yaml` entries are non-secret connection coordinates (host, port, DB name) — safe to commit.
