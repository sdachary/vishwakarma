# Migration Plan: Self-Hosted → Free Tier (DPDP-Compliant)

**Project**: vishwakarma orchestration → Multi-cloud free tier migration  
**Compliance**: India DPDP Act 2023  
**Home Region**: Hyderabad (ap-hyderabad-1) → **Target**: Mumbai (ap-mumbai-1) for A1 Flex

---

## 🎯 Current State (Self-Hosted on oradb)

| Service | Host | Specs | Monthly Cost | DPDP Risk |
|---------|------|-------|--------------|-----------|
| PostgreSQL 16 + Better-Auth | oradb (OCI VM) | 1 GB RAM | ~$50 (VM) | ✅ Mumbai region |
| PostgREST | oradb (Docker) | Shared | Included | ✅ Mumbai region |
| Redis | oradb (localhost) | Shared | Included | ✅ Mumbai region |
| Mail-Relay | oradb (port 4001) | Shared | Included | ✅ Mumbai region |
| Sampada Rails | oradb (Docker) | Shared | Included | ✅ Mumbai region |
| Sadhan Next.js | oradb (VM :4002) | Shared | Included | ✅ Mumbai region |
| n8n (vishwakarma) | oradb (Docker) | Shared | Included | ✅ Mumbai region |
| **Frontends** | **Cloudflare Pages** | **Unlimited** | **$0** | ✅ India PoPs |
| **Workers** | **Cloudflare Workers** | **100k/day** | **$0** | ✅ India PoPs |
| **KV** | **Cloudflare KV** | **1 GB** | **$0** | ✅ Regional |

---

## 📋 Migration Targets (Free Tier)

### Phase 1: Immediate (Week 1-2) - Zero Code Changes

| Service | Target | Free Tier Limit | DPDP Compliance |
|---------|--------|-----------------|-----------------|
| **Backups/Terraform State** | **OCI Object Storage (Mumbai)** | 10 TB, unlimited req | ✅ Mumbai, S3-compatible |
| **Container Images** | **GCP Artifact Registry (Mumbai)** | 0.5 GB | ✅ Mumbai |
| **CI/CD Builds** | **GCP Cloud Build** | 120 min/day | ✅ Global (ephemeral) |
| **Static Assets/Uploads** | **Cloudflare R2** | 10 GB/mo | ✅ Jurisdictional restrictions (beta) |
| **Brand/Upload Images** | **Cloudflare Images** | 5k transforms/mo | ✅ India edge |

### Phase 2: Container Migration (Week 3-4)

| Service | Current | Target | Free Tier | Effort |
|---------|---------|--------|-----------|--------|
| **Sampada Rails** | Docker on oradb | **GCP Cloud Run (Mumbai)** | 2M req, 360k vCPU-sec | Medium |
| **Sadhan Next.js** | VM on oradb | **GCP Cloud Run (Mumbai)** | 2M req, 360k vCPU-sec | Low |
| **n8n (vishwakarma)** | Docker on oradb | **Cloud Run or Workers + Queues** | 2M req / Queues paid | Medium |
| **Mail-Relay** | Node on oradb | **Cloudflare Workers + Resend** | 100k req + 3k emails/mo | Low |

### Phase 3: Database Optimization (Week 5-6)

| Service | Current | Target | Benefit |
|---------|---------|--------|---------|
| **Better-Auth PG** | Self-managed PG | **OCI Autonomous JSON (Mumbai)** | Managed, encrypted, auditable |
| **PostgREST** | Self-managed | Keep on Cloud Run or Autonomous | API auto-generated |
| **Redis** | Localhost | **Upstash (Free: 10k req/day)** or **Cloudflare KV** | Serverless, regional |

---

## 🏗️ A1 Flex Provisioning (Parallel Track)

### Prerequisites (One-time)

```bash
# 1. Subscribe to Mumbai region (Console or CLI)
oci iam region-subscription create --region-key AP_MUMBAI_1

# 2. Create Mumbai network resources
# VCN: 10.0.0.0/16
# Subnet: 10.0.1.0/24 (public) in AD-1
# Security List: SSH (22), HTTP (80), HTTPS (443), App (8080)

# 3. Get Mumbai Ubuntu 24.04 image OCID
oci compute image list --compartment-id $COMPARTMENT --operating-system "Canonical Ubuntu" --operating-system-version "24.04" --region ap-mumbai-1
```

