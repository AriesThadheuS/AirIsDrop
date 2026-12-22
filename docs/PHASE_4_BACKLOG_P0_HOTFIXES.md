# Phase 4 — P0 Hotfixes (1–2 h, Must-Do Before Next Feature Release)

**Timeline:** This week (immediately after Render redeploy stable 24 h)  
**Effort:** 1–2 h total (5 fixes)  
**Deadfall Impact:** No new CULPRITS; fixes are defensive + hygiene  
**Blocking:** Yes — before merging any new features

---

## P0-A1: Constant-Time Super-User Token Comparison

**File:** `server/middleware/authMiddleware.js`  
**Risk:** Timing attack on admin bypass; leaks token byte patterns

### Finding

Currently (if super-user auth exists):
```javascript
// NON-CONSTANT-TIME (vulnerable)
if (req.headers['x-admin-token'] === process.env.ADMIN_DEBUG_TOKEN) {
  req.user.isSuperUser = true;
}
```

### Fix

```javascript
// CONSTANT-TIME
const crypto = require('crypto');
const adminToken = req.headers['x-admin-token'];
const expectedToken = process.env.ADMIN_DEBUG_TOKEN;

if (adminToken && expectedToken && crypto.timingSafeEqual(
  Buffer.from(adminToken),
  Buffer.from(expectedToken)
)) {
  req.user.isSuperUser = true;
}
```

### Verification

```bash
# No syntax errors
node --check server/middleware/authMiddleware.js

# Test: super-user still works
npm run test:qa  # 31/31 passing (should not change)
```

**Effort:** 10 min | **Blocking:** Yes

---

## P0-A2: Constant-Time Webhook Signature Validation

**File:** `server/routes/paymentRoutes.js` (line ~550)  
**Risk:** Timing attack on webhook signature; allows forged payment events

### Finding

Currently:
```javascript
// NON-CONSTANT-TIME (vulnerable)
const computedSig = crypto.createHmac('sha256', webhookSecret)
  .update(JSON.stringify(payload))
  .digest('hex');

if (computedSig === req.headers['x-razorpay-signature']) {
  // process payment
}
```

### Fix

```javascript
const crypto = require('crypto');

const computedSig = crypto.createHmac('sha256', webhookSecret)
  .update(JSON.stringify(payload))
  .digest('hex');

const receivedSig = req.headers['x-razorpay-signature'] || '';

try {
  if (crypto.timingSafeEqual(
    Buffer.from(computedSig),
    Buffer.from(receivedSig)
  )) {
    // process payment
  } else {
    return res.status(403).json({ error: 'Invalid signature' });
  }
} catch (e) {
  // timingSafeEqual throws if lengths differ
  return res.status(403).json({ error: 'Invalid signature' });
}
```

### Verification

```bash
node --check server/routes/paymentRoutes.js
npm run test:qa  # Must still pass
```

**Effort:** 15 min | **Blocking:** Yes

---

## P0-A3: Global Unhandled Rejection Handler

**File:** `server/server.js` (before routes, line ~50)  
**Risk:** Silent async failures in payment/biometric flows; orphaned promises

### Finding

Currently:
- No `process.on('unhandledRejection', ...)`
- Unhandled async errors crash silently or hang

### Fix

Add at the **top of** `server/server.js` (after requires, before middleware):

```javascript
// ── PROCESS ERROR HANDLERS ──────────────────────────────────────────
// Catch unhandled promise rejections (async errors not in try/catch)
process.on('unhandledRejection', (reason, promise) => {
  console.error('[FATAL] Unhandled Promise Rejection:', {
    reason,
    promise,
    timestamp: new Date().toISOString(),
  });
  // Log to external service if available (Sentry, etc.)
  process.exit(1); // Fail fast so Render restarts container
});

// Catch uncaught synchronous exceptions
process.on('uncaughtException', (error) => {
  console.error('[FATAL] Uncaught Exception:', {
    message: error.message,
    stack: error.stack,
    timestamp: new Date().toISOString(),
  });
  process.exit(1);
});

// ── REST OF STARTUP ─────────────────────────────────────────────────
```

### Verification

```bash
node --check server/server.js

# Test: add a deliberate unhandled rejection, verify exit
# (Optional: add test to deadfall suite)
npm run test:qa  # Must still pass
```

**Effort:** 20 min | **Blocking:** Yes

---

## P0-A4: Graceful Shutdown (SIGTERM/SIGINT Handler)

**File:** `server/server.js` (after httpServer creation, line ~80)  
**Risk:** Orphaned requests during Render redeploys; partial writes; data loss

### Finding

Currently:
- No `process.on('SIGTERM', ...)`
- No connection draining on shutdown
- Render sends SIGTERM → container killed immediately

### Fix

Add after the `httpServer.listen(...)` call in `server/server.js`:

