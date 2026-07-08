# Architecture — Vishwakarma

## Key Decisions
- Static site (no build step), CF Pages + Supabase
- GitHub OAuth for authentication (matches infra engineer workflow)
- OCI keys encrypted at rest with AES-256-GCM via Workers Web Crypto (DPDP)
- KV-based rate limiting in `_worker.js`

## Data Flow
User → static page → GitHub OAuth → Supabase (RLS) → Cloudflare Worker (encrypt/decrypt)

## Integration Points
- GitHub OAuth (auth)
- Supabase (database, RLS, consent/deletion tracking)
- Cloudflare KV (rate limiting, encrypted key storage)
