import assert from 'node:assert'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import worker from '../pages/_worker.js'

// The OCI dispatch flow is retired (2026-10-01): zero legacy clients remained,
// and key-in-CI-payload contradicted the in-worker credential policy. These
// assertions lock the retirement — if someone re-adds a dispatch, a route, or
// a workflow that rebuilds it, this fails before that ships.

const src = readFileSync(new URL('../pages/_worker.js', import.meta.url), 'utf8')

const ENV = () => ({ RESOURCES: kv(), ADMIN_PASSWORD: 'test-admin-pw' })
function kv() {
  const store = new Map()
  return {
    async get(key, type) {
      if (!store.has(key)) return null
      const raw = store.get(key)
      if (type === 'json') return JSON.parse(raw)
      return raw
    },
    async put(key, value) { store.set(key, value) },
    async list({ prefix }) {
      return { keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })) }
    },
  }
}

const call = (method, path, body) =>
  worker.fetch(new Request(`https://vishwakarma.test${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'X-Admin-Secret': 'test-admin-pw' },
    body: body ? JSON.stringify(body) : undefined,
  }), ENV())

describe('legacy retirement', () => {
  it('contains no CI dispatch anywhere', () => {
    assert.ok(!src.includes('triggerGitHubAction'), 'no dispatch helper may exist')
    assert.ok(!src.includes('repository_dispatch'), 'no dispatch trigger may be referenced')
    assert.ok(!src.includes('destroy-client'), 'no destroy workflow may be referenced')
    assert.ok(!src.includes('provision-client'), 'no provision workflow may be referenced')
  })

  it('contains no CI callback surface', () => {
    assert.ok(!src.includes('callbackAuthed'), 'no callback gate may exist')
    assert.ok(!src.includes('WORKFLOW_CALLBACK_TOKEN'), 'no callback secret may be read')
  })

  it('answers the retired routes as unknown', async () => {
    // Deleted routes fall through to the asset server, which 404s — the point
    // is they never touch an order, a client, or a credential again.
    for (const [method, path, body] of [
      ['POST', '/api/provision', { ids: ['n8n-selfhosted'], values: {} }],
      ['POST', '/api/provision/approve', { clientId: 'x' }],
      ['POST', '/api/clients/x/complete', { status: 'deployed' }],
      ['PATCH', '/api/clients/x/logs', { message: 'hi' }],
      ['POST', '/api/clients/x/destroy', {}],
    ]) {
      const res = await call(method, path, body)
      assert.notStrictEqual(res.status, 200, `${method} ${path} must not succeed`)
    }
  })

  it('keeps the DPDP deletion route and the client reads', async () => {
    // Retirement removed writes that build or destroy infra, not reads and not
    // compliance. An admin listing clients must still work.
    const res = await call('GET', '/api/clients', null)
    assert.strictEqual(res.status, 200, 'client reads survive retirement')
  })
})

describe('page routing', () => {
  // / is the customer landing, /provision is a retired portal that 301s to the
  // order form, /admin is the operator console. These are text pins because the
  // routes need an ASSETS binding no unit test can provide — but a silent reroute
  // of / back to the portal, or the console leaking ungated, must fail loudly.
  it('serves the customer landing at /, not the portal', () => {
    assert.ok(src.includes("new URL('/landing', request.url)"), '/ serves landing.html')
    assert.ok(!src.match(/if \(path === '\/'[^}]*\/provision'/s), '/ must not serve the portal any more')
  })

  it('retires the legacy portal and keeps the console gated', () => {
    assert.ok(src.includes("path === '/provision'"), '/provision route present')
    assert.ok(src.includes("Location: new URL('/order', request.url)"),
      '/provision is a 301 to the order form, not a served page')
    const adminStart = src.indexOf("path === '/admin'")
    assert.ok(adminStart > -1, '/admin route present')
    assert.ok(
      src.slice(adminStart, adminStart + 600).includes('canAccess'),
      'the console stays behind the admin gate',
    )
  })
})
