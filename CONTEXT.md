# Vishwakarma

> Auto-loaded by OpenCode at session start. Last updated: 2026-09-29

---

## Stack

| Layer | Technology | Version |
|-------|-----------|---------|
| Runtime | Cloudflare Pages (static) + _worker.js | — |
| Framework | Vanilla HTML/CSS/JS | — |
| Database | Supabase (PostgreSQL) | — |
| Deploy | Cloudflare Pages via `wrangler pages deploy` | — |
| Auth | Better-Auth (self-hosted, oradb:4000) | — |

---

## Architecture

Provisioning portal for managing cloud deployment credentials, OCI keys, SSH keys, and project provisioning. Static site served by Cloudflare Pages with a self-hosted Postgres/PostgREST backend on oradb. Email/password authentication via Better-Auth (self-hosted). OCI private keys are encrypted at rest using AES-256-GCM via Workers Web Crypto API before storage in KV. Supabase-managed schemas for DPDP compliance (consent records, deletion requests, encryption key tracking).

---

## Key Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Architecture | Static site (no build step) | Simplicity, fast deploys via `wrangler pages dev` |
| Database | Supabase direct client | Shared Supabase instance with bepara/others; `vishwakarma` schema |
| Auth | Better-Auth (self-hosted) | Replaced GoTrue + DEV_AUTH shared token + KV portal tokens. Unified auth across all apps via JWKS |
| Secrets storage | OCI keys AES-256-GCM encrypted at rest | DPDP Act 2023 S.8(5) compliance — Phase 24A complete |
| Automation setup price | **₹9,999 setup + ₹4,999 first workflow = ₹14,998** one-time, + ₹3,000/mo Care optional | 2026-09-28. Raised from ₹5,999 after market analysis: the closest live comparable is EUR 300 (~₹29,000) for near-identical scope, and ₹5,999 bought 1.7–3.5 hours at India market rates. Split in two so the entry number reads lower while the total still clears the 2x floor on ~9 hours of work. **₹13,998 is the hard floor** — set by the arithmetic, not taste. Full reasoning in `wiki/pricing-and-terms-market-analysis.md`. Change the manifest, not the tests. |
| VM-only service | **Bare-VM catalogue item (`vm-gcp`/`vm-oci`) at ₹6,999 one-time, provisional** *(price superseded by **Fee ladder**, 2026-10-14)* | 2026-10-11. A machine the customer owns with SSH key only — nothing installed. Undercuts n8n's ₹14,998 as an entry door; the ₹13,998 floor applies to the *n8n* promise (provision + handover + first workflow), a bare VM is a strictly smaller deliverable. Ongoing cost is the customer's and ₹0 on the free tier (GCP e2-micro 3 regions; OCI E2.1 Micro home region). Firewall-mode, readiness `http://{ip}:8080/healthz`. **No managed/"we host it" variant — every VM lives in the customer's account.** |
| Legacy portal | **`/provision*` → 301 `/order`; `provision.html` deleted** | 2026-10-11. The 13 legacy self-serve services were not orderable; archived as one Notion backlog card. Logins/links now go to `/portal`. |
| Docker Host | **`docker-gcp`/`docker-oci` catalogue item (product `docker-host`) at ₹8,999 one-time, provisional** *(price superseded by **Fee ladder**, 2026-10-14)* | 2026-10-14. Wishlist tier 1: the bare VM plus Docker Engine + Compose, installed *before* the readiness unit so a green `http://{ip}:8080/healthz` means containers are ready, not just the OS. **The Docker API is never bound to a TCP port** (firewall opens 22 + 8080 only) — an unauthenticated daemon on a public IP is root for whoever finds it, so the route in is `docker -H ssh://ubuntu@<ip> ps` over SSH, verified by the bootstrap (`docker info` + `docker compose version` fail the install loudly). Both clouds ship one shared `bootstrap.sh`. **Private Server — the wishlist's other tier-1 item — already ships as `vm-gcp`/`vm-oci`**, so no duplicate manifest was created. |
| Fee ladder | **Guides ₹0 → bare VM ₹4,999 → Docker Host ₹6,999 → n8n ₹14,998; optional Care ₹499/mo on every VM service** | 2026-10-14 owner decision after benchmarking: Fiverr VPS/Docker setup gigs $25–150 (₹2,200–13,200), Upwork n8n single-workflow $500–2,000 (so ₹14,998 is deliberately below market), management panels Cloudways $11 / RunCloud $8–19 / ServerPilot $5–8 ≈ **₹450–980/mo** — which is what the ₹499 Care line is pegged to. Supersedes the 2026-10-11 provisional ₹6,999 and the 2026-10-14 ₹8,999. Care is `recurring_optional: true` — never auto-billed, default cart totals ₹0 recurring, invoiced by UPI after handover (the order page shows the Care line but still does not sell it in checkout, per its own ponytail note). |
| Care — scope draft (n8n price pending) | **₹499/mo: monthly patch run + config backup + `:8080/healthz` monitoring + rebuild-from-bootstrap + email support (2 business days).** *Not* included: provider bills, uptime guarantees on free tiers, app installs/work, data recovery beyond the backup | 2026-10-14 draft, pending the owner's n8n Care decision (₹3,000 today; market to beat is n8n Cloud ≈ ₹1,800/mo and managed hosting ≈ $11/mo — so ₹3,000 survives only if Care means "a human in your account": n8n upgrades, credential rotation, ~2h/mo of workflow fixes). **Do not sell Care before the machinery exists**: a scheduled patch/backup job on customer VMs and a Gatus probe per customer box are not built yet. |
| Guide delivery provider | **`guide` is an implemented delivery provider**: a guide-only service declares `requires.providers: ["guide"]` + `guide_anchor` (a slug into `pages/serverless-guides.html`), must NOT declare `provision`, and `healthCheck()` returns `null` for it. The retired portal's wishlist ships as 8 services at **₹0**: `adblock`→`#nextdns`, `cloudflare-zt`→`#cloudflare-dns`, `remote-access`→`#tailscale`, `syncthing`, `bitwarden`, `uptimerobot`, `claude-code`, `opencode`. `paymentRef` is required **only when `quote().oneTime > 0`** — the same rule in `orderForm()` and `validateInputs()`, so the rendered form and the server check can never disagree (a paid cart still demands one; pinned both ways). Fulfil upserts `{service, provider: 'guide', guide: origin + '/serverless-guides#' + anchor}` records, never calls a cloud, and wipes nothing (guide orders have no secrets — the `secretsEnc` guard now applies only when something was built); handover + receipt emails and the order page branch to free/guide copy; admin approval stays **required** (the offers registry has no entries for these, so `auto_approvable` is impossible either way). | 2026-10-14 owner decisions: lane = build the guide provider (their Question-tool pick); all 8 priced ₹0 free. Locked by tests: anchor-exists against `pages/serverless-guides.html`, free-cart-no-UTR vs paid-cart-UTR, guide-only fulfil → `handed_over` + emailed link + zero GCP calls, free order never auto-released. Remaining 3 of 13 wishlist items (Nextcloud, Vaultwarden, Uptime Monitor) need a self-hosted VM lane — not built. |
| Wishlist scope — final (owner 2026-10-14) | **Nextcloud: dropped** (the free Syncthing guide already answers the need; heaviest build, per-option disk sizing + hostname/TLS never built for it). **Vaultwarden: build as a paid provisioned service, setup ₹4,999** (market: freelance installs $40–100, DIY-equivalent setup $40–75, managed $11–30/mo). **Uptime Monitor (Telegram): paid provisioned service, setup ₹3,499** (lightest of the three; Telegram alerts are configured by the customer in Uptime Kuma's UI — no token collected at order time). Delivery is **provisioned only — no guide versions** (owner's explicit pick over the ₹0-guide route). Both carry Care ₹499/mo `recurring_optional` like every other VM service, `auto_approvable: false`. Ladder after this decision: Up ₹3,499 → bare VM ₹4,999 = Vaultwarden ₹4,999 → Docker Host ₹6,999 → n8n ₹14,998. | Owner answers via Question tool (3 questions, one pass): keep Vaultwarden + Uptime, drop Nextcloud; paid provisioned only; price ladder as above. Reachability copies the n8n pattern — Cloudflare tunnel ingress, `ports: []`, no firewall/security-list changes; Vaultwarden binds loopback-only with signups open and a VM-generated admin token (root-only file, never in our records) so the customer closes signups after their first account; Uptime Kuma on loopback:3001, health `/`. |
| Payment flow | **Pay first, then submit** — customer pays by UPI/bank, enters the UTR, admin verifies before approving | 2026-09-28. Supersedes the interim `/api/provision` flow where the reference was optional at request time. `ORDER_INPUTS.paymentRef` is `required: true` and is enforced by `validateInputs`. |
| Selectable setup fee | **Manifest-owned option pricing** — `option_prices` determines quote, approval, and fulfilment server-side; request-body prices are ignored | 2026-09-29. Q1-C temporarily restricts the public n8n catalogue to the approved e2-micro option; the generic paid-option path remains covered by synthetic tests. |
| Provider-cost disclosure | **Paid provider requirements warn, not block**, and consent records disclosure of customer-billed Google charges | 2026-09-29. Region warnings are persisted as `costWarnings`; the order-page consent explicitly separates Vaya’s setup fee from Google billing. |
| Approval price check | **Reconcile stored selected values**, not only the manifest base price | 2026-09-29. This prevents a legitimate paid-option order from falsely failing as `PRICE_CHANGED`. |
| Provisioned memory | **Derive systemd `MemoryMax` from detected RAM**, with a 768M fallback | 2026-09-29. Preserves the old 1GB-box ceiling while giving larger paid boxes usable memory. |
| Order approvals | **Separate verify/approve and provision UI** — `/api/orders` exposes UTR, amount, target and warnings, never secrets | 2026-09-29. `/admin-orders.html` is Better-Auth gated; approval remains the money decision and fulfilment remains the infrastructure decision. |
| Customer option UX | **Radio cards for exclusive choices, dropdowns for simple selects, checkboxes for booleans**, with server-requoted totals and benefit/tradeoff details | 2026-09-29. Pending paid-machine prices are preserved as code comments/tests, not as purchasable catalogue options. |
| Free-tier claims | Engine gates auto-approval; the *storefront copy* carries the "as it stands" wording | A rotted free tier can only ever cost a human approval — `offerEvidence()` fails closed. So this is a copy problem, not an engine problem. Do not "fix" the engine. |

