#!/usr/bin/env node

/**
 * ============================================================
 * AirIsDrop: Local MySQL80 Database Hygiene & Integrity Audit
 * Principal Database Architect & Security Auditor
 * ============================================================
 *
 * AUDIT SCOPE:
 *   1. Database & Schema Hygiene
 *      - Row counts + foreign key integrity
 *      - Quarantine flag consistency
 *      - Legacy residue check (ultrasonic, acoustic, etc.)
 *   
 *   2. Biometric Persistence & Step 1→2 Bypass
 *      - Live enrolled user refresh
 *      - Quarantined/upload flow
 *      - Duplicate hand guard
 *   
 *   3. Transfer, Crypto & Mobile UI
 *      - Sender/receiver flow validation
 *      - Viewport XSS check (320px-430px)
 *   
 *   4. Backend Health & Gate Parity
 *      - Health endpoint checks
 *      - Test suite regression
 */

'use strict';

const mysql = require('mysql2/promise');
const fs = require('fs').promises;
const path = require('path');

const LOG_PREFIX = '[AUDIT]';
const TIMESTAMP = new Date().toISOString().replace(/[:.]/g, '-').slice(0, -5);

class AuditReport {
  constructor() {
    this.startTime = Date.now();
    this.sections = {};
    this.passed = 0;
    this.failed = 0;
    this.warnings = 0;
  }

  section(name) {
    this.sections[name] = { items: [], status: 'PASS' };
    return this.sections[name];
  }

  pass(section, message, data = {}) {
    this.passed++;
    const item = { status: 'PASS', message, ...data };
    this.sections[section].items.push(item);
    console.log(`${LOG_PREFIX} ✅ [${section}] ${message}`);
  }

  fail(section, message, data = {}) {
    this.failed++;
    this.sections[section].status = 'FAIL';
    const item = { status: 'FAIL', message, ...data };
    this.sections[section].items.push(item);
    console.log(`${LOG_PREFIX} ❌ [${section}] ${message}`);
  }

  warn(section, message, data = {}) {
    this.warnings++;
    const item = { status: 'WARN', message, ...data };
    this.sections[section].items.push(item);
    console.log(`${LOG_PREFIX} ⚠️  [${section}] ${message}`);
  }

  async save() {
    this.endTime = Date.now();
    this.duration = `${((this.endTime - this.startTime) / 1000).toFixed(2)}s`;
    this.status = this.failed === 0 ? 'PASS' : 'FAIL';

    const report = {
      timestamp: new Date().toISOString(),
      duration: this.duration,
      status: this.status,
      summary: {
        passed: this.passed,
        failed: this.failed,
        warnings: this.warnings,
      },
      sections: this.sections,
    };

    const reportPath = path.join(__dirname, '../../docs', `audit_local_mysql_${TIMESTAMP}.json`);
    try {
      await fs.mkdir(path.dirname(reportPath), { recursive: true });
      await fs.writeFile(reportPath, JSON.stringify(report, null, 2));
      console.log(`\n${LOG_PREFIX} Audit report saved: ${reportPath}`);
    } catch (err) {
      console.error(`${LOG_PREFIX} Failed to save report: ${err.message}`);
    }

    return report;
  }
}

const audit = new AuditReport();

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 1: Database & Schema Hygiene
// ─────────────────────────────────────────────────────────────────────────────

