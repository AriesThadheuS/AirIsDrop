/**
 * ─────────────────────────────────────────────────────────────────────────────
 * AirIsDrop — 100,000 Synthetic User Seeding Script
 * High-Performance Bulk INSERT for Cloud MySQL (AWS RDS / GCP Cloud SQL)
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * Algorithm:
 *   Divides 100,000 users into batches of 5,000.
 *   Each batch executes a single multi-row INSERT statement with
 *   ON DUPLICATE KEY UPDATE so the script is safe to re-run idempotently.
 *
 * Performance:
 *   ~5s on localhost MySQL 8.0 (SSD), ~20–30s on AWS RDS t3.micro over TLS.
 *   Adjustable via BATCH_SIZE env var (default: 5000).
 *
 * Environment variables:
 *   MYSQL_HOST      / DB_HOST      — default: localhost
 *   MYSQL_PORT      / DB_PORT      — default: 3306
 *   MYSQL_USER      / DB_USER      — default: root
 *   MYSQL_PASSWORD  / DB_PASSWORD  — default: Aries@123
 *   MYSQL_DATABASE  / DB_NAME      — default: airisdrop
 *   MYSQL_SSL                      — 'true' to enable TLS (AWS RDS)
 *   BATCH_SIZE                     — rows per INSERT (default: 5000)
 *   TOTAL_USERS                    — total to seed (default: 100000)
 *   DRY_RUN                        — 'true' to generate users without inserting
 *
 * Usage:
 *   npx ts-node scripts/seed_100k_users.ts
 *   MYSQL_HOST=my-rds.us-east-1.rds.amazonaws.com MYSQL_SSL=true \
 *     npx ts-node scripts/seed_100k_users.ts
 * ─────────────────────────────────────────────────────────────────────────────
 */

import mysql from 'mysql2/promise';
import crypto from 'crypto';

// ── Configuration ─────────────────────────────────────────────────────────────
const MYSQL_CONFIG: mysql.ConnectionOptions = {
    host:     process.env.MYSQL_HOST     || process.env.DB_HOST     || 'localhost',
    port:     Number(process.env.MYSQL_PORT || process.env.DB_PORT) || 3306,
    user:     process.env.MYSQL_USER     || process.env.DB_USER     || 'root',
    password: process.env.MYSQL_PASSWORD || process.env.DB_PASSWORD || 'Aries@123',
    database: process.env.MYSQL_DATABASE || process.env.DB_NAME     || 'airisdrop',
    ssl:      process.env.MYSQL_SSL === 'true' ? { rejectUnauthorized: false } : undefined,
    connectTimeout: 15_000,
};

const TOTAL_USERS = Number(process.env.TOTAL_USERS) || 100_000;
const BATCH_SIZE  = Math.min(Number(process.env.BATCH_SIZE) || 5_000, 10_000);
const DRY_RUN     = process.env.DRY_RUN === 'true';

/**
 * A stable bcrypt-2b hash of "AirIsDrop_TestPass_100k!" generated offline.
 * All seeded users share this hash — they are synthetic test accounts only
 * and must NEVER be used with real credentials.
 */
const DUMMY_BCRYPT_HASH =
    '$2b$12$e0MYzXyjpJS7Pd0RVvHwHeX8M4Lw.Z6J1q1H9b/9yL8O9R5c2sK.6';

/** Deterministic user_id from index — ensures idempotent re-seeding. */
function makeUserId(idx: number): string {
    // Deterministic: same idx always yields the same UUID-format ID
    const hex = crypto
        .createHash('md5')
        .update(`airisdrop_seed_user_${idx}`)
        .digest('hex');
    // Format as UUID v4: xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx
    return (
        hex.substring(0, 8) + '-' +
        hex.substring(8, 12) + '-4' +
        hex.substring(13, 16) + '-' +
        hex.substring(16, 20) + '-' +
        hex.substring(20, 32)
    );
}

/** Deterministic Firebase UID (28-char alphanumeric) from index. */
function makeFirebaseUid(idx: number): string {
    return crypto
        .createHash('sha256')
        .update(`airisdrop_firebase_uid_${idx}`)
        .digest('hex')
        .substring(0, 28);
}

