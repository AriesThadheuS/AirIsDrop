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
DELIMITER //
CREATE PROCEDURE IF NOT EXISTS add_role_col() BEGIN
  IF NOT EXISTS (SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE table_name='users' AND column_name='role') THEN
    ALTER TABLE users ADD COLUMN role ENUM('SENDER', 'RECEIVER') DEFAULT 'SENDER';
  END IF;
END //
DELIMITER ;
CALL add_role_col();
DROP PROCEDURE IF EXISTS add_role_col;
