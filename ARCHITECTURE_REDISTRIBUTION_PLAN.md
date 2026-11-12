# Architecture Redistribution Plan: Zero-Cost, DPDP-Compliant, High Reliability

**Decision**: Hyderabad home region first (1 week) → Mumbai fallback  
**Goal**: Zero additional cost | DPDP compliant | Reduce oradb load | Increase reliability  
**Personal Cloud**: Hugging Face (100 GB) + Oracle Object Storage (10 TB)

---

## 📊 Complete Resource Summary Table

| # | Service / Workload | Current (Self-Hosted on oradb) | Target (Free Tier) | **Provider** | Free Limit | DPDP Region | Replaces / Optimizes |
|---|-------------------|--------------------------------|---------------------|--------------|------------|-------------|---------------------|
| **COMPUTE** |
| 1 | A1 Flex VM (Migration Target) | — | **Always Free Arm** 4 OCPU / 24 GB | **Oracle** | 2 instances (4 OCPU, 24 GB each) | Hyderabad → Mumbai | New migration target, offloads oradb |
| 2 | Sampada Rails + Sidekiq | Docker on oradb (1 GB RAM) | **Cloud Run** (Mumbai) | **Google** | 2M req, 360k vCPU-sec, 180k GiB-sec | Mumbai (asia-south1) | Eliminates oradb Docker overhead |
| 3 | Sadhan Next.js | VM on oradb (:4002) | **Cloud Run** (Mumbai) | **Google** | 2M req, 360k vCPU-sec | Mumbai | Eliminates VM management |
| 4 | n8n (vishwakarma) | Docker on oradb | **Cloud Run** (Mumbai) | **Google** | 2M req | Mumbai | Serverless workflows |
| 5 | Mail-Relay | Node on oradb (:4001) | **Workers + Resend** | **Cloudflare** | 100k req/day + 3k emails/mo | India PoPs | Edge email, zero VM |
| 6 | CI/CD Builds | GitHub Actions (self-hosted) | **Cloud Build** | **Google** | 120 build-min/day | Global (ephemeral) | Faster, free, no runner mgmt |
| **DATABASE** |
| 7 | Better-Auth PostgreSQL | Self-managed PG on oradb | **Autonomous JSON** (Mumbai) | **Oracle** | 20 GB, 1 OCPU | Mumbai | Managed, encrypted, auditable |
| 8 | PostgREST | Self-managed on oradb | Keep on Cloud Run or Autonomous | **Google/Oracle** | Included above | Mumbai | Auto-generated API |
| 9 | Redis | Localhost on oradb | **Upstash** (Serverless Redis) | **Upstash** | 10k req/day, 256 MB | Global (add VPC) | Serverless, regional |
| 10 | Sampada Rails DB | PG on oradb | **Cloud SQL** (if needed) or Autonomous | **Google/Oracle** | — | Mumbai | Separate from auth DB |
| **STORAGE** |
| 11 | **Personal Cloud / Google Drive Alt** | — | **Hugging Face** + **OCI Object Storage** | **Hugging Face** + **Oracle** | 100 GB + 10 TB | India (HF US, OCI Mumbai) | **Personal cloud storage** |
| 12 | Backups / Terraform State | Disk on oradb | **OCI Object Storage** (Mumbai) | **Oracle** | 10 TB, unlimited req | Mumbai | S3-compatible, versioning |
| 13 | Container Images | Docker Hub / Local | **Artifact Registry** (Mumbai) | **Google** | 0.5 GB | Mumbai | Private, secure |
| 14 | User Uploads / Assets | Disk / MinIO | **Cloudflare R2** | **Cloudflare** | 10 GB/mo, Class A 1M | Jurisdictional (beta) | Edge delivery, India |
| 14 | Brand Images / Avatars | Disk | **Cloudflare Images** | **Cloudflare** | 5k transforms, 100k delivery | India edge | Auto WebP/AVIF, CDN |
| **AUTH / EDGE** |
| 15 | Better-Auth | Self-hosted on oradb | **Autonomous JSON** (see #7) | **Oracle** | 20 GB | Mumbai | Managed auth DB |
| 16 | Frontends (7 apps) | Cloudflare Pages | **Keep** | **Cloudflare** | Unlimited sites, 500 builds | India PoPs | Already optimal |
| 17 | Workers (Auth Proxies) | Cloudflare Workers | **Keep** | **Cloudflare** | 100k req/day | India PoPs | Already optimal |
| 18 | KV (Sessions/Config) | Cloudflare KV | **Keep** | **Cloudflare** | 1 GB, 100k reads/day | Regional | Already optimal |
| **MONITORING** |
| 19 | Health Checks | Gatus on oradb | **Cloudflare Workers + KV** | **Cloudflare** | 100k req/day | Edge | Lightweight, free |
| 20 | Logs / Metrics | netdata / Docker logs | **OCI Monitoring** | **Oracle** | 10M data points | Mumbai | Native, integrated |

---

## 🏠 Personal Cloud: Google Drive Alternative

### Architecture: Hugging Face (100 GB) + Oracle Object Storage (10 TB)

| Aspect | Hugging Face | Oracle Object Storage | Combined |
|--------|--------------|----------------------|----------|
| **Free Quota** | 100 GB (HF Hub) | 10 TB (Always Free) | **10.1 TB** |
| **Region** | US (HF Hub) | Mumbai (OCI) | Hybrid |
| **DPDP Compliance** | ⚠️ US-hosted (personal only) | ✅ Mumbai | ✅ OCI for sensitive |
| **API** | `huggingface_hub` SDK, Git-based | S3-compatible, `oci-cli`, `rclone` | Standard tools |
| **Versioning** | Git history | Native versioning | Both |
| **Sharing** | Repo-level (private/public) | Pre-signed URLs, bucket policies | Flexible |
| **Sync Tools** | `git`, `huggingface_hub` | `rclone`, `aws s3`, `oci-cli` | `rclone` unified |
| **Cost** | Free | Free | **$0** |

### Recommended Setup

```
Personal Cloud Root
├── /huggingface/          # 100 GB - Code, models, docs, public share
│   ├── datasets/          # Personal datasets
│   ├── models/            # ML models
│   └── docs/              # Technical docs, notes
└── /oracle/               # 10 TB - Sensitive, backups, archives
    ├── backups/           # System backups (encrypted)
    ├── photos/            # Personal photos (encrypted)
    ├── documents/         # Legal, financial (encrypted)
    └── archives/          # Cold storage
```

### Sync Automation (rclone)

```bash
# Configure once
rclone config
# 1. HF: name=hf, type=webdav (or git remote)
# 2. OCI: name=oci, type=s3, provider=oracle, region=ap-mumbai-1

# Daily sync (cron)
rclone sync ~/PersonalCloud/huggingface hf:my-bucket --progress
rclone sync ~/PersonalCloud/oracle oci:my-bucket --progress --encryption

# Mount as virtual drive
rclone mount oci:my-bucket ~/CloudDrive --vfs-cache-mode full
```

### Encryption for DPDP (rclone crypt)

```bash
rclone config
# New remote: name=oci-crypt, type=crypt, remote=oci:bucket/encrypted
# Password: [generate strong]
# Encrypt filenames: standard

# Usage
rclone sync ~/Sensitive oci-crypt: --progress
```

---

## ⚖️ Load Reduction & Reliability Gains

| Metric | Before (oradb Only) | After (Distributed) | Improvement |
|--------|---------------------|---------------------|-------------|
| **oradb RAM Usage** | ~90% (1 GB) | ~30% (PG + Redis only) | **67% reduction** |
| **oradb CPU** | Spikes on builds/deploys | Baseline only | **Stable** |
| **Single Point of Failure** | High (all on 1 VM) | Low (distributed) | **Eliminated** |
| **Deploy Time** | 5-10 min (Docker build) | 30-60 sec (Cloud Run) | **10x faster** |
| **Scalability** | Manual (resize VM) | Auto (serverless) | **Infinite** |
| **Backup Reliability** | Local disk | 10 TB OCI + 100 GB HF | **Enterprise-grade** |
| **DPDP Audit** | Manual | Native (OCI Audit, Cloud Audit Logs) | **Automated** |
| **Monthly Cost** | ~$50 + ops | **$0-30** | **100% free tier** |

---

## 🚀 Implementation Phases

### Phase 0: This Week (Parallel)
- [ ] **Run A1 Flex provisioner** (Hyderabad 1 week → Mumbai)
  ```bash
  cd /home/deepak/Work/vishwakarma
  export OCI_COMPARTMENT_ID=... OCI_HYDERABAD_SUBNET_ID=... OCI_HYDERABAD_IMAGE_ID=...
  export OCI_MUMBAI_SUBNET_ID=... OCI_MUMBAI_IMAGE_ID=... OCI_SSH_PUBKEY=...
  node provision-a1.mjs 2>&1 | tee provision.log
  ```
- [ ] **Subscribe to Mumbai region** (Console → Administration → Region Subscription)
- [ ] **Create Mumbai VCN/Subnet/Security Lists** (mirror Hyderabad)
- [ ] **Setup Hugging Face repo** + **OCI Object Storage bucket**
- [ ] **Configure rclone** for both

### Phase 1: Week 2 (Storage & CI/CD)
- [ ] Migrate backups → OCI Object Storage
- [ ] Migrate CI/CD → Cloud Build (connect GitHub repos)
- [ ] Setup Cloudflare R2 + Images for assets
- [ ] Test personal cloud sync (rclone)

### Phase 2: Week 3 (Container Migration)
- [ ] Sampada → Cloud Run (Mumbai)
- [ ] Sadhan → Cloud Run (Mumbai)
- [ ] n8n → Cloud Run or Workers + Queues
- [ ] Mail-Relay → Workers + Resend

### Phase 3: Week 4 (Database & Auth)
- [ ] Better-Auth → Autonomous JSON (Mumbai)
- [ ] PostgREST on Cloud Run (point to Autonomous)
- [ ] Redis → Upstash (or Cloudflare KV)
- [ ] Decommission oradb Docker workloads

### Phase 5: Ongoing
- [ ] Monitoring → Cloudflare Workers + OCI Monitoring
- [ ] Cost optimization review (monthly)
- [ ] DPDP audit automation

---

## 🔐 DPDP Compliance Matrix

| Requirement | Oracle (Mumbai) | Google (Mumbai) | Cloudflare (India) | Hugging Face (US) |
|-------------|-----------------|-----------------|-------------------|-------------------|
| **Data Localization** | ✅ | ✅ | ✅ Edge PoPs | ⚠️ Personal only |
| **Encryption at Rest** | ✅ Default | ✅ Default | ✅ Default | ✅ Repo-level |
| **Encryption in Transit** | ✅ TLS 1.2+ | ✅ TLS 1.2+ | ✅ TLS 1.3 | ✅ HTTPS |
| **Access Controls** | ✅ IAM + DB | ✅ IAM + VPC-SC | ✅ Scoped tokens | ✅ Repo permissions |
| **Audit Logging** | ✅ OCI Audit | ✅ Cloud Audit | ✅ Workers logs | ✅ Git history |
| **Data Deletion** | ✅ API drop | ✅ API delete | ✅ KV/Pages API | ✅ Git rm / repo delete |
| **Consent Records** | ✅ Your schema | ✅ Your schema | ✅ KV schema | ✅ README / metadata |
| **Grievance Officer** | ✅ App level | ✅ App level | ✅ App level | ❌ N/A |
| **Cross-Border** | ✅ Stays Mumbai | ✅ Stays Mumbai | ✅ India PoPs | ⚠️ Personal only |

**Rule**: Sensitive PII → Oracle/Google (Mumbai). Personal/public → Hugging Face.

---

## 💰 Cost: $0 Additional (Free Tier Only)

| Provider | Service | Monthly Free Limit | Your Usage | Cost |
|----------|---------|-------------------|------------|------|
| **Oracle** | A1 Flex (2x) | 4 OCPU / 24 GB each | 1x migration target | $0 |
| | Autonomous JSON | 20 GB | Better-Auth DB | $0 |
| | Object Storage | 10 TB | Backups + personal | $0 |
| | Monitoring | 10M data points | Health checks | $0 |
| **Google** | Cloud Run | 2M req, 360k vCPU-sec | 3 services | $0-15 |
| | Cloud Build | 120 min/day | All repos | $0 |
| | Artifact Registry | 0.5 GB | Container images | $0 |
| **Cloudflare** | Pages | Unlimited | 7 frontends | $0 |
| | Workers | 100k req/day | Auth proxies | $0 |
| | KV | 1 GB | Sessions | $0 |
| | R2 | 10 GB/mo | Uploads | $0 |
| | Images | 5k transforms | Brand/avatars | $0 |
| **Hugging Face** | Hub | 100 GB | Personal cloud | $0 |
| **Upstash** | Redis | 10k req/day | Cache | $0 |
| **TOTAL** | | | | **$0-30/mo** |

---

## ✅ Confirmation Checklist

- [ ] **Hyderabad first (1 week)** → Mumbai fallback strategy approved
- [ ] **A1 Flex provisioner** updated with dual-region logic
- [ ] **Provider table** with Google/Oracle/Cloudflare/HF columns approved
- [ ] **Personal cloud**: Hugging Face (100 GB) + Oracle (10 TB) approved
- [ ] **Zero additional cost** constraint confirmed
- [ ] **DPDP compliance**: Mumbai for sensitive, HF for personal
- [ ] **Implementation phases** approved for parallel execution

---

**Next Step**: Run provisioner with required env vars, then begin Phase 0 in parallel.