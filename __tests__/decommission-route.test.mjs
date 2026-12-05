import assert from 'node:assert'
import { describe, it, beforeEach, afterEach } from 'node:test'
import { generateKeyPairSync } from 'node:crypto'
import worker from '../pages/_worker.js'
import { sessionCookie, localUserResponse, localSessionResponse, isLocalUserLookup, isLocalSessionLookup, TEST_JWT_SECRET } from './local-auth-helper.mjs'

// POST /api/order/decommission tears down a handed-over machine.
//
// The load-bearing facts, each pinned below:
// - the SA key is gone at handover, so the caller supplies a fresh one;
// - that key is validated, used once, and never written to KV;
// - only handed_over orders qualify; anything else is a 409;
// - non-owners get 404, never 403;
// - an already-gone machine converges to success, not a 502;
// - fulfil and approve both refuse a closed order.

const ENCRYPTION_KEY = Buffer.from('v'.repeat(32), 'utf8').toString('base64')

// Real RSA key: the route genuinely signs a JWT with it, same as fulfil.
const { privateKey: SA_PEM } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
})

function kv() {
  const store = new Map()
  return {
    async get(key, type) {
      if (!store.has(key)) return null
      const raw = store.get(key)
      // The Workers KV knows four types: text, json, arrayBuffer and stream.
      // Anything else throws — inventing a 'number' type here is what let a
      // live 500 through the suite.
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

const ENV = () => ({ RESOURCES: kv(), ADMIN_PASSWORD: 'test-admin-pw', ENCRYPTION_KEY, HEALTH_BUDGET_MS: 1, JWT_SECRET: TEST_JWT_SECRET })

const VALUES = {
  name: 'Asha Rao',
  email: 'asha@example.com',
  project: 'proj-asha-automation',
  zone: 'us-central1-a',
  machine: 'e2-micro',
  sshPubkey: 'ssh-ed25519 ' + 'A'.repeat(43),
  ghUser: 'asharao',
  ghToken: 'ghp_' + 'B'.repeat(36),
  backupRepo: 'https://github.com/asharao/backups',
  saEmail: 'n8n@proj-asha-automation.iam.gserviceaccount.com',
  saKey: SA_PEM,
  hostname: 'n8n.asha.dev',
  tunnelToken: 'eyJhZG1pbiI6' + 'D'.repeat(40),
  n8nEncryptionKey: 'E'.repeat(43) + '=',
  contactPref: 'auto',
  paymentRef: 'UTR123456789',
  consent: true,
  terms: true,
}

const post = (path, body, env, admin = true) =>
  worker.fetch(new Request(`https://vishwakarma.test${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(admin ? { 'X-Admin-Secret': 'test-admin-pw' } : {}),
    },
    body: JSON.stringify(body),
  }), env)

/**
 * Combined stub: GCP control plane + session endpoint + failing mail relay.
 * DELETE on a missing instance 404s when `gone` is set, exercising the
 * already-gone convergence path.
 */
function stubNetwork({ gone = false } = {}) {
  const calls = []
  const real = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url)
    calls.push({ href, method: init.method || 'GET', body: init.body })
    if (isLocalUserLookup(href)) return localUserResponse(stubNetwork.sessionEmail)
    if (isLocalSessionLookup(href)) return localSessionResponse()
    if (href.startsWith('https://oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'stub-token' }), { headers: { 'content-type': 'application/json' } })
    }
    if (href === 'https://n8n.asha.dev/healthz') {
      return new Response('', { status: 200 })
    }
    if (/\/instances\/[^/]+$/.test(href) && (init.method || 'GET') === 'GET') {
      return new Response('not found', { status: 404 })
    }
    if (/\/instances\/[^/]+$/.test(href) && init.method === 'DELETE') {
      if (gone) return new Response('not found', { status: 404 })
      return new Response(JSON.stringify({ name: 'operation-123' }), { headers: { 'content-type': 'application/json' } })
    }
    if (href.includes('/instances')) {
      return new Response(JSON.stringify({
        name: 'n8n-x', networkInterfaces: [{ accessConfigs: [{ natIP: '34.1.2.3' }] }],
      }), { headers: { 'content-type': 'application/json' } })
    }
    return new Response('{"error":"unauthorized"}', { status: 401, headers: { 'content-type': 'application/json' } })
  }
  calls.restore = () => { globalThis.fetch = real }
  return calls
}
stubNetwork.sessionEmail = 'asha@example.com'

let net
beforeEach(() => { net = stubNetwork() })
afterEach(() => { net.restore() })

const gcpDeletes = () => net.filter((c) => c.href.includes('/instances/') && c.method === 'DELETE')

/** Submit → approve → fulfil, leaving a handed-over order with wiped secrets. */
async function handedOverOrder(env = ENV()) {
  const placed = await (await post('/api/order', { ids: ['n8n-selfhosted'], values: VALUES }, env)).json()
  await post('/api/order/approve', { orderId: placed.orderId }, env)
  const fulfilled = await (await post('/api/order/fulfil', { orderId: placed.orderId }, env)).json()
  assert.strictEqual(fulfilled.status, 'handed_over')
  return { orderId: placed.orderId, env, record: () => JSON.parse(env.RESOURCES.entries()['order:' + placed.orderId]) }
}

const decomBody = (orderId, patch = {}) => ({
  orderId, saEmail: VALUES.saEmail, saKey: SA_PEM, ...patch,
})

const sessionPost = async (path, body, env) =>
  worker.fetch(new Request(`https://vishwakarma.test${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: await sessionCookie(stubNetwork.sessionEmail) },
    body: JSON.stringify(body),
  }), env)

describe('POST /api/order/decommission', () => {
  it('refuses an unauthenticated caller', async () => {
    const { orderId, env } = await handedOverOrder()
    const res = await post('/api/order/decommission', decomBody(orderId), env, false)
    assert.strictEqual(res.status, 401)
    assert.strictEqual(gcpDeletes().length, 0, 'no Google call without auth')
  })

  it('tells a non-owner nothing: 404, not 403', async () => {
    const { orderId, env } = await handedOverOrder()
    stubNetwork.sessionEmail = 'mallory@example.com'
    const res = await sessionPost('/api/order/decommission', decomBody(orderId), env)
    assert.strictEqual(res.status, 404)
    assert.strictEqual(gcpDeletes().length, 0)
  })

  it('lets the session owner delete with a fresh key', async () => {
    const { orderId, env, record } = await handedOverOrder()
    stubNetwork.sessionEmail = 'asha@example.com'
    const res = await sessionPost('/api/order/decommission', decomBody(orderId), env)
    const body = await res.json()
    assert.strictEqual(res.status, 200)
    assert.strictEqual(body.status, 'decommissioned')
    assert.strictEqual(gcpDeletes().length, 1, 'exactly one DELETE reaches Google')
    assert.ok(gcpDeletes()[0].href.includes(record().provisioned[0].instance), 'it deletes the recorded machine')
    assert.strictEqual(record().status, 'decommissioned')
  })

  it('refuses anything that is not handed over', async () => {
    const env = ENV()
    const placed = await (await post('/api/order', { ids: ['n8n-selfhosted'], values: VALUES }, env)).json()
    const res = await post('/api/order/decommission', decomBody(placed.orderId), env)
    assert.strictEqual(res.status, 409, 'a pending order has no machine to delete')
    assert.strictEqual(gcpDeletes().length, 0)
  })

  it('requires a well-formed fresh credential', async () => {
    const { orderId, env } = await handedOverOrder()
    const badKey = await post('/api/order/decommission', decomBody(orderId, { saKey: 'not-a-key' }), env)
    assert.strictEqual(badKey.status, 400)
    const badEmail = await post('/api/order/decommission', decomBody(orderId, { saEmail: 'nope' }), env)
    assert.strictEqual(badEmail.status, 400)
    assert.strictEqual(gcpDeletes().length, 0, 'nothing reaches Google on invalid input')
  })

  it('never stores the fresh key anywhere', async () => {
    const { orderId, env } = await handedOverOrder()
    await post('/api/order/decommission', decomBody(orderId), env)
    const raw = JSON.stringify(env.RESOURCES.entries())
    assert.ok(!raw.includes('PRIVATE KEY'), 'the pasted key must not survive in KV')
    assert.ok(!raw.includes(VALUES.saEmail.split('@')[0] + '@x'), 'no key fragment either')
  })

  it('converges when the machine is already gone', async () => {
    const { orderId, env, record } = await handedOverOrder()
    net.restore()
    net = stubNetwork({ gone: true })
    const res = await post('/api/order/decommission', decomBody(orderId), env)
    const body = await res.json()
    assert.strictEqual(res.status, 200, 'an absent machine is the desired end state, not a 502')
    assert.strictEqual(body.alreadyGone, true)
    assert.strictEqual(record().status, 'decommissioned')
  })

  it('removes one service and keeps the rest', async () => {
    const { orderId, env, record } = await handedOverOrder()
    // A second live service on the same order, as a future amendment would record it.
    const rec = record()
    const second = { ...rec.provisioned[0], service: 'other-svc', instance: 'othersvc-x', hostname: 'other.asha.dev' }
    await env.RESOURCES.put(`order:${orderId}`, JSON.stringify({
      ...rec, resources: [...(rec.resources || []), second],
      provisioned: [...rec.provisioned, second],
    }))

    const res = await post('/api/order/decommission', decomBody(orderId, { service: 'n8n-selfhosted' }), env)
    const body = await res.json()
    assert.strictEqual(res.status, 200)
    assert.strictEqual(body.status, 'handed_over', 'the order stays open while a service remains')
    const after = record()
    assert.strictEqual(after.resources.find((r) => r.service === 'n8n-selfhosted').live, false)
    assert.strictEqual(after.resources.find((r) => r.service === 'other-svc').live, true)
    assert.strictEqual(gcpDeletes().length, 1)
  })

  it('demands a named service when several are live', async () => {
    const { orderId, env, record } = await handedOverOrder()
    const rec = record()
    const second = { ...rec.provisioned[0], service: 'other-svc', instance: 'othersvc-x' }
    await env.RESOURCES.put(`order:${orderId}`, JSON.stringify({
      ...rec, resources: [...(rec.resources || []), second],
      provisioned: [...rec.provisioned, second],
    }))
    const res = await post('/api/order/decommission', decomBody(orderId), env)
    assert.strictEqual(res.status, 400, 'ambiguity is rejected, never guessed')
    assert.strictEqual(gcpDeletes().length, 0)
  })

  it('closes fulfil and approve behind a decommissioned order', async () => {
    const { orderId, env } = await handedOverOrder()
    await post('/api/order/decommission', decomBody(orderId), env)
    const fulfil = await post('/api/order/fulfil', { orderId }, env)
    assert.strictEqual(fulfil.status, 409, 'nothing may ever build from a closed order')
    const approve = await post('/api/order/approve', { orderId }, env)
    assert.strictEqual(approve.status, 409)
  })

  it('never opens a firewall rule on the way out for tunnel services', async () => {
    const { orderId, env } = await handedOverOrder()
    await post('/api/order/decommission', decomBody(orderId), env)
    assert.strictEqual(net.filter((c) => c.href.includes('/global/firewalls')).length, 0,
      'tunnel services got no rule on the way in, so none is touched on the way out')
  })
})
