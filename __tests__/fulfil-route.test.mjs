import assert from 'node:assert'
import { describe, it, beforeEach, afterEach } from 'node:test'
import { generateKeyPairSync } from 'node:crypto'
import worker from '../pages/_worker.js'

// POST /api/order/fulfil is the route that turns a paid order into a running VM.
// It is the first place the engine holds the customer's GCP service-account key in
// memory, so the things worth pinning here are not the happy path — it is what
// leaves the process, and what does not.
//
// Every external call is stubbed: a test that reached Google would need a real
// project, and a test that reached the customer's tunnel would need their DNS.

const ENCRYPTION_KEY = Buffer.from('v'.repeat(32), 'utf8').toString('base64')

// A real RSA key, because the route genuinely signs a JWT with it and then
// asserts on the claims. A fake PEM would fail inside crypto.subtle and the test
// would pass for the wrong reason — or fail for a reason nobody can read.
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

// HEALTH_BUDGET_MS=1 so the 'still installing' path is exercised without the
// suite waiting out the real 20s window.
const ENV = () => ({ RESOURCES: kv(), ADMIN_PASSWORD: 'test-admin-pw', ENCRYPTION_KEY, HEALTH_BUDGET_MS: 1 })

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

/** Submit → approve, leaving an order in `approved` with its secrets intact. */
async function approvedOrder(env = ENV()) {
  const { body: placed } = await (async () => {
    const res = await post('/api/order', { ids: ['n8n-selfhosted'], values: VALUES }, env)
    return { body: await res.json() }
  })()
  await post('/api/order/approve', { orderId: placed.orderId }, env)
  return { orderId: placed.orderId, env, record: () => JSON.parse(env.RESOURCES.entries()['order:' + placed.orderId]) }
}

/**
 * Stub global fetch. Records every request so a test can assert on what left the
 * Worker, and lets a test decide what the customer's tunnel answers.
 */
function stubNetwork({ healthOk = true, instanceExists = false } = {}) {
  const calls = []
  const real = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url)
    calls.push({ href, method: init.method || 'GET', body: init.body })

    if (href.startsWith('https://oauth2.googleapis.com/token')) {
      return new Response(JSON.stringify({ access_token: 'stub-token' }), { headers: { 'content-type': 'application/json' } })
    }
    if (href === 'https://n8n.asha.dev/healthz') {
      return new Response('', { status: healthOk ? 200 : 502 })
    }
    // Look the instance up before creating it, exactly as the provider does.
    if (/\/instances\/[^/]+$/.test(href) && (init.method || 'GET') === 'GET') {
      if (instanceExists) {
        return new Response(JSON.stringify({
          name: 'n8n-x', networkInterfaces: [{ accessConfigs: [{ natIP: '34.1.2.3' }] }],
        }), { headers: { 'content-type': 'application/json' } })
      }
      return new Response('not found', { status: 404 })
    }
    if (href.includes('/global/firewalls')) {
      return new Response(JSON.stringify({ name: 'allow-n8n-selfhosted' }), { headers: { 'content-type': 'application/json' } })
    }
    if (href.includes('/instances')) {
      return new Response(JSON.stringify({
        name: 'n8n-x', networkInterfaces: [{ accessConfigs: [{ natIP: '34.1.2.3' }] }],
      }), { headers: { 'content-type': 'application/json' } })
    }
    return new Response('{}', { headers: { 'content-type': 'application/json' } })
  }
  calls.restore = () => { globalThis.fetch = real }
  return calls
}

let net
beforeEach(() => { net = stubNetwork() })
afterEach(() => { net.restore() })

const gcpCalls = () => net.filter((c) => c.href.includes('googleapis.com'))
const createsInstance = () => net.filter((c) => c.href.includes('/instances') && c.method === 'POST')

