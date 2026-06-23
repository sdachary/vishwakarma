-- Migration: Terraform Security Review tables
-- Apply to self-hosted PostgreSQL on OCI VM (140.245.227.176), NOT Supabase.
-- Run: psql -h 140.245.227.176 -U <user> -d <db> -f migrations/003_terraform_reviews.sql

CREATE SCHEMA IF NOT EXISTS vishwakarma;

CREATE TABLE IF NOT EXISTS vishwakarma.terraform_reviews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  file_name TEXT NOT NULL,
  file_content TEXT NOT NULL,
  analysis_result JSONB,
  issues_found INT DEFAULT 0,
  critical_count INT DEFAULT 0,
  high_count INT DEFAULT 0,
  medium_count INT DEFAULT 0,
  warning_count INT DEFAULT 0,
  cost_impact TEXT,
  estimated_savings DECIMAL(10,2),
  tags TEXT[],
  created_at TIMESTAMPTZ DEFAULT now(),
  expires_at TIMESTAMPTZ DEFAULT now() + INTERVAL '30 days'
);

CREATE TABLE IF NOT EXISTS vishwakarma.terraform_usage (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL,
  tokens_used INT DEFAULT 0,
  cost DECIMAL(10,4) DEFAULT 0,
  created_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE vishwakarma.terraform_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE vishwakarma.terraform_usage ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  CREATE POLICY "terraform_reviews_all" ON vishwakarma.terraform_reviews FOR ALL USING (true);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  CREATE POLICY "terraform_usage_all" ON vishwakarma.terraform_usage FOR ALL USING (true);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE INDEX IF NOT EXISTS idx_terraform_reviews_user_id ON vishwakarma.terraform_reviews(user_id);
CREATE INDEX IF NOT EXISTS idx_terraform_reviews_created ON vishwakarma.terraform_reviews(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_terraform_reviews_expires ON vishwakarma.terraform_reviews(expires_at);
CREATE INDEX IF NOT EXISTS idx_terraform_usage_user_id ON vishwakarma.terraform_usage(user_id);
CREATE INDEX IF NOT EXISTS idx_terraform_usage_created ON vishwakarma.terraform_usage(created_at);
