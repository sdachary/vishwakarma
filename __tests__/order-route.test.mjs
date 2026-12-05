import assert from 'node:assert'
import { describe, it } from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import worker from '../pages/_worker.js'
import { sessionCookie, localUserResponse, localSessionResponse, isLocalUserLookup, isLocalSessionLookup, TEST_JWT_SECRET } from './local-auth-helper.mjs'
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

/**
 * In-memory stand-in for the KV binding — only the surface the order route uses.
 *
 * The Workers KV knows four types — text, json, arrayBuffer and stream — and
 * throws "Unknown response type" for anything else. The first version of this
 * mock invented a 'number' type and accepted a number in put(), which hid two
 * live P0s: checkRateLimit wrote its counter as a number, and then read it
 * back with get(key, 'number') — a type the real KV does not have, so every
 * repeat request threw and returned a bare 500. A permissive test double is
 * worse than no test, because it reports green on broken code.
 */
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

// AES-256-GCM key, base64 of 32 bytes — the shape getEncryptionKey() expects.
// Needed because the order route encrypts secret inputs before storing them.
const ENCRYPTION_KEY = Buffer.from('v'.repeat(32), 'utf8').toString('base64')

const ENV = () => ({ RESOURCES: kv(), ADMIN_PASSWORD: 'test-admin-pw', ENCRYPTION_KEY, JWT_SECRET: TEST_JWT_SECRET })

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
    machine: 'e2-micro',
    sshPubkey: 'ssh-ed25519 ' + 'A'.repeat(43),
    ghUser: 'asharao',
    ghToken: 'ghp_' + 'B'.repeat(36),
    backupRepo: 'https://github.com/asharao/backups',
    saEmail: 'n8n@proj-asha-automation.iam.gserviceaccount.com',
    saKey: '-----BEGIN PRIVATE KEY-----\n' + 'C'.repeat(43) + '\n-----END PRIVATE KEY-----\n',
    hostname: 'n8n.asha.dev',
    tunnelToken: 'eyJhZG1pbiI6' + 'D'.repeat(40),
    n8nEncryptionKey: 'E'.repeat(43) + '=',
    contactPref: 'auto',
    paymentRef: 'UTR123456789',
    consent: true,
    terms: true,
  },
}

const post = (path, body, env = ENV()) =>
  worker.fetch(new Request(`https://vishwakarma.test${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Admin-Secret': 'test-admin-pw' },
    body: JSON.stringify(body),
  }), env)

const get = (path, env = ENV(), admin = true) =>
  worker.fetch(new Request(`https://vishwakarma.test${path}`, {
    headers: admin ? { 'X-Admin-Secret': 'test-admin-pw' } : {},
  }), env)

