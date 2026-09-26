-- ─────────────────────────────────────────────────────────────────────────────
-- AirIsDrop Database Schema
-- Database: airisdrop
-- ─────────────────────────────────────────────────────────────────────────────

CREATE DATABASE IF NOT EXISTS `airisdrop`
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

USE `airisdrop`;

SET GLOBAL event_scheduler = ON;

-- ─────────────────────────────────────────────────────────────────────────────
-- Table: users
-- Dual DB sync: Synced from Firebase Authentication on login/register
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
