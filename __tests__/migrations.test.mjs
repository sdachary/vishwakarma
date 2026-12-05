// KAN-183 — the provider side of the one app.
//
// One app, one repo, one deployment, one database: the provider role lives in
// the same `vishwakarma` schema as the consumer role, so the six tables below
// sit beside `clients`, `orders` and `provisions`.
//
// These tests pin the parts that are easy to break silently: the six tables
// exist, the default-deny model holds (RLS on, no policies, anon revoked,
// service_role granted), the money stays in integer paise and the split adds
// up exactly, the whole chain applies from an empty database (pgcrypto, and
// the `auth` guard on 004), and PostgREST's schema cache is reloaded.
import assert from 'node:assert'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const migration = (name) => readFileSync(join(ROOT, 'migrations', name), 'utf8')

const PROVIDER_TABLES = [
  'providers',
  'resources',
  'resource_heartbeats',
  'jobs',
  'settlements',
  'withdrawals',
]

describe('migration 007 — the provider side', () => {
  const sql = migration('007_provider_side.sql')

  it('creates the six tables in the vishwakarma schema', () => {
    for (const table of PROVIDER_TABLES) {
      assert.match(
        sql,
        new RegExp(`CREATE TABLE IF NOT EXISTS vishwakarma\\.${table}\\b`),
        `${table} is created`,
      )
    }
  })

  it('is default deny: RLS on, no policies, anon revoked, service_role granted', () => {
    for (const table of PROVIDER_TABLES) {
      assert.match(
        sql,
        new RegExp(`ALTER TABLE vishwakarma\\.${table}\\s+ENABLE ROW LEVEL SECURITY`),
        `${table} has RLS enabled`,
      )
      assert.match(
        sql,
        new RegExp(`REVOKE ALL PRIVILEGES ON vishwakarma\\.${table}\\s+FROM anon`),
        `${table} is revoked from anon`,
      )
      assert.match(
        sql,
        new RegExp(`GRANT ALL PRIVILEGES ON vishwakarma\\.${table}\\s+TO service_role`),
        `${table} is granted to service_role`,
      )
    }
    assert.doesNotMatch(sql, /CREATE POLICY/i, 'no policy — RLS must default to deny')
  })

  it('keeps the money in integer paise and the split exact', () => {
    assert.match(sql, /gross_paise\s+bigint NOT NULL/)
    assert.match(sql, /commission_paise\s+bigint NOT NULL/)
    assert.match(sql, /net_paise\s+bigint NOT NULL/)
    assert.match(sql, /amount_paise\s+bigint NOT NULL/)
    assert.match(
      sql,
      /CHECK \(gross_paise = commission_paise \+ net_paise\)/,
      'the settlement split must add up exactly',
    )
    assert.doesNotMatch(sql, /_paise\s+(float|double precision|real)/i, 'no float money')
  })

  it('links the provider role to the one identity', () => {
    assert.match(
      sql,
      /client_id\s+uuid NOT NULL UNIQUE REFERENCES vishwakarma\.clients\(id\)/,
      'providers.client_id points at the one clients table',
    )
  })

  it('reloads the PostgREST schema cache', () => {
    assert.match(sql, /NOTIFY pgrst, 'reload schema'/)
  })
})

describe('the chain applies from an empty database', () => {
  it('001 installs pgcrypto, which 002 needs for gen_random_bytes', () => {
    assert.match(migration('001_clients_auth.sql'), /CREATE EXTENSION IF NOT EXISTS pgcrypto/)
  })

  it('004 only creates its policies where the dropped auth schema still exists', () => {
    const sql = migration('004_fix_rls_policies.sql')
    const guard = sql.indexOf(
      "IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'auth') THEN",
    )
    assert.ok(guard > -1, 'the auth guard is there')
    const firstPolicy = sql.indexOf('CREATE POLICY', guard)
    assert.ok(firstPolicy > guard, 'the policy statements must sit inside the guard')
    assert.ok(
      sql.indexOf('END IF;') > sql.lastIndexOf('CREATE POLICY'),
      'the guard closes after the policies',
    )
  })
})
