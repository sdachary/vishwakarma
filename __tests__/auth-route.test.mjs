// KAN-182 — the auth routes as the worker serves them, not as the module alone.
//
// The auth module has its own tests; this file covers the wiring around it:
// the credential routes are rate limited per IP, and the session read is not
// (a portal that reloads must not lock its own user out).
import assert from 'node:assert'
import { afterEach, beforeEach, describe, it } from 'node:test'
import worker from '../pages/_worker.js'
import { TEST_JWT_SECRET } from './local-auth-helper.mjs'

// The Workers KV knows four types — text, json, arrayBuffer and stream — and
// throws for anything else. The mock has to be that exact, or a rate limiter
// that reads a type the real KV does not have reports green here and 500s in
// production.
function kv() {
  const store = new Map()
  return {
    async get(key, type) {
      if (!store.has(key)) return null
      const raw = store.get(key)
      if (type && !['text', 'json', 'arrayBuffer', 'stream'].includes(type)) {
        throw new TypeError('Unknown response type. Possible types are "text", "arrayBuffer", "json", and "stream".')
      }
      if (type === 'json') return JSON.parse(raw)
      return raw
    },
    async put(key, value) { store.set(key, value) },
    entries: () => Object.fromEntries(store),
  }
}

const ENV = () => ({
  RESOURCES: kv(),
  JWT_SECRET: TEST_JWT_SECRET,
  SUPABASE_URL: 'https://api.example.test/rest/v1',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-test',
  APP_URL: 'https://vishwakarma.test',
})

let realFetch
beforeEach(() => { realFetch = globalThis.fetch })
afterEach(() => { globalThis.fetch = realFetch })

// An empty clients table: every sign-in is a wrong password, which is a 401.
globalThis.fetch = async (url) => {
  const href = String(url)
  if (href.includes('/rest/v1/clients') || href.includes('/rest/v1/sessions')) {
    return new Response('[]', { headers: { 'content-type': 'application/json' } })
  }
  return new Response('{"error":"not stubbed"}', { status: 500, headers: { 'content-type': 'application/json' } })
}

const signIn = (env) => worker.fetch(new Request('https://vishwakarma.test/api/auth/sign-in', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ email: 'probe@example.com', password: 'Pr0be-Pass-123!' }),
}), env)

const readSession = (env) => worker.fetch(new Request('https://vishwakarma.test/api/auth/session', {
  headers: { Cookie: '__Host-vishwakarma-session=nothing' },
}), env)

describe('the auth routes are rate limited', () => {
  it('answers 401 while the budget lasts, then 429 — never 500', async () => {
    const env = ENV()
    const statuses = []
    for (let i = 0; i < 22; i++) statuses.push((await signIn(env)).status)

    assert.ok(!statuses.includes(500), `no request may 500 — got ${statuses.join(',')}`)
    assert.strictEqual(statuses.filter((s) => s === 401).length, 20, 'the budget is 20 sign-ins a minute')
    assert.ok(statuses.slice(20).every((s) => s === 429), `the rest are 429 — got ${statuses.join(',')}`)
  })

  it('leaves the session read alone', async () => {
    const env = ENV()
    const statuses = []
    for (let i = 0; i < 25; i++) statuses.push((await readSession(env)).status)

    assert.ok(statuses.every((s) => s === 200), `a portal reload must not lock itself out — got ${statuses.join(',')}`)
  })
})
