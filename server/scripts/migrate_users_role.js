'use strict';

/**
 * AirIsDrop — Idempotent users.role Migration Runner
 * Ensures defaultdb.users has `role VARCHAR(50) NOT NULL DEFAULT 'user'`,
 * utf8mb4_0900_ai_ci collation, `idx_users_role` index, and backfills NULL/empty roles.
 */
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env'), override: false, quiet: true });

const pool = require('../config/mysql');

async function migrateUsersRole(db = pool) {
  const [cols] = await db.execute(
    `SELECT COLUMN_NAME AS columnName
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'role'`
  );
  let altered = false;
  if (!Array.isArray(cols) || cols.length === 0) {
    await db.execute(
      `ALTER TABLE users ADD COLUMN role VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL DEFAULT 'user'`
    );
    altered = true;
  }

  const [backfillRes] = await db.execute(
    `UPDATE users SET role = 'user' WHERE role IS NULL OR role = ''`
  );

  const [idxRows] = await db.execute(
    `SELECT INDEX_NAME AS indexName
     FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND INDEX_NAME = 'idx_users_role'`
  );
  let indexCreated = false;
  if (!Array.isArray(idxRows) || idxRows.length === 0) {
    await db.execute(`CREATE INDEX idx_users_role ON users (role)`);
    indexCreated = true;
  }

  const [verifyCols] = await db.execute(
    `SELECT COLUMN_NAME AS columnName, COLUMN_DEFAULT AS columnDefault, COLLATION_NAME AS collationName
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'users' AND COLUMN_NAME = 'role'`
  );

  return {
    roleColumnPresent: Array.isArray(verifyCols) && verifyCols.length > 0,
    altered,
    indexCreated,
    backfilledRows: Number(backfillRes?.affectedRows || 0),
    collation: verifyCols?.[0]?.collationName || null,
  };
}

if (require.main === module) {
  migrateUsersRole()
    .then((res) => {
      console.log('[migrate_users_role] Complete:', JSON.stringify(res));
      process.exit(0);
    })
    .catch((err) => {
      console.error('[migrate_users_role] Failed:', err.message);
      process.exit(1);
    });
}

module.exports = { migrateUsersRole };
