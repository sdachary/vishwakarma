// Vishwakarma Worker-native auth — replaces Better-Auth proxy (decommissioned 2026-12-01).
// Uses Supabase (PostgREST) for user storage, JWT for sessions.

const APP = 'vishwakarma';
const JWT_EXPIRY = 7 * 86400; // 7 days
const COOKIE_NAME = '__Host-vishwakarma-session';
const PBKDF2_ITERATIONS = 100_000;
const MAX_PBKDF2_ITERATIONS = 1_000_000;
// A well-formed hash that no password matches. A sign-in for an unknown email
// still runs one PBKDF2 against it, so the answer takes the same time whether
// or not the account exists.
const DUMMY_PASSWORD_HASH = 'pbkdf2$100000$0000000000000000000000000000000000000000000000000000000$0000000000000000000000000000000000000000000000000000000000000000';
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_LENGTH = 200;

const enc = new TextEncoder();
const nowIso = () => new Date().toISOString();

function base64url(input) {
  const str = Buffer.isBuffer(input) ? input.toString('base64') : Buffer.from(input).toString('base64');
  return str.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64urlDecode(input) {
  const padded = input + '='.repeat((4 - (input.length % 4)) % 4);
  return Buffer.from(padded.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function randomHex(bytes) {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return [...raw].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// The browser's own check is not a check. A password that is not a string
// (a number, say) would register and then never verify — the account would be
// locked the moment it was created.
function validPassword(password) {
  return typeof password === 'string'
    && password.length >= MIN_PASSWORD_LENGTH
    && password.length <= MAX_PASSWORD_LENGTH;
}

async function hash(value) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// One self-describing string in clients.password_hash:
// pbkdf2$<iterations>$<salt>$<hash>
async function hashPassword(password, salt = randomHex(16), iterations = PBKDF2_ITERATIONS) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations, hash: 'SHA-256' }, key, 256
  );
  const digest = [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `pbkdf2$${iterations}$${salt}$${digest}`;
}

async function verifyPassword(row, password) {
  const stored = row?.password_hash;
  if (!stored || typeof password !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') return false;
  const iterations = Number(parts[1]);
  const salt = parts[2];
  const expected = parts[3];
  // The iteration count comes out of the database, so it gets a ceiling: a
  // hand-edited row must not be able to pin the Worker on a long KDF.
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > MAX_PBKDF2_ITERATIONS) return false;
  if (!salt || !expected) return false;
  const computed = await hashPassword(password, salt, iterations);
  return constantTimeEqual(computed.split('$')[3], expected);
}

function newToken(bytes = 32) {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  return base64url(raw);
}

// The signing secret lives in the Pages environment. There is no fallback:
// a hardcoded secret lets anyone who reads the repo forge a session cookie.
function jwtSecret(env) {
  const secret = env?.JWT_SECRET;
  if (!secret || typeof secret !== 'string' || !secret.trim()) {
    throw new Error('JWT_SECRET is not configured');
  }
  return secret;
}

async function createLocalToken(payload, secret) {
  const header = { alg: 'HS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  // The jti makes every token unique. Without it, two sessions for the same
  // user inside one clock second are byte-identical — and sessions.token_hash
  // is UNIQUE, so the second sign-in died with a 409 and answered 500.
  const fullPayload = { ...payload, jti: crypto.randomUUID(), exp: now + JWT_EXPIRY, iat: now };

  const encodedHeader = base64url(JSON.stringify(header));
  const encodedPayload = base64url(JSON.stringify(fullPayload));
  const data = `${encodedHeader}.${encodedPayload}`;

  const signature = await crypto.subtle.sign(
    'HMAC',
    await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
    enc.encode(data)
  );
  const encodedSignature = base64url(signature);

  return `${data}.${encodedSignature}`;
}

async function verifyLocalToken(token, secret) {
  try {
    if (!token || !secret) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;

    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    const data = `${encodedHeader}.${encodedPayload}`;

    const expectedSignature = await crypto.subtle.sign(
      'HMAC',
      await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
      enc.encode(data)
    );
    const expectedEncoded = base64url(expectedSignature);

    if (!constantTimeEqual(encodedSignature, expectedEncoded)) return null;

    const payload = JSON.parse(base64urlDecode(encodedPayload).toString());
    if (payload.exp < Math.floor(Date.now() / 1000)) return null;

    return payload;
  } catch {
    return null;
  }
}

function cookieName() {
  return COOKIE_NAME;
}

function setSessionCookie(headers, token, maxAgeSeconds = JWT_EXPIRY) {
  headers.append('Set-Cookie', `${cookieName()}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${maxAgeSeconds}`);
}

function clearSessionCookie(headers) {
  headers.append('Set-Cookie', `${cookieName()}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`);
}

function readSessionCookie(request) {
  const raw = request.headers.get('Cookie') || '';
  const name = `${cookieName()}=`;
  const found = raw.split(';').map((x) => x.trim()).find((x) => x.startsWith(name));
  return found ? found.slice(name.length) : null;
}

function bearerToken(request) {
  const auth = request.headers.get('Authorization');
  return auth?.startsWith('Bearer ') ? auth.slice(7) : null;
}

function requestToken(request) {
  return bearerToken(request) || readSessionCookie(request);
}

// PostgREST answers a single-object GET with 406 when the query matched no row
// (or more than one). Asking for a list instead keeps "no such row" a 200 with
// an empty array, so a missing user is never mistaken for a broken database.
function firstRow(data) {
  if (Array.isArray(data)) return data[0] || null;
  return data || null;
}

function hasRow(data) {
  if (Array.isArray(data)) return data.length > 0;
  return Boolean(data);
}

// Never hand the password hash (or any other column) to the browser.
function publicUser(row) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    company_name: row.company_name,
    emailVerified: row.email_verified === true,
  };
}

// Supabase queries using service role
async function pgQuery(env, table, options = {}) {
  const { method = 'GET', body, params, single, schema = 'vishwakarma' } = options;
  let url = `${env.SUPABASE_URL}/rest/v1/${table}`;
  if (params) url += '?' + new URLSearchParams(params).toString();
  const headers = {
    'Content-Type': 'application/json',
    'apikey': env.SUPABASE_SERVICE_ROLE_KEY,
    'Authorization': `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`,
    'Accept': 'application/json',
    'Accept-Profile': schema,
    'Content-Profile': schema,
  };
  if (single && (method === 'POST' || method === 'PATCH')) headers['Prefer'] = 'return=representation';
  const resp = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await resp.text();
  try { return { data: text ? JSON.parse(text) : null, status: resp.status, ok: resp.ok }; }
  catch { return { data: text, status: resp.status, ok: resp.ok }; }
}

export async function getUserByEmail(env, email) {
  const res = await pgQuery(env, 'clients', {
    params: { 'email': `eq.${email}`, 'limit': '1' },
    single: true
  });
  if (!res.ok) return res;
  return { ...res, data: firstRow(res.data) };
}

export async function getUserById(env, id) {
  const res = await pgQuery(env, 'clients', {
    params: { 'id': `eq.${id}`, 'limit': '1' },
    single: true
  });
  if (!res.ok) return res;
  return { ...res, data: firstRow(res.data) };
}

export async function createUser(env, { email, name, company, password }) {
  const existing = await getUserByEmail(env, email);
  if (!existing.ok) throw new Error(`clients lookup failed (${existing.status})`);
  if (existing.data) return null;

  const id = crypto.randomUUID();
  const passwordHash = await hashPassword(password);
  const created = nowIso();
  const displayName = name || email.split('@')[0];

  const inserted = await pgQuery(env, 'clients', {
    method: 'POST',
    body: {
      id,
      email,
      name: displayName,
      // The column is the company's, so it holds the company. The person's
      // name goes in `name`; putting it here too was a lie in the data.
      company_name: company ? String(company).trim() : null,
      password_hash: passwordHash,
      created_at: created,
      updated_at: created,
    },
    single: true
  });
  if (!inserted.ok) {
    if (inserted.status === 409) return null;
    throw new Error(`client insert failed (${inserted.status})`);
  }
  if (!hasRow(inserted.data)) throw new Error('client insert returned no row');

  return { id, email, name: displayName };
}

export async function createSession(env, userId) {
  // The cookie is a signed JWT; the sessions row stores its hash so the
  // session can be expired and revoked.
  const token = await createLocalToken({ sub: userId }, jwtSecret(env));
  const created = nowIso();
  const expires = new Date(Date.now() + JWT_EXPIRY * 1000).toISOString();

  const inserted = await pgQuery(env, 'sessions', {
    method: 'POST',
    body: {
      id: crypto.randomUUID(),
      client_id: userId,
      token_hash: await hash(token),
      created_at: created,
      expires_at: expires,
      last_seen_at: created,
    },
    single: true
  });
  if (!inserted.ok) throw new Error(`session insert failed (${inserted.status})`);
  if (!hasRow(inserted.data)) throw new Error('session insert returned no row');

  return token;
}

// The sessions row is the authority on a session: it carries the expiry and it
// is what a sign-out or a password reset deletes. A signed JWT alone is not a
// session — otherwise a stolen cookie stays valid for its full 7 days after
// the user signs out.
export async function getSession(env, token) {
  if (!token) return null;
  const res = await pgQuery(env, 'sessions', {
    params: { 'token_hash': `eq.${await hash(token)}`, 'expires_at': `gt.${nowIso()}`, 'limit': '1' },
    single: true
  });
  // A read that failed is not "no session". Silently treating it as one logs
  // everybody out on a database blip; it has to be loud.
  if (!res.ok) throw new Error(`session lookup failed (${res.status})`);
  const session = firstRow(res.data);
  if (!session) return null;
  return { userId: session.client_id, expiresAt: session.expires_at };
}

export async function deleteSession(env, token) {
  if (!token) return;
  const deleted = await pgQuery(env, 'sessions', {
    method: 'DELETE',
    params: { 'token_hash': `eq.${await hash(token)}` }
  });
  if (!deleted.ok) throw new Error(`session delete failed (${deleted.status})`);
}

async function deleteUserSessions(env, clientId) {
  const deleted = await pgQuery(env, 'sessions', {
    method: 'DELETE',
    params: { 'client_id': `eq.${clientId}` }
  });
  if (!deleted.ok) throw new Error(`session delete failed (${deleted.status})`);
}

export async function issueMagicLink(env, email, purpose = 'verify', ttlMs = 10 * 60 * 1000) {
  const token = newToken();
  const created = nowIso();
  const expires = new Date(Date.now() + ttlMs).toISOString();

  const inserted = await pgQuery(env, 'magic_links', {
    method: 'POST',
    body: {
      id: crypto.randomUUID(),
      email,
      purpose,
      token_hash: await hash(token),
      created_at: created,
      expires_at: expires,
    },
    single: true
  });
  if (!inserted.ok) throw new Error(`magic link insert failed (${inserted.status})`);
  if (!hasRow(inserted.data)) throw new Error('magic link insert returned no row');

  return token;
}

// A token whose mail never went out is a row nobody can use. Delete it, so the
// table holds only links that really reached somebody.
export async function deleteMagicLink(env, token) {
  const deleted = await pgQuery(env, 'magic_links', {
    method: 'DELETE',
    params: { 'token_hash': `eq.${await hash(token)}` }
  });
  if (!deleted.ok) throw new Error(`magic link delete failed (${deleted.status})`);
}

// Give a claimed token back when the thing it was supposed to unlock failed,
// so the user can retry with the same link instead of asking for another.
export async function releaseMagicLink(env, id) {
  const released = await pgQuery(env, 'magic_links', {
    method: 'PATCH',
    body: { used_at: null },
    params: { 'id': `eq.${id}` },
    single: true
  });
  if (!released.ok) throw new Error(`magic link release failed (${released.status})`);
}

export async function verifyMagicLink(env, token, purpose = 'verify') {
  const tokenHash = await hash(token);
  const res = await pgQuery(env, 'magic_links', {
    params: { 'token_hash': `eq.${tokenHash}`, 'purpose': `eq.${purpose}`, 'used_at': 'is.null', 'expires_at': `gt.${nowIso()}`, 'limit': '1' },
    single: true
  });
  if (!res.ok) throw new Error(`magic link lookup failed (${res.status})`);
  const link = firstRow(res.data);
  if (!link) return null;

  // Claim it atomically: the filter still says unused, so only one request wins.
  const claimed = await pgQuery(env, 'magic_links', {
    method: 'PATCH',
    body: { used_at: nowIso() },
    params: { 'id': `eq.${link.id}`, 'used_at': 'is.null' },
    single: true
  });
  if (!claimed.ok || !hasRow(claimed.data)) return null;

  return { email: link.email, id: link.id };
}

export async function verifyAuth(request, env) {
  const token = requestToken(request);
  if (!token || !env?.JWT_SECRET) return null;
  const payload = await verifyLocalToken(token, env.JWT_SECRET);
  if (!payload?.sub) return null;
  // The signature is not enough: the session has to exist and have to belong to
  // this user. A revoked session (sign-out, password reset) resolves to nobody.
  const session = await getSession(env, token);
  if (!session || session.userId !== payload.sub) return null;
  const user = await getUserById(env, payload.sub);
  if (!user.ok) throw new Error(`clients lookup failed (${user.status})`);
  if (!user.data) return null;
  // The vishwakarma schema is the app isolation; clients has no app column.
  return { id: user.data.id, sub: user.data.id, email: user.data.email, name: user.data.name, emailVerified: user.data.email_verified === true };
}

export async function verifyCookieSession(request, env) {
  const cookieToken = readSessionCookie(request);
  if (!cookieToken || !env?.JWT_SECRET) return null;
  const payload = await verifyLocalToken(cookieToken, env.JWT_SECRET);
  if (!payload?.sub) return null;
  const session = await getSession(env, cookieToken);
  if (!session || session.userId !== payload.sub) return null;
  const user = await getUserById(env, payload.sub);
  if (!user.ok) throw new Error(`clients lookup failed (${user.status})`);
  if (!user.data) return null;
  return publicUser(user.data);
}

async function sendAuthEmail(env, { to, subject, html }) {
  if (!env.RESEND_API_KEY) throw new Error('RESEND_API_KEY is not configured');
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${env.RESEND_API_KEY}`,
    },
    body: JSON.stringify({
      from: 'Vishwakarma <noreply@vayalabs.in>',
      to: [to],
      subject,
      html,
    }),
  });
  if (!res.ok) throw new Error(`email delivery failed (${res.status})`);
}

export async function handleAuth(request, env) {
  const url = new URL(request.url);
  const path = url.pathname.replace('/api/auth', '');
  const method = request.method;
  const origin = env.APP_URL || 'https://vishwakarma.vayalabs.in';

  const corsHeaders = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    Vary: 'Origin',
  };

  function j(body, status = 200, extra = {}) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json', ...extra }
    });
  }

  if (method === 'OPTIONS') {
    return new Response(null, {
      status: 204,
      headers: { ...corsHeaders, 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Max-Age': '86400' }
    });
  }

  try {
    // Fail closed: without a signing secret there are no sessions, and saying so
    // is better than handing out a cookie nobody can verify.
    jwtSecret(env);

    // Sign up
    if (path === '/sign-up' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      if (body.website) return j({ user: null, session: null }); // honeypot
      if (!body.email || !body.password || !body.name) {
        return j({ message: 'email, password and name are required', code: 'VALIDATION_ERROR' }, 400);
      }
      if (!validPassword(body.password)) {
        return j({ message: `password must be at least ${MIN_PASSWORD_LENGTH} characters`, code: 'VALIDATION_ERROR' }, 400);
      }

      const email = String(body.email).trim().toLowerCase();
      const result = await createUser(env, { email, name: body.name, company: body.company, password: body.password });
      if (!result) return j({ message: 'Email already registered', code: 'CONFLICT' }, 409);

      const token = await createSession(env, result.id);
      const headers = new Headers();
      setSessionCookie(headers, token);

      return j({ user: result, session: { expiresIn: JWT_EXPIRY } }, 200, { 'Set-Cookie': headers.get('Set-Cookie') });
    }

    // Sign in
    if (path === '/sign-in' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const email = String(body.email || '').trim().toLowerCase();
      const user = await getUserByEmail(env, email);

      if (!user.ok) throw new Error(`clients lookup failed (${user.status})`);
      // One PBKDF2 either way: an unknown email must not answer faster than a
      // wrong password, or the response time says which addresses exist.
      const passwordOk = await verifyPassword(
        { password_hash: user.data?.password_hash || DUMMY_PASSWORD_HASH },
        typeof body.password === 'string' ? body.password : ''
      );
      if (!user.data || !passwordOk) {
        return j({ message: 'Invalid email or password', code: 'INVALID_CREDENTIALS' }, 401);
      }

      const token = await createSession(env, user.data.id);
      const headers = new Headers();
      setSessionCookie(headers, token);

      return j({ user: publicUser(user.data), session: { expiresIn: JWT_EXPIRY } }, 200, { 'Set-Cookie': headers.get('Set-Cookie') });
    }

    // Session
    if (path === '/session' && method === 'GET') {
      const token = requestToken(request);
      const session = await getSession(env, token);
      if (!session) return j({ session: null, user: null, app: APP });

      const user = await getUserById(env, session.userId);
      if (!user.ok || !user.data) return j({ session: null, user: null, app: APP });

      return j({ session: { expiresAt: session.expiresAt }, user: publicUser(user.data), app: APP });
    }

    // Sign out
    if (path === '/sign-out' && method === 'POST') {
      // The cookie is the credential, so the cookie is what gets revoked.
      await deleteSession(env, requestToken(request));
      const headers = new Headers();
      clearSessionCookie(headers);
      return j({ success: true }, 200, { 'Set-Cookie': headers.get('Set-Cookie') });
    }

    // Forgot password — the reset link is only useful if it is actually sent.
    if (path === '/forget-password' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const email = String(body.email || '').trim().toLowerCase();
      if (!email) return j({ message: 'email is required', code: 'VALIDATION_ERROR' }, 400);
      if (!env.RESEND_API_KEY) {
        return j({ error: 'EMAIL_NOT_CONFIGURED', message: 'Password reset email is not configured' }, 501);
      }

      const user = await getUserByEmail(env, email);
      if (!user.ok) throw new Error(`clients lookup failed (${user.status})`);
      if (user.data) {
        const token = await issueMagicLink(env, user.data.email, 'reset');
        try {
          await sendAuthEmail(env, {
            to: user.data.email,
            subject: 'Reset your Vishwakarma password',
            html: `<p>Use the link below to choose a new password. It expires in 10 minutes.</p><p><a href="${origin}/reset-password?token=${encodeURIComponent(token)}">Reset your password</a></p>`,
          });
        } catch (err) {
          // No mail, no token row: a link nobody received must not sit in the
          // table waiting to be used.
          await deleteMagicLink(env, token);
          throw err;
        }
      }
      return j({ status: true });
    }

    // Reset password
    if (path === '/reset-password' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const newPassword = body.newPassword || body.password;
      if (!body.token || !newPassword) return j({ message: 'token and newPassword required' }, 400);
      if (!validPassword(newPassword)) {
        return j({ message: `password must be at least ${MIN_PASSWORD_LENGTH} characters` }, 400);
      }

      const link = await verifyMagicLink(env, body.token, 'reset');
      if (!link) return j({ message: 'Invalid or expired reset token', code: 'INVALID_TOKEN' }, 400);
      const user = await getUserByEmail(env, link.email);
      if (!user.ok) throw new Error(`clients lookup failed (${user.status})`);
      if (!user.data) return j({ message: 'Invalid or expired reset token', code: 'INVALID_TOKEN' }, 400);

      // Order matters: the old sessions die first, then the password changes.
      // If the password write fails, the link is handed back so the user can
      // retry with the same one.
      await deleteUserSessions(env, user.data.id);

      const passwordHash = await hashPassword(newPassword);
      const updated = await pgQuery(env, 'clients', {
        method: 'PATCH',
        body: { password_hash: passwordHash, updated_at: nowIso() },
        params: { 'id': `eq.${user.data.id}` },
        single: true
      });
      if (!updated.ok || !hasRow(updated.data)) {
        await releaseMagicLink(env, link.id);
        throw new Error(`password update failed (${updated.status})`);
      }

      return j({ status: true });
    }

    // Magic link request — there is no page that consumes a magic link, so this
    // says so instead of issuing a token nobody can use.
    if (path === '/magic-link/request' && method === 'POST') {
      return j({ error: 'NOT_AVAILABLE', message: 'Magic-link sign-in is not available; use email and password.' }, 501);
    }

    // Magic link verify
    if (path === '/magic-link/verify' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const token = body?.token;
      const link = token ? await verifyMagicLink(env, token, 'login') : null;
      if (!link) return j({ status: false, message: 'Invalid or expired token' }, 400);
      const user = await getUserByEmail(env, link.email);
      if (!user.ok) throw new Error(`clients lookup failed (${user.status})`);
      if (!user.data) return j({ status: false, message: 'Invalid or expired token' }, 400);

      const sessionToken = await createSession(env, user.data.id);
      const h = new Headers();
      setSessionCookie(h, sessionToken);
      return j({ status: true, user: publicUser(user.data) }, 200, { 'Set-Cookie': h.get('Set-Cookie') });
    }

    // GET must never consume a single-use token
    if (path === '/magic-link/verify' && method === 'GET') {
      return j({ error: 'USE_POST', message: 'Magic link verification requires POST. GET is refused so link prefetch cannot consume the token.' }, 405);
    }

    // Verify email
    if (path === '/verify-email' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const link = body?.token ? await verifyMagicLink(env, body.token, 'verify') : null;
      if (!link) return j({ status: false, message: 'Invalid or expired token' }, 400);

      const user = await getUserByEmail(env, link.email);
      if (!user.ok) throw new Error(`clients lookup failed (${user.status})`);
      if (!user.data) return j({ status: false, message: 'Invalid or expired token' }, 400);

      const updated = await pgQuery(env, 'clients', {
        method: 'PATCH',
        body: { email_verified: true, email_verified_at: nowIso(), updated_at: nowIso() },
        params: { 'id': `eq.${user.data.id}` },
        single: true
      });
      if (!updated.ok || !hasRow(updated.data)) throw new Error(`email verification update failed (${updated.status})`);

      return j({ status: true });
    }

    if (path === '/verify-email' && method === 'GET') {
      return j({ error: 'USE_POST', message: 'Email verification requires POST. GET is refused so link prefetch cannot consume the token.' }, 405);
    }

    // Send verification — same story as magic links: no page consumes the link,
    // so this refuses loudly instead of pretending the mail was sent.
    if (path === '/send-verification' && method === 'POST') {
      return j({ error: 'NOT_AVAILABLE', message: 'Verification email is not available yet.' }, 501);
    }

    return j({ error: 'NOT_FOUND', path }, 404);
  } catch (err) {
    // The detail goes to the log, not to the caller: "JWT_SECRET is not
    // configured" or "session insert failed (409)" tells an unauthenticated
    // caller more about this deployment than it needs to know.
    console.error('[auth]', err);
    return j({ error: 'INTERNAL_ERROR', message: 'Authentication service error' }, 500);
  }
}
