# Enterprise Secret Management System for Vishwakarma Portal

## Overview
A complete, DPDP-compliant secret management system integrated into the Vishwakarma portal with:
- **Portal-driven secret entry/rotation** (no secrets in code/GitHub)
- **AES-GCM encryption at rest** with master key in KV
- **Terraform/OpenTofu integration** via variable export
- **Full audit logging** for DPDP compliance
- **Secret versioning** with rollback capability
- **Expiration tracking** with alerts
- **Terraform variable generation** for infrastructure-as-code

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                    VISHWAKARMA PORTAL                           │
│  ┌─────────────┐  ┌─────────────┐  ┌─────────────┐             │
│  │  Secrets UI │  │  Audit Log  │  │ Terraform   │             │
│  │  (secrets.  │  │  (per-secret│  │  Export     │             │
│  │   html)     │  │   history)  │  │  (.tfvars)  │             │
│  └──────┬──────┘  └──────┬──────┘  └──────┬──────┘             │
│         │                │                │                     │
│         ▼                ▼                ▼                     │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │              SECRET MANAGER (engine/secret-manager.mjs)  │   │
│  │  • AES-GCM encryption (master key in KV)                │   │
│  │  • Versioning with rollback                             │   │
│  │  • Audit logging (create/read/rotate/delete)            │   │
│  │  • Terraform variable export                            │   │
│  └────────────────────────────┬────────────────────────────┘   │
│                               │                                │
│                               ▼                                │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │              CLOUDFLARE KV (SECRETS_KV namespace)        │   │
│  │  • Encrypted secrets at rest                            │   │
│  │  • Audit logs                                           │   │
│  │  • Master key (AES-GCM)                                 │   │
│  └─────────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
                    ┌───────────────────┐
                    │   TERRAFORM       │
                    │  (TF variables    │
                    │   from secrets)   │
                    └───────────────────┘
```

---

## Files Created

| File | Purpose |
|------|---------|
| `engine/secret-manager.mjs` | Core secret management logic (encryption, versioning, audit) |
| `pages/api/secrets.js` | REST API endpoints (CRUD, audit, Terraform export) |
| `pages/secrets.html` | Portal UI for secret management |
| `engine/provision-a1-core.mjs` | Shared provisioning logic (used by CLI & API) |
| `pages/api/provision-a1.js` | Provisioning API endpoint |
| `provision-a1-cli.mjs` | CLI entry point |
| `config/provision-a1.schema.json` | JSON schema for config validation |
| `config/provision-a1.json.example` | Example config file |
| `pages/provision-a1.html` | Provisioning portal UI |

---

## API Endpoints

| Method | Endpoint | Description |
|--------|----------|-------------|
| `GET` | `/api/secrets` | List all secrets (metadata only) |
| `GET` | `/api/secrets/:name` | Get secret value (decrypted) |
| `GET` | `/api/secrets/:name/meta` | Get secret metadata |
| `GET` | `/api/secrets/:name/audit` | Get audit log |
| `POST` | `/api/secrets` | Create new secret |
| `PUT` | `/api/secrets/:name` | Rotate secret |
| `DELETE` | `/api/secrets/:name` | Soft delete secret |
| `POST` | `/api/secrets/terraform` | Export for Terraform |
| `POST` | `/api/secrets/check-expiry` | Check expired secrets |

---

## Secret Lifecycle

```
CREATE → v1 → READ (multiple) → ROTATE → v2 → READ → ROTATE → v3 → ...
                                              │
                                              ▼
                                    ┌─────────────────┐
                                    │  SOFT DELETE    │
                                    │  (marked deleted,│
                                    │   audit retained) │
                                    └─────────────────┘
```

---

## Terraform Integration

```bash
# Export variables for Terraform
curl -X POST https://vishwakarma.pages.dev/api/secrets/terraform \
  -H "Content-Type: application/json" \
  -d '{"prefix": "prod_"}' \
  -b cookies.txt

