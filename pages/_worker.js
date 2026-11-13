// Copyright 2026 S Deepak Achary
// Licensed under the Apache License, Version 2.0
// services/vishwakarma/worker/index.js
// Cloud Provisioning Worker
//
// SYSTEM: order-driven provisioning (OCI dispatch retired 2026-10-01 —
//   key-in-CI-payload contradicted the in-worker credential policy, and zero
//   legacy clients remained; see session log)
//   /api/clients/*     → client reads (legacy records), status, logs
//
// KV namespaces: RESOURCES (provisioning)
//
//   /api/catalog      → the service catalogue (public, read-only)
//   /api/quote        → price a cart (public, read-only, no side effects)
//   /api/propose      → rank placements for requirements (public, read-only)
//   /api/order        → place an order — held pending_approval, never builds
//   /api/order/approve → the ONLY thing that starts a build (admin)
//   /api/order/fulfil  → the human trigger that actually provisions (admin),
//                        idempotent and resumable; decrypts the customer's own
//                        cloud credentials for the duration of the request
//
// The catalogue and the money are the engine's, not this worker's: pricing
// comes from services/*/service.json via the generated module, and the price a
// customer is shown is snapshotted onto the order so no later registry change
// can silently re-price it (see termsSnapshot/reconcile in engine/catalog.mjs).


// ═══════════════════════════════════════════════════════════════
// SHARED HELPERS
// ═══════════════════════════════════════════════════════════════

// ═══════════════════════════════════════════════════════════════
// AES-256-GCM ENCRYPTION for OCI private keys (DPDP Act 2023)
// ═══════════════════════════════════════════════════════════════

async function getEncryptionKey(env) {
  const raw = env.ENCRYPTION_KEY;
  if (!raw) throw new Error('ENCRYPTION_KEY not configured');
  const keyBytes = Uint8Array.from(atob(raw), c => c.charCodeAt(0));
  return crypto.subtle.importKey('raw', keyBytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

async function encryptValue(plaintext, env) {
  if (!plaintext) return null;
  const key = await getEncryptionKey(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encoded = new TextEncoder().encode(plaintext);
  const encrypted = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded));
  // AES-GCM output is ciphertext||tag. Slice the tag off the END of the output
  // itself — it used to be sliced off the end of iv||output, which silently
  // packed the 12-byte IV into the ciphertext and made every write unreadable:
  // decryptValue() prepends the IV again, so no value ever round-tripped. Nothing
  // encrypted under the old layout is recoverable, so the format is fixed freely.
  const tag = encrypted.slice(-16);
  const ciphertext = encrypted.slice(0, -16);
  return btoa(String.fromCharCode(...ciphertext)) + ':' + btoa(String.fromCharCode(...tag)) + ':' + btoa(String.fromCharCode(...iv));
}

async function decryptValue(encoded, env) {
  if (!encoded) return null;
  const key = await getEncryptionKey(env);
  const parts = encoded.split(':');
  if (parts.length !== 3) return null;
  const ciphertext = Uint8Array.from(atob(parts[0]), c => c.charCodeAt(0));
  const tag = Uint8Array.from(atob(parts[1]), c => c.charCodeAt(0));
  const iv = Uint8Array.from(atob(parts[2]), c => c.charCodeAt(0));
  const combined = new Uint8Array(ciphertext.length + tag.length);
  combined.set(ciphertext);
  combined.set(tag, ciphertext.length);
  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, combined);
  return new TextDecoder().decode(decrypted);
}

// Decrypt the client-facing credential fields (adminPassword, piholePassword,
// nextcloudAdminPassword, sshKey) that we now persist to KV ONLY in AES-256-GCM
// encrypted form (*Enc). Used when serving authorized callers (admin dashboard,
// the client's own portal) — the stored KV object keeps ciphertext only.
async function decryptClientCredentials(client, env) {
  const out = { ...client };
  for (const k of ['adminPassword', 'piholePassword', 'nextcloudAdminPassword', 'sshKey']) {
    const enc = out[`${k}Enc`];
    if (enc) out[k] = await decryptValue(enc, env) || null;
  }
  return out;
}

// Client-facing view: decrypted own credentials, internal OCI keys stripped,
// deployment timeline attached. Shared by the (legacy) token portal and the
// session-based /mine endpoint.
async function safeClientView(client, env) {
  const decrypted = await decryptClientCredentials(client, env);
  const { ociPrivateKeyB64, ociPrivateKey, ociPrivateKeyEnc, ...safeClient } = decrypted;
  safeClient.timeline = (client.deploymentLogs || []).map((l) => ({ type: 'log', level: l.level, message: l.message, timestamp: l.timestamp }));
  safeClient.timeline.unshift({ type: 'provision', status: client.status, createdAt: client.createdAt, updatedAt: client.updatedAt });
  return safeClient;
}

function cors(allowedOrigin) {
  return {
    'Access-Control-Allow-Origin': allowedOrigin || '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS, PATCH',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, CF-Access-Jwt-Assertion, X-Admin-Action',
    'Access-Control-Max-Age': '86400',
  };
}

const securityHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'X-XSS-Protection': '1; mode=block',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' https:; connect-src 'self' https://api.groq.com https://openrouter.ai https://api.vayalabs.in https://api.anthropic.com;"
};

function json(data, status = 200, corsHeaders = {}) {
  const resp = new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      ...corsHeaders,
      ...securityHeaders
    },
  });
  return resp;
}

function errorJson(code, message, details = {}, status = 400, extraHeaders = {}) {
  return json({ error: { code, message, details } }, status, extraHeaders);
}

function generateRandomPassword(length = 16) {
  const charsets = [
    "abcdefghijklmnopqrstuvwxyz",
    "ABCDEFGHIJKLMNOPQRSTUVWXYZ",
    "0123456789",
    "!@#$^*()"
  ];
  let retVal = "";
  charsets.forEach(cs => retVal += cs.charAt(Math.floor(Math.random() * cs.length)));
  const fullCharset = charsets.join("");
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  for (let i = retVal.length; i < length; ++i) {
    retVal += fullCharset[bytes[i] % fullCharset.length];
  }
  return retVal.split('').sort(() => 0.5 - Math.random()).join('');
}

function generateUUID() {
  return crypto.randomUUID();
}

function generateSecureToken(length = 32) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let token = '';
  for (let i = 0; i < length; i++) {
    token += chars[bytes[i] % chars.length];
  }
  return token;
}

// ═══════════════════════════════════════════════════════════════
// SECURITY HELPERS (constant-time compare, Cloudflare Access JWT)
// ═══════════════════════════════════════════════════════════════

// Constant-time string compare — avoids timing side-channels in
// admin/callback secret checks.
function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Cloudflare Access JWT verification. A raw CF-Access-Jwt-Assertion header is
// attacker-controlled (anyone can set it when hitting pages.dev directly), so
// it is NEVER trusted by itself — we verify the RS256 signature against the
// Access app's public keys, plus exp and aud. Unless CF_ACCESS_TEAM and
// CF_ACCESS_AUD are configured the header is ignored entirely (returns false,
// so admin auth falls back to ADMIN_PASSWORD).
let accessCertsCache = null;
async function verifyCfAccessJwt(jwt, env) {
  try {
    if (!env.CF_ACCESS_TEAM || !env.CF_ACCESS_AUD) return false;
    const parts = jwt.split('.');
    if (parts.length !== 3) return false;
    const [h, p, s] = parts;
    const decode = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)));
    const header = JSON.parse(decode(h));
    if (header.alg !== 'RS256') return false;

    if (!accessCertsCache) {
      const res = await fetch(`https://${env.CF_ACCESS_TEAM}.cloudflareaccess.com/cdn-cgi/access/certs`, {
        headers: { 'User-Agent': 'vishwakarma-worker/1.0' },
      });
      if (!res.ok) return false;
      const data = await res.json();
      accessCertsCache = (data.keys || []).filter(k => k.use === 'sig' || !k.use);
    }
    const keyJwk = accessCertsCache.find(k => k.kid === header.kid);
    if (!keyJwk) return false;

    const key = await crypto.subtle.importKey(
      'jwk',
      { kty: 'RSA', n: keyJwk.n, e: keyJwk.e, alg: 'RS256' },
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['verify']
    );
    const data = new TextEncoder().encode(`${h}.${p}`);
    const sig = Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
    if (!(await crypto.subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, key, sig, data))) return false;

    const payload = JSON.parse(decode(p));
    if (!payload.exp || payload.exp * 1000 < Date.now()) return false;
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!auds.includes(env.CF_ACCESS_AUD)) return false;
    return true;
  } catch { return false; }
}

const RATE_LIMIT_WINDOW = 60;
const RATE_LIMIT_MAX = {
  '/api/recovery': 5
};

async function checkRateLimit(env, path, identifier, j, corsHeaders) {
  const key = `ratelimit:${path}:${identifier}`;
  const count = (await env.RESOURCES.get(key, 'number')) || 0;
  const limit = RATE_LIMIT_MAX[path] || 10;

  if (count >= limit) {
    return { allowed: false, remaining: 0, resetIn: RATE_LIMIT_WINDOW };
  }

  // KV holds strings, so the increment has to be written as one. put()-ing the raw
  // number meant the next get(key, 'number') had nothing numeric to parse, and
  // every request after the first one from an IP died with a TypeError — the
  // second order attempt returned a bare 500, not a rate limit.
  //
  // Count every hit rather than a sample of them. The old `count % 10 === 0`
  // shortcut wrote 1 on the first call, then read 1 on every call after, so the
  // count never reached the limit and this limiter did not limit anything.
  await env.RESOURCES.put(key, String(count + 1), { expirationTtl: RATE_LIMIT_WINDOW });

  return { allowed: true, remaining: limit - count - 1, resetIn: RATE_LIMIT_WINDOW };
}



// ═══════════════════════════════════════════════════════════════
// OCI PROVISIONING (client-private-cloud logic)
// ═══════════════════════════════════════════════════════════════

function generateClientId(email) {
  return email.split('@')[0].toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 20);
}
// v2: auto-generates a stable, readable project name
// Same email always produces the same suffix (deterministic hash)
function generateProjectName(useCaseId, fullName, email) {
  const PREFIXES = {
    'personal-cloud': 'pcloud',
    'small-business': 'biz',
    'ai-automation': 'aiauto',
    'privacy-stack': 'priv',
    'remote-work': 'remote',
    'quick-start': 'quick',
  };
  const nameSlug = (fullName || '').toLowerCase().replace(/[^a-z]/g, '').slice(0, 12);
  const hashVal = [...(email || '').toLowerCase()].reduce((a, c) => (a * 31 + c.charCodeAt(0)) & 0xffff, 0);
  const suffix = hashVal.toString(16).padStart(4, '0');
  const prefix = PREFIXES[useCaseId] || 'cloud';
  return `${prefix}-${nameSlug}-${suffix}`;
}
const SERVERLESS_LIST = [
  'adblock',      // NextDNS / Cloudflare Zero Trust
  'cloudflare_zt', // Cloudflare Zero Trust
  'syncthing',    // P2P File Sync
  'tailscale',    // Remote Access VPN
  'bitwarden',   // Official Bitwarden
  'uptimerobot',  // Free monitoring
  'nextdns',     // NextDNS
  'claude_code', // Claude Code Setup - download only
  'opencode',    // opencode CLI - download only
];

function validateProvisionRequest(body) {
  // OCI fields only required when server services are selected
  const services = body.services || [];
  const needsServer = services.some(s => !SERVERLESS_LIST.includes(s));

  const alwaysRequired = ['email', 'companyName'];
  const serverRequired = ['ociTenancyOcid', 'ociUserOcid', 'ociFingerprint', 'ociPrivateKey'];
  const required = needsServer ? [...alwaysRequired, ...serverRequired] : alwaysRequired;

  for (const f of required) {
    if (!body[f]) return { valid: false, error: `Missing required field: ${f}` };
  }
  if (!body.email.includes('@')) return { valid: false, error: 'Invalid email' };
  if (services.length === 0) return { valid: false, error: 'No services selected' };
  return { valid: true };
}

async function sendEmail(options, env) {
  // Email via the shared mail-relay (Gmail SMTP) on oradb — replaces Resend.
  const res = await fetch('https://api.vayalabs.in/mail/send', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Mail-Relay-Token': env.MAIL_RELAY_TOKEN || '',
    },
    body: JSON.stringify({
      to: Array.isArray(options.to) ? options.to : [options.to],
      subject: options.subject,
      html: options.html,
    }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`Mail relay error: ${res.status} — ${err}`);
  }
  return await res.json();
}

// ═══════════════════════════════════════════════════════════════
// MAIN ROUTER
// ═══════════════════════════════════════════════════════════════

// Origins that are allowed to call this worker.
// ════════════════════════════════════════════════════════════════════════
// VISHWAKARMA AI FORGE API (integrated from Vishwakarma service)
// ════════════════════════════════════════════════════════════════════════

// Placeholder fallback — always override with VISHWAKARMA_TOKEN secret in production
const VISHWAKARMA_DEFAULT_TOKEN = null;

function verifyVishwakarmaToken(token, env, isSameOrigin = false) {
  if (isSameOrigin) return { valid: true };
  const validToken = env.VISHWAKARMA_TOKEN || VISHWAKARMA_DEFAULT_TOKEN;
  if (!token) return { valid: false, error: "Missing auth token", status: 401 };
  if (token !== validToken) return { valid: false, error: "Invalid token", status: 403 };
  return { valid: true };
}

