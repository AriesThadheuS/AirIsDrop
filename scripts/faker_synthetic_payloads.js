/**
 * ═════════════════════════════════════════════════════════════════════════════
 * AirIsDrop — Faker.js / Chance.js Synthetic User & Payload Generator
 * Ecosystem 4  |  100,000 unique test payloads
 * ═════════════════════════════════════════════════════════════════════════════
 *
 * Generates:
 *   1. User profiles  — UUID, realistic email, IP, localized user-agent
 *   2. Text payloads  — alphanumeric, special chars, unicode, base64 blobs
 *   3. File stubs     — JPEG / PNG / PDF binary headers for S3 upload stress
 *   4. Session seeds  — complete ephemeral_sessions rows ready for DB insert
 *
 * Outputs (written to test-data/ directory):
 *   test-data/users_100k.json          — 100,000 user profiles
 *   test-data/text_payloads_1k.json    — 1,000 text payload samples
 *   test-data/file_stubs_100.json      — 100 mock media file descriptors
 *   test-data/session_seeds_1k.json    — 1,000 ready-to-insert session rows
 *
 * Usage:
 *   node scripts/faker_synthetic_payloads.js
 *   BATCH_SIZE=5000 node scripts/faker_synthetic_payloads.js
 *
 * Install deps:
 *   npm install --save-dev @faker-js/faker chance
 * ═════════════════════════════════════════════════════════════════════════════
 */

'use strict';

const fs   = require('fs');
const path = require('path');

// ── Try to load faker — graceful fallback if not installed ───────────────────
let faker;
try {
    faker = require('@faker-js/faker').faker;
} catch {
    console.warn('[Faker] @faker-js/faker not installed — using built-in deterministic generator');
    faker = null;
}

let Chance;
try {
    Chance = require('chance');
} catch {
    Chance = null;
}

const chance = Chance ? new Chance() : null;

// ── Output directory ─────────────────────────────────────────────────────────
const OUT_DIR = path.join(__dirname, '..', 'test-data');
if (!fs.existsSync(OUT_DIR)) fs.mkdirSync(OUT_DIR, { recursive: true });

// ── Constants ─────────────────────────────────────────────────────────────────
const TOTAL_USERS     = Number(process.env.TOTAL_USERS     ?? 100_000);
const TEXT_SAMPLES    = Number(process.env.TEXT_SAMPLES    ?? 1_000);
const FILE_STUBS      = Number(process.env.FILE_STUBS      ?? 100);
const SESSION_SEEDS   = Number(process.env.SESSION_SEEDS   ?? 1_000);
const BATCH_SIZE      = Number(process.env.BATCH_SIZE      ?? 5_000);
const DRY_RUN         = process.env.DRY_RUN === 'true';

// ── Utility RNG (when faker not available) ────────────────────────────────────
const crypto = require('crypto');

function randomHex(bytes = 16) {
    return crypto.randomBytes(bytes).toString('hex');
}

function randomUUID() {
    const hex = randomHex(16);
    return [
        hex.slice(0, 8),
        hex.slice(8, 12),
        '4' + hex.slice(13, 16),
        hex.slice(16, 20),
        hex.slice(20, 32),
    ].join('-');
}

function randomEmail(idx) {
    if (faker) return faker.internet.email();
    const domains = ['gmail.com', 'outlook.com', 'yahoo.com', 'airisdrop.io', 'proton.me'];
    const name    = `user${idx}_${randomHex(3)}`;
    return `${name}@${domains[idx % domains.length]}`;
}

function randomIp() {
    if (faker) return faker.internet.ip();
    return Array.from({ length: 4 }, () => Math.floor(Math.random() * 254) + 1).join('.');
}

function randomLocale() {
    const locales = ['en-US', 'en-GB', 'de-DE', 'fr-FR', 'ja-JP', 'ko-KR', 'zh-CN', 'pt-BR', 'es-MX', 'hi-IN', 'ar-SA', 'ta-IN'];
    return locales[Math.floor(Math.random() * locales.length)];
}

