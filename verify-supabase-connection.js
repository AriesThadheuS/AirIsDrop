#!/usr/bin/env node
/**
 * ============================================================
 * Supabase PostgreSQL Connection Verification Script
 * ============================================================
 *
 * Purpose:
 *   Verify live Supabase PostgreSQL connection and schema health
 *   - Basic connectivity test
 *   - Schema table inventory + row counts
 *   - gemini_key_pool_slots column types and data
 *   - Read-query validation against core tables
 *   - No SQL errors (42P01, 42703, 42601)
 *
 * Usage:
 *   DATABASE_URL="postgresql://user:pass@host:5432/db" node verify-supabase-connection.js
 *
 * Security:
 *   - Connection string never logged
 *   - Only host/db/user visible in output
 *   - Results are masked: no secrets, passwords, or sensitive data
 *
 * ============================================================
 */

const { Client } = require('pg');

// ─────────────────────────────────────────────────────────────
// Configuration
// ─────────────────────────────────────────────────────────────

const DATABASE_URL = process.env.DATABASE_URL;
if (!DATABASE_URL) {
  console.error('[ERROR] DATABASE_URL environment variable not set.');
  console.error('Usage: DATABASE_URL="postgresql://..." node verify-supabase-connection.js');
  process.exit(1);
}

// Parse connection string safely (without logging it)
let connectionInfo = {};
try {
  const url = new URL(DATABASE_URL);
  connectionInfo = {
    host: url.hostname,
    port: url.port || 5432,
    database: url.pathname.slice(1),
    user: url.username,
    // password intentionally not stored
  };
} catch (err) {
  console.error('[ERROR] Invalid DATABASE_URL format:', err.message);
  process.exit(1);
}

// ─────────────────────────────────────────────────────────────
// Test Results Object
// ─────────────────────────────────────────────────────────────

const results = {
  timestamp: new Date().toISOString(),
  connectionInfo: `${connectionInfo.user}@${connectionInfo.host}:${connectionInfo.port}/${connectionInfo.database}`,
  tests: {},
  summary: {
    passed: 0,
    failed: 0,
    errors: [],
  },
};

// ─────────────────────────────────────────────────────────────
// Main Verification Workflow
// ─────────────────────────────────────────────────────────────

async function verify() {
  const client = new Client({
    connectionString: DATABASE_URL,
    application_name: 'verify-supabase-connection',
    statement_timeout: 30000,
  });

  try {
    await client.connect();
    results.tests.connection = { status: 'PASS', message: 'Connected to Supabase PostgreSQL' };
    results.summary.passed++;
  } catch (err) {
    results.tests.connection = { status: 'FAIL', error: err.message };
    results.summary.failed++;
    results.summary.errors.push(`Connection failed: ${err.message}`);
    printResults();
    process.exit(1);
  }

  try {
    // Test 1: Basic Connection + Database Info
    await test1_basicInfo(client);

    // Test 2: Schema Table Inventory
    await test2_schemaInventory(client);

    // Test 3: gemini_key_pool_slots Diagnostics
    await test3_geminiKeyPoolSlots(client);

    // Test 4: Read Queries on Core Tables
    await test4_coreTableReads(client);

    // Test 5: SQL Error Detection
    await test5_sqlErrorDetection(client);

    // Test 6: Constraint & Index Verification
    await test6_constraintVerification(client);
  } catch (err) {
    results.summary.errors.push(`Unexpected error: ${err.message}`);
  } finally {
    await client.end();
    printResults();
    process.exit(results.summary.failed > 0 ? 1 : 0);
  }
}

// ─────────────────────────────────────────────────────────────
// Test 1: Basic Connection Info
// ─────────────────────────────────────────────────────────────

async function test1_basicInfo(client) {
  try {
    const result = await client.query(
      'SELECT current_database(), current_user, version() as postgres_version;'
    );
    const row = result.rows[0];
    results.tests.basicInfo = {
      status: 'PASS',
      database: row.current_database,
      user: row.current_user,
      postgres_version: row.postgres_version.split(' (')[0], // Truncate version string
    };
    results.summary.passed++;
  } catch (err) {
    results.tests.basicInfo = { status: 'FAIL', error: err.message };
    results.summary.failed++;
    results.summary.errors.push(`Test 1 failed: ${err.message}`);
  }
}

// ─────────────────────────────────────────────────────────────
// Test 2: Schema Table Inventory
// ─────────────────────────────────────────────────────────────

