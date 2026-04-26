---
project: vishwakarma
type: 
status: active
priority: medium
tags: [project/vishwakarma]
---

# Production Readiness Checklist

## Security
- [ ] All API keys removed from `wrangler.toml`
- [ ] `ALLOWED_ORIGIN` set for all services
- [ ] CORS headers verified in browser
- [ ] Security headers (CSP, HSTS) verified (SecurityHeaders.com)
- [ ] Cloudflare Access (Zero Trust) enabled for `vishwakarma` admin
- [ ] KV namespaces restricted to production IDs

## Secret Management
- [ ] All secrets from `.env.example` added to Cloudflare Dashboard
- [ ] No secrets committed to git history
- [ ] Telegram Bot Token verified working

## Error Handling & UX
- [ ] 404/500 pages uploaded to root project
- [ ] `robots.txt` present and limiting crawl
- [ ] `/health` endpoints return JSON 200 for all 4 services
- [ ] Request tracing visible in logs

## Monitoring
- [ ] Sentry DSNs configured
- [ ] Logpush enabled (optional)
- [ ] UptimeRobot monitors active

## Infrastructure
- [ ] Supabase projects switched to "Production" mode
- [ ] OCI Compartment limits checked
- [ ] Cloudflare Pages custom domains configured

## Documentation
- [ ] [SECRETS_SETUP.md](./SECRETS_SETUP.md) reviewed
- [ ] [DEPLOYMENT.md](./DEPLOYMENT.md) verified
- [ ] [RUNBOOK.md](./RUNBOOK.md) shared with team
