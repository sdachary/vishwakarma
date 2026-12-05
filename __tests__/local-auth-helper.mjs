// Local auth test helper: builds the same HS256 session JWT that pages/auth.mjs
// verifies, and answers the PostgREST `clients` lookup it uses to resolve the
// user. The old suites stubbed /api/auth/session (Better-Auth) which no longer
// exists — see the decommission on 2026-12-01.
import { webcrypto } from 'node:crypto'

const enc = new TextEncoder()
const b64u = (v) => Buffer.from(v).toString('base64url')

// The app signs with env.JWT_SECRET and fails closed without it. Tests supply
// the same value through their ENV, so the cookie and the worker agree.
export const TEST_JWT_SECRET = 'test-only-jwt-secret-vishwakarma'

export async function sessionCookie(email, id = 'u-test') {
  const header = { alg: 'HS256', typ: 'JWT' }
  const now = Math.floor(Date.now() / 1000)
  const payload = { sub: id, email, exp: now + 3600, iat: now }
  const data = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`
  const key = await webcrypto.subtle.importKey('raw', enc.encode(TEST_JWT_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = b64u(await webcrypto.subtle.sign('HMAC', key, enc.encode(data)))
  return `__Host-vishwakarma-session=${data}.${sig}`
}

export function localUserResponse(email, id = 'u-test') {
  return new Response(JSON.stringify({ id, email, email_verified: true }),
    { headers: { 'content-type': 'application/json' } })
}

export const isLocalUserLookup = (url) => String(url).includes('/rest/v1/clients')
