-- ─────────────────────────────────────────────────────────────────────────────
-- AirIsDrop Hand Biometric Registration Schema (PostgreSQL)
-- Phase 2 Migration: MySQL → Supabase PostgreSQL
-- ─────────────────────────────────────────────────────────────────────────────
-- Key Conversions:
--   VARCHAR(128) PRIMARY KEY → VARCHAR(128) PRIMARY KEY
--   INT AUTO_INCREMENT → SERIAL
--   BIGINT AUTO_INCREMENT → BIGSERIAL
--   ENUM('LEFT', 'RIGHT') → ENUM type (native PostgreSQL support)
--   JSON → JSONB (better for PostgreSQL)
--   CURRENT_TIMESTAMP → CURRENT_TIMESTAMP
--   ON DUPLICATE KEY UPDATE → ON CONFLICT ... DO UPDATE
--   CHARSET utf8mb4 → UTF-8 (PostgreSQL default)
-- ─────────────────────────────────────────────────────────────────────────────

-- ─────────────────────────────────────────────────────────────────────────────
-- Create ENUM types (PostgreSQL-specific)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TYPE chirality_enum AS ENUM ('LEFT', 'RIGHT');
CREATE TYPE gesture_type_enum AS ENUM ('OPEN_HAND', 'CLOSED_HAND', 'DUAL_GESTURE', 'RECEIVER_MATCH');
CREATE TYPE verification_type_enum AS ENUM ('OPEN_HAND', 'CLOSED_FIST', 'DRAG_VECTOR');

-- ─────────────────────────────────────────────────────────────────────────────
-- TABLE 1: User Hand Biometrics (Main Registration Storage)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS user_hand_biometrics (
    user_id VARCHAR(128) PRIMARY KEY,
    chirality chirality_enum NOT NULL,
    
    -- Open Hand ✋🏻 Feature Vector (5 normalized ratios)
    open_hand_ratio_vector JSONB NOT NULL,
    open_hand_ratio_avg DOUBLE PRECISION NOT NULL,
    open_hand_ratio_std DOUBLE PRECISION NOT NULL,
    open_hand_threshold DOUBLE PRECISION NOT NULL,
    
    -- Closed Hand ✊🏻 Feature Vector (5 normalized ratios)
    close_hand_ratio_vector JSONB NOT NULL,
    close_hand_ratio_avg DOUBLE PRECISION NOT NULL,
    close_hand_ratio_std DOUBLE PRECISION NOT NULL,
    close_hand_threshold DOUBLE PRECISION NOT NULL,
    
    -- Biometric Hash & Verification
    biometric_sha256 VARCHAR(64) UNIQUE NOT NULL,
    biometric_confidence DOUBLE PRECISION NOT NULL DEFAULT 0.95,
    
    -- Metadata
    registration_device VARCHAR(64),
    registration_os VARCHAR(64),
    registered_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    last_verified_at TIMESTAMP WITH TIME ZONE DEFAULT NULL,
    verification_count INT DEFAULT 0
);

CREATE INDEX idx_biometric_sha256 ON user_hand_biometrics(biometric_sha256);
CREATE INDEX idx_registered_at ON user_hand_biometrics(registered_at);
CREATE INDEX idx_chirality ON user_hand_biometrics(chirality);

-- ─────────────────────────────────────────────────────────────────────────────
-- TABLE 2: Hand Biometric Verification Log (Audit Trail)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS hand_biometric_verification_log (
    verification_id BIGSERIAL PRIMARY KEY,
    user_id VARCHAR(128) NOT NULL,
    verification_type gesture_type_enum,
    
    -- Verification Result
    is_verified BOOLEAN NOT NULL,
    similarity_score DOUBLE PRECISION,
    confidence_level DOUBLE PRECISION,
    
    -- Device & Context
    device_info JSONB,
    session_id VARCHAR(128),
    peer_user_id VARCHAR(128),
    
    -- Biometric Data Snapshot
    captured_ratio_vector JSONB,
    captured_landmarks_count INT,
    
    verified_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    verification_duration_ms INT,
    
    CONSTRAINT fk_user_biometrics FOREIGN KEY (user_id) 
        REFERENCES user_hand_biometrics(user_id) ON DELETE CASCADE
);

CREATE INDEX idx_user_verified_at ON hand_biometric_verification_log(user_id, verified_at);
CREATE INDEX idx_verification_type ON hand_biometric_verification_log(verification_type);
CREATE INDEX idx_is_verified ON hand_biometric_verification_log(is_verified);
CREATE INDEX idx_similarity_score ON hand_biometric_verification_log(similarity_score);