---

## Data Model

| Entity | Key Fields | PII? | Retention |
|--------|-----------|------|-----------|
| clients | id, company_name, contact_email, github_id | Yes | Indefinite (needs deletion workflow) |
| provisions | id, client_id, cloud, status, config | No | Indefinite |
| usage | id, client_id, metric, value, timestamp | No | 90 days |
| dpdp_consent | id, client_id, features, granted_at | Yes | Indefinite (consent lifecycle) |
| deletion_requests | id, client_id, requested_at, status, completed_at | Yes | Until completed + 30 days |
| encryption_key_store | id, client_id, key_version, key_hash | No | Indefinite (key rotation tracking) |

---

## External Dependencies

| Service | Purpose | Data Shared | DPDP Status |
|---------|---------|-------------|-------------|
| oradb Postgres/PostgREST | Database (`vishwakarma` schema) | OCI keys, SSH keys, PII | 🟡 Self-hosted on India VM |
| Cloudflare Pages | Hosting | None (static assets) | 🟢 Compliant |
| Better-Auth (oradb:4000) | Authentication | Credentials, session tokens | 🟡 Self-hosted on India VM |

---

## Security

| Measure | Status |
|---------|--------|
| CSP headers | ✅ (`_headers` file) |
| Rate limiting | 🟡 KV-based rate limit in `_worker.js` |
| Audit logging | 🟡 Via Supabase RLS + session tracking |
| Encryption at rest | ✅ OCI keys AES-256-GCM encrypted (Workers Web Crypto) |
| Encryption in transit | ✅ (HTTPS via Cloudflare) |
| RLS/Permissions | ✅ Row-level security on all tables |
| DPDP compliance phase | Phase 24A (complete) |

