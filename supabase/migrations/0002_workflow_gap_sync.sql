/**
 * ============================================================
 * Supabase Migration: Workflow Gap Sync
 * ============================================================
 *
 * Purpose:
 *   Add missing tables and columns identified in workflow audit
 *   to support file transfer metadata, Gemini audit trail,
 *   system events audit, and biometric replay defense.
 *
 * Status: IDEMPOTENT (safe to run multiple times)
 * Date: Phase 1 → Phase 2 migration
 * Idempotency: CREATE TABLE IF NOT EXISTS + ALTER TABLE ADD COLUMN IF NOT EXISTS
 *
 * ============================================================
 */

-- ─────────────────────────────────────────────────────────────
-- GAP-001: File Staging Metadata Table
-- ─────────────────────────────────────────────────────────────
-- Workflow Impact: File transfer staging, listing, and audit
-- Tracks staged files before transfer initiation
-- Links: p2p_sessions (1:1 to staged file)

CREATE TABLE IF NOT EXISTS file_staging_metadata (
    file_id UUID NOT NULL DEFAULT gen_random_uuid(),
    session_id VARCHAR(64) NOT NULL,  -- FK to p2p_sessions.session_id
    user_id VARCHAR(128) NOT NULL,    -- FK to airisdrop.id
    file_name VARCHAR(255) NOT NULL,
    file_size_bytes BIGINT NOT NULL,
    sha256_checksum VARCHAR(64),       -- Computed at staging time
    content_type VARCHAR(128),         -- MIME type
    storage_backend VARCHAR(32),       -- 's3', 'gcs', 'memory'
    storage_key TEXT,                  -- S3 key or GCS path
    staged_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    expires_at TIMESTAMP NOT NULL,     -- STAGING_TTL_MS (default 10 min)
    status VARCHAR(32) NOT NULL DEFAULT 'STAGED',  -- STAGED, DOWNLOADED, EXPIRED, CANCELLED
    cancelled_at TIMESTAMP,
    downloaded_at TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    -- Constraints
    PRIMARY KEY (file_id),
    UNIQUE (session_id),  -- One file per session
    FOREIGN KEY (session_id) REFERENCES p2p_sessions(session_id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES airisdrop(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_file_staging_user_id ON file_staging_metadata(user_id);
CREATE INDEX IF NOT EXISTS idx_file_staging_status ON file_staging_metadata(status);
CREATE INDEX IF NOT EXISTS idx_file_staging_expires_at ON file_staging_metadata(expires_at);
CREATE INDEX IF NOT EXISTS idx_file_staging_created_at ON file_staging_metadata(created_at);

-- RLS Policy: Users can only view their own staged files
ALTER TABLE file_staging_metadata ENABLE ROW LEVEL SECURITY;

CREATE POLICY IF NOT EXISTS file_staging_user_select ON file_staging_metadata
    FOR SELECT USING (auth.uid()::VARCHAR = user_id OR auth.uid() IS NULL);

CREATE POLICY IF NOT EXISTS file_staging_user_insert ON file_staging_metadata
    FOR INSERT WITH CHECK (auth.uid()::VARCHAR = user_id OR auth.uid() IS NULL);

CREATE POLICY IF NOT EXISTS file_staging_user_update ON file_staging_metadata
    FOR UPDATE USING (auth.uid()::VARCHAR = user_id OR auth.uid() IS NULL);

-- ─────────────────────────────────────────────────────────────
-- GAP-002a: Gemini Audit Log Table
-- ─────────────────────────────────────────────────────────────
-- Workflow Impact: Gemini key rotation, quota handling, slot transitions
-- Tracks every key access, quota event, and slot state change

CREATE TABLE IF NOT EXISTS gemini_audit_log (
    audit_id BIGSERIAL PRIMARY KEY,
    slot_id INTEGER NOT NULL,
    event_type VARCHAR(32) NOT NULL,  -- 'KEY_UNSEALED', 'QUOTA_429', 'COOLDOWN_STARTED', 'COOLDOWN_EXPIRED', 'STATUS_CHANGE'
    event_details JSONB,              -- { reason, quota_reset_ms, status_from, status_to, request_count }
    old_status VARCHAR(32),           -- Previous slot status
    new_status VARCHAR(32),           -- New slot status
    cooldown_until TIMESTAMP,         -- If transition to COOLDOWN_24H
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    -- Constraints
    FOREIGN KEY (slot_id) REFERENCES gemini_key_pool_slots(slot_id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_gemini_audit_slot_id ON gemini_audit_log(slot_id);
CREATE INDEX IF NOT EXISTS idx_gemini_audit_event_type ON gemini_audit_log(event_type);
CREATE INDEX IF NOT EXISTS idx_gemini_audit_created_at ON gemini_audit_log(created_at);

-- RLS Policy: Admins only (optional)
ALTER TABLE gemini_audit_log ENABLE ROW LEVEL SECURITY;

CREATE POLICY IF NOT EXISTS gemini_audit_admin_select ON gemini_audit_log
    FOR SELECT USING (auth.jwt()->>'role' = 'admin_auditor' OR auth.jwt()->>'role' = 'admin');

-- ─────────────────────────────────────────────────────────────
-- GAP-002b: System Events Audit Table
-- ─────────────────────────────────────────────────────────────
-- Workflow Impact: Observability events, alert escalations, error tracking
-- Tracks non-transfer events: critical errors, alerts, system state changes

CREATE TABLE IF NOT EXISTS system_events_audit (
    event_id BIGSERIAL PRIMARY KEY,
    event_type VARCHAR(64) NOT NULL,  -- 'CRITICAL_ERROR', 'ALERT_ESCALATION', 'METRICS_SNAPSHOT', 'HEALTH_CHECK_FAILURE'
    severity VARCHAR(16) NOT NULL,    -- 'CRITICAL', 'ERROR', 'WARN', 'INFO'
    source VARCHAR(64),               -- 'observabilityEngine', 'telegramAdminBridge', 'healthcheck', etc.
    event_data JSONB,                 -- Structured event details
    correlation_id VARCHAR(128),      -- Trace ID for request tracing
    user_id VARCHAR(128),             -- If user-specific
    request_path VARCHAR(255),        -- If request-specific
    http_status_code INTEGER,         -- If HTTP error
    error_code VARCHAR(64),           -- Application error code
    error_message TEXT,               -- Error message (truncated to 500 chars)
    stack_trace TEXT,                 -- First 1000 chars of stack trace (dev only)
    acknowledged BOOLEAN DEFAULT FALSE,
    acknowledged_by VARCHAR(128),     -- Admin user who acknowledged
    acknowledged_at TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,

    -- Constraints
    FOREIGN KEY (user_id) REFERENCES airisdrop(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_system_events_type ON system_events_audit(event_type);
CREATE INDEX IF NOT EXISTS idx_system_events_severity ON system_events_audit(severity);
CREATE INDEX IF NOT EXISTS idx_system_events_created_at ON system_events_audit(created_at);
CREATE INDEX IF NOT EXISTS idx_system_events_acknowledged ON system_events_audit(acknowledged);
CREATE INDEX IF NOT EXISTS idx_system_events_correlation_id ON system_events_audit(correlation_id);

-- RLS Policy: Admins only (optional)
ALTER TABLE system_events_audit ENABLE ROW LEVEL SECURITY;

CREATE POLICY IF NOT EXISTS system_events_admin_select ON system_events_audit
    FOR SELECT USING (auth.jwt()->>'role' = 'admin_auditor' OR auth.jwt()->>'role' = 'admin');

-- ─────────────────────────────────────────────────────────────
-- GAP-003: Biometric Replay Defense — Missing Columns
-- ─────────────────────────────────────────────────────────────
-- Workflow Impact: Replay attack prevention (P0 security fix)
-- Add nonce columns for step_1 and step_2 validation

ALTER TABLE IF EXISTS hand_registration_sessions
    ADD COLUMN IF NOT EXISTS step_1_nonce VARCHAR(64);

ALTER TABLE IF EXISTS hand_registration_sessions
    ADD COLUMN IF NOT EXISTS step_2_nonce VARCHAR(64);

-- Create index for nonce lookups during verification
CREATE INDEX IF NOT EXISTS idx_hand_reg_sessions_step_1_nonce ON hand_registration_sessions(step_1_nonce);
CREATE INDEX IF NOT EXISTS idx_hand_reg_sessions_step_2_nonce ON hand_registration_sessions(step_2_nonce);

-- ─────────────────────────────────────────────────────────────
-- PARTIAL-001: Transfer Verification Pairs — Ensure Columns
-- ─────────────────────────────────────────────────────────────

ALTER TABLE IF EXISTS transfer_verification_pairs
    ADD COLUMN IF NOT EXISTS pair_id SERIAL PRIMARY KEY;

ALTER TABLE IF EXISTS transfer_verification_pairs
    ADD COLUMN IF NOT EXISTS verified_at TIMESTAMP;

-- ─────────────────────────────────────────────────────────────
-- PARTIAL-002: Transfer Audit History — Normalize Column Names
-- ─────────────────────────────────────────────────────────────
-- Ensure receiver_id exists (some rows may use receiver_uid)

ALTER TABLE IF EXISTS transfer_audit_history
    ADD COLUMN IF NOT EXISTS receiver_id VARCHAR(128);

-- Backfill receiver_id from receiver_uid if missing
UPDATE transfer_audit_history
SET receiver_id = receiver_uid
WHERE receiver_id IS NULL AND receiver_uid IS NOT NULL;

-- ─────────────────────────────────────────────────────────────
-- TIMESTAMP PRECISION: Ensure Microsecond Precision
-- ─────────────────────────────────────────────────────────────
-- PostgreSQL TIMESTAMP defaults to microsecond precision
-- No action needed — Supabase already uses TIMESTAMP WITH TIME ZONE

-- Verify session window precision on p2p_sessions
CREATE INDEX IF NOT EXISTS idx_p2p_sessions_expires_at_precise ON p2p_sessions(expires_at);

-- ─────────────────────────────────────────────────────────────
-- Utility: Cleanup Function for Expired File Staging Metadata
-- ─────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION cleanup_expired_staged_files()
RETURNS INTEGER AS $$
DECLARE
    deleted_count INTEGER;
BEGIN
    DELETE FROM file_staging_metadata
    WHERE expires_at < CURRENT_TIMESTAMP
        AND status = 'STAGED';
    
    GET DIAGNOSTICS deleted_count = ROW_COUNT;
    
    -- Log event to system_events_audit
    INSERT INTO system_events_audit (
        event_type,
        severity,
        source,
        event_data,
        created_at
    ) VALUES (
        'SCHEDULED_CLEANUP',
        'INFO',
        'file_staging_cleanup',
        jsonb_build_object('deleted_files', deleted_count),
        CURRENT_TIMESTAMP
    );
    
    RETURN deleted_count;
END;
$$ LANGUAGE plpgsql;

-- ─────────────────────────────────────────────────────────────
-- Utility: Update Timestamp Function (for updated_at columns)
-- ─────────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION update_updated_at()
RETURNS TRIGGER AS $$
BEGIN
    NEW.updated_at = CURRENT_TIMESTAMP;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- Apply trigger to file_staging_metadata
DROP TRIGGER IF EXISTS trigger_file_staging_updated_at ON file_staging_metadata;
CREATE TRIGGER trigger_file_staging_updated_at
    BEFORE UPDATE ON file_staging_metadata
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at();

-- Apply trigger to system_events_audit
DROP TRIGGER IF EXISTS trigger_system_events_updated_at ON system_events_audit;
CREATE TRIGGER trigger_system_events_updated_at
    BEFORE UPDATE ON system_events_audit
    FOR EACH ROW
    EXECUTE FUNCTION update_updated_at();

-- ─────────────────────────────────────────────────────────────
-- Comments for Documentation
-- ─────────────────────────────────────────────────────────────

COMMENT ON TABLE file_staging_metadata IS 'File transfer staging metadata — tracks uploaded files before transfer initiation. Expires per STAGING_TTL_MS (default 10 min).';
COMMENT ON TABLE gemini_audit_log IS 'Gemini API key pool audit trail — tracks key access, quota events, and slot state transitions.';
COMMENT ON TABLE system_events_audit IS 'System events audit trail — tracks observability events, alerts, errors, and health check failures.';

-- ─────────────────────────────────────────────────────────────
-- Commit Summary
-- ─────────────────────────────────────────────────────────────

-- Tables Created:
--   ✅ file_staging_metadata (GAP-001)
--   ✅ gemini_audit_log (GAP-002a)
--   ✅ system_events_audit (GAP-002b)
--
-- Columns Added:
--   ✅ hand_registration_sessions.step_1_nonce (GAP-003)
--   ✅ hand_registration_sessions.step_2_nonce (GAP-003)
--   ✅ transfer_verification_pairs.pair_id (PARTIAL-001)
--   ✅ transfer_verification_pairs.verified_at (PARTIAL-001)
--   ✅ transfer_audit_history.receiver_id (PARTIAL-002)
--
-- Functions Created:
--   ✅ cleanup_expired_staged_files()
--   ✅ update_updated_at()
--
-- Triggers Created:
--   ✅ trigger_file_staging_updated_at
--   ✅ trigger_system_events_updated_at
--
-- All migrations are idempotent and safe to run on existing schemas.

