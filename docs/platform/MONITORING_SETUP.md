---
project: vishwakarma
type: 
status: active
priority: medium
tags: [project/vishwakarma]
---

# Monitoring & Error Tracking Setup

## Option 1: Sentry (Recommended)
1. Create account at sentry.io
2. Create project for each service
3. Set DSN as Cloudflare secret:
   ```bash
   wrangler pages secret put SENTRY_DSN --project-name vishwakarma-agi
   ```

4. Add to each service:
   ```bash
   npm install @sentry/cloudflare-workers
   ```
   
5. In _worker.js:
   ```javascript
   import * as Sentry from "@sentry/cloudflare-workers";
   Sentry.init({
     dsn: env.SENTRY_DSN,
     environment: env.ENVIRONMENT,
     tracesSampleRate: 1.0,
   });
   ```

## Option 2: Cloudflare Logpush
1. Enable Logpush to your destination (Datadog, Cloudflare Analytics)
2. Push: HTTP access logs, Workers errors
3. Set up alerts for error rates > 1%

## Uptime Monitoring
Setup UptimeRobot to monitor:
- https://vishwakarma-agi.pages.dev/health
- https://syncledger.pages.dev/health
- https://gold-saas.pages.dev/health
- https://vishwakarma.pages.dev/health

Alert on down or response time > 5s
