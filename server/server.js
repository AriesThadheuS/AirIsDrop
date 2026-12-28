// Load .env from the directory this file lives in.
// RENDER-DEPLOY-MARKER: 83a8d6fa — verifyToken JWT-classification fix (2026-12-09)
// dotenv v18 (dotenvx) with `override: false` won't clobber env vars
// that PM2 ecosystem.config.js already injected â€” this is the safest combination.
require('dotenv').config({
  path:     require('path').join(__dirname, '.env'),
  override: false,   // never overwrite existing process.env values
  quiet:    true,    // suppress â—‡ verbose output
});

// P0-S2 FIX: Validate secrets at startup â€” exits in production if placeholders found
require('./config/env-validator').validateSecrets();

const express = require('express');
const cors    = require('cors');
const helmet  = require('helmet');
const path    = require('path');
const fs      = require('fs');
const cookieParser = require('cookie-parser');
const { createServer } = require('http');

// Load and reset the pool singleton BEFORE loading any routes
// This ensures routes that require('./config/db') get a fresh pool.
// Use the unified master pool from db.js (200 connections) for all server.js queries
// â€” eliminates the C3 fragmentation where mysql.js created a separate 50-connection pool.
const dbModule = require('./config/db');
const pool = dbModule._masterPool || require('./config/mysql');

const authRoutes  = require('./routes/authRoutes');
const auditRoutes = require('./routes/auditRoutes');
const { logStructured, requestLoggingMiddleware } = require('./services/logger');
const { requestValidationMiddleware } = require('./middleware/requestValidation');
const { defaultWebhookQueue } = require('./utils/webhookRetryQueue');

// C1 FIX: Warn loudly at startup if Firebase Admin SDK is not configured.
// When FIREBASE_SERVICE_ACCOUNT_BASE64 is missing, verifyToken falls back to
// unverified mode â€” firebase_uid values in the POST body are trusted without
// cryptographic proof. This is a security gap that must be fixed before launch.
const admin = require('./config/firebaseAdmin');
if (!admin || !admin.apps || admin.apps.length === 0) {
  console.error('[SECURITY] â›”  Firebase Admin SDK is NOT initialized.');
  console.error('[SECURITY]     Firebase ID tokens will NOT be verified in production.');
  console.error('[SECURITY]     ACTION REQUIRED: Set FIREBASE_SERVICE_ACCOUNT_BASE64 in Render dashboard.');
  console.error('[SECURITY]     See render.yaml comments for instructions.');
  if (process.env.NODE_ENV === 'production') {
    console.warn('[SECURITY]     Server will start but auth is in DEGRADED mode.');
  }
} else {
  console.log('[SECURITY] âœ… Firebase Admin SDK ready â€” token verification active.');
}
const { authLimiter, apiLimiter, healthLimiter, closeRateLimiters } = require('./middleware/rateLimiter');
const { correlationMiddleware } = require('./middleware/correlation');
const { sanitizeRequestForLogging } = require('./middleware/telemetrySanitizer');
const { extractRefreshToken } = require('./middleware/refreshToken');
const { startSessionCleanup, stopSessionCleanup } = require('./utils/session-expiry-manager');

// Socket.io Signaling â€” PR1: Redis Pub/Sub adapter for PM2 multi-worker support
// createSignalingServer accepts (httpServer, redisPub, redisSub) and attaches the
// @socket.io/redis-adapter so ICE candidates are routed across ALL PM2 workers.
const { createSignalingServer } = require('./routes/socketSignaling');
const Redis = require('ioredis');

/**
 * PR1 FIX: Create two dedicated ioredis clients for Socket.io pub/sub.
 * Socket.io's Redis adapter requires separate publish + subscribe connections
 * because a Redis client in SUBSCRIBE mode cannot issue other commands.
 * We create them here â€” before the server starts â€” so they are ready when
 * createSignalingServer() is called in the boot sequence below.
 *
 * Falls back gracefully: if Redis is unreachable, the server starts in
 * single-instance mode (no multi-worker signaling) rather than crashing.
 */