---

## Session History

Significant decisions and changes from past sessions:

- 2026-10-14: **Guide delivery provider — wishlist 10/13 shipped** — `guide` added to `IMPLEMENTED_PROVIDERS` as a delivery-of-documents provider (`providers/guide.mjs`, no provisioning verbs); validate rules: guide-only must declare `guide_anchor` (slug) and must not declare `provision`, and no service may name `guide` as its `provision.provider`; `healthCheck()` returns `null` without a provision block. 8 manifests published at **₹0** (`adblock`, `cloudflare-zt`, `remote-access`, `syncthing`, `bitwarden`, `uptimerobot`, `claude-code`, `opencode`), anchors verified against `pages/serverless-guides.html` (6 existing cards gained `id`s + 2 new sections: Claude Code, opencode). **paymentRef required only when the cart costs money** — one rule, two call sites (`orderForm` + `validateInputs`), paid carts unchanged (existing regression test still 400s). Fulfil: guides upsert a `{service, provider:'guide', guide}` resource before the build loop, `secretsEnc` guard now applies only to orders that build, handover/receipt emails branch for free+guide orders, admin console approves free orders without a UTR and lists guides delivered, portal renders guide links, order page hides the UTR box and swaps payment/consent copy on `service.guide`. Tests **194/194** (+8: guide contract, anchor-exists, free-order place, guide-only fulfil→`handed_over` with emailed link and zero GCP calls). Remaining wishlist: Nextcloud, Vaultwarden, Uptime Monitor (self-hosted VM lane).
- 2026-10-14: **Fee ladder set by owner after market research** — guides **₹0**, bare VM **₹6,999 → ₹4,999** (door-opener), Docker Host **₹8,999 → ₹6,999**, n8n unchanged at **₹14,998**; **Care ₹499/mo added as `recurring_optional`** to all four VM services (previously only n8n carried a recurring line). Benchmarks: Fiverr VPS/Docker setup $25–150, Upwork n8n $500–2,000 per workflow, panels (Cloudways/RunCloud/ServerPilot) $5–11/mo ≈ ₹450–980, managed n8n $7–20/mo. Owner pinned the two prices and the Care tier in one pass; **n8n Care left at ₹3,000 pending a written scope** (draft added to decisions). Care is never auto-billed — default carts still total ₹0 recurring (asserted). Full suite: **186/186**.
- 2026-10-14: **Docker Host catalogue item — wishlist tier 1 of the retired portal** — new `services/docker-gcp` + `services/docker-oci` (one shared `bootstrap.sh`): product `docker-host`, ₹8,999 one-time provisional (between the ₹6,999 bare VM and the ₹14,998 n8n fee), free-tier pinned exactly as `vm-*` (GCP e2-micro 3 regions / OCI E2.1 Micro home region), firewall-mode, readiness `http://{host}:8080/healthz`. Bootstrap installs Docker CE + Compose from Docker's apt repo **before** the readiness unit, verifies `docker info` and `docker compose version`, and never binds the Docker API to TCP — 22 + 8080 are the only ports the firewall opens. Private Server (tier 1's other item) confirmed already shipped as `vm-gcp`/`vm-oci`; the remaining 11 wishlist services are tier 2 (Claude Code, opencode, Nextcloud, Vaultwarden, Uptime Monitor) and tier 3 (6 serverless, blocked on a `guide` delivery provider). Guide tip widened to cover Docker-host ports. Full suite: **184/184**.
- 2026-10-11: **Catalogue: VM-only service + no-cloud guidance + legacy portal retired** — new `vm-gcp`/`vm-oci` services (bare Ubuntu VM, SSH key only, ₹6,999 one-time provisional, free-tier pinned: GCP e2-micro 3 free regions, OCI E2.1 Micro home region; firewall-mode, readiness via `http://{ip}:8080/healthz`); fulfil loop resolves `externalIp` **before** `waitForHealth` for firewall-mode services and probes the public IP (`values.host`), tunnel mode byte-identical, recorded `hostname` falls back to `externalIp`; no-cloud guidance copy (`#cloud-account` guide section + landing/order pointers, OCI subnet "open TCP 22+8080" tip); `/provision*` → 301 `/order`, `provision.html` deleted (13 legacy services archived to a Notion backlog card), login/index redirects to `/portal`; order page learns the `Getting in` group (SSH key story note). Full suite: **180/180**.
- 2026-10-01: **Phase 2 oci-vm provider** — in-worker OCI REST (request signing, key in request memory only) through the same provider interface as GCP; worker fulfil/decommission no longer branch on provider; `n8n-oci` service orderable (E2.1 Micro, image resolved not pinned, shared bootstrap neutralized); order page service picker (GCP default preserved); manifest-driven delete-credential helper; OCI guide sections. Full suite: **167/167**; browser + a11y clean.
- 2026-10-11: **Phase 2 consent copy made cloud-aware** — the order terms + provider-cost consent hardcoded Google, so an `n8n-oci` (Oracle Cloud) order promised "charges from Google". Consent now names the provider from the ordered variant (`variantLabel` via `/api/catalog`) with the matching pricing link. Full suite: **177/177**; pushed `150d420`.

