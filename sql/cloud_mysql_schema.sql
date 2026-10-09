-- ─────────────────────────────────────────────────────────────────────────────
-- AirIsDrop — Cloud MySQL Schema  (AWS RDS MySQL 8.0+)
-- Zero-Trace Ephemeral Payload + Hand Biometric Storage
-- ─────────────────────────────────────────────────────────────────────────────
--
-- Apply with:
--   mysql -h <AWS_RDS_ENDPOINT> -u <ADMIN_USER> -p < sql/cloud_mysql_schema.sql
--
-- Tables:
--   users               — Firebase-linked account records
--   ephemeral_sessions  — Zero-trace payload sessions (TTL: 60s)
--
-- Auto-purge:
--   MySQL Event Scheduler fires every 5 seconds and hard-deletes sessions
--   that are older than 60 seconds OR marked is_active = FALSE.
-- ─────────────────────────────────────────────────────────────────────────────

SET NAMES utf8mb4;
SET time_zone = '+00:00';

-- ── Database ──────────────────────────────────────────────────────────────────
CREATE DATABASE IF NOT EXISTS airisdrop
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE airisdrop;

-- ── users ─────────────────────────────────────────────────────────────────────
-- Primary account table.  Linked to Firebase Auth via firebase_uid.
-- Stores no raw biometric data — hashes only.
CREATE TABLE IF NOT EXISTS users (
    -- UUID v4 primary key — never expose sequential integer IDs
    user_id         CHAR(36)        NOT NULL DEFAULT (UUID())  COMMENT 'UUID v4 PK',
    firebase_uid    VARCHAR(128)    NOT NULL                   COMMENT 'Firebase Auth UID',
    email           VARCHAR(320)    NOT NULL                   COMMENT 'Verified email address',
    display_name    VARCHAR(128)    NOT NULL DEFAULT ''        COMMENT 'User display name',
    password_hash   VARCHAR(256)    NULL                       COMMENT 'Bcrypt hash (null = Firebase-only auth)',
    auth_provider   ENUM('email','google','apple','firebase')
                                    NOT NULL DEFAULT 'email'   COMMENT 'Auth provider',
    biometrics_enrolled BOOLEAN     NOT NULL DEFAULT FALSE     COMMENT '18D vector registered',
    created_at      TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,
    last_login      TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP
                                    ON UPDATE CURRENT_TIMESTAMP,

    PRIMARY KEY (user_id),
    UNIQUE KEY uq_users_email        (email),
    UNIQUE KEY uq_users_firebase_uid (firebase_uid),
    INDEX  idx_users_created_at      (created_at)
)   ENGINE=InnoDB
    ROW_FORMAT=DYNAMIC
    COMMENT='AirIsDrop user accounts — Firebase-linked';


-- ── ephemeral_sessions ────────────────────────────────────────────────────────
-- Zero-trace session store.  Every row self-destructs within 60 seconds.
-- Payload storage is split:
--   TEXT payloads  → payload_data   (LONGTEXT, encrypted AES-256-GCM in-flight)
--   FILE payloads  → s3_presigned_url (120s TTL presigned S3 URL)
CREATE TABLE IF NOT EXISTS ephemeral_sessions (
    session_id          VARCHAR(64)     NOT NULL               COMMENT 'AIR-<timestamp> or UUID',

    -- Sender linkage
    sender_user_id      CHAR(36)        NOT NULL               COMMENT 'FK → users.user_id',
    sender_firebase_uid VARCHAR(128)    NOT NULL DEFAULT ''    COMMENT 'Redundant fast lookup',

    -- Biometric verification
    biometric_hash      VARCHAR(64)     NOT NULL DEFAULT ''    COMMENT 'SHA-256 truncated 64-char hand hash',
    hand_chirality      ENUM('LEFT','RIGHT')
                                        NOT NULL DEFAULT 'RIGHT' COMMENT 'Hand laterality from MediaPipe',

    -- Payload type + storage routing
    payload_type        ENUM('TEXT','FILE')
                                        NOT NULL DEFAULT 'TEXT' COMMENT 'Payload storage path',
    payload_data        LONGTEXT        NULL                   COMMENT 'AES-GCM-256 ciphertext (TEXT payloads)',
    s3_object_key       VARCHAR(512)    NULL                   COMMENT 'S3 object key for FILE payloads',
    s3_presigned_url    VARCHAR(1024)   NULL                   COMMENT 'Short-lived presigned S3 download URL (120s)',

    -- Ultrasonic pairing
    ultrasonic_frequency  FLOAT         NULL                   COMMENT '18500–20000 Hz FSK carrier',
    ultrasonic_token      VARCHAR(64)   NULL                   COMMENT 'HMAC-SHA256 acoustic session token',

    -- Lifecycle
    is_active           BOOLEAN         NOT NULL DEFAULT TRUE  COMMENT 'FALSE = purge immediately',
    receiver_uid        VARCHAR(128)    NULL                   COMMENT 'Firebase UID of receiver (set on claim)',
    downloaded_at       TIMESTAMP       NULL                   COMMENT 'Timestamp of successful claim',
    created_at          TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,

    PRIMARY KEY (session_id),
    CONSTRAINT fk_sessions_sender
        FOREIGN KEY (sender_user_id)
        REFERENCES  users (user_id)
        ON DELETE CASCADE
        ON UPDATE CASCADE,
    INDEX idx_sessions_sender_uid    (sender_user_id),
    INDEX idx_sessions_created_at    (created_at),
    INDEX idx_sessions_is_active     (is_active),
    INDEX idx_sessions_chirality     (hand_chirality),
    -- Composite index for the purge event query
    INDEX idx_sessions_purge         (is_active, created_at)
)   ENGINE=InnoDB
    ROW_FORMAT=DYNAMIC
    COMMENT='Zero-trace ephemeral payload sessions — hard-deleted after 60s';