async function test2_schemaInventory(client) {
  try {
    const result = await client.query(`
      SELECT table_name, 
             (SELECT COUNT(*) FROM information_schema.columns WHERE table_name = t.table_name) as column_count,
             (SELECT COUNT(*) FROM information_schema.table_constraints WHERE table_name = t.table_name AND constraint_type = 'PRIMARY KEY') as has_pk
      FROM information_schema.tables t
      WHERE table_schema = 'public'
      AND table_type = 'BASE TABLE'
      ORDER BY table_name;
    `);

    const tables = {};
    for (const row of result.rows) {
      tables[row.table_name] = {
        columns: row.column_count,
        has_primary_key: row.has_pk > 0,
      };
    }

    // Get row counts for key tables
    const countResult = await client.query(`
      SELECT 'p2p_sessions' as table_name, COUNT(*) as row_count FROM p2p_sessions
      UNION ALL
      SELECT 'encrypted_sessions', COUNT(*) FROM encrypted_sessions
      UNION ALL
      SELECT 'transfer_audit_history', COUNT(*) FROM transfer_audit_history
      UNION ALL
      SELECT 'transfer_verification_pairs', COUNT(*) FROM transfer_verification_pairs
      UNION ALL
      SELECT 'hand_biometric_verification_log', COUNT(*) FROM hand_biometric_verification_log
      UNION ALL
      SELECT 'hand_registration_sessions', COUNT(*) FROM hand_registration_sessions
      UNION ALL
      SELECT 'gemini_key_pool_slots', COUNT(*) FROM gemini_key_pool_slots
      UNION ALL
      SELECT 'user_hand_biometrics', COUNT(*) FROM user_hand_biometrics;
    `);

    for (const row of countResult.rows) {
      if (tables[row.table_name]) {
        tables[row.table_name].row_count = parseInt(row.row_count, 10);
      }
    }

    results.tests.schemaInventory = {
      status: 'PASS',
      table_count: Object.keys(tables).length,
      tables: tables,
    };
    results.summary.passed++;
  } catch (err) {
    results.tests.schemaInventory = { status: 'FAIL', error: err.message };
    results.summary.failed++;
    results.summary.errors.push(`Test 2 failed: ${err.message}`);
  }
}

// ─────────────────────────────────────────────────────────────
// Test 3: gemini_key_pool_slots Diagnostics
// ─────────────────────────────────────────────────────────────

async function test3_geminiKeyPoolSlots(client) {
  try {
    // Check column types
    const columnResult = await client.query(`
      SELECT column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE table_name = 'gemini_key_pool_slots'
      AND column_name IN ('cooldown_until', 'state', 'slot_index')
      ORDER BY ordinal_position;
    `);

    const columns = {};
    for (const row of columnResult.rows) {
      columns[row.column_name] = {
        type: row.data_type,
        nullable: row.is_nullable === 'YES',
      };
    }

    // Check data
    const dataResult = await client.query(`
      SELECT 
        COUNT(*) as total_slots,
        SUM(CASE WHEN state = 'ACTIVE' THEN 1 ELSE 0 END) as active_slots,
        SUM(CASE WHEN state = 'COOLDOWN' THEN 1 ELSE 0 END) as cooldown_slots,
        SUM(CASE WHEN state = 'EXPIRED' THEN 1 ELSE 0 END) as expired_slots,
        COUNT(CASE WHEN cooldown_until IS NOT NULL AND cooldown_until > EXTRACT(EPOCH FROM NOW()) THEN 1 END) as slots_in_cooldown,
        MAX(requests_count) as max_requests,
        MIN(requests_count) as min_requests
      FROM gemini_key_pool_slots;
    `);

    const data = dataResult.rows[0];

    results.tests.geminiKeyPoolSlots = {
      status: 'PASS',
      columns: columns,
      data: {
        total_slots: parseInt(data.total_slots, 10),
        active_slots: parseInt(data.active_slots || 0, 10),
        cooldown_slots: parseInt(data.cooldown_slots || 0, 10),
        expired_slots: parseInt(data.expired_slots || 0, 10),
        slots_in_cooldown: parseInt(data.slots_in_cooldown || 0, 10),
        max_requests: parseInt(data.max_requests || 0, 10),
        min_requests: parseInt(data.min_requests || 0, 10),
      },
      diagnostic: data.total_slots === 0 ? 'No key slots found - check GEMINI_API_KEYS env var' : 'Slots configured',
    };
    results.summary.passed++;
  } catch (err) {
    results.tests.geminiKeyPoolSlots = { status: 'FAIL', error: err.message };
    results.summary.failed++;
    results.summary.errors.push(`Test 3 failed: ${err.message}`);
  }
}

