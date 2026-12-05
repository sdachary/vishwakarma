-- Migration 006: worker-native auth sessions (KAN-182).
-- Context: the worker-native auth rewrite (a266411) shipped without the schema it
-- writes. clients.password_hash already existed; sessions, magic_links and the
-- two verification columns did not. Every write failed and the errors were
-- swallowed, so sign-up answered 200 with a dead cookie.
--
-- Model (same as 005_close_anon_access.sql): RLS enabled + NO policies
-- (default deny), service_role granted full access (bypasses RLS), anon revoked.
-- The worker is the only DB client.

CREATE TABLE IF NOT EXISTS vishwakarma.sessions (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id    uuid NOT NULL REFERENCES vishwakarma.clients(id) ON DELETE CASCADE,
  token_hash   text NOT NULL UNIQUE,
  created_at   timestamptz DEFAULT now(),
  expires_at   timestamptz NOT NULL,
  last_seen_at timestamptz
);

CREATE TABLE IF NOT EXISTS vishwakarma.magic_links (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email      text NOT NULL,
  purpose    text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz DEFAULT now(),
  expires_at timestamptz NOT NULL,
  used_at    timestamptz
);

-- The password hash lives in clients.password_hash (one self-describing
-- pbkdf2$<iterations>$<salt>$<hash> string). No client_credentials table.
ALTER TABLE vishwakarma.clients ADD COLUMN IF NOT EXISTS email_verified    boolean NOT NULL DEFAULT false;
ALTER TABLE vishwakarma.clients ADD COLUMN IF NOT EXISTS email_verified_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_sessions_client_id ON vishwakarma.sessions(client_id);
CREATE INDEX IF NOT EXISTS idx_magic_links_email  ON vishwakarma.magic_links(email);

-- RLS: default deny. service_role only.
ALTER TABLE vishwakarma.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE vishwakarma.magic_links ENABLE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES ON vishwakarma.sessions FROM anon;
REVOKE ALL PRIVILEGES ON vishwakarma.magic_links FROM anon;

GRANT ALL PRIVILEGES ON vishwakarma.sessions TO service_role;
GRANT ALL PRIVILEGES ON vishwakarma.magic_links TO service_role;

-- PostgREST caches its schema, so a new table is invisible until the cache is
-- reloaded. Without this, /rest/v1/sessions answered 404 PGRST205 right after
-- this migration ran on the live instance.
NOTIFY pgrst, 'reload schema';
NOTIFY pgrst, 'reload config';
