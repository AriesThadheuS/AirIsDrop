/**
 * ============================================================
 * AirIsDrop — Create P2P Sessions Table with Encryption Support
 * ============================================================
 * 
 * Creates the p2p_sessions table with encryption_key and file_metadata
 * columns for end-to-end encrypted file transfers.
 * 
 * Usage: node create-p2p-sessions-table.js
 * ============================================================
 */

'use strict';

// Load environment variables
require('dotenv').config({
  path: require('path').join(__dirname, '.env'),
  override: false,
  quiet: true,
});

const mysql = require('./config/mysql');

async function createTable() {
  console.log('=== AirIsDrop P2P Sessions Table Creation ===\n');
  
  try {
    console.log('📋 Checking if table exists...');
    
    const [tables] = await mysql.query(`
      SELECT TABLE_NAME 
      FROM INFORMATION_SCHEMA.TABLES 
      WHERE TABLE_SCHEMA = DATABASE() 
        AND TABLE_NAME = 'p2p_sessions'
    `);
    
    if (tables.length > 0) {
      console.log('✅ Table p2p_sessions already exists.');
      console.log('\n🔧 Adding encryption columns if missing...');
      
      const [columns] = await mysql.query(`
        SELECT COLUMN_NAME 
        FROM INFORMATION_SCHEMA.COLUMNS 
        WHERE TABLE_SCHEMA = DATABASE() 
          AND TABLE_NAME = 'p2p_sessions' 
          AND COLUMN_NAME IN ('encryption_key', 'file_metadata')
      `);
      
      const existingColumns = columns.map(c => c.COLUMN_NAME);
      
      if (!existingColumns.includes('encryption_key')) {
        console.log('   Adding encryption_key column...');
        await mysql.query(`
          ALTER TABLE p2p_sessions 
          ADD COLUMN encryption_key TEXT NULL 
          COMMENT 'Base64-encoded AES-GCM 256-bit encryption key'
        `);
        console.log('   ✅ encryption_key added');
      } else {
        console.log('   ⏭️  encryption_key already exists');
      }
      
      if (!existingColumns.includes('file_metadata')) {
        console.log('   Adding file_metadata column...');
        await mysql.query(`
          ALTER TABLE p2p_sessions 
          ADD COLUMN file_metadata JSON NULL 
          COMMENT 'File name, size, MIME type, total chunks'
        `);
        console.log('   ✅ file_metadata added');
      } else {
        console.log('   ⏭️  file_metadata already exists');
      }
      
      console.log('\n✅ Table is ready for encrypted transfers!');
      process.exit(0);
    }
    
    console.log('📝 Creating p2p_sessions table...\n');
    
    await mysql.query(`
      CREATE TABLE p2p_sessions (
        id INT AUTO_INCREMENT PRIMARY KEY,
        session_id VARCHAR(64) NOT NULL UNIQUE,
        sender_uid VARCHAR(36) NULL COMMENT 'UUID from users.user_id',
        receiver_uid VARCHAR(36) NULL COMMENT 'UUID from users.user_id',
        status ENUM('INITIALIZED', 'INITIATED', 'CONNECTED', 'TRANSFERRING', 'COMPLETED', 'FAILED', 'EXPIRED') 
          NOT NULL DEFAULT 'INITIALIZED',
        signal_type ENUM('ULTRASONIC_FSK', 'QR_CODE', 'NFC', 'MANUAL') 
          DEFAULT 'ULTRASONIC_FSK',
        encryption_key TEXT NULL 
          COMMENT 'Base64-encoded AES-GCM 256-bit encryption key',
        file_metadata JSON NULL 
          COMMENT 'File name, size, MIME type, total chunks',
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        expires_at TIMESTAMP NULL,
        completed_at TIMESTAMP NULL,
        INDEX idx_session_id (session_id),
        INDEX idx_status (status),
        INDEX idx_sender_receiver (sender_uid, receiver_uid),
        INDEX idx_session_status_expiry (session_id, status, expires_at)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
        COMMENT='P2P WebRTC sessions with E2E encryption support'
    `);
    
    console.log('✅ Table created successfully!\n');
    console.log('📊 Schema details:');
    console.log('   - Primary key: id (AUTO_INCREMENT)');
    console.log('   - Session ID: session_id (VARCHAR 64, UNIQUE)');
    console.log('   - User IDs: sender_uid, receiver_uid (VARCHAR 36, UUID)');
    console.log('   - Status: ENUM with 7 states');
    console.log('   - Signal type: ENUM (ULTRASONIC_FSK, QR_CODE, NFC, MANUAL)');
    console.log('   - Encryption: encryption_key (TEXT, NULL)');
    console.log('   - Metadata: file_metadata (JSON, NULL)');
    console.log('   - Indexes: 4 indexes for query optimization');
    console.log('   - No foreign keys (UUID-based, soft reference)\n');
    
    // Verify table structure
    const [schema] = await mysql.query(`
      SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE, COLUMN_KEY, COLUMN_COMMENT
      FROM INFORMATION_SCHEMA.COLUMNS
      WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'p2p_sessions'
      ORDER BY ORDINAL_POSITION
    `);
    
    console.log('🔍 Table columns:');
    schema.forEach(col => {
      const nullable = col.IS_NULLABLE === 'YES' ? 'NULL' : 'NOT NULL';
      const key = col.COLUMN_KEY ? ` [${col.COLUMN_KEY}]` : '';
      const comment = col.COLUMN_COMMENT ? ` // ${col.COLUMN_COMMENT}` : '';
      console.log(`   ${col.COLUMN_NAME}: ${col.DATA_TYPE} (${nullable})${key}${comment}`);
    });
    
    console.log('\n✅ Table creation completed successfully!');
    console.log('\n📝 Next steps:');
    console.log('   1. Update server/routes/p2pRoutes.js to use this table');
    console.log('   2. Test encrypted transfer with dual-browser setup');
    console.log('   3. Restart PM2: pm2 restart airisdrop-server --update-env\n');
    
    process.exit(0);
    
  } catch (err) {
    console.error('\n❌ Table creation failed:', err.message);
    console.error('   Error code:', err.code);
    console.error('   SQL State:', err.sqlState);
    if (err.sql) {
      console.error('   SQL:', err.sql);
    }
    process.exit(1);
  }
}

// Run table creation
createTable();