function randomUserAgent() {
    if (faker) return faker.internet.userAgent();
    const agents = [
        'Mozilla/5.0 (Linux; Android 14; Pixel 8 Pro) AppleWebKit/537.36 Chrome/120.0.0.0',
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15',
        'Mozilla/5.0 (Windows NT 11.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0',
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_2) AppleWebKit/605.1.15 Safari/605.1.15',
        'Mozilla/5.0 (X11; Linux x86_64; rv:120.0) Gecko/20100101 Firefox/120.0',
        'Mozilla/5.0 (Linux; Android 14; Samsung SM-S928B) Chrome/120.0.0.0',
    ];
    return agents[Math.floor(Math.random() * agents.length)];
}

function randomDisplayName() {
    if (faker) return faker.person.fullName();
    const first = ['Alice', 'Bob', 'Carlos', 'Diana', 'Ethan', 'Fatima', 'Guo', 'Hana', 'Ivan', 'Julia'];
    const last  = ['Smith', 'Patel', 'Kim', 'Nguyen', 'Santos', 'Müller', 'Chen', 'Johnson', 'Ali', 'Park'];
    return `${first[Math.floor(Math.random() * first.length)]} ${last[Math.floor(Math.random() * last.length)]}`;
}

// ── Text payload generators ───────────────────────────────────────────────────

function generateAlphanumeric(len = 256) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    return Array.from({ length: len }, () => chars[Math.floor(Math.random() * chars.length)]).join('');
}

function generateSpecialChars() {
    // Common special chars that might stress SQL sanitisation / JSON encoding
    return '!@#$%^&*()_+-=[]{}|;\':",./<>?`~\\' + '\x00\x01\x1f\x7f\xff';
}

function generateUnicode() {
    if (faker) return faker.lorem.sentence() + ' 日本語テスト 한국어 العربية ελληνικά 中文测试 🚀✨🌍💾🔐';
    return 'AirIsDrop test: 日本語 한국어 العربية中文 ελληνικά 🚀✨💾🔐 \u200B\u200C\u200D\uFEFF';
}

function generateBase64Blob(sizeBytes = 1024) {
    return crypto.randomBytes(sizeBytes).toString('base64');
}

function generateLargeTextPayload(kb = 10) {
    // 10 KB repeating pattern — stress-tests LONGTEXT column
    return 'AIRISDROP_STRESS_'.repeat(Math.ceil((kb * 1024) / 17)).slice(0, kb * 1024);
}

// ── Mock media file binary stubs ──────────────────────────────────────────────
// Real JPEG/PNG/PDF magic bytes followed by random payload
// (not valid images — just enough to test content-type routing)

function jpegStub(sizeKb = 64) {
    const header = Buffer.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46]);
    const body   = crypto.randomBytes(sizeKb * 1024 - header.length);
    const footer = Buffer.from([0xFF, 0xD9]);
    return Buffer.concat([header, body, footer]).toString('base64');
}

function pngStub(sizeKb = 32) {
    const header = Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]);
    const body   = crypto.randomBytes(sizeKb * 1024 - header.length);
    return Buffer.concat([header, body]).toString('base64');
}

function pdfStub(sizeKb = 128) {
    const header = Buffer.from('%PDF-1.7\n%\xBF\xF7\xA2\xFE\n', 'binary');
    const body   = crypto.randomBytes(sizeKb * 1024 - header.length);
    const eof    = Buffer.from('\n%%EOF', 'binary');
    return Buffer.concat([header, body, eof]).toString('base64');
}

// ── Biometric hash generator ──────────────────────────────────────────────────
function generateBiometricHash() {
    return crypto.createHash('sha256').update(randomHex(32)).digest('hex').slice(0, 64);
}