// ─────────────────────────────────────────────────────────────
// Test 4: Read Queries on Core Tables
// ─────────────────────────────────────────────────────────────

async function test4_coreTableReads(client) {
  const tableTests = [
    'p2p_sessions',
    'encrypted_sessions',
    'transfer_audit_history',
    'user_hand_biometrics',
  ];

  const coreTableResults = {};

  for (const tableName of tableTests) {
    try {
      const result = await client.query(`SELECT COUNT(*) as cnt FROM ${tableName} LIMIT 1;`);
      coreTableResults[tableName] = {
        status: 'OK',
        count: parseInt(result.rows[0].cnt, 10),
      };
    } catch (err) {
      coreTableResults[tableName] = {
        status: 'ERROR',
        error: err.code || err.message,
      };
      results.summary.failed++;
      results.summary.errors.push(`Failed to read ${tableName}: ${err.message}`);
    }
  }

  results.tests.coreTableReads = {
    status: Object.values(coreTableResults).some(r => r.status === 'ERROR') ? 'PARTIAL' : 'PASS',
    tables: coreTableResults,
  };

  if (results.tests.coreTableReads.status === 'PASS') {
    results.summary.passed++;
  }
}

// ─────────────────────────────────────────────────────────────
// Test 5: SQL Error Detection
// ─────────────────────────────────────────────────────────────

async function test5_sqlErrorDetection(client) {
  // Test for known error codes that indicate schema mismatches
  const errors = {
    '42P01': 'undefined_table',
    '42703': 'undefined_column',
    '42601': 'syntax_error',
    '23503': 'foreign_key_violation',
  };

  const errorLog = [];

  // Try some common queries that would fail if schema is wrong
  const testQueries = [
    { sql: 'SELECT session_id FROM p2p_sessions LIMIT 1', desc: 'p2p_sessions.session_id' },
    { sql: 'SELECT session_id, status FROM encrypted_sessions LIMIT 1', desc: 'encrypted_sessions schema' },
    { sql: 'SELECT id, session_id FROM transfer_audit_history LIMIT 1', desc: 'transfer_audit_history schema' },
    { sql: 'SELECT slot_index, state, cooldown_until FROM gemini_key_pool_slots LIMIT 1', desc: 'gemini_key_pool_slots schema' },
  ];

  for (const testQ of testQueries) {
    try {
      await client.query(testQ.sql);
    } catch (err) {
      const errCode = err.code || 'UNKNOWN';
      const errMsg = err.message || String(err);
      errorLog.push({
        query: testQ.desc,
        code: errCode,
        message: errMsg.split('\n')[0], // First line only
      });
    }
  }

  results.tests.sqlErrorDetection = {
    status: errorLog.length === 0 ? 'PASS' : 'FAIL',
    errors_found: errorLog.length,
    error_log: errorLog,
  };

  if (errorLog.length > 0) {
    results.summary.failed++;
    results.summary.errors.push(`SQL errors detected: ${errorLog.length} issues found`);
  } else {
    results.summary.passed++;
  }
}

// ─────────────────────────────────────────────────────────────
// Test 6: Constraint Verification
// ─────────────────────────────────────────────────────────────

async function test6_constraintVerification(client) {
  try {
    const result = await client.query(`
      SELECT 
        table_name,
        constraint_name,
        constraint_type
      FROM information_schema.table_constraints
      WHERE table_schema = 'public'
      AND constraint_type IN ('PRIMARY KEY', 'UNIQUE', 'FOREIGN KEY')
      ORDER BY table_name, constraint_name;
    `);

    const constraints = {};
    for (const row of result.rows) {
      if (!constraints[row.table_name]) {
        constraints[row.table_name] = [];
      }
      constraints[row.table_name].push({
        name: row.constraint_name,
        type: row.constraint_type,
      });
    }

    // Check for problematic constraints (e.g., fk_reg_session_user)
    const problemConstraints = [];
    for (const [table, cons] of Object.entries(constraints)) {
      for (const c of cons) {
        if (c.name === 'fk_reg_session_user') {
          problemConstraints.push(`${table}.${c.name} (may cause new-user FK violations)`);
        }
      }
    }

    results.tests.constraintVerification = {
      status: problemConstraints.length === 0 ? 'PASS' : 'WARN',
      constraint_count: result.rows.length,
      problem_constraints: problemConstraints,
      summary: `${result.rows.length} constraints verified`,
    };

    if (problemConstraints.length === 0) {
      results.summary.passed++;
    } else {
      results.summary.passed++;
      results.summary.errors.push(`Warning: Problematic constraints found: ${problemConstraints.join(', ')}`);
    }
  } catch (err) {
    results.tests.constraintVerification = { status: 'FAIL', error: err.message };
    results.summary.failed++;
    results.summary.errors.push(`Test 6 failed: ${err.message}`);
  }
}

