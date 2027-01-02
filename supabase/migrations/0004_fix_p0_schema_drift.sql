-- ============================================================
-- 0004_fix_p0_schema_drift.sql
-- Fixes P0-1, P0-2, P0-3, P1-3 from end-to-end audit
-- IDEMPOTENT: all operations use IF NOT EXISTS / IF EXISTS guards
-- ============================================================

-- ─────────────────────────────────────────────────────────────
-- P0-3: Extend p2p_session_status_enum with transfer-workflow values
-- (Must run BEFORE altering encrypted_sessions.status type)
-- ─────────────────────────────────────────────────────────────
DO $$ BEGIN
  BEGIN ALTER TYPE public.p2p_session_status_enum ADD VALUE IF NOT EXISTS 'STAGED';              EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER TYPE public.p2p_session_status_enum ADD VALUE IF NOT EXISTS 'GRABBED';             EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER TYPE public.p2p_session_status_enum ADD VALUE IF NOT EXISTS 'STAGED_FOR_TRANSFER'; EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER TYPE public.p2p_session_status_enum ADD VALUE IF NOT EXISTS 'TRANSFER_IN_PROGRESS';EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER TYPE public.p2p_session_status_enum ADD VALUE IF NOT EXISTS 'TRANSFERRED';         EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER TYPE public.p2p_session_status_enum ADD VALUE IF NOT EXISTS 'PENDING_HANDSHAKE';   EXCEPTION WHEN duplicate_object THEN NULL; END;
  BEGIN ALTER TYPE public.p2p_session_status_enum ADD VALUE IF NOT EXISTS 'CANCELLED';           EXCEPTION WHEN duplicate_object THEN NULL; END;
END $$;

-- ─────────────────────────────────────────────────────────────
-- P0-2: Add missing columns to encrypted_sessions
-- ─────────────────────────────────────────────────────────────
ALTER TABLE IF EXISTS public.encrypted_sessions
  ADD COLUMN IF NOT EXISTS file_name             VARCHAR(255),
  ADD COLUMN IF NOT EXISTS file_path             VARCHAR(512),
  ADD COLUMN IF NOT EXISTS file_size_bytes       BIGINT,
  ADD COLUMN IF NOT EXISTS mime_type             VARCHAR(128),
  ADD COLUMN IF NOT EXISTS subject               TEXT,
  ADD COLUMN IF NOT EXISTS file_md5              VARCHAR(32),
  ADD COLUMN IF NOT EXISTS pin_hash              VARCHAR(64)  DEFAULT '',
  ADD COLUMN IF NOT EXISTS pin_edit_count        INTEGER      DEFAULT 0,
  ADD COLUMN IF NOT EXISTS sender_plan_tier      VARCHAR(32),
  ADD COLUMN IF NOT EXISTS pro_window_started_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pro_window_expires_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS receiver_id           VARCHAR(128),
  ADD COLUMN IF NOT EXISTS sender_verified       BOOLEAN      DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS receiver_verified     BOOLEAN      DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS transferred_at        TIMESTAMPTZ;

-- P0-3: Convert encrypted_sessions.status from enum to free-text so
-- all workflow status strings are accepted without enum violation.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name   = 'encrypted_sessions'
      AND column_name  = 'status'
      AND data_type    = 'USER-DEFINED'
  ) THEN
    ALTER TABLE public.encrypted_sessions
      ALTER COLUMN status TYPE VARCHAR(64) USING status::TEXT;
  END IF;
END $$;

-- ─────────────────────────────────────────────────────────────
-- P0-1 + P1-3: Align user_hand_biometrics with code column contract
-- Code writes to table 'hand_biometrics' but migration created 'user_hand_biometrics'.
-- Add missing columns, relax chirality NOT NULL, create view alias.
-- ─────────────────────────────────────────────────────────────

-- 1. Relax NOT NULL on chirality so view-based INSERTs without chirality succeed
ALTER TABLE IF EXISTS public.user_hand_biometrics
  ALTER COLUMN chirality DROP NOT NULL;

-- 2. Add missing columns the code writes
ALTER TABLE IF EXISTS public.user_hand_biometrics
  ADD COLUMN IF NOT EXISTS landmark_vector      TEXT,
  ADD COLUMN IF NOT EXISTS gesture_type         VARCHAR(32)  DEFAULT 'COMBINED_OPEN_FIST',
  ADD COLUMN IF NOT EXISTS biometric_cipher_key TEXT,
  ADD COLUMN IF NOT EXISTS cipher_salt          VARCHAR(128),
  ADD COLUMN IF NOT EXISTS is_active            BOOLEAN      DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS updated_at           TIMESTAMPTZ  DEFAULT NOW();

-- 3. Create updatable view so code targeting 'hand_biometrics' hits the real table
DROP VIEW IF EXISTS public.hand_biometrics;
CREATE VIEW public.hand_biometrics AS
  SELECT * FROM public.user_hand_biometrics;