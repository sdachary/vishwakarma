-- Migration: DPDP Compliance tables for vishwakarma

-- Consent versions (tracks which consent version a user agreed to)
CREATE TABLE IF NOT EXISTS vishwakarma.consent_versions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    version INTEGER NOT NULL UNIQUE,
    title TEXT NOT NULL,
    summary TEXT NOT NULL,
    published_at TIMESTAMPTZ DEFAULT NOW(),
    effective_from TIMESTAMPTZ NOT NULL,
    superseded_at TIMESTAMPTZ
);

-- Consent records (per-user, per-feature consent grants)
CREATE TABLE IF NOT EXISTS vishwakarma.consent_records (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    feature TEXT NOT NULL CHECK (feature IN ('credential_storage', 'provisioning', 'email_updates', 'marketing')),
    granted BOOLEAN NOT NULL,
    consent_version_id UUID REFERENCES vishwakarma.consent_versions(id),
    ip_address TEXT,
    user_agent TEXT,
    granted_at TIMESTAMPTZ DEFAULT NOW(),
    revoked_at TIMESTAMPTZ,
    metadata JSONB DEFAULT '{}',
    UNIQUE (user_id, feature, granted_at)
);

-- Deletion requests (right to erasure with 48h cooling-off)
CREATE TABLE IF NOT EXISTS vishwakarma.deletion_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'exporting', 'exported', 'deleting', 'deleted', 'cancelled', 'failed')),
    cancel_token TEXT NOT NULL DEFAULT encode(gen_random_bytes(32), 'hex'),
    export_data BOOLEAN DEFAULT true,
    requested_at TIMESTAMPTZ DEFAULT NOW(),
    scheduled_for TIMESTAMPTZ NOT NULL,
    deleted_at TIMESTAMPTZ,
    metadata JSONB DEFAULT '{}'
);

-- Grievances (DPDPA Section 13 complaints)
CREATE TABLE IF NOT EXISTS vishwakarma.grievances (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID,
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT,
    type TEXT NOT NULL CHECK (type IN ('access', 'correction', 'erasure', 'consent', 'breach', 'marketing', 'other')),
    description TEXT NOT NULL,
    reference_number TEXT NOT NULL UNIQUE DEFAULT ('GRV-' || encode(gen_random_bytes(4), 'hex')),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'under_review', 'resolved', 'closed', 'rejected')),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    resolved_at TIMESTAMPTZ,
    resolution_notes TEXT
);

-- PII audit log (all PII-related access/modifications)
CREATE TABLE IF NOT EXISTS vishwakarma.pii_audit_log (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    ip_address TEXT,
    user_agent TEXT,
    metadata JSONB DEFAULT '{}',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Enable RLS
ALTER TABLE vishwakarma.consent_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE vishwakarma.consent_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE vishwakarma.deletion_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE vishwakarma.grievances ENABLE ROW LEVEL SECURITY;
ALTER TABLE vishwakarma.pii_audit_log ENABLE ROW LEVEL SECURITY;

-- RLS Policies
DO $$
BEGIN
    CREATE POLICY "consent_versions_all" ON vishwakarma.consent_versions FOR ALL USING (true);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
    CREATE POLICY "consent_records_all" ON vishwakarma.consent_records FOR ALL USING (true);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
    CREATE POLICY "deletion_requests_all" ON vishwakarma.deletion_requests FOR ALL USING (true);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
    CREATE POLICY "grievances_all" ON vishwakarma.grievances FOR ALL USING (true);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
    CREATE POLICY "pii_audit_log_all" ON vishwakarma.pii_audit_log FOR ALL USING (true);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Indexes
CREATE INDEX IF NOT EXISTS idx_consent_records_user_id ON vishwakarma.consent_records(user_id);
CREATE INDEX IF NOT EXISTS idx_consent_records_feature ON vishwakarma.consent_records(feature);
CREATE INDEX IF NOT EXISTS idx_deletion_requests_user_id ON vishwakarma.deletion_requests(user_id);
CREATE INDEX IF NOT EXISTS idx_deletion_requests_status ON vishwakarma.deletion_requests(status);
CREATE INDEX IF NOT EXISTS idx_deletion_requests_cancel_token ON vishwakarma.deletion_requests(cancel_token);
CREATE INDEX IF NOT EXISTS idx_grievances_user_id ON vishwakarma.grievances(user_id);
CREATE INDEX IF NOT EXISTS idx_grievances_reference_number ON vishwakarma.grievances(reference_number);
CREATE INDEX IF NOT EXISTS idx_grievances_status ON vishwakarma.grievances(status);
CREATE INDEX IF NOT EXISTS idx_pii_audit_log_user_id ON vishwakarma.pii_audit_log(user_id);
CREATE INDEX IF NOT EXISTS idx_pii_audit_log_created_at ON vishwakarma.pii_audit_log(created_at);
CREATE INDEX IF NOT EXISTS idx_pii_audit_log_action ON vishwakarma.pii_audit_log(action);

-- Seed consent version
INSERT INTO vishwakarma.consent_versions (version, title, summary, effective_from)
VALUES (1, 'DPDP Consent v1 (June 2026)', 'Storage of OCI credentials and provisioning data per DPDP Act 2023', NOW())
ON CONFLICT (version) DO NOTHING;
