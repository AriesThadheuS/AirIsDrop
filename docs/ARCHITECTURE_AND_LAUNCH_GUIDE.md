# AirIsDrop — Architecture & Launch Guide

> **Version:** V10 (Post-Audit, Production-Hardened)  
> **Status:** ✅ PRODUCTION APPROVED (Omega verdict, 84%, 67/80)  
> **Live URL:** https://airisdrop.web.app  
> **Git branch:** `main`

---

## 1. What Is AirIsDrop?

A spatial file-transfer web app: users perform **hand gestures** (open palm → closed fist "grab") in front of a camera to initiate **peer-to-peer AES-256-GCM encrypted** file transfers between nearby devices, discovered via **18–22 kHz ultrasonic acoustic beacons**. Files are wrapped in a floating capsule visual and transferred in a **60-second ephemeral session**. Pro/Enterprise tiers are monetised via Razorpay UPI and Stripe.

---

## 2. Repository Layout

```
AirIsDrop/
├── server/            # Node.js 18 + Express 4 backend
│   ├── routes/        # 11 route files (auth, transfer, payment, biometric, p2p, …)
│   ├── middleware/    # 12 middleware files (verifyToken, rateLimiter, …)
│   ├── config/        # db.js (unified pool), mysql.js (bridge), firebaseAdmin.js
│   ├── utils/         # hand-normalization.js, session-expiry-manager.js
│   ├── services/      # tokenBlacklist.js (JWT revocation)
│   └── security-audit-test.js  # 11-test security regression suite
├── public/            # Vanilla JS + Tailwind CSS web SPA (57 deployed files)
│   ├── js/            # 22 active JS modules
│   └── *.html         # 10 HTML pages
├── sql/
│   └── setup_canonical.sql   # ← SINGLE-COMMAND DATABASE SETUP
├── backend/           # Python FastAPI (hand landmark feature extraction)
├── client/            # Flutter/Dart source (compiles to web/)
├── k8s/               # Kubernetes manifests (HPA, ProxySQL, Ingress TLS)
├── .github/workflows/ # 14 CI/CD pipelines
└── docs/
    ├── audits/        # All audit, verdict, and delivery reports (69 files)
    └── ARCHITECTURE_AND_LAUNCH_GUIDE.md  ← THIS FILE
```

---

## 3. Database Setup (Single Command)

```bash
# First time / fresh environment:
npm run db:setup:local

# Or manually with credentials:
mysql -h 127.0.0.1 -u airisdrop_app -p airisdrop < sql/setup_canonical.sql
```

`sql/setup_canonical.sql` creates all 11 tables idempotently (`CREATE TABLE IF NOT EXISTS`):
`users`, `encrypted_sessions`, `p2p_sessions`, `hand_registration_sessions`, `user_hand_biometrics`, `payment_transactions`, `transfer_audit_history`, `audit_logs`, `transfer_logs`, `hand_biometric_verification_log`, `transfer_verification_pairs`

---

## 4. Required `.env` Keys (server/.env)

| Key | Purpose | Example |
|-----|---------|---------|
| `PORT` | Express server port | `3000` |
| `DB_HOST` | MySQL host | `127.0.0.1` |
| `DB_PORT` | MySQL port | `3306` |
| `DB_USER` | MySQL user | `airisdrop_app` |
| `DB_PASSWORD` | MySQL password | *(set securely)* |
| `DB_NAME` | Database name | `airisdrop` |
| `JWT_SECRET` | JWT signing secret (≥32 chars) | *(random hex)* |
| `JWT_EXPIRES` | Access token TTL | `1h` |
| `JWT_REFRESH_SECRET` | Refresh token secret | *(random hex)* |
| `NODE_ENV` | Environment | `production` |
| `CORS_ORIGIN` | Allowed CORS origins | `https://airisdrop.web.app` |
| `RAZORPAY_LIVE_KEY` | Razorpay API key | *(from dashboard)* |
| `RAZORPAY_LIVE_KEY_SECRET` | Razorpay secret | *(required for payments)* |
| `STRIPE_LIVE_KEY` | Stripe secret key | *(sk_live_...)* |
| `STRIPE_LIVE_KEY_SECRET` | Stripe webhook secret | *(whsec_...)* |
| `PAYMENT_WEBHOOK_SECRET` | Generic webhook HMAC | *(random hex)* |
| `REDIS_HOST` | Redis host (optional) | `localhost` |
| `PYTHON_BACKEND_URL` | Vision service URL | `http://127.0.0.1:8001` |

---

## 5. Local Development

```bash
# 1. Install dependencies
npm install

# 2. Set up database
npm run db:setup:local

# 3. Start backend (development mode, rate-limit bypass for localhost)
npm start
# or:
node --watch server.js

# 4. Run security tests
node server/security-audit-test.js

# 5. Frontend — served from /public by Express on port 3000
# Open http://localhost:3000/landingpage.html
```

---

## 6. Production Deployment

```bash
# Firebase Hosting (frontend)
firebase deploy --only hosting --project airdrop-e819e

# Backend via PM2
npm run pm2:start

# Kubernetes (production cluster)
kubectl apply -f k8s/
```

---

## 7. Architecture Diagram

```
Browser (public/*.html)
  ├── Vanilla JS + Tailwind CSS
  ├── MediaPipe Hands (21-point landmarks)
  ├── Web Audio API (18–22 kHz ultrasonic)
  └── WebRTC (p2p-encrypted.js + signaling-init.js)
        │
        ▼ HTTPS / WSS
Node.js Express (server.js)
  ├── Auth: Firebase Admin SDK + bcrypt JWT (verifyToken.js)
  ├── Rate Limiting: Redis-backed (rateLimiter.js, 5/15min auth)
  ├── Transfer: 60s ephemeral sessions (session-expiry-manager.js)
  ├── Payments: Razorpay UPI + Stripe (paymentRoutes.js)
  ├── Biometrics: Python circuit breaker → local fallback (biometricRoutes.js)
  └── Socket.io: WebRTC ICE signaling (socketSignaling.js)
        │
        ├── MySQL 8 (via config/db.js, 200-connection pool)
        ├── Redis (token blacklist + rate limiting, in-memory fallback)
        └── Python FastAPI (hand-normalization, 1500ms timeout + CB)
```

---

## 8. Security Test Suite

```bash
node server/security-audit-test.js
# Expected: 11/11 PASS, exit 0
```

Covers: auth bypass, forged JWT, transfer IDOR, payment forgery, SQL injection, XSS, CORS, security headers, rate limiting.

---

## 9. Key Commits & Audit Trail

All audit reports are archived in `docs/audits/`. Key milestones:

| Commit | Change |
|--------|--------|
| `62fb940d` | V9: 76 security vulnerabilities remediated |
| `d80a16ac` | V10: P0+HP defect fixes (Stripe, dual pool, biometric, schema) |
| `96825a2e` | Frontend: 11 orphan script refs removed, hamburger nav |
| `920c2813` | Frontend: CSP-safe hamburger toggle |
| `b4c80f3f` | Backend UAT: 3 P1 runtime bugs (array email, Redis hang, MySQL 5.x) |
