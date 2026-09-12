# Backup Strategy — Vishwakarma

## Data Storage

All persistent data lives in the `vishwakarma` schema of the shared self-hosted **PostgreSQL 16** on the India VM (`oradb`, `140.245.227.176`), served to the app via PostgREST.

## Automated Backups

Covered by the shared house backup that runs on oradb:

- **Cron**: `/etc/cron.d/acharylab-backup` → `0 2 * * * postgres /opt/scripts/pg-backup.sh` (daily 02:00).
- **Script**: `acharylab-infrastructure/oradb/scripts/pg-backup.sh` (hosted in that repo).
- **Output**: `/backup/pg_dump/vishwakarma-<YYYYMMDD-HHMMSS>.sql.gz.gpg` — `pg_dump | gzip`, then symmetric **AES-256** `gpg` (passphrase file `/opt/scripts/.gpg-pass`, root-only 0600; master copy offline).
- **Transport**: `/backup` is a git repo — each run commits and pushes, replicating the encrypted dumps off-box.
- **Retention**: 7 days (`find -mtime +7 -delete`).
- **Verify** on oradb: `ls -la /backup/pg_dump/vishwakarma-*.gpg | tail` — expect a fresh file every day.

## Restore

```bash
gpg -d /backup/pg_dump/vishwakarma-20260912-020000.sql.gz.gpg | gunzip > vishwakarma.sql
psql -d <target_db> -f vishwakarma.sql
```

Then run any pending schema migrations on top (dumps are data-level). Plain-text passphrase-backed `.sql.gz.gpg` dumps — no Supabase-managed PITR in this setup.

## RTO / RPO

- **RTO**: < 1 hour (manual restore)
- **RPO**: < 24 hours (daily 02:00 dump)
- **Encryption**: AES-256 at rest; passphrase offline only