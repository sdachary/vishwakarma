# Architecture — Vishwakarma

## Key Decisions
- Static site (no build step), CF Pages + Supabase
- **The engine has one source: the top-level `engine/`.** The Pages worker and the API routes import it (`../../engine/…` from `pages/api/`); there is no copy under `pages/`. A duplicate there once drifted — the copy lost the OCI home-region fix, so the live provision route could not read the region subscription from the tenancy's home region and the Mumbai fallback broke while the CLI worked (KAN-214). `__tests__/engine-single-source.test.mjs` fails if a copy comes back
- Worker-native auth in `pages/auth.mjs` (email/password) — replaced Better-Auth (retired 2026-12-01), GoTrue, DEV_AUTH and KV portal tokens
- Sessions: HS256 JWT in an `__Host-` cookie, signed with `env.JWT_SECRET`. The token's SHA-256 lives in `vishwakarma.sessions`, so a session can expire or be revoked
- Passwords: PBKDF2-SHA256, 100k iterations, one self-describing `pbkdf2$<iterations>$<salt>$<hash>` string in `clients.password_hash`
- OCI keys encrypted at rest with AES-256-GCM via Workers Web Crypto (DPDP)
- KV-based rate limiting in `_worker.js`

## Data Flow
User → static page → Worker (`/api/auth/*`, `pages/auth.mjs`) → PostgREST (`vishwakarma` schema, service role, RLS default-deny) → Cloudflare Worker (encrypt/decrypt)

## Integration Points
- Worker-native auth (`pages/auth.mjs`): sign-up, sign-in, session, sign-out, password reset
- Supabase/PostgREST (database, RLS, consent/deletion tracking)
- Cloudflare KV (rate limiting, encrypted key storage)
- Resend (transactional email — password reset; `RESEND_API_KEY` is a Pages secret)

## Auth tables (`migrations/006_auth_sessions.sql`)
- `clients` — the identity: uuid id, `password_hash`, `email_verified`
- `sessions` — one row per live session (`client_id`, `token_hash`, `expires_at`)
- `magic_links` — one-time password-reset tokens (`token_hash`, `used_at`)

## Auth rules (KAN-182)
- `JWT_SECRET` comes from the Pages environment. There is no fallback: without it auth answers **500** and signs nothing
- Every write is checked. A write that cannot land answers **500** — never 200 with a cookie that points at nothing
- `clients` has no `app` column; the `vishwakarma` schema is the app isolation
- WebCrypto only (`crypto.randomUUID`, `crypto.getRandomValues`) — no `node:crypto`
- Password reset needs `RESEND_API_KEY`. Without it the endpoint answers **501** instead of pretending the mail was sent
- **The `sessions` row is the authority on a session.** A signed JWT is not enough: the row has to exist, has to belong to that user and has to be unexpired. So a sign-out and a password reset really revoke the cookie — the signature alone never grants access
- Every token carries a `jti`, so two sessions minted in the same second are different tokens (`sessions.token_hash` is UNIQUE)
- The credential routes (`sign-in`, `sign-up`, `forget-password`, `reset-password`) are rate limited per IP; the session read is not
- A password is 8–200 characters, checked on the server. A sign-in for an unknown email still runs one PBKDF2, so the answer takes the same time either way
- PostgREST is asked for a **list**, never a single object: a single-object GET answers **406** when it matches no row, which is not "the database is broken"