### Run Provisioning

```bash
# Set required env vars
export OCI_COMPARTMENT_ID="ocid1.compartment.oc1..xxxxx"
export OCI_SUBNET_ID="ocid1.subnet.oc1.ap-mumbai-1.xxxxx"
export OCI_IMAGE_ID="ocid1.image.oc1.ap-mumbai-1.xxxxx"
export OCI_SSH_PUBKEY="ssh-ed25519 AAAA... user@host"

# Optional tuning
export PROVISION_OCPUS=4
export PROVISION_MEMORY=24
export PROVISION_MAX_RETRIES=120  # 3 hours
export PROVISION_BASE_DELAY=90000 # 90 seconds

# Run (from vishwakarma directory)
node provision-a1.mjs

# Or with custom params
node provision-a1.mjs --ocpus 4 --memory 24 --name oradev-a1-mumbai
```

### What the Script Handles

| Scenario | Handling |
|----------|----------|
| **OutOfHostCapacity** | Retry with exponential backoff (90s → 135s → 202s... max 5m) + 30s jitter |
| **Rate Limit (429)** | Same backoff, respects Retry-After header |
| **Service Unavailable (503)** | Same backoff |
| **Region Not Subscribed** | Warns, continues (API may work) |
| **Shape Not Listed in AD** | Warns, attempts anyway (API often works) |
| **Fatal Errors (invalid params)** | Fails fast, no retry |
| **Instance Launches** | Waits for RUNNING state (max 10 min) |

### Output

On success, creates `provision-output.json`:
```json
{
  "instanceId": "ocid1.instance.oc1.ap-mumbai-1.xxxxx",
  "displayName": "oradev-a1-mumbai",
  "region": "ap-mumbai-1",
  "ad": "AD-1",
  "shape": "VM.Standard.A1.Flex",
  "ocpus": 4,
  "memoryGb": 24,
  "publicIp": "140.245.xxx.xxx",
  "privateIp": "10.0.1.xx",
  "subnetId": "ocid1.subnet.oc1.ap-mumbai-1.xxxxx",
  "compartmentId": "ocid1.compartment.oc1..xxxxx",
  "provisionedAt": "2026-11-12T07:43:30.973Z",
  "dpdpCompliant": true,
  "purpose": "migration-target"
}
```

---

## 🔐 DPDP Compliance Checklist per Service

| Requirement | Cloudflare | OCI (Mumbai) | GCP (Mumbai) |
|-------------|------------|--------------|--------------|
| **Data Localization** | ✅ India PoPs + R2 jurisdictional | ✅ Native Mumbai | ✅ Native Mumbai |
| **Encryption at Rest** | ✅ Default | ✅ Default (Autonomous) | ✅ Default |
| **Encryption in Transit** | ✅ TLS 1.3 | ✅ TLS 1.2+ | ✅ TLS 1.2+ |
| **Access Controls** | ✅ Scoped tokens | ✅ IAM + DB users | ✅ IAM + VPC-SC |
| **Audit Logging** | ✅ Workers/KV logs | ✅ OCI Audit + DB audit | ✅ Cloud Audit Logs |
| **Data Deletion/Export** | ✅ API delete | ✅ Autonomous drop | ✅ API delete |
| **Consent Records** | ✅ Your KV/D1 schema | ✅ Your Autonomous schema | ✅ Your Firestore schema |
| **Grievance Officer** | ✅ App level | ✅ App level | ✅ App level |
| **Cross-Border Transfer** | ⚠️ R2 beta only | ✅ Stays in Mumbai | ✅ Stays in Mumbai |

---

## 💰 Cost Comparison

