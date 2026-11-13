# Task Tracker: Architecture Redistribution (Hyderabad First)

**Updated**: 2026-11-12  
**Strategy**: Hyderabad (1 week) → Mumbai fallback  
**Provider Priority**: Oracle (Hyderabad) > Oracle (Mumbai) > Google > Cloudflare > HF

---

## ✅ Completed

| Task | Status | Details |
|------|--------|---------|
| T0.1 Subscribe to Mumbai region | ⚠️ **Manual needed** | CLI fails - must do via Console: Administration → Region Subscription → Add Mumbai |
| T0.2 Hyderabad network documented | ✅ Done | VCN: `ocid1.vcn.oc1.ap-hyderabad-1.amaaaaaalmv64fiasxqn2cmlbu4fagmp2476slcesgnqy55sgklm2ddthfkq`<br>Subnet: `ocid1.subnet.oc1.ap-hyderabad-1.aaaaaaaan5d2narzc6o4drsnhbrpqcjaeyauvqj7inwzyh3kewiekeamzbqq` (10.0.1.0/24, AD-1)<br>Security List: `ocid1.securitylist.oc1.ap-hyderabad-1.aaaaaaaavxfldllc2s4wh7tqijvuddvd6jj2fvpbh6yyvdrl3iunetyz55zq` |
| T0.3 Ubuntu 24.04 Image (Hyd) | ✅ Found | `ocid1.image.oc1.ap-hyderabad-1.aaaaaaaamvzbsljz2ja6iegrtbe2hak37xuahdhb6uylqnw37iyq7zgvrjqq` (Canonical-Ubuntu-24.04-aarch64-2026.10.27-0) |
| T0.3 Ubuntu 24.04 Image (Mum) | ⚠️ Pending | Need Mumbai subscription first |

---

## 🔄 In Progress

| Task | Status | Next Action |
|-------|--------|-------------|
| T2.1 Run A1 Flex provisioner (Hyd 1 week) | 🔄 Ready | Need to set env vars and run |

---

## 📋 Pending Tasks (Prioritized)

### Phase 0: Foundation (Week 0)
- [ ] **T0.1** Mumbai region subscription → **Manual: Console → Administration → Region Subscription → Add Mumbai**
- [ ] **T0.4** Create Hugging Face repo `personal-cloud` (100 GB)
- [ ] **T0.5** Create OCI Object Storage bucket `backups` in Mumbai (after subscription)
- [ ] **T0.6** Configure rclone for HF + OCI

### Phase 1: Storage & CI/CD (Week 1)
- [ ] **T1.1** Migrate backups/terraform → OCI Object Storage (Mumbai)
- [ ] **T1.2** Move CI/CD → GCP Cloud Build
- [ ] **T1.3** Setup Cloudflare R2 bucket `vishwakarma-uploads`
- [ ] **T1.4** Setup Cloudflare Images for brand assets
- [ ] **T1.5** Test personal cloud sync (rclone HF + OCI)

### Phase 2: A1 Flex Provisioning (Week 1-2, Parallel)
- [ ] **T2.1** Run A1 Flex provisioner (Hyd 1 week → Mumbai)
- [ ] **T2.2** Verify DPDP cloud-init on instance
- [ ] **T2.3** Save `provision-output.json`

### Phase 3: Container Migration (Week 2-3)
- [ ] **T3.1** Sampada → Cloud Run (Mumbai)
- [ ] **T3.2** Sadhan → Cloud Run (Mumbai)
- [ ] **T3.3** n8n → Cloud Run or Workers+Queues
- [ ] **T3.4** Mail-Relay → CF Workers + Resend

### Phase 4: Database & Auth (Week 3-4)
- [ ] **T4.1** Provision OCI Autonomous JSON (Mumbai) for Better-Auth
- [ ] **T4.2** Migrate Better-Auth PG → Autonomous JSON
- [ ] **T4.3** PostgREST on Cloud Run → Autonomous
- [ ] **T4.4** Redis → Upstash or CF KV
- [ ] **T4.5** Decommission oradb Docker workloads

### Phase 5: Monitoring (Week 4+)
- [ ] **T5.1** Health checks → CF Workers + KV
- [ ] **T5.2** Logs/Metrics → OCI Monitoring
- [ ] **T5.3** Monthly cost optimization review

---

## 🚀 Ready to Run: A1 Flex Provisioner (Hyderabad)

