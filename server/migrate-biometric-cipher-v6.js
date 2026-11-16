/**
 * ============================================================
 * AirIsDrop v6 Biometric Cipher Key Migration
 * ============================================================
 *
 * PART 1A-3: Safe Idempotent MySQL Migration
 *
 * This script adds:
 *   1. biometric_cipher_key VARCHAR(255) UNIQUE to users table
 *   2. biometric_cipher_key + cipher_salt columns to hand_biometrics table
 *   3. transfer_audit_history table for tracking expired/completed transfers
 *
 * SAFETY MECHANISMS:
 *   - Uses INFORMATION_SCHEMA to check for column/table existence before ALTER/CREATE
 *   - All ALTER TABLE statements are idempotent (re-run without errors)
 *   - Graceful fallback if columns already exist
 *   - No DROP statements (non-destructive)
 *   - Connection pooling via mysql2/promise
 *
 * Usage: node migrate-biometric-cipher-v6.js
 *
 * Exit Codes:
 *   0 = Success (new columns/table created or already exist)
 *   1 = Fatal error (DB connection failed, schema conflict, etc.)
 * ============================================================
 */

'use strict';

// Load environment variables
require('dotenv').config({
  path: require('path').join(__dirname, '.env'),
  override: false,
  quiet: true,
});

const mysql = require('mysql2/promise');
const path = require('path');

// ── SAFE MYSQL CONNECTION ────────────────────────────────────────────────────
async function createConnection() {
  try {
    const conn = await mysql.createConnection({
      host: process.env.DB_HOST || '127.0.0.1',
      port: parseInt(process.env.DB_PORT || '3306', 10),
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD || '',
      database: process.env.DB_NAME || 'airisdrop',
      multipleStatements: false,
      supportBigNumbers: true,
      bigNumberStrings: true,
      charset: 'utf8mb4',
    });
    
    console.log(`✅ Connected to MySQL: ${process.env.DB_USER}@${process.env.DB_HOST}:${process.env.DB_PORT}/${process.env.DB_NAME}`);
    return conn;
  } catch (err) {
    console.error('❌ FATAL: Could not connect to MySQL:', err.message);
    process.exit(1);
  }
}

