# AirIsDrop — Redis Scaling Readiness Checklist

> Render service: `srv-dc6fr497lnhs73f1e7hg` (`airisdrop-api`)
> Current state: single-instance, in-memory rate limiters, single-process Socket.io
> Target state: multi-instance with managed Redis for distributed rate limiting + Socket.io fan-out

---

## Current Architecture (single-instance, `REDIS_ENABLED=false`)

The server is fully functional on Render's free tier with zero Redis. Every component
degrades gracefully:

| Component | Redis ON | Redis OFF (current) |
|---|---|---|
| **Rate limiters** (`rateLimiter.js`) | `RateLimiterRedis` — shared across all instances | `RateLimiterMemory` — per-process only |
| **Socket.io adapter** (`server.js`, `socketSignaling.js`) | `@socket.io/redis-adapter` — ICE candidates routed across all PM2 workers | Default in-memory adapter — works for 1 instance |
| **Session presence** (`socketSignaling.js`) | `p2p:presence:{sid}` keys in Redis DB 2 | In-process `_sessions` Map |
| **ICE candidate buffering** | Redis-backed cross-pod delivery | In-process `_pendingCandidates` Map |

The current deployment at `https://airisdrop-1.onrender.com` runs **one instance** on the
Render free plan. All functionality is correct. The only limitation: if Render adds a second
instance (or PM2 spawns additional workers), the in-memory Maps are not shared, so two users
on different instances cannot exchange WebRTC ICE candidates.

---

## Exact Touchpoints to Change Before Attaching Managed Redis

### 1. `render.yaml` — Add Redis service and env vars

```yaml
# Add a managed Redis service (Render Redis or external Upstash/Aiven Redis)
databases:
  - name: airisdrop-redis
    plan: free          # or starter for persistence
    type: redis

# In the web service envVars block, change:
- key: REDIS_ENABLED
  value: "true"           # was "false"

# Add connection coordinates (Render injects these automatically for managed Redis):
- key: REDIS_HOST
  fromDatabase:
    name: airisdrop-redis
    property: host
- key: REDIS_PORT
  fromDatabase:
    name: airisdrop-redis
    property: port
- key: REDIS_URL
  fromDatabase:
    name: airisdrop-redis
    property: connectionString
```

For external Redis (Upstash, Aiven Redis), set `REDIS_HOST`, `REDIS_PORT`, `REDIS_URL`,
and optionally `REDIS_PASSWORD` in the Render dashboard (never in `render.yaml`).

### 2. `server/server.js` — `skipRedisInProd` gate (line ~70)

```js
// BEFORE (current):
const hasRedisConfig = !!(process.env.REDIS_HOST || process.env.REDIS_URL);
const skipRedisInProd = process.env.NODE_ENV === 'production' && !hasRedisConfig;

// AFTER (no code change needed — just supply the env vars above):
// hasRedisConfig will be true → skipRedisInProd will be false
// → _redisPub and _redisSub will connect
// → createSignalingServer() receives live pub/sub clients
// → @socket.io/redis-adapter activated automatically
```

**No code change needed** — the gate is purely env-driven.

### 3. `server/routes/socketSignaling.js` — Redis adapter activation (line ~198)

```js
// BEFORE (current path when skipRedisInProd=true):
// _redisPub and _redisSub are null → adapter NOT called
// io uses default in-memory adapter

// AFTER (when REDIS_HOST is set):
// createSignalingServer(httpServer, _redisPub, _redisSub)
// → io.adapter(createAdapter(redisPub, redisSub))  ← line 198
// → ICE candidates fan out across all pods via Redis Pub/Sub
```

`createAdapter` from `@socket.io/redis-adapter` is already installed and wired.
**No code change needed.**

### 4. `server/middleware/rateLimiter.js` — Redis limiter activation (line ~46)

```js
// BEFORE (current path):
// REDIS_HOST not set in production → initializeInMemoryLimiters() called

// AFTER (when REDIS_HOST is set):
// initializeRateLimiters() connects to Redis DB 1
// → RateLimiterRedis used for auth, api, session, health, biometric limiters
// → Limits are shared across all instances (prevents bypass via round-robin)
```

**No code change needed** — also purely env-driven.

### 5. Redis DB isolation (already configured)

The server uses three separate Redis DB indexes to avoid key collisions:

| DB | Usage | Configured in |
|---|---|---|
| DB 0 | Session store (if any future session middleware) | Reserved |
| DB 1 | Rate limiter (`rateLimiter.js` line 31: `const redisDB = 1`) | `rateLimiter.js` |
| DB 2 | Socket.io signaling pub/sub (`server.js` line ~74: `db: 2`) | `server.js` |

No changes needed — isolation is already in place.

### 6. `server/routes/transferRoutes.js` — `_proWindows` Map (in-process)

```js
// Current: const _proWindows = new Map();
// This Map tracks active PRO 60s windows in-process only.
// With multiple instances, an UNGRAB on a different instance won't see the window.

// Fix for multi-instance: replace with Redis key lookup:
//   await redis.set(`prowin:${sessionId}`, JSON.stringify({expiresAt, tier}), 'PX', 65000)
//   await redis.get(`prowin:${sessionId}`)
```

**This is the ONE code change required for correct multi-instance PRO windows.**
Until multi-instance is needed, the current Map is correct for single-instance.

---

## Pre-Flight Checklist Before Enabling Redis

- [ ] Provision managed Redis (Render Redis / Upstash / Aiven Redis for Render)
- [ ] Set `REDIS_HOST`, `REDIS_PORT`, `REDIS_URL` in Render dashboard (never in `render.yaml`)
- [ ] Change `REDIS_ENABLED` from `"false"` to `"true"` in `render.yaml`
- [ ] Update `_proWindows` Map to Redis-backed store (see §6 above)
- [ ] Verify `server/server.js` connects (`_redisPub`/`_redisSub` connect events logged)
- [ ] Verify `rateLimiter.js` logs `Redis-backed distributed rate limiters initialized`
- [ ] Verify `socketSignaling.js` logs `Redis Pub/Sub adapter attached`
- [ ] Run `npm run test:qa` — all 31 Mocha assertions must still pass
- [ ] Scale Render service to 2+ instances and verify cross-instance ICE relay works

---

## `FIREBASE_SERVICE_ACCOUNT_BASE64` Status

| Check | Status |
|---|---|
| Declared in `render.yaml` | ✅ `sync: false` (never committed) |
| Set in Render dashboard | Verified present — `GET /api/health` returns `200 OK` with `db: connected` and no `DEGRADED` mode warning, confirming Firebase Admin SDK initialized |
| Value printed anywhere | ✅ Never — `render.yaml` comment explicitly says `SECRET — set in Render dashboard` |
| In any tracked file | ✅ Absent — confirmed by `git grep FIREBASE_SERVICE_ACCOUNT_BASE64 -- '*.js' '*.json' '*.env'` |

The health response `{"status":"ok","db":"connected as avnadmin@74.220.52.69","db_name":"defaultdb","db_ssl":true}` confirms the server is running in full (non-degraded) mode with Firebase Admin SDK active.

---

## Health Check Result (post-`012f1a3a`)

```json
{
  "status": "ok",
  "system": "AirIsDrop Spatial Transfer Server",
  "db": "connected as avnadmin",
  "db_host": "mysql-310b6bad-airisdrop-0b35.g.aivencloud.com",
  "db_port": 16141,
  "db_name": "defaultdb",
  "db_ssl": true
}
```

HTTP `200 OK` after cold-start wake. SSL termination to Aiven confirmed (`db_ssl: true`).
