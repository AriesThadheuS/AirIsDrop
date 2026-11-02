const express = require('express');
const router = express.Router();
const db = require('../config/db');

router.post('/stage', async (req, res) => {
  const { session_id, sender_id, payload_meta, expires_at } = req.body;
  try {
    await db.query('INSERT INTO p2p_sessions (session_id, sender_id, status, expires_at, signal_type) VALUES (?, ?, "INITIATED", ?, "ULTRASONIC_FSK") ON DUPLICATE KEY UPDATE status="INITIATED"', [session_id, sender_id, expires_at || new Date(Date.now()+60000)]);
    res.json({ success: true, session_id });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.get('/session/:sessionId', async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM p2p_sessions WHERE session_id = ? AND status = "INITIATED" AND (expires_at IS NULL OR expires_at > NOW())', [req.params.sessionId]);
    if (rows.length === 0) return res.status(404).json({ error: 'Session not found or expired' });
    res.json({ session: rows[0], registered: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

router.post('/complete', async (req, res) => {
  const { session_id } = req.body;
  try {
    await db.query('UPDATE p2p_sessions SET status = "COMPLETED" WHERE session_id = ?', [session_id]);
    await db.query('INSERT INTO transfer_logs (session_id, transfer_status) VALUES (?, "SUCCESS")', [session_id]);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});
module.exports = router;
