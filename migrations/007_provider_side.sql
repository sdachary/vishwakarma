-- Migration 007: the provider side of the one app (KAN-183).
--
-- Context: karma is unified into vishwakarma — ONE app, one repo, one
-- Cloudflare deployment, one database. The consumer side is `clients` +
-- `orders` + `provisions`; this migration adds the provider side to the SAME
-- `vishwakarma` schema of the SAME `postgres` database. There is no second app
-- and no second database.
--
-- There is no karma data to migrate: karma was never deployed (codebase only,
-- no database was ever connected), so every table below starts empty.
--
-- Model (same as 005_close_anon_access.sql / 006_auth_sessions.sql):
-- RLS enabled + NO policies (default deny), service_role granted full access
-- (bypasses RLS), anon revoked. The worker is the only DB client; every app
-- path scopes by client_id / provider_id in code.
--
-- The money is integer paise (bigint). Karma's `earnings` stored `amount`,
-- `commission` and `net_amount` as Float; that is not carried over. The
-- provider's share (80%) is a SETTING held in chitragupta's
-- `workspace_members.default_commission_rate`, not a constant here — the
-- constraint below only says the split must add up exactly.
--
-- The queue is a table, not Redis. The claim is a single statement:
--
--   update vishwakarma.jobs
--      set status = 'assigned', assigned_resource_id = $1, attempts = attempts + 1
--    where id = (select id from vishwakarma.jobs
--                 where status = 'pending' order by created_at
--                 for update skip locked limit 1)
--   returning *;
--
-- The provider's identity is a `clients` row (the one identity); the provider
-- role is the row below. `resources.owner_client_id` from the plan is
-- `providers.client_id` — one hop, no denormalisation, and the settlement and
-- withdrawal rows need the provider id anyway.

-- ── providers: the provider profile (the provider role of the one identity) ──
CREATE TABLE IF NOT EXISTS vishwakarma.providers (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  client_id    uuid NOT NULL UNIQUE REFERENCES vishwakarma.clients(id) ON DELETE CASCADE,
  display_name text NOT NULL,
  upi_id       text,
  kyc_state    text NOT NULL DEFAULT 'not_started',
  status       text NOT NULL DEFAULT 'active',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT providers_kyc_state_known CHECK (kyc_state IN ('not_started','pending','verified','rejected')),
  CONSTRAINT providers_status_known    CHECK (status IN ('active','suspended'))
);

-- ── resources: a provider's listed capacity (replaces karma `nodes`) ─────────
CREATE TABLE IF NOT EXISTS vishwakarma.resources (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id   uuid NOT NULL REFERENCES vishwakarma.providers(id) ON DELETE CASCADE,
  kind          text NOT NULL,
  specs         jsonb NOT NULL DEFAULT '{}'::jsonb,
  status        text NOT NULL DEFAULT 'active',
  trust_score   numeric(5,2) NOT NULL DEFAULT 0,
  success_count integer NOT NULL DEFAULT 0,
  failure_count integer NOT NULL DEFAULT 0,
  key_hash      text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT resources_kind_known   CHECK (kind IN ('compute','storage','bandwidth')),
  CONSTRAINT resources_status_known CHECK (status IN ('active','paused','draining','disabled')),
  CONSTRAINT resources_counts_nonneg CHECK (success_count >= 0 AND failure_count >= 0)
);

