-- ─────────────────────────────────────────────────────────────────────────────
-- AirIsDrop Hand Biometric Registration Schema
-- Cloud MySQL Database Tables for Hand Gesture Recognition
-- 
-- Two-Step Registration:
--   1. Open Hand ✋🏻: Extract 5 normalized finger length ratios
--   2. Closed Hand ✊🏻: Extract 5 normalized closed-fist ratios
--   3. SHA-256 Biometric Hash: Deterministic fingerprint from feature vectors
--
-- Supports: Left & Right hand chirality, multi-device registration
-- ─────────────────────────────────────────────────────────────────────────────

-- ─────────────────────────────────────────────────────────────────────────────
-- TABLE 1: User Hand Biometrics (Main Registration Storage)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `user_hand_biometrics` (
    `user_id` VARCHAR(128) PRIMARY KEY COMMENT 'Firebase UID or unique user identifier',
    `chirality` ENUM('LEFT', 'RIGHT') NOT NULL COMMENT 'Hand chirality (determines feature extraction)',
    
    -- Open Hand ✋🏻 Feature Vector (5 normalized ratios)
    `open_hand_ratio_vector` JSON NOT NULL COMMENT 'Array of 5 finger length ratios for open hand',
    `open_hand_ratio_avg` DOUBLE NOT NULL COMMENT 'Average ratio (normalization baseline)',
    `open_hand_ratio_std` DOUBLE NOT NULL COMMENT 'Standard deviation (variance measure)',
    `open_hand_threshold` DOUBLE NOT NULL COMMENT 'Confidence threshold for open hand detection',
    
    -- Closed Hand ✊🏻 Feature Vector (5 normalized ratios)
    `close_hand_ratio_vector` JSON NOT NULL COMMENT 'Array of 5 finger length ratios for closed fist',
    `close_hand_ratio_avg` DOUBLE NOT NULL COMMENT 'Average ratio for closed hand',
    `close_hand_ratio_std` DOUBLE NOT NULL COMMENT 'Standard deviation for closed hand',
    `close_hand_threshold` DOUBLE NOT NULL COMMENT 'Confidence threshold for closed hand detection',
    
    -- Biometric Hash & Verification
    `biometric_sha256` VARCHAR(64) UNIQUE NOT NULL COMMENT 'SHA-256 hash: deterministic fingerprint',
    `biometric_confidence` DOUBLE NOT NULL DEFAULT 0.95 COMMENT 'Matching confidence threshold (0.0-1.0)',
    
    -- Metadata
    `registration_device` VARCHAR(64) COMMENT 'Device used for registration (mobile, web, desktop)',
    `registration_os` VARCHAR(64) COMMENT 'Operating system (Android, iOS, Linux, macOS, Windows)',
    `registered_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP COMMENT 'First registration time',
    `last_verified_at` TIMESTAMP NULL DEFAULT NULL ON UPDATE CURRENT_TIMESTAMP COMMENT 'Last successful verification',
    `verification_count` INT DEFAULT 0 COMMENT 'Number of successful verifications',
    
    -- Indexes for fast lookup
    INDEX `idx_biometric_sha256` (`biometric_sha256`),
    INDEX `idx_registered_at` (`registered_at`),
    INDEX `idx_chirality` (`chirality`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='User hand biometric profiles for gesture recognition and transfer verification';

-- ─────────────────────────────────────────────────────────────────────────────
-- TABLE 2: Hand Biometric Verification Log (Audit Trail)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `hand_biometric_verification_log` (
    `verification_id` BIGINT AUTO_INCREMENT PRIMARY KEY,
    `user_id` VARCHAR(128) NOT NULL,
    `verification_type` ENUM('OPEN_HAND', 'CLOSED_HAND', 'DUAL_GESTURE', 'RECEIVER_MATCH') COMMENT 'Type of gesture verified',
    
    -- Verification Result
    `is_verified` BOOLEAN NOT NULL COMMENT 'Pass/fail result',
    `similarity_score` DOUBLE COMMENT 'Cosine similarity to registered profile (0.0-1.0)',
    `confidence_level` DOUBLE COMMENT 'ML confidence estimate',
    
    -- Device & Context
    `device_info` JSON COMMENT 'Device model, OS, browser',
    `session_id` VARCHAR(128) COMMENT 'Associated transfer session',
    `peer_user_id` VARCHAR(128) COMMENT 'Peer identifier (for sender/receiver verification)',
    
    -- Biometric Data Snapshot
    `captured_ratio_vector` JSON COMMENT 'Raw feature vector from this verification attempt',
    `captured_landmarks_count` INT COMMENT 'Number of MediaPipe landmarks detected',
    
    `verified_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    `verification_duration_ms` INT COMMENT 'Time taken to verify (milliseconds)',
    
    FOREIGN KEY (`user_id`) REFERENCES `user_hand_biometrics`(`user_id`) ON DELETE CASCADE,
    INDEX `idx_user_verified_at` (`user_id`, `verified_at`),
    INDEX `idx_verification_type` (`verification_type`),
    INDEX `idx_is_verified` (`is_verified`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Audit log for all hand biometric verification attempts';

-- ─────────────────────────────────────────────────────────────────────────────
-- TABLE 3: Hand Registration Sessions (Multi-Step Registration Tracking)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `hand_registration_sessions` (
    `session_id` VARCHAR(128) PRIMARY KEY,
    `user_id` VARCHAR(128) NOT NULL,
    `chirality` ENUM('LEFT', 'RIGHT'),
    
    -- Registration Progress (2-step process)
    `step_1_open_hand_completed` BOOLEAN DEFAULT FALSE COMMENT 'Step 1: Open hand ✋🏻 captured',
    `step_1_open_hand_ratio_vector` JSON,
    `step_1_timestamp` TIMESTAMP NULL,
    
    `step_2_close_hand_completed` BOOLEAN DEFAULT FALSE COMMENT 'Step 2: Closed hand ✊🏻 captured',
    `step_2_close_hand_ratio_vector` JSON,
    `step_2_timestamp` TIMESTAMP NULL,
    
    -- Final Verification
    `registration_finalized` BOOLEAN DEFAULT FALSE,
    `biometric_sha256_generated` VARCHAR(64),
    `finalized_at` TIMESTAMP NULL,
    
    -- Device & Session Context
    `device_info` JSON,
    `session_timeout_seconds` INT DEFAULT 300 COMMENT 'Session expires after 5 minutes',
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    `expires_at` TIMESTAMP DEFAULT (CURRENT_TIMESTAMP + INTERVAL 5 MINUTE),
    
    INDEX `idx_user_id` (`user_id`),
    INDEX `idx_registration_finalized` (`registration_finalized`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Temporary sessions for multi-step hand registration process';

-- ─────────────────────────────────────────────────────────────────────────────
-- TABLE 4: Transfer Verification Pairs (Sender + Receiver Biometric Matching)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `transfer_verification_pairs` (
    `verification_pair_id` BIGINT AUTO_INCREMENT PRIMARY KEY,
    `transfer_session_id` VARCHAR(128) NOT NULL,
    
    -- Sender Info
    `sender_user_id` VARCHAR(128) NOT NULL,
    `sender_biometric_sha256` VARCHAR(64) NOT NULL,
    `sender_gesture_type` ENUM('OPEN_HAND', 'CLOSED_FIST', 'DRAG_VECTOR'),
    `sender_verified_at` TIMESTAMP NULL,
    
    -- Receiver Info
    `receiver_user_id` VARCHAR(128) NOT NULL,
    `receiver_biometric_sha256` VARCHAR(64) NOT NULL,
    `receiver_gesture_type` ENUM('OPEN_HAND', 'CLOSED_FIST', 'DRAG_VECTOR'),
    `receiver_verified_at` TIMESTAMP NULL,
    
    -- Verification Result
    `biometric_match_successful` BOOLEAN DEFAULT FALSE COMMENT 'Both sender and receiver verified',
    `match_score` DOUBLE COMMENT 'Cross-user biometric similarity',
    `distance_meters` DOUBLE COMMENT 'Ultrasonic measured distance (0-10m)',
    `distance_verified` BOOLEAN COMMENT 'Distance within safe range',
    
    `created_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    `completed_at` TIMESTAMP NULL,
    
    FOREIGN KEY (`sender_user_id`) REFERENCES `user_hand_biometrics`(`user_id`) ON DELETE RESTRICT,
    FOREIGN KEY (`receiver_user_id`) REFERENCES `user_hand_biometrics`(`user_id`) ON DELETE RESTRICT,
    INDEX `idx_transfer_session_id` (`transfer_session_id`),
    INDEX `idx_match_successful` (`biometric_match_successful`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Sender + receiver biometric verification for secure spatial transfers';

-- ─────────────────────────────────────────────────────────────────────────────
-- TABLE 5: Hand Landmark Snapshots (Debug / Training Data)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS `hand_landmark_snapshots` (
    `snapshot_id` BIGINT AUTO_INCREMENT PRIMARY KEY,
    `user_id` VARCHAR(128),
    `verification_id` BIGINT,
    
    -- Raw MediaPipe Data (21 landmarks × 3D coordinates)
    `landmarks_json` JSON NOT NULL COMMENT '21 hand landmarks: [{x, y, z, confidence}]',
    `landmarks_handedness` VARCHAR(10) COMMENT 'Left or Right (from MediaPipe)',
    `landmarks_detection_confidence` DOUBLE,
    `landmarks_tracking_confidence` DOUBLE,
    
    -- Computed Features
    `palm_distance` DOUBLE COMMENT 'Distance wrist to middle finger MCP',
    `computed_ratio_vector` JSON COMMENT '5 normalized finger ratios',
    
    -- Context
    `frame_width` INT,
    `frame_height` INT,
    `camera_facing_mode` VARCHAR(20) COMMENT 'user or environment',
    
    `captured_at` TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    
    FOREIGN KEY (`verification_id`) REFERENCES `hand_biometric_verification_log`(`verification_id`) ON DELETE SET NULL,
    INDEX `idx_user_id` (`user_id`),
    INDEX `idx_captured_at` (`captured_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  COMMENT='Raw MediaPipe landmark snapshots for debugging and training';

-- ─────────────────────────────────────────────────────────────────────────────
-- Stored Procedures for Registration
-- ─────────────────────────────────────────────────────────────────────────────

-- Procedure: Create registration session
DELIMITER //
CREATE PROCEDURE IF NOT EXISTS `sp_create_registration_session`(
    IN p_session_id VARCHAR(128),
    IN p_user_id VARCHAR(128),
    IN p_chirality VARCHAR(10),
    IN p_device_info JSON
)
BEGIN
    INSERT INTO `hand_registration_sessions` 
    (session_id, user_id, chirality, device_info)
    VALUES (p_session_id, p_user_id, p_chirality, p_device_info)
    ON DUPLICATE KEY UPDATE 
        created_at = CURRENT_TIMESTAMP,
        expires_at = DATE_ADD(CURRENT_TIMESTAMP, INTERVAL 5 MINUTE);
END //
DELIMITER ;

-- Procedure: Finalize registration
DELIMITER //
CREATE PROCEDURE IF NOT EXISTS `sp_finalize_registration`(
    IN p_user_id VARCHAR(128),
    IN p_chirality VARCHAR(10),
    IN p_open_hand_vector JSON,
    IN p_close_hand_vector JSON,
    IN p_biometric_sha256 VARCHAR(64),
    OUT p_success BOOLEAN
)
BEGIN
    DECLARE EXIT HANDLER FOR SQLEXCEPTION SET p_success = FALSE;
    
    START TRANSACTION;
    
    -- Compute statistics from ratio vectors
    INSERT INTO `user_hand_biometrics` 
    (user_id, chirality, open_hand_ratio_vector, close_hand_ratio_vector, biometric_sha256,
     open_hand_threshold, close_hand_threshold, biometric_confidence)
    VALUES (
        p_user_id, 
        p_chirality,
        p_open_hand_vector,
        p_close_hand_vector,
        p_biometric_sha256,
        0.92,  -- Default confidence threshold
        0.88,
        0.95
    )
    ON DUPLICATE KEY UPDATE
        open_hand_ratio_vector = p_open_hand_vector,
        close_hand_ratio_vector = p_close_hand_vector,
        biometric_sha256 = p_biometric_sha256,
        last_verified_at = CURRENT_TIMESTAMP;
    
    COMMIT;
    SET p_success = TRUE;
END //
DELIMITER ;

-- ─────────────────────────────────────────────────────────────────────────────
-- View: Recent Verifications (for dashboards)
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE VIEW `v_recent_verifications` AS
SELECT 
    hvl.verification_id,
    hvl.user_id,
    hvl.verification_type,
    hvl.is_verified,
    hvl.similarity_score,
    hvl.verified_at,
    hvl.verification_duration_ms,
    uhb.chirality,
    uhb.biometric_confidence
FROM `hand_biometric_verification_log` hvl
LEFT JOIN `user_hand_biometrics` uhb ON hvl.user_id = uhb.user_id
ORDER BY hvl.verified_at DESC
LIMIT 100;

-- ─────────────────────────────────────────────────────────────────────────────
-- Summary Statistics
-- ─────────────────────────────────────────────────────────────────────────────
CREATE OR REPLACE VIEW `v_biometric_stats` AS
SELECT 
    COUNT(DISTINCT user_id) as total_registered_users,
    COUNT(DISTINCT IF(chirality = 'LEFT', user_id, NULL)) as left_hand_registrations,
    COUNT(DISTINCT IF(chirality = 'RIGHT', user_id, NULL)) as right_hand_registrations,
    (SELECT COUNT(*) FROM hand_biometric_verification_log WHERE is_verified = TRUE) as total_successful_verifications,
    (SELECT COUNT(*) FROM hand_biometric_verification_log WHERE is_verified = FALSE) as total_failed_verifications,
    (SELECT AVG(similarity_score) FROM hand_biometric_verification_log WHERE is_verified = TRUE) as avg_successful_similarity
FROM `user_hand_biometrics`;

-- ─────────────────────────────────────────────────────────────────────────────
-- Indexes for Performance
-- ─────────────────────────────────────────────────────────────────────────────
ALTER TABLE `hand_biometric_verification_log` ADD INDEX `idx_similarity_score` (`similarity_score`);
ALTER TABLE `transfer_verification_pairs` ADD INDEX `idx_sender_receiver` (`sender_user_id`, `receiver_user_id`);
ALTER TABLE `hand_registration_sessions` ADD INDEX `idx_expires_at` (`expires_at`);

-- ─────────────────────────────────────────────────────────────────────────────
-- Initial Data (Optional: Test Users)
-- ─────────────────────────────────────────────────────────────────────────────
-- INSERT INTO `user_hand_biometrics` VALUES
-- ('test-user-1', 'RIGHT', '[0.9, 0.85, 0.88, 0.82, 0.91]', '[0.32, 0.38, 0.35, 0.40, 0.33]', 
--  'abc123def456789', 0.92, 0.88, 0.95, 'web', 'Linux', NOW(), NOW(), 1);