### Set these env vars and run:

```bash
cd /home/deepak/Work/vishwakarma

export OCI_COMPARTMENT_ID="ocid1.tenancy.oc1..aaaaaaaaazwpdnnrxmv24iz4d55nzlonpmjguitfxqu5plyexbqowqsimqfa"
export OCI_HYDERABAD_SUBNET_ID="ocid1.subnet.oc1.ap-hyderabad-1.aaaaaaaan5d2narzc6o4drsnhbrpqcjaeyauvqj7inwzyh3kewiekeamzbqq"
export OCI_HYDERABAD_IMAGE_ID="ocid1.image.oc1.ap-hyderabad-1.aaaaaaaamvzbsljz2ja6iegrtbe2hak37xuahdhb6uylqnw37iyq7zgvrjqq"
export OCI_MUMBAI_SUBNET_ID="ocid1.subnet.oc1.ap-mumbai-1.xxxxx"  # UPDATE after Mumbai setup
export OCI_MUMBAI_IMAGE_ID="ocid1.image.oc1.ap-mumbai-1.xxxxx"    # UPDATE after Mumbai setup
export OCI_SSH_PUBKEY="ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAICe+iyfA3auf7ReLgZX70kJPMtp6lB1+4LEs5BINIfop sdachary"

# Run (Hyderabad 1 week → Mumbai fallback)
node provision-a1.mjs 2>&1 | tee provision.log
```

---

## 📝 Mumbai Setup Required (Manual - Do This Week)

### 1. Subscribe to Mumbai Region
```
Console → Administration → Region Subscription → Add Mumbai (ap-mumbai-1)
```

### 2. Create Mumbai Network (Mirror Hyderabad)
```bash
# After subscription, run these:
# VCN: 10.0.0.0/16, DNS label: sdacharymum
# Subnet: 10.0.1.0/24, AD-1, DNS: public
# Security List: Mirror Hyderabad rules (22, 80, 443, 8080, 53, 3478, 49152-65535, internal 5432/6379)
```

### 3. Get Mumbai Ubuntu 24.04 Image
```bash
oci compute image list --compartment-id $COMPARTMENT --operating-system "Canonical Ubuntu" --operating-system-version "24.04" --region ap-mumbai-1
```

### 4. Update Provisioner Config
```bash
export OCI_MUMBAI_SUBNET_ID="ocid1.subnet.oc1.ap-mumbai-1.xxxxx"
export OCI_MUMBAI_IMAGE_ID="ocid1.image.oc1.ap-mumbai-1.xxxxx"
```

---

## 📊 Provider Priority Matrix

| Service | Primary Provider | Region Priority | Free Tier |
|---------|-----------------|-----------------|-----------|
| **A1 Flex VM** | Oracle | Hyderabad → Mumbai | 4 OCPU / 24 GB Always Free |
| **Sampada/Sadhan/n8n** | Google Cloud Run | Mumbai | 2M req, 360k vCPU-sec |
| **Mail-Relay** | Cloudflare Workers | India PoPs | 100k req + 3k emails |
| **CI/CD** | Google Cloud Build | Global | 120 min/day |
| **Better-Auth DB** | Oracle Autonomous JSON | Mumbai | 20 GB |
| **Redis** | Upstash | Global | 10k req/day |
| **Backups/Personal** | Oracle Object Storage | Mumbai | 10 TB |
| **User Uploads** | Cloudflare R2 | Jurisdictional | 10 GB/mo |
| **Brand Images** | Cloudflare Images | India edge | 5k transforms |
| **Frontends/Workers/KV** | Cloudflare | India PoPs | Unlimited |
| **Personal Cloud** | HF (100GB) + OCI (10TB) | Hybrid | 10.1 TB total |

---

## 🎯 Next Immediate Actions

1. **You**: Subscribe to Mumbai region via Console (5 min)
2. **You**: Create Mumbai VCN/Subnet/SG mirroring Hyderabad (30 min)
3. **You**: Create Hugging Face repo `personal-cloud` (10 min)
4. **Me**: Run A1 Flex provisioner on Hyderabad (auto 1 week → Mumbai)
5. **Parallel**: Begin Phase 1 storage/CI migration

---

**Ready to run provisioner once you confirm Mumbai subscription is done or you want to start with Hyderabad-only first?**
---

## 📅 2026-11-13 | Provisioning engine hardening (commits bba90f5, bc02713)