const anon = (path, body, env = ENV()) =>
  worker.fetch(new Request(`https://vishwakarma.test${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }), env)

/** Submit VALID and hand back the stored order record, raw and parsed. */
async function submit(env = ENV(), mutate = (v) => v) {
  const res = await post('/api/order', { ...VALID, values: mutate({ ...VALID.values }) }, env)
  const body = await res.json()
  const raw = body.orderId ? env.RESOURCES.entries()['order:' + body.orderId] : null
  return { res, body, raw, record: raw ? JSON.parse(raw) : null }
}

describe('GET /api/catalog', () => {
  const catalog = async (id = 'n8n-selfhosted') => {
    const res = await worker.fetch(new Request('https://vishwakarma.test/api/catalog'), ENV())
    const services = (await res.json()).services
    // Pin the service under test: with several services published, services[0]
    // is build order, not a contract. The picker test below covers discovery.
    return services.find((s) => s.id === id)
  }

  it('publishes every service with a form', async () => {
    const res = await worker.fetch(new Request('https://vishwakarma.test/api/catalog'), ENV())
    const services = (await res.json()).services
    assert.ok(services.length >= 2, 'gcp and oci services both published')
    for (const s of services) {
      assert.ok(s.orderForm?.length, `${s.id} ships a form`)
      assert.ok(s.orderForm.every((i) => i.group), `${s.id}: no field left ungrouped`)
    }
  })

  it('forwards field examples so the form can show a placeholder', async () => {
    // renderForm reads service.inputs; field() reads input.example. Both lists
    // are mapped in the Worker, and either one dropping the field leaves a
    // permanently blank placeholder — invisible to source-level tests.
    const svc = await catalog()
    for (const list of ['inputs', 'orderForm']) {
      const name = svc[list].find((i) => i.key === 'name')
      assert.ok(name?.example, `${list}: name input carries an example in /api/catalog`)
    }
    for (const i of svc.inputs) {
      if (['text', 'textarea', 'email'].includes(i.type) && i.example) {
        assert.ok(i.example.trim() && i.example.length <= 120, `${i.key}: short example`)
      }
      if (i.guide) assert.match(i.guide, /^[a-z0-9-]+$/, `${i.key}: guide anchor`)
    }
  })

  it('groups n8n variants under one product for the picker', async () => {
    // Product-first UX: the page asks product, then cloud. If the two n8n
    // services ever drift to different product ids, the picker shows two
    // near-duplicate products instead of one cloud choice.
    const res = await worker.fetch(new Request('https://vishwakarma.test/api/catalog'), ENV())
    const services = (await res.json()).services
    const n8n = services.filter((s) => s.product?.id === 'n8n')
    assert.strictEqual(n8n.length, 2, 'both clouds grouped under product n8n')
    for (const s of n8n) {
      assert.ok(s.variantLabel, `${s.id} names its variant for the cloud card`)
      assert.strictEqual(s.pricing.oneTime, 1499800, `${s.id}: same box class, same fee`)
    }
  })

  it('renders every manifest group instead of dropping unknown ones', async () => {
    // Regression pin: when the second service arrived with group
    // 'Your Oracle Cloud', the page's hardcoded GROUP_ORDER silently dropped
    // all 8 of its fields — no error, just a form missing its cloud section.
    // Groups render in story order first, then any manifest group the page
    // does not know yet, so a new cloud can never vanish without a trace.
    const root = join(dirname(fileURLToPath(import.meta.url)), '..')
    const page = readFileSync(join(root, 'pages/order.html'), 'utf8')
    assert.ok(page.includes('[...grouped.keys()]'), 'unknown groups render after known ones')
    const groups = new Set(MANIFESTS.flatMap((m) => m.inputs.map((i) => i.group || 'Details')))
    for (const g of groups) {
      assert.ok(page.includes(`'${g}'`), `group "${g}" has a story note on the page`)
    }
  })

  it('speaks for the whole catalogue, not for n8n alone', async () => {
    // The static header is what every product's order page shows first — while
    // loading, with JS off, and above the picker. It used to hardcode n8n on
    // every other service's page, and the picker repeated its own question
    // underneath. The form now opens with what happens next, the button
    // carries the number, and the success screen walks the same beats.
    const root = join(dirname(fileURLToPath(import.meta.url)), '..')
    const page = readFileSync(join(root, 'pages/order.html'), 'utf8')

    assert.ok(page.includes('<h1>What do you want to run?</h1>'), 'the umbrella question is the page headline')
    assert.ok(!page.includes('Your n8n, on your cloud'), 'no hardcoded product above the form')
    assert.ok(!page.includes('Self-hosted n8n</p>'), 'the eyebrow is generic too')

    assert.ok(page.includes('What happens next'), 'the form opens with the three beats')
    assert.ok(page.includes('Nothing is built until your payment reference matches'), 'the paid path says what payment is for')
    assert.ok(page.includes('Free — there is nothing to pay'), 'the free path has no payment beat')

    assert.ok(page.includes('Place order — ${'), 'the submit button carries the total')
    assert.ok(page.includes('Payment matched'), 'the success screen walks the paid path')
    assert.ok(page.includes('Your setup guide arrives by email the moment it is released'), 'and the free path')
  })

  it('publishes a form containing every field the order route demands', async () => {
    // The order page renders from this list. If it and validateInputs disagree, a
    // customer fills in what the form shows and gets rejected at submit for a
    // field they were never shown — so the coupling is asserted, not assumed.
    const form = await catalog()
    const keys = new Set(form.orderForm.map((i) => i.key))
    for (const key of Object.keys(VALID.values)) {
      assert.ok(keys.has(key), `order form is missing "${key}"`)
    }
    assert.ok(form.orderForm.some((i) => i.key === 'paymentRef' && i.required),
      'the payment reference is on the form, and required')
    assert.ok(form.orderForm.some((i) => i.key === 'consent' && i.required))
  })

  it('publishes a guide service at the setup fee, with its anchor and a demanded UTR', async () => {
    const s = await catalog('adblock')
    assert.ok(s, 'adblock is published')
    assert.strictEqual(s.pricing.oneTime, 49900, 'guides cost the ₹499 setup fee (owner, 2026-10-15)')
    assert.strictEqual(s.guide, 'nextdns', 'the catalogue carries the delivery anchor')
    const pay = s.orderForm.find((i) => i.key === 'paymentRef')
    assert.strictEqual(pay?.required, true, 'the fee makes it a cart that costs money — the reference is on the form')
    assert.ok(s.orderForm.some((i) => i.key === 'consent' && i.required), 'consent is never waived')
  })

  it('carries the pattern and group the page needs to render the field', async () => {
    const form = await catalog()
    const hostname = form.orderForm.find((i) => i.key === 'hostname')
    assert.ok(hostname.pattern, 'a patterned field ships its pattern, so the browser can check it')
    assert.ok(hostname.group, 'every field says which fieldset it belongs in')
    assert.ok(form.orderForm.every((i) => i.group), 'no field is left ungrouped')

    const machine = form.orderForm.find((i) => i.key === 'machine')
    assert.strictEqual(machine.type, 'radio', 'an exclusive choice renders as option cards, not a dropdown')
    assert.ok(machine.optionDetails?.['e2-micro']?.benefit, 'each choice ships its benefit')
    assert.ok(machine.optionDetails?.['e2-micro']?.tradeoff, 'each choice ships its tradeoff')
  })

  it('carries the guide help the page needs to render the field', async () => {
    // The order page renders "How to get this" links, inline steps and command
    // blocks purely from these tables. If the catalog drops them, fields go
    // back to bare hints and a fresh user is stranded — so the coupling is
    // asserted, not assumed.
    const form = await catalog()
    const key = form.orderForm.find((i) => i.key === 'n8nEncryptionKey')
    assert.strictEqual(key.guide, 'n8n-encryption-key', 'the encryption field links its guide section')
    assert.ok(key.steps?.length >= 3, 'inline steps ship for the common case')
    assert.strictEqual(key.command?.run, 'openssl rand -base64 32', 'the copy button copies something real')
    for (const field of ['saKey', 'tunnelToken', 'sshPubkey', 'ghToken', 'backupRepo']) {
      const input = form.orderForm.find((i) => i.key === field)
      assert.ok(input.guide, `${field} links a guide section`)
      assert.ok(input.steps?.length, `${field} ships inline steps`)
    }
  })

  it('never publishes a secret hint that would carry the value', async () => {
    const form = await catalog()
    assert.ok(form.orderForm.filter((i) => i.type === 'secret').length >= 4)
    assert.ok(!JSON.stringify(form).includes(ENCRYPTION_KEY), 'no key material in the public catalogue')
  })
})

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

  it('enforces terms acceptance server-side, separately from privacy', async () => {
    // Privacy consent and terms acceptance are two different agreements. Ticking
    // one must never satisfy the other — otherwise the terms tick is theatre.
    const { res, record } = await submit(ENV(), (v) => ({ ...v, terms: false }))
    assert.strictEqual(res.status, 400)
    assert.ok(!record, 'a submission without terms acceptance is not stored')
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
    // order unfulfillable: the credential the fulfiller needs was gone before
    // approval. The fix is to keep it — as ciphertext only.
    const { raw, record } = await submit(ENV())

    assert.ok(record.secretsEnc, 'the secret is retained, not thrown away')
    assert.strictEqual(record.secretsEnc.split(':').length, 3, 'ciphertext:tag:iv, as encryptValue writes it')

    // Derived from the manifest, not hand-listed: fulfilment needs the service
    // account key, the tunnel token and the n8n encryption key, and a test that
    // named only the GitHub token would pass while those three silently vanished.
    const expected = Object.fromEntries(
      MANIFESTS.find((m) => m.id === 'n8n-selfhosted')
        .inputs.filter((i) => i.type === 'secret')
        .map((i) => [i.key, VALID.values[i.key]]),
    )
    assert.deepStrictEqual(Object.keys(expected).sort(),
      ['ghToken', 'n8nEncryptionKey', 'saKey', 'tunnelToken'])

    for (const value of Object.values(expected)) {
      assert.ok(!raw.includes(value), '…but only ever as ciphertext')
    }

    // And it must round-trip, or retaining it is pointless.
    const [ct, tag, iv] = record.secretsEnc.split(':')
    const bytes = (b64) => Uint8Array.from(Buffer.from(b64, 'base64'))
    const combined = new Uint8Array(bytes(ct).length + bytes(tag).length)
    combined.set(bytes(ct))
    combined.set(bytes(tag), bytes(ct).length)
    const key = await crypto.subtle.importKey('raw', bytes(ENCRYPTION_KEY), { name: 'AES-GCM' }, false, ['decrypt'])
    const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes(iv) }, key, combined)

    assert.deepStrictEqual(JSON.parse(new TextDecoder().decode(plain)), expected)

    // Regression pin for the layout bug: encryptValue used to slice the tag off
    // the end of iv||output, packing the 12-byte IV into the ciphertext and
    // making every value unreadable. Ciphertext must be exactly the plaintext
    // length, not plaintext+12.
    assert.strictEqual(bytes(ct).length, JSON.stringify(expected).length,
      'the IV is not packed into the ciphertext')
  })

  it('accepts an out-of-region zone but records the cost disclosure', async () => {
    // Reversed 2026-09-28. This used to be a hard 400: the engine refused a zone
    // outside the free-tier regions. We now comply with the requirement — our job is
    // the setup, the cloud is theirs — so the order must go through, and the cost must
    // be written onto the order so the disclosure exists even if the page never showed it.
    const { res, record } = await submit(ENV(), (v) => ({ ...v, zone: 'asia-south1-b' }));
    assert.strictEqual(res.status, 200, "a paid region is the customer's choice, not a rejection");
    assert.ok(record.costWarnings.some((w) => /asia-south1/.test(w)),
      'the billed region must be disclosed on the order record');
  });

  it('currently sells only the approved free-tier machine', async () => {
    // Q1-C: paid options are implemented but hidden until their prices are final.
    // The public order route must reject an unapproved option rather than price it.
    const free = await submit(ENV(), (v) => ({ ...v, machine: 'e2-micro' }));
    assert.strictEqual(free.res.status, 200);
    assert.deepStrictEqual(free.record.costWarnings, [], 'the free box costs the customer nothing');

    const hidden = await submit(ENV(), (v) => ({ ...v, machine: 'e2-medium' }));
    assert.strictEqual(hidden.res.status, 400, 'an unapproved paid option cannot be ordered');
    assert.ok(!hidden.record, 'nothing is stored for an unapproved option');
  });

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

  it('places a guide order at the setup fee — payment first, still held for a human', async () => {
    // The counterpart to the rule above: paymentRef is demanded only when the
    // cart costs money (owner: the eight guide services carry the ₹499 setup
    // fee, 2026-10-15). No offer evidence exists for the guides, so approval
    // stays a human step — the fee does not turn them into auto-releases.
    const env = ENV()
    const res = await post('/api/order', {
      ids: ['adblock'],
      values: { name: 'Asha Rao', email: 'asha@example.com', contactPref: 'auto', consent: true, terms: true, paymentRef: 'UTR1234567890' },
    }, env)
    const body = await res.json()
    assert.strictEqual(res.status, 200, `a paid order with a reference must be accepted: ${JSON.stringify(body)}`)
    assert.ok(body.orderId, 'it is accepted')
    assert.strictEqual(body.status, 'pending_approval', 'the setup fee is not auto-release')
    assert.strictEqual(body.quote.oneTime, 49900, 'it costs the ₹499 setup fee')
    const record = JSON.parse(env.RESOURCES.entries()['order:' + body.orderId])
    assert.strictEqual(record.paymentRef, 'UTR1234567890', 'the reference was collected')
  })
})

describe('POST /api/quote', () => {
  it('returns the displayed price with its provider-cost warnings', async () => {
    const res = await post('/api/quote', {
      ids: ['n8n-selfhosted'],
      values: { machine: 'e2-micro', zone: 'asia-south1-a' },
    })
    const body = await res.json()

    assert.strictEqual(res.status, 200)
    assert.strictEqual(body.oneTime, MANIFESTS.find((m) => m.id === 'n8n-selfhosted').pricing.one_time)
    assert.ok(body.warnings.some((w) => /asia-south1/.test(w)), 'the page must show the billed region beside the price')
  })
})

describe('POST /api/propose', () => {
  it('ranks placements without creating anything', async () => {
    const res = await post('/api/propose', { requirements: [{ product: 'n8n' }] })
    const body = await res.json()

    assert.strictEqual(res.status, 200)
    assert.ok(body.placements.length >= 2, 'defaults plus an all-free placement')
    assert.ok(body.placements.every((p) => Array.isArray(p.lines) && typeof p.vayaOneTime === 'number'))
  })

  it('rejects unresolvable requirements instead of guessing', async () => {
    const res = await post('/api/propose', { requirements: [{ product: 'nope' }] })
    assert.strictEqual(res.status, 400)
    const body = await res.json()
    assert.ok(body.error.details.errors.length, 'the UI gets something to show')
  })

  it('requires at least one requirement', async () => {
    const res = await post('/api/propose', { requirements: [] })
    assert.strictEqual(res.status, 400)
  })
})

describe('GET /api/orders', () => {
  it('refuses an unauthenticated caller without naming any order', async () => {
    const env = ENV()
    await submit(env)
    const res = await get('/api/orders?status=pending_approval', env, false)
    const body = await res.json()

    assert.strictEqual(res.status, 401)
    assert.ok(!('orders' in body), 'an unauthorised call must not receive order metadata')
  })

  it('shows the UTR and amount without exposing secrets or full values', async () => {
    const env = ENV()
    const { body: placed } = await submit(env)
    const res = await get('/api/orders?status=pending_approval', env)
    const body = await res.json()

    assert.strictEqual(res.status, 200)
    assert.strictEqual(body.count, 1)
    const order = body.orders[0]
    assert.strictEqual(order.id, placed.orderId)
    assert.strictEqual(order.paymentRef, VALID.values.paymentRef)
    assert.strictEqual(order.quote.oneTime, order.quote.oneTime)
    assert.deepStrictEqual(order.selection, {
      project: VALID.values.project,
      zone: VALID.values.zone,
      machine: VALID.values.machine,
      hostname: VALID.values.hostname,
    })
    const serialized = JSON.stringify(order)
    for (const secret of [VALID.values.saKey, VALID.values.tunnelToken, VALID.values.ghToken, VALID.values.n8nEncryptionKey]) {
      assert.ok(!serialized.includes(secret.slice(0, 12)), 'no credential fragment may leave the server')
    }
    assert.ok(!('values' in order || 'secretsEnc' in order), 'the queue carries operational fields, not the order payload')
  })

  it('filters by status and rejects an unknown queue', async () => {
    const env = ENV()
    await submit(env)
    const approved = await get('/api/orders?status=approved', env)
    assert.deepStrictEqual((await approved.json()).orders, [])

    const bad = await get('/api/orders?status=unpaid', env)
    assert.strictEqual(bad.status, 400)
  })
})

describe('POST /api/order/reject and /api/order/request-info', () => {
  it('refuses both routes to unauthenticated callers', async () => {
    const env = ENV()
    const { body: placed } = await submit(env)
    for (const path of ['/api/order/reject', '/api/order/request-info']) {
      const res = await anon(path, { orderId: placed.orderId, reason: 'x', message: 'x' }, env)
      assert.strictEqual(res.status, 401, `${path} must be admin-only`)
    }
  })

  it('rejects a held order terminally: nothing may approve or build from it', async () => {
    const env = ENV()
    const { body: placed } = await submit(env)
    const rejected = await post('/api/order/reject', { orderId: placed.orderId, reason: 'UTR matches no payment' }, env)
    assert.strictEqual(rejected.status, 200)
    assert.strictEqual((await rejected.json()).status, 'rejected')

    const record = JSON.parse(env.RESOURCES.entries()['order:' + placed.orderId])
    assert.strictEqual(record.status, 'rejected')
    assert.ok(record.message.includes('UTR'), 'the reason is stored where the customer can read it')

    const approve = await post('/api/order/approve', { orderId: placed.orderId }, env)
    assert.strictEqual(approve.status, 409, 'a rejected order can never be approved')
  })

  it('holds an order for info, shows the message publicly, and lets approval resume', async () => {
    const env = ENV()
    const { body: placed } = await submit(env)

    const empty = await post('/api/order/request-info', { orderId: placed.orderId, message: '  ' }, env)
    assert.strictEqual(empty.status, 400, 'an empty question helps nobody')

    const held = await post('/api/order/request-info', { orderId: placed.orderId, message: 'UTR is unreadable' }, env)
    assert.strictEqual(held.status, 200)

    // The customer reads the message in the public status lookup — no secrets,
    // just the state and the one sentence they need to act on.
    const lookup = await worker.fetch(new Request(`https://vishwakarma.test/api/order/${placed.orderId}`), env)
    const seen = await lookup.json()
    assert.strictEqual(seen.status, 'needs_info')
    assert.strictEqual(seen.message, 'UTR is unreadable')
    assert.ok(!('paymentRef' in seen), 'the lookup still leaks nothing else')

    // Info arrived out of band; approval resumes without a corrected re-order.
    const approve = await post('/api/order/approve', { orderId: placed.orderId }, env)
    assert.strictEqual(approve.status, 200)
  })

  it('refuses to reject or question an order that already left the held state', async () => {
    const env = ENV()
    const { body: placed } = await submit(env)
    await post('/api/order/approve', { orderId: placed.orderId }, env)

    const reject = await post('/api/order/reject', { orderId: placed.orderId, reason: 'too late' }, env)
    assert.strictEqual(reject.status, 409, 'an approved order cannot be rejected into limbo')
    const ask = await post('/api/order/request-info', { orderId: placed.orderId, message: 'too late' }, env)
    assert.strictEqual(ask.status, 409)
  })
})

