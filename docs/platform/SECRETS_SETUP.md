---
project: vishwakarma
type: 
status: active
priority: medium
tags: [project/vishwakarma]
---

# Cloudflare Pages Secrets Setup

Run these commands to set up secrets for each service:

## AGI Service
wrangler pages secret put GROQ_API_KEY --project-name vishwakarma-agi
wrangler pages secret put OPENROUTER_API_KEY --project-name vishwakarma-agi
wrangler pages secret put QDRANT_URL --project-name vishwakarma-agi
wrangler pages secret put QDRANT_API_KEY --project-name vishwakarma-agi
wrangler pages secret put TELEGRAM_BOT_TOKEN --project-name vishwakarma-agi

## SyncLedger Service
wrangler pages secret put SUPABASE_URL --project-name syncledger-api
wrangler pages secret put SUPABASE_ANON_KEY --project-name syncledger-api
wrangler pages secret put SUPABASE_SERVICE_ROLE_KEY --project-name syncledger-api
wrangler pages secret put JWT_SECRET --project-name syncledger-api
wrangler pages secret put JWT_REFRESH_SECRET --project-name syncledger-api
