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
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `encrypted_sessions` (
    `session_id`      VARCHAR(64)   NOT NULL,
    `sender_uid`      VARCHAR(128)  NOT NULL,
    `file_name`       VARCHAR(255)  NOT NULL DEFAULT '',
    `file_size_bytes` BIGINT        NOT NULL DEFAULT 0,
    `file_path`       VARCHAR(512)  NOT NULL DEFAULT '',
    `subject`         VARCHAR(255)  NOT NULL DEFAULT 'Untitled Transfer',
    `pin_hash`        VARCHAR(255)  NOT NULL,
    `pin_edit_count`  INT           NOT NULL DEFAULT 0,
    `sender_lat`      DOUBLE        DEFAULT NULL,
    `sender_lon`      DOUBLE        DEFAULT NULL,
    `status`          ENUM('PENDING','DOWNLOADED','EXPIRED') NOT NULL DEFAULT 'PENDING',
    `created_at`      TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (`session_id`),
    INDEX `idx_sender_uid`  (`sender_uid`),
    INDEX `idx_status`      (`status`),
    INDEX `idx_created_at`  (`created_at`),
    CONSTRAINT `fk_sessions_sender`
        FOREIGN KEY (`sender_uid`) REFERENCES `users`(`uid`)
        ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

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