const hasRedisConfig = !!(process.env.REDIS_HOST || process.env.REDIS_URL);
const skipRedisInProd = process.env.NODE_ENV === 'production' && !hasRedisConfig;

const _redisSignalingOpts = {
  host:                 process.env.REDIS_HOST || 'localhost',
  port:                 parseInt(process.env.REDIS_PORT, 10) || 6379,
  db:                   2,          // DB 2 — isolated from rate-limiter (DB 1) and sessions (DB 0)
  retryStrategy:        (times) => (times > 3 ? null : Math.min(times * 200, 2000)),
  enableOfflineQueue:   false,      // Don't queue commands while disconnected
  lazyConnect:          true,       // Don't connect until .connect() is called
  connectTimeout:       5000,
};
function _buildSignalingRedis(connectionName) {
  if (skipRedisInProd || process.env.REDIS_ENABLED === 'false') return null;
  const redisUrl = (process.env.REDIS_URL || '').trim();
  if (redisUrl) {
    const opts = {
      retryStrategy: _redisSignalingOpts.retryStrategy,
      enableOfflineQueue: false,
      lazyConnect: true,
      connectTimeout: 5000,
      connectionName,
    };
    if (redisUrl.startsWith('rediss://')) {
      opts.tls = { rejectUnauthorized: process.env.REDIS_TLS_REJECT_UNAUTHORIZED !== 'false' };
    }
    return new Redis(redisUrl, opts);
  }
  return new Redis({ ..._redisSignalingOpts, connectionName });
}
const _redisPub = _buildSignalingRedis('sio-pub');
const _redisSub = _buildSignalingRedis('sio-sub');

if (skipRedisInProd || !_redisPub || !_redisSub) {
  console.info('[SocketIO/Redis] REDIS_HOST/REDIS_URL not active — running in single-instance mode');
} else {
  // Log Redis adapter connection events for observability
  _redisPub.on('connect', () => console.log('[SocketIO/Redis] Publisher connected'));
  _redisPub.on('error',   (e) => console.warn('[SocketIO/Redis] Publisher error (single-instance fallback):', e?.code || e?.message || e?.name || 'REDIS_ERR'));
  _redisSub.on('connect', () => console.log('[SocketIO/Redis] Subscriber connected'));
  _redisSub.on('error',   (e) => console.warn('[SocketIO/Redis] Subscriber error (single-instance fallback):', e?.code || e?.message || e?.name || 'REDIS_ERR'));
}

const app  = express();
const PORT = parseInt(process.env.PORT, 10) || 3000;

// Create HTTP server for both Express and Socket.io
const httpServer = createServer(app);