- 2026-10-01: **Legacy OCI dispatch retired** — zero legacy clients confirmed, so the strangler gate was skipped and the flow deleted outright: both dispatch YAMLs, `triggerGitHubAction`, `encrypt/decryptOciClient`, `callbackAuthed`, routes (`POST /api/provision`, `/api/provision/approve`, `/complete`, PATCH `/logs`, `/destroy`), `terraform/`, dashboard provision modal + destroy buttons, provision.html dispatch fns + consent-modal (auth/portal/guide views kept; server orders redirect to `/order`); `payment-gate.test.mjs` rewritten to pin absence. Ported forward first: PEM fail-fast validation, decommission serverless-converge. Deferred (not blockers): order events timeline, GCP zone-retry. Full suite: **155/155**.
- 2026-10-01: **D2 self-serve decommission** — `POST /api/order/decommission` (customer-owner or admin, fresh SA key per request, never stored); provider `deleteInstance`/`deleteFirewall`; per-service records (`resources` array, legacy object bridged); partial removal keeps order open, last removal closes to `decommissioned`; fulfil loops all provision manifests (was first-only); handover email generalized to service list; portal/admin per-service delete forms. Browser + a11y clean on portal/admin.
- 2026-09-30: **Q2 customer accounts, portal v1** — no magic links (retired pattern: clients sign in via Better-Auth); handover email invites account creation with the order email; `GET /api/orders/mine` serves own orders by session email; `pages/portal.html` shows orders/status plus a change-request form (modify/add/question — decommission stays human-handled, separate plan); change requests stored, mailed to admin, listed in a new admin-orders tab. Full suite: **141/141**; browser + a11y clean on all four pages.

