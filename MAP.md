# Vishwakarma — File Map

> Auto-loaded by OpenCode at session start. Last updated: 2026-06-20

---

## Entry Points

| Purpose | Path |
|---------|------|
| Landing page | `pages/index.html` |
| Login (GitHub OAuth) | `pages/login.html` |
| Provision new resources | `pages/provision.html` |
| Serverless deployment guides | `pages/serverless-guides.html` |
| Service configuration | `pages/config/` |
| Registration | `pages/register.html` |

---

## Routes / Pages

| Route | File | Auth | Purpose |
|-------|------|------|---------|
| `/` | `pages/index.html` | Public | Landing/home |
| `/login` | `pages/login.html` | Public | GitHub OAuth flow |
| `/register` | `pages/register.html` | Public | Signup with consent checkboxes |
| `/provision` | `pages/provision.html` | Auth | Provision cloud resources |
| `/guide` | `pages/guide.html` | Auth | User guide / docs |
| `/dpo` | `pages/dpo.html` | Public | DPO contact page |
| `/privacy` | `pages/privacy.html` | Public | DPDP privacy policy (12 sections) |
| `/terms` | `pages/terms.html` | Public | Terms of service |
| `/security` | `pages/security.html` | Public | Security practices |
| `/config` | `pages/config/` | Auth | Service configuration hub |
| `/serverless-guides` | `pages/serverless-guides.html` | Public | Deployment tutorials |

---

## API Endpoints (via _worker.js or Supabase RPC)

| Method | Path | Handler | Auth |
|--------|------|---------|------|
| POST | `/api/auth/github` | `_worker.js` | GitHub OAuth |
| POST | `/api/provision` | Supabase RPC | JWT + RLS |
| POST | `/api/dpdp/consent` | Supabase RPC | JWT + RLS |
| POST | `/api/dpdp/erasure` | Supabase RPC | JWT + RLS |
| POST | `/api/dpdp/export` | Supabase RPC | JWT + RLS |

---

## JavaScript Modules

| File | Purpose |
|------|---------|
| `pages/supabase-config.js` | Supabase client init (`window.DB`), `vishwakarma` schema |
| `pages/_worker.js` | Cloudflare Pages Worker (auth, rate limiting, API routing) |
| `pages/config/agents.js` | Agent configuration and AI tool definitions |
| `pages/services/swarm.js` | Multi-agent swarm orchestration |
| `pages/services/rbac.js` | Role-based access control logic |
| `pages/services/mle-star.js` | MLE-star agent (ML engineering assistant) |
| `pages/services/whitelabel.js` | White-label provisioning service |
| `pages/shared/theme.js` | Theme toggling and color scheme management |

---

## Styles

| File | Purpose |
|------|---------|
| `pages/shared/styles.css` | Global stylesheet (CSS custom properties, layout, components) |

---

## Configuration

| File | Purpose |
|------|---------|
| `wrangler.toml` | Cloudflare Pages config (KV, AI bindings, env vars) |
| `pages/_headers` | Custom HTTP headers (CSP, CORS) |
| `pages/supabase-config.js` | Supabase URL, anon key, schema binding |
| `package.json` | Project metadata, scripts, dependencies |
| `eslint.config.mjs` | ESLint configuration |
| `.env.example` | Environment variable documentation |

---

## Database

| Entity | File/Table | Relationships |
|--------|------------|---------------|
| clients | `vishwakarma.clients` | 1:N → provisions, usage |
| provisions | `vishwakarma.provisions` | N:1 → clients |
| usage | `vishwakarma.usage` | N:1 → clients |
| dpdp_consent | `vishwakarma.dpdp_consent` | N:1 → clients |
| deletion_requests | `vishwakarma.deletion_requests` | N:1 → clients |
| data_audit_log | `vishwakarma.data_audit_log` | N:1 → clients |
| data_export_log | `vishwakarma.data_export_log` | N:1 → clients |
| encryption_key_store | `vishwakarma.encryption_key_store` | N:1 → clients |
| Migrations | `migrations/` | SQL scripts for schema evolution |

---

## Deployment

| File | Purpose |
|------|---------|
| `wrangler.toml` | Cloudflare Pages deploy config (`pages_build_output_dir = "pages"`) |
| `.github/` | GitHub Actions CI/CD workflows |
| `pages/_worker.js` | Cloudflare Pages Worker (deployed alongside static assets) |

---

## Key Files Quick Reference

| What | Where |
|------|-------|
| Landing page | `pages/index.html` |
| GitHub OAuth login | `pages/login.html` |
| Provision cloud resources | `pages/provision.html` |
| Supabase client setup | `pages/supabase-config.js` |
| Cloudflare Worker | `pages/_worker.js` |
| Global styles | `pages/shared/styles.css` |
| DB agent specialization | `docs/DB_AGENT.md` |
| Schema migrations | `migrations/` |
| DPDP DPO page | `pages/dpo.html` |
| DPDP privacy policy | `pages/privacy.html` |
| OCI encryption deploy guide | `docs/OCI_ENCRYPTION_DEPLOY.md` |
| OCI encryption SQL migration | `docs/supabase-oci-encryption-migration.sql` |
| Wrangler config | `wrangler.toml` |
