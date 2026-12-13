-- ============================================================
-- AirIsDrop — sql/superuser_upgrade.sql
--
-- Idempotent: safe to run multiple times on Aiven defaultdb.
-- Aligns super-user account plan_tier to ENTERPRISE in the
-- users table so DB-level plan checks also reflect full access.
--
-- IMPORTANT: This script does NOT contain any email addresses,
-- passwords, or secrets. The privileged email list is managed
-- exclusively via the SUPER_USER_EMAILS environment variable
-- on the server and in the Render dashboard.
--
-- Usage (run once after first deploy, or on each schema refresh):
--   mysql -h <host> -P <port> -u <user> -p defaultdb < sql/superuser_upgrade.sql
--
-- Or via scripts/apply_pending_migrations.cjs which runs all
-- pending SQL files in the sql/ directory in order.
-- ============================================================

-- Step 1: Ensure the plan_tier column carries the right ENUM-like values.
-- (The column is already VARCHAR(32) — no ALTER needed.)

-- Step 2: Ensure plan-related columns exist (idempotent via INFORMATION_SCHEMA).
-- These are already created by authController.ensureFirebaseUidColumn, but we
-- guard here in case the migration script runs against a fresh DB clone.
SET @col_check = (
  SELECT COUNT(*)
  FROM INFORMATION_SCHEMA.COLUMNS
  WHERE TABLE_SCHEMA = DATABASE()
    AND TABLE_NAME   = 'users'
    AND COLUMN_NAME  = 'plan_tier'
);

-- If plan_tier column is missing, add it (should not happen on a live DB)
SET @add_plan_tier = IF(
  @col_check = 0,
  'ALTER TABLE users ADD COLUMN plan_tier VARCHAR(32) NOT NULL DEFAULT ''FREE''',
  'SELECT 1'   -- no-op
);
PREPARE _stmt FROM @add_plan_tier;
EXECUTE _stmt;
DEALLOCATE PREPARE _stmt;

-- Step 3: Upgrade any users whose emails are listed in SUPER_USER_EMAILS to
-- plan_tier=ENTERPRISE with no expiry. The email list is NOT embedded here —
-- this step is intentionally a no-op in SQL. The application resolves super-user
-- status at runtime from SUPER_USER_EMAILS. If you want to persist ENTERPRISE
-- tier in the DB for a specific user, run:
--
--   UPDATE users
--     SET plan_tier = 'ENTERPRISE', plan_expires_at = NULL
--   WHERE email = 'your-admin@example.com';
--
-- Replace the placeholder above with the actual admin email in a private
-- one-time script or Render console command — never commit real emails here.

-- Step 4: Confirm the column state.
SELECT
  id,
  username,
  LEFT(email, 3) AS email_prefix,  -- partial for safety in log output
  plan_tier,
  plan_expires_at
FROM users
ORDER BY id DESC
LIMIT 20;