- 2026-09-30: **Q-1B/Q-4A/Q-5A batch** — deleted `vayalabs/automation-setup/`, repointed its links/sitemap/llms to `/work/#vishwakarma`; added separate T&C acceptance tick (server-enforced, recorded as `termsAt`); added `rejected` + `needs_info` order states with admin routes, customer-visible messages, and status-lookup visibility; approval resumes from `needs_info`. Full suite: **137/137**.

- 2026-09-29: **Admin verification UI and guided option controls** — added sanitized `/api/orders`, Better-Auth-gated `/admin-orders.html`, radio/checkbox/option-detail support, server-requoted totals with provider warnings, and code-commented pending paid-machine prices. Still requires commit/push and live verification.

- 2026-09-29: **n8n paid-option hardening** — approval reconciliation now uses stored selected values, fulfilment tests assert the paid machine/zone and computed memory ceiling, and bootstrap derives `MemoryMax` from RAM with a 768M fallback. Full suite: **130/130**. Still requires commit/push and live GCP/mail verification.

- 2026-09-28: **Fixed a P0 crypto bug and stopped discarding order secrets** — `encryptValue()` sliced the AES-GCM tag off the end of `iv || output` instead of the end of `output`, so the 12-byte IV was packed into the stored ciphertext. `decryptValue()` then prepends the IV again, so **no value ever round-tripped**: every `ociPrivateKeyEnc`, `adminPasswordEnc`, `piholePasswordEnc` and `sshKeyEnc` written since Phase 24A is unreadable, and any route that calls `decryptClientCredentials` (e.g. `GET /api/clients`, the token portal) throws. Nothing under the old layout is recoverable, so the format is fixed in place. Separately, `POST /api/order` called `stripSecrets()` and threw the token away, which made every paid order unfulfillable — the credential CI needs was gone before approval. Secrets are now retained as a single AES-GCM `secretsEnc` blob, ciphertext-only in the record, wiped per each input's own `wipe_after` rule. Pinned in `__tests__/order-route.test.mjs` (round-trip + ciphertext-length regression assertion); mutation-tested by reverting the fix (1 failure) and restoring (92/92).

