// KAN-182 — the worker-native auth that shipped broken.
//
// The live bug: sign-up answered 200 with a session cookie and stored nothing.
// Every write error was swallowed, so the API looked healthy while the database
// was empty. These tests pin the parts that were wrong: the id shape, the
// credential shape, the write that must fail loudly, the session row, the
// wrong-password 401 and the forged-cookie case.
import assert from 'node:assert'
import { afterEach, beforeEach, describe, it } from 'node:test'
import { webcrypto } from 'node:crypto'
import { handleAuth, verifyAuth } from '../pages/auth.mjs'

const JWT_SECRET = 'test-only-jwt-secret-vishwakarma'
const PASSWORD = 'Pr0be-Pass-123!'
const EMAIL = 'probe@example.com'

const ENV = (extra = {}) => ({
  SUPABASE_URL: 'https://api.example.test/rest/v1',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-test',
  JWT_SECRET,
  APP_URL: 'https://vishwakarma.test',
  ...extra,
})

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/**
 * A tiny PostgREST stand-in for the three auth tables. It understands the
 * filters the auth module uses (eq / is.null / gt).
 *
 * GET answers a LIST, the way PostgREST does when the client asks for JSON:
 * an empty result is a 200 with `[]`, not an error. (A single-object GET —
 * `Accept: application/vnd.pgrst.object+json` — answers 406 when it matches
 * no row. The live deploy caught exactly that: the auth module treated the
 * 406 as a broken database and answered 500 for every sign-up.)
 *
 * It also enforces what the real database enforces: token_hash is UNIQUE, and
 * a table that does not exist is a 404, not a silent success.
 */
function db({ failClientInsert = false, failSessionInsert = false, failSessionRead = false, failClientUpdate = false } = {}) {
  const tables = { clients: [], sessions: [], magic_links: [] };
  const calls = [];

  const matches = (row, params) => {
    for (const [key, raw] of params) {
      if (key === 'limit') continue
      const dot = raw.indexOf('.')
      const op = raw.slice(0, dot)
      const value = raw.slice(dot + 1)
      if (op === 'eq' && String(row[key]) !== value) return false
      if (op === 'is' && value === 'null' && row[key] !== null && row[key] !== undefined) return false
      if (op === 'gt' && !(new Date(row[key]) > new Date(value))) return false
    }
    return true
  }

  const fetchStub = async (url, init = {}) => {
    const href = String(url)
    if (href.startsWith('https://api.resend.com/')) {
      calls.push({ table: 'email', method: init.method || 'POST', body: init.body ? JSON.parse(init.body) : null })
      return json({ id: 'email-test' })
    }

    const u = new URL(href)
    const table = u.pathname.split('/').pop()
    const method = init.method || 'GET'
    const body = init.body ? JSON.parse(init.body) : null
    calls.push({ table, method, body, params: Object.fromEntries(u.searchParams) })

    const rows = tables[table]
    // A write to a table that does not exist must fail, the way PostgREST does.
    if (!rows) return json({ code: 'PGRST205', message: `Could not find the table 'vishwakarma.${table}'` }, 404)
    if (method === 'POST') {
      if (table === 'clients' && failClientInsert) return json({ message: 'insert failed' }, 400)
      if (table === 'sessions' && failSessionInsert) return json({ message: 'insert failed' }, 400)
      if (table === 'clients' && rows.some((r) => r.email === body.email)) return json({ message: 'duplicate' }, 409)
      if (rows.some((r) => r.token_hash && r.token_hash === body.token_hash)) return json({ message: 'duplicate key' }, 409)
      rows.push(body)
      return json([body], 201)
    }
    if (method === 'GET') {
      if (table === 'sessions' && failSessionRead) return json({ message: 'read failed' }, 500)
      return json(rows.filter((r) => matches(r, u.searchParams)))
    }
    if (method === 'PATCH') {
      if (table === 'clients' && failClientUpdate) return json({ message: 'update failed' }, 500)
      const found = rows.filter((r) => matches(r, u.searchParams))
      for (const row of found) Object.assign(row, body)
      return json(found)
    }
    if (method === 'DELETE') {
      const found = rows.filter((r) => matches(r, u.searchParams))
      tables[table] = rows.filter((r) => !found.includes(r))
      return new Response(null, { status: 204 })
    }
    return json({ error: 'unsupported' }, 400)
  }

  return { tables, calls, fetchStub }
}

