const admin = require('firebase-admin');
const fs = require('fs');
const path = require('path');

const certPath = path.join(__dirname, 'firebase-service-account.json');

function initializeFirebase() {
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS) {
    return admin.initializeApp({
      credential: admin.credential.applicationDefault(),
      databaseURL: "https://airdrop-e819e-default-rtdb.firebaseio.com"
    });
  }
  if (fs.existsSync(certPath)) {
    try {
      const serviceAccount = require(certPath);
      if (serviceAccount.private_key && !serviceAccount.private_key.includes('PLACEHOLDER') && !serviceAccount.private_key.includes('DUMMY')) {
        return admin.initializeApp({
          credential: admin.credential.cert(serviceAccount),
          databaseURL: "https://airdrop-e819e-default-rtdb.firebaseio.com"
        });
      }
    } catch (e) {
      console.warn('⚠️ Invalid firebase-service-account.json schema:', e.message);
    }
  }
  console.warn('⚠️ Running in unauthenticated local dev mode (Firebase Admin disabled).');
  return null;
}

const firebaseApp = initializeFirebase();
if (firebaseApp) {
  console.log('[AirIsDrop Config] ✅ Firebase Admin SDK initialized');
}

module.exports = admin;
