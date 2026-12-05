-- Migration: Fix RLS policies — replace FOR ALL USING (true) with user-scoped policies
-- All 10 tables were previously open to any authenticated user.
--
-- P3 (2026-12-05, KAN-183): the whole chain now has to apply from an empty
-- database. These policies call auth.uid() / auth.role(), which lived in the
-- GoTrue `auth` schema — dropped 2026-08-20 (see 005_close_anon_access.sql).
-- On a fresh database the CREATE POLICY statements failed with
-- `schema "auth" does not exist`. They are also dropped again by 005, which
-- replaces the whole policy model with default-deny. So the block is guarded:
-- it runs only where the `auth` schema still exists (the behaviour it was
-- written for) and is a no-op everywhere else.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'auth') THEN
    -- 1. clients — own profile only
    DROP POLICY IF EXISTS "clients_all" ON vishwakarma.clients;
    CREATE POLICY "clients_self" ON vishwakarma.clients
        FOR ALL USING (id = auth.uid());

    -- 2. provisions — own provisions only
    DROP POLICY IF EXISTS "provisions_all" ON vishwakarma.provisions;
    CREATE POLICY "provisions_self" ON vishwakarma.provisions
        FOR ALL USING (client_id = auth.uid());

    -- 3. usage — own usage only
    DROP POLICY IF EXISTS "usage_all" ON vishwakarma.usage;
    CREATE POLICY "usage_self" ON vishwakarma.usage
        FOR ALL USING (client_id = auth.uid());

    -- 4. consent_versions — public read, admin write
    DROP POLICY IF EXISTS "consent_versions_all" ON vishwakarma.consent_versions;
    CREATE POLICY "consent_versions_read" ON vishwakarma.consent_versions
        FOR SELECT USING (true);
    CREATE POLICY "consent_versions_admin" ON vishwakarma.consent_versions
        FOR ALL USING (auth.role() = 'service_role');
    -- Note: consent_versions is reference data; all authenticated users can read,
    -- but only service_role (admin backend) can write.

    -- 5. consent_records — own records only
    DROP POLICY IF EXISTS "consent_records_all" ON vishwakarma.consent_records;
    CREATE POLICY "consent_records_self" ON vishwakarma.consent_records
        FOR ALL USING (user_id = auth.uid());

    -- 6. deletion_requests — own requests only
    DROP POLICY IF EXISTS "deletion_requests_all" ON vishwakarma.deletion_requests;
    CREATE POLICY "deletion_requests_self" ON vishwakarma.deletion_requests
        FOR ALL USING (user_id = auth.uid());

    -- 7. grievances — own grievances, or open anonymous grievances (admin access via service_role)
    DROP POLICY IF EXISTS "grievances_all" ON vishwakarma.grievances;
    CREATE POLICY "grievances_self" ON vishwakarma.grievances
        FOR ALL USING (
            user_id = auth.uid()
            OR (user_id IS NULL AND auth.role() = 'service_role')
        );

    -- 8. pii_audit_log — own audit entries; service_role for admin
    DROP POLICY IF EXISTS "pii_audit_log_all" ON vishwakarma.pii_audit_log;
    CREATE POLICY "pii_audit_log_self" ON vishwakarma.pii_audit_log
        FOR SELECT USING (
            user_id = auth.uid()
            OR auth.role() = 'service_role'
        );
    CREATE POLICY "pii_audit_log_admin" ON vishwakarma.pii_audit_log
        FOR INSERT USING (auth.role() = 'service_role');

    -- 9. terraform_reviews — own reviews only
    DROP POLICY IF EXISTS "terraform_reviews_all" ON vishwakarma.terraform_reviews;
    CREATE POLICY "terraform_reviews_self" ON vishwakarma.terraform_reviews
        FOR ALL USING (user_id = auth.uid());

    -- 10. terraform_usage — own usage only
    DROP POLICY IF EXISTS "terraform_usage_all" ON vishwakarma.terraform_usage;
    CREATE POLICY "terraform_usage_self" ON vishwakarma.terraform_usage
        FOR ALL USING (user_id = auth.uid());
  END IF;
END $$;