# Output:
# {
#   "variables": {
#     "db_password": "actual-secret-value",
#     "api_key": "actual-secret-value",
#     "smtp_password": "actual-secret-value"
#   },
#   "definitions": "# Auto-generated Terraform variables...\nvariable \"secrets\" {...}"
# }
```

Use in Terraform:
```hcl
variable "secrets" {
  type        = map(string)
  sensitive   = true
  default     = {}
}

# Usage
resource "aws_db_instance" "main" {
  password = var.secrets["db_password"]
}
```

---

## DPDP Compliance Features

| Requirement | Implementation |
|-------------|----------------|
| **Data Localization** | Secrets stored in Cloudflare KV (India PoPs available) |
| **Encryption at Rest** | AES-GCM-256, master key in KV |
| **Encryption in Transit** | HTTPS/TLS 1.3 |
| **Access Controls** | Better-Auth session required for all endpoints |
| **Audit Logging** | Every create/read/rotate/delete logged with timestamp, user, details |
| **Data Deletion** | Soft delete (marked deleted, audit retained) |
| **Consent Records** | Tags field for consent categorization |
| **Grievance Officer** | Audit logs provide evidence trail |
| **Cross-Border Transfer** | Data stays in Cloudflare KV (configurable regions) |

---

## Portal UI Features

1. **Dashboard** - Stats bar (Active/Expired/Expiring/Total)
2. **Secrets Table** - Searchable, sortable with status badges
3. **Create Secret Modal** - Name, value, tags, rotation policy, expiration
2. **Rotate Secret Modal** - Pre-filled name, new value entry
3. **View Secret Modal** - Decrypted value with toggle, metadata, audit link
4. **Audit Log Modal** - Chronological history with details
5. **Delete Confirmation Modal** - Soft delete with confirmation
6. **Terraform Export Modal** - Copy-ready variables + definitions

---

## Configuration

### KV Namespace (wrangler.toml)
```toml
[[kv_namespaces]]
binding = "SECRETS_KV"
id = "vishwakarma-secrets-prod"
preview_id = "vishwakarma-secrets-preview"
```

### Portal Navigation
Added to `portal.html`:
```html
<a class="nav-link" href="/secrets">Secrets</a>
```

---

## Security Model

1. **Master Key** - Generated on first run, stored encrypted in KV
2. **Per-Secret Encryption** - Each secret encrypted with unique IV
3. **Associated Data** - Secret name + version used as AAD for tamper detection
3. **Session Authentication** - All API endpoints require Better-Auth session
4. **No Secrets in Code** - Zero secrets in GitHub, configs, or logs
4. **Rotation Tracking** - Full version history with rollback capability

---

## Usage Examples

### Create Secret via Portal
1. Navigate to `/secrets`
2. Click "Add Secret"
3. Fill: Name, Value, Tags, Rotation Policy, Expiration
4. Click "Create Secret" → Encrypted & stored

### Rotate Secret via CLI
```bash
# Using portal (recommended) or API directly
curl -X PUT https://vishwakarma.pages.dev/api/secrets/db_password \
  -H "Content-Type: application/json" \
  -b cookies.txt \
  -d '{"value": "new-super-secret", "rotatedBy": "admin@company.com"}'
```

### Terraform Deployment
```bash
# 1. Export from portal or API
# 2. Save as terraform.tfvars
# 3. Deploy
terraform apply -var-file=terraform.tfvars
```

---

## Deployment Checklist

- [ ] Create `SECRETS_KV` namespace in Cloudflare
- [ ] Add KV binding to `wrangler.toml`
- [ ] Deploy worker: `wrangler pages deploy`
- [ ] Verify `/secrets` page loads
- [ ] Test create/read/rotate/delete flow
- [ ] Test Terraform export
- [ ] Configure expiration alerts (cron job calling `/check-expiry`)
- [ ] Document secret naming conventions for team

---

## Future Enhancements

- [ ] OCI Vault integration for master key storage
- [ ] Automatic rotation via scheduled workers
- [ ] Slack/Email alerts for expiring secrets
- [ ] Secret sharing with time-limited access links
- [ ] Integration with HashiCorp Vault for hybrid deployments