- 2026-09-27: **Payment gate restored (`a8c3675`)** — `POST /api/provision` fired `triggerGitHubAction('provision-client')` on the request (GitHub Actions → Terraform → real OCI VMs in the customer's tenancy) with no payment check and no approval route anywhere in the worker. Orders are now held as `pending_approval`; the new admin-guarded `POST /api/provision/approve` is the only thing that starts a build and refuses anything not held, so a double-click cannot run Terraform twice. `paymentRef` is optional at request time (the customer is requesting, not paying) and the admin records the matched reference at approval. Invariant locked by `__tests__/payment-gate.test.mjs`. Interim gate only — P1's order/payment state machine supersedes it.

- 2026-09-06: **`/api/auth` canonicalized (6715c86)** — shared Better-Auth proxy standardized on `/api/auth` for all apps (was `/auth/v2`). Docs sweep: removed stale monorepo-era docs (platform/, FEATURES, CHECKPOINT, credential-portal/SSH-retrieval).
- 2026-09-03: **Email via shared mail-relay (8e124a5)** — Resend dropped; mail sent through oradb mail-relay (Gmail SMTP).
- 2026-08-12: **CF deployment cleanup fixed (355edc8)** — `cloudflare-cleanup.yml` DELETE on aliased deployments failed ("cannot delete an aliased deployment without `?force=true`"). Appended `?force=true` to the delete URL; verified live. Daily 1AM cron now purges old deployments correctly.
- 2026-07-23: **GoTrue → Better-Auth migration complete (#187)**. Replaced 3 auth systems (GoTrue, DEV_AUTH, KV portal tokens) with unified Better-Auth. `_worker.js`: `verifyAuth()` now uses Better-Auth `/session` endpoint instead of Supabase `/auth/v1/user`. Added Better-Auth proxy at `/api/auth/*`. All HTML pages: removed `@supabase/auth-js` CDN, use `window.auth.*` helpers. Consent records + client creation handled server-side in proxy. `wrangler.toml`: added `BETTER_AUTH_URL` var. `CONTEXT.md`: updated.
- 2026-06-23: **Phase 24A complete** — OCI keys now encrypted at rest using AES-256-GCM via Workers Web Crypto API. `ENCRYPTION_KEY` secret added. Encryption applied on provision store, decrypted on restore/destroy. Supabase migration for key rotation tracking. `encryption_key_store` + `encryption_migration_log` tables.
- 2026-06-10: Phase 24A DPDP designed — 5 migration tables (`dpdp_consent`, `deletion_requests`, `data_audit_log`, `data_export_log`, `encryption_key_store`), 5 API endpoints, consent checkboxes on signup, DPO page, DPDP privacy page (12 sections)
- 2026-06-10: `DB_AGENT.md` created for database agent specialization (migrations, SQL optimization, schema management)
- 2026-06-20: All `supabase.co` references removed from codebase; CSP headers, docs, config cleaned
