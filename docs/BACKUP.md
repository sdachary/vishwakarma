# Backup Strategy — Vishwakarma

## Data Storage
All persistent data is stored in self-hosted PostgreSQL 16 on the India VM (`140.245.227.176`).

## Automated Backups
- Supabase Pro plan: daily automated backups with 7-day retention
- Point-in-Time Recovery (PITR): available on Pro plan (30-day window)
- Verify: Supabase Dashboard → Database → Backups

## Manual Export
```bash
supabase db dump --linked --schema vishwakarma > vishwakarma_schema_$(date +%Y%m%d).sql
supabase db dump --linked --data-only --schema vishwakarma > vishwakarma_data_$(date +%Y%m%d).sql
```

## Restore Procedure
1. Go to Supabase Dashboard → Database → Backups
2. Select backup → "Restore" (new project recommended)
3. Update environment variables with new project URL/key
4. Verify: `SELECT count(*) FROM vishwakarma.profiles;`

## RTO / RPO
- **RTO**: < 1 hour (PITR) | < 4 hours (manual)
- **RPO**: < 24 hours (daily) | < 1 hour (PITR)
