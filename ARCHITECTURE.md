# Architecture — Vishwakarma

## Key Decisions
- Static site (no build step), CF Pages + Supabase
- Better-Auth for authentication (self-hosted on oradb:4000), replaced GoTrue + DEV_AUTH + KV portal tokens
- OCI keys encrypted at rest with AES-256-GCM via Workers Web Crypto (DPDP)
- KV-based rate limiting in `_worker.js`

## Data Flow
User → static page → Better-Auth (email/password) → Supabase (RLS) → Cloudflare Worker (encrypt/decrypt)

## Integration Points
- Better-Auth (auth, JWKS session verification)
- Supabase (database, RLS, consent/deletion tracking)
- Cloudflare KV (rate limiting, encrypted key storage)
