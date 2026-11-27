/**
 * migrate-hand-biometrics.js
 * BUG-1 FIX: Creates missing hand_biometrics table on first run.
 * Called by server.js at startup (idempotent - safe to re-run).
 */
'use strict';

require('dotenv').config({
  path: require('path').join(__dirname, '.env'),
  override: false,
  quiet: true,
});

const pool = require('./config/mysql');

async function migrateHandBiometrics() {
  console.log('[Migration] Checking hand_biometrics table...');
  try {
    // Check if table already exists
    const [rows] = await pool.execute(`
      SELECT COUNT(*) AS cnt
      FROM information_schema.TABLES
      WHERE TABLE_SCHEMA = DATABASE()
        AND TABLE_NAME = 'hand_biometrics'
    `);
    
    if (rows[0].cnt > 0) {
      console.log('[Migration] hand_biometrics already exists — skipping.');
    } else {
      // Create the table
      await pool.execute(`
        CREATE TABLE IF NOT EXISTS \`hand_biometrics\` (
          \`id\`                   INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
          \`user_id\`              VARCHAR(128) NOT NULL COMMENT 'Internal numeric user id OR firebase_uid',
          \`landmark_vector\`      JSON         NOT NULL COMMENT 'JSON blob: {openHand, closedFist}',
          \`gesture_type\`         VARCHAR(64)  NOT NULL DEFAULT 'COMBINED_OPEN_FIST',
          \`biometric_cipher_key\` TEXT         NOT NULL COMMENT 'High-entropy derived AES key',
          \`cipher_salt\`          VARCHAR(128) NOT NULL COMMENT 'PBKDF2 salt for key derivation',
          \`updated_at\`           TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          UNIQUE KEY \`uq_user_gesture\` (\`user_id\`(64), \`gesture_type\`)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
      `);

      console.log('[Migration] ✅ hand_biometrics table created successfully.');
    }
  } catch (err) {
    console.warn('[Migration] ⚠️  hand_biometrics migration error:', err.message);
    // Non-fatal — server continues even if migration fails
  }

  // Also ensure encrypted_sessions table exists (used by transferRoutes.js /upload-staged, /grab, /ungrab, /status)
  try {
    await pool.execute(`
      CREATE TABLE IF NOT EXISTS \`encrypted_sessions\` (
        \`id\`                INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
        \`session_id\`        VARCHAR(128) NOT NULL UNIQUE,
        \`sender_id\`         VARCHAR(128) NOT NULL,
        \`receiver_id\`       VARCHAR(128) NULL,
        \`file_name\`         VARCHAR(512) NOT NULL,
        \`file_path\`         VARCHAR(1024) NULL,
        \`file_size_bytes\`   BIGINT UNSIGNED NOT NULL DEFAULT 0,
        \`mime_type\`         VARCHAR(255) NULL,
        \`status\`            VARCHAR(64) NOT NULL DEFAULT 'STAGED_FOR_TRANSFER',
        \`subject\`           VARCHAR(512) NULL,
        \`sender_verified\`   BOOLEAN NOT NULL DEFAULT FALSE,
        \`receiver_verified\` BOOLEAN NOT NULL DEFAULT FALSE,
        \`transferred_at\`    DATETIME NULL,
        \`created_at\`        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        \`updated_at\`        TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
        \`expires_at\`        DATETIME NULL,
        INDEX \`idx_enc_sender\` (\`sender_id\`(64)),
        INDEX \`idx_enc_status\` (\`status\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
    `);
    console.log('[Migration] ✅ encrypted_sessions table verified/created.');
  } catch (encErr) {
    console.warn('[Migration] ⚠️  encrypted_sessions migration error:', encErr.message);
  }
}

// Run if called directly
if (require.main === module) {
  migrateHandBiometrics()
    .then(() => process.exit(0))
    .catch(err => { console.error(err.message); process.exit(1); });
}

module.exports = { migrateHandBiometrics };
