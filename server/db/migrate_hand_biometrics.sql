-- ─────────────────────────────────────────────────────────────────────────────
-- BUG-1 FIX: Create missing hand_biometrics table
-- 
-- Root cause: userBiometricRoutes.js and transferRoutes.js query hand_biometrics
-- but only user_hand_biometrics existed in the DB schema.
-- 
-- This migration creates hand_biometrics with all columns the routes expect:
--   user_id, landmark_vector, gesture_type, biometric_cipher_key, cipher_salt,
--   updated_at (auto-updated on upsert)
--
-- Safe to re-run: CREATE TABLE IF NOT EXISTS is idempotent.
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS `hand_biometrics` (
    `id`                   INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
    `user_id`              VARCHAR(128) NOT NULL COMMENT 'Internal numeric user id OR firebase_uid',
    `landmark_vector`      JSON         NOT NULL COMMENT 'JSON blob: {openHand: [[x,y,z]×21], closedFist: [[x,y,z]×21]}',
    `gesture_type`         VARCHAR(64)  NOT NULL DEFAULT 'COMBINED_OPEN_FIST' COMMENT 'Gesture label — COMBINED_OPEN_FIST, OPEN_HAND, CLOSED_FIST, etc.',
    `biometric_cipher_key` TEXT         NOT NULL COMMENT 'High-entropy derived AES key (64-96 chars)',
    `cipher_salt`          VARCHAR(128) NOT NULL COMMENT 'PBKDF2 salt for key derivation',
    `updated_at`           TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    UNIQUE KEY `uq_user_gesture` (`user_id`(64), `gesture_type`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Stores full landmark vector + cipher key per gesture type per user (BUG-1 FIX 2026-11-27)';

-- Verify creation
SELECT 'hand_biometrics table created (or already exists)' AS migration_status;
