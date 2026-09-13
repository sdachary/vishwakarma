-- Migration 005: Close direct PostgREST access — worker is the only DB client.
-- Applied live 2026-09-13.
--
-- Context: vishwakarma's _worker.js talks to PostgREST exclusively with the
-- service-role key (RLS-bypassing); every app path scopes by user_id/client_id
-- in code. The legacy permissive policies (FOR ALL USING(true), from 003/004's
-- original clones) plus full anon grants meant anyone holding the public anon
-- key could read/write all vishwakarma data DIRECTLY (bypassing the worker).
-- 004's auth.uid() policies cannot apply: the GoTrue auth schema was dropped
-- 2026-08-20, so auth.uid() no longer exists.
--
-- Model (same as chitragupta/sadhan): RLS enabled + NO policies (default deny),
-- service_role granted full access (bypasses RLS), anon revoked entirely.

DROP POLICY IF EXISTS "clients_all" ON vishwakarma.clients;
DROP POLICY IF EXISTS "consent_records_all" ON vishwakarma.consent_records;
DROP POLICY IF EXISTS "consent_versions_all" ON vishwakarma.consent_versions;
DROP POLICY IF EXISTS "deletion_requests_all" ON vishwakarma.deletion_requests;
DROP POLICY IF EXISTS "grievances_all" ON vishwakarma.grievances;
DROP POLICY IF EXISTS "pii_audit_log_all" ON vishwakarma.pii_audit_log;
DROP POLICY IF EXISTS "provisions_all" ON vishwakarma.provisions;
DROP POLICY IF EXISTS "terraform_reviews_all" ON vishwakarma.terraform_reviews;
DROP POLICY IF EXISTS "terraform_usage_all" ON vishwakarma.terraform_usage;
DROP POLICY IF EXISTS "usage_all" ON vishwakarma.usage;

REVOKE ALL PRIVILEGES ON ALL TABLES IN SCHEMA vishwakarma FROM anon;
REVOKE USAGE ON SCHEMA vishwakarma FROM anon;
REVOKE ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA vishwakarma FROM anon;
REVOKE ALL PRIVILEGES ON ALL FUNCTIONS IN SCHEMA vishwakarma FROM anon;

GRANT USAGE ON SCHEMA vishwakarma TO service_role;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA vishwakarma TO service_role;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA vishwakarma TO service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA vishwakarma TO service_role;