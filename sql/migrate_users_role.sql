-- AirIsDrop — Idempotent MySQL migration for users.role (utf8mb4_0900_ai_ci)
-- Safe to run multiple times against Aiven MySQL defaultdb.

SET @col_exists := (
  SELECT COUNT(*)
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'users'
    AND COLUMN_NAME = 'role'
);

SET @ddl := IF(
  @col_exists = 0,
  "ALTER TABLE users ADD COLUMN role VARCHAR(50) CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci NOT NULL DEFAULT 'user'",
  "SELECT 'users.role already exists' AS status"
);

PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- Backfill any null or blank roles
UPDATE users SET role = 'user' WHERE role IS NULL OR role = '';

-- Add index on users(role) if missing
SET @idx_exists := (
  SELECT COUNT(*)
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME = 'users'
    AND INDEX_NAME = 'idx_users_role'
);

SET @idx_ddl := IF(
  @idx_exists = 0,
  "CREATE INDEX idx_users_role ON users (role)",
  "SELECT 'idx_users_role already exists' AS status"
);

PREPARE idx_stmt FROM @idx_ddl;
EXECUTE idx_stmt;
DEALLOCATE PREPARE idx_stmt;
