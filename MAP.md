# Vishwakarma — File Map

> Auto-loaded by OpenCode at session start. Last updated: 2026-09-12

---

## Entry Points

| Purpose | Path |
|---------|------|
| Landing page | `pages/index.html` |
| Login | `pages/login.html` |
| Provision new resources | `pages/provision.html` |
| Serverless deployment guides | `pages/serverless-guides.html` |
| Registration | `pages/register.html` |

---

## Routes / Pages

| Route | File | Auth | Purpose |
|-------|------|------|---------|
| `/` | `pages/index.html` | Public | Landing/home |
| `/login` | `pages/login.html` | Public | Login (Better-Auth, email/password) |
| `/register` | `pages/register.html` | Public | Signup with consent checkboxes |
| `/reset-password` | `pages/reset-password.html` | Public | Password reset |
| `/provision` | `pages/provision.html` | Public | Provision cloud resources (client self-serve) |
| `/guide` | `pages/guide.html` | Public | User guide / docs |
| `/dpo` | `pages/dpo.html` | Public | DPO contact page |
| `/privacy` | `pages/privacy.html` | Public | DPDP privacy policy (12 sections) |
| `/terms` | `pages/terms.html` | Public | Terms of service |
| `/security` | `pages/security.html` | Public | Security practices |
| `/serverless-guides` | `pages/serverless-guides.html` | Public | Deployment tutorials |

---

## API Endpoints (via `pages/_worker.js`)

| Method | Path | Auth |
|--------|------|------|
| POST | `/api/auth/sign-in`, `/api/auth/sign-up`, `/api/auth/sign-out` | Public |
| POST | `/api/auth/forget-password`, `/api/auth/reset-password` | Public |
| GET | `/api/auth/session` | Better-Auth session |
| GET | `/api/health` | Public |
| GET | `/api/clients` | Better-Auth session |
| GET, DELETE | `/api/clients/:id` | Better-Auth session |
| GET | `/api/clients/:id/logs`, `/api/clients/:id/history` | Better-Auth session |
| PATCH | `/api/clients/:id/logs` | Better-Auth session |
| POST | `/api/provision` | Better-Auth session |
| POST | `/api/test-connection` | Better-Auth session |
| POST | `/api/clients/:id/complete`, `/api/clients/:id/destroy` | Better-Auth session |
| GET, POST | `/api/dpdp/consent` | Better-Auth session |
| POST | `/api/dpdp/erasure`, `/api/dpdp/cancel-deletion`, `/api/dpdp/grievance` | Better-Auth session |
| GET | `/api/config`, `/api/debug/kv` | Better-Auth session |
| GET | `/api/clients/portal` | One-time portal token |
| POST | `/api/clients/:id/portal-link` | Better-Auth session |

---

## JavaScript Modules

| File | Purpose |
|------|---------|
| `pages/supabase-config.js` | Supabase client init (`window.DB`), `vishwakarma` schema |
| `pages/_worker.js` | Cloudflare Pages Worker (auth, rate limiting, API routing, encryption) |
| `pages/shared/theme.js` | Theme toggling and color scheme management |
| `pages/shared/sentry.js` | Client-side error tracking (Sentry) |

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