```javascript
// ── GRACEFUL SHUTDOWN ──────────────────────────────────────────────
const DRAIN_TIMEOUT_MS = 30000; // 30 seconds to drain

process.on('SIGTERM', async () => {
  console.log('[SIGTERM] Received; starting graceful shutdown...');

  // 1. Stop accepting new connections
  httpServer.close(() => {
    console.log('[SIGTERM] HTTP server closed; no new requests accepted');
  });

  // 2. Drain existing connections (allow in-flight requests to finish)
  const drainTimer = setTimeout(() => {
    console.warn('[SIGTERM] Drain timeout (30s); force exiting');
    process.exit(1);
  }, DRAIN_TIMEOUT_MS);

  // 3. Close database pools
  if (typeof db?.endPool === 'function') {
    try {
      await db.endPool();
      console.log('[SIGTERM] Database pool closed');
    } catch (e) {
      console.warn('[SIGTERM] Error closing DB pool:', e.message);
    }
  }

  clearTimeout(drainTimer);
  console.log('[SIGTERM] Graceful shutdown complete');
  process.exit(0);
});

process.on('SIGINT', () => {
  console.log('[SIGINT] Received; terminating');
  process.exit(0);
});
```

### Verification

```bash
node --check server/server.js

# Manual test: start server, send SIGTERM, verify drain
# npm run dev &
# PID=$!
# sleep 2 && kill -TERM $PID
# (should see "[SIGTERM]" logs and exit cleanly)

npm run test:qa
```

**Effort:** 30 min | **Blocking:** Yes

---

## P0-A5: CSP Header Hardening

**File:** `server/config/helmet.js`  
**Risk:** XSS via script injection (defense-in-depth weak despite textContent fix)

### Finding

Currently:
```javascript
// helmet CSP config (approximate)
scriptSrc: ["'self'", "'unsafe-inline'", ...],
scriptSrcAttr: ["'unsafe-inline'", ...],
// Missing: 'wasm-unsafe-eval'
```

### Fix

```javascript
// In server/config/helmet.js, update CSP config:

contentSecurityPolicy: {
  directives: {
    defaultSrc: ["'self'"],
    scriptSrc: [
      "'self'",
      // MediaPipe WASM requires this (for model loading)
      "'wasm-unsafe-eval'",
      // Remove: "'unsafe-inline'" — handled via nonce if needed
    ],
    scriptSrcAttr: [
      "'self'",
      // Remove: "'unsafe-inline'" — inline event handlers should use addEventListener
    ],
    styleSrc: ["'self'", "'unsafe-inline'"], // Keep for Tailwind (can't avoid)
    imgSrc: ["'self'", "data:", "https:"],
    connectSrc: ["'self'", "https://"],
    fontSrc: ["'self'", "https://fonts.googleapis.com", "https://fonts.gstatic.com"],
    frameSrc: ["'none'"],
    objectSrc: ["'none'"],
    baseUri: ["'self'"],
    reportUri: ["/api/csp-report"], // Optional: log CSP violations
  },
},
```

### Verify CSP

```bash
# Check header
curl -I https://airisdrop-1.onrender.com/api/health | grep Content-Security-Policy

# Expected: includes 'wasm-unsafe-eval', no 'unsafe-inline' on script-src
```

### Verification

```bash
node --check server/config/helmet.js

# Test: MediaPipe still works
# Browser: https://airisdrop.web.app → hand-registration → capture hand
# (should not see CSP violations in console)

npm run test:qa
```

**Effort:** 15 min | **Blocking:** Yes

---

## Execution Plan

### Phase 4 Sprint Schedule

**Day 1 (2 h):**
1. P0-A1: Constant-time super-user (10 min)
2. P0-A2: Constant-time webhook (15 min)
3. P0-A3: Unhandled rejection (20 min)
4. P0-A4: Graceful shutdown (30 min)
5. P0-A5: CSP hardening (15 min)

**Testing & Verification (30 min):**
```bash
node --check server/server.js server/routes/paymentRoutes.js server/middleware/authMiddleware.js
npm run test:qa  # Must pass all 31 suites
node server/tests/deadfall_adversarial_audit.test.cjs  # Must keep 76/0
```

**Code Review & Merge:**
- Create PR with all 5 fixes
- Review for correctness + no regressions
- Merge to `main`
- Push to `origin main`

**Render Redeploy:**
```bash
# Manual redeploy commit (after PR merged)
# Render dashboard → srv-db9m48om7kps73dtcb8g → Manual Deploy
```

**Post-Deploy Validation:**
```bash
curl https://airisdrop-1.onrender.com/api/health  # 200 OK
curl -I https://airisdrop-1.onrender.com/api/health | grep Content-Security-Policy
# Check Render logs for unhandledRejection / SIGTERM handlers
```

---

## Sign-Off Checklist

Before marking Phase 4 P0 fixes complete:

- [ ] All 5 fixes code-reviewed
- [ ] All 5 fixes pass `node --check`
- [ ] All 5 fixes pass `npm run test:qa` (31/31)
- [ ] All 5 fixes pass `deadfall` (76/0 CULPRIT)
- [ ] Rendered on `main` and pushed to origin
- [ ] Render backend redeployed with new commit
- [ ] No new errors in Render logs (first 60 s)
- [ ] 24 h production monitoring: no P0 issues
- [ ] Ready for Phase 4 P1 planning

---

**Phase 4 Gate Approval:** ✅ Ready when Render stable 24 h post-redeploy

*Phase 3 benchmark audit complete | 2026-12-22 | P0-A1–A5 backlog ready*
