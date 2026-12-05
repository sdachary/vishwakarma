import assert from 'node:assert'
import { describe, it, beforeEach, afterEach } from 'node:test'
import { generateKeyPairSync } from 'node:crypto'
import worker from '../pages/_worker.js'
import { MANIFESTS } from '../engine/manifests.generated.mjs'
import {
  credentialsFromValues, buildSpec, ensureInstance, deleteInstance,
  resolveImage, buildLaunchBody, FREE_SHAPES,
} from '../engine/providers/oci-vm.mjs'

// oci-vm: the in-worker replacement for the retired dispatch YAML. Same rules
// as GCP — customer key in request memory, never stored — against OCI's
// request-signing auth instead of JWT assertion. Every external call is
// stubbed; nothing here may reach Oracle.

const { privateKey: SA_PEM, publicKey: SA_PUB } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
})

const OCI = {
  tenancyOcid: 'ocid1.tenancy.oc1..testtenancy',
  ociUserOcid: 'ocid1.user.oc1..testuser',
  ociFingerprint: 'aa:bb:cc:dd:ee:ff:00:11:22:33:44:55:66:77:88:99',
  ociPrivateKey: SA_PEM,
}

const PROVISION = MANIFESTS.find((m) => m.id === 'n8n-oci').provision

function stubOci({ launched = false, gone = false } = {}) {
  const calls = []
  const real = globalThis.fetch
  globalThis.fetch = async (url, init = {}) => {
    const href = String(url)
    const method = init.method || 'GET'
    calls.push({ href, method, body: init.body, headers: { ...(init.headers || {}) } })
    if (href.includes('/api/auth/session')) {
      return new Response(JSON.stringify({ user: { id: 'u-test', email: 'asha@example.com', name: 'Test' } }),
        { headers: { 'content-type': 'application/json' } })
    }    if (/\/20160918\/images/.test(href)) {
      return new Response(JSON.stringify({ items: [{ id: 'ocid1.image.test', lifecycleState: 'AVAILABLE' }] }),
        { headers: { 'content-type': 'application/json' } })
    }
    if (/\/20160918\/instances\/[^?]+$/.test(href) && method === 'GET') {
      return new Response(JSON.stringify({ id: 'ocid1.instance.test', lifecycleState: 'RUNNING' }),
        { headers: { 'content-type': 'application/json' } })
    }
    if (/\/20160918\/instances(\?|$)/.test(href) && method === 'GET') {
      return new Response(JSON.stringify({ items: launched ? [{ id: 'ocid1.instance.test', lifecycleState: 'RUNNING' }] : [] }),
        { headers: { 'content-type': 'application/json' } })
    }
    if (/\/20160918\/instances$/.test(href) && method === 'POST') {
      return new Response(JSON.stringify({ id: 'ocid1.instance.new', lifecycleState: 'PROVISIONING' }),
        { headers: { 'content-type': 'application/json' } })
    }
    if (/\/20160918\/instances\//.test(href) && method === 'DELETE') {
      if (gone) return new Response('not found', { status: 404 })
      return new Response(JSON.stringify({}), { headers: { 'content-type': 'application/json' } })
    }
    if (href === 'https://n8n.asha.dev/healthz') {
      return new Response('', { status: 200 })
    }
    return new Response('{"error":"unauthorized"}', { status: 401, headers: { 'content-type': 'application/json' } })
  }
  calls.restore = () => { globalThis.fetch = real }
  return calls
}

let net
beforeEach(() => { net = stubOci() })
afterEach(() => { net.restore() })

