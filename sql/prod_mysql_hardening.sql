-- ════════════════════════════════════════════════════════════════════════════
-- AirIsDrop — Production MySQL 8.0 Security Hardening & Automated Ephemeral Eviction
-- ════════════════════════════════════════════════════════════════════════════

CREATE DATABASE IF NOT EXISTS `airisdrop`
  DEFAULT CHARACTER SET utf8mb4
  DEFAULT COLLATE utf8mb4_bin;

USE `airisdrop`;

-- Enable Global Event Scheduler for HIPAA zero-trace automated purging
SET GLOBAL event_scheduler = ON;

-- 1. Create Dedicated Application DB User with SSL/TLS Enforcement
CREATE USER IF NOT EXISTS 'airisdrop_user'@'%' IDENTIFIED BY 'air_pass_secure_prod_2026!'
  REQUIRE SSL;

GRANT SELECT, INSERT, UPDATE, DELETE ON `airisdrop`.* TO 'airisdrop_user'@'%';
FLUSH PRIVILEGES;

-- 2. Drop existing table if recreating
DROP TABLE IF EXISTS `spatial_biometric_sessions`;

-- 3. Production Table Schema with utf8mb4_bin Collation & Strict Regex Constraint
CREATE TABLE `spatial_biometric_sessions` (
    `session_id` VARCHAR(64) NOT NULL,
    `biometric_hash` VARCHAR(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
    `sender_id` VARCHAR(64) NOT NULL,
    `receiver_id` VARCHAR(64) DEFAULT NULL,
    `payload_metadata` JSON DEFAULT NULL,
    `status` ENUM('ACTIVE', 'COMPLETED', 'EXPIRED', 'PURGED') NOT NULL DEFAULT 'ACTIVE',
    `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    `expires_at` TIMESTAMP NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL 60 SECOND),
    `updated_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (`session_id`),
    KEY `idx_biometric_hash` (`biometric_hash`),
    KEY `idx_expires_at` (`expires_at`),
    KEY `idx_status` (`status`),
    CONSTRAINT `chk_biometric_hash_regex` CHECK (
        `biometric_hash` REGEXP '^[a-zA-Z0-9§¶∆!@#$%^&*)(+=._-]+$'
    )
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

-- 4. MySQL Event Scheduler: Ephemeral Purge Every 10 Seconds (60s TTL Enforcement)
DELIMITER //

DROP EVENT IF EXISTS `purge_ephemeral_sessions` //

CREATE EVENT `purge_ephemeral_sessions`
ON SCHEDULE EVERY 10 SECOND
STARTS CURRENT_TIMESTAMP
DO
BEGIN
    -- Delete any session older than 60 seconds or expired
    DELETE FROM `spatial_biometric_sessions`
    WHERE `expires_at` < CURRENT_TIMESTAMP
       OR `created_at` < (CURRENT_TIMESTAMP - INTERVAL 60 SECOND)
       OR `status` IN ('COMPLETED', 'PURGED', 'EXPIRED');
END //

DELIMITER ;