describe('customer portal: own orders and change requests', () => {
  // Local auth: a signed session cookie plus a PostgREST `clients` lookup
  // resolves the user. Everything else (mail relay) keeps failing as elsewhere.
  let currentEmail = ''
  const withSession = async (email, fn) => {
    const real = globalThis.fetch
    currentEmail = email
    globalThis.fetch = async (url) => {
      if (isLocalUserLookup(url)) return localUserResponse(email)
      if (isLocalSessionLookup(url)) return localSessionResponse()
      return new Response('{"error":"unauthorized"}', { status: 401, headers: { 'content-type': 'application/json' } })
    }
    try { return await fn() } finally { globalThis.fetch = real; currentEmail = '' }
  }
  const sessionGet = async (path, env) =>
    worker.fetch(new Request(`https://vishwakarma.test${path}`, {
      headers: { Cookie: await sessionCookie(currentEmail) },
    }), env)
  const sessionPost = async (path, body, env) =>
    worker.fetch(new Request(`https://vishwakarma.test${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: await sessionCookie(currentEmail) },
      body: JSON.stringify(body),
    }), env)

  it('refuses the portal to anyone without a session', async () => {
    const env = ENV()
    await submit(env)
    assert.strictEqual((await get('/api/orders/mine', env, false)).status, 401)
    assert.strictEqual((await anon('/api/change-requests', {}, env)).status, 401)
  })

  it('shows a customer exactly their own orders, sanitized', async () => {
    const env = ENV()
    const { body: mine } = await submit(env)
    await submit(env, (v) => ({ ...v, email: 'bob@example.com', name: 'Bob' }))
    await withSession('asha@example.com', async () => {
      const res = await sessionGet('/api/orders/mine', env)
      assert.strictEqual(res.status, 200)
      const body = await res.json()
      assert.strictEqual(body.count, 1, 'one email sees one order, never another’s')
      assert.strictEqual(body.orders[0].id, mine.orderId)
      assert.strictEqual(body.orders[0].paymentRef, VALID.values.paymentRef, 'their own UTR is theirs to see')
      const serialized = JSON.stringify(body.orders[0])
      assert.ok(!serialized.includes(VALID.values.ghToken.slice(0, 12)), 'no credential fragment')
      assert.ok(!('values' in body.orders[0] || 'secretsEnc' in body.orders[0]))
    })
  })

  it('takes change requests only on your own orders, with a real question', async () => {
    const env = ENV()
    const { body: placed } = await submit(env)
    await withSession('mallory@example.com', async () => {
      const res = await sessionPost('/api/change-requests',
        { orderId: placed.orderId, kind: 'modify', details: 'snoop' }, env)
      // 404, not 403: someone else's order id is none of their business.
      assert.strictEqual(res.status, 404)
    })
    await withSession('asha@example.com', async () => {
      const badKind = await sessionPost('/api/change-requests',
        { orderId: placed.orderId, kind: 'destroy', details: 'wipe it' }, env)
      assert.strictEqual(badKind.status, 400, 'decommission is not a dropdown option')
      const empty = await sessionPost('/api/change-requests',
        { orderId: placed.orderId, kind: 'question', details: '  ' }, env)
      assert.strictEqual(empty.status, 400, 'an empty question helps nobody')

      const ok = await sessionPost('/api/change-requests',
        { orderId: placed.orderId, kind: 'modify', details: 'Point backups at a new repo' }, env)
      assert.strictEqual(ok.status, 200)
      const stored = JSON.parse(env.RESOURCES.entries()['change:' + (await ok.json()).id])
      assert.strictEqual(stored.status, 'open')
      assert.strictEqual(stored.email, 'asha@example.com')
    })
  })

  it('lists change requests to admins only', async () => {
    const env = ENV()
    const { body: placed } = await submit(env)
    await withSession('asha@example.com', async () => {
      await sessionPost('/api/change-requests',
        { orderId: placed.orderId, kind: 'question', details: 'When will it be live?' }, env)
    })
    assert.strictEqual((await get('/api/change-requests', env, false)).status, 401)
    const res = await get('/api/change-requests', env)
    const body = await res.json()
    assert.strictEqual(body.count, 1)
    assert.strictEqual(body.changes[0].details, 'When will it be live?')
  })
})

describe('rate limiting survives more than one request', () => {
  // Live P0, found against the deployed worker on 2026-09-28 and not caught by the
  // tests above because the KV mock accepted whatever checkRateLimit() put()ed.
  // Writing the counter as a number meant get(key, 'number') had a non-string to
  // parse on the second call, and the customer saw a bare 500 instead of an order.
  //
  // The first request in a window is the only one that ever worked. A customer who
  // fat-fingered a field and resubmitted was done — retrying could never succeed.
  it('serves every order in the window, then answers 429 — never 500', async () => {
    const env = ENV()
    const statuses = []
    for (let i = 0; i < 12; i++) {
      const { res } = await submit(env)
      statuses.push(res.status)
    }

    assert.ok(!statuses.includes(500),
      `no request may 500 — got ${statuses.join(',')}`)
    assert.ok(statuses.every((s) => s === 200 || s === 429),
      `every response is an order or a rate limit — got ${statuses.join(',')}`)
    assert.ok(statuses.includes(429),
      `the limiter actually engages — got ${statuses.join(',')}`)
    assert.strictEqual(statuses.filter((s) => s === 200).length, 10,
      'the documented 10-per-window budget is served, no more and no fewer')
    assert.strictEqual(statuses[statuses.length - 1], 429,
      'the limit holds for the rest of the window once reached')
  })
})
