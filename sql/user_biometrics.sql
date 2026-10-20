CREATE TABLE IF NOT EXISTS user_biometrics (
  user_id VARCHAR(64) PRIMARY KEY,
  hand_type ENUM('LEFT', 'RIGHT') NOT NULL,
  open_hand_vector JSON NOT NULL,
  close_hand_vector JSON NOT NULL,
  biometric_hash VARCHAR(64) UNIQUE NOT NULL,
  is_enrolled BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Idempotent role column addition (prevents duplicate-column migration errors)
ALTER TABLE users ADD COLUMN IF NOT EXISTS role ENUM('SENDER', 'RECEIVER') DEFAULT 'SENDER';