// ── CHECK IF COLUMN EXISTS (IDEMPOTENT) ──────────────────────────────────────
async function columnExists(conn, tableName, columnName) {
  try {
    const [rows] = await conn.execute(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS 
       WHERE TABLE_SCHEMA = DATABASE() 
         AND TABLE_NAME = ? 
         AND COLUMN_NAME = ?`,
      [tableName, columnName]
    );
    return rows.length > 0;
  } catch (err) {
    console.error(`   Error checking column ${tableName}.${columnName}:`, err.message);
    return false;
  }
}

// ── CHECK IF TABLE EXISTS (IDEMPOTENT) ───────────────────────────────────────
async function tableExists(conn, tableName) {
  try {
    const [rows] = await conn.execute(
      `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES 
       WHERE TABLE_SCHEMA = DATABASE() 
         AND TABLE_NAME = ?`,
      [tableName]
    );
    return rows.length > 0;
  } catch (err) {
    console.error(`   Error checking table ${tableName}:`, err.message);
    return false;
  }
}

// ── MAIN MIGRATION LOGIC ─────────────────────────────────────────────────────
async function migrate() {
  let conn;
  
  try {
    console.log('\n═══════════════════════════════════════════════════════════════');
    console.log('  AirIsDrop v6 Biometric Cipher Key Migration (Idempotent)');
    console.log('═══════════════════════════════════════════════════════════════\n');

    conn = await createConnection();

    // ── MIGRATION STEP 1: Add biometric_cipher_key to users table ────────────
    console.log('📋 STEP 1: Migrating users table...');
    
    let usersBiometricKeyExists = await columnExists(conn, 'users', 'biometric_cipher_key');
    if (!usersBiometricKeyExists) {
      console.log('   Adding biometric_cipher_key column...');
      try {
        await conn.execute(
          `ALTER TABLE users 
           ADD COLUMN biometric_cipher_key VARCHAR(255) NULL UNIQUE 
           COMMENT 'v6: High-entropy cipher key (64-96 chars) derived from biometric signature'`
        );
        console.log('   ✅ biometric_cipher_key added to users table');
      } catch (err) {
        if (err.code === 'ER_DUP_FIELDNAME') {
          console.log('   ⏭️  biometric_cipher_key already exists (duplicate name error)');
        } else {
          throw err;
        }
      }
    } else {
      console.log('   ⏭️  biometric_cipher_key already exists');
    }

    // ── MIGRATION STEP 2: Add columns to hand_biometrics table ──────────────
    console.log('\n📋 STEP 2: Migrating hand_biometrics table...');
    
    const bioMetricsExists = await tableExists(conn, 'hand_biometrics');
    if (!bioMetricsExists) {
      console.log('   ⚠️  hand_biometrics table does not exist (will be created on first enrollment)');
    } else {
      let bioCipherKeyExists = await columnExists(conn, 'hand_biometrics', 'biometric_cipher_key');
      if (!bioCipherKeyExists) {
        console.log('   Adding biometric_cipher_key column...');
        try {
          await conn.execute(
            `ALTER TABLE hand_biometrics 
             ADD COLUMN biometric_cipher_key VARCHAR(255) NULL 
             COMMENT 'v6: High-entropy cipher key from registration'`
          );
          console.log('   ✅ biometric_cipher_key added to hand_biometrics table');
        } catch (err) {
          if (err.code !== 'ER_DUP_FIELDNAME') throw err;
          console.log('   ⏭️  biometric_cipher_key already exists');
        }
      } else {
        console.log('   ⏭️  biometric_cipher_key already exists');
      }

      let cipherSaltExists = await columnExists(conn, 'hand_biometrics', 'cipher_salt');
      if (!cipherSaltExists) {
        console.log('   Adding cipher_salt column...');
        try {
          await conn.execute(
            `ALTER TABLE hand_biometrics 
             ADD COLUMN cipher_salt VARCHAR(64) NULL 
             COMMENT 'v6: Random salt used for PBKDF2 key derivation (32 hex chars = 16 bytes)'`
          );
          console.log('   ✅ cipher_salt added to hand_biometrics table');
        } catch (err) {
          if (err.code !== 'ER_DUP_FIELDNAME') throw err;
          console.log('   ⏭️  cipher_salt already exists');
        }
      } else {
        console.log('   ⏭️  cipher_salt already exists');
      }
    }

    // ── MIGRATION STEP 3: Create transfer_audit_history table (IDEMPOTENT) ──
    console.log('\n📋 STEP 3: Creating transfer_audit_history table...');
    
    const auditTableExists = await tableExists(conn, 'transfer_audit_history');
    if (!auditTableExists) {
      console.log('   Creating transfer_audit_history table...');
      try {
        await conn.execute(`
          CREATE TABLE transfer_audit_history (
            id INT AUTO_INCREMENT,
            session_id VARCHAR(64) NOT NULL UNIQUE,
            sender_uid VARCHAR(36) NOT NULL,
            receiver_uid VARCHAR(36) NULL,
            last_transfer_at TIMESTAMP NOT NULL,
            last_file_name VARCHAR(255) NULL,
            file_size_bytes BIGINT NULL,
            transfer_status ENUM('COMPLETED', 'FAILED', 'EXPIRED', 'CANCELLED') 
              NOT NULL DEFAULT 'COMPLETED',
            reason_if_failed VARCHAR(255) NULL,
            transferred_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            expires_at TIMESTAMP NULL,
            
            PRIMARY KEY (id),
            UNIQUE KEY uk_session_id (session_id),
            INDEX idx_sender_uid (sender_uid),
            INDEX idx_receiver_uid (receiver_uid),
            INDEX idx_transfer_status (transfer_status),
            INDEX idx_transferred_at (transferred_at),
            INDEX idx_expires_at (expires_at)
          ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        `);
        console.log('   ✅ transfer_audit_history table created');
      } catch (err) {
        if (err.code === 'ER_TABLE_EXISTS_ERROR') {
          console.log('   ⏭️  transfer_audit_history already exists');
        } else {
          throw err;
        }
      }
    } else {
      console.log('   ⏭️  transfer_audit_history already exists');
    }

    // ── MIGRATION STEP 4: Verify schema (dry-run check) ──────────────────────
    console.log('\n📋 STEP 4: Verifying schema...');
    
    const usersCipherKeyFinal = await columnExists(conn, 'users', 'biometric_cipher_key');
    const bioTableExists = await tableExists(conn, 'hand_biometrics');
    const biosCipherKeyFinal = bioTableExists ? await columnExists(conn, 'hand_biometrics', 'biometric_cipher_key') : false;
    const biosCipherSaltFinal = bioTableExists ? await columnExists(conn, 'hand_biometrics', 'cipher_salt') : false;
    const auditTableFinal = await tableExists(conn, 'transfer_audit_history');

    console.log('   users.biometric_cipher_key:', usersCipherKeyFinal ? '✅' : '❌');
    console.log('   hand_biometrics table:', bioTableExists ? '✅ (will get columns on first enrollment)' : '⏭️  (created on first enrollment)');
    console.log('   hand_biometrics.biometric_cipher_key:', biosCipherKeyFinal ? '✅' : (bioTableExists ? '❌' : '⏭️  (TBD)'));
    console.log('   hand_biometrics.cipher_salt:', biosCipherSaltFinal ? '✅' : (bioTableExists ? '❌' : '⏭️  (TBD)'));
    console.log('   transfer_audit_history table:', auditTableFinal ? '✅' : '❌');

    // ── SUCCESS CRITERIA: users table + transfer_audit_history table + helpers ready
    // hand_biometrics columns are optional here since table will be created on first enrollment
    if (usersCipherKeyFinal && auditTableFinal) {
      console.log('\n═══════════════════════════════════════════════════════════════');
      console.log('✅ Migration SUCCESSFUL! Core v6 biometric cipher infrastructure ready.');
      console.log('   • users.biometric_cipher_key: ready for enrollment');
      console.log('   • transfer_audit_history: ready for audit logging');
      console.log('   • hand_biometrics columns: will be created on first user enrollment');
      console.log('═══════════════════════════════════════════════════════════════\n');
      process.exit(0);
    } else {
      console.log('\n═══════════════════════════════════════════════════════════════');
      console.log('❌ Migration INCOMPLETE! Critical components missing.');
      console.log('═══════════════════════════════════════════════════════════════\n');
      process.exit(1);
    }

  } catch (err) {
    console.error('\n❌ MIGRATION FAILED:', err.message);
    console.error('\nStack trace:', err.stack);
    process.exit(1);
  } finally {
    if (conn) {
      try {
        await conn.end();
        console.log('(Connection closed)\n');
      } catch (err) {
        console.error('Error closing connection:', err.message);
      }
    }
  }
}

// ── RUN MIGRATION ────────────────────────────────────────────────────────────
migrate();
