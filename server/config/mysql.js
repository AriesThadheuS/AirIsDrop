'use strict';
/**
 * ============================================================
 * AirIsDrop — server/config/mysql.js  (Singleton Bridge)
 * ============================================================
 * V10 CONSOLIDATION: Delegates to the unified pool in config/db.js.
 * All routes sharing this module now use the same 200-connection pool.
 * 
 * PHASE 2 FIX: If PostgreSQL detected, delegate to db-postgres.js instead.
 * ============================================================
 */

let _dbModule = null;

// CRITICAL: Check PostgreSQL mode FIRST (before requiring db.js)
function isPostgresqlMode() {
  if (process.env.USE_POSTGRES === 'true') return true;
  const dbUrl = (process.env.DATABASE_URL || '').trim();
  if (dbUrl.startsWith('postgres://') || dbUrl.startsWith('postgresql://')) return true;
  if (process.env.SUPABASE_DB_URL || process.env.PGHOST || process.env.PGUSER) return true;
  return false;
}

function getUnifiedDb() {
  if (_dbModule) return _dbModule;
  
  try {
    // If PostgreSQL mode, use db-postgres instead of db.js
    if (isPostgresqlMode()) {
      console.log('[mysql.js] PostgreSQL mode detected — delegating to db-postgres');
      _dbModule = require('./db-postgres');
      return _dbModule;
    }
    
    // MySQL mode: use db.js
    console.log('[mysql.js] MySQL mode — using db.js');
    _dbModule = require('./db');
    if (_dbModule && (_dbModule._masterPool || _dbModule.query)) {
      console.log('[AirIsDrop Config] mysql.js — unified pool from db.js (connectionLimit:200)');
      return _dbModule;
    }
  } catch (e) {
    console.warn('[AirIsDrop Config] mysql.js — db module not available:', e.message);
  }

  // Fallback: create own pool (for environments where db.js is not configured)
  const mysql = require('mysql2/promise');
  const dotenv = require('dotenv');
  dotenv.config({ path: require('path').join(__dirname, '..', '.env'), override: false });
  const isProd = process.env.NODE_ENV === 'production';
  const dbHost = process.env.DB_HOST ? process.env.DB_HOST.trim() : (isProd ? '' : 'localhost');
  const dbUser = process.env.DB_USER ? process.env.DB_USER.trim() : (isProd ? '' : 'root');
  if (isProd && (!dbHost || !dbUser)) {
    console.error('[AirIsDrop Config] mysql.js FATAL: DB_HOST or DB_USER missing in production');
  }
  const { resolveDbSslConfig } = require('./dbSsl');
  const sslCfg = resolveDbSslConfig(process.env);
  if (sslCfg.enabled) {
    console.log(`[AirIsDrop Config] mysql.js fallback TLS mode=${sslCfg.mode} hasCa=${sslCfg.hasCa} rejectUnauthorized=${sslCfg.rejectUnauthorized}`);
  }
  const _masterPool = mysql.createPool({
    host:              dbHost || '127.0.0.1',
    port:              parseInt(process.env.DB_PORT || '3306', 10),
    user:              dbUser || 'root',
    password:          process.env.DB_PASSWORD ? process.env.DB_PASSWORD.trim() : process.env.DB_PASSWORD,
    database:          (process.env.DB_NAME || 'airisdrop').trim(),
    ...(sslCfg.enabled && sslCfg.ssl ? { ssl: sslCfg.ssl } : {}),
    waitForConnections: true,
    connectionLimit:   50,
    queueLimit:        0,
    enableKeepAlive:   true,
    keepAliveInitialDelay: 0,
  });
  console.log('[AirIsDrop Config] mysql.js — standalone pool (fallback, connectionLimit:50)');
  
  // Wrap in db module interface for compatibility
  _dbModule = {
    query: async (sql, params = []) => {
      const [rows] = await _masterPool.query(sql, params);
      return { rows, fields: null };
    },
    execute: async (sql, params = []) => {
      const [rows] = await _masterPool.query(sql, params);
      return { rows, fields: null };
    },
    _masterPool,
  };
  
  return _dbModule;
}

// Export lazy getters that call getUnifiedDb() on first access
module.exports = {
  get query() {
    return getUnifiedDb().query;
  },
  get execute() {
    return getUnifiedDb().execute;
  },
  get withTransaction() {
    return getUnifiedDb().withTransaction;
  },
  get getConnection() {
    return getUnifiedDb().getConnection;
  },
  get getStatus() {
    return getUnifiedDb().getStatus;
  },
  get healthCheck() {
    return getUnifiedDb().healthCheck;
  },
  get closeConnections() {
    return getUnifiedDb().closeConnections;
  },
  get _pool() {
    return getUnifiedDb()._pool;
  },
  get _masterPool() {
    return getUnifiedDb()._masterPool;
  },
  // Legacy compat
  _reset: function() {},
};
