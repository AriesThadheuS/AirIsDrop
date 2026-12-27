const pool = require('../config/mysql');

async function createAuditLog(req, res) {
    const {
        transfer_id,
        sender_email,
        receiver_email,
        file_size,
        transfer_status,
        distance_meters,
        mode,
    } = req.body;

    const callerEmail = String(req.user?.email || '').trim().toLowerCase();
    if (!callerEmail) {
        return res.status(401).json({ error: 'Unauthorized', code: 'CALLER_EMAIL_REQUIRED' });
    }
    const tid = transfer_id || `LOG-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    const sEmail = callerEmail || String(sender_email || '').trim().toLowerCase();
    const rEmail = String(receiver_email || 'unknown@airisdrop.local').trim().toLowerCase();
    const size = parseInt(file_size) || 0;
    const status = transfer_status || 'SUCCESS';
    const dist = parseFloat(distance_meters) || 0;
    const transferMode = mode === 'SIMO' ? 'SIMO' : 'SISO';

    try {
        await pool.execute(
            `INSERT INTO transfer_logs 
             (transfer_id, sender_email, receiver_email, file_size, transfer_status, distance_meters, mode, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, NOW())`,
            [tid, sEmail, rEmail, size, status, dist, transferMode]
        );
        console.log(`[AuditController] 📝 Audit log created: ${tid} [${status}] - ${dist}m (${transferMode})`);
        return res.status(201).json({ success: true, transfer_id: tid });
    } catch (err) {
        console.error('[AuditController] Audit insertion failed:', err.message);
        return res.status(500).json({ error: 'Failed to record audit log', details: err.message });
    }
}

async function getAuditLogs(req, res) {
    const callerEmail = String(req.user?.email || '').trim().toLowerCase();
    if (!callerEmail) {
        return res.status(401).json({ error: 'Unauthorized', code: 'CALLER_EMAIL_REQUIRED' });
    }
    try {
        const [rows] = await pool.execute(
            `SELECT transfer_id, sender_email, receiver_email, file_size, transfer_status, distance_meters, mode, created_at
             FROM transfer_logs
             WHERE LOWER(sender_email) = ? OR LOWER(receiver_email) = ?
             ORDER BY created_at DESC
             LIMIT 100`,
            [callerEmail, callerEmail]
        );
        return res.json({ success: true, logs: rows });
    } catch (err) {
        console.error('[AuditController] Get audit logs failed:', err.message);
        return res.status(500).json({ error: 'Failed to query transfer logs' });
    }
}

module.exports = { createAuditLog, getAuditLogs };
