-- ─────────────────────────────────────────────────────────────────────────────
-- AirIsDrop MySQL Schema v3 — Ephemeral Spatial Hand-Grab + Firebase Auth
-- Database: airisdrop
-- ─────────────────────────────────────────────────────────────────────────────

CREATE DATABASE IF NOT EXISTS `airisdrop`
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

USE `airisdrop`;

-- ─────────────────────────────────────────────────────────────────────────────
-- Table: users
-- Synced from Firebase Authentication on every login
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `users` (
    `uid`          VARCHAR(128)  NOT NULL,
    `email`        VARCHAR(255)  NOT NULL,
    `role`         ENUM('user','admin','guest') NOT NULL DEFAULT 'user',
    `lat`          DOUBLE        DEFAULT NULL,
    `lon`          DOUBLE        DEFAULT NULL,
    `is_online`    TINYINT(1)    NOT NULL DEFAULT 0,
    `last_login`   DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    `created_at`   TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (`uid`),
    UNIQUE KEY `uq_email` (`email`),
    INDEX `idx_is_online` (`is_online`),
    INDEX `idx_role` (`role`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Migration: Add role column to existing tables safely (idempotent via conditional procedure)
DELIMITER //
CREATE PROCEDURE IF NOT EXISTS add_users_role_col() BEGIN
  IF NOT EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE table_name='users' AND column_name='role' AND table_schema=DATABASE()) THEN
    ALTER TABLE `users` ADD COLUMN `role` ENUM('user','admin','guest') NOT NULL DEFAULT 'user' AFTER `email`;
  END IF;
END //
DELIMITER ;
CALL add_users_role_col();
DROP PROCEDURE IF EXISTS add_users_role_col;

-- ─────────────────────────────────────────────────────────────────────────────
-- Table: encrypted_sessions
-- 60-second ephemeral sessions for spatial hand-grab transfers
-- ALIGNED with sql/setup_canonical.sql and transferRoutes.js column usage:
--   sender_id / receiver_id (ownership), mime_type, file_md5,
--   sender_verified / receiver_verified, transferred_at, initiated_at,
--   updated_at, plus PRO-window columns and sender_plan_tier.
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `encrypted_sessions` (
    `session_id`      VARCHAR(64)   NOT NULL,
    `sender_uid`      VARCHAR(128)  NOT NULL,
    `sender_id`       VARCHAR(128)  NULL,
    `receiver_id`     VARCHAR(128)  NULL,
    `file_name`       VARCHAR(255)  NOT NULL DEFAULT '',
    `file_size_bytes` BIGINT        NOT NULL DEFAULT 0,
    `file_path`       VARCHAR(512)  NOT NULL DEFAULT '',
    `mime_type`       VARCHAR(128)  NULL,
    `file_md5`        VARCHAR(32)   NULL COMMENT 'MD5 hex of staged file; enforced by /complete integrity check',
    `subject`         VARCHAR(255)  NOT NULL DEFAULT 'Untitled Transfer',
    `pin_hash`        VARCHAR(255)  NOT NULL DEFAULT '',
    `pin_edit_count`  INT           NOT NULL DEFAULT 0,
    `sender_lat`      DOUBLE        DEFAULT NULL,
    `sender_lon`      DOUBLE        DEFAULT NULL,
    `status`          VARCHAR(64)   NOT NULL DEFAULT 'PENDING',
    `sender_verified`   TINYINT(1)  NOT NULL DEFAULT 0,
    `receiver_verified`  TINYINT(1) NOT NULL DEFAULT 0,
    `transferred_at`  DATETIME      NULL,
    `expires_at`      DATETIME      NULL,
    `initiated_at`    TIMESTAMP     NULL,
    `updated_at`      TIMESTAMP     NULL ON UPDATE CURRENT_TIMESTAMP,
    `transfer_completed_at` DATETIME NULL,
    `pro_window_started_at`  DATETIME NULL,
    `pro_window_expires_at`  DATETIME NULL,
    `sender_plan_tier`      VARCHAR(32) NULL,
    `created_at`      TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (`session_id`),
    INDEX `idx_sender_uid`        (`sender_uid`),
    INDEX `idx_status`           (`status`),
    INDEX `idx_created_at`       (`created_at`),
    INDEX `idx_enc_sender_status`(`sender_uid`, `status`),
    CONSTRAINT `fk_sessions_sender`
        FOREIGN KEY (`sender_uid`) REFERENCES `users`(`uid`)
        ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ─────────────────────────────────────────────────────────────────────────────
-- Idempotent column migration for PRE-EXISTING encrypted_sessions deployments.
-- Safe to re-run: each ALTER fires only when the column is missing.
-- (MySQL 8.0 lacks ADD COLUMN IF NOT EXISTS; MariaDB supports it natively.)
-- ─────────────────────────────────────────────────────────────────────────────
DROP PROCEDURE IF EXISTS `airisdrop_ensure_column`;
DELIMITER $$
CREATE PROCEDURE `airisdrop_ensure_column`(
    IN p_table VARCHAR(64), IN p_column VARCHAR(64), IN p_ddl TEXT)
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME   = p_table
          AND COLUMN_NAME  = p_column
    ) THEN
        SET @stmt = CONCAT('ALTER TABLE `', p_table, '` ADD COLUMN `', p_column, '` ', p_ddl);
        PREPARE s FROM @stmt; EXECUTE s; DEALLOCATE PREPARE s;
    END IF;
END$$
DELIMITER ;

CALL airisdrop_ensure_column('encrypted_sessions', 'sender_id',            'VARCHAR(128) NULL');
CALL airisdrop_ensure_column('encrypted_sessions', 'receiver_id',          'VARCHAR(128) NULL');
CALL airisdrop_ensure_column('encrypted_sessions', 'mime_type',            'VARCHAR(128) NULL');
CALL airisdrop_ensure_column('encrypted_sessions', 'file_md5',             'VARCHAR(32) NULL');
CALL airisdrop_ensure_column('encrypted_sessions', 'sender_verified',       'TINYINT(1) NOT NULL DEFAULT 0');
CALL airisdrop_ensure_column('encrypted_sessions', 'receiver_verified',    'TINYINT(1) NOT NULL DEFAULT 0');
CALL airisdrop_ensure_column('encrypted_sessions', 'transferred_at',        'DATETIME NULL');
CALL airisdrop_ensure_column('encrypted_sessions', 'expires_at',            'DATETIME NULL');
CALL airisdrop_ensure_column('encrypted_sessions', 'initiated_at',          'TIMESTAMP NULL');
CALL airisdrop_ensure_column('encrypted_sessions', 'updated_at',            'TIMESTAMP NULL ON UPDATE CURRENT_TIMESTAMP');
CALL airisdrop_ensure_column('encrypted_sessions', 'transfer_completed_at', 'DATETIME NULL');
CALL airisdrop_ensure_column('encrypted_sessions', 'pro_window_started_at', 'DATETIME NULL');
CALL airisdrop_ensure_column('encrypted_sessions', 'pro_window_expires_at', 'DATETIME NULL');
CALL airisdrop_ensure_column('encrypted_sessions', 'sender_plan_tier',      'VARCHAR(32) NULL');
CALL airisdrop_ensure_column('encrypted_sessions', 'status',                "VARCHAR(64) NOT NULL DEFAULT 'PENDING' AFTER `pin_edit_count`");
CALL airisdrop_ensure_column('encrypted_sessions', 'sender_lat',            'DOUBLE NULL');
CALL airisdrop_ensure_column('encrypted_sessions', 'sender_lon',            'DOUBLE NULL');
CALL airisdrop_ensure_column('encrypted_sessions', 'pin_hash',              "VARCHAR(255) NOT NULL DEFAULT ''");
CALL airisdrop_ensure_column('encrypted_sessions', 'pin_edit_count',        'INT NOT NULL DEFAULT 0');
DROP PROCEDURE IF EXISTS `airisdrop_ensure_column`;

-- ─────────────────────────────────────────────────────────────────────────────
-- Scheduled Event: Purge Expired Sessions
-- Runs every 10 seconds — deletes records older than 60 seconds
-- ─────────────────────────────────────────────────────────────────────────────
DROP EVENT IF EXISTS `ev_cleanup_expired_sessions`;

DELIMITER $$
CREATE EVENT `ev_cleanup_expired_sessions`
  ON SCHEDULE EVERY 10 SECOND
  STARTS CURRENT_TIMESTAMP
  ON COMPLETION PRESERVE
  ENABLE
DO
BEGIN
    DELETE FROM `encrypted_sessions`
    WHERE TIMESTAMPDIFF(SECOND, `created_at`, NOW()) > 60
       OR `status` IN ('DOWNLOADED', 'EXPIRED');
END$$
DELIMITER ;

-- ─────────────────────────────────────────────────────────────────────────────
-- Table: transfer_logs
-- Permanent audit trail for completed / attempted spatial data transfers
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `transfer_logs` (
    `transfer_id`     VARCHAR(64)   NOT NULL,
    `sender_email`    VARCHAR(255)  NOT NULL,
    `receiver_email`  VARCHAR(255)  NOT NULL,
    `file_size`       BIGINT        NOT NULL DEFAULT 0,
    `transfer_status` ENUM('SUCCESS', 'FAILED', 'REJECTED_DISTANCE', 'EXPIRED', 'OTP_FAILED') NOT NULL,
    `distance_meters` DOUBLE        NOT NULL DEFAULT 0,
    `mode`            ENUM('SISO', 'SIMO') NOT NULL DEFAULT 'SISO',
    `created_at`      TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (`transfer_id`),
    INDEX `idx_sender_email`   (`sender_email`),
    INDEX `idx_receiver_email` (`receiver_email`),
    INDEX `idx_transfer_status` (`transfer_status`),
    INDEX `idx_created_at`     (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- ─────────────────────────────────────────────────────────────────────────────
-- Verification Queries (commented out — run manually to inspect)
-- ─────────────────────────────────────────────────────────────────────────────
-- SHOW EVENTS FROM `airisdrop`;
-- SHOW TABLES;
-- SELECT * FROM `users`;
-- SELECT * FROM `encrypted_sessions`;
-- SELECT * FROM `transfer_logs`;
