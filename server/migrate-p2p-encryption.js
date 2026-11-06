/**
 * ============================================================
 * AirIsDrop — Database Migration: P2P Encryption Support
 * ============================================================
 * 
 * Adds encryption_key and file_metadata columns to p2p_sessions table
 * to support end-to-end encrypted file transfers.
 * 
 * Usage: node migrate-p2p-encryption.js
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

async function migrate() {
  console.log('=== AirIsDrop P2P Encryption Schema Migration ===\n');
  
  try {
    console.log('📋 Checking current schema...');
    
    // Check if columns already exist
    const [columns] = await mysql.query(`
      SELECT COLUMN_NAME 
      FROM INFORMATION_SCHEMA.COLUMNS 
      WHERE TABLE_SCHEMA = DATABASE() 
        AND TABLE_NAME = 'p2p_sessions' 
        AND COLUMN_NAME IN ('encryption_key', 'file_metadata')
    `);
    
    const existingColumns = columns.map(c => c.COLUMN_NAME);
    console.log('   Existing columns:', existingColumns.length > 0 ? existingColumns.join(', ') : 'none');
    
    if (existingColumns.includes('encryption_key') && existingColumns.includes('file_metadata')) {
      console.log('✅ Migration already applied. Columns exist.');
      process.exit(0);
    }
    
    console.log('\n🔧 Applying schema migration...');
    
    // Add encryption_key column if not exists
    if (!existingColumns.includes('encryption_key')) {
      console.log('   Adding column: encryption_key (TEXT)');
      await mysql.query(`
        ALTER TABLE p2p_sessions 
        ADD COLUMN encryption_key TEXT NULL 
        COMMENT 'Base64-encoded AES-GCM 256-bit encryption key'
      `);
      console.log('   ✅ encryption_key column added');
    } else {
      console.log('   ⏭️  encryption_key column already exists');
    }
    
    // Add file_metadata column if not exists
    if (!existingColumns.includes('file_metadata')) {
      console.log('   Adding column: file_metadata (JSON)');
      await mysql.query(`
        ALTER TABLE p2p_sessions 
        ADD COLUMN file_metadata JSON NULL 
        COMMENT 'File name, size, MIME type, total chunks'
      `);
      console.log('   ✅ file_metadata column added');
    } else {
      console.log('   ⏭️  file_metadata column already exists');
    }
    
    // Add index for faster session lookups
    console.log('\n📊 Creating performance index...');
    try {
      await mysql.query(`
        CREATE INDEX idx_session_status_expiry 
        ON p2p_sessions (session_id, status, expires_at)
      `);
      console.log('   ✅ Index created: idx_session_status_expiry');
    } catch (indexErr) {
      if (indexErr.code === 'ER_DUP_KEYNAME') {
        console.log('   ⏭️  Index already exists: idx_session_status_expiry');
      } else {
        console.warn('   ⚠️  Index creation failed (non-critical):', indexErr.message);
      }
    }
    
    // Verify migration
    console.log('\n🔍 Verifying migration...');
    const [finalColumns] = await mysql.query(`
      SELECT COLUMN_NAME, DATA_TYPE, IS_NULLABLE, COLUMN_COMMENT 
      FROM INFORMATION_SCHEMA.COLUMNS 
      WHERE TABLE_SCHEMA = DATABASE() 
        AND TABLE_NAME = 'p2p_sessions' 
        AND COLUMN_NAME IN ('encryption_key', 'file_metadata')
      ORDER BY COLUMN_NAME
    `);
    
    console.log('   Migration verification:');
    finalColumns.forEach(col => {
      console.log(`   - ${col.COLUMN_NAME}: ${col.DATA_TYPE} (${col.IS_NULLABLE === 'YES' ? 'NULL' : 'NOT NULL'})`);
      if (col.COLUMN_COMMENT) {
        console.log(`     Comment: ${col.COLUMN_COMMENT}`);
      }
    });
    
    console.log('\n✅ Migration completed successfully!');
    console.log('\n📝 Next steps:');
    console.log('   1. Update server/routes/p2pRoutes.js to handle encryption_key');
    console.log('   2. Test encrypted transfer with dual-browser setup');
    console.log('   3. Restart PM2: pm2 restart airisdrop-server --update-env\n');
    
    process.exit(0);
    
  } catch (err) {
    console.error('\n❌ Migration failed:', err.message);
    console.error('   Error code:', err.code);
    console.error('   SQL State:', err.sqlState);
    if (err.sql) {
      console.error('   SQL:', err.sql);
    }
    process.exit(1);
  }
}

// Run migration
migrate();
