-- =============================================================================
-- AirIsDrop — migrate_hand_biometrics_index_v2.sql
-- BUG-MED-8 FIX: Add covering index on hand_biometrics(user_id) to speed
-- the uniqueness-check query in userBiometricRoutes.js which scans
-- all rows WHERE user_id != ?. Without this index, Aiven MySQL performs
-- a full table scan on every registration, O(N) with user count.
--
-- This migration is idempotent: IF EXISTS prevents duplicate index errors.
-- Run via: mysql -h HOST -u USER -p DATABASE < sql/migrate_hand_biometrics_index_v2.sql
-- =============================================================================

-- Add standalone index on user_id for faster exclusion scans
-- (the existing uq_user_gesture unique key covers (user_id, gesture_type)
--  but MySQL cannot use it optimally for !=  predicates on user_id alone)
CREATE INDEX IF NOT EXISTS `idx_hand_bio_user_id`
  ON `hand_biometrics` (`user_id`(64));

-- Add created_at column for time-based ordering and purge queries
ALTER TABLE `hand_biometrics`
  ADD COLUMN IF NOT EXISTS `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP;

SELECT 'hand_biometrics index migration complete' AS status;