// ─────────────────────────────────────────────────────────────────────────────
// GENERATOR 1: 100,000 User Profiles
// ─────────────────────────────────────────────────────────────────────────────
async function generateUsers() {
    console.log(`\n📦 Generating ${TOTAL_USERS.toLocaleString()} synthetic user profiles…`);
    const startMs = Date.now();

    const outPath = path.join(OUT_DIR, 'users_100k.json');
    const stream  = fs.createWriteStream(outPath);
    stream.write('[\n');

    let count = 0;
    for (let i = 0; i < TOTAL_USERS; i++) {
        const user = {
            user_id:      randomUUID(),
            firebase_uid: randomHex(14),              // 28-char hex UID
            email:        randomEmail(i),
            display_name: randomDisplayName(),
            password_hash: '$2b$12$' + randomHex(22), // bcrypt format placeholder
            locale:       randomLocale(),
            ip_address:   randomIp(),
            user_agent:   randomUserAgent(),
            biometrics_enrolled: Math.random() > 0.7, // 30% enrolled
            created_at:   new Date(Date.now() - Math.random() * 365 * 24 * 3600 * 1000).toISOString(),
        };

        if (!DRY_RUN) {
            stream.write(JSON.stringify(user) + (i < TOTAL_USERS - 1 ? ',\n' : '\n'));
        }

        count++;
        if (count % BATCH_SIZE === 0) {
            const pct = ((count / TOTAL_USERS) * 100).toFixed(1);
            process.stdout.write(`\r  Progress: ${count.toLocaleString()} / ${TOTAL_USERS.toLocaleString()} (${pct}%)`);
        }
    }

    stream.write(']');
    stream.end();

    const elapsed = ((Date.now() - startMs) / 1000).toFixed(2);
    console.log(`\n  ✅ ${count.toLocaleString()} users generated in ${elapsed}s → ${outPath}`);
    return count;
}

// ─────────────────────────────────────────────────────────────────────────────
// GENERATOR 2: Text Payload Samples (1,000)
// ─────────────────────────────────────────────────────────────────────────────
function generateTextPayloads() {
    console.log(`\n📝 Generating ${TEXT_SAMPLES} text payload samples…`);

    const payloads = [];
    const categories = [
        'alphanumeric',
        'special_chars',
        'unicode',
        'base64',
        'large_10kb',
        'sql_injection',
        'xss_attempt',
        'json_blob',
        'empty',
        'single_char',
    ];

    for (let i = 0; i < TEXT_SAMPLES; i++) {
        const category = categories[i % categories.length];
        let content;

        switch (category) {
            case 'alphanumeric':
                content = generateAlphanumeric(Math.floor(Math.random() * 4000) + 64);
                break;
            case 'special_chars':
                content = generateSpecialChars() + generateAlphanumeric(32);
                break;
            case 'unicode':
                content = generateUnicode() + ' ' + generateAlphanumeric(64);
                break;
            case 'base64':
                content = generateBase64Blob(256);
                break;
            case 'large_10kb':
                content = generateLargeTextPayload(10);
                break;
            case 'sql_injection':
                // Classic SQL injection strings — must be sanitised by the server
                content = `'; DROP TABLE users; --  OR 1=1  UNION SELECT * FROM users`;
                break;
            case 'xss_attempt':
                content = `<script>alert('XSS')</script><img src=x onerror=alert(1)>`;
                break;
            case 'json_blob':
                content = JSON.stringify({ key: randomHex(8), value: randomAlphanumeric(), nested: { level: 2 } });
                break;
            case 'empty':
                content = '';
                break;
            case 'single_char':
                content = 'A';
                break;
            default:
                content = generateAlphanumeric(128);
        }

        payloads.push({
            id:         `PAY-${i + 1}`,
            category,
            content,
            byteLength: Buffer.byteLength(content, 'utf8'),
            generated_at: new Date().toISOString(),
        });
    }

    const outPath = path.join(OUT_DIR, 'text_payloads_1k.json');
    if (!DRY_RUN) fs.writeFileSync(outPath, JSON.stringify(payloads, null, 2));
    console.log(`  ✅ ${payloads.length} text payloads generated → ${outPath}`);
    return payloads.length;
}