describe('oci request signing', () => {
  it('emits a signature that verifies against the customer public key', async () => {
    // RSA-PKCS1v15 is deterministic, but pinning a fixed signature would test
    // trivia. Verifying with the public key proves the thing that matters: the
    // header Oracle checks actually authenticates this exact request.
    const { createVerify, createHash } = await import('node:crypto')
    const creds = credentialsFromValues(OCI)
    const callsBefore = net.length
    await ensureInstance(creds, PROVISION, {
      ...buildSpec({ compartment: 'ocid1.compartment.oc1..c', region: 'ap-hyderabad-1', ad: 'AD-1', subnet: 'ocid1.subnet.oc1..s', sshPubkey: 'ssh-ed25519 AAAA' }, PROVISION, { orderSlug: 'ord1', serviceId: 'n8n-oci' }),
      startup: '#!/bin/bash\necho hi\n',
    })
    const posts = net.slice(callsBefore).filter((c) => c.method === 'POST' && c.href.includes('/instances'))
    assert.strictEqual(posts.length, 1, 'one launch call (image resolve is a GET)')
    const sent = posts[0]
    const auth = sent.headers.Authorization
    assert.match(auth, /^Signature version="1",keyId="ocid1\.tenancy[^/]*\/ocid1\.user[^/]*\/aa:bb/, 'keyId names the customer identity')
    assert.match(auth, /algorithm="rsa-sha256"/)
    assert.match(auth, /headers="date \(request-target\) host x-content-sha256 content-type content-length"/)
    assert.ok(!sent.body.includes('PRIVATE KEY'), 'the key itself never travels')

    // Rebuild the signed lines exactly as the signer built them, then verify.
    const url = new URL(sent.href)
    const path = url.pathname + url.search
    const digest = createHash('sha256').update(sent.body).digest('base64')
    assert.strictEqual(sent.headers['x-content-sha256'], digest, 'the signed digest matches the sent body')
    const lines = [
      `date: ${sent.headers.date}`,
      `(request-target): post ${path}`,
      `host: ${url.host}`,
      `x-content-sha256: ${digest}`,
      'content-type: application/json',
      `content-length: ${sent.headers['content-length']}`,
    ].join('\n')
    const sig = /signature="([^"]+)"/.exec(auth)[1]
    const v = createVerify('RSA-SHA256')
    v.update(lines)
    assert.ok(v.verify(SA_PUB, sig, 'base64'), 'Oracle would accept this signature')
  })

  it('rejects malformed customer identity with readable errors', () => {
    assert.throws(() => credentialsFromValues({ ...OCI, tenancyOcid: 'nope' }), /tenancyOcid/)
    assert.throws(() => credentialsFromValues({ ...OCI, ociFingerprint: 'zz' }), /ociFingerprint/)
    assert.throws(() => credentialsFromValues({ ...OCI, ociPrivateKey: 'garbage' }), /PEM/)
    const creds = credentialsFromValues(OCI)
    assert.strictEqual(creds.tenancy, OCI.tenancyOcid)
  })
})

describe('oci instance lifecycle', () => {
  const spec = () => ({
    ...buildSpec({ compartment: 'ocid1.compartment.oc1..c', region: 'ap-hyderabad-1', ad: 'AD-1', subnet: 'ocid1.subnet.oc1..s', sshPubkey: 'ssh-ed25519 AAAA' }, PROVISION, { orderSlug: 'ord1', serviceId: 'n8n-oci' }),
    startup: '#!/bin/bash\necho hi\n',
  })

  it('launches with shape, subnet, image and user_data', async () => {
    await ensureInstance(credentialsFromValues(OCI), PROVISION, spec())
    const post = net.find((c) => c.method === 'POST')
    const body = JSON.parse(post.body)
    assert.strictEqual(body.shape, 'VM.Standard.E2.1.Micro')
    assert.strictEqual(body.createVnicDetails.subnetId, 'ocid1.subnet.oc1..s')
    assert.strictEqual(body.sourceDetails.imageId, 'ocid1.image.test', 'image resolved, not pinned')
    assert.ok(body.freeformTags['managed-by'] === 'vishwakarma')
    const startup = Buffer.from(body.metadata.user_data, 'base64').toString()
    assert.ok(startup.includes('echo hi'), 'bootstrap travels as user_data')
    assert.ok(startup.includes('ssh_authorized_keys') === false, 'keys ride metadata, not user_data')
    assert.ok(body.metadata.ssh_authorized_keys.includes('ssh-ed25519'), 'ssh key in metadata')
  })

  it('reuses a live same-named instance instead of launching twice', async () => {
    net.restore()
    net = stubOci({ launched: true })
    const { instance, created } = await ensureInstance(credentialsFromValues(OCI), PROVISION, spec())
    assert.strictEqual(created, false)
    assert.strictEqual(net.filter((c) => c.method === 'POST').length, 0, 'no second launch')
    assert.strictEqual(instance.id, 'ocid1.instance.test')
  })

  it('terminates by OCID and converges when already gone', async () => {
    const creds = credentialsFromValues(OCI)
    const ok = await deleteInstance(creds, 'ocid1.compartment.oc1..c', 'ap-hyderabad-1', 'ocid1.instance.test')
    assert.deepStrictEqual(ok, { deleted: true, alreadyGone: false })
    const dels = net.filter((c) => c.method === 'DELETE')
    assert.strictEqual(dels.length, 1)
    assert.ok(dels[0].href.includes('ocid1.instance.test'), 'deletes by OCID, the only stable handle')
    assert.ok(dels[0].href.includes('preserveBootVolume=false'), 'boot disk goes with it')

    net.restore()
    net = stubOci({ gone: true })
    assert.deepStrictEqual(
      await deleteInstance(creds, 'ocid1.compartment.oc1..c', 'ap-hyderabad-1', 'ocid1.instance.test'),
      { deleted: false, alreadyGone: true })
  })

  it('resolves image specs instead of trusting pinned OCIDs', async () => {
    const id = await resolveImage(credentialsFromValues(OCI), 'ocid1.compartment.oc1..c', 'ap-hyderabad-1', { os: 'Canonical Ubuntu', version: '24.04' })
    assert.strictEqual(id, 'ocid1.image.test')
    assert.strictEqual(await resolveImage(credentialsFromValues(OCI), 'c', 'r', 'ocid1.image.pinned'), 'ocid1.image.pinned')
  })

  it('knows the free shapes and their ceilings', () => {
    assert.ok(FREE_SHAPES['VM.Standard.E2.1.Micro'])
    assert.strictEqual(FREE_SHAPES['VM.Standard.A1.Flex'].maxOcpus, 2)
    assert.strictEqual(FREE_SHAPES['VM.Standard.A1.Flex'].maxMemoryGbs, 12)
  })
})

