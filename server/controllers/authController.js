const pool = require('../config/mysql');
const admin = require('../config/firebaseAdmin');

async function syncUser(req, res) {
    const { idToken, email, role, lat, lon, uid: bodyUid, displayName, display_name, authProvider } = req.body;

    // Handle direct sync payload without idToken if uid is provided
    if (!idToken && bodyUid) {
        return syncUserDirect(req, res);
    }

    if (!idToken) {
        return res.status(400).json({ error: 'idToken or uid is required' });
    }

    let decoded;
    try {
        decoded = await admin.auth().verifyIdToken(idToken);
    } catch (err) {
        return res.status(401).json({ error: 'Invalid Firebase token' });
    }

    const { uid } = decoded;
    const userEmail = email || decoded.email || `uid_${uid}@airisdrop.local`;
    const name = displayName || display_name || userEmail.split('@')[0];
    const provider = authProvider || 'email';

    try {
        await pool.execute(
            `INSERT INTO users (uid, email, display_name, auth_provider, created_at, last_login)
             VALUES (?, ?, ?, ?, NOW(), NOW())
             ON DUPLICATE KEY UPDATE
               last_login = NOW(),
               display_name = VALUES(display_name),
               email = VALUES(email)`,
            [uid, userEmail, name, provider]
        );

        console.log(`[AuthController] Sync user: ${userEmail} (${uid})`);

        return res.json({
            success: true,
            uid,
            email: userEmail,
            displayName: name,
            authProvider: provider,
            message: 'User synced with Firebase & MySQL',
        });
    } catch (err) {
        console.error('[AuthController] Sync DB error:', err);
        return res.status(500).json({ error: 'Database sync failed' });
    }
}

async function syncUserDirect(req, res) {
    const { uid, email, displayName, display_name, authProvider } = req.body;

    if (!uid || !email) {
        return res.status(400).json({ error: 'uid and email are required' });
    }

    const name = displayName || display_name || email.split('@')[0];
    const provider = authProvider || 'email';

    try {
        await pool.execute(
            `INSERT INTO users (uid, email, display_name, auth_provider, created_at, last_login)
             VALUES (?, ?, ?, ?, NOW(), NOW())
             ON DUPLICATE KEY UPDATE 
               last_login = NOW(),
               display_name = VALUES(display_name),
               email = VALUES(email)`,
            [uid, email, name, provider]
        );

        console.log(`[AuthController] Direct sync user: ${email} (${uid})`);
        return res.json({
            success: true,
            uid,
            email,
            displayName: name,
            authProvider: provider,
            message: 'User synced to MySQL',
        });
    } catch (err) {
        console.error('[AuthController] Sync DB error:', err);
        return res.status(500).json({ error: 'Database sync failed' });
    }
}

async function logoutUser(req, res) {
    try {
        await pool.execute(
            'UPDATE users SET is_online = 0 WHERE uid = ?',
            [req.user.uid]
        );
        console.log(`[AuthController] Logout: ${req.user.email} (${req.user.uid})`);
        return res.json({ success: true, message: 'User marked offline' });
    } catch (err) {
        console.error('[AuthController] Logout error:', err);
        return res.status(500).json({ error: 'Logout failed' });
    }
}

module.exports = { syncUser, syncUserDirect, logoutUser };
