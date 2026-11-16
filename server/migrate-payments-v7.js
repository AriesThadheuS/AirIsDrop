/**
 * ============================================================
 * AirIsDrop v7 Payment System Migration
 * ============================================================
 *
 * PART 2A: Safe Idempotent MySQL Migration
 *
 * This script adds:
 *   1. plan_tier VARCHAR(50) to users table (FREE/PRO/ENTERPRISE)
 *   2. plan_expires_at TIMESTAMP to users table (subscription expiry)
 *   3. payment_transactions table for tracking all payments
 *
 * PRICING TIERS:
 *   • FREE: $0/month (5 transfers, 100MB storage, forever)
 *   • PRO: $9.99/month (100 transfers, 5GB storage, 30-day auto-renew)
 *   • ENTERPRISE: $29.99/month (unlimited, 50GB storage, 30-day auto-renew)
 *
 * SAFETY MECHANISMS:
 *   - Uses INFORMATION_SCHEMA to check for column/table existence before ALTER/CREATE
 *   - All ALTER TABLE statements are idempotent (re-run without errors)
 *   - Graceful fallback if columns already exist
 *   - No DROP statements (non-destructive)
 *   - Connection pooling via mysql2/promise
 *
 * Usage: node migrate-payments-v7.js
 *
 * Exit Codes:
 *   0 = Success (new columns/table created or already exist)
 *   1 = Fatal error (DB connection failed, schema conflict, etc.)
 * ============================================================
 */

'use strict';

// Load environment variables
const path = require('path');
const dotenv = require('dotenv');
const fs = require('fs');

// Try to load .env first, then .env.production as fallback
let envPath = path.join(__dirname, '.env');
if (!fs.existsSync(envPath)) {
  envPath = path.join(__dirname, '..', '.env.production');
}

dotenv.config({
  path: envPath,
  override: false,
  quiet: true,
});

const mysql = require('mysql2/promise');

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
    console.log('  AirIsDrop v7 Payment System Migration (Idempotent)');
    console.log('═══════════════════════════════════════════════════════════════\n');

    conn = await createConnection();

    // ── MIGRATION STEP 1: Add plan_tier to users table ───────────────────────
    console.log('📋 STEP 1: Migrating users table...');
    
    let planTierExists = await columnExists(conn, 'users', 'plan_tier');
    if (!planTierExists) {
      console.log('   Adding plan_tier column...');
      try {
        await conn.execute(
          `ALTER TABLE users 
           ADD COLUMN plan_tier VARCHAR(50) NULL DEFAULT 'FREE'
           COMMENT 'v7: User subscription tier (FREE|PRO|ENTERPRISE)'`
        );
        console.log('   ✅ plan_tier added to users table');
      } catch (err) {
        if (err.code === 'ER_DUP_FIELDNAME') {
          console.log('   ⏭️  plan_tier already exists (duplicate name error)');
        } else {
          throw err;
        }
      }
    } else {
      console.log('   ⏭️  plan_tier already exists');
    }

    // ── MIGRATION STEP 2: Add plan_expires_at to users table ────────────────
    console.log('   Adding plan_expires_at column...');
    
    let planExpiresAtExists = await columnExists(conn, 'users', 'plan_expires_at');
    if (!planExpiresAtExists) {
      try {
        await conn.execute(
          `ALTER TABLE users 
           ADD COLUMN plan_expires_at TIMESTAMP NULL
           COMMENT 'v7: Plan subscription expiry (NULL = never expires for FREE tier)'`
        );
        console.log('   ✅ plan_expires_at added to users table');
      } catch (err) {
        if (err.code === 'ER_DUP_FIELDNAME') {
          console.log('   ⏭️  plan_expires_at already exists (duplicate name error)');
        } else {
          throw err;
        }
      }
    } else {
      console.log('   ⏭️  plan_expires_at already exists');
    }

    // ── MIGRATION STEP 3: Create payment_transactions table ──────────────────
    console.log('\n📋 STEP 2: Creating payment_transactions table...');
    
    const paymentsTableExists = await tableExists(conn, 'payment_transactions');
    if (!paymentsTableExists) {
      console.log('   Creating payment_transactions table...');
      try {
        await conn.execute(`
          CREATE TABLE payment_transactions (
            id INT AUTO_INCREMENT,
            user_id CHAR(36) COLLATE utf8mb4_0900_ai_ci NOT NULL,
            plan_name VARCHAR(100) NOT NULL,
            plan_tier VARCHAR(50) NOT NULL,
            payment_method VARCHAR(50) NOT NULL COMMENT 'razorpay|stripe',
            amount DECIMAL(10,2) NOT NULL,
            currency VARCHAR(3) NOT NULL DEFAULT 'USD',
            gateway_order_id VARCHAR(255) NULL COMMENT 'Razorpay order_id or Stripe session_id',
            gateway_payment_id VARCHAR(255) NULL COMMENT 'Razorpay payment_id or Stripe payment_intent_id',
            status VARCHAR(50) NOT NULL DEFAULT 'pending' 
              COMMENT 'pending|processing|verified|failed|expired',
            failure_reason VARCHAR(255) NULL,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            verified_at TIMESTAMP NULL,
            expires_at TIMESTAMP NULL COMMENT 'v7: Session window expiry (60 seconds)',
            
            PRIMARY KEY (id),
            INDEX idx_user_id (user_id),
            INDEX idx_gateway_order_id (gateway_order_id),
            INDEX idx_gateway_payment_id (gateway_payment_id),
            INDEX idx_status (status),
            INDEX idx_created_at (created_at),
            INDEX idx_verified_at (verified_at),
            INDEX idx_plan_tier (plan_tier),
            CONSTRAINT fk_user_id FOREIGN KEY (user_id) 
              REFERENCES users(user_id) ON DELETE CASCADE
          ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci
        `);
        console.log('   ✅ payment_transactions table created');
      } catch (err) {
        if (err.code === 'ER_TABLE_EXISTS_ERROR') {
          console.log('   ⏭️  payment_transactions already exists');
        } else {
          throw err;
        }
      }
    } else {
      console.log('   ⏭️  payment_transactions already exists');
    }

    // ── MIGRATION STEP 4: Verify schema (dry-run check) ──────────────────────
    console.log('\n📋 STEP 3: Verifying schema...');
    
    const planTierFinal = await columnExists(conn, 'users', 'plan_tier');
    const planExpiresAtFinal = await columnExists(conn, 'users', 'plan_expires_at');
    const paymentsTableFinal = await tableExists(conn, 'payment_transactions');

    console.log('   users.plan_tier:', planTierFinal ? '✅' : '❌');
    console.log('   users.plan_expires_at:', planExpiresAtFinal ? '✅' : '❌');
    console.log('   payment_transactions table:', paymentsTableFinal ? '✅' : '❌');

    // ── SUCCESS CRITERIA: All three components ready
    if (planTierFinal && planExpiresAtFinal && paymentsTableFinal) {
      console.log('\n═══════════════════════════════════════════════════════════════');
      console.log('✅ Migration SUCCESSFUL! v7 Payment system infrastructure ready.');
      console.log('   • users.plan_tier: ready for tier assignment');
      console.log('   • users.plan_expires_at: ready for expiry tracking');
      console.log('   • payment_transactions: ready for payment history');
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
