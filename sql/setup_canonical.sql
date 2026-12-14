-- =============================================================================
-- AirIsDrop â€” sql/setup_canonical.sql
-- Canonical Single-Command Idempotent Database Setup (V10)
-- =============================================================================
-- Consolidates:
--   schema.sql, migrate-biometric-cipher-v6.js, migrate-60s-multishare-v6.js,
--   migrate-payments-v7.js, migrate-p2p-encryption.js, sql/*.sql
--   security_hardening_v9.sql, user_biometrics.sql
--
-- Usage:
--   mysql -h HOST -u USER -p DATABASE < sql/setup_canonical.sql
--   OR via npm:
--   npm run db:setup     (from project root, requires DB_* env vars)
-- =============================================================================

CREATE DATABASE IF NOT EXISTS `airisdrop`
  CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

USE `airisdrop`;

-- ---------------------------------------------------------------------------
-- TABLE: users
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `users` (
  `uid`                  VARCHAR(128)  NOT NULL,
  `email`                VARCHAR(255)  NOT NULL,
  `username`             VARCHAR(64)   NULL,
  `display_name`         VARCHAR(128)  NULL,
  `password_hash`        VARCHAR(255)  NULL,
  `firebase_uid`         VARCHAR(128)  NULL DEFAULT NULL,
  `auth_provider`        ENUM('email','firebase','google') NOT NULL DEFAULT 'email',
  `role`                 ENUM('user','admin','guest') NOT NULL DEFAULT 'user',
  `status`               VARCHAR(32)   NOT NULL DEFAULT 'ACTIVE',
  `active_session_token` VARCHAR(64)   NULL,
  `last_active_at`       TIMESTAMP     NULL,
  `plan_tier`            VARCHAR(32)   NOT NULL DEFAULT 'FREE',
  `plan_expires_at`      TIMESTAMP     NULL,
  `biometrics_enrolled`  TINYINT(1)    NOT NULL DEFAULT 0,
  `biometric_cipher_key` VARCHAR(512)  NULL,
  `lat`                  DOUBLE        DEFAULT NULL,
  `lon`                  DOUBLE        DEFAULT NULL,
  `is_online`            TINYINT(1)    NOT NULL DEFAULT 0,
  `last_login`           DATETIME      NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  `created_at`           TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`uid`),
  UNIQUE KEY `uq_email`              (`email`),
  UNIQUE KEY `uq_active_session`     (`active_session_token`),
  INDEX `idx_is_online`              (`is_online`),
  INDEX `idx_role`                   (`role`),
  INDEX `idx_plan_tier`              (`plan_tier`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------------
-- TABLE: encrypted_sessions  (60s ephemeral file staging)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `encrypted_sessions` (
  `session_id`       VARCHAR(64)   NOT NULL,
  `sender_uid`       VARCHAR(128)  NOT NULL,
  `sender_id`        VARCHAR(128)  NULL,
  `receiver_id`      VARCHAR(128)  NULL,
  `file_name`        VARCHAR(255)  NOT NULL DEFAULT '',
  `file_size_bytes`  BIGINT        NOT NULL DEFAULT 0,
  `file_path`        VARCHAR(512)  NOT NULL DEFAULT '',
  `mime_type`        VARCHAR(128)  NULL,
  `file_md5`          VARCHAR(32)   NULL COMMENT 'MD5 hex of staged file; enforced by /complete integrity check',
  `subject`          VARCHAR(255)  NOT NULL DEFAULT 'Untitled Transfer',
  `pin_hash`         VARCHAR(255)  NOT NULL DEFAULT '',
  `pin_edit_count`   INT           NOT NULL DEFAULT 0,
  `sender_lat`       DOUBLE        DEFAULT NULL,
  `sender_lon`       DOUBLE        DEFAULT NULL,
  `status`           VARCHAR(64)   NOT NULL DEFAULT 'PENDING',
  `sender_verified`  TINYINT(1)    NOT NULL DEFAULT 0,
  `receiver_verified`TINYINT(1)    NOT NULL DEFAULT 0,
  `transferred_at`   DATETIME      NULL,
  `expires_at`       DATETIME      NULL,
  `initiated_at`     TIMESTAMP     NULL,
  `updated_at`       TIMESTAMP     NULL ON UPDATE CURRENT_TIMESTAMP,
  `transfer_completed_at` DATETIME NULL,
  `pro_window_started_at`  DATETIME NULL,
  `pro_window_expires_at`  DATETIME NULL,
  `sender_plan_tier`       VARCHAR(32) NULL,
  `created_at`       TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`session_id`),
  INDEX `idx_sender_uid`          (`sender_uid`),
  INDEX `idx_status`              (`status`),
  INDEX `idx_created_at`          (`created_at`),
  INDEX `idx_enc_sender_status`   (`sender_uid`, `status`),  -- ROADMAP: composite for expiry manager + plan quota query
  CONSTRAINT `fk_enc_sessions_sender`
    FOREIGN KEY (`sender_uid`) REFERENCES `users`(`uid`)
    ON DELETE CASCADE ON UPDATE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------------
-- TABLE: p2p_sessions  (WebRTC signaling â€” matches p2pRoutes.js)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `p2p_sessions` (
  `session_id`           VARCHAR(64)   NOT NULL,
  `sender_uid`           VARCHAR(128)  NOT NULL,
  `receiver_uid`         VARCHAR(128)  NULL,
  `signal_type`          VARCHAR(32)   NOT NULL DEFAULT 'ULTRASONIC_FSK',
  `status`               VARCHAR(32)   NOT NULL DEFAULT 'INITIATED',
  `initiated_at`         TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `receiver_accepted_at` TIMESTAMP     NULL,
  `multi_share_enabled`  TINYINT(1)    NOT NULL DEFAULT 0,
  `encryption_key`       TEXT          NULL,
  `file_metadata`        JSON          NULL,
  `created_at`           TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `expires_at`           TIMESTAMP     NULL,
  PRIMARY KEY (`session_id`),
  INDEX `idx_sender_uid`     (`sender_uid`),
  INDEX `idx_status`         (`status`),
  INDEX `idx_initiated_at`   (`initiated_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------------
-- TABLE: hand_registration_sessions  (biometric enrollment)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `hand_registration_sessions` (
  `session_id`                    VARCHAR(128)  NOT NULL,
  `user_id`                       VARCHAR(128)  NOT NULL,
  `chirality`                     VARCHAR(8)    NOT NULL DEFAULT 'RIGHT',
  `device_info`                   JSON          NULL,
  `nonce`                         VARCHAR(64)   NULL,
  `step_1_nonce`                  VARCHAR(64)   NULL,
  `step_2_nonce`                  VARCHAR(64)   NULL,
  `step_1_open_hand_completed`    TINYINT(1)    NOT NULL DEFAULT 0,
  `step_1_open_hand_ratio_vector` JSON          NULL,
  `step_1_timestamp`              TIMESTAMP     NULL,
  `step_2_close_hand_completed`   TINYINT(1)    NOT NULL DEFAULT 0,
  `step_2_close_hand_ratio_vector`JSON          NULL,
  `step_2_timestamp`              TIMESTAMP     NULL,
  `registration_finalized`        TINYINT(1)    NOT NULL DEFAULT 0,
  `finalized_at`                  TIMESTAMP     NULL,
  `created_at`                    TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`session_id`),
  UNIQUE KEY `uq_nonce` (`nonce`),
  INDEX `idx_user_id` (`user_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------------
-- TABLE: user_hand_biometrics
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `user_hand_biometrics` (
  `id`                BIGINT       AUTO_INCREMENT PRIMARY KEY,
  `user_id`           VARCHAR(128) NOT NULL,
  `biometric_sha256`  VARCHAR(64)  NOT NULL,
  `registration_step` INT          NOT NULL DEFAULT 2,
  `chirality`         VARCHAR(8)   NULL,
  `created_at`        TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_user_biometric`   (`user_id`),
  INDEX `idx_biometric_sha256`     (`biometric_sha256`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------------
-- TABLE: hand_biometrics (21-point landmark vector + cipher key)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `hand_biometrics` (
  `id`                   INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  `user_id`              VARCHAR(128) NOT NULL,
  `landmark_vector`      JSON         NOT NULL,
  `gesture_type`         VARCHAR(64)  NOT NULL DEFAULT 'COMBINED_OPEN_FIST',
  `biometric_cipher_key` TEXT         NOT NULL,
  `cipher_salt`          VARCHAR(128) NOT NULL,
  `updated_at`           TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_user_gesture` (`user_id`(64), `gesture_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------------
-- TABLE: payment_transactions
-- ---------------------------------------------------------------------------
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
  `verified_at`          TIMESTAMP     NULL,
  `expires_at`           TIMESTAMP     NULL,
  `created_at`           TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY `uq_gateway_order`    (`gateway_order_id`),
  INDEX `idx_user_status`          (`user_id`, `status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------------
-- TABLE: transfer_audit_history
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `transfer_audit_history` (
  `id`                       BIGINT       AUTO_INCREMENT PRIMARY KEY,
  `session_id`               VARCHAR(128) NOT NULL,
  `sender_id`                VARCHAR(128) NULL,
  `receiver_id`              VARCHAR(128) NULL,
  `last_transfer_at`         TIMESTAMP    NULL,
  `last_file_name`           VARCHAR(255) NULL,
  `file_size_bytes`          BIGINT       NULL,
  `transfer_status`          VARCHAR(32)  NOT NULL,
  `reason_if_failed`         VARCHAR(255) NULL,
  `transferred_at`           TIMESTAMP    NULL,
  `window_start_at`          TIMESTAMP    NULL,
  `window_duration_seconds`  INT          NULL,
  UNIQUE KEY `uq_session_id` (`session_id`),
  INDEX `idx_transfer_status` (`transfer_status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------------
-- TABLE: audit_logs
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `audit_logs` (
  `audit_id`           BIGINT        AUTO_INCREMENT PRIMARY KEY,
  `user_id`            VARCHAR(128)  NULL,
  `firebase_uid`       VARCHAR(128)  NULL,
  `action`             VARCHAR(64)   NOT NULL,
  `resource_type`      VARCHAR(64)   NULL,
  `resource_id`        VARCHAR(128)  NULL,
  `ip_address`         VARCHAR(45)   NULL,
  `user_agent`         VARCHAR(512)  NULL,
  `request_body_hash`  VARCHAR(64)   NULL,
  `response_code`      INT           NULL,
  `error_message`      VARCHAR(512)  NULL,
  `metadata`           JSON          NULL,
  `created_at`         TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_user_id`      (`user_id`),
  INDEX `idx_action`       (`action`),
  INDEX `idx_created_at`   (`created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------------
-- TABLE: transfer_logs  (legacy audit trail)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `transfer_logs` (
  `transfer_id`     VARCHAR(64)  NOT NULL,
  `sender_email`    VARCHAR(255) NOT NULL,
  `receiver_email`  VARCHAR(255) NOT NULL,
  `file_size`       BIGINT       NOT NULL DEFAULT 0,
  `transfer_status` VARCHAR(32)  NOT NULL,
  `distance_meters` DOUBLE       NOT NULL DEFAULT 0,
  `mode`            VARCHAR(8)   NOT NULL DEFAULT 'SISO',
  `created_at`      TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`transfer_id`),
  INDEX `idx_sender_email`    (`sender_email`),
  INDEX `idx_transfer_status` (`transfer_status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------------
-- TABLE: hand_biometric_verification_log
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `hand_biometric_verification_log` (
  `id`               BIGINT       AUTO_INCREMENT PRIMARY KEY,
  `user_id`          VARCHAR(128) NOT NULL,
  `is_verified`      TINYINT(1)   NOT NULL DEFAULT 0,
  `similarity_score` DOUBLE       NULL,
  `verified_at`      TIMESTAMP    NULL,
  `created_at`       TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_user_is_verified` (`user_id`, `is_verified`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- ---------------------------------------------------------------------------
-- TABLE: transfer_verification_pairs
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS `transfer_verification_pairs` (
  `id`                           BIGINT       AUTO_INCREMENT PRIMARY KEY,
  `sender_user_id`               VARCHAR(128) NULL,
  `receiver_user_id`             VARCHAR(128) NULL,
  `biometric_match_successful`   TINYINT(1)   NOT NULL DEFAULT 0,
  `created_at`                   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX `idx_sender_receiver_match` (`sender_user_id`, `receiver_user_id`, `biometric_match_successful`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- =============================================================================
-- VERIFICATION
-- =============================================================================
SELECT CONCAT('setup_canonical.sql complete â€” tables: ',
  (SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE())) AS status;