// â”€â”€ SECURITY HEADERS (Helmet) â€” Phase 1 Hardening â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc:     ["'self'"],
            scriptSrc:      [
                "'self'",
                "'unsafe-inline'",  // Required for Firebase SDK inline initialization
                "'wasm-unsafe-eval'", // P0-A5: Required for MediaPipe Hands WASM execution
                'https://www.gstatic.com',           // Firebase Auth
                'https://cdn.jsdelivr.net',          // MediaPipe, PeerJS CDN
                'https://unpkg.com',                 // Alternative CDN fallback
                'https://cdn.tailwindcss.com',       // Tailwind CSS
                'https://*.googleapis.com',          // Google APIs
            ],
            // P0-A5: Block inline event handler attributes (on*=)
            scriptSrcAttr: ["'none'"],
            styleSrc:       ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
            fontSrc:        ["'self'", 'https://fonts.gstatic.com'],
            imgSrc:         ["'self'", 'data:', 'blob:'],  // Tightened: removed 'https:'
            connectSrc:     [
                "'self'",
                'https://cdn.jsdelivr.net',               // MediaPipe WASM / .tflite / Socket.io CDN
                'https://*.firebaseio.com',               // Firebase Realtime Database
                'https://identitytoolkit.googleapis.com', // Firebase Auth
                'wss://*.firebaseio.com',                 // Firebase WebSocket
                'https://*.cloudfunctions.net',           // Cloud Functions
                'https://firestore.googleapis.com',       // Firestore
                'https://*.onrender.com',                 // Render backend (Firebase â†’ Render API calls)
                'wss://*.onrender.com',                   // Render WebSocket / Socket.io over WSS
            ],
            mediaSrc:       ["'self'", 'blob:'],      // Camera/audio stream support
            workerSrc:      ["'self'", 'blob:'],      // Web Workers, MediaPipe WASM
            frameSrc:       ["'none'"],
            objectSrc:      ["'none'"],
            upgradeInsecureRequests: process.env.FORCE_HTTPS === 'true' ? [] : null,
        },
    },
    hsts: {
        maxAge:            63072000,    // 2 years (upgraded from 1 year for HSTS preload eligibility)
        includeSubDomains: true,
        preload:           true,
    },
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
    xFrameOptions:  { action: 'deny' },
    noSniff:        true,
    xssFilter:      true,
    hidePoweredBy:  true,
    crossOriginEmbedderPolicy: false,  // Allow SharedArrayBuffer for WASM (MediaPipe)
}));

// SEC-P1C: frame-ancestors via separate middleware (helmet doesn't set it in the CSP directive
// object by name, but the directive above already includes it; this ensures the
// standalone X-Frame-Options: DENY is also present for legacy browser support).
app.use((_req, res, next) => {
    // Belt-and-suspenders: add frame-ancestors to the CSP already set by helmet
    // (Helmet v7+ supports frameAncestors in directives; this covers any version gap)
    const existingCsp = res.getHeader('Content-Security-Policy');
    if (existingCsp && typeof existingCsp === 'string' && !existingCsp.includes('frame-ancestors')) {
        res.setHeader('Content-Security-Policy', existingCsp + "; frame-ancestors 'none'");
    }
    next();
});

// â”€â”€ CORS â€” explicit allowlist, no wildcard â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
const ALLOWED_ORIGINS = (process.env.CORS_ORIGIN || '')
    .split(',')
    .map(o => o.trim())
    .filter(Boolean)
    .concat([
        'https://airisdrop.web.app',
        'https://airdrop-e819e.web.app',
        'https://airisdrop.firebaseapp.com',
        'https://airdrop-e819e.firebaseapp.com',
        'https://airisdrop.onrender.com',
        'https://airisdrop-1.onrender.com',
    ]);

// Add localhost variants in non-production
if (process.env.NODE_ENV !== 'production') {
    ALLOWED_ORIGINS.push(
        'http://localhost:8080', 'http://localhost:5000',
        'http://localhost:3000', 'http://127.0.0.1:8080',
        'http://127.0.0.1:5000', 'http://127.0.0.1:3000'
    );
}

const corsOptions = {
    origin: function (origin, callback) {
        // Allow same-origin and server-to-server (no origin header)
        if (!origin) return callback(null, true);
        if (ALLOWED_ORIGINS.includes(origin)) return callback(null, true);
        console.warn(`[CORS] Blocked origin: ${origin}`);
        return callback(new Error(`CORS policy does not allow origin: ${origin}`), false);
    },
    methods:     ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'Cache-Control', 'Pragma', 'X-MCP-API-Key', 'X-Admin-Debug-Token', 'X-Admin-Token', 'X-Correlation-ID', 'X-Request-ID'],
    credentials: true,
    maxAge:      86400,  // preflight cache 24 h
};
app.use(cors(corsOptions));
app.options('*', cors(corsOptions));  // handle preflight â€” Express 4 wildcard syntax

