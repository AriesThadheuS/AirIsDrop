#!/usr/bin/env node
/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — Dual-DB Sync Validator
 * ─────────────────────────────────────────────────────────────────────────────
 * Checks that a given user (by email OR uid) exists in BOTH:
 *   1. Firebase Authentication
 *   2. MySQL `users` table
 *
 * Usage:
 *   node scripts/verify_dual_db_sync.js <email>
 *   node scripts/verify_dual_db_sync.js <firebase_uid>
 *
 * Requires:
 *   - .env file with DB_* variables
 *   - ./firebase-service-account.json (Firebase Admin SDK key)
 * ─────────────────────────────────────────────────────────────────────────────
 */

require('dotenv').config();
const mysql = require('mysql2/promise');
const admin = require('firebase-admin');
const fs = require('fs');
const path = require('path');

// ── Firebase Admin Init ───────────────────────────────────────────────────────
const saPath = path.resolve('./firebase-service-account.json');
if (fs.existsSync(saPath)) {
    admin.initializeApp({ credential: admin.credential.cert(require(saPath)) });
} else {
    admin.initializeApp({ credential: admin.credential.applicationDefault() });
}

// ── MySQL Pool ────────────────────────────────────────────────────────────────
const pool = mysql.createPool({
    host: process.env.DB_HOST || 'localhost',
    port: parseInt(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || 'Aries@123',
    database: process.env.DB_NAME || 'airisdrop',
});

// ── ANSI Colors ───────────────────────────────────────────────────────────────
const GREEN = '\x1b[32m';
const RED = '\x1b[31m';
const YELLOW = '\x1b[33m';
const CYAN = '\x1b[36m';
const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';

const ok = (msg) => console.log(`${GREEN}  ✅ ${msg}${RESET}`);
const fail = (msg) => console.log(`${RED}  ❌ ${msg}${RESET}`);
const info = (msg) => console.log(`${CYAN}  ℹ  ${msg}${RESET}`);
const warn = (msg) => console.log(`${YELLOW}  ⚠️  ${msg}${RESET}`);
const hr = () => console.log(`\n${'─'.repeat(60)}\n`);

// ── Main Validation Logic ─────────────────────────────────────────────────────
async function verifySingleUser(identifier) {
    const isEmail = identifier.includes('@');

    console.log(`\n${BOLD}${CYAN}🔍 Verifying: ${identifier}${RESET}`);
    hr();

    const result = {
        identifier,
        firebaseRecord: null,
        mysqlRecord: null,
        inSync: false,
        errors: [],
    };

    // ── 1. Lookup in Firebase Auth ────────────────────────────────────────────
    console.log(`${BOLD}[1] Firebase Authentication${RESET}`);
    try {
        const fbUser = isEmail
            ? await admin.auth().getUserByEmail(identifier)
            : await admin.auth().getUser(identifier);

        result.firebaseRecord = {
            uid: fbUser.uid,
            email: fbUser.email,
            created: fbUser.metadata.creationTime,
            verified: fbUser.emailVerified,
        };

        ok(`Firebase: Found user`);
        info(`  uid:     ${fbUser.uid}`);
        info(`  email:   ${fbUser.email}`);
        info(`  created: ${fbUser.metadata.creationTime}`);
        info(`  email verified: ${fbUser.emailVerified}`);
    } catch (err) {
        fail(`Firebase: User NOT found (${err.code})`);
        result.errors.push(`Firebase lookup failed: ${err.message}`);
    }

    // ── 2. Lookup in MySQL ────────────────────────────────────────────────────
    console.log(`\n${BOLD}[2] MySQL Database (airisdrop.users)${RESET}`);
    try {
        const uid = result.firebaseRecord?.uid || identifier;
        const query = isEmail
            ? 'SELECT uid, email, role, is_online, created_at FROM users WHERE email = ?'
            : 'SELECT uid, email, role, is_online, created_at FROM users WHERE uid = ?';

        const [rows] = await pool.execute(query, [identifier]);

        if (rows.length > 0) {
            const row = rows[0];
            result.mysqlRecord = row;
            ok(`MySQL: Found user`);
            info(`  uid:        ${row.uid}`);
            info(`  email:      ${row.email}`);
            info(`  role:       ${row.role}`);
            info(`  is_online:  ${row.is_online}`);
            info(`  created_at: ${row.created_at}`);
        } else {
            fail(`MySQL: User NOT found in \`users\` table`);
            result.errors.push('MySQL: No matching row in users table');
        }
    } catch (err) {
        fail(`MySQL: Query failed — ${err.message}`);
        result.errors.push(`MySQL query error: ${err.message}`);
    }

    // ── 3. Cross-DB Consistency Check ────────────────────────────────────────
    hr();
    console.log(`${BOLD}[3] Dual-DB Consistency Check${RESET}`);

    result.inSync = !!(result.firebaseRecord && result.mysqlRecord);

    if (result.inSync) {
        const emailMatch = result.firebaseRecord.email === result.mysqlRecord.email;
        const uidMatch = result.firebaseRecord.uid === result.mysqlRecord.uid;

        ok(`Both databases contain this user — IN SYNC ✅`);
        emailMatch ? ok(`Email matches across DBs`) : fail(`Email MISMATCH — Firebase: ${result.firebaseRecord.email} | MySQL: ${result.mysqlRecord.email}`);
        uidMatch ? ok(`UID matches across DBs`) : fail(`UID MISMATCH — Firebase: ${result.firebaseRecord.uid} | MySQL: ${result.mysqlRecord.uid}`);
    } else {
        fail(`OUT OF SYNC — User missing from ${!result.firebaseRecord ? 'Firebase Auth' : 'MySQL'}`);
        warn(`ACTION REQUIRED: POST /api/users/register with a valid Firebase ID token to re-sync`);
    }

    hr();
    return result;
}

// ── Verify All Users (bulk mode) ──────────────────────────────────────────────
async function verifyAllUsersInMySQL() {
    console.log(`\n${BOLD}${CYAN}🔍 BULK VERIFICATION: All MySQL users → Firebase Auth${RESET}\n`);

    const [rows] = await pool.execute('SELECT uid, email FROM users ORDER BY created_at DESC LIMIT 100');
    console.log(`Found ${rows.length} users in MySQL.\n`);

    let syncCount = 0;
    let outOfSync = [];

    for (const row of rows) {
        try {
            await admin.auth().getUser(row.uid);
            ok(`${row.email} (${row.uid})`);
            syncCount++;
        } catch {
            fail(`${row.email} (${row.uid}) — NOT in Firebase Auth`);
            outOfSync.push(row);
        }
    }

    hr();
    console.log(`${GREEN}${BOLD}In sync: ${syncCount}/${rows.length}${RESET}`);
    if (outOfSync.length > 0) {
        console.log(`${RED}${BOLD}Out of sync: ${outOfSync.length}${RESET}`);
        outOfSync.forEach(u => console.log(`  ${u.email} (${u.uid})`));
    }
}

// ── Entry Point ───────────────────────────────────────────────────────────────
(async () => {
    const arg = process.argv[2];

    try {
        if (!arg) {
            await verifyAllUsersInMySQL();
        } else {
            await verifySingleUser(arg);
        }
    } catch (err) {
        console.error(`\n${RED}Fatal error: ${err.message}${RESET}`);
    } finally {
        await pool.end();
        process.exit(0);
    }
})();
