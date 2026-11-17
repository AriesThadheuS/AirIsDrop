-- ─────────────────────────────────────────────────────────────────────────────
-- AirIsDrop — schema.sql
-- Master schema file. Idempotent: safe to run on existing databases.
-- ─────────────────────────────────────────────────────────────────────────────

-- ─────────────────────────────────────────────────────────────────────────────
-- V10 SCHEMA ADDITIONS: Tables/columns required by application code
-- All wrapped in IF NOT EXISTS / ADD COLUMN IF NOT EXISTS for idempotency
-- ─────────────────────────────────────────────────────────────────────────────

-- Add session management columns to users table
ALTER TABLE `users`
  ADD COLUMN IF NOT EXISTS `active_session_token` VARCHAR(64)   NULL COMMENT 'Single-device session lock token',
  ADD COLUMN IF NOT EXISTS `last_active_at`        TIMESTAMP    NULL COMMENT 'Last request timestamp for session expiry',
  ADD COLUMN IF NOT EXISTS `firebase_uid`          VARCHAR(128) NULL COMMENT 'Firebase Auth UID',
  ADD COLUMN IF NOT EXISTS `username`              VARCHAR(64)  NULL COMMENT 'Display username',
  ADD COLUMN IF NOT EXISTS `password_hash`         VARCHAR(255) NULL COMMENT 'bcrypt password hash',
  ADD COLUMN IF NOT EXISTS `status`                VARCHAR(32)  NOT NULL DEFAULT 'ACTIVE' COMMENT 'Account status',
  ADD COLUMN IF NOT EXISTS `plan_tier`             VARCHAR(32)  NOT NULL DEFAULT 'FREE' COMMENT 'Subscription tier',
  ADD COLUMN IF NOT EXISTS `plan_expires_at`       TIMESTAMP    NULL COMMENT 'Plan expiry date';

-- p2p_sessions table (for WebRTC signaling)
CREATE TABLE IF NOT EXISTS `p2p_sessions` (
  `session_id`           VARCHAR(64)   NOT NULL,
  `sender_uid`           VARCHAR(128)  NOT NULL,
  `receiver_id`          VARCHAR(128)  NULL,
  `signal_type`          ENUM('ULTRASONIC_FSK','DIRECT_P2P','STAGING_FALLBACK') NOT NULL DEFAULT 'ULTRASONIC_FSK',
  `status`               ENUM('INITIATED','PAIRING','ACTIVE','CONNECTED','TRANSFERRING','COMPLETED','EXPIRED','FAILED','CANCELLED') NOT NULL DEFAULT 'INITIATED',
  `initiated_at`         TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `receiver_accepted_at` TIMESTAMP    NULL,
  `multi_share_enabled`  TINYINT(1)   NOT NULL DEFAULT 0,
  `created_at`           TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `expires_at`           TIMESTAMP    NULL,
  PRIMARY KEY (`session_id`),
  INDEX `idx_sender_uid`  (`sender_uid`),
  INDEX `idx_status`      (`status`),
  INDEX `idx_initiated_at` (`initiated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- hand_registration_sessions table (for biometric enrollment)
CREATE TABLE IF NOT EXISTS `hand_registration_sessions` (
  `session_id`                 VARCHAR(128) NOT NULL,
  `user_id`                    VARCHAR(128) NOT NULL,
  `chirality`                  ENUM('LEFT','RIGHT') NOT NULL DEFAULT 'RIGHT',
  `device_info`                JSON         NULL,
  `nonce`                      VARCHAR(64)  NULL UNIQUE,
  `step_1_nonce`               VARCHAR(64)  NULL,
  `step_2_nonce`               VARCHAR(64)  NULL,
  `step_1_open_hand_completed` TINYINT(1)   NOT NULL DEFAULT 0,
  `step_1_open_hand_ratio_vector` JSON      NULL,
  `step_1_timestamp`           TIMESTAMP    NULL,
  `registration_finalized`     TINYINT(1)   NOT NULL DEFAULT 0,
  `finalized_at`               TIMESTAMP    NULL,
  `created_at`                 TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`session_id`),
  INDEX `idx_user_id` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- payment_transactions table (for payment gateway)
CREATE TABLE IF NOT EXISTS `payment_transactions` (
  `id`                   BIGINT        AUTO_INCREMENT PRIMARY KEY,
  `user_id`              VARCHAR(128)  NOT NULL,
  `plan_name`            VARCHAR(128)  NOT NULL,
  `plan_tier`            VARCHAR(32)   NOT NULL,
  `payment_method`       VARCHAR(32)   NOT NULL,
  `amount`               DECIMAL(10,2) NOT NULL DEFAULT 0,
  `currency`             VARCHAR(3)    NOT NULL DEFAULT 'USD',
  `gateway_order_id`     VARCHAR(128)  NULL,
  `gateway_payment_id`   VARCHAR(128)  NULL,
  `status`               VARCHAR(32)   NOT NULL DEFAULT 'pending',
  `failure_reason`       VARCHAR(255)  NULL,
  `verified_at`          TIMESTAMP    NULL,
  `expires_at`           TIMESTAMP    NULL,
  `created_at`           TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_gateway_order` (`gateway_order_id`),
  INDEX `idx_user_status` (`user_id`, `status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- transfer_audit_history table (for session expiry manager)
CREATE TABLE IF NOT EXISTS `transfer_audit_history` (
  `id`                       BIGINT        AUTO_INCREMENT PRIMARY KEY,
  `session_id`               VARCHAR(128)  NOT NULL,
  `sender_id`                VARCHAR(128)  NULL,
  `receiver_id`              VARCHAR(128)  NULL,
  `last_transfer_at`         TIMESTAMP    NULL,
  `last_file_name`           VARCHAR(255)  NULL,
  `file_size_bytes`          BIGINT        NULL,
  `transfer_status`          VARCHAR(32)   NOT NULL,
  `reason_if_failed`         VARCHAR(255)  NULL,
  `transferred_at`           TIMESTAMP    NULL,
  `window_start_at`          TIMESTAMP    NULL,
  `window_duration_seconds`  INT           NULL,
  UNIQUE KEY `uq_session_id` (`session_id`),
  INDEX `idx_transfer_status` (`transfer_status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- Add initiated_at to encrypted_sessions if missing
ALTER TABLE `encrypted_sessions`
  ADD COLUMN IF NOT EXISTS `initiated_at`     TIMESTAMP NULL COMMENT 'When transfer was initiated (for 60s window)',
  ADD COLUMN IF NOT EXISTS `sender_id`        VARCHAR(128) NULL COMMENT 'Sender user ID',
  ADD COLUMN IF NOT EXISTS `receiver_id`      VARCHAR(128) NULL COMMENT 'Receiver user ID',
  ADD COLUMN IF NOT EXISTS `sender_verified`  TINYINT(1)  NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS `receiver_verified` TINYINT(1) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS `mime_type`        VARCHAR(128) NULL,
  ADD COLUMN IF NOT EXISTS `updated_at`       TIMESTAMP NULL ON UPDATE CURRENT_TIMESTAMP;

-- user_hand_biometrics table
CREATE TABLE IF NOT EXISTS `user_hand_biometrics` (
  `id`                BIGINT        AUTO_INCREMENT PRIMARY KEY,
  `user_id`           VARCHAR(128)  NOT NULL,
  `biometric_sha256`  VARCHAR(64)   NOT NULL,
  `registration_step` INT           NOT NULL DEFAULT 2,
  `chirality`         VARCHAR(8)    NULL,
  `created_at`        TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_user_biometric` (`user_id`),
  INDEX `idx_biometric_sha256` (`biometric_sha256`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