// ─────────────────────────────────────────────────────────────
// Print Results (Masked)
// ─────────────────────────────────────────────────────────────

function printResults() {
  console.log('\n' + '='.repeat(70));
  console.log('SUPABASE PostgreSQL Verification Results');
  console.log('='.repeat(70));
  console.log(`Timestamp: ${results.timestamp}`);
  console.log(`Connection: ${results.connectionInfo}`);
  console.log('');

  console.log(`Summary: ${results.summary.passed} PASS, ${results.summary.failed} FAIL`);
  console.log('');

  for (const [testName, testResult] of Object.entries(results.tests)) {
    const status = testResult.status || 'UNKNOWN';
    const statusEmoji = status === 'PASS' ? '✓' : status === 'FAIL' ? '✗' : status === 'WARN' ? '⚠' : '?';
    console.log(`${statusEmoji} ${testName.padEnd(40)} [${status}]`);

    if (testResult.error) {
      console.log(`  Error: ${testResult.error}`);
    }

    if (testName === 'basicInfo' && testResult.status === 'PASS') {
      console.log(`  → Database: ${testResult.database}, User: ${testResult.user}`);
      console.log(`  → PostgreSQL Version: ${testResult.postgres_version}`);
    }

    if (testName === 'schemaInventory' && testResult.status === 'PASS') {
      console.log(`  → Total tables: ${testResult.table_count}`);
      for (const [table, info] of Object.entries(testResult.tables)) {
        const rowCount = info.row_count !== undefined ? ` (${info.row_count} rows)` : '';
        console.log(`     • ${table.padEnd(35)} ${info.columns} columns${rowCount}`);
      }
    }

    if (testName === 'geminiKeyPoolSlots' && testResult.status === 'PASS') {
      console.log(`  → Column types: cooldown_until=${testResult.columns.cooldown_until?.type}, state=${testResult.columns.state?.type}`);
      console.log(`  → Data: ${testResult.data.total_slots} slots (${testResult.data.active_slots} active, ${testResult.data.cooldown_slots} cooldown, ${testResult.data.expired_slots} expired)`);
      console.log(`  → Diagnostic: ${testResult.diagnostic}`);
    }

    if (testName === 'coreTableReads') {
      for (const [table, info] of Object.entries(testResult.tables)) {
        const countStr = info.count !== undefined ? ` (${info.count} rows)` : '';
        console.log(`  → ${table.padEnd(35)} ${info.status}${countStr}`);
      }
    }

    if (testName === 'sqlErrorDetection' && testResult.status === 'PASS') {
      console.log(`  → No SQL schema errors detected`);
    } else if (testName === 'sqlErrorDetection' && testResult.errors_found > 0) {
      for (const err of testResult.error_log) {
        console.log(`  → ${err.query.padEnd(35)} Code: ${err.code}`);
      }
    }

    if (testName === 'constraintVerification' && testResult.problem_constraints?.length > 0) {
      for (const pc of testResult.problem_constraints) {
        console.log(`  ⚠ ${pc}`);
      }
    }

    console.log('');
  }

  if (results.summary.errors.length > 0) {
    console.log('Summary Errors:');
    for (const err of results.summary.errors) {
      console.log(`  • ${err}`);
    }
    console.log('');
  }

  console.log('='.repeat(70));
  const finalStatus = results.summary.failed > 0 ? 'FAILED' : 'ALL TESTS PASSED';
  console.log(`Final Status: ${finalStatus}`);
  console.log('='.repeat(70) + '\n');
}

// ─────────────────────────────────────────────────────────────
// Run Verification
// ─────────────────────────────────────────────────────────────

verify().catch((err) => {
  console.error('[FATAL ERROR]', err.message);
  process.exit(1);
});
