// Vishwakarma Worker-native auth — replaces Better-Auth proxy (decommissioned 2026-12-01).
// Uses Supabase (PostgREST) for user storage, JWT for sessions.

import { createHash, randomBytes } from 'crypto';

const APP = 'vishwakarma';
const JWT_SECRET = 'change-me-in-production'; // Should come from env in production
const JWT_EXPIRY = 7 * 86400; // 7 days
const COOKIE_NAME = '__Host-vishwakarma-session';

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

async function hash(value) {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(value));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hashPassword(password, salt = randomBytes(16).toString('hex'), iterations = 100_000) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: enc.encode(salt), iterations, hash: 'SHA-256' }, key, 256
  );
  return {
    salt,
    iterations,
    hash: [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join(''),
  };
}

async function verifyPassword(row, password) {
  if (!row || !row.password_hash || !row.salt) return false;
  const computed = await hashPassword(password, row.salt, row.iterations || 100_000);
  return computed.hash === row.password_hash;
}

function newToken(bytes = 32) {
  const raw = crypto.getRandomValues(new Uint8Array(bytes));
  let s = '';
  for (const b of raw) s += String.fromCharCode(b);
  return base64url(s);
}

async function createLocalToken(payload) {
  const header = { alg: 'HS256', typ: 'JWT' };
  const now = Math.floor(Date.now() / 1000);
  const fullPayload = { ...payload, exp: now + JWT_EXPIRY, iat: now };
  
  const encodedHeader = base64url(JSON.stringify(header));
  const encodedPayload = base64url(JSON.stringify(fullPayload));
  const data = `${encodedHeader}.${encodedPayload}`;
  
  const signature = await crypto.subtle.sign(
    'HMAC',
    await crypto.subtle.importKey('raw', enc.encode(JWT_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
    enc.encode(data)
  );
  const encodedSignature = base64url(signature);
  
  return `${data}.${encodedSignature}`;
}

async function verifyLocalToken(token) {
  try {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    
    const [encodedHeader, encodedPayload, encodedSignature] = parts;
    const data = `${encodedHeader}.${encodedPayload}`;
    
    const expectedSignature = await crypto.subtle.sign(
      'HMAC',
      await crypto.subtle.importKey('raw', enc.encode(JWT_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']),
      enc.encode(data)
    );
    const expectedEncoded = base64url(expectedSignature);
    
    if (encodedSignature.length !== expectedEncoded.length) return null;
    let diff = 0;
    for (let i = 0; i < encodedSignature.length; i++) {
      diff |= encodedSignature.charCodeAt(i) ^ expectedEncoded.charCodeAt(i);
    }
    if (diff !== 0) return null;
    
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
  if (single && method === 'GET') headers['Accept'] = 'application/vnd.pgrst.object+json';
  if (single && (method === 'POST' || method === 'PATCH')) headers['Prefer'] = 'return=representation';
  const resp = await fetch(url, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const text = await resp.text();
  try { return { data: text ? JSON.parse(text) : null, status: resp.status, ok: resp.ok }; }
  catch { return { data: text, status: resp.status, ok: resp.ok }; }
}

export async function getUserByEmail(env, email) {
  return pgQuery(env, 'clients', {
    params: { 'email': `eq.${email}`, 'limit': '1' },
    single: true
  });
}

export async function getUserById(env, id) {
  return pgQuery(env, 'clients', {
    params: { 'id': `eq.${id}`, 'limit': '1' },
    single: true
  });
}

export async function createUser(env, { email, name, password }) {
  const existing = await getUserByEmail(env, email);
  if (existing.ok && existing.data) return null;
  
  const id = newToken(16);
  const pw = await hashPassword(password);
  const created = nowIso();
  
  await pgQuery(env, 'clients', {
    method: 'POST',
    body: { id, email, name: name || email.split('@')[0], company_name: name || email.split('@')[0], created_at: created, updated_at: created },
    single: true
  });
  
  // Store password hash in a separate table or in the clients table
  await pgQuery(env, 'client_credentials', {
    method: 'POST',
    body: { client_id: id, password_hash: pw.hash, salt: pw.salt, iterations: pw.iterations, created_at: created }
  });
  
  return { id, email, name: name || email.split('@')[0] };
}

export async function createSession(env, userId) {
  const token = newToken();
  const created = nowIso();
  const expires = new Date(Date.now() + JWT_EXPIRY * 1000).toISOString();
  
  await pgQuery(env, 'sessions', {
    method: 'POST',
    body: { id: newToken(16), user_id: userId, token_hash: await hash(token), created_at: created, expires_at: expires },
    single: true
  });
  
  return token;
}

export async function getSession(env, token) {
  if (!token) return null;
  const row = await pgQuery(env, 'sessions', {
    params: { 'token_hash': `eq.${await hash(token)}`, 'expires_at': `gt.${nowIso()}`, 'limit': '1' },
    single: true
  });
  if (!row.ok || !row.data) return null;
  return { userId: row.data.user_id };
}

export async function deleteSession(env, token) {
  if (!token) return;
  await pgQuery(env, 'sessions', {
    method: 'DELETE',
    params: { 'token_hash': `eq.${await hash(token)}` }
  });
}

export async function issueMagicLink(env, email, purpose = 'verify', ttlMs = 10 * 60 * 1000) {
  const token = newToken();
  const created = nowIso();
  const expires = new Date(Date.now() + ttlMs).toISOString();
  
  await pgQuery(env, 'magic_links', {
    method: 'POST',
    body: { id: newToken(16), email, purpose, token_hash: await hash(token), created_at: created, expires_at: expires },
    single: true
  });
  
  return token;
}

export async function verifyMagicLink(env, token, purpose = 'verify') {
  const tokenHash = await hash(token);
  const row = await pgQuery(env, 'magic_links', {
    params: { 'token_hash': `eq.${tokenHash}`, 'purpose': `eq.${purpose}`, 'used_at': 'is.null', 'expires_at': `gt.${nowIso()}`, 'limit': '1' },
    single: true
  });
  if (!row.ok || !row.data) return null;
  
  const claimed = await pgQuery(env, 'magic_links', {
    method: 'PATCH',
    body: { used_at: nowIso() },
    params: { 'id': `eq.${row.data.id}` }
  });
  if (!claimed.ok || claimed.data === 0) return null;
  
  return row.data.email;
}

export async function verifyAuth(request, env) {
  // Try Authorization header first
  const auth = request.headers.get('Authorization');
  if (auth?.startsWith('Bearer ')) {
    const token = auth.slice(7);
    const payload = await verifyLocalToken(token);
    if (payload) {
      const user = await getUserById(env, payload.sub);
      if (user.ok && user.data && user.data.app === APP) {
        return { id: user.data.id, sub: user.data.id, email: user.data.email, name: user.data.name };
      }
    }
  }
  
  // Fallback to cookie
  const cookieToken = readSessionCookie(request);
  if (cookieToken) {
    const payload = await verifyLocalToken(cookieToken);
    if (payload) {
      const user = await getUserById(env, payload.sub);
      if (user.ok && user.data && user.data.app === APP) {
        return { id: user.data.id, sub: user.data.id, email: user.data.email, name: user.data.name };
      }
    }
  }
  
  return null;
}

export async function verifyCookieSession(request, env) {
  const cookie = request.headers.get('Cookie') || '';
  const m = cookie.match(new RegExp(`${cookieName()}=([^;]+)`));
  if (!m) return null;
  
  const payload = await verifyLocalToken(m[1]);
  if (!payload) return null;
  
  const user = await getUserById(env, payload.sub);
  if (!user.ok || !user.data) return null;
  if (user.data.app && user.data.app !== APP) return null;
  
  return { id: user.data.id, email: user.data.email, name: user.data.name, emailVerified: user.data.email_verified === true };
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
    // Sign up
    if (path === '/sign-up' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      if (body.website) return j({ user: null, session: null }); // honeypot
      if (!body.email || !body.password || !body.name) {
        return j({ message: 'email, password and name are required', code: 'VALIDATION_ERROR' }, 400);
      }
      
      const result = await createUser(env, { email: body.email, name: body.name, password: body.password });
      if (!result) return j({ message: 'Email already registered', code: 'CONFLICT' }, 409);
      
      const token = await createSession(env, result.id);
      const headers = new Headers();
      setSessionCookie(headers, token);
      
      return j({ user: result, session: { token: '' } }, 200, { 'Set-Cookie': headers.get('Set-Cookie') });
    }
    
    // Sign in
    if (path === '/sign-in' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const user = await getUserByEmail(env, body.email || '');
      const cred = user.ok && user.data ? await pgQuery(env, 'client_credentials', { params: { 'client_id': `eq.${user.data.id}`, 'limit': '1' }, single: true }) : null;
      
      if (!user.ok || !user.data || !cred.ok || !cred.data || !(await verifyPassword(cred.data, body.password || ''))) {
        return j({ message: 'Invalid email or password', code: 'INVALID_CREDENTIALS' }, 401);
      }
      
      const token = await createSession(env, user.data.id);
      const headers = new Headers();
      setSessionCookie(headers, token);
      
      return j({ user: { id: user.data.id, email: user.data.email, name: user.data.name, app: APP }, session: { token: '' } }, 200, { 'Set-Cookie': headers.get('Set-Cookie') });
    }
    
    // Session
    if (path === '/session' && method === 'GET') {
      const cookieToken = readSessionCookie(request);
      const session = await getSession(env, cookieToken);
      if (!session) return j({ session: null, user: null, app: APP });
      
      const user = await getUserById(env, session.userId);
      return j({ session: { token: cookieToken || '' }, user: user.data, app: APP });
    }
    
    // Sign out
    if (path === '/sign-out' && method === 'POST') {
      await deleteSession(env, readSessionCookie(request));
      const headers = new Headers();
      clearSessionCookie(headers);
      return j({ success: true }, 200, { 'Set-Cookie': headers.get('Set-Cookie') });
    }
    
    // Forgot password
    if (path === '/forget-password' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const user = await getUserByEmail(env, body.email || '');
      if (user.ok && user.data) {
        const token = await issueMagicLink(env, user.data.email, 'reset');
        // TODO: Send reset email
      }
      return j({ status: true });
    }
    
    // Reset password
    if (path === '/reset-password' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      if (!body.token || !body.newPassword) return j({ message: 'token and newPassword required' }, 400);
      
      const email = await verifyMagicLink(env, body.token, 'reset');
      const user = email ? await getUserByEmail(env, email) : null;
      if (!user.ok || !user.data) return j({ message: 'Invalid or expired reset token', code: 'INVALID_TOKEN' }, 400);
      
      const pw = await hashPassword(body.newPassword);
      await pgQuery(env, 'client_credentials', {
        method: 'PATCH',
        body: { password_hash: pw.hash, salt: pw.salt, iterations: pw.iterations, updated_at: nowIso() },
        params: { 'client_id': `eq.${user.data.id}` }
      });
      
      return j({ status: true });
    }
    
    // Magic link request
    if (path === '/magic-link/request' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const user = await getUserByEmail(env, body.email || '');
      if (user.ok && user.data) {
        const token = await issueMagicLink(env, user.data.email, 'login');
        // TODO: Send magic link email
      }
      return j({ status: true });
    }
    
    // Magic link verify
    if (path === '/magic-link/verify' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const token = body?.token;
      const email = token ? await verifyMagicLink(env, token, 'login') : null;
      const user = email ? await getUserByEmail(env, email) : null;
      if (!user.ok || !user.data) return j({ status: false, message: 'Invalid or expired token' }, 400);
      
      const sessionToken = await createSession(env, user.data.id);
      const h = new Headers();
      setSessionCookie(h, sessionToken);
      return j({ status: true, user: user.data }, 200, { 'Set-Cookie': h.get('Set-Cookie') });
    }
    
    // GET must never consume a single-use token
    if (path === '/magic-link/verify' && method === 'GET') {
      return j({ error: 'USE_POST', message: 'Magic link verification requires POST. GET is refused so link prefetch cannot consume the token.' }, 405);
    }
    
    // Verify email
    if (path === '/verify-email' && method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const email = body?.token ? await verifyMagicLink(env, body.token, 'verify') : null;
      if (!email) return j({ status: false, message: 'Invalid or expired token' }, 400);
      
      // Update email_verified on client
      const user = await getUserByEmail(env, email);
      if (user.ok && user.data) {
        await pgQuery(env, 'clients', {
          method: 'PATCH',
          body: { email_verified: true, email_verified_at: nowIso(), updated_at: nowIso() },
          params: { 'id': `eq.${user.data.id}` }
        });
      }
      
      return j({ status: true });
    }
    
    if (path === '/verify-email' && method === 'GET') {
      return j({ error: 'USE_POST', message: 'Email verification requires POST. GET is refused so link prefetch cannot consume the token.' }, 405);
    }
    
    // Send verification
    if (path === '/send-verification' && method === 'POST') {
      const session = await getSession(env, readSessionCookie(request));
      const user = session ? await getUserById(env, session.userId) : null;
      if (!user.ok || !user.data) return j({ error: 'UNAUTHORIZED' }, 401);
      
      const vt = await issueMagicLink(env, user.data.email, 'verify');
      // TODO: Send verification email
      
      return j({ status: true });
    }
    
    return j({ error: 'NOT_FOUND', path }, 404);
  } catch (err) {
    console.error('[auth]', err);
    return j({ error: 'INTERNAL_ERROR', message: err.message }, 500);
  }
}