| Component | Current (Self-Hosted) | Optimized (Free Tier) |
|-----------|----------------------|----------------------|
| OCI VM (1 GB RAM) | ~$50/mo | **$0** (Always Free Arm VM) |
| PG + Better-Auth | Included | **$0** (Autonomous JSON 20 GB) |
| Sampada Rails | Included | **~$5-15/mo** (Cloud Run per-request) |
| Sadhan | Included | **~$0-5/mo** (Cloud Run) |
| n8n | Included | **~$0-10/mo** (Cloud Run) |
| Backups | Disk space | **$0** (OCI Object 10 TB) |
| CI/CD | GitHub Actions | **$0** (Cloud Build 120 min/day) |
| Assets/Uploads | Disk/MinIO | **$0** (R2 10 GB + Images 5k) |
| **Total** | **~$50/mo + ops** | **~$5-30/mo + zero ops** |

---

## 🚀 Execution Order

### Parallel Track 1: A1 Flex Provisioning
```bash
# Terminal 1: Run provisioner (runs 3 hours max)
cd /home/deepak/Work/vishwakarma
node provision-a1.mjs 2>&1 | tee provision.log
```

### Parallel Track 2: Free Tier Setup
```bash
# 1. OCI Object Storage for backups
oci os bucket create --name backups --compartment-id $COMPARTMENT --region ap-mumbai-1

# 2. Cloudflare R2 for uploads
# Dashboard → R2 → Create bucket "vishwakarma-uploads"

# 3. GCP Cloud Build for CI
gcloud services enable cloudbuild.googleapis.com
# Connect GitHub repos

# 4. Cloudflare Images for brand assets
# Dashboard → Images → Enable
```

### Parallel Track 3: Container Migration (After A1 Ready)
```bash
# Sampada → Cloud Run
gcloud run deploy sampada \
  --source=https://github.com/sdachary/sampada \
  --region=asia-south1 \
  --platform=managed \
  --allow-unauthenticated \
  --memory=2Gi --cpu=2

# Sadhan → Cloud Run  
gcloud run deploy sadhan \
  --source=https://github.com/sdachary/sadhan \
  --region=asia-south1 \
  --platform=managed \
  --allow-unauthenticated
```

---

## 📁 Files in This Repo

| File | Purpose |
|------|---------|
| `provision-a1.mjs` | **Robust A1 Flex provisioner** with retry logic |
| `provision-output.json` | Generated after successful provisioning |
| `engine/providers/oci-vm.mjs` | OCI SDK wrapper (existing) |
| `terraform/` | IaC for Mumbai network (if using) |

---

## 🔧 Required Updates Before Running

Edit `provision-a1.mjs` CONFIG section:

```javascript
// REQUIRED - Update these for your Mumbai network
subnetId: 'ocid1.subnet.oc1.ap-mumbai-1.xxxxx',  // Your Mumbai subnet
imageId: 'ocid1.image.oc1.ap-mumbai-1.xxxxx',    // Ubuntu 24.04 Mumbai image
// OPTIONAL - Override via env vars instead
```

Get values:
```bash
# List subnets in Mumbai
oci network subnet list --compartment-id $COMPARTMENT --region ap-mumbai-1

# List Ubuntu 24.04 images in Mumbai  
oci compute image list --compartment-id $COMPARTMENT --operating-system "Canonical Ubuntu" --operating-system-version "24.04" --region ap-mumbai-1
```

---

## 📞 Support Commands

```bash
# Check provisioning status
tail -f provision.log

# Manual instance check
oci compute instance get --instance-id $INSTANCE_OCID --region ap-mumbai-1

# View cloud-init logs (after SSH)
ssh ubuntu@$PUBLIC_IP 'cat /var/log/cloud-init.log'

# Test health endpoint
curl http://$PUBLIC_IP:8080/healthz

# Clean up failed instances
oci compute instance terminate --instance-id $INSTANCE_OCID --region ap-mumbai-1 --force
```

---

## ✅ Success Criteria

- [ ] A1 Flex instance RUNNING in Mumbai (4 OCPU / 24 GB)
- [ ] `provision-output.json` created with instance details
- [ ] Health endpoint responding on :8080
- [ ] Docker, Docker Compose, UFW, Fail2ban active
- [ ] Auditd rules for DPDP loaded
- [ ] Timezone set to Asia/Kolkata
- [ ] Swap file created (4GB)
- [ ] Ready for container migration workloads