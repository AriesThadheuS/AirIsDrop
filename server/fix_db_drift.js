/**
 * fix_db_drift.js — Idempotent schema patcher
 *
 * Safely adds columns / indexes introduced after the initial migration.
 * Safe to run multiple times — all operations are conditional.
 *
 * Usage:  node server/fix_db_drift.js
 */

'use strict';

const mysql  = require('mysql2/promise');
const dotenv = require('dotenv');
const path   = require('path');

dotenv.config({ path: path.join(__dirname, '.env') });

const DB = {
  host:     process.env.DB_HOST     || '127.0.0.1',
  user:     process.env.DB_USER     || 'root',
  password: process.env.DB_PASSWORD,          // no hardcoded fallback
  database: process.env.DB_NAME     || 'airisdrop',
  port:     parseInt(process.env.DB_PORT || '3306', 10),
};

/** Check if a column exists in a table. */
async function columnExists (conn, table, column) {
  const [rows] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME   = ?
       AND COLUMN_NAME  = ?
     LIMIT 1`,
    [table, column]
  );
  return rows.length > 0;
}

/** Check if an index exists on a table. */
async function indexExists (conn, table, indexName) {
  const [rows] = await conn.query(
    `SELECT 1 FROM INFORMATION_SCHEMA.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME   = ?
       AND INDEX_NAME   = ?
     LIMIT 1`,
    [table, indexName]
  );
  return rows.length > 0;
}

const PATCHES = [
  {
    description: 'Add firebase_uid column to users',
    check: (conn) => columnExists(conn, 'users', 'firebase_uid'),
    skip:  true,   // skip if already exists
    apply: (conn) => conn.query(`ALTER TABLE users ADD COLUMN firebase_uid VARCHAR(128) NULL DEFAULT NULL`),
  },
  {
    description: 'Add auth_provider column to users',
    check: (conn) => columnExists(conn, 'users', 'auth_provider'),
    skip:  true,
    apply: (conn) => conn.query(
      `ALTER TABLE users ADD COLUMN auth_provider ENUM('email','firebase','google') NOT NULL DEFAULT 'email'`
    ),
  },
  {
    description: 'Add unique index on firebase_uid',
    check: (conn) => indexExists(conn, 'users', 'idx_firebase_uid'),
    skip:  true,
    apply: (conn) => conn.query(
      `ALTER TABLE users ADD UNIQUE INDEX idx_firebase_uid (firebase_uid)`
    ),
  },
  {
    description: 'Add zk_verified column to transfer_logs',
    check: (conn) => columnExists(conn, 'transfer_logs', 'zk_verified'),
    skip:  true,
    apply: (conn) => conn.query(
      `ALTER TABLE transfer_logs ADD COLUMN zk_verified TINYINT(1) NOT NULL DEFAULT 0`
    ),
  },
  {
    description: 'Add recipient_hash column to transfer_logs',
    check: (conn) => columnExists(conn, 'transfer_logs', 'recipient_hash'),
    skip:  true,
    apply: (conn) => conn.query(
      `ALTER TABLE transfer_logs ADD COLUMN recipient_hash VARCHAR(128) NULL DEFAULT NULL`
    ),
  },
];

async function run () {
  let conn;
  try {
    conn = await mysql.createConnection(DB);
    console.log(`[fix_db_drift] Connected to ${DB.database}@${DB.host}:${DB.port}\n`);

    let applied = 0;
    let skipped = 0;

    for (const patch of PATCHES) {
      const exists = await patch.check(conn);

      if (patch.skip && exists) {
        console.log(`  ✓ SKIP   — ${patch.description} (already exists)`);
        skipped++;
        continue;
      }

      if (!patch.skip && !exists) {
        console.log(`  ✓ SKIP   — ${patch.description} (not applicable)`);
        skipped++;
        continue;
      }

      try {
        await patch.apply(conn);
        console.log(`  ✅ APPLY  — ${patch.description}`);
        applied++;
      } catch (err) {
        // Column/index already exists errors are non-fatal
        if (err.code === 'ER_DUP_FIELDNAME' || err.code === 'ER_DUP_KEYNAME') {
          console.log(`  ✓ SKIP   — ${patch.description} (already exists, duplicate caught)`);
          skipped++;
        } else {
          console.error(`  ❌ ERROR  — ${patch.description}:`, err.message);
        }
      }
    }

    console.log(`\n[fix_db_drift] Done — ${applied} applied, ${skipped} skipped.`);

  } catch (err) {
    console.error('[fix_db_drift] Fatal:', err.message);
    process.exit(1);
  } finally {
    if (conn) await conn.end();
  }
}

run();
