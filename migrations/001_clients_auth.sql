-- Migration: Add Supabase Auth + Client Management for vishwakarma

-- pgcrypto: 002_dpdp_compliance.sql uses gen_random_bytes() for the
-- deletion-request tokens. The live database already has the extension, so
-- this line is a no-op there; it is here because the chain has to apply from
-- an empty database too (P3, KAN-183), where it failed with
-- `function gen_random_bytes(integer) does not exist`.
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Create schema if not exists
CREATE SCHEMA IF NOT EXISTS vishwakarma;

-- Clients table
CREATE TABLE IF NOT EXISTS vishwakarma.clients (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    email TEXT NOT NULL UNIQUE,
    name TEXT,
    password_hash TEXT NOT NULL,
    company_name TEXT,
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Provisions tracking
CREATE TABLE IF NOT EXISTS vishwakarma.provisions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID REFERENCES vishwakarma.clients(id) ON DELETE CASCADE NOT NULL,
    stack_type TEXT NOT NULL,
    vm_ip INET,
    status TEXT DEFAULT 'pending',
    config JSONB DEFAULT '{}',
    created_at TIMESTAMPTZ DEFAULT NOW(),
    updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Usage tracking
CREATE TABLE IF NOT EXISTS vishwakarma.usage (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id UUID REFERENCES vishwakarma.clients(id) ON DELETE CASCADE NOT NULL,
    resource_type TEXT NOT NULL,
    amount NUMERIC DEFAULT 0,
    period_start DATE NOT NULL,
    period_end DATE NOT NULL,
    details JSONB DEFAULT '{}',
    created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Enable RLS
ALTER TABLE vishwakarma.clients ENABLE ROW LEVEL SECURITY;
ALTER TABLE vishwakarma.provisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE vishwakarma.usage ENABLE ROW LEVEL SECURITY;

-- RLS Policies
DO $$
BEGIN
    CREATE POLICY "clients_all" ON vishwakarma.clients FOR ALL USING (true);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
    CREATE POLICY "provisions_all" ON vishwakarma.provisions FOR ALL USING (true);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
    CREATE POLICY "usage_all" ON vishwakarma.usage FOR ALL USING (true);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- Indexes
CREATE INDEX IF NOT EXISTS idx_provisions_client_id ON vishwakarma.provisions(client_id);
CREATE INDEX IF NOT EXISTS idx_usage_client_id ON vishwakarma.usage(client_id);
CREATE INDEX IF NOT EXISTS idx_usage_period ON vishwakarma.usage(period_start, period_end);