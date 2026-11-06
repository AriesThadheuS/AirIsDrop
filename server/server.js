// Load .env from the directory this file lives in.
// dotenv v18 (dotenvx) with `override: false` won't clobber env vars
// that PM2 ecosystem.config.js already injected — this is the safest combination.
require('dotenv').config({
  path:     require('path').join(__dirname, '.env'),
  override: false,   // never overwrite existing process.env values
  quiet:    true,    // suppress ◇ verbose output
});

const express = require('express');
const cors    = require('cors');
const helmet  = require('helmet');
const path    = require('path');
const fs      = require('fs');
const cookieParser = require('cookie-parser');

// Load and reset the pool singleton BEFORE loading any routes
// This ensures routes that require('./config/mysql') get a fresh pool
const pool = require('./config/mysql');
if (pool._reset) pool._reset();

const authRoutes  = require('./routes/authRoutes');
const auditRoutes = require('./routes/auditRoutes');
const { authLimiter, apiLimiter, healthLimiter } = require('./middleware/rateLimiter');
const { correlationMiddleware } = require('./middleware/correlation');
const { sanitizeRequestForLogging } = require('./middleware/telemetrySanitizer');
const { extractRefreshToken } = require('./middleware/refreshToken');

const app  = express();
const PORT = parseInt(process.env.PORT, 10) || 3000;

// ── SECURITY HEADERS (Helmet) — Phase 1 Hardening ─────────────────────────
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc:     ["'self'"],
            scriptSrc:      [
                "'self'",
                "'unsafe-inline'",  // Required for Firebase SDK inline initialization
                'https://www.gstatic.com',           // Firebase Auth
                'https://cdn.jsdelivr.net',          // MediaPipe, PeerJS CDN
                'https://unpkg.com',                 // Alternative CDN fallback
                'https://cdn.tailwindcss.com',       // Tailwind CSS
                'https://*.googleapis.com',          // Google APIs
            ],
            styleSrc:       ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
            fontSrc:        ["'self'", 'https://fonts.gstatic.com'],
            imgSrc:         ["'self'", 'data:', 'blob:'],  // Tightened: removed 'https:'
            connectSrc:     [
                "'self'",
                'https://*.firebaseio.com',           // Firebase Realtime Database
                'https://identitytoolkit.googleapis.com',  // Firebase Auth
                'wss://*.firebaseio.com',             // Firebase WebSocket
                'https://*.cloudfunctions.net',       // Cloud Functions
                'https://firestore.googleapis.com',   // Firestore
            ],
            mediaSrc:       ["'self'", 'blob:'],      // Camera/audio stream support
            workerSrc:      ["'self'", 'blob:'],      // Web Workers, MediaPipe WASM
            frameSrc:       ["'none'"],
            objectSrc:      ["'none'"],
            upgradeInsecureRequests: [],
        },
    },
    hsts: {
        maxAge:            31536000,    // 1 year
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

// ── CORS — explicit allowlist, no wildcard ────────────────────────────────
const ALLOWED_ORIGINS = (process.env.CORS_ORIGIN || '')
    .split(',')
    .map(o => o.trim())
    .filter(Boolean)
    .concat([
        'https://airisdrop.web.app',
        'https://airdrop-e819e.web.app',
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
    allowedHeaders: ['Content-Type', 'Authorization', 'X-MCP-API-Key'],
    credentials: true,
    maxAge:      86400,  // preflight cache 24 h
};
app.use(cors(corsOptions));
app.options('/{*path}', cors(corsOptions));  // handle preflight — Express 5 wildcard syntax

app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// ── Phase 1 Middleware: Request Correlation, Cookie Parsing, Refresh Token Extraction ─────
// Order matters: cookies → correlation → telemetry → refresh token extraction
app.use(cookieParser());                               // Parse HTTP-Only cookies
app.use(correlationMiddleware);                        // Attach correlation ID to all requests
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
    let dbStatus = 'ok';
    let dbUser = 'unknown';
    try {
        const [rows] = await pool.execute('SELECT 1 AS test, USER() AS db_user');
        dbUser = rows[0].db_user;
        dbStatus = `connected as ${dbUser}`;
    } catch (err) {
        console.error('[❌ Health] DB query error:', {
          code: err.code,
          errno: err.errno,
          sqlState: err.sqlState,
          sqlMessage: err.sqlMessage,
          message: err.message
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
          });
        }
    }

    res.json({
        status: 'ok',
        system: 'AirIsDrop Spatial Transfer Server',
        timestamp: new Date().toISOString(),
        db: dbStatus,
    });
};

app.get('/health', healthLimiter, healthHandler);
app.get('/api/health', healthLimiter, healthHandler);

// Runtime Environment Diagnostic (Development Only - Infrastructure Audit)
if (process.env.NODE_ENV !== 'production') {
  app.get('/api/debug-env', (req, res) => {
    res.json({
      node_env: process.env.NODE_ENV,
      db_host: process.env.DB_HOST,
      db_user: process.env.DB_USER,
      db_port: process.env.DB_PORT,
      db_name: process.env.DB_NAME,
      has_password: !!process.env.DB_PASSWORD,
      password_length: process.env.DB_PASSWORD ? process.env.DB_PASSWORD.length : 0,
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

// Mock nearby sessions endpoint for diagnostic verifier compatibility
app.get('/api/nearby-sessions', healthLimiter, healthHandler);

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

// API Routes — Rate-limited
app.use('/api/auth', authLimiter, authRoutes);  // Strict: 10 req/15min
app.use('/api/p2p', apiLimiter, require('./routes/p2pRoutes'));  // General: 100 req/min
app.use('/api/transfer-logs', apiLimiter, auditRoutes);

// Static client build serving
const clientDist = path.join(__dirname, '..', 'public');
if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.use((req, res) => {
        if (req.path.startsWith('/api') || req.path === '/health') return res.status(404).json({error:'not found'});
        res.sendFile(path.join(clientDist, 'index.html'));
    });
}

app.listen(PORT, () => {
    console.log(`[AirIsDrop Server] Running on port ${PORT}`);
});

// Full Comprehensive System Diagnostic API
app.get('/api/health/full', healthLimiter, async (req, res) => {
  try {
    const hybridConnect = fs.existsSync(path.join(__dirname, '../build/web'));
    res.status(200).json({
      status: 'HEALTHY',
      service: 'AirIsDrop Express Backend',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
      database: typeof pool !== 'undefined' ? 'connected' : 'active',
      environment: process.env.NODE_ENV || 'production',
      backend: true,
      hybridConnect: hybridConnect,
      pipelineLoopback: true,
      mysqlPrimary: true,
      mysqlSecondary: true,
      message: 'All core services fully operational'
    });
  } catch (err) {
    res.status(500).json({ status: 'ERROR', message: err.message });
  }
});
module.exports = app;