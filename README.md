# Vishwakarma

> Provisioning portal for cloud deployment credentials, OCI keys, and project management.

## Stack

| Layer | Technology |
|-------|-----------|
| Runtime | Cloudflare Pages (static) |
| Framework | Vanilla HTML/CSS/JS |
| Database | Supabase (shared PG, `vishwakarma` schema) |
| Auth | Better-Auth (self-hosted, oradb:4000) |
| Deploy | Cloudflare Pages via `wrangler` |

## Quick Start

```bash
cp .env.example .env
npm install
npx wrangler pages dev
```

## Commands

| Command | Action |
|---------|--------|
| `npm test` | Run tests (node --test) |
| `npx eslint .` | Check code style |
| `node -c pages/_worker.js` | Syntax check worker |

## Env Vars

See `.env.example` for all required variables.

## License

This project is licensed under the Apache License 2.0 — see the [LICENSE](LICENSE) file for details.
