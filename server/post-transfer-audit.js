const mysql = require('mysql2/promise');
require('dotenv').config();

(async () => {
  try {
    const conn = await mysql.createConnection({
      host: process.env.DB_HOST || '127.0.0.1',
      user: process.env.DB_USER || 'root',
      password: process.env.DB_PASSWORD,
      database: process.env.DB_NAME || 'airisdrop'
    });

    console.log('\n=== REAL P2P SESSIONS (LAST 5) ===');
    const [sessions] = await conn.execute(
      'SELECT session_id, sender_id, receiver_id, signal_type, status, created_at FROM p2p_sessions ORDER BY created_at DESC LIMIT 5'
    );
    console.table(sessions);

    console.log('\n=== REAL TRANSFER LOGS (LAST 5) ===');
    const [logs] = await conn.execute(
      'SELECT id, session_id, file_name, file_size_bytes, sha256_checksum, transfer_status, created_at FROM transfer_logs ORDER BY id DESC LIMIT 5'
    );
    console.table(logs);

    await conn.end();
  } catch (err) {
    console.error('Audit Query Failed:', err.message);
  }
})();
