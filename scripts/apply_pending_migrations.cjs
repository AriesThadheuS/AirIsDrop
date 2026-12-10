/**
 * apply_pending_migrations.cjs
 * Runs all pending DB migrations against Aiven defaultdb.
 * Reads connection details from server/.env — NEVER prints secret values.
 *
 * Migrations applied:
 *   1. sql/migrate_hand_biometrics_index_v2.sql  — user_id index + created_at column
 *   2. file_md5 column on encrypted_sessions (inline ALTER, idempotent)
 */
'use strict';

const path  = require('path');
const fs    = require('fs');
const mysql = require('mysql2/promise');

// Load server/.env without printing values
require('dotenv').config({
  path:     path.join(__dirname, '..', 'server', '.env'),
  override: false,
  quiet:    true,
});

const cfg = {
  host:              process.env.DB_HOST,
  port:              parseInt(process.env.DB_PORT || '3306', 10),
  user:              process.env.DB_USER,
  password:          process.env.DB_PASSWORD,
  database:          process.env.DB_NAME || 'defaultdb',
  ssl:               { rejectUnauthorized: false },
  connectTimeout:    15000,
  multipleStatements: true,
};

if (!cfg.host || !cfg.user || !cfg.password) {
  console.error('[migration] FATAL: DB_HOST / DB_USER / DB_PASSWORD missing from server/.env');
  process.exit(1);
}

// Redacted log — never prints actual values
console.log(`[migration] Connecting to ${cfg.user}@${cfg.host}:${cfg.port}/${cfg.database} (SSL=true)`);

async function run() {
  let conn;
  try {
    conn = await mysql.createConnection(cfg);
    console.log('[migration] Connected OK');

    // ── Migration 1: hand_biometrics index + created_at ─────────────────────
    console.log('\n[migration] Running: hand_biometrics index + created_at column');

    // Index (idempotent via INFORMATION_SCHEMA)
    const [idxRows] = await conn.execute(
      `SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'hand_biometrics'
         AND INDEX_NAME = 'idx_hand_bio_user_id'`
    );
    if (idxRows.length === 0) {
      await conn.execute(
        `CREATE INDEX idx_hand_bio_user_id ON hand_biometrics (user_id(64))`
      );
      console.log('[migration] ✓ added hand_biometrics index idx_hand_bio_user_id');
    } else {
      console.log('[migration] ✓ hand_biometrics index already exists — skipping');
    }

    // created_at column
    const [catCols] = await conn.execute(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'hand_biometrics'
         AND COLUMN_NAME = 'created_at'`
    );
    if (catCols.length === 0) {
      await conn.execute(
        `ALTER TABLE hand_biometrics ADD COLUMN created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP`
      );
      console.log('[migration] ✓ added hand_biometrics.created_at');
    } else {
      console.log('[migration] ✓ hand_biometrics.created_at already exists — skipping');
    }

    // ── Migration 2: file_md5 on encrypted_sessions (PART1-1) ───────────────
    console.log('\n[migration] Running: add file_md5 to encrypted_sessions');
    const [cols] = await conn.execute(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'encrypted_sessions'
         AND COLUMN_NAME = 'file_md5'`
    );
    if (cols.length === 0) {
      await conn.execute(
        `ALTER TABLE encrypted_sessions ADD COLUMN file_md5 VARCHAR(32) NULL
         COMMENT 'MD5 hex of staged file; enforced by /complete integrity check'`
      );
      console.log('[migration] ✓ added encrypted_sessions.file_md5');
    } else {
      console.log('[migration] ✓ encrypted_sessions.file_md5 already exists — skipping');
    }

    // ── Migration 3: receiver_uid on p2p_sessions (audit column) ────────────
    console.log('\n[migration] Verifying p2p_sessions.receiver_uid column exists');
    const [recCols] = await conn.execute(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'p2p_sessions'
         AND COLUMN_NAME = 'receiver_uid'`
    );
    if (recCols.length === 0) {
      await conn.execute(
        `ALTER TABLE p2p_sessions ADD COLUMN receiver_uid VARCHAR(128) NULL`
      );
      console.log('[migration] ✓ added p2p_sessions.receiver_uid');
    } else {
      console.log('[migration] ✓ p2p_sessions.receiver_uid already exists — skipping');
    }

    console.log('\n[migration] All migrations complete ✓');
  } catch (err) {
    console.error('[migration] FAILED:', err.message);
    process.exit(1);
  } finally {
    if (conn) await conn.end();
  }
}

run();
