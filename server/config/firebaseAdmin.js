const admin = require('firebase-admin');
const fs = require('fs');
const path = require('path');

const serviceAccountPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH || './firebase-service-account.json';

if (!admin.apps.length) {
    if (fs.existsSync(serviceAccountPath)) {
        admin.initializeApp({
            credential: admin.credential.cert(require(path.resolve(serviceAccountPath))),
            databaseURL: "https://airdrop-e819e-default-rtdb.firebaseio.com"
        });
        console.log('[AirIsDrop Config] ✅ Firebase Admin SDK initialized with Service Account');
    } else {
        admin.initializeApp({
            credential: admin.credential.applicationDefault(),
            projectId: "airdrop-e819e"
        });
        console.warn('[AirIsDrop Config] ⚠️ Firebase Admin initialized with Application Default Credentials');
    }
}

module.exports = admin;