-- ── resource_heartbeats: the liveness history (replaces karma's last_heartbeat) ──
CREATE TABLE IF NOT EXISTS vishwakarma.resource_heartbeats (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  resource_id uuid NOT NULL REFERENCES vishwakarma.resources(id) ON DELETE CASCADE,
  cpu_pct     numeric(5,2),
  mem_pct     numeric(5,2),
  metadata    jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT resource_heartbeats_cpu_range CHECK (cpu_pct IS NULL OR (cpu_pct >= 0 AND cpu_pct <= 100)),
  CONSTRAINT resource_heartbeats_mem_range CHECK (mem_pct IS NULL OR (mem_pct >= 0 AND mem_pct <= 100))
);

-- ── jobs: the work (replaces karma `tasks`) ────────────────────────────────
CREATE TABLE IF NOT EXISTS vishwakarma.jobs (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind                 text NOT NULL,
  payload              jsonb NOT NULL DEFAULT '{}'::jsonb,
  status               text NOT NULL DEFAULT 'pending',
  assigned_resource_id uuid REFERENCES vishwakarma.resources(id) ON DELETE SET NULL,
  attempts             integer NOT NULL DEFAULT 0,
  result               jsonb,
  error                text,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT jobs_status_known CHECK (status IN ('pending','assigned','running','completed','failed','cancelled')),
  CONSTRAINT jobs_attempts_nonneg CHECK (attempts >= 0)
);

-- ── settlements: the earning event (replaces karma `earnings`) ─────────────
CREATE TABLE IF NOT EXISTS vishwakarma.settlements (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id      uuid NOT NULL REFERENCES vishwakarma.providers(id) ON DELETE CASCADE,
  job_id           uuid REFERENCES vishwakarma.jobs(id) ON DELETE SET NULL,
  gross_paise      bigint NOT NULL,
  commission_paise bigint NOT NULL,
  net_paise        bigint NOT NULL,
  currency         text NOT NULL DEFAULT 'INR',
  ledger_txn_id    text,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT settlements_nonneg CHECK (gross_paise >= 0 AND commission_paise >= 0 AND net_paise >= 0),
  CONSTRAINT settlements_splits_exactly CHECK (gross_paise = commission_paise + net_paise)
);

-- ── withdrawals: the payout requests (replaces karma's payout path) ────────
CREATE TABLE IF NOT EXISTS vishwakarma.withdrawals (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id   uuid NOT NULL REFERENCES vishwakarma.providers(id) ON DELETE CASCADE,
  amount_paise  bigint NOT NULL,
  upi_id        text NOT NULL,
  status        text NOT NULL DEFAULT 'requested',
  ledger_txn_id text,
  requested_at  timestamptz NOT NULL DEFAULT now(),
  paid_at       timestamptz,
  CONSTRAINT withdrawals_amount_positive CHECK (amount_paise > 0),
  CONSTRAINT withdrawals_status_known CHECK (status IN ('requested','processing','paid','rejected'))
);

-- ── indexes ────────────────────────────────────────────────────────────────
-- providers.client_id is UNIQUE, so it already has a unique index.
CREATE INDEX IF NOT EXISTS idx_resources_provider ON vishwakarma.resources(provider_id);
CREATE INDEX IF NOT EXISTS idx_resources_status   ON vishwakarma.resources(status);
CREATE INDEX IF NOT EXISTS idx_resource_heartbeats_resource
  ON vishwakarma.resource_heartbeats(resource_id, created_at DESC);
-- The claim query scans the pending queue only.
CREATE INDEX IF NOT EXISTS idx_jobs_claim ON vishwakarma.jobs (created_at) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_jobs_resource ON vishwakarma.jobs(assigned_resource_id);
CREATE INDEX IF NOT EXISTS idx_settlements_provider
  ON vishwakarma.settlements(provider_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_withdrawals_provider
  ON vishwakarma.withdrawals(provider_id, requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_withdrawals_status ON vishwakarma.withdrawals(status);

-- ── RLS: default deny. service_role only. The worker is the only DB client. ─
ALTER TABLE vishwakarma.providers          ENABLE ROW LEVEL SECURITY;
ALTER TABLE vishwakarma.resources          ENABLE ROW LEVEL SECURITY;
ALTER TABLE vishwakarma.resource_heartbeats ENABLE ROW LEVEL SECURITY;
ALTER TABLE vishwakarma.jobs                ENABLE ROW LEVEL SECURITY;
ALTER TABLE vishwakarma.settlements         ENABLE ROW LEVEL SECURITY;
ALTER TABLE vishwakarma.withdrawals         ENABLE ROW LEVEL SECURITY;

REVOKE ALL PRIVILEGES ON vishwakarma.providers          FROM anon;
REVOKE ALL PRIVILEGES ON vishwakarma.resources          FROM anon;
REVOKE ALL PRIVILEGES ON vishwakarma.resource_heartbeats FROM anon;
REVOKE ALL PRIVILEGES ON vishwakarma.jobs                FROM anon;
REVOKE ALL PRIVILEGES ON vishwakarma.settlements         FROM anon;
REVOKE ALL PRIVILEGES ON vishwakarma.withdrawals         FROM anon;

GRANT ALL PRIVILEGES ON vishwakarma.providers          TO service_role;
GRANT ALL PRIVILEGES ON vishwakarma.resources          TO service_role;
GRANT ALL PRIVILEGES ON vishwakarma.resource_heartbeats TO service_role;
GRANT ALL PRIVILEGES ON vishwakarma.jobs                TO service_role;
GRANT ALL PRIVILEGES ON vishwakarma.settlements         TO service_role;
GRANT ALL PRIVILEGES ON vishwakarma.withdrawals         TO service_role;

-- PostgREST caches its schema, so a new table is invisible until the cache is
-- reloaded. Without this, /rest/v1/providers answered 404 PGRST205 right after
-- this migration ran on the live instance (the same trap as 006).
NOTIFY pgrst, 'reload schema';
NOTIFY pgrst, 'reload config';
