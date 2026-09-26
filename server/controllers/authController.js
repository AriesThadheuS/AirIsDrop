const pool = require('../config/mysql');
const admin = require('../config/firebaseAdmin');

async function syncUser(req, res) {
    const { idToken, email, role, lat, lon } = req.body;

    if (!idToken) {
        return res.status(400).json({ error: 'idToken is required' });
    }

    let decoded;
    try {
        decoded = await admin.auth().verifyIdToken(idToken);
    } catch (err) {
        return res.status(401).json({ error: 'Invalid Firebase token' });
    }

    const { uid } = decoded;
    const userEmail = email || decoded.email || `uid_${uid}@airisdrop.local`;
    const userRole = role || 'user';
    const latitude = lat != null ? parseFloat(lat) : null;
    const longitude = lon != null ? parseFloat(lon) : null;

    try {
        await pool.execute(
            `INSERT INTO users (uid, email, role, lat, lon, is_online, last_login)
             VALUES (?, ?, ?, ?, ?, 1, NOW())
             ON DUPLICATE KEY UPDATE
               email      = VALUES(email),
               role       = VALUES(role),
               lat        = VALUES(lat),
               lon        = VALUES(lon),
               is_online  = 1,
               last_login = NOW()`,
            [uid, userEmail, userRole, latitude, longitude]
        );

        console.log(`[AuthController] Sync user: ${userEmail} (${uid})`);

        return res.json({
            success: true,
            uid,
            email: userEmail,
            role: userRole,
            message: 'User synced with Firebase & MySQL',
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

module.exports = { syncUser, logoutUser };
