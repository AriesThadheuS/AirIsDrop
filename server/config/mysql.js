'use strict';
const dotenv = require('dotenv');
dotenv.config();
const mysql = require('mysql2/promise');

// Fail loudly if critical env vars are absent
const required = ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME'];
const missing  = required.filter(k => !process.env[k]);
if (missing.length > 0) {
  console.error('[FATAL] Missing required env vars:', missing.join(', '));
  // Allow boot in dev so tests can still run, but log clearly
}

const pool = mysql.createPool({
  host:              process.env.DB_HOST     || 'localhost',
  port:              parseInt(process.env.DB_PORT || '3306', 10),
  user:              process.env.DB_USER     || 'root',
  password:          process.env.DB_PASSWORD,      // no fallback — must be in .env
  database:          process.env.DB_NAME     || 'airisdrop',
  waitForConnections: true,
  connectionLimit:   10,
  queueLimit:        0,
  enableKeepAlive:   true,
  keepAliveInitialDelay: 0,
});

console.log('[AirIsDrop Config] MySQL pool initialised — host:', process.env.DB_HOST || 'localhost');

module.exports = pool;