// P1-A1: Enforce strict 64 KB raw-body limit on payment webhook BEFORE global 10mb JSON parser
app.use('/api/v1/payments/webhook', express.raw({ type: '*/*', limit: '64kb' }), (err, req, res, next) => {
    if (err && (err.type === 'entity.too.large' || err.status === 413)) {
        return res.status(413).json({
            error: 'Payload Too Large',
            error_type: 'PAYLOAD_TOO_LARGE',
            detail: 'Webhook payload exceeds 65536 byte limit',
        });
    }
    return next(err);
});

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// â”€â”€ Phase 1 Middleware: Request Correlation, Cookie Parsing, Refresh Token Extraction â”€â”€â”€â”€â”€
// Order matters: cookies â†’ correlation â†’ telemetry â†’ refresh token extraction
app.use(cookieParser());                               // Parse HTTP-Only cookies
app.use(correlationMiddleware);                        // Attach correlation ID to all requests
app.use((req, res, next) => {
  const startedAt = Date.now();
  res.on('finish', () => {
    try {
      require('./services/observabilityEngine').recordHttpSample(res.statusCode, Date.now() - startedAt);
    } catch (_) {}
  });
  next();
});
app.use(requestLoggingMiddleware);                     // P1-A4: Structured JSON request logs with requestId/traceId
app.use(requestValidationMiddleware);                  // P2-A4: Global request boundary & Content-Type validation
app.use((req, res, next) => {                         // Log sanitized requests (telemetry)
  // Capture request start time for latency tracking
  req.startTime = Date.now();
  
  // Attach telemetry sanitizer to res for later logging
  res.sanitizeForLogging = sanitizeRequestForLogging;
  
  next();
});
app.use(extractRefreshToken);                          // Extract + validate refresh token from cookie

const uatConfig = require('./config/uatConfig');

// Health Endpoint Handler
const healthHandler = async (req, res) => {
    const dbDiag = {
        db_host: process.env.DB_HOST ? process.env.DB_HOST.trim() : '(unset)',
        db_port: parseInt(process.env.DB_PORT || '3306', 10),
        db_name: (process.env.DB_NAME || 'airisdrop').trim(),
        db_ssl:  !process.env.DB_SOCKET_PATH && (process.env.DB_SSL === 'true' || process.env.NODE_ENV === 'production'),
    };
    let dbStatus = 'ok';
    let dbUser = 'unknown';
    try {
        const [rows] = await pool.execute('SELECT 1 AS test, USER() AS db_user');
        dbUser = rows[0].db_user;
        dbStatus = `connected as ${dbUser}`;
    } catch (err) {
        console.error('[âŒ Health] DB query error:', {
          code: err.code,
          errno: err.errno,
          sqlState: err.sqlState,
          sqlMessage: err.sqlMessage,
          message: err.message,
          ...dbDiag,
        });
        dbStatus = `error: ${err.message}`;
        // In production, return 500 status for genuine DB failures
        if (process.env.NODE_ENV === 'production') {
          return res.status(500).json({
            status: 'error',
            system: 'AirIsDrop Spatial Transfer Server',
            timestamp: new Date().toISOString(),
            code: err.code,
            message: err.message,
            ...dbDiag,
          });
        }
    }

    res.json({
        status: 'ok',
        system: 'AirIsDrop Spatial Transfer Server',
        timestamp: new Date().toISOString(),
        db: dbStatus,
        ...dbDiag,
    });
};

app.get('/health', healthLimiter, healthHandler);
app.get('/api/health', healthLimiter, healthHandler);