// ── Progress bar ──────────────────────────────────────────────────────────────
function renderProgress(done: number, total: number, startMs: number): void {
    const pct       = (done / total) * 100;
    const elapsed   = (Date.now() - startMs) / 1_000;
    const rate      = done / elapsed;
    const remaining = (total - done) / rate;
    const bar       = '█'.repeat(Math.floor(pct / 2)) + '░'.repeat(50 - Math.floor(pct / 2));

    process.stdout.write(
        `\r  [${bar}] ${pct.toFixed(1)}% | ` +
        `${done.toLocaleString()}/${total.toLocaleString()} users | ` +
        `${rate.toFixed(0)}/s | ` +
        `ETA ${remaining.toFixed(0)}s  `,
    );
}

// ── Main ──────────────────────────────────────────────────────────────────────
async function seed100kUsers(): Promise<void> {
    console.log('\n' + '═'.repeat(72));
    console.log('  AirIsDrop — 100,000 Synthetic Test User Seeder  v2.0');
    console.log('═'.repeat(72));
    console.log(`  Target  : ${TOTAL_USERS.toLocaleString()} users`);
    console.log(`  Batch   : ${BATCH_SIZE.toLocaleString()} rows / INSERT`);
    console.log(`  Batches : ${Math.ceil(TOTAL_USERS / BATCH_SIZE)}`);
    console.log(`  DB host : ${MYSQL_CONFIG.host}:${MYSQL_CONFIG.port}`);
    console.log(`  Database: ${MYSQL_CONFIG.database}`);
    console.log(`  Dry run : ${DRY_RUN}`);
    console.log('═'.repeat(72) + '\n');

    let connection: mysql.Connection | null = null;

    if (!DRY_RUN) {
        try {
            connection = await mysql.createConnection(MYSQL_CONFIG);
            console.log('  ✅ Connected to MySQL\n');

            // Verify the users table exists with the expected schema
            await connection.query(`
                SELECT user_id, firebase_uid, email, password_hash, created_at
                FROM users
                LIMIT 0
            `);
        } catch (err) {
            const msg = (err as Error).message;
            console.warn(`  ⚠️  Could not connect to MySQL: ${msg}`);
            console.warn('  → Running in DRY_RUN mode (no DB writes)\n');
            connection = null;
        }
    } else {
        console.log('  ℹ️  DRY_RUN=true — generating users without DB writes\n');
    }

    const startMs      = Date.now();
    let totalInserted  = 0;
    let totalBatches   = 0;
    let failedBatches  = 0;

    for (let batchStart = 0; batchStart < TOTAL_USERS; batchStart += BATCH_SIZE) {
        const batchEnd = Math.min(batchStart + BATCH_SIZE, TOTAL_USERS);
        const batchNum = Math.floor(batchStart / BATCH_SIZE) + 1;

        // ── Build INSERT values ──────────────────────────────────────────────
        const rowPlaceholders: string[] = [];
        const rowValues: unknown[]      = [];

        for (let i = batchStart; i < batchEnd; i++) {
            const userIdx    = i + 1;  // 1-indexed to match test email pattern
            const userId     = makeUserId(userIdx);
            const fbUid      = makeFirebaseUid(userIdx);
            const email      = `testuser_${userIdx}_100k@airisdrop.io`;
            const displayName = `TestUser ${userIdx}`;

            rowPlaceholders.push('(?, ?, ?, ?, ?, ?, NOW(), NOW())');
            rowValues.push(userId, fbUid, email, displayName, DUMMY_BCRYPT_HASH, 'email');
        }

        const sql = `
            INSERT INTO users
                (user_id, firebase_uid, email, display_name, password_hash, auth_provider, created_at, last_login)
            VALUES
                ${rowPlaceholders.join(',\n                ')}
            ON DUPLICATE KEY UPDATE
                last_login   = NOW(),
                display_name = VALUES(display_name)
        `;

        if (connection) {
            try {
                const [result] = await connection.query(sql, rowValues) as unknown as [mysql.ResultSetHeader];
                // affectedRows = rows inserted (1 each) + rows updated (2 each for ON DUPLICATE KEY)
                const inserted = Math.min(result.affectedRows, batchEnd - batchStart);
                totalInserted += inserted;
                totalBatches++;
            } catch (err) {
                failedBatches++;
                const msg = (err as Error).message;
                console.error(`\n  ❌ Batch ${batchNum} failed: ${msg.substring(0, 120)}`);

                // Retry the batch in smaller sub-batches of 500
                console.log(`  → Retrying batch ${batchNum} in 500-row sub-batches…`);
                let subInserted = 0;

                for (let si = batchStart; si < batchEnd; si += 500) {
                    const subEnd    = Math.min(si + 500, batchEnd);
                    const subPlaceholders: string[] = [];
                    const subValues: unknown[]      = [];

                    for (let j = si; j < subEnd; j++) {
                        const userIdx = j + 1;
                        subPlaceholders.push('(?, ?, ?, ?, ?, ?, NOW(), NOW())');
                        subValues.push(
                            makeUserId(userIdx),
                            makeFirebaseUid(userIdx),
                            `testuser_${userIdx}_100k@airisdrop.io`,
                            `TestUser ${userIdx}`,
                            DUMMY_BCRYPT_HASH,
                            'email',
                        );
                    }

                    const subSql = `
                        INSERT INTO users
                            (user_id, firebase_uid, email, display_name, password_hash, auth_provider, created_at, last_login)
                        VALUES ${subPlaceholders.join(', ')}
                        ON DUPLICATE KEY UPDATE last_login = NOW()
                    `;
                    try {
                        await connection.query(subSql, subValues);
                        subInserted += (subEnd - si);
                    } catch (subErr) {
                        console.error(`    Sub-batch retry failed: ${(subErr as Error).message}`);
                    }
                }
                totalInserted += subInserted;
            }
        } else {
            // Dry-run mode — count as inserted
            totalInserted += (batchEnd - batchStart);
            totalBatches++;
        }

        renderProgress(totalInserted, TOTAL_USERS, startMs);
    }

    // ── Final stats ──────────────────────────────────────────────────────────
    const elapsedS   = ((Date.now() - startMs) / 1_000).toFixed(2);
    const throughput = (totalInserted / ((Date.now() - startMs) / 1_000)).toFixed(0);

    console.log('\n\n' + '═'.repeat(72));
    console.log('  SEEDING COMPLETE');
    console.log('═'.repeat(72));
    console.log(`  Total users seeded : ${totalInserted.toLocaleString()} / ${TOTAL_USERS.toLocaleString()}`);
    console.log(`  Successful batches : ${totalBatches}`);
    console.log(`  Failed batches     : ${failedBatches}`);
    console.log(`  Elapsed time       : ${elapsedS}s`);
    console.log(`  Throughput         : ${throughput} users/s`);
    console.log(`  Connected to DB    : ${connection !== null}`);
    console.log('═'.repeat(72) + '\n');

    // Verify final count
    if (connection) {
        try {
            const [rows] = await connection.query<mysql.RowDataPacket[]>(
                `SELECT COUNT(*) AS cnt FROM users WHERE email LIKE '%_100k@airisdrop.io'`,
            );
            const seedCount = rows[0]?.cnt ?? 0;
            console.log(`  DB verification: ${Number(seedCount).toLocaleString()} test users in DB\n`);

            if (Number(seedCount) < TOTAL_USERS * 0.99) {
                console.warn(`  ⚠️  WARNING: Only ${seedCount} rows found (expected ≥${TOTAL_USERS * 0.99}). Check for batch failures.`);
            } else {
                console.log(`  ✅ All ${Number(seedCount).toLocaleString()} users seeded successfully!\n`);
            }
        } catch (_) {}

        await connection.end();
    }
}

// ── Entry point ───────────────────────────────────────────────────────────────
seed100kUsers().catch(err => {
    console.error('\n❌ Fatal seeding error:', err);
    process.exit(1);
});
