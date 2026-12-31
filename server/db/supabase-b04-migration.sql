-- B-04 Supabase PostgreSQL Migration
-- Creates required tables for Phase 2 PostgreSQL production
-- Run in Supabase SQL Editor: https://app.supabase.com/project/[PROJECT]/sql/new

-- Table: gemini_key_pool_slots
-- Purpose: Encrypted API key vault for Gemini API rate-limiting across pods
-- Dependencies: None (standalone)
CREATE TABLE IF NOT EXISTS gemini_key_pool_slots (
  slot_index INT PRIMARY KEY,
  label VARCHAR(100) NOT NULL,
  key_mask VARCHAR(32) NOT NULL,
  fingerprint VARCHAR(16) NULL,
  ciphertext TEXT NOT NULL,
  iv VARCHAR(32) NOT NULL,
  auth_tag VARCHAR(32) NOT NULL,
  state VARCHAR(24) NOT NULL DEFAULT 'ACTIVE',
  cooldown_until BIGINT NULL,
  requests_count INT NOT NULL DEFAULT 0,
  last_error_code VARCHAR(48) NULL,
  source VARCHAR(24) NOT NULL DEFAULT 'postgres-vault',
  updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

-- Index for state/cooldown queries
CREATE INDEX IF NOT EXISTS idx_gemini_state_cooldown 
  ON gemini_key_pool_slots(state, cooldown_until);

-- Index for cleanup queries
CREATE INDEX IF NOT EXISTS idx_gemini_updated_at 
  ON gemini_key_pool_slots(updated_at);

-- Confirm migration
SELECT 'B-04 Supabase migration complete' AS status,
       COUNT(*) AS gemini_key_pool_slots_count
FROM gemini_key_pool_slots;