function randomAlphanumeric() {
    return generateAlphanumeric(32 + Math.floor(Math.random() * 32));
}

// ─────────────────────────────────────────────────────────────────────────────
// GENERATOR 3: Mock Media File Stubs (100)
// ─────────────────────────────────────────────────────────────────────────────
function generateFileStubs() {
    console.log(`\n🖼️  Generating ${FILE_STUBS} mock media file stubs…`);

    const files = [];
    const types = ['jpeg', 'png', 'pdf'];

    for (let i = 0; i < FILE_STUBS; i++) {
        const type    = types[i % types.length];
        const sizeKb  = [32, 64, 128, 256, 512, 1024][i % 6];
        const fileId  = `FILE-${String(i + 1).padStart(4, '0')}`;

        let b64data;
        let mimeType;
        let extension;

        switch (type) {
            case 'jpeg':
                b64data   = jpegStub(sizeKb);
                mimeType  = 'image/jpeg';
                extension = '.jpg';
                break;
            case 'png':
                b64data   = pngStub(Math.min(sizeKb, 64));
                mimeType  = 'image/png';
                extension = '.png';
                break;
            case 'pdf':
                b64data   = pdfStub(sizeKb);
                mimeType  = 'application/pdf';
                extension = '.pdf';
                break;
        }

        files.push({
            id:           fileId,
            type,
            mimeType,
            sizeKb,
            filename:     `${fileId}_stress_payload${extension}`,
            s3_key_prefix: `sessions/stress_test/${fileId}`,
            // Store only first 256 chars of base64 for the manifest
            // (full blob written separately if needed)
            b64_preview:  b64data.slice(0, 256) + '…',
            byte_length:  Math.round(sizeKb * 1024),
            generated_at: new Date().toISOString(),
        });
    }

    const outPath = path.join(OUT_DIR, 'file_stubs_100.json');
    if (!DRY_RUN) fs.writeFileSync(outPath, JSON.stringify(files, null, 2));
    console.log(`  ✅ ${files.length} file stubs generated → ${outPath}`);
    return files.length;
}

// ─────────────────────────────────────────────────────────────────────────────
// GENERATOR 4: Session Seeds (1,000) — ready-to-insert MySQL rows
// ─────────────────────────────────────────────────────────────────────────────
function generateSessionSeeds() {
    console.log(`\n🗄️  Generating ${SESSION_SEEDS} ephemeral session seeds…`);

    const sessions = [];
    const chiralities = ['LEFT', 'RIGHT'];
    const payloadTypes = ['TEXT', 'FILE'];

    for (let i = 0; i < SESSION_SEEDS; i++) {
        const sessionId    = `AIR-FAKER-${Date.now()}-${i}`;
        const payloadType  = payloadTypes[i % 2];
        const chirality    = chiralities[i % 2];
        const senderUserId = randomUUID();
        const fbUid        = randomHex(14);
        const hash         = generateBiometricHash();
        const freqHz       = 18500 + Math.random() * 1500; // 18.5–20.0 kHz

        const session = {
            session_id:          sessionId,
            sender_user_id:      senderUserId,
            sender_firebase_uid: fbUid,
            biometric_hash:      hash,
            hand_chirality:      chirality,
            payload_type:        payloadType,
            payload_data:        payloadType === 'TEXT'
                ? generateAlphanumeric(128 + Math.floor(Math.random() * 512))
                : null,
            s3_object_key:       payloadType === 'FILE'
                ? `sessions/${sessionId}/payload_${i}.bin.enc`
                : null,
            s3_presigned_url:    payloadType === 'FILE'
                ? `https://airisdrop-payloads-prod.s3.us-east-1.amazonaws.com/sessions/${sessionId}/payload_${i}.bin.enc?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Expires=120&X-Amz-Signature=${randomHex(32)}`
                : null,
            ultrasonic_frequency: freqHz.toFixed(2),
            ultrasonic_token:     randomHex(32),
            is_active:            1,
            created_at:           new Date().toISOString(),
        };

        sessions.push(session);
    }

    const outPath = path.join(OUT_DIR, 'session_seeds_1k.json');
    if (!DRY_RUN) fs.writeFileSync(outPath, JSON.stringify(sessions, null, 2));
    console.log(`  ✅ ${sessions.length} session seeds generated → ${outPath}`);
    return sessions.length;
}

