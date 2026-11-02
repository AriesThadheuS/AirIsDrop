const mysql = require('mysql2/promise');
const dotenv = require('dotenv');
const path = require('path');
dotenv.config({ path: path.join(__dirname, '../.env') });
const schemaSql = `CREATE TABLE IF NOT EXISTS users (id BIGINT AUTO_INCREMENT PRIMARY KEY, username VARCHAR(50) NOT NULL UNIQUE, email VARCHAR(100) NOT NULL UNIQUE, password_hash VARCHAR(255) NOT NULL, status ENUM('ACTIVE','SUSPENDED','PENDING') DEFAULT 'ACTIVE', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, INDEX idx_user_email (email)) ENGINE=InnoDB; CREATE TABLE IF NOT EXISTS hand_biometrics (id BIGINT AUTO_INCREMENT PRIMARY KEY, user_id BIGINT NOT NULL, landmark_vector JSON NOT NULL, gesture_type VARCHAR(30) NOT NULL, updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP, FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE) ENGINE=InnoDB; CREATE TABLE IF NOT EXISTS p2p_sessions (session_id VARCHAR(64) PRIMARY KEY, sender_id BIGINT NOT NULL, receiver_id BIGINT, sdp_offer TEXT, sdp_answer TEXT, ice_candidates JSON, signal_type ENUM('ULTRASONIC_FSK','DIRECT_P2P','STAGING_FALLBACK') DEFAULT 'ULTRASONIC_FSK', status ENUM('INITIATED','PAIRING','ACTIVE','COMPLETED','EXPIRED','FAILED') DEFAULT 'INITIATED', created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, expires_at TIMESTAMP NULL, FOREIGN KEY (sender_id) REFERENCES users(id), INDEX idx_p2p_status (session_id, status)) ENGINE=InnoDB; CREATE TABLE IF NOT EXISTS transfer_logs (id BIGINT AUTO_INCREMENT PRIMARY KEY, session_id VARCHAR(64) NOT NULL, file_name VARCHAR(255), file_size_bytes BIGINT, sha256_checksum VARCHAR(64), transfer_status ENUM('STAGED','STREAMING','SUCCESS','ABORTED'), created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (session_id) REFERENCES p2p_sessions(session_id)) ENGINE=InnoDB; CREATE TABLE IF NOT EXISTS audit_logs (id BIGINT AUTO_INCREMENT PRIMARY KEY, user_id BIGINT, action VARCHAR(50) NOT NULL, ip_address VARCHAR(45), user_agent TEXT, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP) ENGINE=InnoDB; CREATE TABLE IF NOT EXISTS user_feedback (id BIGINT AUTO_INCREMENT PRIMARY KEY, user_id BIGINT NOT NULL, session_id VARCHAR(64), rating TINYINT NOT NULL, category ENUM('ULTRASONIC_FAILURE','P2P_DISCONNECT','CAMERA_GESTURE_ERROR','UI_UX','OTHER') NOT NULL, comments TEXT, device_meta JSON, created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP, FOREIGN KEY (user_id) REFERENCES users(id)) ENGINE=InnoDB;`;
async function runMigration() {
  const host = process.env.DB_HOST || 'localhost';
  const user = process.env.DB_USER || 'root';
  const password = process.env.DB_PASSWORD || '';
  const database = process.env.DB_NAME || 'airisdrop_db';
  const port = parseInt(process.env.DB_PORT || '3306', 10);
  console.log('[BOOTSTRAP] Connecting to MySQL server at '+host+':'+port);
  try {
    const rootConnection = await mysql.createConnection({ host, user, password, port });
    await rootConnection.query('CREATE DATABASE IF NOT EXISTS `'+database+'`;');
    console.log('[BOOTSTRAP] Database \''+database+'\' created/verified.');
    await rootConnection.end();
    const dbConnection = await mysql.createConnection({ host, user, password, database, port, multipleStatements: true });
    await dbConnection.query(schemaSql);
    console.log('[MIGRATION] SUCCESS: 6 tables verified/created.');
    await dbConnection.end();
    process.exit(0);
  } catch (err) {
    console.error('[MIGRATION ERROR] Migration failed:', err.message);
    process.exit(1);
  }
}
runMigration();