- **Fixed (blockers for live A1 test)**: `result.data` unwrap bug — `oci()` returns parsed JSON, so `.data` was always undefined → poll loop never saw RUNNING → timeout → relaunch (duplicate-instance risk). Fixed in provision-a1-core (5 sites) + provision-multi-core.
- **Fixed**: 4-arg GETs into 5-arg `ociRequest(creds, region, method, path, body)` (region='GET' → host `iaas.GET.oraclecloud.com`); raw-object POST bodies (`"[object Object]"`); missing region threading in launch/wait; double `/compute/v1` prefix in GCP paths; auto-subscribe POST now targets home-region host.
- **provision-multi-core**: deleted 392 lines of duplicate/dead function defs (provisionServiceOnOci/Gcp ×3, launch/wait ×3, buildGcpSpec ×2, generateCloudInit ×2). Engine fixed; portal config-shape still untested live.
- **_worker.js**: `/api/provision-multi` now canAccess-gated + fixed `onRequest(request, env)` → `onRequest({ request, env })` call shape (was 500 on any request).
- **Portal (provision-a1.html)**: wizard dead refs/duplicates removed; getFormData collects extras; preflight/review read live form.
- **Live-verified**: `/api/provision-a1` 401, `/api/secrets` 401, `/api/provision-multi` 401 (unauth), `/provision-a1` 200.
- **Next**: owner browser-test the wizard with admin session → run provisioner Hyderabad-first (Mumbai subscription still manual Console step).

---

## 📅 2026-11-13 | Consolidation: one provisioner, provision + destruct (commit dfa8b2c)

- **Why**: three parallel provisioning systems existed (order/fulfil engine, provision-a1, provision-multi) plus a mirror layer with a stale orphan. User decision: delete provision-multi.
- **Deleted (−2,388 lines, +190)**: provision-multi entirely (engine core + pages copy + API + wizard + services-catalog.json — overlapped order engine's multi-service lifecycle AND provision-a1's OCI mechanics; untested); orphans `pages/engine/oci-vm.mjs` (no importers) and `config/provision-templates.json` (read by nobody). `_worker.js` route block removed; portal nav "Provision" → `/provision-a1`. Order engine untouched.
- **Destruct added to the one provisioner** (provision-a1): `deprovisionWithConfig()` terminates instances named `<displayName>-<region>` (e.g. oradev-a1-hyderabad / oradev-a1-mumbai) in both regions via the provider's own `listInstances`/`deleteInstance`/`getInstance`, waits TERMINATED. Same creds/naming as provisioning → cleanup can't diverge.
- **Surfaces**: API takes `{action: 'provision'|'destruct'}` (destruct validates creds+compartment+displayName only); wizard gets 🧨 Terminate button (confirm-gated, both buttons disable during run); CLI `--destruct` (validation loop also fixed to walk nested paths — region subnet/image checks were previously checking the wrong depth and printing wrong labels).
- **Live-verified**: `/api/provision-multi` 404, `/provision-multi.html` 404, `/api/provision-a1` 401, `/provision-a1.html` 308→200, portal nav → `/provision-a1`. Deployed 9e9a6507.vishwakarma.pages.dev.
- **Next**: owner browser-test: wizard → Encrypt & Save → Review → Provision / Terminate (destruct dry-runs safe: no matches → "Nothing live found").

---

## 📅 2026-11-13 | Order track — live progress after checkout

- **Customer gap**: post-order screen was static text; no way to watch status move. Built stage stepper (Order in → Review → Build → Handover) polling `GET /api/order/:id` (15s), CSS bar + stage/percent, terminal states stop polling, rejected/needs_info repaint red + show operator message. Zero backend change (order.html only). Commit `27a2600`, deployed.
- **Owner test script**: signup on /login → /order → pick smallest free service → fill form (use guide.html for cloud signup) → place order → watch the track; note where you looked for things, what confused you, where you wanted an example value.

## 📅 2026-11-13 | Terraform backend — coherent export flow