async function handleVishwakarmaAPI(request, env, url, corsHeaders) {
  const pathname = url.pathname.replace('/api/v1/vishwakarma', '');
  const origin = request.headers.get('Origin') || request.headers.get('Referer') || '';
  const isSameOrigin = origin.includes(url.host) || !origin;
  
  const token = request.headers.get('X-Auth-Token');
  const authResult = verifyVishwakarmaToken(token, env, isSameOrigin);
  
  if (!authResult.valid) {
    return errorJson(authResult.status === 403 ? 'FORBIDDEN' : 'UNAUTHORIZED', authResult.error, {}, authResult.status, corsHeaders);
  }

  const j = (data, status = 200) => json(data, status, corsHeaders);

  switch (pathname) {
    case '/health':
      return j({
        status: "healthy",
        service: "Vishwakarma AI Forge",
        mode: "cloudflare-workers",
        timestamp: new Date().toISOString(),
        workers_ai: env.AI ? "available" : "not_configured"
      });
    case '/system':
      return j({
        status: "connected",
        mode: "cloudflare-workers",
        service: "Vishwakarma AI Forge",
        timestamp: new Date().toISOString(),
        environment: {
          platform: "Cloudflare Workers",
          runtime: "V8 Isolates",
          datacenter: "Edge Network",
          workers_ai: env.AI ? "available" : "not_configured"
        },
        system: {
          os: "Cloudflare Workers",
          os_release: "Edge Runtime",
          cpu_count: 1,
          memory_total_gb: 0.125,
          memory_available_gb: 0.125,
          docker_container_count: 0
        },
        features: { workers_ai: !!env.AI, kv: !!env.RESOURCES }
      });
    case '/install':
      return j({
        message: "AI Forge deployment sync initiated",
        status: "started",
        mode: "cloudflare-workers",
        instructions: ["Access Mission Control in the Vishwakarma Dashboard."]
      });
    case '/start': {
      let body;
      try { body = await request.json(); } catch (e) { body = { prompt: null }; }
      const prompt = body.prompt || 'Generate project structure';
      if (!prompt || prompt.length < 3 || prompt.length > 500) {
        return errorJson('VALIDATION_ERROR', 'Prompt must be between 3 and 500 characters', {}, 400, corsHeaders);
      }
      if (env.AI) {
        try {
          const aiResponse = await env.AI.run('@cf/meta/llama-3-8b-instruct', {
            messages: [
              { role: 'system', content: 'You are Vishwakarma, the divine architect. Provide concise, high-grade responses for infrastructure and AI dev missions.' },
              { role: 'user', content: prompt }
            ],
            max_tokens: 1024, temperature: 0.7
          });
          return j({ message: "Mission sequence completed", status: "success", prompt, response: aiResponse.response, workers_ai: true });
        } catch (e) {
          return errorJson('INTERNAL_ERROR', 'AI processing failed: ' + e.message, {}, 500, corsHeaders);
        }
      }
      return j({ message: "Workers AI not available", status: "unavailable", prompt });
    }
    default:
      return errorJson('NOT_FOUND', 'Endpoint not found', {}, 404, corsHeaders);
  }
}

// ════════════════════════════════════════════════════════════════
// DPDP COMPLIANCE HELPERS
// ════════════════════════════════════════════════════════════════

function getClientIP(request) {
  return request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || '127.0.0.1';
}

async function verifyAuth(request, env) {
  const auth = request.headers.get('Authorization');
  if (!auth?.startsWith('Bearer ')) return null;
  const token = auth.slice(7);
  try {
    const baUrl = betterAuthUrl(env);
    const resp = await fetch(`${baUrl}/verify`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    if (!data.valid) return null;
    if (data.user?.app && data.user.app !== APP_NAME) return null; // cross-app session → deny
    return { id: data.user.id, sub: data.user.id, email: data.user.email, name: data.user.name };
  } catch { return null; }
}

// Cookie-session twin of verifyAuth: resolves the browser's better-auth
// session cookie to a user (udhyam pattern). Powers admin visibility +
// session-based data access for logged-in admins.
async function verifyCookieSession(request, env) {
  const cookie = request.headers.get('Cookie') || '';
  const m = cookie.match(/better-auth\.session_token=([^;]+)/);
  if (!m) return null;
  try {
    const res = await fetch(`${betterAuthUrl(env)}/session`, {
      headers: { Cookie: `better-auth.session_token=${m[1]}` },
    });
    if (!res.ok) return null;
    const data = await res.json();
    const user = data?.user || data?.data?.user || null;
    if (!user) return null;
    if (user.app && user.app !== APP_NAME) return null;
    return { id: user.id, email: user.email, name: user.name, emailVerified: user.emailVerified === true || user.email_verified === true };
  } catch { return null; }
}

function adminEmails(env) {
  return (env.ADMIN_EMAIL || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
}

async function sessionIsAdmin(request, env) {
  const allow = adminEmails(env);
  if (!allow.length) return false;
  const me = await verifyCookieSession(request, env);
  // Verified-email gate (matches bepara/chitragupta/udhyam): autoSignIn grants
  // sessions before verification, so the email match alone is spoofable.
  // Fail closed: absent flag = deny (revert this commit if a legit admin
  // session ever lacks the field - it would show as sudden 403s, not silent).
  if (!me?.email || me.emailVerified !== true) return false;
  return allow.includes(me.email.toLowerCase());
}

const BETTER_AUTH_FALLBACK = 'https://api.vayalabs.in';
function betterAuthUrl(env) {
  // Production uses the env BETTER_AUTH_URL secret; the fallback below is
  // local-dev only and now also points at the TLS origin.
  const base = env.BETTER_AUTH_URL?.replace(/\/auth\/v2\/?$/, '').replace(/\/api\/auth\/?$/, '') || BETTER_AUTH_FALLBACK;
  return `${base}/api/auth`;
}

// App isolation (ACHA-264 pattern): the shared Better-Auth instance serves many
// apps; `user.app` tags which app an account belongs to. Sign-up must send `app`
// top-level, and every authed request must reject cross-app accounts.
const APP_NAME = 'vishwakarma';

async function betterAuthFetch(path, env, options = {}) {
  const url = `${betterAuthUrl(env)}${path}`;
  const res = await fetch(url, {
    method: options.method || 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-app-name': APP_NAME,
      ...(options.headers || {}),
    },
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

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

async function logPIIAudit(env, userId, action, entityType, entityId, request) {
  return pgQuery(env, 'pii_audit_log', {
    method: 'POST',
    body: {
      user_id: userId,
      action,
      entity_type: entityType,
      entity_id: entityId,
      ip_address: getClientIP(request),
      user_agent: request.headers.get('user-agent') || '',
      metadata: {}
    }
  });
}

// ════════════════════════════════════════════════════════════════
// BETTER-AUTH PROXY HANDLER
// ════════════════════════════════════════════════════════════════

async function handleBetterAuthProxy(request, env, corsHeaders, j) {
  const url = new URL(request.url);
  const path = url.pathname.replace('/api/auth', '');
  const method = request.method;

  if (method === 'GET' && path === '/session') {
    return await proxyBetterAuth('GET', `/session`, request, env, corsHeaders, j);
  }

  const body = await request.json().catch(() => ({}));
  // ACHA-264: server requires `app` top-level on sign-up. Inject it so every
  // sign-up flow (register/provision/login, all via /api/auth/sign-up) is tagged.
  if (path === '/sign-up') body.app = APP_NAME;
  const { ok, status, data } = await betterAuthFetch(path, env, {
    method: 'POST',
    body,
    headers: method === 'POST' && request.headers.get('Authorization')
      ? { 'Authorization': request.headers.get('Authorization') }
      : undefined,
  });

  if (path === '/sign-up' && ok && data?.user?.id) {
    const email = data.user.email || body.email;
    const name = body.name || email?.split('@')[0] || 'User';
    try {
      await pgQuery(env, 'clients', {
        method: 'POST',
        body: { id: data.user.id, email, name, company_name: body.companyName || name },
        single: true
      });
      await pgQuery(env, 'consent_records', {
        method: 'POST',
        body: { user_id: data.user.id, feature: 'credential_storage', granted: true, ip_address: getClientIP(request), user_agent: request.headers.get('user-agent') || '' }
      });
    } catch (_) { /* ponytail: non-fatal consent-record failure */ }
  }

  // ACHA-264: reject cross-app sign-ins. Only enforced when the account exists
  // (data.user present); failed credential attempts fall through to the generic
  // error return below.
  if (path === '/sign-in' && data?.user?.app && data.user.app !== APP_NAME) {
    return errorJson('UNAUTHORIZED', `Access denied: this account is not registered with ${APP_NAME}.`, {}, 401, corsHeaders);
  }

  if (path === '/sign-in' && ok && data.token) {
    return j({ user: data.user, session: data.session, token: data.token }, status);
  }

  return j(data, status);
}

async function proxyBetterAuth(httpMethod, path, request, env, corsHeaders, j) {
  const url = `${betterAuthUrl(env)}${path}`;
  const headers = { 'Content-Type': 'application/json' };
  const auth = request.headers.get('Authorization');
  if (auth) headers['Authorization'] = auth;
  // Forward Origin for Better-Auth app derivation (via hostname map)
  const origin = request.headers.get('Origin');
  if (origin) headers['Origin'] = origin;
  // Explicitly set x-app-name so Better-Auth knows which app this request is for
  headers['x-app-name'] = APP_NAME;
  try {
    const res = await fetch(url, { method: httpMethod, headers });
    const data = await res.json().catch(() => ({}));
    if (data?.user?.app && data.user.app !== APP_NAME) {
      return errorJson('UNAUTHORIZED', `Access denied: this account is not registered with ${APP_NAME}.`, {}, 401, corsHeaders);
    }
    return j(data, res.status);
  } catch (e) {
    return errorJson('PROXY_ERROR', 'Auth proxy failed', {}, 502, corsHeaders);
  }
}

// ════════════════════════════════════════════════════════════════
// DPDP ROUTE HANDLERS
// ════════════════════════════════════════════════════════════════

async function handleDPDPErasure(request, env, corsHeaders, j) {
  const user = await verifyAuth(request, env);
  if (!user) return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401, corsHeaders);
  const userId = user.id || user.sub;

  const existing = await pgQuery(env, 'deletion_requests', {
    params: { 'user_id': `eq.${userId}`, 'status': 'in.(pending,exporting,exported,deleting)', 'order': 'requested_at.desc', 'limit': '1' }
  });
  if (existing.ok && existing.data?.length > 0) {
    return errorJson('CONFLICT', 'A deletion request is already in progress', { existing: existing.data[0] }, 409, corsHeaders);
  }

  const now = new Date();
  const scheduled = new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString();
  const result = await pgQuery(env, 'deletion_requests', {
    method: 'POST',
    body: {
      user_id: userId,
      scheduled_for: scheduled,
      export_data: true,
      metadata: { requested_via: 'api', ip: getClientIP(request) }
    },
    single: true
  });

  if (!result.ok) return errorJson('INTERNAL_ERROR', 'Failed to create deletion request', {}, 500, corsHeaders);
  await logPIIAudit(env, userId, 'deletion_requested', 'deletion_requests', result.data?.id, request);

  return j({
    success: true,
    cancel_token: result.data.cancel_token,
    scheduled_for: result.data.scheduled_for,
    message: 'Deletion scheduled in 48 hours. Use cancel_token to cancel within that window.'
  });
}

async function handleDPDPCancelDeletion(request, env, corsHeaders, j) {
  const body = await request.json().catch(() => ({}));
  const { cancel_token } = body;
  if (!cancel_token) return errorJson('VALIDATION_ERROR', 'cancel_token required', {}, 400, corsHeaders);

  const match = await pgQuery(env, 'deletion_requests', {
    params: { 'cancel_token': `eq.${cancel_token}`, 'status': 'eq.pending' }
  });
  if (!match.ok || !match.data?.length) {
    return errorJson('NOT_FOUND', 'No pending deletion request found for this token', {}, 404, corsHeaders);
  }

  const req = match.data[0];
  const result = await pgQuery(env, 'deletion_requests', {
    method: 'PATCH',
    body: { status: 'cancelled', metadata: { ...req.metadata, cancelled_at: new Date().toISOString() } },
    params: { 'id': `eq.${req.id}` }
  });

  if (!result.ok) return errorJson('INTERNAL_ERROR', 'Failed to cancel deletion request', {}, 500, corsHeaders);
  await logPIIAudit(env, req.user_id, 'deletion_cancelled', 'deletion_requests', req.id, request);

  return j({ success: true, message: 'Deletion request cancelled' });
}

async function handleDPDPGetConsent(request, env, corsHeaders, j) {
  const user = await verifyAuth(request, env);
  if (!user) return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401, corsHeaders);
  const userId = user.id || user.sub;

  const [versionRes, consentRes] = await Promise.all([
    pgQuery(env, 'consent_versions', { params: { 'superseded_at': 'is.null', 'order': 'version.desc', 'limit': '1' }, single: true }),
    pgQuery(env, 'consent_records', {
      params: { 'user_id': `eq.${userId}`, 'order': 'feature.asc,granted_at.desc' }
    })
  ]);

  const latestConsents = {};
  if (consentRes.ok && consentRes.data) {
    for (const row of consentRes.data) {
      if (!latestConsents[row.feature]) latestConsents[row.feature] = row;
    }
  }

  return j({
    version: versionRes.ok ? versionRes.data : null,
    consents: Object.values(latestConsents)
  });
}

async function handleDPDPPostConsent(request, env, corsHeaders, j) {
  const user = await verifyAuth(request, env);
  if (!user) return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401, corsHeaders);
  const userId = user.id || user.sub;

  const body = await request.json().catch(() => ({}));
  const { feature, granted } = body;
  const validFeatures = ['credential_storage', 'provisioning', 'email_updates', 'marketing'];
  if (!feature || !validFeatures.includes(feature)) {
    return errorJson('VALIDATION_ERROR', `feature must be one of: ${validFeatures.join(', ')}`, {}, 400, corsHeaders);
  }
  if (typeof granted !== 'boolean') {
    return errorJson('VALIDATION_ERROR', 'granted must be a boolean', {}, 400, corsHeaders);
  }

  const versionRes = await pgQuery(env, 'consent_versions', {
    params: { 'superseded_at': 'is.null', 'order': 'version.desc', 'limit': '1' }
  });
  const consentVersionId = versionRes.ok && versionRes.data?.length > 0 ? versionRes.data[0].id : null;

  const now = new Date().toISOString();
  const result = await pgQuery(env, 'consent_records', {
    method: 'POST',
    body: {
      user_id: userId,
      feature,
      granted,
      granted_at: now,
      revoked_at: granted ? null : now,
      consent_version_id: consentVersionId,
      ip_address: getClientIP(request),
      user_agent: request.headers.get('user-agent') || ''
    },
    single: true
  });

  if (!result.ok) {
    const detail = result.data?.message || result.data?.details || JSON.stringify(result.data);
    return errorJson('INTERNAL_ERROR', 'Failed to record consent', { detail }, 500, corsHeaders);
  }
  await logPIIAudit(env, userId, granted ? 'consent_granted' : 'consent_revoked', 'consent_records', result.data?.id, request);

  return j({ success: true, consent: result.data });
}

async function handleDPDPGrievance(request, env, corsHeaders, j) {
  const body = await request.json().catch(() => ({}));
  const { name, email, phone, type, description } = body;
  const validTypes = ['access', 'correction', 'erasure', 'consent', 'breach', 'marketing', 'other'];

  if (!name?.trim()) return errorJson('VALIDATION_ERROR', 'name is required', {}, 400, corsHeaders);
  if (!email?.trim()) return errorJson('VALIDATION_ERROR', 'email is required', {}, 400, corsHeaders);
  if (!type || !validTypes.includes(type)) {
    return errorJson('VALIDATION_ERROR', `type must be one of: ${validTypes.join(', ')}`, {}, 400, corsHeaders);
  }
  if (!description?.trim()) return errorJson('VALIDATION_ERROR', 'description is required', {}, 400, corsHeaders);

  const result = await pgQuery(env, 'grievances', {
    method: 'POST',
    body: { name: name.trim(), email: email.trim(), phone: phone?.trim() || null, type, description: description.trim() },
    single: true
  });

  if (!result.ok) return errorJson('INTERNAL_ERROR', 'Failed to submit grievance', {}, 500, corsHeaders);
  await logPIIAudit(env, null, 'grievance_submitted', 'grievances', result.data?.id, request);

  return j({ success: true, reference_number: result.data.reference_number, message: 'Grievance submitted. Reference number: ' + result.data.reference_number });
}

const ALLOWED_ORIGINS = [
  'https://vishwakarma.pages.dev',
  'https://vishwakarma-ops.pages.dev',
  'https://vishwakarma.vayalabs.in',
];

// The catalogue and the money live in the engine, not here. MANIFESTS is
// generated from services/*/service.json (CI verifies it is current) so the
// storefront, the checkout and the contract can never drift apart.
import { MANIFESTS } from '../engine/manifests.generated.mjs';
import { OFFERS } from '../engine/offers.generated.mjs';
import { propose, quote, termsSnapshot, reconcile, validateInputs, healthCheck, orderForm } from '../engine/catalog.mjs';
import { buildEnv, buildStartup } from '../engine/providers/script.mjs';
import { probeUrl } from '../engine/providers/gcp-vm.mjs';
import { PROVIDERS } from '../engine/providers/index.mjs';

// Values the customer supplied for inputs the manifest marks `secret`. These are
// credentials (an SSH key, a GitHub PAT) and are held apart from the order record
// so the order document itself stays safe to read, log or return over the API.
function getValAny(values, key) {
  const v = values || {};
  for (const [k, vv] of Object.entries(v)) {
    if (vv && typeof vv === 'object' && !Array.isArray(vv) && vv[key] != null) return vv[key];
  }
  if (v[key] != null && typeof v[key] !== 'object') return v[key];
  return undefined;
}
function stripSecrets(values) {
  const secretKeys = new Set(MANIFESTS.flatMap((m) => m.inputs.filter((i) => i.type === 'secret').map((i) => i.key)));
  const out = {};
  for (const [k, v] of Object.entries(values || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      out[k] = stripSecrets(v);
      continue;
    }
    if (secretKeys.has(k)) continue;
    out[k] = v;
  }
  return out;
}

// stripSecrets threw the secrets away, which made every paid order impossible to
// fulfil — the token CI needs was gone before anyone could approve or build. So
// keep them, encrypted, in one `secretsEnc` blob, following the same *Enc
// convention as client credentials. The order record holds ciphertext only; the
// fulfilment route hands CI the ciphertext and the runner holds the key.
async function encryptOrderSecrets(values, env) {
  const secretKeys = MANIFESTS.flatMap((m) => m.inputs.filter((i) => i.type === 'secret').map((i) => i.key));
  const secrets = {};
  for (const k of secretKeys) {
    const vv = getValAny(values, k);
    if (vv) secrets[k] = vv;
  }
  return Object.keys(secrets).length ? await encryptValue(JSON.stringify(secrets), env) : null;
}

// The inverse. Runs on the fulfilment path and nowhere else: an order's secrets
// are read once, in memory, by the thing that uses them.
async function decryptOrderSecrets(order, env) {
  if (!order?.secretsEnc) return {};
  try {
    return JSON.parse(await decryptValue(order.secretsEnc, env)) || {};
  } catch {
    // A record that cannot be read is one we must not silently build from.
    return {};
  }
}

// A cloud-init n8n install takes minutes. A Worker request cannot: it is already
// spent on the VM create by the time the install is still running. So this waits
// for a bounded window and reports honestly rather than pretending — a timeout
// means "still installing", not "failed", and the resume path re-checks without
// ever creating a second machine.
// Capacity-aware helpers for free-tier provisioning
function estimateCapacityETA() {
  // Based on Oracle free-tier capacity patterns
  // Morning IST (00-06 UTC) typically has more availability
  const now = new Date();
  const hour = now.getUTCHours();
  let baseMinutes;
  if (hour >= 0 && hour < 6) baseMinutes = 3;      // Night/morning - higher availability
  else if (hour >= 6 && hour < 12) baseMinutes = 10; // Morning - moderate
  else if (hour >= 12 && hour < 18) baseMinutes = 20; // Afternoon - lower
  else baseMinutes = 15;                              // Evening
  
  const eta = new Date(Date.now() + baseMinutes * 60 * 1000);
  return {
    minutes: baseMinutes,
    etaISO: eta.toISOString(),
    bestWindow: '00:00-06:00 UTC (morning IST)',
    note: 'Based on historical free-tier capacity patterns'
  };
}

function getAlternativeServices(primaryManifest) {
  const alternatives = [];
  
  if (primaryManifest.id === 'vm-a1-oci') {
    alternatives.push(
      {
        id: 'vm-oci',
        name: 'AMD E2.1.Micro (Always Free)',
        description: 'x86, 1 OCPU / 1 GB — separate free pool, usually available',
        shape: 'VM.Standard.E2.1.Micro',
        tradeoff: 'Less RAM/CPU but immediate provisioning',
        estimatedETA: 'Immediate'
      },
      {
        id: 'vm-gcp',
        name: 'GCP e2-micro (Always Free)',
        description: 'x86, 0.25 vCPU / 1 GB — Google Cloud free tier',
        shape: 'e2-micro',
        tradeoff: 'Different cloud, requires GCP project',
        estimatedETA: 'Immediate'
      }
    );
  }
  
  return alternatives;
}

function getPricingGuidance(manifest) {
  const guidance = {
    current: 'Free (Always Free tier)',
    paidOptions: [],
    upgradeTriggers: []
  };
  
  if (manifest.id === 'vm-a1-oci') {
    guidance.paidOptions = [
      {
        tier: 'A1 Flex Pay-as-you-go',
        shape: 'VM.Standard.A1.Flex',
        ocpus: 4,
        memoryGb: 24,
        estimatedMonthlyUSD: 30,
        note: 'Pay for what you use beyond free tier'
      },
      {
        tier: 'A1 Flex Monthly Flex',
        shape: 'VM.Standard.A1.Flex',
        ocpus: 4,
        memoryGb: 24,
        estimatedMonthlyUSD: 45,
        note: 'Reserved capacity, guaranteed availability'
      }
    ];
    guidance.upgradeTriggers = [
      'Need >2 OCPU or >12 GB RAM',
      'Require guaranteed capacity (no wait)',
      'Production workloads needing SLA'
    ];
  }
  
  return guidance;
}

//
// The budget is an env override so the "still installing" path is testable without
// making the suite wait out the real window.
const HEALTH_BUDGET_MS = 20_000;
const HEALTH_POLL_MS = 4_000;

async function waitForHealth(manifest, values, budgetMs = HEALTH_BUDGET_MS) {
  const provision = manifest.provision;
  const check = healthCheck(manifest);
  // healthCheck returns a {placeholder} template; substitute from the order values
  // so the URL is derived in exactly one place.
  const url = check.url.replace(/\{([^}]+)\}/g, (_, key) => getValAny(values, key) || '');
  if (url.includes('{')) return { ok: false, url, pending: false, reason: 'no value for the readiness URL' };

  const budget = Math.min(budgetMs, HEALTH_BUDGET_MS);
  const deadline = Date.now() + budget;
  for (;;) {
    if (await probeUrl(url, 5000)) return { ok: true, url, pending: false };
    const remaining = deadline - Date.now();
    // Never sleep past the deadline: a 4s nap inside a 1s budget is a request
    // that runs long for no reason.
    if (remaining <= 0) return { ok: false, url, pending: true };
    await new Promise((r) => setTimeout(r, Math.min(HEALTH_POLL_MS, remaining)));
  }
}

