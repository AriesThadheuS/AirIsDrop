#!/usr/bin/env node
'use strict';
/**
 * ============================================================
 * AirIsDrop — server/scripts/init-cloud-db.js
 * One-shot Cloud DB initializer for Aiven / PlanetScale / any
 * external MySQL accessible over TCP + SSL.
 *
 * Usage:
 *   node server/scripts/init-cloud-db.js
 *
 * Required env vars (set in .env or Render environment tab):
 *   DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME
 *
 * Optional:
 *   DB_SSL=true      — enable SSL (auto-enabled in production)
 *   NODE_ENV         — 'production' also enables SSL
 *
 * The script reads sql/setup_canonical.sql, splits it into
 * individual statements, and executes each one over mysql2.
 * CREATE TABLE statements use IF NOT EXISTS semantics so the
 * script is idempotent — safe to re-run on an existing DB.
 * ============================================================
 */

require('dotenv').config({
  path: require('path').join(__dirname, '..', '.env'),
  override: false,
  quiet: true,
});

const mysql = require('mysql2/promise');
const fs    = require('fs');
const path  = require('path');

// ── Config ────────────────────────────────────────────────────────────────
const host     = process.env.DB_HOST     || '127.0.0.1';
const port     = parseInt(process.env.DB_PORT || '3306', 10);
const user     = process.env.DB_USER     || 'root';
const password = process.env.DB_PASSWORD;
const database = process.env.DB_NAME     || 'airisdrop';
const useSSL   =
  process.env.DB_SSL === 'true' ||
  process.env.NODE_ENV === 'production';

if (!password) {
  console.error('[init-cloud-db] ❌  DB_PASSWORD is not set. Aborting.');
  process.exit(1);
}

// SQL file is two levels up: repo root → sql/setup_canonical.sql
const SQL_FILE = path.join(__dirname, '..', '..', 'sql', 'setup_canonical.sql');

if (!fs.existsSync(SQL_FILE)) {
  console.error(`[init-cloud-db] ❌  SQL file not found: ${SQL_FILE}`);
  process.exit(1);
}

// ── SQL splitter ──────────────────────────────────────────────────────────
/**
 * Split a SQL file into individual statements.
 * Handles:
 *   - Single-line (-- ) and multi-line (/* *\/) comments stripped
 *   - Statements separated by ';'
 *   - DELIMITER $$ blocks (stored procedures) — skipped for safety
 *   - Empty / whitespace-only statements skipped
 */
function splitStatements(sql) {
  // Strip block comments
  sql = sql.replace(/\/\*[\s\S]*?\*\//g, '');
  // Strip line comments
  sql = sql.replace(/--[^\n]*/g, '');

  const statements = [];
  let current = '';
  let inDelimiter = false;

  for (const line of sql.split('\n')) {
    const trimmed = line.trim().toUpperCase();

    // Skip DELIMITER blocks (stored procs) — not needed for table init
    if (trimmed.startsWith('DELIMITER')) {
      inDelimiter = !inDelimiter;
      continue;
    }
    if (inDelimiter) continue;

    current += line + '\n';

    if (line.trim().endsWith(';')) {
      const stmt = current.trim().replace(/;$/, '').trim();
      if (stmt.length > 0) statements.push(stmt);
      current = '';
    }
  }

  // Catch any trailing statement without a semicolon
  if (current.trim().length > 0) {
    statements.push(current.trim());
  }

  return statements.filter(s => s.length > 0);
}

// ── Main ──────────────────────────────────────────────────────────────────
async function main() {
  console.log('\n╔══════════════════════════════════════════════╗');
  console.log('║   AirIsDrop — Cloud DB Initializer           ║');
  console.log('╚══════════════════════════════════════════════╝\n');
  console.log(`  Host     : ${host}:${port}`);
  console.log(`  Database : ${database}`);
  console.log(`  User     : ${user}`);
  console.log(`  SSL      : ${useSSL ? 'enabled (rejectUnauthorized: false)' : 'disabled'}`);
  console.log(`  SQL file : ${SQL_FILE}\n`);

  // Connect without selecting `database` first so fresh cloud instances
  // (e.g. AWS RDS database-1) can run CREATE DATABASE IF NOT EXISTS
  const connConfig = {
    host,
    port,
    user,
    password,
    multipleStatements: false,
    connectTimeout: 10000,
    ...(useSSL ? { ssl: { rejectUnauthorized: false } } : {}),
  };

  let conn;
  try {
    console.log('[init-cloud-db] Connecting...');
    conn = await mysql.createConnection(connConfig);
    await conn.query(`CREATE DATABASE IF NOT EXISTS \`${database.replace(/`/g, '')}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    await conn.query(`USE \`${database.replace(/`/g, '')}\``);
    console.log('[init-cloud-db] ✅ Connected & database selected\n');
  } catch (err) {
    console.error('[init-cloud-db] ❌ Connection failed:', err.message);
    console.error('  Check DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME in your .env');
    process.exit(1);
  }

  // Read & split SQL
  const rawSQL    = fs.readFileSync(SQL_FILE, 'utf8');
  const stmts     = splitStatements(rawSQL);
  const total     = stmts.length;
  let   succeeded = 0;
  let   skipped   = 0;
  let   failed    = 0;

  console.log(`[init-cloud-db] Executing ${total} statement(s)...\n`);

  for (let i = 0; i < stmts.length; i++) {
    const stmt    = stmts[i];
    const preview = stmt.replace(/\s+/g, ' ').slice(0, 80);
    const num     = String(i + 1).padStart(3, ' ');

    try {
      await conn.query(stmt);
      console.log(`  [${num}/${total}] ✅  ${preview}${stmt.length > 80 ? '…' : ''}`);
      succeeded++;
    } catch (err) {
      // Table already exists is not an error when using IF NOT EXISTS
      if (err.code === 'ER_TABLE_EXISTS_ERROR' || err.errno === 1050) {
        console.log(`  [${num}/${total}] ⚠️  Already exists — skipped: ${preview}`);
        skipped++;
      } else if (err.code === 'ER_DUP_KEYNAME' || err.errno === 1061) {
        console.log(`  [${num}/${total}] ⚠️  Duplicate index — skipped: ${preview}`);
        skipped++;
      } else {
        console.error(`  [${num}/${total}] ❌  FAILED: ${preview}`);
        console.error(`         Error: [${err.code}] ${err.message}`);
        failed++;
        // Continue — don't abort on individual statement failures
      }
    }
  }

  await conn.end();

  console.log('\n──────────────────────────────────────────────');
  console.log(`  Total   : ${total}`);
  console.log(`  ✅ OK    : ${succeeded}`);
  console.log(`  ⚠️  Skip  : ${skipped}`);
  console.log(`  ❌ Fail  : ${failed}`);
  console.log('──────────────────────────────────────────────\n');

  if (failed > 0) {
    console.error(`[init-cloud-db] Completed with ${failed} error(s). Review the output above.`);
    process.exit(1);
  } else {
    console.log('[init-cloud-db] 🎉 All 11 tables initialized successfully!');
    process.exit(0);
  }
}

main().catch((err) => {
  console.error('[init-cloud-db] Unexpected error:', err);
  process.exit(1);
});