-- ─────────────────────────────────────────────────────────────────────────────
-- TABLE 3: Hand Registration Sessions (Multi-Step Registration Tracking)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS hand_registration_sessions (
    session_id VARCHAR(128) PRIMARY KEY,
    user_id VARCHAR(128) NOT NULL,
    chirality chirality_enum,
    
    -- Registration Progress (2-step process)
    step_1_open_hand_completed BOOLEAN DEFAULT FALSE,
    step_1_open_hand_ratio_vector JSONB,
    step_1_timestamp TIMESTAMP WITH TIME ZONE,
    
    step_2_close_hand_completed BOOLEAN DEFAULT FALSE,
    step_2_close_hand_ratio_vector JSONB,
    step_2_timestamp TIMESTAMP WITH TIME ZONE,
    
    -- Final Verification
    registration_finalized BOOLEAN DEFAULT FALSE,
    biometric_sha256_generated VARCHAR(64),
    finalized_at TIMESTAMP WITH TIME ZONE,
    
    -- Device & Session Context
    device_info JSONB,
    session_timeout_seconds INT DEFAULT 300,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP WITH TIME ZONE DEFAULT (CURRENT_TIMESTAMP + INTERVAL '5 minutes')
);

CREATE INDEX idx_session_user_id ON hand_registration_sessions(user_id);
CREATE INDEX idx_registration_finalized ON hand_registration_sessions(registration_finalized);
CREATE INDEX idx_expires_at ON hand_registration_sessions(expires_at);

-- ─────────────────────────────────────────────────────────────────────────────
-- TABLE 4: Transfer Verification Pairs (Sender + Receiver Biometric Matching)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS transfer_verification_pairs (
    verification_pair_id BIGSERIAL PRIMARY KEY,
    transfer_session_id VARCHAR(128) NOT NULL,
    
    -- Sender Info
    sender_user_id VARCHAR(128) NOT NULL,
    sender_biometric_sha256 VARCHAR(64) NOT NULL,
    sender_gesture_type verification_type_enum,
    sender_verified_at TIMESTAMP WITH TIME ZONE,
    
    -- Receiver Info
    receiver_user_id VARCHAR(128) NOT NULL,
    receiver_biometric_sha256 VARCHAR(64) NOT NULL,
    receiver_gesture_type verification_type_enum,
    receiver_verified_at TIMESTAMP WITH TIME ZONE,
    
    -- Verification Result
    biometric_match_successful BOOLEAN DEFAULT FALSE,
    match_score DOUBLE PRECISION,
    distance_meters DOUBLE PRECISION,
    distance_verified BOOLEAN,
    
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    completed_at TIMESTAMP WITH TIME ZONE,
    
    CONSTRAINT fk_sender_biometrics FOREIGN KEY (sender_user_id) 
        REFERENCES user_hand_biometrics(user_id) ON DELETE RESTRICT,
    CONSTRAINT fk_receiver_biometrics FOREIGN KEY (receiver_user_id) 
        REFERENCES user_hand_biometrics(user_id) ON DELETE RESTRICT
);

CREATE INDEX idx_transfer_session_id ON transfer_verification_pairs(transfer_session_id);
CREATE INDEX idx_match_successful ON transfer_verification_pairs(biometric_match_successful);
CREATE INDEX idx_sender_receiver ON transfer_verification_pairs(sender_user_id, receiver_user_id);

-- ─────────────────────────────────────────────────────────────────────────────
-- TABLE 5: Hand Landmark Snapshots (Debug / Training Data)
-- ─────────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS hand_landmark_snapshots (
    snapshot_id BIGSERIAL PRIMARY KEY,
    user_id VARCHAR(128),
    verification_id BIGINT,
    
    -- Raw MediaPipe Data (21 landmarks × 3D coordinates)
    landmarks_json JSONB NOT NULL,
    landmarks_handedness VARCHAR(10),
    landmarks_detection_confidence DOUBLE PRECISION,
    landmarks_tracking_confidence DOUBLE PRECISION,
    
    -- Computed Features
    palm_distance DOUBLE PRECISION,
    computed_ratio_vector JSONB,
    
    -- Context
    frame_width INT,
    frame_height INT,
    camera_facing_mode VARCHAR(20),
    
    captured_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    
    CONSTRAINT fk_verification_log FOREIGN KEY (verification_id) 
        REFERENCES hand_biometric_verification_log(verification_id) ON DELETE SET NULL
);

CREATE INDEX idx_snapshot_user_id ON hand_landmark_snapshots(user_id);
CREATE INDEX idx_snapshot_captured_at ON hand_landmark_snapshots(captured_at);

