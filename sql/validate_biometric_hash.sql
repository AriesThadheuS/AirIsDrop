-- AirIsDrop Database Schema & Biometric Hash Integrity Validation Script
-- Ensures special symbols (e.g. USR_A-§¶∆-8#@!-X9) are saved without escaping errors.

-- 1. Create Schema Table for Ephemeral Biometric Sessions
CREATE TABLE IF NOT EXISTS spatial_biometric_sessions (
    session_id VARCHAR(64) PRIMARY KEY,
    sender_name VARCHAR(128) NOT NULL,
    biometric_hash VARCHAR(255) NOT NULL CHARACTER SET utf8mb4 COLLATE utf8mb4_bin,
    encrypted_payload LONGTEXT NOT NULL,
    otp_code_hash VARCHAR(64) NOT NULL,
    frequency_hz INT DEFAULT 19200,
    status ENUM('STAGED', 'GRABBED', 'VERIFIED', 'PURGED') DEFAULT 'STAGED',
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP DEFAULT (CURRENT_TIMESTAMP + INTERVAL 60 SECOND),
    CONSTRAINT chk_biometric_hash_regex CHECK (
        biometric_hash REGEXP '^[a-zA-Z0-9§¶∆!@#\\$%\\^\\&\\*\\)\\(\\+=._-]+$'
    )
);

-- 2. Insert Test Special Character Biometric Hash Payload
INSERT INTO spatial_biometric_sessions (
    session_id,
    sender_name,
    biometric_hash,
    encrypted_payload,
    otp_code_hash
) VALUES (
    'session_test_special_001',
    'Aries',
    'USR_A-§¶∆-8#@!-X9',
    'ENCRYPTED_SPATIAL_BLOB_0x99A',
    'e10adc3949ba59abbe56e057f20f883e'
) ON DUPLICATE KEY UPDATE
    biometric_hash = VALUES(biometric_hash),
    status = 'GRABBED';

-- 3. Verify Exact Binary Match with Special Characters
SELECT 
    session_id,
    sender_name,
    biometric_hash,
    (biometric_hash = 'USR_A-§¶∆-8#@!-X9') AS is_exact_binary_match,
    CHAR_LENGTH(biometric_hash) AS char_len,
    status
FROM spatial_biometric_sessions
WHERE session_id = 'session_test_special_001';

-- 4. Ephemeral Zero-Trace Auto-Purge Query (Runs every N seconds)
DELETE FROM spatial_biometric_sessions
WHERE expires_at <= CURRENT_TIMESTAMP OR status = 'PURGED';
