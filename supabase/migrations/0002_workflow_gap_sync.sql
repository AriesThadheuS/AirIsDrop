/**
 * ============================================================
 * Supabase Migration: Workflow Gap Sync (Phase 2 — Minimal Schema Fixes)
 * ============================================================
 *
 * Purpose:
 *   Add critical columns identified in workflow audit
 *   - Biometric replay defense (nonce columns) — BUG-04 FIX
 *   - Audit history normalization (receiver_id) — BUG-03 FIX
 *   - Transfer verification metadata (verified_at) — BUG-03 FIX
 *
 * Status: IDEMPOTENT (safe to run multiple times)
 * Note: Deliberately minimal. Orphaned tables (file_staging_metadata, 
 *       gemini_audit_log, system_events_audit) removed - code does not use them.
 *       Future: Add only when code paths are wired.
 *
 * ============================================================
 */

-- ─────────────────────────────────────────────────────────────
-- BUG-04 FIX: Biometric Replay Defense — Nonce Columns
-- ─────────────────────────────────────────────────────────────
-- Workflow Impact: Replay attack prevention (P0 security fix)
-- Add nonce columns for step_1 and step_2 validation
-- Code path: server/routes/biometricRoutes.js register-step-1, register-step-2

ALTER TABLE IF EXISTS hand_registration_sessions
    ADD COLUMN IF NOT EXISTS step_1_nonce VARCHAR(64);

ALTER TABLE IF EXISTS hand_registration_sessions
    ADD COLUMN IF NOT EXISTS step_2_nonce VARCHAR(64);

-- Create index for nonce lookups during verification
CREATE INDEX IF NOT EXISTS idx_hand_reg_sessions_step_1_nonce ON hand_registration_sessions(step_1_nonce);
CREATE INDEX IF NOT EXISTS idx_hand_reg_sessions_step_2_nonce ON hand_registration_sessions(step_2_nonce);

-- ─────────────────────────────────────────────────────────────
-- BUG-03 FIX: Transfer Audit History — Normalize Column Names
-- ─────────────────────────────────────────────────────────────
-- Ensure receiver_id exists (PRIMARY KEY: session_id)
-- Code path: server/routes/transferRoutes.js transfer_audit_history inserts

ALTER TABLE IF EXISTS transfer_audit_history
    ADD COLUMN IF NOT EXISTS receiver_id VARCHAR(128);

-- Backfill receiver_id from existing data if needed
UPDATE transfer_audit_history
SET receiver_id = (SELECT receiver_uid FROM p2p_sessions WHERE session_id = transfer_audit_history.session_id LIMIT 1)
WHERE receiver_id IS NULL;

-- ─────────────────────────────────────────────────────────────
-- BUG-03 FIX: Transfer Verification Pairs — Ensure Key Columns
-- ─────────────────────────────────────────────────────────────
-- Code path: server/routes/transferRoutes.js (transfer_verification_pairs references)
-- Primary key: verification_pair_id (already exists from 0001)

ALTER TABLE IF EXISTS transfer_verification_pairs
    ADD COLUMN IF NOT EXISTS verified_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP;

-- ─────────────────────────────────────────────────────────────
-- Session Precision: Ensure TIMESTAMP WITH TIME ZONE  
-- ─────────────────────────────────────────────────────────────
-- PostgreSQL already uses microsecond precision on TIMESTAMP WITH TIME ZONE
-- Verify index exists for session window queries

CREATE INDEX IF NOT EXISTS idx_p2p_sessions_expires_at_precise ON p2p_sessions(expires_at);

-- ─────────────────────────────────────────────────────────────
-- Comments for Documentation
-- ─────────────────────────────────────────────────────────────

COMMENT ON COLUMN hand_registration_sessions.step_1_nonce IS 'Single-use nonce for step 1 verification; prevents replay attacks';
COMMENT ON COLUMN hand_registration_sessions.step_2_nonce IS 'Single-use nonce for step 2 verification; prevents replay attacks';
COMMENT ON COLUMN transfer_audit_history.receiver_id IS 'Receiver user ID (normalized from p2p_sessions.receiver_uid)';
COMMENT ON COLUMN transfer_verification_pairs.verified_at IS 'Timestamp when verification pair was confirmed';