describe('POST /api/order/fulfil', () => {
  it('refuses an unauthenticated caller', async () => {
    const { orderId, env } = await approvedOrder()
    const res = await post('/api/order/fulfil', { orderId }, env, false)

    assert.strictEqual(res.status, 401)
    assert.strictEqual(gcpCalls().length, 0, 'an unauthorised call must not reach Google at all')
    assert.strictEqual(env.RESOURCES.entries()['order:' + orderId].includes('provisioning'), false)
  })

  it('refuses an order that was never approved', async () => {
    // Payment and infrastructure are separate decisions. Building before the
    // payment is matched is the mistake this guard exists to prevent.
    const env = ENV()
    const placed = await (await post('/api/order', { ids: ['n8n-selfhosted'], values: VALUES }, env)).json()
    const res = await post('/api/order/fulfil', { orderId: placed.orderId }, env)

    assert.strictEqual(res.status, 409)
    assert.strictEqual(gcpCalls().length, 0, 'no Google call is made for an unapproved order')
  })

  it('builds the VM and hands it over', async () => {
    const { orderId, env, record } = await approvedOrder()
    const res = await post('/api/order/fulfil', { orderId }, env)
    const body = await res.json()

    assert.strictEqual(res.status, 200)
    assert.strictEqual(body.status, 'handed_over')
    assert.strictEqual(body.provisioned[0].hostname, 'n8n.asha.dev')
    assert.strictEqual(body.provisioned[0].project, 'proj-asha-automation')
    assert.strictEqual(createsInstance().length, 1, 'exactly one instance is created')
    assert.strictEqual(record().secretsEnc, null, 'secrets are wiped once the build succeeds')

    // The handover email is the account invitation: no magic link is ever
    // minted (retired pattern — clients sign in), just a pointer to login
    // with the order email and open the portal.
    const handoverMail = net.find((c) => c.href.includes('api.resend.com/emails') && String(c.body).includes('Your services are live'))
    assert.ok(handoverMail, 'a handover email goes out')
    assert.ok(String(handoverMail.body).includes('/portal'), 'it points at the customer portal')
    assert.ok(String(handoverMail.body).includes('/login'), 'it says to sign in with the order email')
    assert.ok(String(handoverMail.body).includes('n8n-selfhosted'), 'it names the live service')

    // The customer learns what to do with the URL, not just that it exists:
    // the manifest's next steps ride on the resource, into the sanitized view
    // the portal and admin queue render, and into the email itself.
    const steps = record().provisioned[0].handover || []
    assert.ok(steps.some((s) => s.includes('encryption key')), 'the resource carries its service next steps')
    assert.ok(String(handoverMail.body).includes('encryption key'), 'the email renders them')
    assert.ok(!String(handoverMail.body).includes('Back up your encryption keys'),
      'the old one-size paragraph that assumed n8n is gone')
    const view = await worker.fetch(new Request('https://vishwakarma.test/api/orders?status=handed_over', {
      headers: { 'X-Admin-Secret': 'test-admin-pw' },
    }), env)
    const listed = await view.json()
    assert.strictEqual(view.status, 200)
    assert.ok(listed.orders?.[0]?.provisioned?.[0]?.handover?.length,
      'the sanitizer passes the steps through to portal/admin views')
    assert.ok(!net.some((c) => c.href.includes('magic')), 'no magic link is minted anywhere')
  })

  it('hands over a guide-only order with a link, no build, after its fee is matched', async () => {
    const env = ENV()
    const placed = await (await post('/api/order', {
      ids: ['adblock'],
      // The guide carries the ₹499 setup fee (owner, 2026-10-15), so the rule
      // that demands a reference only when the cart costs money now fires.
      values: { name: 'Asha Rao', email: 'asha@example.com', contactPref: 'auto', consent: true, terms: true, paymentRef: 'UTR1234567890' },
    }, env)).json()
    assert.ok(placed.orderId, 'a paid guide order is accepted with a UTR')

    await post('/api/order/approve', { orderId: placed.orderId }, env)
    const res = await post('/api/order/fulfil', { orderId: placed.orderId }, env)
    const body = await res.json()
    assert.strictEqual(res.status, 200)
    assert.strictEqual(body.status, 'handed_over', 'a guide handover is a handover')

    const record = JSON.parse(env.RESOURCES.entries()['order:' + placed.orderId])
    assert.strictEqual(record.paymentRef, 'UTR1234567890', 'the fee was matched, the reference is kept')
    assert.strictEqual(record.secretsEnc, null, 'there were never any secrets to keep')
    assert.strictEqual(record.provisioned.length, 1, 'one record, keyed by service')
    assert.strictEqual(record.provisioned[0].provider, 'guide')
    assert.strictEqual(record.provisioned[0].guide, 'https://vishwakarma.test/serverless-guides#nextdns')
    assert.ok(!record.provisioned.some((r) => r.instance), 'nothing was built')
    assert.strictEqual(createsInstance().length, 0, 'Google is never called')

    const receipt = net.find((c) => c.href.includes('api.resend.com/emails') && String(c.body).includes('Order received'))
    assert.ok(receipt, 'the receipt goes out')
    assert.ok(!String(receipt.body).includes('Order received (free)'), 'the fee was paid — it does not read "free"')
    const handoverMail = net.find((c) => c.href.includes('api.resend.com/emails') && String(c.body).includes('Your guides are ready'))
    assert.ok(handoverMail, 'the guide handover email goes out')
    assert.ok(String(handoverMail.body).includes('/serverless-guides#nextdns'), 'it links the guide')
    assert.ok(!String(handoverMail.body).includes('owner account'), 'nothing was built, so no owner-account first run')
  })

  it('builds the selected box and zone, not a default', async () => {
    // The option is priced and quoted from the customer's pick, so it has to be the
    // same pick that reaches Google. A default-everywhere build means the customer
    // could pay for one zone and receive another, with nothing in the request or
    // response showing what happened.
    const env = ENV()
    const placed = await (await post('/api/order', {
      ids: ['n8n-selfhosted'],
      values: { ...VALUES, machine: 'e2-micro', zone: 'asia-south1-a' },
    }, env)).json()
    await post('/api/order/approve', { orderId: placed.orderId }, env)
    const res = await post('/api/order/fulfil', { orderId: placed.orderId }, env)
    assert.strictEqual(res.status, 200)

    const create = createsInstance()[0]
    assert.ok(create, 'an instance is created')
    const spec = JSON.parse(create.body)
    assert.strictEqual(spec.machineType, 'zones/asia-south1-a/machineTypes/e2-micro',
      'Google is asked for the exact box and zone that were selected')
  })

  it('scales the memory ceiling to the box, not to the free tier', async () => {
    // A hardcoded 768M was tuned for the 1GB e2-micro. The startup script must read
    // the selected box's RAM instead, so a future paid option receives the memory its
    // price implies rather than the old 1GB ceiling.
    const env = ENV()
    const placed = await (await post('/api/order', {
      ids: ['n8n-selfhosted'],
      values: { ...VALUES, machine: 'e2-micro' },
    }, env)).json()
    await post('/api/order/approve', { orderId: placed.orderId }, env)
    await post('/api/order/fulfil', { orderId: placed.orderId }, env)

    const startup = net.find((c) => String(c.body).includes('n8n.service'))
    assert.ok(startup, 'the bootstrap script is delivered to the box')
    const script = String(startup.body)
    assert.ok(/MemoryMax=\$\{MEM_MAX_M\}M/.test(script),
      'the ceiling is computed from the machine instead of pinned to 768M')
    assert.ok(!/MemoryMax=768M/.test(script), 'the 1GB ceiling is not hardcoded any more')
    assert.ok(!/Description=vishwakarma — n8n .* \(GCP e2-micro Always Free\)/.test(script),
      'the service description does not claim to be a free-tier-only box')
  })

  it('never opens a port, because a tunnel service dials out', async () => {
    const { orderId, env } = await approvedOrder()
    await post('/api/order/fulfil', { orderId }, env)

    assert.strictEqual(gcpCalls().filter((c) => c.href.includes('/global/firewalls')).length, 0,
      'n8n is not reachable on a port, so no firewall rule is created')
  })

  it('probes the customer hostname, not a VM IP', async () => {
    const { orderId, env } = await approvedOrder()
    await post('/api/order/fulfil', { orderId }, env)

    assert.ok(net.some((c) => c.href === 'https://n8n.asha.dev/healthz'),
      'readiness is checked where the customer will actually reach it')
    assert.ok(!net.some((c) => /34\.1\.2\.3/.test(c.href)),
      'the ephemeral IP is never treated as a service address')
  })

  it('probes a bare VM at its public IP, which the fulfil loop resolves before readiness', async () => {
    // vm-gcp is firewall-mode: it has no hostname input, and a firewall-host URL
    // cannot be built until the cloud assigns the public IP. The fulfil loop must
    // fetch externalIp BEFORE waitForHealth and feed it in as {host}, or the probe
    // would dial a placeholder and the handover would never go live.
    const env = ENV()
    const vmValues = { ...VALUES }
    delete vmValues.ghUser
    delete vmValues.ghToken
    delete vmValues.backupRepo
    delete vmValues.hostname
    delete vmValues.tunnelToken
    delete vmValues.n8nEncryptionKey
    const placed = await (await post('/api/order', { ids: ['vm-gcp'], values: vmValues }, env)).json()
    await post('/api/order/approve', { orderId: placed.orderId }, env)
    const res = await post('/api/order/fulfil', { orderId: placed.orderId }, env)
    assert.strictEqual(res.status, 200)

    const probe = net.find((c) => /healthz/.test(c.href))
    assert.ok(probe, 'a readiness probe happens for the bare VM')
    assert.strictEqual(probe.href, 'http://34.1.2.3:8080/healthz',
      'readiness is checked at the public IP on the declared health port')
    assert.ok(net.some((c) => c.href.includes('/global/firewalls')),
      'a firewall-mode VM gets its ports opened by a rule')
    const body = await res.json()
    assert.strictEqual(body.provisioned[0].hostname, '34.1.2.3',
      'the handover records the public IP as the way in')
    assert.strictEqual(body.provisioned[0].ingress, 'firewall')
  })

  it('keeps the service account key out of the VM', async () => {
    // The key builds the instance. The instance has no reason to hold it, and a
    // key sitting in instance metadata is a key a customer can read at leisure.
    const { orderId, env } = await approvedOrder()
    await post('/api/order/fulfil', { orderId }, env)

    const create = createsInstance()[0]
    assert.ok(!create.body.includes(VALUES.saKey), 'no private key in instance metadata')
    assert.ok(!create.body.includes('PRIVATE KEY'), 'nor even the PEM armor')
    assert.ok(create.body.includes(VALUES.tunnelToken), 'the tunnel token does belong on the box')
  })

  it('signs as the customer account, with no operator credential anywhere', async () => {
    const { orderId, env } = await approvedOrder()
    await post('/api/order/fulfil', { orderId }, env)

    const tokenCall = net.find((c) => c.href.startsWith('https://oauth2.googleapis.com/token'))
    const assertion = new URLSearchParams(tokenCall.body).get('assertion')
    const claims = JSON.parse(Buffer.from(assertion.split('.')[0], 'base64url').toString())
    assert.strictEqual(claims.alg, 'RS256')
    const body = JSON.parse(Buffer.from(assertion.split('.')[1], 'base64url').toString())
    assert.strictEqual(body.iss, VALUES.saEmail, 'the JWT is issued by the customer service account')
  })

  it('resumes instead of building a second machine', async () => {
    const { orderId, env } = await approvedOrder()
    await post('/api/order/fulfil', { orderId }, env)
    const again = await (await post('/api/order/fulfil', { orderId }, env)).json()

    assert.strictEqual(again.resumed, true)
    assert.strictEqual(again.status, 'handed_over')
    assert.strictEqual(createsInstance().length, 1, 'a second trigger must not create a second VM')
  })

  it('reports a still-installing box as pending, not failed', async () => {
    // cloud-init takes minutes and a Worker request does not. Treating "not up
    // yet" as an error is what makes a working install look broken.
    net.restore()
    net = stubNetwork({ healthOk: false })

    const { orderId, env, record } = await approvedOrder()
    const res = await post('/api/order/fulfil', { orderId }, env)
    const body = await res.json()

    assert.strictEqual(res.status, 202)
    assert.strictEqual(body.status, 'provisioning')
    assert.deepStrictEqual(body.resources.map((r) => r.service), ['n8n-selfhosted'], 'the partial record names its service')
    assert.ok(body.message.includes('n8n-selfhosted'), 'the message names what is still installing')
    assert.strictEqual(record().secretsEnc !== null, true, 'secrets are kept — the install still needs them')
    assert.strictEqual(createsInstance().length, 1)
  })

  it('re-checks health on resume rather than rebuilding', async () => {
    net.restore()
    net = stubNetwork({ healthOk: false })
    const { orderId, env } = await approvedOrder()
    await post('/api/order/fulfil', { orderId }, env)

    // The box exists now and cloud-init has finished. Only the readiness check
    // should run — a second create here is a second machine the customer pays for.
    net.restore()
    net = stubNetwork({ healthOk: true, instanceExists: true })
    const res = await post('/api/order/fulfil', { orderId }, env)
    const body = await res.json()

    assert.strictEqual(body.status, 'handed_over')
    assert.strictEqual(body.provisioned[0].created, false, 'the existing instance is reused')
    assert.strictEqual(createsInstance().length, 0, 'no second create on resume')
  })
})
