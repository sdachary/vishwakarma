# Vishwakarma — Coding Conventions

> Auto-loaded by OpenCode at session start. Last updated: 2026-06-20

---

## Code Style

| Rule | Convention |
|------|-----------|
| Indentation | 2 spaces |
| Naming (variables) | camelCase |
| Naming (files) | kebab-case |
| Naming (components) | PascalCase |
| Max line length | 100 |
| Quotes | single |
| Semicolons | required |

---

## Language & Runtime

| Aspect | Convention |
|--------|-----------|
| JavaScript | ES6+ (modules, arrow functions, `const`/`let`) |
| HTML | Semantic HTML5 (`<main>`, `<section>`, `<nav>`, `<article>`) |
| CSS | Custom properties/variables via `:root`, class-based selectors |
| No build step | Raw HTML/CSS/JS — `wrangler pages dev` for local dev |

---

## Supabase

- Direct client via `supabase-config.js` — `window.DB.from()` / `window.DB.auth` / `window.DB.rpc()`
- All queries scoped to `vishwakarma` schema
- RLS policies enforced on every table
- Use `.single()` for row lookups, `.select('*')` with filters for lists

---

## Testing

| Aspect | Convention |
|--------|-----------|
| Framework | Vitest (via `__tests__/`) |
| File naming | `*.test.js` |
| Location | `__tests__/` |
| Run command | `npm test` |

---

## Git

| Rule | Convention |
|------|-----------|
| Branch naming | `type/description` (e.g., `feat/dpdp-encryption`) |
| Commit style | Conventional commits (`feat:`, `fix:`, `docs:`, `refactor:`) |

---

## Error Handling

- `try/catch` for all Supabase operations and async flows
- User-facing errors surfaced via DOM alerts or inline error elements
- Console warnings for non-critical issues (`console.warn`)
- RLS policy violations return 401/403 — handle in `.catch()` blocks

---

## Environment Variables

| Variable | Required? | Purpose |
|----------|-----------|---------|
| `ENVIRONMENT` | Yes | `production` / `dev` |
| `GITHUB_OWNER` | Yes | GitHub org for OAuth |
| `GITHUB_REPO` | Yes | Repo name for linking |
| `ADMIN_EMAIL` | Yes | DPO contact address |

---

## Files to Avoid Editing

| File | Reason |
|------|--------|
| `pages/_worker.js` | Auto-generated Cloudflare Pages worker — managed by wrangler |
| `package-lock.json` | Auto-generated |
| `.github/` | CI/CD workflows — update via PR |
| `migrations/` | SQL migrations — apply via `supabase db push` |