const post = (path, body, env = ENV()) =>
  handleAuth(new Request(`https://vishwakarma.test/api/auth${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }), env)

const cookieOf = (res) => {
  const raw = res.headers.get('set-cookie') || ''
  const match = raw.match(/__Host-vishwakarma-session=([^;]+)/)
  return match ? match[1] : null
}

async function signToken(payload, secret) {
  const b64u = (v) => Buffer.from(v).toString('base64url')
  const enc = new TextEncoder()
  const data = `${b64u(JSON.stringify({ alg: 'HS256', typ: 'JWT' }))}.${b64u(JSON.stringify(payload))}`
  const key = await webcrypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return `${data}.${b64u(await webcrypto.subtle.sign('HMAC', key, enc.encode(data)))}`
}

let realFetch
beforeEach(() => { realFetch = globalThis.fetch })
afterEach(() => { globalThis.fetch = realFetch })

describe('worker-native auth (KAN-182)', () => {
  it('signs a user up with a uuid id and a self-describing password hash', async () => {
    const store = db()
    globalThis.fetch = store.fetchStub

    const res = await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe' })

    assert.strictEqual(res.status, 200)
    assert.strictEqual(store.tables.clients.length, 1)
    const client = store.tables.clients[0]
    assert.match(client.id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
      'clients.id is a uuid column — a 32-char token never lands')
    assert.match(client.password_hash, /^pbkdf2\$\d+\$[0-9a-f]{32}\$[0-9a-f]{64}$/,
      'the hash is one self-describing string in clients.password_hash')
    assert.ok(cookieOf(res), 'the session cookie comes back')
  })

  it('answers 500 — not 200 — when the insert cannot land', async () => {
    const store = db({ failClientInsert: true })
    globalThis.fetch = store.fetchStub

    const res = await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe' })

    assert.strictEqual(res.status, 500, 'a dead cookie is worse than an error')
    assert.strictEqual(cookieOf(res), null, 'no cookie for a user that was never stored')
  })

  it('signs in with the right password and writes a sessions row', async () => {
    const store = db()
    globalThis.fetch = store.fetchStub
    await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe' })
    const before = store.tables.sessions.length

    const res = await post('/sign-in', { email: EMAIL, password: PASSWORD })

    assert.strictEqual(res.status, 200)
    assert.strictEqual(store.tables.sessions.length, before + 1)
    assert.match(store.tables.sessions.at(-1).id, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
    assert.ok(cookieOf(res))
  })

  it('answers 401 for the wrong password', async () => {
    const store = db()
    globalThis.fetch = store.fetchStub
    await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe' })
    const before = store.tables.sessions.length

    const res = await post('/sign-in', { email: EMAIL, password: 'wrong-password' })

    assert.strictEqual(res.status, 401)
    assert.strictEqual(store.tables.sessions.length, before, 'a failed sign-in creates no session')
  })

  it('resolves the session cookie to the user on a fresh request', async () => {
    const store = db()
    globalThis.fetch = store.fetchStub
    await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe' })
    const signedIn = await post('/sign-in', { email: EMAIL, password: PASSWORD })

    const user = await verifyAuth(new Request('https://vishwakarma.test/api/orders/mine', {
      headers: { Cookie: `__Host-vishwakarma-session=${cookieOf(signedIn)}` },
    }), ENV())

    assert.ok(user, 'the cookie still resolves after the response is gone')
    assert.strictEqual(user.email, EMAIL)
  })

  it('does not resolve a cookie signed with a different secret', async () => {
    const store = db()
    globalThis.fetch = store.fetchStub
    await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe' })
    const client = store.tables.clients[0]

    const forged = await signToken({ sub: client.id, exp: Math.floor(Date.now() / 1000) + 3600 }, 'some-other-secret')
    const user = await verifyAuth(new Request('https://vishwakarma.test/api/orders/mine', {
      headers: { Cookie: `__Host-vishwakarma-session=${forged}` },
    }), ENV())

    assert.strictEqual(user, null, 'a forged cookie resolves to nobody')
  })

  it('fails closed when JWT_SECRET is missing', async () => {
    const store = db()
    globalThis.fetch = store.fetchStub
    const env = ENV()
    delete env.JWT_SECRET

    const res = await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe' }, env)

    assert.strictEqual(res.status, 500)
    assert.strictEqual(cookieOf(res), null)
  })

  it('never hands the password hash to the browser', async () => {
    const store = db()
    globalThis.fetch = store.fetchStub
    await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe' })
    const signedIn = await post('/sign-in', { email: EMAIL, password: PASSWORD })

    const res = await handleAuth(new Request('https://vishwakarma.test/api/auth/session', {
      headers: { Cookie: `__Host-vishwakarma-session=${cookieOf(signedIn)}` },
    }), ENV())
    const body = await res.json()

    assert.ok(!JSON.stringify(body).includes('pbkdf2$'), 'the hash stays in the database')
  })

  it('refuses a password reset loudly when email delivery is not configured', async () => {
    const store = db()
    globalThis.fetch = store.fetchStub
    await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe' })

    const res = await post('/forget-password', { email: EMAIL })

    assert.strictEqual(res.status, 501, 'a reset that sends nothing must not answer 200')
    assert.strictEqual(store.tables.magic_links.length, 0, 'no token is issued when no mail can go out')
  })

  it('sends the reset link when email delivery is configured', async () => {
    const store = db()
    globalThis.fetch = store.fetchStub
    await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe' })

    const res = await post('/forget-password', { email: EMAIL }, ENV({ RESEND_API_KEY: 'resend-test' }))

    assert.strictEqual(res.status, 200)
    assert.strictEqual(store.tables.magic_links.length, 1)
    assert.strictEqual(store.calls.filter((c) => c.table === 'email').length, 1, 'the mail actually goes out')
  })

  it('writes a sessions row when it signs a user up', async () => {
    const store = db()
    globalThis.fetch = store.fetchStub

    await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe' })

    assert.strictEqual(store.tables.sessions.length, 1, 'a cookie without a session row is the bug')
    assert.ok(store.tables.sessions[0].token_hash, 'the session row stores the token hash')
  })

  it('answers 500 — not 200 — when the session insert cannot land', async () => {
    const store = db({ failSessionInsert: true })
    globalThis.fetch = store.fetchStub

    const res = await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe' })

    assert.strictEqual(res.status, 500, 'a cookie for a session that was never stored is the bug')
    assert.strictEqual(cookieOf(res), null)
  })

  it('gives every session its own token', async () => {
    // sessions.token_hash is UNIQUE. Two sessions minted in the same clock
    // second used to be byte-identical, so the second sign-in died with a 409
    // and answered 500.
    const store = db()
    globalThis.fetch = store.fetchStub
    await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe' })

    const first = await post('/sign-in', { email: EMAIL, password: PASSWORD })
    const second = await post('/sign-in', { email: EMAIL, password: PASSWORD })

    assert.strictEqual(first.status, 200)
    assert.strictEqual(second.status, 200)
    assert.notStrictEqual(cookieOf(first), cookieOf(second))
    assert.strictEqual(store.tables.sessions.length, 3)
    assert.strictEqual(new Set(store.tables.sessions.map((s) => s.token_hash)).size, 3, 'every token hash is distinct')
  })

  it('revokes the session on sign-out', async () => {
    const store = db()
    globalThis.fetch = store.fetchStub
    await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe' })
    const signedIn = await post('/sign-in', { email: EMAIL, password: PASSWORD })
    const cookie = `__Host-vishwakarma-session=${cookieOf(signedIn)}`

    const out = await handleAuth(new Request('https://vishwakarma.test/api/auth/sign-out', {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: '{}',
    }), ENV())
    assert.strictEqual(out.status, 200)

    const user = await verifyAuth(new Request('https://vishwakarma.test/api/orders/mine', {
      headers: { Cookie: cookie },
    }), ENV())
    assert.strictEqual(user, null, 'a signed-out cookie authenticates nobody')
  })

  it('invalidates every session when the password is reset', async () => {
    const store = db()
    globalThis.fetch = store.fetchStub
    await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe' })
    const signedIn = await post('/sign-in', { email: EMAIL, password: PASSWORD })
    const cookie = `__Host-vishwakarma-session=${cookieOf(signedIn)}`

    const sent = await post('/forget-password', { email: EMAIL }, ENV({ RESEND_API_KEY: 'resend-test' }))
    assert.strictEqual(sent.status, 200)
    const mail = store.calls.filter((c) => c.table === 'email').at(-1)
    const token = /token=([^"&]+)/.exec(mail.body.html)[1]

    const reset = await post('/reset-password', { token, password: 'N3w-Pass-456!' }, ENV({ RESEND_API_KEY: 'resend-test' }))
    assert.strictEqual(reset.status, 200)

    const user = await verifyAuth(new Request('https://vishwakarma.test/api/orders/mine', {
      headers: { Cookie: cookie },
    }), ENV())
    assert.strictEqual(user, null, 'the old cookie must not survive a password reset')
  })

  it('refuses a reset token that was already used', async () => {
    const store = db()
    globalThis.fetch = store.fetchStub
    await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe' })
    await post('/forget-password', { email: EMAIL }, ENV({ RESEND_API_KEY: 'resend-test' }))
    const mail = store.calls.filter((c) => c.table === 'email').at(-1)
    const token = /token=([^"&]+)/.exec(mail.body.html)[1]

    const first = await post('/reset-password', { token, password: 'N3w-Pass-456!' }, ENV({ RESEND_API_KEY: 'resend-test' }))
    const second = await post('/reset-password', { token, password: 'N3w-Pass-789!' }, ENV({ RESEND_API_KEY: 'resend-test' }))

    assert.strictEqual(first.status, 200)
    assert.strictEqual(second.status, 400, 'a reset token is single use')
  })

  it('hands the reset link back when the password write fails', async () => {
    const store = db({ failClientUpdate: true })
    globalThis.fetch = store.fetchStub
    await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe' })
    await post('/forget-password', { email: EMAIL }, ENV({ RESEND_API_KEY: 'resend-test' }))
    const mail = store.calls.filter((c) => c.table === 'email').at(-1)
    const token = /token=([^"&]+)/.exec(mail.body.html)[1]

    const res = await post('/reset-password', { token, password: 'N3w-Pass-456!' }, ENV({ RESEND_API_KEY: 'resend-test' }))

    assert.strictEqual(res.status, 500)
    assert.strictEqual(store.tables.magic_links[0].used_at, null, 'the link still works for a retry')
  })

  it('rejects a password that is not a usable string', async () => {
    const store = db()
    globalThis.fetch = store.fetchStub

    const short = await post('/sign-up', { email: EMAIL, password: 'short', name: 'Probe' })
    const numeric = await post('/sign-up', { email: EMAIL, password: 12345678, name: 'Probe' })

    assert.strictEqual(short.status, 400)
    assert.strictEqual(numeric.status, 400, 'a numeric password would register and then never verify')
    assert.strictEqual(store.tables.clients.length, 0)
  })

  it('stores the company in company_name', async () => {
    const store = db()
    globalThis.fetch = store.fetchStub

    await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe Person', company: 'Probe Ltd' })

    assert.strictEqual(store.tables.clients[0].name, 'Probe Person')
    assert.strictEqual(store.tables.clients[0].company_name, 'Probe Ltd')
  })

  it('is loud when the session read fails', async () => {
    const store = db({ failSessionRead: true })
    globalThis.fetch = store.fetchStub
    await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe' })
    const signedIn = await post('/sign-in', { email: EMAIL, password: PASSWORD })

    const res = await handleAuth(new Request('https://vishwakarma.test/api/auth/session', {
      headers: { Cookie: `__Host-vishwakarma-session=${cookieOf(signedIn)}` },
    }), ENV())

    assert.strictEqual(res.status, 500, 'a database blip must not read as a silent sign-out')
  })

  it('never hands the password hash to the browser in any response', async () => {
    const store = db()
    globalThis.fetch = store.fetchStub
    const signedUp = await post('/sign-up', { email: EMAIL, password: PASSWORD, name: 'Probe' })
    const signedIn = await post('/sign-in', { email: EMAIL, password: PASSWORD })

    const res = await handleAuth(new Request('https://vishwakarma.test/api/auth/session', {
      headers: { Cookie: `__Host-vishwakarma-session=${cookieOf(signedIn)}` },
    }), ENV())
    const bodies = [
      await signedUp.text(),
      await signedIn.text(),
      await res.text(),
    ]

    for (const body of bodies) {
      assert.ok(!body.includes('pbkdf2$'), 'the hash stays in the database')
      assert.ok(!body.includes(store.tables.clients[0].password_hash), 'not even under another name')
    }
  })
})
