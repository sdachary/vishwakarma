# OCI Key Encryption Deployment Guide (DPDP Act 2023)

## Phase 24A — Encryption at Rest for OCI Private Keys

OCI private keys (RSA PEM) are now encrypted at rest using **AES-256-GCM** via the Cloudflare Workers Web Crypto API before storage in KV.

## What Changed

| Before | After |
|--------|-------|
| `ociPrivateKeyB64` stored as plaintext base64 in KV | `ociPrivateKeyEnc` stored as `ciphertext:tag:iv` (base64) |
| No encryption key management | `ENCRYPTION_KEY` Worker secret required |
| No key rotation tracking | `vishwakarma.encryption_key_store` table in Supabase |

## Deployment Steps

### 1. Generate encryption key

```bash
openssl rand -base64 32
```

Output is a 44-character base64 string (32 bytes raw). Save this securely.

### 2. Set Worker secret

```bash
echo "ENCRYPTION_KEY=<your-generated-key>" | wrangler secret put ENCRYPTION_KEY
```

Or via Cloudflare Dashboard → Workers → vishwakarma → Settings → Variables → Add secret.

### 3. Apply Supabase migration

Run `docs/supabase-oci-encryption-migration.sql` in the Supabase SQL editor (vishwakarma schema).

### 4. Re-encrypt existing clients

Existing clients in KV still have plaintext `ociPrivateKeyB64`. They will be encrypted on next update (provision, destroy, restore). To force re-encryption:

```bash
# Bulk re-encrypt via admin API
curl -X POST https://vishwakarma.vayalabs.in/api/admin/re-encrypt \
  -H "Authorization: Bearer $ADMIN_TOKEN"
```

Or manually re-provision each client.

### 5. Verify

```bash
curl https://vishwakarma.vayalabs.in/api/clients/<client-id> -H "Authorization: Bearer $ADMIN_TOKEN" | jq '.ociPrivateKeyEnc'
# Should show base64:ciphertext:tag:iv format, not plaintext
```

## Key Rotation

Keys should be rotated every 90 days per DPDP Act 2023 best practices:

```bash
openssl rand -base64 32  # Generate new key
echo "ENCRYPTION_KEY=<new-key>" | wrangler secret put ENCRYPTION_KEY
```

Old encrypted values become unreadable after rotation — existing clients will need re-encryption. The `encryption_key_store` table tracks key versions per client.

## Security Notes

- The encryption key is stored as a Cloudflare Worker secret (never in code, never in KV)
- Encrypted blobs include a random 12-byte IV per encryption (unique per client)
- OCI keys are decrypted only in-memory for GitHub Actions dispatch (provision, destroy, restore)
- Portal and client-facing routes never receive OCI keys (plaintext or encrypted)
- Supabase `encryption_key_store` tracks key version history for audit compliance
