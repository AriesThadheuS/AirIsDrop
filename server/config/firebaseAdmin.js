'use strict';
/**
 * ============================================================
 * AirIsDrop — server/config/firebaseAdmin.js
 * Firebase Admin SDK initialization — env-var first (Render/Cloud),
 * file fallback for local dev. No .json private key in Git.
 * ============================================================
 *
 * Priority order:
 *  1. FIREBASE_SERVICE_ACCOUNT_BASE64  (single base64-encoded JSON — Render secret)
 *  2. FIREBASE_PROJECT_ID + FIREBASE_CLIENT_EMAIL + FIREBASE_PRIVATE_KEY (3 env vars)
 *  3. GOOGLE_APPLICATION_CREDENTIALS   (ADC — Cloud Run, GKE)
 *  4. server/config/firebase-service-account.json  (local dev file)
 *  5. Warn + return null                (graceful degradation in dev)
 */

const admin = require('firebase-admin');
const fs    = require('fs');
const path  = require('path');

function initializeFirebase() {
  // Guard: only initialize once
  if (admin.apps.length > 0) return admin.app();

  const DB_URL = 'https://airdrop-e819e-default-rtdb.firebaseio.com';

  // ── Priority 1: Base64-encoded service account JSON ──────────────────────
  const b64 = process.env.FIREBASE_SERVICE_ACCOUNT_BASE64;
  if (b64) {
    try {
      const json = JSON.parse(Buffer.from(b64, 'base64').toString('utf8'));
      return admin.initializeApp({
        credential:  admin.credential.cert(json),
        databaseURL: DB_URL,
      });
    } catch (e) {
      console.warn('[firebaseAdmin] FIREBASE_SERVICE_ACCOUNT_BASE64 parse failed:', e.message);
    }
  }

  // ── Priority 2: Individual env vars (project_id + client_email + private_key) ─
  const projectId   = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKey  = process.env.FIREBASE_PRIVATE_KEY
    ? process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n')
    : null;

  if (projectId && clientEmail && privateKey) {
    try {
      return admin.initializeApp({
        credential: admin.credential.cert({ project_id: projectId, client_email: clientEmail, private_key: privateKey }),
        databaseURL: DB_URL,
      });
    } catch (e) {
      console.warn('[firebaseAdmin] Env-var credential init failed:', e.message);
    }
  }

  // ── Priority 3: Application Default Credentials (Cloud Run / GKE) ────────
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    try {
      return admin.initializeApp({
        credential:  admin.credential.applicationDefault(),
        databaseURL: DB_URL,
      });
    } catch (e) {
      console.warn('[firebaseAdmin] ADC init failed:', e.message);
    }
  }

  // ── Priority 4: Local service account JSON file ───────────────────────────
  const certPath = path.join(__dirname, 'firebase-service-account.json');
  if (fs.existsSync(certPath)) {
    try {
      const sa = require(certPath);
      if (sa.private_key && !sa.private_key.includes('PLACEHOLDER') && !sa.private_key.includes('DUMMY')) {
        return admin.initializeApp({
          credential:  admin.credential.cert(sa),
          databaseURL: DB_URL,
        });
      }
    } catch (e) {
      console.warn('[firebaseAdmin] firebase-service-account.json invalid:', e.message);
    }
  }

  // ── Priority 5: Graceful degradation (local dev without credentials) ──────
  console.warn('[firebaseAdmin] ⚠️  No Firebase credentials found — running without Admin SDK. Token verification will fail in production.');
  return null;
}

const firebaseApp = initializeFirebase();
if (firebaseApp) {
  console.log('[firebaseAdmin] ✅ Firebase Admin SDK initialized');
}

module.exports = admin;