// Runtime Environment Diagnostic (Development Only - Infrastructure Audit)
// NOTE: Both `if` and `else` register the same route â€” only one fires at runtime
// based on NODE_ENV. This is intentional: dev gets full info, prod gets auth-gated.
if (process.env.NODE_ENV !== 'production') {
  app.get('/api/debug-env', (req, res) => {
    res.json({
      node_env: process.env.NODE_ENV,
      db_host: process.env.DB_HOST,
      db_user: process.env.DB_USER,
      db_port: process.env.DB_PORT,
      db_name: process.env.DB_NAME,
      has_password: !!process.env.DB_PASSWORD,
      pm2_instance_id: process.env.NODE_APP_INSTANCE || 'standalone',
      pid: process.pid,
      uptime_seconds: Math.floor(process.uptime()),
    });
  });
} else {
  // Production: restricted debug endpoint with auth check
  app.get('/api/debug-env', (req, res) => {
    const authHeader = req.headers.authorization;
    if (authHeader !== `Bearer ${process.env.ADMIN_DEBUG_TOKEN || 'disabled'}`) {
      return res.status(404).json({ error: 'not found' });
    }
    res.json({
      node_env: process.env.NODE_ENV,
      db_user: process.env.DB_USER,
      db_host: process.env.DB_HOST,
      pm2_instance_id: process.env.NODE_APP_INSTANCE || 'standalone',
    });
  });
}

// BUG-030 FIX: /api/nearby-sessions was wired to healthHandler (returned DB status instead of peers).
// Now returns active initiated P2P sessions for proximity discovery.
app.get('/api/nearby-sessions', apiLimiter, require('./middleware/verifyToken'), async (req, res) => {
  // B13 FIX: verifyToken prevents unauthenticated session enumeration
  try {
    const db = require('./config/db');
    const [rows] = await db.query(
      `SELECT session_id, sender_id, signal_type, created_at
       FROM p2p_sessions
       WHERE status = 'INITIATED' AND (expires_at IS NULL OR expires_at > NOW())
       ORDER BY created_at DESC LIMIT 20`,
      []
    );
    res.json({ sessions: rows });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// UAT Deployment Status Endpoint
app.get('/api/uat/status', apiLimiter, async (req, res) => {
    let dbStatus = 'ok';
    try {
        await pool.execute('SELECT 1');
    } catch (e) {
        dbStatus = `error: ${e.message}`;
    }

    res.json({
        uat_status: 'UAT_ACTIVE',
        config: uatConfig,
        db_connectivity: dbStatus,
        timestamp: new Date().toISOString(),
    });
});

// API Routes â€” Rate-limited
// BUG-043 guard: assert that rate limiters are properly imported â€” crash fast if undefined
if (!authLimiter || !apiLimiter || !healthLimiter) {
  throw new Error('[server.js FATAL] Rate limiter middleware is undefined. Check rateLimiter.js exports. ' +
    'Refusing to start without rate limiting â€” auth endpoints would be unprotected.');
}

app.use('/api/auth', apiLimiter, authRoutes);  // /signup and /login enforce strict authLimiter inside authRoutes.js
app.use('/api/p2p',  apiLimiter, require('./routes/p2pRoutes'));  // General: 100 req/min
app.use('/api/user', apiLimiter, require('./routes/userBiometricRoutes'));  // User biometrics
app.use('/api/transfer-logs', apiLimiter, auditRoutes);
app.use('/api/v1/transfer', apiLimiter, require('./routes/transferRoutes'));  // Transfer endpoints
app.use('/api/v1/payments', apiLimiter, require('./routes/paymentRoutes'));  // v7 Payment system
app.use('/api/admin', apiLimiter, require('./routes/adminRoutes'));          // Admin Audit Console (RBAC-protected)
app.use('/api/telegram', apiLimiter, require('./routes/telegramRoutes'));    // Telegram Admin Bot Webhook (secret-verified)

// 8-Pillar Liveness / Readiness & Client RUM Ingestion
const observabilityEngine = require('./services/observabilityEngine');
app.get('/health/live', healthLimiter, (_req, res) => {
  return res.status(200).json({ live: true, timestamp: new Date().toISOString() });
});
app.get('/health/ready', healthLimiter, async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
  const report = await observabilityEngine.getReadinessReport();
  return res.status(report.ready ? 200 : 503).json(report);
});
app.post('/api/telemetry/rum', apiLimiter, (req, res) => {
  const saved = observabilityEngine.recordRumEvent(req.body || {});
  return res.status(202).json({ ok: true, recordedAt: saved.timestamp });
});
app.post(
  '/api/telemetry/csp-report',
  apiLimiter,
  express.json({ type: ['application/json', 'application/csp-report', 'application/reports+json'], limit: '64kb' }),
  (req, res) => {
    const saved = observabilityEngine.recordCspViolation(req.body || {});
    return res.status(202).json({ ok: true, recordedAt: saved.timestamp });
  }
);

// P1-A4: Express error boundary with structured redacted JSON logging
app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    logStructured('ERROR', 'express_error_boundary', {
        requestId: req?.requestId || req?.correlationId || 'unknown',
        traceId: req?.traceId || req?.correlationId || 'unknown',
        method: req?.method,
        path: req?.path,
        errorMessage: err?.message || 'Internal Server Error',
    });
    return res.status(err?.status || 500).json({ error: 'Internal Server Error' });
});

