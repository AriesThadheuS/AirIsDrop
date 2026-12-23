# AirIsDrop — Redis Multi-Pod Socket Routing & Failover Guide (P2-A2)

## 1. Architecture Overview

Socket.IO signaling in [server/sockets/socketSignaling.js](../server/sockets/socketSignaling.js) runs on namespace `/signal` (path `/ws/signaling`) and coordinates WebRTC offers, answers, ICE candidates, and `SNR -> sender` feedback across connected peers.

- **Single-Instance Mode (`REDIS_ENABLED=false`, current Render Free tier):**
  - `_redisPub` and `_redisSub` are `null`; `createSignalingServer()` runs in-memory without `@socket.io/redis-adapter`.
- **Multi-Pod Mode (`REDIS_ENABLED=true` with `REDIS_HOST` / `REDIS_URL`):**
  - [server/server.js](../server/server.js) connects `_redisPub` and `_redisSub` **before** calling `createSignalingServer(httpServer, pubClient, subClient)`, preventing the upgrade race where sockets connect before the Redis pub/sub adapter is attached.

---

## 2. Role-to-Socket Routing & Cross-Pod Delivery

1. **Room Addressing (`session:<sessionId>`):**
   - Both `sender` and `receiver` sockets join deterministic room `session:<sessionId>` upon signaling registration.
   - Because Socket.IO rooms are broadcast across pods via `@socket.io/redis-adapter`, emitting `offer`, `answer`, `ice-candidate`, or `snr-update` to `session:<sessionId>` delivers events regardless of which pod holds the peer's TCP connection.
2. **SDP Replay & Cold-Start Resilience:**
   - When a receiver joins after the sender has already emitted an offer, signaling state persisted in session storage / MySQL (`p2p_sessions`) enables deterministic replay without pinning HTTP/WebSocket traffic to a single pod.
3. **`_proWindows` & 60-Second Session TTL Coordination:**
   - Pro 60s multi-receiver windows track expiry both in-process and in MySQL (`pro_window_expires_at` / `initiated_at`), while [server/utils/session-expiry-manager.js](../server/utils/session-expiry-manager.js) reconciles expired sessions across `p2p_sessions`, `encrypted_sessions`, and [server/storage/stagingAdapter.js](../server/storage/stagingAdapter.js).
   - Under multi-pod scaling, enable `STAGING_S3_BUCKET` or `STAGING_GCS_BUCKET` so staged encrypted blobs are shared across pods rather than stored in local process memory.

---

## 3. Degraded-Mode Fallback (Redis Unavailable)

If Redis is unreachable at boot or drops mid-run:

1. [server/server.js](../server/server.js) catches `_redisPub.connect()` / `_redisSub.connect()` errors, logs a structured warning (`single-instance mode`), and passes `null` to `createSignalingServer()`.
2. [server/middleware/rateLimiter.js](../server/middleware/rateLimiter.js) automatically falls back to `RateLimiterMemory` when Redis is unavailable.
3. **Operational Note:** In degraded single-instance mode, scale horizontal replicas down to `1` (or enable sticky sessions at the load balancer) until Redis connectivity is restored so peers do not land on isolated in-memory pods.
