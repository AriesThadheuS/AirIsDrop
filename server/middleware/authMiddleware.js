const admin = require('../config/firebaseAdmin');

async function verifyFirebaseToken(req, res, next) {
    const authHeader = req.headers['authorization'] || '';
    if (!authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ error: 'Missing Authorization: Bearer <token>' });
    }
    const idToken = authHeader.slice(7);
    try {
        const decoded = await admin.auth().verifyIdToken(idToken);
        req.user = { uid: decoded.uid, email: decoded.email || '' };
        next();
    } catch (err) {
        console.error('[AuthMiddleware] Token verification failed:', err.code, err.message);
        return res.status(401).json({ error: 'Invalid or expired Firebase ID token' });
    }
}

module.exports = { verifyFirebaseToken };
