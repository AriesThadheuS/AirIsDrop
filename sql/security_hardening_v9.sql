-- ═════════════════════════════════════════════════════════════════════════════
-- AirIsDrop — Database Security Hardening (PHASE 2, P0 Fixes)
-- ═════════════════════════════════════════════════════════════════════════════
--
-- CHANGES:
-- 1. Add missing UNIQUE constraints on biometric data
-- 2. Add session expiry enforcement with proper TTLs
-- 3. Create comprehensive audit logging tables
-- 4. Add FK constraints for referential integrity
-- 5. Create indexes for common queries + security checks
-- 6. Add check constraints for data validation
-- 7. Enable row-level security via audit tables
--
-- APPLY WITH:
--   mysql -h <HOST> -u <USER> -p <DATABASE> < sql/security_hardening_v9.sql
--
-- ═════════════════════════════════════════════════════════════════════════════

USE `airisdrop`;

-- ─────────────────────────────────────────────────────────────────────────────
-- TABLE 1: Audit Log (General)
-- Comprehensive audit trail for all sensitive operations
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `audit_logs` (
    `audit_id` BIGINT AUTO_INCREMENT PRIMARY KEY,
    `user_id` VARCHAR(128),
    `firebase_uid` VARCHAR(128),
    `action` VARCHAR(64) NOT NULL COMMENT 'SIGNUP_SUCCESS, LOGIN_SUCCESS, LOGIN_FAILED, LOGOUT, etc.',
    `resource_type` VARCHAR(64) COMMENT 'users, transfer_sessions, biometric_sessions, payments, etc.',
    `resource_id` VARCHAR(128),
    `ip_address` VARCHAR(45), -- Support IPv6 (45 chars max)
    `user_agent` VARCHAR(512),
    `request_body_hash` VARCHAR(64) COMMENT 'SHA-256 hash of sanitized request body',
    `response_code` INT,
    `error_message` VARCHAR(512),
    `metadata` JSON COMMENT 'Additional context (location, device, etc.)',
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    INDEX `idx_user_id` (`user_id`),
    INDEX `idx_firebase_uid` (`firebase_uid`),
    INDEX `idx_action` (`action`),
    INDEX `idx_resource_type` (`resource_type`),
    INDEX `idx_created_at` (`created_at`),
    INDEX `idx_ip_address` (`ip_address`),
    CONSTRAINT `chk_valid_action` CHECK (`action` IN (
        'SIGNUP_SUCCESS', 'LOGIN_SUCCESS', 'LOGIN_FAILED', 'LOGOUT', 'SESSION_LOCK',
        'PAYMENT_VERIFIED', 'PAYMENT_FAILED', 'TRANSFER_INITIATED', 'TRANSFER_COMPLETED',
        'BIOMETRIC_REGISTERED', 'BIOMETRIC_FAILED', 'AUTH_VERIFY', 'TOKEN_REVOKED'
    ))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Comprehensive audit trail for compliance and security investigation';

-- ─────────────────────────────────────────────────────────────────────────────
-- TABLE 2: Audit Log (Authentication)
-- High-frequency auth events (login attempts, token operations)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `audit_log_auth` (
    `auth_event_id` BIGINT AUTO_INCREMENT PRIMARY KEY,
    `user_id` VARCHAR(128),
    `event_type` ENUM('LOGIN_ATTEMPT', 'LOGIN_SUCCESS', 'LOGIN_FAILED',
                      'LOGOUT', 'SESSION_CREATE', 'SESSION_REVOKE',
                      'TOKEN_ISSUED', 'TOKEN_REVOKED', 'TOKEN_EXPIRED',
                      'SESSION_LOCK_DETECTED', 'FORCE_LOGOUT_TRIGGERED') NOT NULL,
    `reason` VARCHAR(255) COMMENT 'Reason for failure or action',
    `ip_address` VARCHAR(45),
    `device_fingerprint` VARCHAR(64) COMMENT 'Browser/device fingerprint hash',
    `success` BOOLEAN DEFAULT TRUE,
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    INDEX `idx_user_id` (`user_id`),
    INDEX `idx_event_type` (`event_type`),
    INDEX `idx_success` (`success`),
    INDEX `idx_created_at` (`created_at`),
    FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Authentication event audit trail for fraud detection and compliance';

-- ─────────────────────────────────────────────────────────────────────────────
-- TABLE 3: Audit Log (Biometric)
-- Biometric operation audit trail
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `audit_log_biometric` (
    `biometric_event_id` BIGINT AUTO_INCREMENT PRIMARY KEY,
    `user_id` VARCHAR(128) NOT NULL,
    `event_type` ENUM('REGISTRATION_STARTED', 'REGISTRATION_STEP1_COMPLETE',
                      'REGISTRATION_STEP2_COMPLETE', 'REGISTRATION_FINALIZED',
                      'REGISTRATION_FAILED', 'VERIFICATION_ATTEMPTED',
                      'VERIFICATION_SUCCESS', 'VERIFICATION_FAILED',
                      'REPLAY_ATTEMPT_DETECTED', 'NONCE_VALIDATION_FAILED') NOT NULL,
    `session_id` VARCHAR(128),
    `nonce_used` VARCHAR(64) COMMENT 'Nonce hash to detect reuse',
    `timestamp_freshness_ms` INT COMMENT 'How old the client timestamp was',
    `similarity_score` DOUBLE COMMENT 'Biometric match score (0-1)',
    `confidence_level` DOUBLE,
    `ip_address` VARCHAR(45),
    `success` BOOLEAN DEFAULT FALSE,
    `reason_if_failed` VARCHAR(255),
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    INDEX `idx_user_id` (`user_id`),
    INDEX `idx_event_type` (`event_type`),
    INDEX `idx_session_id` (`session_id`),
    INDEX `idx_success` (`success`),
    INDEX `idx_created_at` (`created_at`),
    FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Biometric operation audit trail for replay detection and compliance';

-- ─────────────────────────────────────────────────────────────────────────────
-- TABLE 4: Audit Log (Payment)
-- Payment verification audit trail
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `audit_log_payment` (
    `payment_event_id` BIGINT AUTO_INCREMENT PRIMARY KEY,
    `user_id` VARCHAR(128) NOT NULL,
    `event_type` ENUM('ORDER_CREATED', 'VERIFICATION_REQUESTED', 'VERIFICATION_SUCCESS',
                      'VERIFICATION_FAILED', 'WEBHOOK_RECEIVED', 'WEBHOOK_SIGNATURE_VERIFIED',
                      'WEBHOOK_SIGNATURE_INVALID', 'PAYMENT_APPROVED', 'PAYMENT_REJECTED',
                      'SANDBOX_MODE_DETECTED', 'SIGNATURE_MISSING') NOT NULL,
    `gateway` VARCHAR(32) COMMENT 'razorpay, stripe, etc.',
    `order_id` VARCHAR(128),
    `signature_hash` VARCHAR(64) COMMENT 'SHA-256 of signature for audit',
    `signature_valid` BOOLEAN,
    `plan_tier_requested` VARCHAR(32),
    `plan_tier_granted` VARCHAR(32),
    `amount` DECIMAL(10, 2),
    `currency` VARCHAR(3),
    `error_reason` VARCHAR(255),
    `ip_address` VARCHAR(45),
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    INDEX `idx_user_id` (`user_id`),
    INDEX `idx_event_type` (`event_type`),
    INDEX `idx_order_id` (`order_id`),
    INDEX `idx_signature_valid` (`signature_valid`),
    INDEX `idx_created_at` (`created_at`),
    FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Payment verification audit trail for PCI compliance and fraud detection';

-- ─────────────────────────────────────────────────────────────────────────────
-- TABLE 5: Audit Log (Transfer)
-- Transfer operation audit trail
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `audit_log_transfer` (
    `transfer_event_id` BIGINT AUTO_INCREMENT PRIMARY KEY,
    `sender_id` VARCHAR(128),
    `receiver_id` VARCHAR(128),
    `transfer_session_id` VARCHAR(128),
    `event_type` ENUM('TRANSFER_INITIATED', 'SENDER_VERIFIED', 'RECEIVER_VERIFIED',
                      'TRANSFER_COMPLETED', 'TRANSFER_FAILED', 'TRANSFER_EXPIRED',
                      'OWNERSHIP_CHECK_PASSED', 'OWNERSHIP_CHECK_FAILED',
                      'AUTHORIZATION_FAILED', 'SESSION_EXPIRED') NOT NULL,
    `reason_if_failed` VARCHAR(255),
    `sender_ip` VARCHAR(45),
    `receiver_ip` VARCHAR(45),
    `file_size_bytes` BIGINT,
    `transfer_duration_ms` INT,
    `encryption_algorithm` VARCHAR(32) COMMENT 'AES-256-GCM, etc.',
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    INDEX `idx_sender_id` (`sender_id`),
    INDEX `idx_receiver_id` (`receiver_id`),
    INDEX `idx_transfer_session_id` (`transfer_session_id`),
    INDEX `idx_event_type` (`event_type`),
    INDEX `idx_created_at` (`created_at`),
    FOREIGN KEY (`sender_id`) REFERENCES `users`(`id`) ON DELETE SET NULL,
    FOREIGN KEY (`receiver_id`) REFERENCES `users`(`id`) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Transfer operation audit trail for forensic analysis and compliance';

-- ─────────────────────────────────────────────────────────────────────────────
-- HARDENING: Add missing UNIQUE constraints on biometric data
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE `user_hand_biometrics`
  ADD CONSTRAINT `uq_biometric_sha256_unique` UNIQUE(`biometric_sha256`)
  COMMENT 'P0 FIX: Prevent duplicate biometric registrations';

-- ─────────────────────────────────────────────────────────────────────────────
-- HARDENING: Add expiry enforcement on biometric registration sessions
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE `hand_registration_sessions`
  ADD COLUMN IF NOT EXISTS `nonce` VARCHAR(64) UNIQUE
    COMMENT 'P0 FIX: Nonce for replay defense (one per session)',
  ADD COLUMN IF NOT EXISTS `step_1_nonce` VARCHAR(64)
    COMMENT 'P0 FIX: Nonce used for step 1',
  ADD COLUMN IF NOT EXISTS `step_2_nonce` VARCHAR(64)
    COMMENT 'P0 FIX: Nonce used for step 2',
  ADD CONSTRAINT `chk_session_not_expired` CHECK (
    TIMESTAMPDIFF(SECOND, `created_at`, NOW()) < 300
  ) COMMENT 'P0 FIX: Ensure session is not older than 5 minutes';

-- ─────────────────────────────────────────────────────────────────────────────
-- HARDENING: Add expiry enforcement on payment transactions
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE `payment_transactions`
  ADD COLUMN IF NOT EXISTS `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  ADD COLUMN IF NOT EXISTS `expires_at` TIMESTAMP,
  ADD INDEX `idx_expires_at` (`expires_at`),
  ADD CONSTRAINT `chk_payment_not_stale` CHECK (
    `expires_at` IS NULL OR TIMESTAMPDIFF(SECOND, NOW(), `expires_at`) >= 0
  ) COMMENT 'P0 FIX: Ensure payment session is not expired';

-- ─────────────────────────────────────────────────────────────────────────────
-- HARDENING: Add ownership checks and FK constraints on transfer sessions
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE `encrypted_sessions`
  ADD COLUMN IF NOT EXISTS `receiver_id` VARCHAR(128),
  ADD COLUMN IF NOT EXISTS `verified_sender` BOOLEAN DEFAULT FALSE
    COMMENT 'P0 FIX: Track if sender biometric verified',
  ADD COLUMN IF NOT EXISTS `verified_receiver` BOOLEAN DEFAULT FALSE
    COMMENT 'P0 FIX: Track if receiver biometric verified',
  ADD CONSTRAINT `fk_sessions_receiver` FOREIGN KEY (`receiver_id`)
    REFERENCES `users`(`id`) ON DELETE SET NULL
    COMMENT 'P0 FIX: Ownership check for receiver',
  ADD INDEX `idx_receiver_id` (`receiver_id`),
  ADD INDEX `idx_verified_sender` (`verified_sender`),
  ADD INDEX `idx_verified_receiver` (`verified_receiver`);

-- ─────────────────────────────────────────────────────────────────────────────
-- HARDENING: Add session lock tracking to users table
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE `users`
  ADD COLUMN IF NOT EXISTS `active_session_token` VARCHAR(64) UNIQUE
    COMMENT 'P0 FIX: Current session token for session lock',
  ADD COLUMN IF NOT EXISTS `last_active_at` TIMESTAMP
    COMMENT 'P0 FIX: Last activity for session expiry',
  ADD COLUMN IF NOT EXISTS `id` INT AUTO_INCREMENT UNIQUE
    COMMENT 'Internal auto-increment ID (separate from uid)',
  ADD INDEX `idx_active_session_token` (`active_session_token`),
  ADD INDEX `idx_last_active_at` (`last_active_at`);

-- ─────────────────────────────────────────────────────────────────────────────
-- HARDENING: Add plan expiry tracking to users table
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE `users`
  ADD COLUMN IF NOT EXISTS `plan_tier` VARCHAR(32) DEFAULT 'FREE'
    COMMENT 'P0 FIX: User plan (FREE, PRO, ENTERPRISE)',
  ADD COLUMN IF NOT EXISTS `plan_expires_at` TIMESTAMP
    COMMENT 'P0 FIX: Plan expiry date for enforcement',
  ADD INDEX `idx_plan_tier` (`plan_tier`),
  ADD INDEX `idx_plan_expires_at` (`plan_expires_at`),
  ADD CONSTRAINT `chk_valid_plan_tier` CHECK (
    `plan_tier` IN ('FREE', 'PRO', 'ENTERPRISE')
  ) COMMENT 'P0 FIX: Only allow valid plan tiers';

-- ─────────────────────────────────────────────────────────────────────────────
-- HARDENING: Scheduled Event for session cleanup
-- Enforces expiry on sessions that haven't been cleaned up
-- ─────────────────────────────────────────────────────────────────────────────
DROP EVENT IF EXISTS `ev_cleanup_expired_biometric_sessions`;
DELIMITER $$
CREATE EVENT `ev_cleanup_expired_biometric_sessions`
  ON SCHEDULE EVERY 30 SECOND
  STARTS CURRENT_TIMESTAMP
  ON COMPLETION PRESERVE
  ENABLE
DO
BEGIN
    DELETE FROM `hand_registration_sessions`
    WHERE TIMESTAMPDIFF(SECOND, `created_at`, NOW()) > 300
       OR (`registration_finalized` = TRUE AND TIMESTAMPDIFF(SECOND, `finalized_at`, NOW()) > 3600);
    
    -- Log cleanup action
    INSERT INTO `audit_logs` (action, resource_type, metadata)
    VALUES ('CLEANUP_SESSION', 'hand_registration_sessions', JSON_OBJECT('event', 'cleanup_expired_sessions'));
END$$
DELIMITER ;

-- ─────────────────────────────────────────────────────────────────────────────
-- HARDENING: Create indexes for security checks
-- These improve performance of common security queries
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE `payment_transactions`
  ADD INDEX IF NOT EXISTS `idx_status` (`status`),
  ADD INDEX IF NOT EXISTS `idx_user_status` (`user_id`, `status`),
  ADD INDEX IF NOT EXISTS `idx_gateway_order` (`payment_method`, `gateway_order_id`);

ALTER TABLE `hand_biometric_verification_log`
  ADD INDEX IF NOT EXISTS `idx_user_is_verified` (`user_id`, `is_verified`),
  ADD INDEX IF NOT EXISTS `idx_verified_at` (`verified_at`);

ALTER TABLE `transfer_verification_pairs`
  ADD INDEX IF NOT EXISTS `idx_sender_receiver_match` (`sender_user_id`, `receiver_user_id`, `biometric_match_successful`);

-- ─────────────────────────────────────────────────────────────────────────────
-- HARDENING: Create audit trigger for sensitive operations
-- ─────────────────────────────────────────────────────────────────────────────
DELIMITER //
CREATE TRIGGER IF NOT EXISTS `trg_audit_payment_update`
AFTER UPDATE ON `payment_transactions`
FOR EACH ROW
BEGIN
    IF NEW.`status` != OLD.`status` THEN
        INSERT INTO `audit_log_payment`
        (user_id, event_type, gateway, order_id, plan_tier_granted, amount, currency, created_at)
        VALUES (
            NEW.user_id,
            IF(NEW.status = 'verified', 'VERIFICATION_SUCCESS', 'VERIFICATION_FAILED'),
            NEW.payment_method,
            NEW.gateway_order_id,
            NEW.plan_tier,
            NEW.amount,
            NEW.currency,
            NOW()
        );
    END IF;
END //
DELIMITER ;

-- ─────────────────────────────────────────────────────────────────────────────
-- VERIFICATION: Display completion summary
-- ─────────────────────────────────────────────────────────────────────────────
SELECT 'Database security hardening completed successfully!' AS status;
SELECT COUNT(*) AS total_tables FROM information_schema.tables WHERE table_schema = 'airisdrop';
SELECT COUNT(*) AS total_audit_tables FROM information_schema.tables 
  WHERE table_schema = 'airisdrop' AND table_name LIKE 'audit%';