-- ── transfer_audit_log ────────────────────────────────────────────────────────
-- Immutable append-only audit trail.  Rows here survive after the session
-- row is purged so compliance teams can verify zero-trace enforcement.
-- Contains NO payload data — only metadata.
CREATE TABLE IF NOT EXISTS transfer_audit_log (
    log_id              BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    session_id          VARCHAR(64)     NOT NULL               COMMENT 'Original session ID (denormalised)',
    sender_firebase_uid VARCHAR(128)    NOT NULL DEFAULT '',
    receiver_firebase_uid VARCHAR(128)  NULL,
    payload_type        ENUM('TEXT','FILE') NOT NULL DEFAULT 'TEXT',
    hand_chirality      ENUM('LEFT','RIGHT') NOT NULL DEFAULT 'RIGHT',
    biometric_hash      VARCHAR(64)     NOT NULL DEFAULT '',
    file_size_bytes     BIGINT UNSIGNED NULL,
    transfer_status     ENUM('STAGED','CLAIMED','EXPIRED','PURGED','ERROR')
                                        NOT NULL DEFAULT 'STAGED',
    purge_reason        VARCHAR(128)    NULL                   COMMENT 'How/why purge triggered',
    created_at          TIMESTAMP       NOT NULL DEFAULT CURRENT_TIMESTAMP,
    completed_at        TIMESTAMP       NULL,

    PRIMARY KEY  (log_id),
    INDEX idx_audit_session          (session_id),
    INDEX idx_audit_sender           (sender_firebase_uid),
    INDEX idx_audit_created          (created_at)
)   ENGINE=InnoDB
    ROW_FORMAT=DYNAMIC
    COMMENT='Immutable audit log — no payload content, metadata only';


-- ─────────────────────────────────────────────────────────────────────────────
-- EVENT SCHEDULER: purge_ephemeral_sessions
-- ─────────────────────────────────────────────────────────────────────────────
-- Requires:  SET GLOBAL event_scheduler = ON;  (RDS parameter group)
-- Fires every 5 seconds. Hard-deletes sessions that are:
--   • Older than 60 seconds (TTL expired), OR
--   • Marked is_active = FALSE by the application (post-download purge)
-- Also writes a PURGED record to transfer_audit_log before deletion.
-- ─────────────────────────────────────────────────────────────────────────────

-- Enable the event scheduler (must be ON in RDS parameter group)
SET GLOBAL event_scheduler = ON;

DROP EVENT IF EXISTS purge_ephemeral_sessions;

DELIMITER $$

CREATE EVENT purge_ephemeral_sessions
    ON SCHEDULE EVERY 5 SECOND
    STARTS CURRENT_TIMESTAMP
    ON COMPLETION PRESERVE
    ENABLE
    COMMENT 'Zero-trace hard-delete of expired or inactive sessions every 5s'
DO
BEGIN
    DECLARE done        INT DEFAULT FALSE;
    DECLARE v_sid       VARCHAR(64);
    DECLARE v_sender    VARCHAR(128);
    DECLARE v_ptype     VARCHAR(8);
    DECLARE v_chir      VARCHAR(8);
    DECLARE v_bhash     VARCHAR(64);
    DECLARE v_reason    VARCHAR(128);

    -- Cursor over rows to purge
    DECLARE purge_cursor CURSOR FOR
        SELECT session_id,
               sender_firebase_uid,
               payload_type,
               hand_chirality,
               biometric_hash,
               CASE
                   WHEN is_active = FALSE                                 THEN 'CLAIMED_PURGE'
                   WHEN TIMESTAMPDIFF(SECOND, created_at, NOW()) >= 60   THEN 'TTL_EXPIRED'
                   ELSE 'UNKNOWN'
               END AS purge_reason
          FROM ephemeral_sessions
         WHERE is_active = FALSE
            OR TIMESTAMPDIFF(SECOND, created_at, NOW()) >= 60;

    DECLARE CONTINUE HANDLER FOR NOT FOUND SET done = TRUE;

    OPEN purge_cursor;

    purge_loop: LOOP
        FETCH purge_cursor INTO v_sid, v_sender, v_ptype, v_chir, v_bhash, v_reason;
        IF done THEN
            LEAVE purge_loop;
        END IF;

        -- Write audit record BEFORE deletion (preserves proof of purge)
        INSERT IGNORE INTO transfer_audit_log
            (session_id, sender_firebase_uid, payload_type,
             hand_chirality, biometric_hash,
             transfer_status, purge_reason, completed_at)
        VALUES
            (v_sid, v_sender, v_ptype,
             v_chir, v_bhash,
             'PURGED', v_reason, NOW())
        ON DUPLICATE KEY UPDATE
            transfer_status = 'PURGED',
            purge_reason    = v_reason,
            completed_at    = NOW();

        -- Hard delete — no soft-delete / recycle bin
        DELETE FROM ephemeral_sessions
         WHERE session_id = v_sid;

    END LOOP;

    CLOSE purge_cursor;
END$$

DELIMITER ;


-- ─────────────────────────────────────────────────────────────────────────────
-- VERIFICATION: confirm schema was applied correctly
-- ─────────────────────────────────────────────────────────────────────────────
SELECT
    TABLE_NAME,
    TABLE_ROWS,
    CREATE_TIME
FROM information_schema.TABLES
WHERE TABLE_SCHEMA = 'airisdrop'
ORDER BY TABLE_NAME;

SELECT
    EVENT_NAME,
    STATUS,
    INTERVAL_VALUE,
    INTERVAL_FIELD,
    LAST_EXECUTED
FROM information_schema.EVENTS
WHERE EVENT_SCHEMA = 'airisdrop';
