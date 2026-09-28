import assert from 'node:assert'
import { describe, it } from 'node:test'
import worker from '../pages/_worker.js'
import { MANIFESTS } from '../engine/manifests.generated.mjs'

// The new /api/order route is the customer-facing P1 surface. The existing
// payment-gate test only reads _worker.js as text; it never runs the handler, so
// nothing until now actually executed POST /api/order. These assertions drive the
// real fetch() and pin the invariants that must hold no matter what the pricing
// or payment flow decision turns out to be.
//
// They also cover a live P0 this file was written for: the route read `.length`
// off validateInputs(), which returns { ok, errors }, so the guard was always
// falsy and the order route accepted unvalidated input — no consent, no
// paymentRef, nothing. See the first test for the regression pin.

/** In-memory stand-in for the KV binding — only the surface the order route uses. */
function kv() {
  const store = new Map()
  return {
    async get(key, type) {
      if (!store.has(key)) return null
      const raw = store.get(key)
      if (type === 'json') return JSON.parse(raw)
      if (type === 'number') return Number(raw)
      return raw
    },
    async put(key, value) { store.set(key, value) },
    entries: () => Object.fromEntries(store),
  }
}

// AES-256-GCM key, base64 of 32 bytes — the shape getEncryptionKey() expects.
// Needed because the order route encrypts secret inputs before storing them.
const ENCRYPTION_KEY = Buffer.from('v'.repeat(32), 'utf8').toString('base64')

const ENV = () => ({ RESOURCES: kv(), ADMIN_PASSWORD: 'test-admin-pw', ENCRYPTION_KEY })

/**
 * A complete, valid submission for the single shipped service. Every value
 * satisfies the manifest's own patterns — the fields are deliberately realistic
 * so a failure here is a route bug, not a bad fixture.
 */
const VALID = {
  ids: ['n8n-selfhosted'],
  values: {
    name: 'Asha Rao',
    email: 'asha@example.com',
    project: 'proj-asha-automation',
    zone: 'us-central1-a',
    sshPubkey: 'ssh-ed25519 ' + 'A'.repeat(43),
    ghUser: 'asharao',
    ghToken: 'ghp_' + 'B'.repeat(36),
    backupRepo: 'https://github.com/asharao/backups',
    contactPref: 'auto',
    paymentRef: 'UTR123456789',
    consent: true,
  },
}

