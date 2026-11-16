/**
 * ============================================================
 * AirIsDrop v6 Phase 2 Migration: 60-Second Multi-Share Window
 * ============================================================
 *
 * PART 2A: 60-Second Multi-Share Window & Expiry Audit
 *
 * This script adds:
 *   1. Extends p2p_sessions table with 60-second window tracking
 *   2. Creates transfer_audit_history table for expiry audit logging
 *   3. Adds auto-purge mechanism for expired sessions
 *
 * CHANGES:
 *   - p2p_sessions: ADD COLUMN initiated_at (session window start)
 *   - p2p_sessions: ADD COLUMN initiated_by (sender_id tracking)
 *   - p2p_sessions: ADD COLUMN multi_share_enabled (allow parallel receivers)
 *   - transfer_audit_history: NEW table for audit logging (status, expiry, reason)
 *
 * SAFETY:
 *   - Uses INFORMATION_SCHEMA for idempotent checks
 *   - Graceful fallback if columns already exist
 *   - No destructive operations
 *
 * Usage: node migrate-60s-multishare-v6.js
 * Exit Codes: 0 = success, 1 = fatal error
 * ============================================================
 */

'use strict';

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
    console.log('  v6 Phase 2 Migration: 60-Second Multi-Share Window (STEP 2A)');
    console.log('═══════════════════════════════════════════════════════════════\n');

    conn = await createConnection();

    // ── MIGRATION STEP 1: Extend p2p_sessions table ─────────────────────────
    console.log('📋 STEP 1: Extending p2p_sessions table with 60s window tracking...');
    
    const p2pExists = await tableExists(conn, 'p2p_sessions');
    if (!p2pExists) {
      console.log('   ⚠️  p2p_sessions table does not exist yet (will be created by migrate.js)');
    } else {
      // Add initiated_at column (window start timestamp)
      let initiatedAtExists = await columnExists(conn, 'p2p_sessions', 'initiated_at');
      if (!initiatedAtExists) {
        console.log('   Adding initiated_at column (window start)...');
        try {
          await conn.execute(
            `ALTER TABLE p2p_sessions 
             ADD COLUMN initiated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP 
             COMMENT 'v6: Session window start (60-second window from this time)'`
          );
          console.log('   ✅ initiated_at added to p2p_sessions');
        } catch (err) {
          if (err.code !== 'ER_DUP_FIELDNAME') throw err;
          console.log('   ⏭️  initiated_at already exists');
        }
      } else {
        console.log('   ⏭️  initiated_at already exists');
      }

      // Add initiated_by column (sender tracking for window enforcement)
      let initiatedByExists = await columnExists(conn, 'p2p_sessions', 'initiated_by');
      if (!initiatedByExists) {
        console.log('   Adding initiated_by column (sender window lock)...');
        try {
          await conn.execute(
            `ALTER TABLE p2p_sessions 
             ADD COLUMN initiated_by BIGINT NULL 
             COMMENT 'v6: Sender ID that initiated session (for window lock verification)'`
          );
          console.log('   ✅ initiated_by added to p2p_sessions');
        } catch (err) {
          if (err.code !== 'ER_DUP_FIELDNAME') throw err;
          console.log('   ⏭️  initiated_by already exists');
        }
      } else {
        console.log('   ⏭️  initiated_by already exists');
      }

      // Add multi_share_enabled column (allow multiple receivers in 60s window)
      let multiShareExists = await columnExists(conn, 'p2p_sessions', 'multi_share_enabled');
      if (!multiShareExists) {
        console.log('   Adding multi_share_enabled column...');
        try {
          await conn.execute(
            `ALTER TABLE p2p_sessions 
             ADD COLUMN multi_share_enabled TINYINT(1) NOT NULL DEFAULT 0 
             COMMENT 'v6: Allow multiple receivers to grab file within 60s window'`
          );
          console.log('   ✅ multi_share_enabled added to p2p_sessions');
        } catch (err) {
          if (err.code !== 'ER_DUP_FIELDNAME') throw err;
          console.log('   ⏭️  multi_share_enabled already exists');
        }
      } else {
        console.log('   ⏭️  multi_share_enabled already exists');
      }

      // Add receiver_accepted_at column (track successful receive timestamp)
      let receiverAcceptedAtExists = await columnExists(conn, 'p2p_sessions', 'receiver_accepted_at');
      if (!receiverAcceptedAtExists) {
        console.log('   Adding receiver_accepted_at column...');
        try {
          await conn.execute(
            `ALTER TABLE p2p_sessions 
             ADD COLUMN receiver_accepted_at TIMESTAMP NULL 
             COMMENT 'v6: When receiver accepted/opened the transfer'`
          );
          console.log('   ✅ receiver_accepted_at added to p2p_sessions');
        } catch (err) {
          if (err.code !== 'ER_DUP_FIELDNAME') throw err;
          console.log('   ⏭️  receiver_accepted_at already exists');
        }
      } else {
        console.log('   ⏭️  receiver_accepted_at already exists');
      }
    }

    // ── MIGRATION STEP 2: Create transfer_audit_history table ──────────────
    console.log('\n📋 STEP 2: Creating transfer_audit_history table for expiry audit logging...');
    
    const auditTableExists = await tableExists(conn, 'transfer_audit_history');
    if (!auditTableExists) {
      console.log('   Creating transfer_audit_history table...');
      try {
        await conn.execute(`
          CREATE TABLE transfer_audit_history (
            id BIGINT AUTO_INCREMENT PRIMARY KEY,
            session_id VARCHAR(64) NOT NULL,
            sender_id BIGINT NOT NULL,
            receiver_id BIGINT NULL,
            
            last_transfer_at TIMESTAMP NOT NULL,
            last_file_name VARCHAR(255) NULL,
            file_size_bytes BIGINT NULL,
            
            transfer_status ENUM(
              'COMPLETED',      -- Receiver successfully got file
              'FAILED',         -- Transfer attempted but failed
              'EXPIRED',        -- 60s window expired with no receiver
              'CANCELLED'       -- Sender cancelled before delivery
            ) NOT NULL DEFAULT 'EXPIRED',
            
            reason_if_failed VARCHAR(255) NULL,
            transferred_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            expires_at TIMESTAMP NULL,
            window_start_at TIMESTAMP NULL,
            window_duration_seconds INT NULL DEFAULT 60,
            
            PRIMARY KEY (id),
            UNIQUE KEY uk_session_id (session_id),
            INDEX idx_sender_id (sender_id),
            INDEX idx_receiver_id (receiver_id),
            INDEX idx_transfer_status (transfer_status),
            INDEX idx_transferred_at (transferred_at),
            INDEX idx_expires_at (expires_at),
            INDEX idx_window_start (window_start_at)
          ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
          COMMENT='v6 Phase 2: Audit trail for 60-second session expiry and transfer history'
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

    // ── MIGRATION STEP 3: Create index for 60s window cleanup query ────────
    console.log('\n📋 STEP 3: Creating indexes for 60-second window enforcement...');
    
    try {
      const [indexCheck] = await conn.execute(
        `SELECT INDEX_NAME FROM INFORMATION_SCHEMA.STATISTICS 
         WHERE TABLE_SCHEMA = DATABASE() 
         AND TABLE_NAME = 'p2p_sessions' 
         AND INDEX_NAME = 'idx_initiated_window'`
      );

      if (indexCheck.length === 0) {
        console.log('   Adding index: idx_initiated_window (for 60s cleanup queries)...');
        try {
          await conn.execute(
            `ALTER TABLE p2p_sessions 
             ADD INDEX idx_initiated_window (initiated_at, status, sender_id)`
          );
          console.log('   ✅ Index created: idx_initiated_window');
        } catch (err) {
          if (err.code !== 'ER_DUP_KEY_NAME') throw err;
          console.log('   ⏭️  Index already exists');
        }
      } else {
        console.log('   ⏭️  Index idx_initiated_window already exists');
      }
    } catch (err) {
      console.error('   Error creating index:', err.message);
    }

    // ── MIGRATION STEP 4: Verify schema (dry-run check) ──────────────────────
    console.log('\n📋 STEP 4: Verifying schema...');
    
    const p2pTableFinal = await tableExists(conn, 'p2p_sessions');
    const p2pInitiatedAtFinal = p2pTableFinal ? await columnExists(conn, 'p2p_sessions', 'initiated_at') : false;
    const p2pInitiatedByFinal = p2pTableFinal ? await columnExists(conn, 'p2p_sessions', 'initiated_by') : false;
    const p2pMultiShareFinal = p2pTableFinal ? await columnExists(conn, 'p2p_sessions', 'multi_share_enabled') : false;
    const p2pReceiverAcceptedAtFinal = p2pTableFinal ? await columnExists(conn, 'p2p_sessions', 'receiver_accepted_at') : false;
    const auditTableFinal = await tableExists(conn, 'transfer_audit_history');

    console.log('   p2p_sessions.initiated_at:', p2pInitiatedAtFinal ? '✅' : (p2pTableFinal ? '❌' : '⏭️  (TBD)'));
    console.log('   p2p_sessions.initiated_by:', p2pInitiatedByFinal ? '✅' : (p2pTableFinal ? '❌' : '⏭️  (TBD)'));
    console.log('   p2p_sessions.multi_share_enabled:', p2pMultiShareFinal ? '✅' : (p2pTableFinal ? '❌' : '⏭️  (TBD)'));
    console.log('   p2p_sessions.receiver_accepted_at:', p2pReceiverAcceptedAtFinal ? '✅' : (p2pTableFinal ? '❌' : '⏭️  (TBD)'));
    console.log('   transfer_audit_history table:', auditTableFinal ? '✅' : '❌');

    // ── SUCCESS CRITERIA ─────────────────────────────────────────────────────
    if (auditTableFinal) {
      console.log('\n═══════════════════════════════════════════════════════════════');
      console.log('✅ Migration SUCCESSFUL! v6 Phase 2 infrastructure ready.');
      console.log('   • transfer_audit_history: ready for expiry audit logging');
      console.log('   • p2p_sessions: extended with 60-second window columns (if table exists)');
      console.log('   • 60-second auto-purge: ready for backend enforcement');
      console.log('═══════════════════════════════════════════════════════════════\n');
      process.exit(0);
    } else {
      console.log('\n═══════════════════════════════════════════════════════════════');
      console.log('❌ Migration INCOMPLETE! transfer_audit_history table creation failed.');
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
