# Vishwakarma

> Provisioning portal for cloud deployment credentials, OCI keys, and project management.

## Stack

| Layer | Technology |
|-------|-----------|
| Runtime | Cloudflare Pages (static + Pages Worker) |
| Framework | Vanilla HTML/CSS/JS |
| Database | Self-hosted Postgres/PostgREST on oradb (`vishwakarma` schema) |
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

## Documentation

| Doc | What |
|-----|------|
| [CONTEXT.md](CONTEXT.md) | Stack, architecture, decisions, data model, session history |
| [MAP.md](MAP.md) | File map, routes, API endpoints |
| [CONVENTIONS.md](CONVENTIONS.md) | Coding conventions |
| [DESIGN.md](DESIGN.md) | Design system |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Architecture summary |
| [docs/OCI_ENCRYPTION_DEPLOY.md](docs/OCI_ENCRYPTION_DEPLOY.md) | OCI key encryption (DPDP) |
| [docs/DB_AGENT.md](docs/DB_AGENT.md) | Database agent specialization |
| [docs/SECURITY.md](docs/SECURITY.md) | Security policy |
| [docs/CLIENT_GUIDE.md](docs/CLIENT_GUIDE.md) | Client-facing service guide |
| [docs/USER_GUIDE.md](docs/USER_GUIDE.md) | Portal user guide |
| [docs/TERMS_OF_SERVICE.md](docs/TERMS_OF_SERVICE.md) | Terms of Service |
| [docs/PRIVACY_POLICY.md](docs/PRIVACY_POLICY.md) | Privacy Policy |

## License

This project is licensed under the Apache License 2.0 — see the [LICENSE](LICENSE) file for details.