const post = (path, body, env = ENV()) =>
  worker.fetch(new Request(`https://vishwakarma.test${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Admin-Secret': 'test-admin-pw' },
    body: JSON.stringify(body),
  }), env)

/** Submit VALID and hand back the stored order record, raw and parsed. */
async function submit(env = ENV(), mutate = (v) => v) {
  const res = await post('/api/order', { ...VALID, values: mutate({ ...VALID.values }) }, env)
  const body = await res.json()
  const raw = body.orderId ? env.RESOURCES.entries()['order:' + body.orderId] : null
  return { res, body, raw, record: raw ? JSON.parse(raw) : null }
}

describe('POST /api/order', () => {
  it('holds a valid order as pending_approval and never auto-approves it', async () => {
    const { res, record } = await submit(ENV())

    assert.strictEqual(res.status, 200, `expected 200, got ${res.status}`)
    assert.strictEqual(record.status, 'pending_approval')
    assert.notStrictEqual(record.status, 'approved', 'a submitted order is never approved by itself')
  })

  it('rejects a submission that fails validation', async () => {
    // Regression pin: the guard used to read .length off an object, so this
    // whole class of rejection silently stopped happening.
    const env = ENV()
    const { res, body, record } = await submit(env, (v) => ({ ...v, email: 'not-an-email' }))

    assert.strictEqual(res.status, 400, 'invalid input must be rejected')
    assert.ok(!record, 'no order record is written for a rejected submission')
    assert.ok(body.error, 'the rejection carries an error body')
  })

  it('enforces privacy consent server-side', async () => {
    const { res, record } = await submit(ENV(), (v) => ({ ...v, consent: false }))
    assert.strictEqual(res.status, 400)
    assert.ok(!record, 'a submission without consent is not stored')
  })

  it('never writes a secret to the order record', async () => {
    const TOKEN = 'ghp_' + 'B'.repeat(36)
    const { raw, record } = await submit(ENV())

    assert.ok(record, 'the order was stored')
    assert.ok(!raw.includes(TOKEN), 'the GitHub token value is nowhere in the stored record')
    // The key name may legitimately appear in the terms snapshot as input
    // metadata — that is a label, not a leak. What must not survive is the value.
    assert.ok(!('ghToken' in record.values), 'the secret value is stripped from the order')
    assert.ok(record.values.name, 'non-secret values are still stored')
  })

  it('keeps the secret encrypted, so an approved order can still be built', async () => {
    // stripSecrets() used to discard the token outright, which made every paid
    // order unfulfillable: the credential CI needs was gone before approval. The
    // fix is to keep it — as ciphertext only.
    const TOKEN = 'ghp_' + 'B'.repeat(36)
    const { raw, record } = await submit(ENV())

    assert.ok(record.secretsEnc, 'the secret is retained, not thrown away')
    assert.ok(!raw.includes(TOKEN), '…but only ever as ciphertext')
    assert.strictEqual(record.secretsEnc.split(':').length, 3, 'ciphertext:tag:iv, as encryptValue writes it')

    // And it must round-trip, or retaining it is pointless.
    const [ct, tag, iv] = record.secretsEnc.split(':')
    const bytes = (b64) => Uint8Array.from(Buffer.from(b64, 'base64'))
    const combined = new Uint8Array(bytes(ct).length + bytes(tag).length)
    combined.set(bytes(ct))
    combined.set(bytes(tag), bytes(ct).length)
    const key = await crypto.subtle.importKey('raw', bytes(ENCRYPTION_KEY), { name: 'AES-GCM' }, false, ['decrypt'])
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(iv) }, key, combined)

    const secrets = JSON.parse(new TextDecoder().decode(plain))
    assert.deepStrictEqual(secrets, { ghToken: TOKEN })

    // Regression pin for the layout bug: encryptValue used to slice the tag off
    // the end of iv||output, packing the 12-byte IV into the ciphertext and
    // making every value unreadable. Ciphertext must be exactly the plaintext
    // length, not plaintext+12.
    const plaintext = JSON.stringify({ ghToken: TOKEN })
    assert.strictEqual(bytes(ct).length, plaintext.length, 'the IV is not packed into the ciphertext')
  })

  it('refuses a free-tier zone the customer would get billed for', async () => {
    // asia-south1-b parses as a valid zone but is outside the Always Free
    // regions, so accepting it is the one non-recoverable mistake here.
    const { res } = await submit(ENV(), (v) => ({ ...v, zone: 'asia-south1-b' }))
    assert.strictEqual(res.status, 400, 'an out-of-region zone must not be accepted')
  })

  it('rejects an unknown service id', async () => {
    const res = await post('/api/order', { ...VALID, ids: ['does-not-exist'] })
    assert.strictEqual(res.status, 400)
  })

  it('snapshots the quoted price onto the order', async () => {
    // Read the price from the manifest rather than hardcoding it. The invariant
    // under test is "the route charges exactly what the manifest says, and freezes
    // it" — pinning a literal here would only re-test the number, and would need
    // editing on every price change (see CONTEXT.md: change the manifest, not the
    // tests). Deriving it also makes a drift between manifest and route fail here.
    const expected = MANIFESTS.find((m) => m.id === 'n8n-selfhosted').pricing.one_time
    const { record } = await submit(ENV())
    assert.strictEqual(record.quote.oneTime, expected, 'the agreed price is frozen onto the order')
    assert.ok(record.terms, 'terms are snapshotted so a later price change cannot re-price it')
  })

  it('requires a payment reference — pay first, then submit', async () => {
    // Owner decision 2026-09-28, superseding the interim /api/provision flow
    // where the reference was optional at request time.
    const { res, record } = await submit(ENV(), ({ paymentRef, ...v }) => v)
    assert.strictEqual(res.status, 400, 'an order with no payment reference is rejected')
    assert.ok(!record, 'nothing is stored without a reference')
  })
})
