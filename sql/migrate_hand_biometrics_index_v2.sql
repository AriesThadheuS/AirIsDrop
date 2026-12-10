-- =============================================================================
-- AirIsDrop — migrate_hand_biometrics_index_v2.sql
-- BUG-MED-8 FIX: Add covering index + created_at column on hand_biometrics.
--
-- NOTE: This file is intended to be run via apply_pending_migrations.cjs which
-- handles idempotency at the application layer. Running it directly against a
-- database where the index / column already exist will produce expected errors.
-- =============================================================================

CREATE INDEX `idx_hand_bio_user_id`
  ON `hand_biometrics` (`user_id`(64));

ALTER TABLE `hand_biometrics`
  ADD COLUMN `created_at` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP;

SELECT 'hand_biometrics index migration complete' AS status;
