-- Vishwakarma: OCI Key Encryption Migration (DPDP Act 2023)
-- Phase 24A: Encrypt existing OCI private keys at rest
-- 
-- Prerequisites: 
--   1. Generate a 32-byte key: openssl rand -base64 32
--   2. Set ENCRYPTION_KEY in Cloudflare Worker secrets
--   3. Re-provision clients after migration to re-encrypt keys
--
-- Note: OCI keys are stored in Cloudflare KV, not Supabase.
-- This migration creates the encryption tracking infrastructure.
-- The actual encryption is done at the Worker level using Web Crypto API (AES-256-GCM).

-- Enable pgcrypto extension
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Encryption key tracking table
CREATE TABLE IF NOT EXISTS vishwakarma.encryption_key_store (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  key_hash TEXT NOT NULL,
  rotated_at TIMESTAMPTZ DEFAULT NOW(),
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_encryption_key_store_client ON vishwakarma.encryption_key_store(client_id);
CREATE INDEX IF NOT EXISTS idx_encryption_key_store_active ON vishwakarma.encryption_key_store(client_id, key_version);

-- Force key rotation for all existing clients
-- After deploying encryption: admin should run this to mark all existing keys as needing rotation
COMMENT ON TABLE vishwakarma.encryption_key_store IS 'Tracks encryption key versions per client for OCI key encryption (AES-256-GCM)';

-- Migration tracking
CREATE TABLE IF NOT EXISTS vishwakarma.encryption_migration_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('encrypted', 'rotated', 'backfilled', 'failed')),
  details JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_encryption_migration_log_client ON vishwakarma.encryption_migration_log(client_id);

-- RPC: Log encryption event
CREATE OR REPLACE FUNCTION vishwakarma.log_encryption_event(
  p_client_id TEXT,
  p_action TEXT,
  p_details JSONB DEFAULT '{}'
) RETURNS UUID AS $$
DECLARE
  v_id UUID;
BEGIN
  INSERT INTO vishwakarma.encryption_migration_log (client_id, action, details)
  VALUES (p_client_id, p_action, p_details)
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- RPC: Register encryption key
CREATE OR REPLACE FUNCTION vishwakarma.register_encryption_key(
  p_client_id TEXT,
  p_key_hash TEXT
) RETURNS UUID AS $$
DECLARE
  v_id UUID;
BEGIN
  UPDATE vishwakarma.encryption_key_store 
  SET expires_at = NOW() 
  WHERE client_id = p_client_id AND expires_at IS NULL;
  
  INSERT INTO vishwakarma.encryption_key_store (client_id, key_version, key_hash)
  VALUES (
    p_client_id,
    COALESCE((SELECT MAX(key_version) + 1 FROM vishwakarma.encryption_key_store WHERE client_id = p_client_id), 1),
    p_key_hash
  )
  RETURNING id INTO v_id;
  
  RETURN v_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- RPC: Check if client needs key rotation
CREATE OR REPLACE FUNCTION vishwakarma.needs_key_rotation(
  p_client_id TEXT,
  p_max_age_days INT DEFAULT 90
) RETURNS BOOLEAN AS $$
DECLARE
  v_rotated_at TIMESTAMPTZ;
BEGIN
  SELECT rotated_at INTO v_rotated_at
  FROM vishwakarma.encryption_key_store
  WHERE client_id = p_client_id AND expires_at IS NULL
  ORDER BY key_version DESC
  LIMIT 1;
  
  RETURN v_rotated_at IS NULL OR v_rotated_at < NOW() - (p_max_age_days || ' days')::INTERVAL;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;