- **Contract bug fixed**: services/vm-a1-oci/service.json pointed provision.bootstrap at a repo-root path (`terraform/modules/vm_a1_flex/cloud-init.yaml`) that never existed — would have emitted the literal path as the startup script. Real cloud-init now lives in `services/vm-a1-oci/cloud-init.yaml` and rides the standard `artifacts.bootstrap` inline; build verified.
- **Secret→TF export made coherent**: `exportForTerraform` + `generateTerraformVariables` (generic map var) replaced by `terraformExport()` — one sensitive `variable` block per secret + HCL-escaped `terraform.tfvars` (`${` → `$${`, quotes/backslashes/newlines via JSON grammar). Route `POST /api/secrets/terraform` → `{count, files}`. Per-secret read audit trail kept. Route auth unchanged (router-gated).
- **CLI bridge**: `provision-a1-cli.mjs --terraform` → `terraform-export/` (tfvars for the vm_a1_flex contract + `oci_api_key.pem` 0600). Root-cause fix in `loadConfig`: it read `config/` **outside the repo** (`join(__dirname,'..')`) — every prior "no config file" message was that bug; env vars were the workaround. Real `config/provision-a1.json` now gitignored (carries the OCI private key).
- **New**: `terraform/examples/vcn_network/` (VCN + IGW + public route/subnet + NSG 22/8080 — unblocks the Mumbai-VCN step) and `terraform/README.md` (both paths, capacity-retry notes, module caps, rules).
- **Tests**: `__tests__/terraform-export.test.mjs` (per-var shape, HCL escaping incl `${`, deleted-skip, prefix). Suite 235 pass. Live: `/api/secrets*` 401. Commit `5b5c36c`, deployed.
- **Owner next**: first real `terraform validate` on `vcn_network` + `vm_a1_flex` (no terraform binary locally); wizard + customer-path UX test feeds the form-UX card.

## 📅 2026-11-13 | Backend security fixes (commit 051f500)

- **Removed /api/debug/kv** — public endpoint marked "(Temporary)" was leaking all KV key names (6 order IDs + 2 client IDs) plus clients_index. DPDP violation, zero callers. Now 404.
- **Deleted pages/register.html** — duplicate auth surface; login.html already carries the full three-form flow (login/register/forgot) via toggle. Removed stale /register route handler from _worker.js.
- **Handover email URL fixed**: /register → /login (test expectation updated).
- Test suite: 234/234 pass. Live auth gates: /api/secrets* 401, /api/orders admin 401.
- Terraform backend from previous commit also deployed (commit 5b5c36c).

## 📅 2026-11-13 | Frontend premium polish (commit 9d8492b)

- **Light default, dark opt-in**: Removed auto-detection; user preference stored via localStorage only.
- **Button-in-button pattern**: Trailing icon shell on all primary CTAs — landing hero, order submit, portal retry/decommission, secrets create/rotate.
- **Scroll reveal observer**: IntersectionObserver with stagger delays (stagger-1…6) on landing, order, portal, secrets. Reduced-motion respected.
- **Macro whitespace increased**: wrap 160px bottom, section gaps 120px — layout breathes (high-end-visual-design §4.C).
- **Double-bezel tokens enhanced**: Consistent nested architecture across all cards, steps, proof, choices, price-strip.
- **Nav theme toggle**: SVG icons (no emoji), smooth rotate/scale on hover.
- **Auth gates intact**: /api/secrets* 401, /api/debug/kv 404.
- **Tests**: 234/234 pass. Live all customer pages 200.

## 📅 2026-11-13 | Order wizard — prerequisites → form → summary+terms → payment → live track (commit a3ed8a2)

- **Step 1 — Prerequisites**: Dependency cards per cloud (OCI: tenancy, network, SSH, compartment / GCP: project, SA key, SSH, region / Guide: cloud account, SSH). Each shows met/pending, links to guide, auto-checks against formData.
- **Step 2 — Form**: Existing grouped fields, validation, consent ticks.
- **Step 3 — Summary + Terms**: Grid with service details, provided values, pricing breakdown. Terms accordion (Privacy Notice + Terms of Service) — must expand & accept both to continue.
- **Step 4 — Payment**: UTR entry for paid orders; free orders skip to confirm. Test-mode bypass (TEST-FREE on preview/staging).
- **Step 5 — Live Track**: Stage stepper (Order in → Review → Build → Handover), 15s polling, attention state for rejected/needs_info.
- **Navigation**: Back/Continue with validation gates (form validates before summary; consent required before payment).
- **Static fallback**: No-JS content + test expectations in HTML (What happens next, free path note, success beats).
- Tests: 234/234 pass. Live: all customer pages 200, /api/secrets* 401, /api/debug/kv 404.