// MANDATE 4 / BUG-HIGH-5 FIX: Session cleanup is handled exclusively by
// session-expiry-manager.js (startSessionCleanup(), runs every 10s).
// The duplicate setInterval that previously lived here caused two overlapping
// coroutines to race-UPDATE the same p2p_sessions rows at different cadences
// (5 min vs 10 s) with no mutual exclusion.  Removed — the dedicated manager
// handles expiry, hard-delete, and audit logging correctly.
// See startSessionCleanup() called in the boot sequence below.

// Static client build serving
const clientDist = path.join(__dirname, '..', 'public');
if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.use((req, res) => {
        if (req.path.startsWith('/api') || req.path === '/health') return res.status(404).json({error:'not found'});
        res.sendFile(path.join(clientDist, 'index.html'));
    });
}

// BUG-028 FIX: Socket.io must be initialized BEFORE the server starts accepting connections.
// Old code called listen() first, then initializeSocketIO() â€” WebSocket upgrade requests
// arriving in the startup window received 404s. If initializeSocketIO() failed, the server
// continued running with no signaling at all.
//
// New flow: init Socket.io â†’ then listen â†’ then log. Fail fast on init failure.

// â”€â”€ Global process error handlers (BUG-028 follow-on) â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// Prevent silent crashes from unhandled promise rejections or exceptions.
process.on('uncaughtException', (err) => {
  logStructured('FATAL', 'uncaughtException', {
    errorMessage: err?.message || String(err),
    errorCode: err?.code || err?.name || 'UNCAUGHT_EXCEPTION',
  });
  stopSessionCleanup();  // Clean up before exit
  defaultWebhookQueue.stop();
  process.exit(1);
});

// P0-A3 & P0-A4: Single-flight graceful shutdown & global unhandledRejection handler
let isShuttingDown = false;
let _signalingShutdown = null;

async function gracefulShutdown(signal, exitCode = 0) {
  if (isShuttingDown) return;
  isShuttingDown = true;
  logStructured('INFO', 'graceful_shutdown_start', { signal, exitCode });

  const forceTimer = setTimeout(() => {
    logStructured('ERROR', 'graceful_shutdown_timeout', { signal, timeoutMs: 12000 });
    process.exit(1);
  }, 12000);
  if (forceTimer.unref) forceTimer.unref();

  try {
    stopSessionCleanup();
    defaultWebhookQueue.stop();
    if (typeof _signalingShutdown === 'function') {
      _signalingShutdown();
    }
    closeRateLimiters();
    await new Promise((resolve) => {
      if (httpServer && httpServer.listening) {
        httpServer.close(() => resolve());
      } else {
        resolve();
      }
    });
    if (pool && typeof pool.end === 'function') {
      await pool.end().catch(() => {});
    }
    clearTimeout(forceTimer);
    logStructured('INFO', 'graceful_shutdown_complete', { signal, exitCode });
    process.exit(exitCode);
  } catch (err) {
    logStructured('ERROR', 'graceful_shutdown_error', {
      signal,
      errorMessage: err?.message || String(err),
    });
    clearTimeout(forceTimer);
    process.exit(1);
  }
}

