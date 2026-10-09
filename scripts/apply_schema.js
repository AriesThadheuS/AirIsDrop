/**
 * Apply the AirIsDrop cloud schema to the local development database.
 * Skips EVENT SCHEDULER statements that require SUPER privilege.
 */
'use strict';
const mysql = require('mysql2/promise');

const TABLES = {
    users: `
        CREATE TABLE IF NOT EXISTS users (
            user_id         CHAR(36)        NOT NULL DEFAULT (UUID()),
            firebase_uid    VARCHAR(128)    NOT NULL DEFAULT '',
            email           VARCHAR(320)    NOT NULL,
            display_name    VARCHAR(128)    NOT NULL DEFAULT '',
            password_hash   VARCHAR(256)    NULL,
            auth_provider   VARCHAR(32)     NOT NULL DEFAULT 'email',
            biometrics_enrolled BOOLEAN     NOT NULL DEFAULT FALSE,
            created_at      TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,
            last_login      TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
            PRIMARY KEY (user_id),
            UNIQUE KEY uq_users_email        (email),
            UNIQUE KEY uq_users_firebase_uid (firebase_uid)
        ) ENGINE=InnoDB
    `,
    ephemeral_sessions: `
        CREATE TABLE IF NOT EXISTS ephemeral_sessions (
            session_id          VARCHAR(64)     NOT NULL,
            sender_user_id      CHAR(36)        NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000',
            sender_firebase_uid VARCHAR(128)    NOT NULL DEFAULT '',
            biometric_hash      VARCHAR(64)     NOT NULL DEFAULT '',
            hand_chirality      ENUM('LEFT','RIGHT') NOT NULL DEFAULT 'RIGHT',
            payload_type        ENUM('TEXT','FILE')  NOT NULL DEFAULT 'TEXT',
            payload_data        LONGTEXT        NULL,
            s3_object_key       VARCHAR(512)    NULL,
            s3_presigned_url    VARCHAR(1024)   NULL,
            ultrasonic_frequency FLOAT          NULL,
            ultrasonic_token    VARCHAR(64)     NULL,
            is_active           BOOLEAN         NOT NULL DEFAULT TRUE,
            receiver_uid        VARCHAR(128)    NULL,
            downloaded_at       TIMESTAMP       NULL,
            created_at          TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,
            PRIMARY KEY (session_id),
            INDEX idx_sessions_created_at (created_at),
            INDEX idx_sessions_is_active  (is_active)
        ) ENGINE=InnoDB
    `,
    transfer_audit_log: `
        CREATE TABLE IF NOT EXISTS transfer_audit_log (
            log_id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
            session_id          VARCHAR(64)     NOT NULL,
            sender_firebase_uid VARCHAR(128)    NOT NULL DEFAULT '',
            receiver_firebase_uid VARCHAR(128)  NULL,
            payload_type        ENUM('TEXT','FILE') NOT NULL DEFAULT 'TEXT',
            hand_chirality      ENUM('LEFT','RIGHT') NOT NULL DEFAULT 'RIGHT',
            biometric_hash      VARCHAR(64)     NOT NULL DEFAULT '',
            file_size_bytes     BIGINT UNSIGNED NULL,
            transfer_status     ENUM('STAGED','CLAIMED','EXPIRED','PURGED','ERROR') NOT NULL DEFAULT 'STAGED',
            purge_reason        VARCHAR(128)    NULL,
            created_at          TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,
            completed_at        TIMESTAMP       NULL,
            PRIMARY KEY (log_id),
            INDEX idx_audit_session (session_id)
        ) ENGINE=InnoDB
    `,
};

(async () => {
    let c;
    try {
        c = await mysql.createConnection({
            host:     process.env.DB_HOST     || 'localhost',
            port:     Number(process.env.DB_PORT) || 3306,
            user:     process.env.DB_USER     || 'root',
            password: process.env.DB_PASSWORD || 'Aries@123',
            database: process.env.DB_NAME     || 'airisdrop',
        });
        console.log('Connected to MySQL');

        for (const [name, ddl] of Object.entries(TABLES)) {
            try {
                await c.query(ddl);
                console.log(`✅ Table ready: ${name}`);
            } catch (e) {
                console.error(`❌ ${name}: ${e.message}`);
            }
        }

        const [tables] = await c.query('SHOW TABLES');
        console.log('\nFinal tables:', tables.map(r => Object.values(r)[0]).join(', '));
    } catch (e) {
        console.error('Connection error:', e.message);
    } finally {
        if (c) await c.end();
    }
})();