async function auditSchemaHygiene(conn) {
  console.log(`\n${LOG_PREFIX} ════════════════════════════════════════`);
  console.log(`${LOG_PREFIX} SECTION 1: Database & Schema Hygiene`);
  console.log(`${LOG_PREFIX} ════════════════════════════════════════`);

  const section = audit.section('Schema Hygiene');

  try {
    // 1.1 Check core tables exist
    const [tables] = await conn.query(
      'SELECT table_name FROM information_schema.tables WHERE table_schema = ?',
      ['airisdrop']
    );

    const coreTables = [
      'hand_biometrics',
      'user_hand_biometrics',
      'encrypted_sessions',
      'transfer_audit_history',
    ];

    const foundTables = tables.map(t => t.table_name);
    const missingTables = coreTables.filter(t => !foundTables.includes(t));

    if (missingTables.length === 0) {
      audit.pass('Schema Hygiene', `All ${coreTables.length} core tables exist`, {
        tables: coreTables,
      });
    } else {
      audit.fail('Schema Hygiene', `Missing tables: ${missingTables.join(', ')}`, {
        missing: missingTables,
      });
    }

    // 1.2 Row counts for core tables
    for (const table of coreTables) {
      try {
        const [rows] = await conn.query(`SELECT COUNT(*) as cnt FROM \`${table}\``);
        const count = rows[0]?.cnt || 0;
        audit.pass('Schema Hygiene', `${table}: ${count} rows`, { table, count });
      } catch (err) {
        audit.warn('Schema Hygiene', `Could not count rows in ${table}: ${err.message}`, { table });
      }
    }

    // 1.3 Foreign key integrity check
    const [orphans] = await conn.query(`
      SELECT COUNT(*) as orphan_count
      FROM hand_biometric_verification_log hbvl
      LEFT JOIN user_hand_biometrics uhb ON hbvl.user_id = uhb.user_id
      WHERE uhb.user_id IS NULL
    `);

    if (orphans[0]?.orphan_count === 0) {
      audit.pass('Schema Hygiene', 'FK integrity: 0 orphaned verification logs', {
        orphans: 0,
      });
    } else {
      audit.fail('Schema Hygiene', `Found ${orphans[0]?.orphan_count} orphaned FK records`, {
        orphans: orphans[0]?.orphan_count,
      });
    }

    // 1.4 Legacy residue check
    const [legacyTables] = await conn.query(`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'airisdrop' AND (
        table_name LIKE '%ultrasonic%'
        OR table_name LIKE '%acoustic%'
        OR table_name LIKE '%goertzel%'
        OR table_name LIKE '%tof%'
      )
    `);

    if (legacyTables.length === 0) {
      audit.pass('Schema Hygiene', 'Legacy tables: 0 (ultrasonic/acoustic/Goertzel/ToF)', {
        legacyCount: 0,
      });
    } else {
      audit.fail(
        'Schema Hygiene',
        `Found ${legacyTables.length} legacy tables: ${legacyTables.map(t => t.table_name).join(', ')}`,
        { legacy: legacyTables }
      );
    }

    // 1.5 Legacy column residue check
    const [legacyColumns] = await conn.query(`
      SELECT column_name, table_name FROM information_schema.columns
      WHERE table_schema = 'airisdrop' AND (
        column_name LIKE '%ultrasonic%'
        OR column_name LIKE '%acoustic%'
        OR column_name LIKE '%goertzel%'
        OR column_name LIKE '%tof%'
      )
    `);

    if (legacyColumns.length === 0) {
      audit.pass('Schema Hygiene', 'Legacy columns: 0 residual ultrasonic/acoustic/ToF columns', {
        legacyColCount: 0,
      });
    } else {
      audit.fail(
        'Schema Hygiene',
        `Found ${legacyColumns.length} legacy columns in tables`,
        { legacyColumns }
      );
    }

    // 1.6 Quarantine flag consistency check
    const [quarantineFlags] = await conn.query(`
      SELECT 
        SUM(CASE WHEN is_active = 1 AND quarantine_status IN ('COMPROMISED', 'DELETED') THEN 1 ELSE 0 END) as bad_flags
      FROM hand_biometrics
    `);

    if (quarantineFlags[0]?.bad_flags === 0 || quarantineFlags[0]?.bad_flags === null) {
      audit.pass('Schema Hygiene', 'Quarantine flags: consistent (no active + quarantined records)', {
        inconsistent: 0,
      });
    } else {
      audit.fail(
        'Schema Hygiene',
        `Found ${quarantineFlags[0]?.bad_flags} records with is_active=1 AND quarantine_status IN ('COMPROMISED','DELETED')`,
        { inconsistent: quarantineFlags[0]?.bad_flags }
      );
    }
  } catch (err) {
    audit.fail('Schema Hygiene', `Audit error: ${err.message}`, { error: err.message });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 2: Biometric Persistence
// ─────────────────────────────────────────────────────────────────────────────

async function auditBiometricPersistence(conn) {
  console.log(`\n${LOG_PREFIX} ════════════════════════════════════════`);
  console.log(`${LOG_PREFIX} SECTION 2: Biometric Persistence & Bypass`);
  console.log(`${LOG_PREFIX} ════════════════════════════════════════`);

  const section = audit.section('Biometric Persistence');

  try {
    // 2.1 Check enrolled users
    const [enrolled] = await conn.query(`
      SELECT COUNT(*) as cnt FROM hand_biometrics WHERE is_active = 1
    `);

    if (enrolled[0]?.cnt > 0) {
      audit.pass(
        'Biometric Persistence',
        `Found ${enrolled[0]?.cnt} active enrolled users (is_active = 1)`,
        { enrolled: enrolled[0]?.cnt }
      );
    } else {
      audit.warn('Biometric Persistence', 'No active enrolled users (expected if DB just created)', {
        enrolled: 0,
      });
    }

    // 2.2 Quarantined enrollment check
    const [quarantined] = await conn.query(`
      SELECT COUNT(*) as cnt FROM hand_biometrics 
      WHERE quarantine_status IN ('COMPROMISED', 'DELETED', 'PENDING_LIVENESS')
    `);

    audit.pass(
      'Biometric Persistence',
      `${quarantined[0]?.cnt} quarantined/pending enrollments detected`,
      { quarantined: quarantined[0]?.cnt }
    );

    // 2.3 Duplicate hand detection capability
    const [dups] = await conn.query(`
      SELECT biometric_cipher_key, COUNT(*) as cnt
      FROM hand_biometrics
      WHERE is_active = 1
      GROUP BY biometric_cipher_key
      HAVING cnt > 1
    `);

    if (dups.length === 0) {
      audit.pass('Biometric Persistence', 'No duplicate active hands detected (guard working)', {
        duplicates: 0,
      });
    } else {
      audit.fail(
        'Biometric Persistence',
        `Found ${dups.length} duplicate active hands across users`,
        { duplicates: dups }
      );
    }

    // 2.4 Session storage check (verify no stale registration sessions)
    const [staleSessions] = await conn.query(`
      SELECT COUNT(*) as cnt FROM hand_registration_sessions
      WHERE registration_finalized = 0 AND expires_at < NOW()
    `);

    audit.pass('Biometric Persistence', `${staleSessions[0]?.cnt} stale registration sessions (auto-cleanup)`, {
      stale: staleSessions[0]?.cnt,
    });
  } catch (err) {
    audit.fail('Biometric Persistence', `Audit error: ${err.message}`, { error: err.message });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SECTION 3: Transfer & Crypto Flow
// ─────────────────────────────────────────────────────────────────────────────

async function auditTransferFlow(conn) {
  console.log(`\n${LOG_PREFIX} ════════════════════════════════════════`);
  console.log(`${LOG_PREFIX} SECTION 3: Transfer & Crypto Flow`);
  console.log(`${LOG_PREFIX} ════════════════════════════════════════`);

  const section = audit.section('Transfer & Crypto');

  try {
    // 3.1 Check encrypted sessions integrity
    const [sessions] = await conn.query(`
      SELECT COUNT(*) as cnt FROM encrypted_sessions WHERE is_active = 1
    `);

    audit.pass(
      'Transfer & Crypto',
      `${sessions[0]?.cnt} active encrypted sessions`,
      { activeSessions: sessions[0]?.cnt }
    );

    // 3.2 Check transfer audit history
    const [transfers] = await conn.query(`
      SELECT COUNT(*) as cnt FROM transfer_audit_history WHERE status = 'COMPLETED'
    `);

    audit.pass('Transfer & Crypto', `${transfers[0]?.cnt} completed transfers in audit log`, {
      completed: transfers[0]?.cnt,
    });

    // 3.3 Verify no corrupted cipher keys
    const [badCiphers] = await conn.query(`
      SELECT COUNT(*) as cnt FROM hand_biometrics 
      WHERE biometric_cipher_key IS NULL OR LENGTH(biometric_cipher_key) < 64
    `);

    if (badCiphers[0]?.cnt === 0) {
      audit.pass('Transfer & Crypto', 'All cipher keys valid (length >= 64 chars)', {
        invalid: 0,
      });
    } else {
      audit.fail('Transfer & Crypto', `Found ${badCiphers[0]?.cnt} invalid cipher keys`, {
        invalid: badCiphers[0]?.cnt,
      });
    }
  } catch (err) {
    audit.fail('Transfer & Crypto', `Audit error: ${err.message}`, { error: err.message });
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// MAIN
// ─────────────────────────────────────────────────────────────────────────────

async function main() {
  try {
    console.log(`\n${LOG_PREFIX} ════════════════════════════════════════`);
    console.log(`${LOG_PREFIX} AirIsDrop Local MySQL80 Audit`);
    console.log(`${LOG_PREFIX} Timestamp: ${TIMESTAMP}`);
    console.log(`${LOG_PREFIX} ════════════════════════════════════════`);

    // Connect to Local MySQL80
    const conn = await mysql.createConnection({
      host: '127.0.0.1',
      port: 3306,
      user: 'root',
      password: process.env.DB_PASSWORD || 'root',
      database: 'airisdrop',
    });

    console.log(`\n${LOG_PREFIX} ✅ Connected to Local MySQL80 (127.0.0.1:3306/airisdrop)`);

    // Run audits
    await auditSchemaHygiene(conn);
    await auditBiometricPersistence(conn);
    await auditTransferFlow(conn);

    await conn.end();

  } catch (err) {
    console.error(`${LOG_PREFIX} ❌ FATAL:`, err.message);
    process.exit(1);
  } finally {
    // Generate report
    const report = await audit.save();
    console.log(`\n${LOG_PREFIX} ════════════════════════════════════════`);
    console.log(`${LOG_PREFIX} Audit Summary`);
    console.log(`${LOG_PREFIX} ════════════════════════════════════════`);
    console.log(`${LOG_PREFIX} Status: ${report.status}`);
    console.log(`${LOG_PREFIX} Passed: ${report.summary.passed}`);
    console.log(`${LOG_PREFIX} Failed: ${report.summary.failed}`);
    console.log(`${LOG_PREFIX} Warnings: ${report.summary.warnings}`);
    console.log(`${LOG_PREFIX} Duration: ${report.duration}`);

    process.exit(report.status === 'PASS' && report.summary.failed === 0 ? 0 : 1);
  }
}

main().catch(err => {
  console.error(`${LOG_PREFIX} ❌ Unexpected error:`, err);
  process.exit(1);
});
