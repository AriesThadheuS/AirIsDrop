#!/usr/bin/env node
'use strict';

/**
 * AirIsDrop — Safe Env-Driven Super-User Seed & Login Verification
 *
 * Reads credentials strictly from environment variables (never CLI args or repo files):
 *   SEED_SUPERUSER_EMAIL
 *   SEED_SUPERUSER_PASSWORD
 *   SEED_SUPERUSER_USERNAME (optional, defaults to email prefix)
 *   SEED_SUPERUSER_UPSERT=1 (optional: upsert bcrypt user in MySQL users table)
 *
 * Security: NEVER prints passwords, hashes, or tokens.
 */

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', 'server', '.env'), override: false });

const BACKEND_URL = process.env.AIRISDROP_BACKEND_URL || 'https://airisdrop-1.onrender.com';

async function main() {
  const email = (process.env.SEED_SUPERUSER_EMAIL || '').trim();
  const password = process.env.SEED_SUPERUSER_PASSWORD || '';
  const username = (process.env.SEED_SUPERUSER_USERNAME || email.split('@')[0] || 'superuser').trim();

  if (!email || !password) {
    console.error('Missing SEED_SUPERUSER_EMAIL or SEED_SUPERUSER_PASSWORD in environment.');
    process.exit(1);
  }

  if (process.env.SEED_SUPERUSER_UPSERT === '1') {
    const bcrypt = require('bcryptjs');
    const db = require('../server/config/mysql');
    const hash = await bcrypt.hash(password, 12);
    const [existing] = await db.execute('SELECT id FROM users WHERE email = ? LIMIT 1', [email]);
    if (existing.length > 0) {
      await db.execute(
        `UPDATE users SET password_hash = ?, status = 'ACTIVE', plan_tier = 'PRO' WHERE id = ?`,
        [hash, existing[0].id]
      );
      console.log(`DB_UPSERT: updated existing user id=${existing[0].id}`);
    } else {
      const [ins] = await db.execute(
        `INSERT INTO users (username, email, password_hash, status, plan_tier) VALUES (?, ?, ?, 'ACTIVE', 'PRO')`,
        [username, email, hash]
      );
      console.log(`DB_UPSERT: inserted user id=${ins.insertId}`);
    }
    if (typeof db.end === 'function') await db.end().catch(() => {});
  }

  const loginRes = await fetch(`${BACKEND_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  const loginBody = await loginRes.json().catch(() => ({}));
  if (!loginRes.ok || !loginBody.token) {
    console.error(`LOGIN_FAIL: HTTP ${loginRes.status} (${loginBody.error || 'unknown'})`);
    process.exit(1);
  }

  console.log(
    `LOGIN_OK: userId=${loginBody.user?.id} isSuperUser=${Boolean(loginBody.user?.isSuperUser)} effectiveTier=${loginBody.user?.effectiveTier || 'FREE'}`
  );
}

main().catch((err) => {
  console.error('Verification error:', err.message);
  process.exit(1);
});