process.on('unhandledRejection', (reason) => {
  const msg = reason instanceof Error ? reason.message : String(reason || 'unknown');
  logStructured('FATAL', 'unhandledRejection', { errorMessage: msg });
  gracefulShutdown('unhandledRejection', 1);
});

process.on('SIGTERM', () => gracefulShutdown('SIGTERM', 0));
process.on('SIGINT',  () => gracefulShutdown('SIGINT', 0));

// â”€â”€ Boot sequence: Redis connect â†’ Socket.io init â†’ HTTP listen â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
// PR1 FIX: Connect Redis pub/sub clients FIRST, then create the signaling server
// with the adapter already attached. This guarantees the adapter is ready before
// the first WebSocket upgrade request arrives, eliminating the race that caused
// signaling failures in the brief window between listen() and adapter attachment.
Promise.all([
  _redisPub ? _redisPub.connect().catch((e) => {
    console.warn('[SocketIO/Redis] Pub connect failed — single-instance mode:', e?.code || e?.message || e?.name || 'REDIS_ERR');
    return null;
  }) : Promise.resolve(null),
  _redisSub ? _redisSub.connect().catch((e) => {
    console.warn('[SocketIO/Redis] Sub connect failed — single-instance mode:', e?.code || e?.message || e?.name || 'REDIS_ERR');
    return null;
  }) : Promise.resolve(null),
]).then((results) => {
  // Check if Redis actually connected successfully
  const redisPubConnected = results[0] !== null && _redisPub?.status === 'ready';
  const redisSubConnected = results[1] !== null && _redisSub?.status === 'ready';
  
  // Only pass Redis clients if BOTH are connected; otherwise pass null to fallback to single-instance
  const pubClient = redisPubConnected ? _redisPub : null;
  const subClient = redisSubConnected ? _redisSub : null;
  
  // createSignalingServer attaches the Redis adapter only if both clients connected.
  // If either is null (connection failed), it falls back to single-instance mode.
  const { io, getMetrics, shutdown } = createSignalingServer(httpServer, pubClient, subClient);

  // Expose io globally so other modules can emit events if needed
  app.locals.io         = io;
  app.locals.sioMetrics = getMetrics;

  // Register Socket.IO + Redis cleanup hook for single-flight gracefulShutdown
  _signalingShutdown = () => {
    shutdown();
    if (_redisPub) _redisPub.disconnect();
    if (_redisSub) _redisSub.disconnect();
  };

  console.log('[AirIsDrop Server] Socket.io signaling initialized â€” Redis adapter:', !!(pubClient && pubClient.status === 'ready'));

  // Start HTTP server immediately without blocking on archived/optional migrations.
  httpServer.listen(PORT, () => {
    logStructured('INFO', 'server_listening', { port: PORT });
    startSessionCleanup();
    // Hydrate Gemini 24h Key Pool from Aiven MySQL vault on boot (non-blocking)
    const geminiPoolSvc = require('./services/geminiKeyPool');
    if (process.env.NODE_ENV === 'production' && !geminiPoolSvc.isVaultKeyConfigured()) {
      logStructured('WARN', 'gemini_vault_secret_missing_in_prod', {
        vaultStatus: 'MISSING_SECRET',
        requiredEnv: 'GEMINI_KEY_VAULT_SECRET',
        detail: 'Set GEMINI_KEY_VAULT_SECRET (32+ bytes) in Render Environment to persist Gemini keys in MySQL vault.',
      });
    }
    geminiPoolSvc.ensureHydratedFromVault().catch((err) => {
      logStructured('WARN', 'gemini_pool_boot_hydration_failed', { errorMessage: err?.message || 'unknown' });
    });
    // Register Telegram webhook & command menu if configured in production (non-blocking)
    require('./services/telegramAdminBridge').ensureTelegramWebhookRegistered().catch((err) => {
      logStructured('WARN', 'telegram_webhook_boot_register_failed', { errorMessage: err?.message || 'unknown' });
    });
  });

  // Optional startup migrations: only execute when RUN_STARTUP_MIGRATIONS=true AND script exists.
  if (process.env.RUN_STARTUP_MIGRATIONS === 'true') {
    (async () => {
      const { spawn } = require('child_process');
      for (const scriptName of ['migrate-biometric-cipher-v6.js', 'migrate-payments-v7.js']) {
        const scriptPath = path.join(__dirname, scriptName);
        if (!fs.existsSync(scriptPath)) {
          logStructured('INFO', 'startup_migration_skipped', { script: scriptName, reason: 'not_present' });
          continue;
        }
        await new Promise((resolve) => {
          const child = spawn('node', [scriptPath]);
          const timer = setTimeout(() => {
            logStructured('WARN', 'startup_migration_timeout', { script: scriptName, timeoutMs: 10000 });
            child.kill();
            resolve();
          }, 10000);
          child.on('close', (code) => {
            clearTimeout(timer);
            logStructured(code === 0 ? 'INFO' : 'WARN', 'startup_migration_exit', { script: scriptName, code });
            resolve();
          });
          child.on('error', (err) => {
            clearTimeout(timer);
            logStructured('WARN', 'startup_migration_error', { script: scriptName, errorMessage: err.message });
            resolve();
          });
        });
      }
      const handMigPath = path.join(__dirname, 'migrate-hand-biometrics.js');
      if (fs.existsSync(handMigPath)) {
        try {
          const { migrateHandBiometrics } = require(handMigPath);
          await migrateHandBiometrics();
        } catch (migErr) {
          logStructured('WARN', 'hand_biometrics_migration_error', { errorMessage: migErr.message });
        }
      }
    })();
  } else {
    logStructured('INFO', 'startup_migrations_deferred', { reason: 'RUN_STARTUP_MIGRATIONS_not_enabled' });
  }

}).catch((err) => {
  console.error('[AirIsDrop Server] FATAL: Signaling boot failed â€” refusing to start:', err.message);
  process.exit(1);
});

