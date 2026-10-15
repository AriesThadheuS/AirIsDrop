/**
 * firebaseAdmin.js — Hardened for CI / Zero-Credential environments
 *
 * Priority order:
 *   1. FIREBASE_SERVICE_ACCOUNT_PATH env var  → cert() with existsSync guard
 *   2. ./firebase-service-account.json         → cert() with existsSync guard
 *   3. GOOGLE_APPLICATION_CREDENTIALS env var  → applicationDefault() only if
 *      the file path actually exists on disk
 *   4. Fallback                                → warn + return null (mock mode)
 *      Keeps the server process alive in CI runners that have no credentials.
 */
const admin = require('firebase-admin');
const fs = require('fs');
const path = require('path');

function initFirebaseAdmin() {
    // Already initialized — reuse existing app
    if (admin.apps.length) {
        return admin;
    }

    // ── Path 1 & 2: explicit service-account JSON file ────────────────────────
    const serviceAccountPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH
        || path.resolve(__dirname, '../../firebase-service-account.json');

    if (fs.existsSync(serviceAccountPath)) {
        try {
            const serviceAccount = JSON.parse(fs.readFileSync(serviceAccountPath, 'utf8'));

            // Reject placeholder / dummy credentials silently
            if (
                !serviceAccount.project_id ||
                serviceAccount.project_id === 'your-project-id' ||
                !serviceAccount.private_key ||
                serviceAccount.private_key.includes('REPLACE_ME')
            ) {
                console.warn('[AirIsDrop Config] ⚠️  Service account file contains dummy data — skipping cert init.');
            } else {
                admin.initializeApp({
                    credential: admin.credential.cert(serviceAccount),
                    databaseURL: 'https://airdrop-e819e-default-rtdb.firebaseio.com',
                });
                console.log('[AirIsDrop Config] ✅ Firebase Admin SDK initialized with Service Account');
                return admin;
            }
        } catch (err) {
            console.warn(`[AirIsDrop Config] ⚠️  Failed to parse service account file: ${err.message}`);
        }
    }

    // ── Path 3: GOOGLE_APPLICATION_CREDENTIALS (ADC) ─────────────────────────
    const adcPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
    if (adcPath) {
        if (!fs.existsSync(adcPath)) {
            console.warn(
                `[AirIsDrop Config] ⚠️  GOOGLE_APPLICATION_CREDENTIALS is set but the file does not exist: ${adcPath}\n` +
                '                        Skipping applicationDefault() to avoid ENOENT crash.'
            );
        } else {
            try {
                admin.initializeApp({
                    credential: admin.credential.applicationDefault(),
                    projectId: 'airdrop-e819e',
                });
                console.log('[AirIsDrop Config] ✅ Firebase Admin initialized with Application Default Credentials');
                return admin;
            } catch (err) {
                console.warn(`[AirIsDrop Config] ⚠️  applicationDefault() failed: ${err.message}`);
            }
        }
    }

    // ── Path 4: Mock / unauthenticated mode — safe for CI ────────────────────
    console.warn(
        '[AirIsDrop Config] ⚠️  Running in mock/unauthenticated mode for CI.\n' +
        '                        Firebase Admin SDK is NOT initialized.\n' +
        '                        All Firebase operations will be no-ops.'
    );
    return null;
}

const firebaseAdmin = initFirebaseAdmin();
module.exports = firebaseAdmin;