// Paise to a currency string. Zero-decimal currencies (JPY) must not get ".00".
function fmtMoney(paise, currency = 'INR') {
  const minor = { JPY: 0, KRW: 0 }[currency] ?? 2;
  return new Intl.NumberFormat('en-IN', { style: 'currency', currency, minimumFractionDigits: minor, maximumFractionDigits: minor }).format((paise || 0) / 10 ** minor);
}


export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    const origin = request.headers.get('Origin') || '';

    // Handle same-origin (missing Origin header) or trusted origins
    const ALLOWED_ORIGIN = ALLOWED_ORIGINS.includes(origin) || origin === '' || !origin
      ? (origin || '*')
      : (env.ALLOWED_ORIGIN || ALLOWED_ORIGINS[0]);

    const corsHeaders = cors(ALLOWED_ORIGIN);

    if (method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders });

    // Public by design: /api/* is authed per-endpoint via Better-Auth sessions,
    // portal tokens, isAdmin/isOwner, and KV rate limits — not a blanket CF-Access gate.

    const j = (data, status = 200) => json(data, status, corsHeaders);

    // Authentication Helpers
    const isAdmin = async (req) => {
      // Cloudflare Access: only trust the JWT if it cryptographically verifies
      // (dangling CF-Access-Jwt-Assertion headers are never trusted by themselves).
      const cfAccessJwt = req.headers.get('CF-Access-Jwt-Assertion');
      if (cfAccessJwt && await verifyCfAccessJwt(cfAccessJwt, env)) return true;

      const authHeader = req.headers.get('Authorization');
      const secret = req.headers.get('X-Admin-Secret') || req.headers.get('X-Admin-Action');
      if (env.ADMIN_PASSWORD && safeEqual(secret, env.ADMIN_PASSWORD)) return true;
      if (authHeader) {
        const [type, credentials] = authHeader.split(' ');
        if (type === 'Basic' && credentials) {
          try {
            const [username, password] = atob(credentials).split(':');
            if (env.ADMIN_PASSWORD && safeEqual(password, env.ADMIN_PASSWORD)) return true;
          } catch (e) { return false; }
        }
      }
      return false;
    };

    const isOwner = (req) => {
      const authHeader = req.headers.get('Authorization');
      if (authHeader) {
        const [type, credentials] = authHeader.split(' ');
        if (type === 'Basic' && credentials) {
          try {
            const [username] = atob(credentials).split(':');
            if (env.ADMIN_EMAIL && username === env.ADMIN_EMAIL) return true;
          } catch (e) { return false; }
        }
      }
      return false;
    };

    const canAccess = async (req) => (await isAdmin(req)) || isOwner(req) || (await sessionIsAdmin(req, env));

    // Portal token for THIS client, or admin/owner. Used by /logs and /history.
    const clientCanAccess = async (req, url, clientId) => {
      const authHeader = req.headers.get('Authorization');
      const token = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : url.searchParams.get('token') || url.searchParams.get('key');
      if (token) {
        const tokenData = await env.RESOURCES.get(`portal-token:${token}`, 'json');
        if (tokenData && tokenData.clientId === clientId) return true;
      }
      return canAccess(req);
    };

    try {

      // ── Vishwakarma AI Forge ───────────────────────────────────────────────
      if (path.startsWith('/api/v1/vishwakarma')) {
        return handleVishwakarmaAPI(request, env, url, corsHeaders);
      }

       // ── Health ──────────────────────────────────────────────────────────────
       if (method === 'GET' && (path === '/api/health' || path === '/health')) {
         let kvStatus = 'unknown';
         try {
           if (env.RESOURCES) {
             await env.RESOURCES.get('health_check');
             kvStatus = 'ok';
           }
         } catch (e) { kvStatus = 'error'; }

         return j({
           service: 'vishwakarma',
           status: 'ok',
           timestamp: new Date().toISOString(),
           checks: { kv: kvStatus }
         });
       }

       // ── Better-Auth Proxy ─────────────────────────────────────────────
       if (method === 'POST' && path.startsWith('/api/auth/sign-in')) {
         return handleBetterAuthProxy(request, env, corsHeaders, j);
       }
       if (method === 'POST' && path.startsWith('/api/auth/sign-up')) {
         return handleBetterAuthProxy(request, env, corsHeaders, j);
       }
       if (method === 'POST' && path.startsWith('/api/auth/forget-password')) {
         return handleBetterAuthProxy(request, env, corsHeaders, j);
       }
       if (method === 'POST' && path.startsWith('/api/auth/reset-password')) {
         return handleBetterAuthProxy(request, env, corsHeaders, j);
       }
       if (method === 'POST' && path.startsWith('/api/auth/sign-out')) {
         return handleBetterAuthProxy(request, env, corsHeaders, j);
       }
       if (method === 'GET' && path.startsWith('/api/auth/session')) {
         return handleBetterAuthProxy(request, env, corsHeaders, j);
       }

       // ── Admin visibility check (udhyam-style gate): session email must be
       // in ADMIN_EMAIL. Used by the console to hide itself from non-admins;
       // data routes stay independently gated by canAccess below.
       if (method === 'GET' && path === '/api/auth/check-admin') {
         return j({ is_admin: await sessionIsAdmin(request, env) });
       }

       // ── Multi-Service Provisioning API ───────────────────────────────
       if (method === 'POST' && path === '/api/provision-multi') {
         if (!(await canAccess(request))) return errorJson('UNAUTHORIZED', 'Admin access required', {}, 401, corsHeaders);
         const { onRequest } = await import('./api/provision-multi.js');
         return onRequest({ request, env });
       }

       // ── A1 Flex Provisioning API (streams provisioning log) ─────────
       if (path.startsWith('/api/provision-a1')) {
         if (!(await canAccess(request))) return errorJson('UNAUTHORIZED', 'Admin access required', {}, 401, corsHeaders);
         const { onRequest } = await import('./api/provision-a1.js');
         return onRequest({ request, env });
       }

       // ── Secret Management API ────────────────────────────────────────
       if (path.startsWith('/api/secrets')) {
         if (!(await canAccess(request))) return errorJson('UNAUTHORIZED', 'Admin access required', {}, 401, corsHeaders);
         const { onRequest } = await import('./api/secrets.js');
         return onRequest({ request, env, params: { name: path.replace('/api/secrets', '').replace(/^\/|\/$/g, '') } });
       }

       // ── DPDP Compliance API ────────────────────────────────────────────
       if (path === '/api/dpdp/consent' && method === 'GET') {
         return handleDPDPGetConsent(request, env, corsHeaders, j);
       }

       if (path === '/api/dpdp/consent' && method === 'POST') {
         return handleDPDPPostConsent(request, env, corsHeaders, j);
       }

       if (path === '/api/dpdp/erasure' && method === 'POST') {
         return handleDPDPErasure(request, env, corsHeaders, j);
       }

       if (path === '/api/dpdp/cancel-deletion' && method === 'POST') {
         return handleDPDPCancelDeletion(request, env, corsHeaders, j);
       }

       if (path === '/api/dpdp/grievance' && method === 'POST') {
         return handleDPDPGrievance(request, env, corsHeaders, j);
       }

       // ── DEBUG: KV Check (Temporary) ──────────────────────────────────────────
      if (method === 'GET' && path === '/api/debug/kv') {
        try {
          const list = await env.RESOURCES.list({ limit: 50 });
          const index = await env.RESOURCES.get('clients_index', 'json');
          return j({
            binding: 'RESOURCES',
            keys_found: list.keys.length,
            keys: list.keys.map(k => k.name),
            clients_index: index,
            timestamp: new Date().toISOString()
          });
        } catch (e) {
          return errorJson('INTERNAL_ERROR', 'KV Access Failed', { message: e.message }, 500, corsHeaders);
        }
      }


      // ════════════════════════════════════════════════════════════════════════
      // SERVICE CATALOGUE + PAID ORDERS
      // ════════════════════════════════════════════════════════════════════════
      // Storefront (vayalabs) advertises; this engine takes the order. Pricing is
      // never written here — it comes from the manifest, so the catalogue page and
      // the checkout can never disagree.

      // GET /api/catalog — the sellable surface. Public and read-only: this is what
      // a customer is allowed to see, so it deliberately omits provision internals
      // (machine type, image, tags) and any input marked secret.
      if (method === 'GET' && path === '/api/catalog') {
        const services = MANIFESTS.map((m) => ({
          id: m.id,
          title: m.title,
          blurb: m.blurb,
          pricing: {
            currency: m.pricing.currency,
            oneTime: m.pricing.one_time,
            recurring: m.pricing.recurring || 0,
            recurringCadence: m.pricing.recurring_cadence || null,
            recurringOptional: m.pricing.recurring_optional !== false,
          },
          // A human approves anything that costs money. Surfacing this lets the
          // storefront promise "verified before build" without hard-coding it.
          autoApprovable: !!m.auto_approvable,
          inputs: m.inputs.map((i) => ({
            key: i.key, type: i.type, label: i.label, required: !!i.required, hint: i.hint || null,
          })),
          // The full form — order-level fields (name, payment reference, consent)
          // merged with this service's own — so the order page renders from the
          // same list validateInputs enforces and cannot drift from it.
          orderForm: orderForm([m]).map((i) => ({
            key: i.key, type: i.type, label: i.label, group: i.group || 'Details',
            required: !!i.required, hint: i.hint || null,
            pattern: i.pattern || null, options: i.options || null, default: i.default ?? null,
            // The per-option price and the provider-cost line, so the page can show
            // "this choice costs X, and Google bills Y to your card" without the page
            // inventing either number. These are OUR manifest's own tables — the same
            // ones quote() prices from, so what the page shows is what the order charges.
            optionPrices: i.option_prices || null,
            optionNotes: i.option_notes || null,
            optionDetails: i.option_details || null,
            // Help affordances: guide anchor + inline steps + runnable command.
            // Same trust model as the pricing tables — manifest data the page
            // renders verbatim, never anything the request supplies.
            guide: i.guide || null,
            steps: i.steps || null,
            command: i.command || null,
          })),
          // Product grouping for the picker: services sharing a product id are
          // variants (cloud choices), not separate products. Same trust model —
          // manifest data rendered verbatim.
          product: m.product || null,
          variantLabel: m.variant_label || null,
          // Delivery mode: a guide service hands over a section of
          // /serverless-guides.html instead of building anything. The order page
          // branches its consent and delivery copy on this; the payment copy
          // follows the price instead — a guide now carries the setup fee, and
          // only a ₹0 cart may claim its payment will never be matched.
          guide: m.guide_anchor || null,
          // Regions where the provider charges us nothing. The page turns this into the
          // "this choice is free / this one is billed to you" split.
          freeTierRegions: m.requires.allowed_regions || [],
        }));
        return j({ services, count: services.length });
      }

      // POST /api/quote — price a cart. No side effects, no rate-limit bypass, no
      // order created. The customer sees this before paying, and the order route
      // re-quotes server-side; this one is only ever what the page displays.
      if (method === 'POST' && path === '/api/quote') {
        const body = await request.json().catch(() => ({}));
        const ids = Array.isArray(body.ids) ? body.ids : [];
        if (!ids.length) return errorJson('VALIDATION_ERROR', 'ids: pick at least one service', {}, 400, corsHeaders);
        if (ids.length > 20) return errorJson('VALIDATION_ERROR', 'ids: too many services', {}, 400, corsHeaders);

        const chosen = [];
        for (const id of ids) {
          const m = MANIFESTS.find((x) => x.id === id);
          if (!m) return errorJson('VALIDATION_ERROR', `unknown service: ${id}`, {}, 400, corsHeaders);
          chosen.push(m);
        }

        // Offers go in so the free-tier evidence is re-checked on every quote, not
        // only at build time — an offer can go stale between deploys. Fails closed:
        // no registry ⇒ no auto-approval.
        // `values` is what the price follows: a select carrying option_prices replaces
        // the service fee with the price of the option actually chosen. The engine reads
        // that price out of the manifest's own table, so a client cannot post a cheap
        // value and be charged a cheap price for an expensive box.
        const cart = quote(chosen, {
          recurring: body.recurring || {}, values: body.values || {}, offers: OFFERS, now: Date.now(),
        });
        // Cost warnings travel with the displayed price, so the page can show both
        // the Vaya fee and the provider charges behind the same selection. Errors are
        // deliberately not returned here: a partial quote is still useful while the
        // customer is filling the form in, and only /api/order validates a submission.
        const { warnings } = validateInputs(chosen, body.values || {});
        return j({ ...cart, currency: chosen[0].pricing.currency, warnings });
      }

      // POST /api/propose — rank placements for a set of requirements. Same
      // posture as /api/quote: public, read-only, no side effects, priced from
      // the manifests so the page can show options it cannot invent. The order
      // route still re-quotes and re-validates whatever the customer picks.
      if (method === 'POST' && path === '/api/propose') {
        const body = await request.json().catch(() => ({}));
        const requirements = Array.isArray(body.requirements) ? body.requirements : [];
        const { placements, errors } = propose(MANIFESTS, { requirements, now: Date.now() });
        if (errors.length) return errorJson('VALIDATION_ERROR', 'check the requested products', { errors }, 400, corsHeaders);
        return j({ placements, count: placements.length });
      }

      // POST /api/order — a request, not a build. Held as pending_approval; the
      // price and terms are snapshotted here so a later price change can never
      // re-price an order the customer already agreed to.
      if (method === 'POST' && path === '/api/order') {
        const rateLimit = await checkRateLimit(env, path, request.headers.get('CF-Connecting-IP') || 'unknown', j, corsHeaders);
        if (!rateLimit.allowed) return errorJson('RATE_LIMIT_EXCEEDED', 'Rate limit exceeded', { resetIn: rateLimit.resetIn }, 429, corsHeaders);

        const body = await request.json().catch(() => ({}));
        const ids = Array.isArray(body.ids) ? body.ids : [];
        if (!ids.length) return errorJson('VALIDATION_ERROR', 'ids: pick at least one service', {}, 400, corsHeaders);

        const chosen = [];
        for (const id of ids) {
          const m = MANIFESTS.find((x) => x.id === id);
          if (!m) return errorJson('VALIDATION_ERROR', `unknown service: ${id}`, {}, 400, corsHeaders);
          chosen.push(m);
        }

        // Validate FIRST, then quote. The price follows the selected option, so
        // quoting before validation would price an order from a value we have not
        // yet confirmed is one we even sell. Order matters here.
        // validateInputs returns { ok, errors, warnings }, NOT an array — reading
        // .length off it was always undefined, so this guard never fired and the
        // order route accepted unvalidated input (no consent, no paymentRef, nothing).
        const values = body.values || {};
        const { ok: inputsOk, errors: inputErrors, warnings: inputWarnings } = validateInputs(chosen, values);
        if (!inputsOk) return errorJson('VALIDATION_ERROR', 'check the highlighted fields', { errors: inputErrors }, 400, corsHeaders);

        // Re-quote here, server-side. The price the page showed is never trusted.
        const now = Date.now();
        const cart = quote(chosen, {
          recurring: body.recurring || {}, values, offers: OFFERS, now,
        });

        const snapshot = termsSnapshot(chosen, { recurring: body.recurring || {}, values, offers: OFFERS, now });
        const orderId = `ord_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;

        const order = {
          id: orderId,
          status: 'pending_approval',
          services: chosen.map((m) => m.id),
          // The money, as agreed. Never recomputed from the live registry.
          quote: {
            currency: chosen[0].pricing.currency,
            oneTime: cart.oneTime,
            recurring: cart.recurring,
            recurringCadence: cart.lines.find((l) => l.recurring)?.recurringCadence || null,
          },
          terms: snapshot,
          // Costs the provider will bill the customer directly, captured at order time.
          // We do not collect these — they land on the customer's own card — so this list
          // is the only proof we disclosed them. It is written whether or not the page
          // rendered it, which is what makes the disclosure worth anything later.
          costWarnings: inputWarnings || [],
          contact: { name: values.name || null, email: values.email || null },
          contactPref: values.contactPref || 'auto',
          // Pay first, then submit (owner decision 2026-09-28): the customer pays
          // by UPI/bank and enters the UTR here, so validateInputs requires it
          // above. The admin still verifies it against the bank before approving.
          // This supersedes the interim /api/provision flow, where the reference
          // was optional at request time and recorded at approval.
          paymentRef: values.paymentRef,
          notes: values.notes || null,
          // consent + terms are enforced by validateInputs above; record the proof anyway.
          consentAt: now,
          termsAt: now,
          // Secrets are stored separately and only for provisionable services.
          values: stripSecrets(values),
          // …and kept encrypted rather than discarded, so an approved order can
          // actually be built. Wiped per the input's own wipe_after rule.
          secretsEnc: await encryptOrderSecrets(values, env),
          createdAt: new Date(now).toISOString(),
          updatedAt: new Date(now).toISOString(),
        };

        await env.RESOURCES.put(`order:${orderId}`, JSON.stringify(order));
        const idx = (await env.RESOURCES.get('orders_index', 'json')) || [];
        if (!idx.includes(orderId)) {
          idx.unshift(orderId);
          await env.RESOURCES.put('orders_index', JSON.stringify(idx.slice(0, 500)));
        }

        if (values.email) {
          const free = cart.oneTime === 0;
          sendEmail({
            to: values.email,
            subject: free ? '📋 Vaya Labs — Order received (free)' : '📋 Vaya Labs — Order received',
            html: `<p>Hi ${(values.name || '').trim()},</p>
${free
  ? `<p>We have your order — it is free, so there is no payment to match.</p>
<p>A human still checks it before it goes out, and we will email you the moment it is released.</p>`
  : `<p>We have your order and are checking your payment against our records.</p>
<p>Nothing is provisioned until that matches, and we will email you the moment it does.</p>`}
<p><strong>Order:</strong> <code>${orderId}</code></p>
<p><strong>Total:</strong> ${free ? 'Free' : fmtMoney(cart.oneTime, chosen[0].pricing.currency)}${cart.recurring ? ` + ${fmtMoney(cart.recurring, chosen[0].pricing.currency)}/${snapshot.lines.find((l) => l.recurring)?.recurringCadence || 'month'}` : ''}</p>
<p><strong>Services:</strong> ${cart.lines.map((l) => l.title).join(', ')}</p>
<hr><p style="font-size:12px;color:#888;">Vaya Labs — via Vishwakarma</p>`,
          }, env).catch((e) => console.warn('Order email failed:', e));
        }

        return j({ success: true, orderId, status: 'pending_approval', quote: order.quote });
      }

      // GET /api/order/:id — status lookup by id. Deliberately returns only status
      // and the money, never the stored values: an order id in a URL is not a
      // secret, but the customer's SSH key and GitHub token are not public either.
      if (method === 'GET' && path.match(/^\/api\/order\/[A-Za-z0-9_]+$/)) {
        const orderId = path.split('/')[3];
        const order = await env.RESOURCES.get(`order:${orderId}`, 'json');
        if (!order) return errorJson('NOT_FOUND', 'Order not found', {}, 404, corsHeaders);
        return j({ orderId: order.id, status: order.status, message: order.message || null, services: order.services, quote: order.quote, createdAt: order.createdAt, approvedAt: order.approvedAt || null });
      }

      // One sanitizer for every order surface: the admin queue, the customer's
      // own portal, and (if it ever needs one) any future view. Fields are
      // added here by allowlist — values, secretsEnc, notes and payment
      // internals beyond the typed reference can never leak by forgetting to
      // strip them at a new call site.
      const summarizeOrder = (order) => {
        const warningsOf = (o) => (Array.isArray(o.costWarnings) ? o.costWarnings.filter((w) => typeof w === 'string') : []);
        // Resources, not a resource: one record per provisioned service, so a
        // later amendment can remove one and keep the rest. Legacy single
        // object is read as a one-element list — old orders keep rendering.
        const resourceList = Array.isArray(order.provisioned)
          ? order.provisioned
          : (order.provisioned ? [order.provisioned] : []);
        const sanitizeResource = (r) => ({
          service: r.service || null,
          provider: r.provider || null,
          // Guide delivery: the link into serverless-guides.html. Null for
          // anything that was built — the two never share a record.
          guide: r.guide || null,
          project: r.project || null,
          zone: r.zone || null,
          region: r.region || null,
          instance: r.instance || null,
          // The provider-native handle (GCP instance name, OCI OCID). Needed
          // by the delete path; opaque to the customer, harmless to show.
          providerRef: r.providerRef || null,
          externalIp: r.externalIp || null,
          hostname: r.hostname || null,
          ingress: r.ingress || null,
          healthUrl: r.healthUrl || null,
          live: r.live !== false,
          // What to do with it: the manifest's per-service next steps, stamped
          // at fulfil. Filtered to strings — this reaches the customer's portal.
          handover: Array.isArray(r.handover) ? r.handover.filter((s) => typeof s === 'string') : null,
        });
        const provisioned = resourceList.map(sanitizeResource);
        return {
          id: order.id,
          status: order.status,
          services: order.services || [],
          quote: order.quote || null,
          paymentRef: order.paymentRef || null,
          matchedPaymentRef: order.matchedPaymentRef || null,
          contact: order.contact || null,
          selection: order.values ? {
            project: order.values.project || null,
            zone: order.values.zone || null,
            machine: order.values.machine || null,
            hostname: order.values.hostname || null,
          } : null,
          costWarnings: warningsOf(order),
          message: typeof order.message === 'string' ? order.message : null,
          createdAt: order.createdAt || null,
          approvedAt: order.approvedAt || null,
          handoverAt: order.handoverAt || null,
          provisioned,
          lastError: order.lastError || null,
        };
      };
      const readOrderIndex = async (limit = 100) => {
        const index = (await env.RESOURCES.get('orders_index', 'json')) || [];
        const ids = (Array.isArray(index) ? index : []).slice(0, limit);
        return (await Promise.all(ids.map((id) => env.RESOURCES.get(`order:${id}`, 'json')))).filter(Boolean);
      };

      // GET /api/orders — admin-only verification queue. Returns the operational
      // fields needed to match a UTR and start a build: identities, amounts,
      // references, warnings and provisioning targets. It never returns stored
      // form values, encrypted secrets, notes or payment internals beyond the
      // reference the customer typed.
      if (method === 'GET' && path === '/api/orders') {
        if (!(await canAccess(request))) return errorJson('UNAUTHORIZED', 'Admin access required', {}, 401, corsHeaders);
        const wanted = url.searchParams.get('status') || 'pending_approval';
        const allowed = new Set(['pending_approval', 'approved', 'provisioning', 'handed_over', 'decommissioned', 'rejected', 'needs_info', 'all']);
        if (!allowed.has(wanted)) {
          return errorJson('VALIDATION_ERROR', 'status: pending_approval, approved, provisioning, handed_over, decommissioned, rejected, needs_info or all', {}, 400, corsHeaders);
        }

        const orders = (await readOrderIndex())
          .filter((order) => wanted === 'all' || order.status === wanted)
          .map(summarizeOrder)
          .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));

        return j({ status: wanted, count: orders.length, orders });
      }

      // GET /api/orders/mine — the customer portal's read model. Session email
      // decides: the orders whose contact email matches the signed-in user, and
      // nothing else. Same sanitizer as the admin queue, so the shape cannot
      // drift into leaking — the paymentRef shown is the customer's own UTR.
      if (method === 'GET' && path === '/api/orders/mine') {
        const me = await verifyCookieSession(request, env);
        if (!me?.email) return errorJson('UNAUTHORIZED', 'Sign in to view your orders', {}, 401, corsHeaders);
        const mine = (await readOrderIndex())
          .filter((order) => (order.contact?.email || '').toLowerCase() === me.email.toLowerCase())
          .map(summarizeOrder)
          .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
        return j({ orders: mine, count: mine.length, email: me.email });
      }

      // POST /api/order/approve — an admin matched the payment, so this held order
      // may now be built. The ONLY route that fires a build. Refuses anything not
      // pending_approval, so a double-click cannot provision twice.
      if (method === 'POST' && path === '/api/order/approve') {
        if (!(await canAccess(request))) return errorJson('UNAUTHORIZED', 'Admin access required', {}, 401, corsHeaders);
        const body = await request.json().catch(() => ({}));
        if (!body.orderId) return errorJson('VALIDATION_ERROR', 'orderId required', {}, 400, corsHeaders);

        const order = await env.RESOURCES.get(`order:${body.orderId}`, 'json');
        if (!order) return errorJson('NOT_FOUND', 'Order not found', {}, 404, corsHeaders);
        // needs_info orders re-enter here: the customer supplied the missing piece
        // out of band (usually by replying to the request email), the admin checked
        // it, and approval proceeds exactly as if it had never been held up.
        if (order.status !== 'pending_approval' && order.status !== 'needs_info') {
          return errorJson('BAD_REQUEST', `Order is ${order.status}, not pending_approval`, {}, 409, corsHeaders);
        }

        // Drift check: if the registry moved since the quote, this must not quietly
        // build at a price the customer never saw. Requote is the only safe answer.
        //
        // Reconcile against the selection they actually chose. Reconcile quotes the
        // base price unless it is told which option was picked, so an order for the
        // 4GB box was compared against the 1GB price and every single one of them
        // came back PRICE_CHANGED — a paid order could be placed but never approved.
        const chosen = order.services.map((id) => MANIFESTS.find((m) => m.id === id)).filter(Boolean);
        const { action, drift } = reconcile(order.terms, chosen, {
          offers: OFFERS, now: Date.now(), values: order.values || {},
        });
        if (action === 'requote') {
          return errorJson('PRICE_CHANGED', 'Price changed since this order was placed — requote with the customer', { drift }, 409, corsHeaders);
        }

        const now = new Date().toISOString();
        const matchedRef = body.paymentRef || order.paymentRef || null;
        await env.RESOURCES.put(`order:${order.id}`, JSON.stringify({
          ...order,
          status: 'approved',
          approvedAt: now,
          matchedPaymentRef: matchedRef,
          updatedAt: now,
        }));

        // Provisioning is fired by the fulfilment path, not here: an approved order
        // may be a delivered service with no VM at all. See notes in session.md.
        return j({ success: true, orderId: order.id, status: 'approved' });
      }

      // POST /api/order/reject — the money did not check out and will not: a
      // wrong UTR with no matching payment, a fraudulent order, a duplicate the
      // customer already replaced. Terminal. Nothing may ever build from here —
      // fulfil refuses anything that is not approved/provisioning, so this needs
      // no counterpart guard, only the status itself.
      if (method === 'POST' && path === '/api/order/reject') {
        if (!(await canAccess(request))) return errorJson('UNAUTHORIZED', 'Admin access required', {}, 401, corsHeaders);
        const body = await request.json().catch(() => ({}));
        if (!body.orderId) return errorJson('VALIDATION_ERROR', 'orderId required', {}, 400, corsHeaders);

        const order = await env.RESOURCES.get(`order:${body.orderId}`, 'json');
        if (!order) return errorJson('NOT_FOUND', 'Order not found', {}, 404, corsHeaders);
        if (order.status !== 'pending_approval' && order.status !== 'needs_info') {
          return errorJson('BAD_REQUEST', `Order is ${order.status}; only a held order can be rejected`, {}, 409, corsHeaders);
        }

        const now = new Date().toISOString();
        const reason = typeof body.reason === 'string' && body.reason.trim()
          ? body.reason.trim().slice(0, 500)
          : 'The payment could not be matched.';
        await env.RESOURCES.put(`order:${order.id}`, JSON.stringify({
          ...order, status: 'rejected', message: reason, rejectedAt: now, updatedAt: now,
        }));

        if (order.contact?.email) {
          sendEmail({
            to: order.contact.email,
            subject: '❌ Vaya Labs — Order could not proceed',
            html: `<p>Hi ${(order.contact.name || '').trim()},</p>`
              + `<p>We could not proceed with order <code>${order.id}</code>: ${reason}</p>`
              + `<p>No money of yours was charged by us and nothing was built. Reply to this email if you think this is a mistake, or place a fresh order with the corrected details.</p>`
              + `<hr><p style="font-size:12px;color:#888;">Vaya Labs — via Vishwakarma</p>`,
          }, env).catch((e) => console.warn('Rejection email failed:', e));
        }

        return j({ success: true, orderId: order.id, status: 'rejected' });
      }

      // POST /api/order/request-info — the order is plausible but something is
      // missing or unreadable: a blurry UTR, a mistyped project id, a hostname
      // that is not a tunnel address. The customer sees the message in the status
      // lookup and by email, supplies the piece out of band, and the admin
      // approves from needs_info — no corrected re-order required.
      if (method === 'POST' && path === '/api/order/request-info') {
        if (!(await canAccess(request))) return errorJson('UNAUTHORIZED', 'Admin access required', {}, 401, corsHeaders);
        const body = await request.json().catch(() => ({}));
        if (!body.orderId) return errorJson('VALIDATION_ERROR', 'orderId required', {}, 400, corsHeaders);
        if (typeof body.message !== 'string' || !body.message.trim()) {
          return errorJson('VALIDATION_ERROR', 'message: say what is missing so the customer can supply it', {}, 400, corsHeaders);
        }

        const order = await env.RESOURCES.get(`order:${body.orderId}`, 'json');
        if (!order) return errorJson('NOT_FOUND', 'Order not found', {}, 404, corsHeaders);
        if (order.status !== 'pending_approval') {
          return errorJson('BAD_REQUEST', `Order is ${order.status}; only a held order can be asked about`, {}, 409, corsHeaders);
        }

        const now = new Date().toISOString();
        const message = body.message.trim().slice(0, 500);
        await env.RESOURCES.put(`order:${order.id}`, JSON.stringify({
          ...order, status: 'needs_info', message, infoRequestedAt: now, updatedAt: now,
        }));

        if (order.contact?.email) {
          sendEmail({
            to: order.contact.email,
            subject: '❓ Vaya Labs — One thing missing on your order',
            html: `<p>Hi ${(order.contact.name || '').trim()},</p>`
              + `<p>Your order <code>${order.id}</code> is on hold for one thing: ${message}</p>`
              + `<p>Reply to this email with it and we will carry on — nothing is built until then, and your place in the queue is kept.</p>`
              + `<hr><p style="font-size:12px;color:#888;">Vaya Labs — via Vishwakarma</p>`,
          }, env).catch((e) => console.warn('Info-request email failed:', e));
        }

        return j({ success: true, orderId: order.id, status: 'needs_info' });
      }

      // POST /api/order/auto-fulfil — zero-cost auto-provision for free-tier
      // auto-approvable services. No admin auth, no payment, no queue.
      // Only works when ALL services on the order are auto_approvable + free_tier_only.
      if (method === 'POST' && path === '/api/order/auto-fulfil') {
        const body = await request.json().catch(() => ({}));
        if (!body.orderId) return errorJson('VALIDATION_ERROR', 'orderId required', {}, 400, corsHeaders);

        const order = await env.RESOURCES.get(`order:${body.orderId}`, 'json');
        if (!order) return errorJson('NOT_FOUND', 'Order not found', {}, 404, corsHeaders);
        if (order.status !== 'pending_approval') {
          return errorJson('BAD_REQUEST', `Order is ${order.status}; only a fresh order can be auto-fulfilled`, {}, 409, corsHeaders);
        }

        // Verify every service is auto-approvable and free-tier-only.
        const chosen = order.services.map((id) => MANIFESTS.find((m) => m.id === id)).filter(Boolean);
        const allAuto = chosen.every((m) => m.auto_approvable && m.requires?.free_tier_only === true);
        if (!allAuto || !chosen.length) {
          return errorJson('BAD_REQUEST', 'Auto-fulfil only works for free-tier auto-approvable services', {}, 403, corsHeaders);
        }

        // Reconcile (price drift check) — should be zero for free tier, but do it anyway.
        const { action, drift } = reconcile(order.terms, chosen, {
          offers: OFFERS, now: Date.now(), values: order.values || {},
        });
        if (action === 'requote') {
          return errorJson('PRICE_CHANGED', 'Price changed since this order was placed — requote with the customer', { drift }, 409, corsHeaders);
        }

        // Auto-approve + auto-fulfil in one atomic flow.
        const now = new Date().toISOString();
        await env.RESOURCES.put(`order:${order.id}`, JSON.stringify({
          ...order,
          status: 'approved',
          approvedAt: now,
          matchedPaymentRef: 'auto-free-tier',
          updatedAt: now,
        }));

        // Delegate to the existing fulfil logic (copied inline to avoid recursion).
        const builds = chosen.filter((m) => m.provision);
        const guides = chosen.filter((m) => (m.requires.providers || []).includes('guide'));
        if (!builds.length && !guides.length) {
          return errorJson('BAD_REQUEST', 'Nothing on this order can be delivered', { services: order.services }, 400, corsHeaders);
        }

        await env.RESOURCES.put(`order:${order.id}`, JSON.stringify({
          ...order, status: 'provisioning', provisioningStartedAt: now, updatedAt: now,
        }));

        try {
          const values = { ...order.values, ...(await decryptOrderSecrets(order, env)) };
          const resources = Array.isArray(order.resources)
            ? [...order.resources]
            : (order.provisioned ? [{ ...order.provisioned, service: order.provisioned.service || order.services[0] || null }] : []);
          const upsertResource = (rec) => {
            const i = resources.findIndex((r) => r.service === rec.service);
            if (i === -1) resources.push(rec); else resources[i] = rec;
          };
          const orderSlug = order.id.toLowerCase().replace(/[^a-z0-9]/g, '');
          for (const manifest of guides) {
            upsertResource({
              service: manifest.id, provider: 'guide',
              guide: `${url.origin}/serverless-guides#${manifest.guide_anchor}`,
            });
          }
          for (const manifest of builds) {
            let provision = manifest.provision;
            const prov = PROVIDERS[provision.provider];
            if (!prov) throw new Error(`provision.provider: ${provision.provider} is not implemented`);
            if (provision.machine_type_key) {
              const mv = getValAny(values, provision.machine_type_key);
              if (mv) provision = { ...provision, machine_type: mv };
            }
            let creds;
            try {
              creds = prov.credentialsFromValues(values);
            } catch (e) {
              return errorJson('VALIDATION_ERROR', String(e.message || e), {}, 400, corsHeaders);
            }
            const spec = {
              ...prov.buildSpec(values, provision, { orderSlug, serviceId: manifest.id }),
              startup: buildStartup(manifest.id, provision.bootstrap, buildEnv(manifest, values)),
            };
            const { instance, created } = await prov.ensureResource(creds, provision, spec);
            const ref = prov.instanceRef(instance);
            const ipTarget = {
              project: spec.scope, zone: spec.area, region: spec.region || null,
              providerRef: ref, instance,
            };
            const tunnel = provision.ingress?.mode === 'tunnel';
            const probeHost = tunnel ? undefined : await prov.externalIp(creds, ipTarget);
            const ready = await waitForHealth(
              manifest,
              tunnel ? values : { ...values, host: probeHost },
              provision.http_port || 8080,
              provision.health_path || '/healthz',
            );
            upsertResource({
              service: manifest.id,
              provider: provision.provider,
              providerRef: ref,
              region: spec.region,
              zone: spec.area,
              project: spec.scope,
              publicIp: probeHost || null,
              status: ready ? 'healthy' : 'unhealthy',
              instance: instance || null,
              healthUrl: tunnel ? undefined : (probeHost ? `http://${probeHost}:${provision.http_port || 8080}${provision.health_path || '/healthz'}` : undefined),
              createdAt: new Date().toISOString(),
            });
          }

          await env.RESOURCES.put(`order:${order.id}`, JSON.stringify({
            ...order,
            status: 'handed_over',
            resources,
            provisioned: resources[0] || null,
            updatedAt: new Date().toISOString(),
          }));

          if (order.contact?.email) {
            const first = resources[0];
            sendEmail({
              to: order.contact.email,
              subject: '✅ Vaya Labs — Free tier provisioned',
              html: `<p>Hi ${(order.contact.name || '').trim()},</p>`
                + `<p>Your order <code>${order.id}</code> is ready.</p>`
                + (first?.publicIp ? `<p><strong>Public IP:</strong> ${first.publicIp}</p>` : '')
                + (first?.healthUrl ? `<p><strong>Health:</strong> <a href="${first.healthUrl}">${first.healthUrl}</a></p>` : '')
                + `<p><strong>SSH:</strong> <code>ssh -i your-key ubuntu@${first?.publicIp || 'IP_PENDING'}</code></p>`
                + `<hr><p style="font-size:12px;color:#888;">Vaya Labs — via Vishwakarma</p>`,
            }, env).catch((e) => console.warn('Handover email failed:', e));
          }

          return j({ success: true, orderId: order.id, status: 'handed_over', resources });
        } catch (e) {
          const errMsg = String(e.message || e);
          
          // Capacity-aware error handling with ETA and alternatives
          if (errMsg.includes('Out of host capacity')) {
            const retryAfter = 300; // 5 minutes default
            const alternatives = getAlternativeServices(chosen[0]);
            
            await env.RESOURCES.put(`order:${order.id}`, JSON.stringify({
              ...order, 
              status: 'capacity_wait',
              capacityRetryAt: new Date(Date.now() + retryAfter * 1000).toISOString(),
              capacityRetries: (order.capacityRetries || 0) + 1,
              updatedAt: new Date().toISOString(),
            }));

            return j({
              success: false,
              error: 'CAPACITY_UNAVAILABLE',
              message: 'Oracle Cloud free-tier capacity exhausted in this region/AD.',
              retryAfterSeconds: retryAfter,
              estimatedAvailability: estimateCapacityETA(),
              alternatives: alternatives,
              pricingGuidance: getPricingGuidance(chosen[0]),
              orderId: order.id,
              retryEndpoint: `${url.origin}/api/order/auto-fulfil`,
            }, 202, corsHeaders); // 202 Accepted - retry later
          }

          await env.RESOURCES.put(`order:${order.id}`, JSON.stringify({
            ...order, status: 'failed', message: errMsg, updatedAt: new Date().toISOString(),
          }));
          return errorJson('INTERNAL_ERROR', 'Provisioning failed: ' + errMsg, {}, 500, corsHeaders);
        }
      }

      // POST /api/order/retry — retry a capacity-wait order
      // Allows customers to manually retry when capacity might be available
      if (method === 'POST' && path === '/api/order/retry') {
        const body = await request.json().catch(() => ({}));
        if (!body.orderId) return errorJson('VALIDATION_ERROR', 'orderId required', {}, 400, corsHeaders);

        const order = await env.RESOURCES.get(`order:${body.orderId}`, 'json');
        if (!order) return errorJson('NOT_FOUND', 'Order not found', {}, 404, corsHeaders);
        if (order.status !== 'capacity_wait' && order.status !== 'failed') {
          return errorJson('BAD_REQUEST', `Order is ${order.status}; only capacity_wait or failed orders can be retried`, {}, 409, corsHeaders);
        }

        // Reset to pending_approval for retry
        const now = new Date().toISOString();
        await env.RESOURCES.put(`order:${order.id}`, JSON.stringify({
          ...order, status: 'pending_approval', updatedAt: now,
        }));

        // Auto-trigger auto-fulfil
        return j({ success: true, orderId: order.id, status: 'pending_approval', retried: true });
      }

      // POST /api/change-requests — a signed-in customer asking for something
      // about an order that is already theirs: a modification, an addition, or a
      // question. This is a request, not an action: it is stored, mailed to the
      // admin, and fulfilled by a human. Self-serve decommission is deliberately
      // NOT a kind — destroying infrastructure from a browser form is its own
      // project (confirmations, audit, rollback), not a dropdown option.
      if (method === 'POST' && path === '/api/change-requests') {
        const me = await verifyCookieSession(request, env);
        if (!me?.email) return errorJson('UNAUTHORIZED', 'Sign in to request a change', {}, 401, corsHeaders);
        const body = await request.json().catch(() => ({}));
        const kinds = new Set(['modify', 'add', 'question']);
        if (!body.orderId) return errorJson('VALIDATION_ERROR', 'orderId required', {}, 400, corsHeaders);
        if (!kinds.has(body.kind)) {
          return errorJson('VALIDATION_ERROR', 'kind: modify, add or question', {}, 400, corsHeaders);
        }
        if (typeof body.details !== 'string' || !body.details.trim()) {
          return errorJson('VALIDATION_ERROR', 'details: say what should change so it can be acted on', {}, 400, corsHeaders);
        }

        const order = await env.RESOURCES.get(`order:${body.orderId}`, 'json');
        if (!order) return errorJson('NOT_FOUND', 'Order not found', {}, 404, corsHeaders);
        if ((order.contact?.email || '').toLowerCase() !== me.email.toLowerCase()) {
          // 404, not 403: the order id is valid but it is not theirs, and the
          // difference is none of their business.
          return errorJson('NOT_FOUND', 'Order not found', {}, 404, corsHeaders);
        }

        const now = new Date().toISOString();
        const id = `chg_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
        const change = {
          id, orderId: order.id, email: me.email, kind: body.kind,
          details: body.details.trim().slice(0, 2000),
          status: 'open', createdAt: now,
        };
        await env.RESOURCES.put(`change:${id}`, JSON.stringify(change));
        const idx = (await env.RESOURCES.get('changes_index', 'json')) || [];
        if (!idx.includes(id)) {
          idx.unshift(id);
          await env.RESOURCES.put('changes_index', JSON.stringify(idx.slice(0, 500)));
        }

        if (env.ADMIN_EMAIL) {
          sendEmail({
            to: env.ADMIN_EMAIL,
            subject: `🔧 Change request (${change.kind}) on ${order.id}`,
            html: `<p>${me.email} asks about order <code>${order.id}</code>:</p>`
              + `<p><strong>${change.kind}:</strong> ${change.details}</p>`
              + `<hr><p style="font-size:12px;color:#888;">Vaya Labs — via Vishwakarma</p>`,
          }, env).catch((e) => console.warn('Change-request email failed:', e));
        }

        return j({ success: true, id, status: 'open' });
      }

      // GET /api/change-requests — admin-only queue of the above. Read-only;
      // fulfilling one happens out of band, exactly like provisioning itself.
      if (method === 'GET' && path === '/api/change-requests') {
        if (!(await canAccess(request))) return errorJson('UNAUTHORIZED', 'Admin access required', {}, 401, corsHeaders);
        const index = (await env.RESOURCES.get('changes_index', 'json')) || [];
        const ids = (Array.isArray(index) ? index : []).slice(0, 100);
        const changes = (await Promise.all(ids.map((id) => env.RESOURCES.get(`change:${id}`, 'json'))))
          .filter(Boolean)
          .sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
        return j({ count: changes.length, changes });
      }

      // POST /api/order/fulfil — the human trigger that actually builds the thing.
      //
      // Admin-only, and deliberately separate from /approve: approval is a money
      // decision, fulfilment is an infrastructure decision, and merging them means
      // a retry after a failed install re-runs a payment check for no reason.
      //
      // It runs the GCP calls from here rather than dispatching CI, because the
      // credential it needs is the CUSTOMER's service account — the same argument
      // that killed the operator SA. A dispatch would put that key in a workflow
      // payload; this keeps it in memory for the length of one request.
      if (method === 'POST' && path === '/api/order/fulfil') {
        if (!(await canAccess(request))) return errorJson('UNAUTHORIZED', 'Admin access required', {}, 401, corsHeaders);
        const body = await request.json().catch(() => ({}));
        if (!body.orderId) return errorJson('VALIDATION_ERROR', 'orderId required', {}, 400, corsHeaders);

        const order = await env.RESOURCES.get(`order:${body.orderId}`, 'json');
        if (!order) return errorJson('NOT_FOUND', 'Order not found', {}, 404, corsHeaders);

        // Resume, not re-run. An admin clicking twice — or a fulfilment that died
        // after the VM was created — must not build a second machine.
        if (order.status === 'handed_over' || order.status === 'provisioned') {
          return j({ success: true, orderId: order.id, status: order.status, resumed: true, provisioned: order.provisioned || null });
        }
        if (order.status !== 'approved' && order.status !== 'provisioning') {
          return errorJson('BAD_REQUEST', `Order is ${order.status}; approve it first`, {}, 409, corsHeaders);
        }
        const chosen = order.services.map((id) => MANIFESTS.find((m) => m.id === id)).filter(Boolean);
        const builds = chosen.filter((m) => m.provision);
        const guides = chosen.filter((m) => (m.requires.providers || []).includes('guide'));
        if (!builds.length && !guides.length) {
          return errorJson('BAD_REQUEST', 'Nothing on this order can be delivered — no provision block and no guide', { services: order.services }, 400, corsHeaders);
        }
        // A guide-only order was never given secrets, so null is its correct
        // state here — only a build can have something gone missing.
        if (!order.secretsEnc && builds.length) {
          // Wiped on a previous success. Correct — there is nothing left to build
          // with, and the machine is already up. Anything else means a wipe that
          // ran before the install finished, which a human must look at.
          return errorJson('BAD_REQUEST', 'Order secrets are gone — either already provisioned, or wiped before install completed', {}, 409, corsHeaders);
        }

        const values = { ...order.values, ...(await decryptOrderSecrets(order, env)) };
        const now = new Date().toISOString();

        // Claim before the first external call. If the Worker dies mid-install the
        // record has to show where it got to, not silently read 'approved'.
        if (order.status !== 'provisioning') {
          await env.RESOURCES.put(`order:${order.id}`, JSON.stringify({
            ...order, status: 'provisioning', provisioningStartedAt: now, updatedAt: now,
          }));
          order.status = 'provisioning';
        }

        try {
          const sa = { client_email: getValAny(values, 'saEmail'), private_key: getValAny(values, 'saKey') };
          // Every provision manifest gets built and health-checked — never just
          // the first. Records accumulate keyed by service, which is what lets a
          // later amendment remove one service and keep the rest.
          const resources = Array.isArray(order.resources)
            ? [...order.resources]
            : (order.provisioned ? [{ ...order.provisioned, service: order.provisioned.service || order.services[0] || null }] : []);
          const upsertResource = (rec) => {
            const i = resources.findIndex((r) => r.service === rec.service);
            if (i === -1) resources.push(rec); else resources[i] = rec;
          };
          const pending = [];
          const orderSlug = order.id.toLowerCase().replace(/[^a-z0-9]/g, '');
          // A guide order delivers a document, not a machine: same record shape,
          // keyed by service, so the portal and the admin queue show it beside
          // anything that was actually built.
          for (const manifest of guides) {
            upsertResource({
              service: manifest.id, provider: 'guide',
              guide: `${url.origin}/serverless-guides#${manifest.guide_anchor}`,
            });
          }
          for (const manifest of chosen.filter((m) => m.provision)) {
            let provision = manifest.provision;
            // One engine, every cloud: the worker never branches on provider.
            // Each provider speaks the same five verbs; the cloud nouns stay
            // inside the provider module.
            const prov = PROVIDERS[provision.provider];
            if (!prov) throw new Error(`provision.provider: ${provision.provider} is not implemented`);
            if (provision.machine_type_key) {
              const mv = getValAny(values, provision.machine_type_key);
              if (mv) provision = { ...provision, machine_type: mv };
            }
            let creds;
            try {
              creds = prov.credentialsFromValues(values);
            } catch (e) {
              return errorJson('VALIDATION_ERROR', String(e.message || e), {}, 400, corsHeaders);
            }
            const spec = {
              ...prov.buildSpec(values, provision, { orderSlug, serviceId: manifest.id }),
              startup: buildStartup(manifest.id, provision.bootstrap, buildEnv(manifest, values)),
            };

            const { instance, created } = await prov.ensureResource(creds, provision, spec);
            const ref = prov.instanceRef(instance);
            const ipTarget = {
              project: spec.scope, zone: spec.area, region: spec.region || null,
              providerRef: ref, instance,
            };

            // A firewall-mode service is reached at the public IP the cloud just
            // assigned — only known once the instance exists, never submitted in
            // the order. The tunnel-mode URL comes from an order value (the
            // customer's own hostname), so the two must be resolved in different
            // orders, and a bare VM's probe is http://{host}:{http_port}/{health}
            // with {host} = that IP. Tunnel services stay byte-identical.
            const tunnel = provision.ingress?.mode === 'tunnel';
            const probeHost = tunnel ? undefined : await prov.externalIp(creds, ipTarget);
            const ready = await waitForHealth(
              manifest,
              tunnel ? values : { ...values, host: probeHost },
              env.HEALTH_BUDGET_MS,
            );
            const externalIp = tunnel ? await prov.externalIp(creds, ipTarget) : probeHost;
            upsertResource({
              service: manifest.id, provider: provision.provider,
              project: spec.scope, zone: spec.area, region: spec.region || null,
              instance: spec.name, providerRef: ref, created,
              externalIp,
              hostname: getValAny(values, provision.ingress?.hostname_key) || externalIp || null,
              ingress: provision.ingress?.mode || 'firewall',
              ports: provision.ports,
              healthUrl: ready.url, live: ready.ok,
              // The manifest's next steps ride along with the resource: the
              // handover email and the portal render them, so the customer
              // learns what to do with the URL — not merely that it exists.
              handover: manifest.handover || null,
            });

            if (!ready.ok && ready.pending) {
              pending.push(manifest.id);
              continue;
            }
            if (!ready.ok) {
              throw new Error(`Readiness check failed for ${manifest.id}: ${ready.reason || ready.url} (instance ${spec.name} exists — read its cloud-init log)`);
            }
          }
          const attempts = (order.healthAttempts || 0) + 1;

          if (pending.length) {
            // Some services are up, some still installing. That is the expected
            // case on a cold first install, not a fault: persist what is known
            // and let the same trigger re-check without rebuilding.
            await env.RESOURCES.put(`order:${order.id}`, JSON.stringify({
              ...order,
              status: 'provisioning',
              resources,
              healthAttempts: attempts,
              health: { state: 'installing', pending },
              lastError: null,
              updatedAt: new Date().toISOString(),
            }));
            return j({
              success: true, orderId: order.id, status: 'provisioning', resumed: true,
              message: `Installing: ${pending.join(', ')}. Re-trigger to finish.`,
              resources,
            }, 202);
          }

          // Secrets have done their job. Every secret input here carries
          // wipe_after: provision_success, so the ciphertext goes now and the order
          // record is left readable. One record per service — an amendment can
          // later remove one and keep the rest.
          const provisioned = resources;

          await env.RESOURCES.put(`order:${order.id}`, JSON.stringify({
            ...order,
            status: 'handed_over',
            resources,
            secretsEnc: null,
            secretsWipedAt: now,
            provisioned,
            handoverAt: now,
            updatedAt: now,
          }));

          if (values.email) {
            // A guide record is a link, not a hostname: it cannot be "live at"
            // an address, and the paragraphs below only make sense for something
            // that was actually built and handed over with credentials.
            const built = resources.some((r) => r.instance);
            // One line per service, and for a built one its next steps ride
            // under it — stamped from the manifest at fulfil, so the customer
            // gets "what do I do now" in the same breath as the URL. This
            // replaces two generic paragraphs that assumed n8n and told
            // bare-VM and Docker buyers things untrue of their own order;
            // each service now says its own.
            const liveLines = resources
              .map((r) => {
                const head = r.guide
                  ? `<li><strong>${r.service}</strong> — your setup guide: <a href="${r.guide}">${r.guide}</a>`
                  : `<li><strong>${r.service}</strong> — live at <a href="${r.healthUrl}">${r.hostname}</a> (${r.instance}, ${r.zone})`;
                const steps = Array.isArray(r.handover) && r.handover.length
                  ? `<ul>${r.handover.map((s) => `<li>${s}</li>`).join('')}</ul></li>`
                  : `</li>`;
                return head + steps;
              })
              .join('');
            sendEmail({
              to: values.email,
              subject: built ? '✅ Vaya Labs — Your services are live' : '✅ Vaya Labs — Your guides are ready',
              html: `<p>Hi ${(values.name || '').trim()},</p>`
                + `<p>${built ? 'Everything you ordered is up and reachable:' : 'Your order is complete — everything you asked for is below:'}</p><ul>${liveLines}</ul>`
                + (built ? `<p>Everything you gave us to build with has been deleted from our records.</p>` : '')
                + `<p>Manage these services any time: create an account at ${url.origin}/register with this same email address, then open <a href="${url.origin}/portal">${url.origin}/portal</a> to see your orders and raise change requests.</p>`
                + `<hr><p style="font-size:12px;color:#888;">Vaya Labs — via Vishwakarma</p>`,
            }, env).catch((e) => console.warn('Handover email failed:', e));
          }

          return j({ success: true, orderId: order.id, status: 'handed_over', resumed: false, provisioned });
        } catch (e) {
          await env.RESOURCES.put(`order:${order.id}`, JSON.stringify({
            ...order, status: 'provisioning', lastError: String(e).slice(0, 500), updatedAt: new Date().toISOString(),
          }));
          return errorJson('PROVISION_FAILED', String(e).slice(0, 300), { orderId: order.id, status: 'provisioning' }, 502, corsHeaders);
        }
      }

      // POST /api/order/decommission — tear down a handed-over machine.
      //
      // The SA key was wiped at handover, so there is nothing stored to delete
      // with: the caller supplies a fresh key per request, exactly like fulfil
      // holds it in request memory. It is validated, used once, and never
      // written to KV — grep the record afterwards and you will not find it.
      // Customer (session owner) or admin; terminal `decommissioned` state that
      // fulfil and approve both refuse, so nothing can ever build from it.
      if (method === 'POST' && path === '/api/order/decommission') {
        const body = await request.json().catch(() => ({}));
        if (!body.orderId) return errorJson('VALIDATION_ERROR', 'orderId required', {}, 400, corsHeaders);

        const order = await env.RESOURCES.get(`order:${body.orderId}`, 'json');
        if (!order) return errorJson('NOT_FOUND', 'Order not found', {}, 404, corsHeaders);

        const admin = await canAccess(request);
        if (!admin) {
          const me = await verifyCookieSession(request, env);
          if (!me?.email) {
            // No credential at all is 401; a signed-in stranger is 404, so one
            // customer's order ids are not enumerable by another's session.
            const presented = (request.headers.get('Cookie') || '').includes('better-auth.session_token');
            return presented
              ? errorJson('NOT_FOUND', 'Order not found', {}, 404, corsHeaders)
              : errorJson('UNAUTHORIZED', 'Sign in to decommission', {}, 401, corsHeaders);
          }
          if ((order.contact?.email || '').toLowerCase() !== me.email.toLowerCase()) {
            // 404, not 403: someone else's order id is none of their business.
            return errorJson('NOT_FOUND', 'Order not found', {}, 404, corsHeaders);
          }
        }

        if (order.status !== 'handed_over') {
          return errorJson('BAD_REQUEST', `Order is ${order.status}; only a handed-over machine can be decommissioned`, {}, 409, corsHeaders);
        }
        // Live resources, reading the new array shape and the legacy object
        // alike — old orders decommission exactly like new ones.
        const liveResources = (Array.isArray(order.resources) ? order.resources
          : (order.provisioned ? [{ ...order.provisioned, service: order.provisioned.service || order.services[0] }] : [])
        ).filter((r) => r.live !== false && r.instance && r.project && r.zone);
        if (!liveResources.length) {
          // Nothing recorded to delete — the serverless-converge case. Closing
          // the record as decommissioned instead of 409ing keeps a retry (or a
          // double-click, or an order that never built) convergent, mirroring
          // the legacy workflow's no-credentials short-circuit.
          const now = new Date().toISOString();
          await env.RESOURCES.put(`order:${order.id}`, JSON.stringify({
            ...order,
            status: 'decommissioned',
            decommissionedAt: now,
            message: 'No live machine recorded; record closed without a delete call.',
            updatedAt: now,
          }));
          return j({ success: true, orderId: order.id, status: 'decommissioned', alreadyGone: true });
        }
        // With several live services the caller names one; with a single live
        // service it is the obvious target. Ambiguity is a 400, never a guess.
        let target = liveResources[0];
        if (typeof body.service === 'string' && body.service) {
          target = liveResources.find((r) => r.service === body.service);
          if (!target) return errorJson('VALIDATION_ERROR', `service: ${body.service} has no live machine on this order`, {}, 400, corsHeaders);
        } else if (liveResources.length > 1) {
          return errorJson('VALIDATION_ERROR', 'service: this order has several live services — name the one to delete', {}, 400, corsHeaders);
        }

        // Fresh credential per request — the stored identity may have rotated
        // since handover, so the delete credential always comes from this call
        // and is never trusted from storage. The provider validates its own
        // shape (GCP email+key, OCI tenancy bundle); a readable error is a 400.
        const chosen = order.services.map((id) => MANIFESTS.find((m) => m.id === id)).filter(Boolean);
        const manifest = chosen.find((m) => m.id === target.service && m.provision) || chosen.find((m) => m.provision);
        if (!manifest) {
          return errorJson('BAD_REQUEST', 'No service on this order declares a provision block', { services: order.services }, 400, corsHeaders);
        }
        const prov = PROVIDERS[manifest.provision.provider];
        if (!prov) {
          return errorJson('BAD_REQUEST', `provision.provider: ${manifest.provision.provider} is not implemented`, {}, 400, corsHeaders);
        }
        // The body alone carries the fresh credential — nothing usable survives
        // handover by design, so there is no stored value to merge with.
        let creds;
        try {
          creds = prov.credentialsFromValues(body);
        } catch (e) {
          return errorJson('VALIDATION_ERROR', String(e.message || e), {}, 400, corsHeaders);
        }

        try {
          // One call, whichever cloud: the provider deletes its own resource
          // (instance + firewall where one exists) from the stored record.
          const result = await prov.removeResource(creds, manifest.provision, target);
          const { instance, project } = target;

          // Per-resource terminal state. The order itself closes only when its
          // last live service goes — removing one of several keeps the rest
          // untouched and the order handed over.
          const now = new Date().toISOString();
          const markResource = (r) => (r.service === target.service && r.instance === target.instance)
            ? { ...r, live: false, decommissionedAt: now } : r;
          const baseResources = Array.isArray(order.resources) ? order.resources : [];
          const baseProvisioned = Array.isArray(order.provisioned) ? order.provisioned
            : (order.provisioned ? [{ ...order.provisioned, service: order.provisioned.service || order.services[0] }] : []);
          const resources = baseResources.map(markResource);
          const provisioned = baseProvisioned.map(markResource);
          const anyLive = [...resources, ...provisioned.filter((r) => !resources.some((x) => x.service === r.service && x.instance === r.instance))]
            .some((r) => r.live !== false);
          const closed = !anyLive;
          await env.RESOURCES.put(`order:${order.id}`, JSON.stringify({
            ...order,
            resources,
            provisioned: Array.isArray(order.provisioned) ? provisioned : (provisioned[0] || null),
            status: closed ? 'decommissioned' : order.status,
            decommissionedAt: closed ? now : order.decommissionedAt || null,
            message: result.alreadyGone
              ? `${target.service}: machine was already gone from the project; record closed.`
              : (closed ? null : `${target.service}: machine deleted; other services on this order are untouched.`),
            updatedAt: now,
          }));

          if (order.contact?.email) {
            sendEmail({
              to: order.contact.email,
              subject: '🗑️ Vaya Labs — Service decommissioned',
              html: `<p>Hi ${(order.contact.name || '').trim()},</p>`
                + `<p>The machine for <code>${target.service}</code> on order <code>${order.id}</code> (${instance}, ${project}) has been deleted, along with its boot disk. The Cloudflare tunnel hostname is yours to remove.</p>`
                + (closed ? '' : `<p>Your other services on this order are untouched and still running.</p>`)
                + `<p>Your backup repository is untouched — snapshots stay where they are unless you delete them.</p>`
                + `<hr><p style="font-size:12px;color:#888;">Vaya Labs — via Vishwakarma</p>`,
            }, env).catch((e) => console.warn('Decommission email failed:', e));
          }
          if (env.ADMIN_EMAIL && order.contact?.email) {
            sendEmail({
              to: env.ADMIN_EMAIL,
              subject: `🗑️ Decommissioned ${target.service} on ${order.id}`,
              html: `<p><code>${target.service}</code> on order <code>${order.id}</code> decommissioned${result.alreadyGone ? ' (machine already gone)' : ''} by ${admin ? 'admin' : order.contact.email}.${closed ? '' : ' Other services on the order remain live.'}</p>`,
            }, env).catch((e) => console.warn('Decommission admin email failed:', e));
          }

          return j({ success: true, orderId: order.id, service: target.service, status: closed ? 'decommissioned' : order.status, alreadyGone: result.alreadyGone });
        } catch (e) {
          await env.RESOURCES.put(`order:${order.id}`, JSON.stringify({
            ...order, lastError: String(e).slice(0, 500), updatedAt: new Date().toISOString(),
          }));
          return errorJson('DECOMMISSION_FAILED', String(e).slice(0, 300), { orderId: order.id, status: order.status }, 502, corsHeaders);
        }
      }

      // ════════════════════════════════════════════════════════════════════════
      // OCI PROVISIONING ROUTES
      // ════════════════════════════════════════════════════════════════════════

      // GET /api/clients (admin or owner only)
      if (path === '/api/clients' && method === 'GET') {
        if (!(await canAccess(request))) return errorJson('UNAUTHORIZED', 'Admin access required', {}, 401, corsHeaders);
        const clientsData = [];
        let index = await env.RESOURCES.get('clients_index', 'json') || [];

        // Fallback: If index is missing or empty, list clients by prefix
        if (index.length === 0) {
          const list = await env.RESOURCES.list({ prefix: 'client:' });
          index = list.keys.map(k => k.name.replace('client:', '')).filter(Boolean);
        }

        for (const clientId of index) {
          const d = await env.RESOURCES.get(`client:${clientId}`, 'json');
          if (d) clientsData.push(await decryptClientCredentials(d, env));
        }
        return j({ clients: clientsData });
      }

      // GET /api/clients/portal (via token)
      if (method === 'GET' && path === '/api/clients/portal') {
        const token = url.searchParams.get('token') || url.searchParams.get('key') || request.headers.get('Authorization')?.replace('Bearer ', '');
        if (!token) return errorJson('VALIDATION_ERROR', 'Token required', {}, 400, corsHeaders);

        const tokenData = await env.RESOURCES.get(`portal-token:${token}`, 'json');
        if (!tokenData) return errorJson('FORBIDDEN', 'Invalid or expired token', {}, 403, corsHeaders);

        const client = await env.RESOURCES.get(`client:${tokenData.clientId}`, 'json');
        if (!client) return errorJson('NOT_FOUND', 'Client not found', {}, 404, corsHeaders);

        return j(await safeClientView(client, env));
      }

      // GET /api/clients/mine — session-scoped portal (SaaS model). Logged-in
      // users see their own service requests; no magic link required.
      if (method === 'GET' && path === '/api/clients/mine') {
        const me = await verifyCookieSession(request, env);
        if (!me?.email) return errorJson('UNAUTHORIZED', 'Sign in to view your services', {}, 401, corsHeaders);
        let index = await env.RESOURCES.get('clients_index', 'json') || [];
        if (!index.length) {
          const list = await env.RESOURCES.list({ prefix: 'client:' });
          index = list.keys.map(k => k.name.replace('client:', '')).filter(Boolean);
        }
        const mine = [];
        for (const clientId of index) {
          const d = await env.RESOURCES.get(`client:${clientId}`, 'json');
          if (d && (d.email || '').toLowerCase() === me.email.toLowerCase()) {
            mine.push(await safeClientView(d, env));
          }
        }
        return j({ clients: mine });
      }

      // GET /api/clients/:id
      if (method === 'GET' && path.match(/^\/api\/clients\/[^/]+$/)) {
        const clientId = path.split('/')[3];

        // Authorization check — portal token for THIS client, or admin/owner
        const authHeader = request.headers.get('Authorization');
        const token = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : url.searchParams.get('token') || url.searchParams.get('key');

        const client = await env.RESOURCES.get(`client:${clientId}`, 'json');
        if (!client) return errorJson('NOT_FOUND', 'Client not found', {}, 404, corsHeaders);

        const decrypted = await decryptClientCredentials(client, env);
        const { ociPrivateKeyB64, ociPrivateKey, ociPrivateKeyEnc, ...safeClient } = decrypted;

        if (token) {
          const tokenData = await env.RESOURCES.get(`portal-token:${token}`, 'json');
          if (tokenData && tokenData.clientId === clientId) {
            // Add existing portal token to the response so the UI knows it exists
            safeClient.portalToken = token;
            return j(safeClient);
          }
        }

        if (await canAccess(request)) return j(decrypted);
        return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401, corsHeaders);
      }

      // POST /api/clients/:id/portal-link — RETIRED (SaaS model: clients sign
      // in; magic links no longer issued). Kept as explicit 410 so old cached
      // dashboards fail loudly instead of silently.
      if (method === 'POST' && path.match(/^\/api\/clients\/[^/]+\/portal-link$/)) {
        return errorJson('GONE', 'Magic links retired — clients sign in to view services', {}, 410, corsHeaders);
      }

      // GET /api/clients/:id/logs — portal token for THIS client, or admin/owner
      if (method === 'GET' && path.endsWith('/logs')) {
        const clientId = path.split('/')[3];
        if (!(await clientCanAccess(request, url, clientId))) return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401, corsHeaders);
        const client = await env.RESOURCES.get(`client:${clientId}`, 'json');
        if (!client) return errorJson('NOT_FOUND', 'Client not found', {}, 404, corsHeaders);
        return j({ status: client.status, logs: client.deploymentLogs || [] });
      }

      // GET /api/clients/:id/history — structured request timeline
      // SECURITY: previously returned email + company unauthenticated.
      if (method === 'GET' && path.endsWith('/history')) {
        const clientId = path.split('/')[3];
        if (!(await clientCanAccess(request, url, clientId))) return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401, corsHeaders);
        const client = await env.RESOURCES.get(`client:${clientId}`, 'json');
        if (!client) return errorJson('NOT_FOUND', 'Client not found', {}, 404, corsHeaders);
        const logs = client.deploymentLogs || [];
        const timeline = [
          { type: 'provision', status: client.status, createdAt: client.createdAt, updatedAt: client.updatedAt },
          ...logs.map((l) => ({ type: 'log', level: l.level, message: l.message, timestamp: l.timestamp })),
        ];
        return j({ id: clientId, companyName: client.companyName, email: client.email, status: client.status, timeline });
      }

      // POST /api/test-connection — test SSH connectivity to a VM
      if (path === '/api/test-connection' && method === 'POST') {
        if (!(await isAdmin(request))) return errorJson('UNAUTHORIZED', 'Unauthorized', {}, 401, corsHeaders);
        
        const body = await request.json();
        const { ip, user, port } = body;
        
        if (!ip) return errorJson('VALIDATION_ERROR', 'IP address required', {}, 400, corsHeaders);
        
        const sshUser = user || 'ubuntu';
        const sshPort = parseInt(port) || 22;
        
        try {
          const start = Date.now();
          
          // Use Cloudflare connect() API for raw TCP check (SSH port 22)
          // Note: If connect() is not available in the environment, fallback to error
          if (typeof connect === 'undefined') {
              throw new Error('TCP connect() API not supported in this runtime. Connection check limited to HTTP/S ports only.');
          }

          const socket = connect({ hostname: ip, port: sshPort });
          
          // Wait for connection or timeout
          const timeoutPromise = new Promise((_, reject) => setTimeout(() => reject(new Error('Connection timed out')), 5000));
          const connectPromise = socket.opened.then(() => true);
          
          await Promise.race([connectPromise, timeoutPromise]);
          
          const latency = Date.now() - start;
          
          // Close immediately after check
          await socket.close().catch(() => {});
          
          return j({ 
            success: true, 
            ip, 
            port: sshPort,
            latency: latency + 'ms',
            status: 'reachable'
          });
        } catch (err) {
          return j({ 
            success: false, 
            ip, 
            port: sshPort,
            status: 'unreachable',
            error: err.message || 'Connection failed'
          });
        }
      }

      // DELETE /api/clients/:id — DPDP deletion (?dpdp=true) or admin immediate delete
      if (method === 'DELETE' && path.match(/^\/api\/clients\/[^/]+$/)) {
        const clientId = path.split('/')[3];

        if (url.searchParams.get('dpdp') === 'true') {
          const user = await verifyAuth(request, env);
          if (!user) return errorJson('UNAUTHORIZED', 'Authentication required', {}, 401, corsHeaders);
          const userId = user.id || user.sub;

          const existing = await pgQuery(env, 'deletion_requests', {
            params: { 'user_id': `eq.${userId}`, 'status': 'in.(pending,exporting,exported,deleting)', 'order': 'requested_at.desc', 'limit': '1' }
          });
          if (existing.ok && existing.data?.length > 0) {
            return errorJson('CONFLICT', 'A deletion request is already in progress', {}, 409, corsHeaders);
          }

          const now = new Date();
          const scheduled = new Date(now.getTime() + 48 * 60 * 60 * 1000).toISOString();
          const result = await pgQuery(env, 'deletion_requests', {
            method: 'POST',
            body: {
              user_id: userId,
              scheduled_for: scheduled,
              export_data: true,
              metadata: { client_id: clientId, requested_via: 'delete_client_dpdp', ip: getClientIP(request) }
            },
            single: true
          });

          if (!result.ok) return errorJson('INTERNAL_ERROR', 'Failed to create deletion request', {}, 500, corsHeaders);
          await logPIIAudit(env, userId, 'client_deletion_requested', 'client', clientId, request);

          return j({
            success: true,
            cancel_token: result.data.cancel_token,
            scheduled_for: result.data.scheduled_for,
            message: 'Deletion scheduled in 48 hours. Use cancel_token to cancel within that window.'
          });
        }

        if (!(await canAccess(request))) return errorJson('UNAUTHORIZED', 'Admin access required', {}, 401, corsHeaders);
        await env.RESOURCES.delete(`client:${clientId}`);
        const index = (await env.RESOURCES.get('clients_index', 'json') || []).filter(id => id !== clientId);
        await env.RESOURCES.put('clients_index', JSON.stringify(index));
        await logPIIAudit(env, null, 'client_deleted', 'client', clientId, request);
        return j({ success: true });
      }

        // ── Dynamic supabase-config.js ──────────────────────────────────────
        if (method === 'GET' && path === '/supabase-config.js') {
          const js = `const SUPABASE_URL = ${JSON.stringify(env.SUPABASE_URL || 'https://api.vayalabs.in')};
const SUPABASE_ANON = ${JSON.stringify(env.SUPABASE_ANON_KEY || '')};
const BETTER_AUTH_URL = ${JSON.stringify(betterAuthUrl(env))};
const SCHEMA = 'vishwakarma';
const _supabase = supabase.createClient(SUPABASE_URL, SUPABASE_ANON);
window.DB = {
  from: (table) => _supabase.schema(SCHEMA).from(table),
  rpc: (fn, params) => _supabase.schema(SCHEMA).rpc(fn, params),
  _config: { url: SUPABASE_URL, betterAuthUrl: BETTER_AUTH_URL }
};
async function betterAuth(path, options) {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...options });
  return res.json();
}
window.auth = {
  signIn: (email, password) => fetch('/api/auth/sign-in', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({email,password}) }).then(r=>r.json()),
  signUp: (email, password, name) => fetch('/api/auth/sign-up', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({email,password,name,app:'vishwakarma'}) }).then(r=>r.json()),
  signOut: (token) => fetch('/api/auth/sign-out', { method:'POST', headers:{'Content-Type':'application/json','Authorization':'Bearer '+token} }).then(r=>r.json()),
  forgotPassword: (email) => fetch('/api/auth/forget-password', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({email, app: 'vishwakarma'}) }).then(r=>r.json()),
  resetPassword: (token, password) => fetch('/api/auth/reset-password', { method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({token,password}) }).then(r=>r.json()),
  getSession: (token) => fetch('/api/auth/session', { method:'GET', headers:{'Authorization':'Bearer '+token} }).then(r=>r.json()),
};
console.log('✅ Vishwakarma → Better-Auth configured');`;
          return new Response(js, {
            headers: { 'Content-Type': 'application/javascript', 'Cache-Control': 'no-cache' }
          });
        }

        // ── /api/config ───────────────────────────────────────────────────
        if (method === 'GET' && path === '/api/config') {
          return json({
            supabaseUrl: env.SUPABASE_URL || 'https://api.vayalabs.in',
            supabaseAnonKey: env.SUPABASE_ANON_KEY || '',
            betterAuthUrl: betterAuthUrl(env)
          }, 200, corsHeaders);
        }

       // ── Golden Path Bootstrap ──────────────────────────────────────────
      if (path === '/golden' && method === 'GET') {
        /* eslint-disable no-useless-escape */
        const bootstrap = `#!/bin/bash
# ==============================================================================
# NISHA — GOLDEN PATH BOOTSTRAP
# ==============================================================================
# Transforms a fresh Ubuntu install into a high-grade AI workstation.
# Auto-clones orchestration logic and launches interactive selector.

set -e

# Visual polish
COL_GREEN='\\033[0;32m'
COL_CYAN='\\033[0;36m'
COL_NC='\\033[0m'

echo -e "\${COL_CYAN}🚀 Vishwakarma Neural Core: Initializing Golden Path...\${COL_NC}"

# Dependency check
for cmd in git curl sudo; do
  if ! command -v \$cmd &> /dev/null; then
    echo -e "\${COL_GREEN}Installing \$cmd...\${COL_NC}"
    sudo apt-get update && sudo apt-get install -y \$cmd
  fi
done

# Provisioning workspace
WS_DIR="/tmp/vishwakarma-golden-\$RANDOM"
mkdir -p "\$WS_DIR"
echo -e "\${COL_CYAN}📡 Synchronizing orchestration logic...\${COL_NC}"
git clone https://github.com/sdachary/vishwakarma.git "\$WS_DIR" --depth 1

cd "\$WS_DIR/services/vishwakarma/goldenpath"

# Launch 
echo -e "\${COL_GREEN}🏗️ Launching Golden Path Selector...\${COL_NC}"
sudo bash golden-path.sh
`;
        return new Response(bootstrap, {
          headers: {
            'Content-Type': 'text/x-shellscript',
            ...corsHeaders
          }
        });
      }

      // ── ROUTING ─────────────────────────────────────────────────────────────
      // /            → landing.html   (customer landing, public)
      // /provision   → 301 → /order  (legacy self-serve portal retired 2026-10-11)
      // /order       → order.html     (customer order form, public)
      // /admin       → index.html     (operator dashboard, admin-gated)
      // /admin/*     → index.html     (SPA sub-routes for operator)
      // /admin-orders→ admin-orders.html (verification queue, admin-gated at the API)
      // /golden      → already handled above (shell bootstrap)
      // /assets/*    → static files pass-through
      // ─────────────────────────────────────────────────────────────────────────
      // NOTE (backend freeze): this block only chooses which *page* serves a path.
      // API routes above are untouched by any landing/console work.
      if (method === 'GET' && !path.startsWith('/api/') && !path.startsWith('/assets/')) {

        // login.html - PUBLIC
        if (path === '/login' || path === '/login.html') {
          return env.ASSETS.fetch(new Request(new URL('/login', request.url), request));
        }

        // register.html - PUBLIC
        if (path === '/register' || path === '/register.html') {
          return env.ASSETS.fetch(new Request(new URL('/register', request.url), request));
        }

        // /provision.html → retired 2026-10-11. The legacy self-serve portal
        // listed 13 services that are not orderable here; the order form is the
        // only live surface. Redirect preserves old bookmarks and links.
        if (path === '/provision' || path === '/provision.html' || path.startsWith('/provision/')) {
          return new Response(null, {
            status: 301,
            headers: { Location: new URL('/order', request.url).toString() },
          });
        }

        // /admin* → only admin/owner
        if (path === '/admin' || path.startsWith('/admin/') || path === '/admin/') {
          if (!(await canAccess(request))) {
            return new Response('Unauthorized', { status: 401, headers: { 'WWW-Authenticate': 'Basic realm="Admin"' } });
          }
          return env.ASSETS.fetch(new Request(new URL('/', request.url), request));
        }

        // / (root) → customer landing page (PUBLIC). The legacy portal is
        // retired (301 → /order); the operator console stays at /admin.
        if (path === '/' || path === '') {
          return env.ASSETS.fetch(new Request(new URL('/landing', request.url), request));
        }

         // Everything else → pass through to CF Pages asset server
         return env.ASSETS.fetch(request);
       }

      return env.ASSETS.fetch(request);

    } catch (err) {
      console.error('Worker error:', err);
      return errorJson('INTERNAL_ERROR', err.message || 'Internal Worker Error', {}, 500, corsHeaders);
    }
  }
};