// ─────────────────────────────────────────────────────────────────────────────
// SUMMARY MANIFEST
// ─────────────────────────────────────────────────────────────────────────────
function writeManifest(stats) {
    const manifest = {
        generated_at:      new Date().toISOString(),
        dry_run:           DRY_RUN,
        generator_version: '2.0.0',
        stats,
        output_files: {
            users:    'test-data/users_100k.json',
            texts:    'test-data/text_payloads_1k.json',
            files:    'test-data/file_stubs_100.json',
            sessions: 'test-data/session_seeds_1k.json',
        },
        payload_categories: [
            'alphanumeric', 'special_chars', 'unicode',
            'base64', 'large_10kb', 'sql_injection',
            'xss_attempt', 'json_blob', 'empty', 'single_char',
        ],
        file_types:    ['jpeg', 'png', 'pdf'],
        chiralities:   ['LEFT', 'RIGHT'],
        freq_range_hz: '18500–20000',
    };
    const outPath = path.join(OUT_DIR, 'generation_manifest.json');
    if (!DRY_RUN) fs.writeFileSync(outPath, JSON.stringify(manifest, null, 2));
    console.log(`\n📋 Manifest → ${outPath}`);
}

// ─────────────────────────────────────────────────────────────────────────────
// MAIN
// ─────────────────────────────────────────────────────────────────────────────
(async () => {
    const banner = '═'.repeat(72);
    console.log('\n' + banner);
    console.log('  AirIsDrop — Faker.js Synthetic Data Generator  v2.0');
    console.log(banner);
    console.log(`  Users:    ${TOTAL_USERS.toLocaleString()}`);
    console.log(`  Texts:    ${TEXT_SAMPLES.toLocaleString()}`);
    console.log(`  Files:    ${FILE_STUBS.toLocaleString()}`);
    console.log(`  Sessions: ${SESSION_SEEDS.toLocaleString()}`);
    console.log(`  Output:   ${OUT_DIR}`);
    console.log(`  Faker:    ${faker ? '@faker-js/faker loaded ✅' : 'built-in fallback RNG ⚠️'}`);
    console.log(`  Chance:   ${chance ? 'chance.js loaded ✅' : 'not installed ⚠️'}`);
    console.log(`  Dry run:  ${DRY_RUN}`);
    console.log(banner + '\n');

    const t0 = Date.now();

    const userCount    = await generateUsers();
    const textCount    = generateTextPayloads();
    const fileCount    = generateFileStubs();
    const sessionCount = generateSessionSeeds();

    const elapsed = ((Date.now() - t0) / 1000).toFixed(2);
    const stats = { userCount, textCount, fileCount, sessionCount, elapsedSeconds: parseFloat(elapsed) };
    writeManifest(stats);

    console.log('\n' + banner);
    console.log('  GENERATION COMPLETE');
    console.log(banner);
    console.log(`  Users    : ${userCount.toLocaleString()}`);
    console.log(`  Texts    : ${textCount.toLocaleString()}`);
    console.log(`  Files    : ${fileCount.toLocaleString()}`);
    console.log(`  Sessions : ${sessionCount.toLocaleString()}`);
    console.log(`  Elapsed  : ${elapsed}s`);
    console.log(banner + '\n');
})().catch(err => {
    console.error('❌ Fatal error:', err);
    process.exit(1);
});