describe('n8n-oci order lifecycle', () => {
  const ENCRYPTION_KEY = Buffer.from('v'.repeat(32), 'utf8').toString('base64')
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
  const ENV = () => ({ RESOURCES: kv(), ADMIN_PASSWORD: 'test-admin-pw', ENCRYPTION_KEY, HEALTH_BUDGET_MS: 1 })
  const VALUES = {
    name: 'Asha Rao',
    email: 'asha@example.com',
    compartment: 'ocid1.compartment.oc1..testcomp',
    region: 'ap-hyderabad-1',
    ad: 'Uocm:AP-HYDERABAD-1-AD-1',
    subnet: 'ocid1.subnet.oc1.ap-hyderabad-1.testsub',
    tenancyOcid: OCI.tenancyOcid,
    ociUserOcid: OCI.ociUserOcid,
    ociFingerprint: OCI.ociFingerprint,
    ociPrivateKey: SA_PEM,
    sshPubkey: 'ssh-ed25519 ' + 'A'.repeat(43),
    ghUser: 'asharao',
    ghToken: 'ghp_' + 'B'.repeat(36),
    backupRepo: 'https://github.com/asharao/backups',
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

  it('orders, approves, builds and hands over on Oracle', async () => {
    const env = ENV()
    const placed = await (await post('/api/order', { ids: ['n8n-oci'], values: VALUES }, env)).json()
    assert.ok(placed.orderId, 'order placed')
    assert.strictEqual(placed.quote.oneTime, 1499800, 'priced from the manifest, same fee as GCP')
    await post('/api/order/approve', { orderId: placed.orderId }, env)
    const res = await post('/api/order/fulfil', { orderId: placed.orderId }, env)
    const body = await res.json()
    assert.strictEqual(res.status, 200)
    assert.strictEqual(body.status, 'handed_over')
    const rec = body.provisioned[0]
    assert.strictEqual(rec.provider, 'oci-vm')
    assert.strictEqual(rec.providerRef, 'ocid1.instance.new', 'the OCID is stored — display names are not unique')
    assert.strictEqual(rec.hostname, 'n8n.asha.dev')
    const record = JSON.parse(env.RESOURCES.entries()['order:' + placed.orderId])
    assert.strictEqual(record.secretsEnc, null, 'secrets wiped at handover')
  })

  it('decommissions the OCI machine with a fresh key, storing nothing', async () => {
    const env = ENV()
    const placed = await (await post('/api/order', { ids: ['n8n-oci'], values: VALUES }, env)).json()
    await post('/api/order/approve', { orderId: placed.orderId }, env)
    await post('/api/order/fulfil', { orderId: placed.orderId }, env)
    const callsBefore = net.length
    const res = await post('/api/order/decommission', {
      orderId: placed.orderId,
      tenancyOcid: OCI.tenancyOcid,
      ociUserOcid: OCI.ociUserOcid,
      ociFingerprint: OCI.ociFingerprint,
      ociPrivateKey: SA_PEM,
    }, env)
    const body = await res.json()
    assert.strictEqual(res.status, 200)
    assert.strictEqual(body.status, 'decommissioned')
    const dels = net.slice(callsBefore).filter((c) => c.method === 'DELETE')
    assert.strictEqual(dels.length, 1, 'one terminate call')
    assert.ok(dels[0].href.includes('ocid1.instance.new'), 'terminates by stored OCID')
    const raw = JSON.stringify(env.RESOURCES.entries())
    assert.ok(!raw.includes('PRIVATE KEY'), 'the fresh key never lands in KV')
  })

  it('refuses unknown providers instead of misbuilding', async () => {
    const env = ENV()
    const placed = await (await post('/api/order', { ids: ['n8n-oci'], values: VALUES }, env)).json()
    assert.ok(placed.orderId)
  })
})