-- ─────────────────────────────────────────────────────────────────────────────
-- VIEWS: Recent Verifications & Statistics
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE VIEW v_recent_verifications AS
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
FROM hand_biometric_verification_log hvl
LEFT JOIN user_hand_biometrics uhb ON hvl.user_id = uhb.user_id
ORDER BY hvl.verified_at DESC
LIMIT 100;

CREATE OR REPLACE VIEW v_biometric_stats AS
SELECT 
    COUNT(DISTINCT user_id) as total_registered_users,
    COUNT(DISTINCT CASE WHEN chirality = 'LEFT' THEN user_id END) as left_hand_registrations,
    COUNT(DISTINCT CASE WHEN chirality = 'RIGHT' THEN user_id END) as right_hand_registrations,
    (SELECT COUNT(*) FROM hand_biometric_verification_log WHERE is_verified = TRUE) as total_successful_verifications,
    (SELECT COUNT(*) FROM hand_biometric_verification_log WHERE is_verified = FALSE) as total_failed_verifications,
    (SELECT AVG(similarity_score) FROM hand_biometric_verification_log WHERE is_verified = TRUE) as avg_successful_similarity
FROM user_hand_biometrics;

-- ─────────────────────────────────────────────────────────────────────────────
-- FUNCTIONS: Stored procedures equivalent
-- ─────────────────────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION create_registration_session(
    p_session_id VARCHAR,
    p_user_id VARCHAR,
    p_chirality chirality_enum,
    p_device_info JSONB
) RETURNS void AS $$
BEGIN
    INSERT INTO hand_registration_sessions 
    (session_id, user_id, chirality, device_info)
    VALUES (p_session_id, p_user_id, p_chirality, p_device_info)
    ON CONFLICT (session_id) DO UPDATE SET
        created_at = CURRENT_TIMESTAMP,
        expires_at = CURRENT_TIMESTAMP + INTERVAL '5 minutes';
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION finalize_registration(
    p_user_id VARCHAR,
    p_chirality chirality_enum,
    p_open_hand_vector JSONB,
    p_close_hand_vector JSONB,
    p_biometric_sha256 VARCHAR,
    OUT p_success BOOLEAN
) AS $$
BEGIN
    INSERT INTO user_hand_biometrics 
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
    ON CONFLICT (user_id) DO UPDATE SET
        open_hand_ratio_vector = p_open_hand_vector,
        close_hand_ratio_vector = p_close_hand_vector,
        biometric_sha256 = p_biometric_sha256,
        last_verified_at = CURRENT_TIMESTAMP;
    
    p_success := TRUE;
EXCEPTION WHEN OTHERS THEN
    p_success := FALSE;
END;
$$ LANGUAGE plpgsql;

-- ─────────────────────────────────────────────────────────────────────────────
-- GRANTS: Set appropriate permissions for Supabase roles
-- ─────────────────────────────────────────────────────────────────────────────

-- Grant usage on schema
GRANT USAGE ON SCHEMA public TO postgres, anon, authenticated, service_role;

-- Grant select on all tables
GRANT SELECT ON ALL TABLES IN SCHEMA public TO postgres, anon, authenticated, service_role;

-- Grant insert, update, delete on application tables
GRANT INSERT, UPDATE, DELETE ON user_hand_biometrics TO authenticated, service_role;
GRANT INSERT, UPDATE, DELETE ON hand_biometric_verification_log TO authenticated, service_role;
GRANT INSERT, UPDATE, DELETE ON hand_registration_sessions TO authenticated, service_role;
GRANT INSERT, UPDATE, DELETE ON transfer_verification_pairs TO authenticated, service_role;
GRANT INSERT, UPDATE, DELETE ON hand_landmark_snapshots TO authenticated, service_role;

-- Grant sequence usage
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO authenticated, service_role;

-- ─────────────────────────────────────────────────────────────────────────────
-- Comments: Schema documentation
-- ─────────────────────────────────────────────────────────────────────────────

COMMENT ON TABLE user_hand_biometrics IS 'User hand biometric profiles for gesture recognition and transfer verification';
COMMENT ON TABLE hand_biometric_verification_log IS 'Audit log for all hand biometric verification attempts';
COMMENT ON TABLE hand_registration_sessions IS 'Temporary sessions for multi-step hand registration process';
COMMENT ON TABLE transfer_verification_pairs IS 'Sender + receiver biometric verification for secure spatial transfers';
COMMENT ON TABLE hand_landmark_snapshots IS 'Raw MediaPipe landmark snapshots for debugging and training';
