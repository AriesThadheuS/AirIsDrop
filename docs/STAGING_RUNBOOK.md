# AirIsDrop — Staging Environment Runbook

> Last updated: December 2026 | Branch: `main` → Render service `srv-db9m48om7kps73dtcb8g`

---

## Overview

AirIsDrop runs three runtime environments:

| Environment | Branch  | Render Service ID               | Firebase Hosting Target | Aiven DB        |
|-------------|---------|----------------------------------|-------------------------|-----------------|
| Development | local   | (n/a — `npm run dev`)            | emulator                | local MySQL     |
| Staging     | `main`  | `srv-db9m48om7kps73dtcb8g`       | `airisdrop` (default)   | Aiven `airisdrop` |
| Production  | `main`  | `srv-dc6fr497lnhs73f1e7hg`       | `airisdrop` (default)   | Aiven `airisdrop` |

Both Render services point at the same Aiven MySQL instance. Only the Node.js
runtime (port, env vars, memory) differs.

---

## 1. Setting up a local dev environment

```bash
# Clone & install
git clone https://github.com/AriesThadheuS/AirIsDrop.git
cd AirIsDrop
npm install          # root (server)
cd server && npm install

# Copy env template
cp server/.env.example .env
# Fill in DB_*, FIREBASE_*, JWT_SECRET, TURN_* values

# Run database schema (requires DB env vars set)
npm run db:setup

# Start server
npm run dev          # nodemon on port 3000
```

---

## 2. Deploying to Staging (Render)

### 2a. Automatic deploy (CI)

Every push to `main` triggers `.github/workflows/deploy-main.yml`, which
calls the Render deploy-hook for **both** service IDs. No manual action
is needed if the workflow succeeds.

### 2b. Manual deploy via Render Dashboard

1. Go to [Render Dashboard](https://dashboard.render.com) → **Services**.
2. Select `airisdrop-api` (service ID `srv-db9m48om7kps73dtcb8g`).
3. Click **Manual Deploy → Deploy latest commit**.
4. Wait for the deploy log to show `Server running on port 3000` (≈60–90 s).
5. Verify: `curl https://<render-host>/health` → `{"status":"ok"}`.

### 2c. Environment variables on Render

Set all variables in **Dashboard → Service → Environment** (never commit
secrets to the repo):

| Key                   | Required | Notes                                    |
|-----------------------|----------|------------------------------------------|
| `DB_HOST`             | ✅        | Aiven host (e.g. `mysql-xxx.aivencloud.com`) |
| `DB_PORT`             | ✅        | Usually `22025`                          |
| `DB_NAME`             | ✅        | `airisdrop`                              |
| `DB_USER`             | ✅        | Aiven username                           |
| `DB_PASSWORD`         | ✅        | Aiven password                           |
| `DB_SSL`              | ✅        | `true`                                   |
| `JWT_SECRET`          | ✅        | 64-char random hex                       |
| `FIREBASE_PROJECT_ID` | ✅        | Firebase project ID                      |
| `FIREBASE_CLIENT_EMAIL` | ✅     | Firebase Admin SDK service account email |
| `FIREBASE_PRIVATE_KEY`| ✅        | Firebase Admin SDK private key (PEM)     |
| `TURN_SERVER`         | ⚠️        | coturn host — required for WebRTC relay  |
| `TURN_STATIC_SECRET`  | ⚠️        | coturn static-auth-secret                |
| `REDIS_URL`           | optional | Falls back to in-process store if unset  |
| `MAX_STAGED_BYTES`    | optional | Default `268435456` (256 MB)             |
| `NODE_ENV`            | ✅        | `production`                             |

> **TURN_SERVER / TURN_STATIC_SECRET** — if unset, WebRTC falls back to STUN
> only (direct P2P). Relay transfers across symmetric NATs will silently fail.
> Set these before any public demo.

---

## 3. Running the database schema

```bash
# Against Aiven staging (needs DB_* env vars in shell)
mysql -h $DB_HOST -P $DB_PORT -u $DB_USER -p$DB_PASSWORD \
      --ssl-mode=REQUIRED $DB_NAME < sql/setup_canonical.sql
```

The schema is fully idempotent (`CREATE TABLE IF NOT EXISTS`, `ALTER TABLE`
guarded by `INFORMATION_SCHEMA` checks in the server IIFE).

---

## 4. Firebase Hosting deploy

```bash
# Deploy only the public/ frontend (static hosting)
firebase deploy --only hosting

# Full deploy (hosting + functions if any)
firebase deploy
```

The `.firebaserc` default project is `airisdrop`. To deploy to a separate
staging project, run `firebase use <staging-project-id>` first.

---

## 5. Verifying a deploy

```bash
# 1. Health check
curl https://<render-host>/health

# 2. Auth smoke-test (replace with a valid JWT)
curl -H "Authorization: Bearer <token>" \
     https://<render-host>/api/v1/transfer/staging-sessions

# 3. TURN credentials check
curl -H "Authorization: Bearer <token>" \
     https://<render-host>/api/v1/p2p/turn-credentials

# 4. Frontend live check
open https://airisdrop.web.app/sender.html
```

---

## 6. Rolling back

Render keeps the last 5 builds. To roll back:

1. Render Dashboard → Service → **Deploys** tab.
2. Click the target deploy → **Rollback to this deploy**.

For the frontend, `firebase hosting:clone <source-channel> <target-channel>`
or re-deploy from a known-good commit.

---

## 7. Plan limits (reference)

| Tier       | Max file size | Transfers/month | Encryption          |
|------------|--------------|-----------------|---------------------|
| FREE       | 100 MB       | 5               | Standard            |
| PRO        | 5 GB         | 100             | AES-256-GCM         |
| ENTERPRISE | 50 GB        | Unlimited       | Post-Quantum         |

Limits are enforced server-side in `server/routes/transferRoutes.js`
(`PLAN_LIMITS` constant). The frontend shows a plan-upgrade modal on 402/413.

---

## 8. Known caveats / TODOs

- The in-memory staging store (`_stagingStore`) does **not** persist across
  Render restarts. Files staged immediately before a deploy restart will be
  lost. Migrate to GCS/S3 presigned-URL uploads for durability.
- `REDIS_URL` is optional but strongly recommended for production to share
  idempotency keys and session state across future multi-instance deploys.
- Both Render service IDs (`srv-db9m48om7kps73dtcb8g` and
  `srv-dc6fr497lnhs73f1e7hg`) currently share the same codebase and DB.
  Proper environment isolation (separate DB, separate env vars) is a
  pre-launch task.