// BUG-029 FIX: /api/health/full used to hardcode mysqlPrimary:true without checking.
// Now performs real pings before responding.
app.get('/api/health/full', healthLimiter, async (req, res) => {
  let mysqlPrimary = false;
  let mysqlSecondary = false;

  try {
    await pool.execute('SELECT 1');
    mysqlPrimary = true;
  } catch (_) {}

  try {
    const db = require('./config/db');
    const status = typeof db.getStatus === 'function' ? db.getStatus() : null;
    mysqlSecondary = status ? (!status.circuitBreakerOpen && !!status.replicaAvailable) : false;
  } catch (_) {}

  const healthy = mysqlPrimary;
  const hybridConnect = fs.existsSync(path.join(__dirname, '../build/web'));

  res.status(healthy ? 200 : 503).json({
    status:          healthy ? 'HEALTHY' : 'DEGRADED',
    service:         'AirIsDrop Express Backend',
    timestamp:       new Date().toISOString(),
    uptime:          process.uptime(),
    database:        mysqlPrimary ? 'connected' : 'unreachable',
    environment:     process.env.NODE_ENV || 'production',
    backend:         true,
    hybridConnect:   hybridConnect,
    pipelineLoopback:true,
    mysqlPrimary,
    mysqlSecondary,
    message:         healthy ? 'All core services operational' : 'MySQL primary unreachable',
  });
});
module.exports = app;
// DEPLOY-MARKER: 482fa0e9-202612090933
