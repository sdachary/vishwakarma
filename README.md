# Vishwakarma — Cloud Provisioning Platform

The **Vishwakarma** platform provides automated Oracle Cloud Infrastructure (OCI) provisioning with flexible service deployment options.

---

## What's New (April 2026)

| Feature | Description |
|---------|-------------|
| **Swarm Orchestration** | Multi-agent deployment with mesh/hierarchical topologies |
| **Deployment Agents** | 13 specialized agents (Terraform, GitHub, Security, CI/CD, etc.) |
| **MLE-STAR Workflow** | ML optimization workflows, auto-agent execution |
| **SSO/RBAC** | Role-based access (admin/operator/viewer/client), sessions |
| **Whitelabeling** | Custom branding per client (colors, logos, CSS) |
| **Brahma AI** | AI-powered service guidance with memory |
| **Backup/Restore** | R2 automated backups with one-click restore |

---
## Architecture: Swarm Orchestration & Control Plane

```mermaid
graph TD
    Client([Admin / Client / Telegram]) -->|API Request| CF[Cloudflare Pages - Flow Engine]
    CF -->|Orchestrate| Controller{Swarm Controller}
    
    subgraph "Swarm Intelligence - 13 Specialized Agents"
        Controller --> TF[Terraform Agent]
        Controller --> SEC[Security Agent]
        Controller --> OCI[OCI Cloud Agent]
        Controller --> GH[GitHub Agent]
        Controller --> CICD[CI/CD Agent]
        Controller --> MON[Monitoring Agent]
    end
    
    subgraph "Infrastructure Layer"
        TF --> Apply[Terraform Apply]
        OCI --> Prov[OCI Instance Provision]
        GH --> Sync[Repo Sync]
    end
    
    Apply --> Status[Infrastructure State]
    Prov --> Status
    Status --> CF
```

---

## 🚀 Deployment Guide (Enterprise)

To deploy the **Vishwakarma** control plane to Cloudflare Pages, use the following settings in your Cloudflare Dashboard:

### Dashboard Settings
| Setting | Value |
|---------|-------|
| **Project Name** | `vishwakarma` |
| **Framework Preset** | `None` |
| **Build Command** | `None` |
| **Build Output Directory** | `pages` |
| **Root Directory** | `/` |
| **Compatibility Date** | `2024-11-05` |
| **Compatibility Flags** | `nodejs_compat` |

### Required Environment Variables (Secrets)
> [!IMPORTANT]
> These must be configured in the Cloudflare Pages **Settings > Functions > Environment Variables** section.

#### Core Infrastructure (OCI)
| Secret | Purpose |
|---|---|
| `OCI_TENANCY_OCID` | Oracle Cloud tenancy ID |
| `OCI_USER_OCID` | API User OCID |
> These ensure the `nisha` orchestration engine can talk to Cloudflare and OCI to build resources.

| Secret Name | Purpose |
| :--- | :--- |
| `CLOUDFLARE_ACCOUNT_ID` | Your Cloudflare ID for R2 and DNS management |
| `CLOUDFLARE_API_TOKEN` | API token with DNS and Pages edit permissions |
| `TF_API_TOKEN` | (Optional) Terraform Cloud API token for remote state |
| `TAILSCALE_AUTH_KEY` | Key to auto-join new VMs to your mesh network |
| `OCI_PRIVATE_KEY` | The master OCI private key for provisioning |
| `OCI_FINGERPRINT` | OCI public key fingerprint |

#### 2. Cloudflare Dashboard Secrets (for Pages Functions)
> [!TIP]
> Configure these in **Settings > Functions > Variables and Secrets** to power the "Brahma AI" and Backend Logic.

| Secret Name | Purpose |
| :--- | :--- |
| `RESEND_API_KEY` | For automated "Provisioning Complete" emails |
| `GROQ_API_KEY` | Primary inference for "Brahma AI" (Llama 3.3 70B) |
| `PRIMARY_MODEL` | Fallback AI model (e.g., `@cf/meta/llama-3.1-8b-instruct`) |

#### 3. Optional: Backup & Recovery (R2)
| Secret | Purpose |
| :--- | :--- |
| `R2_BACKUP_BUCKET` | Destination bucket for automated OCI state backups |
| `R2_ACCESS_KEY_ID` | S3-compatible access key |
| `R2_SECRET_ACCESS_KEY` | S3-compatible secret key |


### Cloudflare Bindings (Hardware Logic)
> [!TIP]
> These bindings must be created in the **Settings > Functions > Bindings** section of your Cloudflare Pages dashboard.

| Type | Name | Purpose |
|---|---|---|
| **KV Namespace** | `RESOURCES` | Global session and SSO configuration storage |
| **KV Namespace** | `KV_AGENT_MEMORY` | Persistent long-term memory for Brahma AI |
| **Workers AI** | `AI` | Native Edge AI for embeddings and categorization |

---

## 🤖 Advanced Usage

```bash
# Local Development
npx wrangler pages dev pages

# Direct Deployment
npx wrangler pages deploy pages
```
─┘  │
│                          │                                 │
│  ┌───────────────────────▼───────────────────────────────┐  │
│  │              MLE-STAR Workflow Engine                  │  │
│  │  Auto-Agent │ Search & Refinement │ Workflows         │  │
│  └───────────────────────────────────────────────────────┘  │
│                          │                                 │
│  ┌───────────────────────▼───────────────────────────────┐  │
│  │              RBAC & Whitelabel System                  │  │
│  │  Roles: admin/operator/viewer/client                  │  │
│  │  SSO: Google, OIDC │ Custom branding per client       │  │
│  └───────────────────────────────────────────────────────┘  │
└─────────────────────────────────────────────────────────────┘
```

---

## 🚀 Quick Start

```bash
# Deploy Control Plane
cd services/vishwakarma
npx wrangler pages deploy pages

# Configure environment variables (see below)
```

---

## 🤖 Deployment Agents (13 Specialized Agents)

| Agent | Icon | Capabilities |
|-------|------|--------------|
| terraform | 🏗️ | provision, destroy, plan, apply |
| github | 🐙 | pr, commit, release, workflow |
| security | 🔒 | scan, audit, compliance, vulnerability |
| cicd | 🔄 | build, test, deploy, rollback |
| database | 🗄️ | migration, backup, restore |
| monitoring | 📊 | metrics, alerts, dashboard |
| docker | 🐳 | build, run, compose, registry |
| kubernetes | ☸️ | deploy, service, ingress, helm |
| backup | 💾 | backup, restore, schedule, retention |
| network | 🌐 | dns, firewall, vpn, proxy |
| ssl | 🔐 | cert, tls, https, renewal |
| dns | 📡 | records, zones, cdn, ddns |
| oci | ☁️ | compute, storage, network, identity |

---

## 🐝 Swarm Orchestration

### Get Swarm Status

```bash
curl https://vishwakarma.pages.dev/api/swarm/status
```

### Execute Single Task

```bash
curl -X POST https://vishwakarma.pages.dev/api/swarm/execute \
  -H "Content-Type: application/json" \
  -d '{
    "task": {
      "type": "infrastructure",
      "action": "provision",
      "workspace": "production"
    },
    "options": {
      "parallel": false,
      "topology": "hierarchical"
    }
  }'
```

### Execute Multi-Agent Workflow

```bash
curl -X POST https://vishwakarma.pages.dev/api/swarm/workflow \
  -H "Content-Type: application/json" \
  -d '{
    "workflow": {
      "steps": [
        {"name": "terraform-plan", "agents": ["terraform"]},
        {"name": "security-scan", "agents": ["security"]},
        {"name": "deploy", "agents": ["cicd", "monitoring"]}
      ],
      "parallel": false
    }
  }'
```

---

## ⚡ MLE-STAR Workflow Automation

### Run ML Optimization

```bash
curl -X POST https://vishwakarma.pages.dev/api/mle-star/run \
  -H "Content-Type: application/json" \
  -d '{
    "config": {
      "dataset": "training_data.csv",
      "target": "accuracy",
      "features": ["cpu", "memory", "disk"]
    },
    "options": {
      "maxIterations": 10,
      "useLLM": true,
      "outputFormat": "stream-json"
    }
  }'
```

### Run Auto-Agent

```bash
curl -X POST https://vishwakarma.pages.dev/api/auto-agent/run \
  -H "Content-Type: application/json" \
  -d '{
    "complexity": "enterprise",
    "options": {
      "timeout": 300000
    }
  }'
```

### Run Workflow Automation

```bash
curl -X POST https://vishwakarma.pages.dev/api/workflow/run \
  -H "Content-Type: application/json" \
  -d '{
    "workflow": {
      "steps": [
        {
          "name": "check-resources",
          "agent": "terraform",
          "action": "plan"
        },
        {
          "name": "security-audit",
          "agent": "security",
          "action": "scan"
        }
      ],
      "parallel": false
    },
    "options": {
      "failFast": true
    }
  }'
```

---

## 🔐 RBAC (Role-Based Access Control)

### List All Roles

```bash
curl https://vishwakarma.pages.dev/api/rbac/roles
```

### Check Permission

```bash
curl -X POST https://vishwakarma.pages.dev/api/rbac/check \
  -H "Content-Type: application/json" \
  -d '{
    "role": "operator",
    "permission": "provision"
  }'
```

### Create Session

```bash
curl -X POST https://vishwakarma.pages.dev/api/auth/session \
  -H "Content-Type: application/json" \
  -d '{
    "userId": "user@example.com",
    "role": "client",
    "expiresIn": 86400
  }'
```

### Revoke Session

```bash
curl -X DELETE https://vishwakarma.pages.dev/api/auth/session \
  -H "Content-Type: application/json" \
  -d '{"token": "xxx"}'
```

### Setup SSO

```bash
curl -X POST https://vishwakarma.pages.dev/api/sso/setup \
  -H "Content-Type: application/json" \
  -d '{
    "provider": "google",
    "clientId": "xxx",
    "clientSecret": "xxx",
    "authorizedDomains": ["example.com"],
    "roleMapping": {"example.com": "client"}
  }'
```

---

## 🎨 Whitelabeling

### Get Default Theme

```bash
curl https://vishwakarma.pages.dev/api/whitelabel/config
```

### Get Client Theme

```bash
curl https://vishwakarma.pages.dev/api/whitelabel/client/client123
```

### Set Client Theme

```bash
curl -X POST https://vishwakarma.pages.dev/api/whitelabel/client/client123 \
  -H "Content-Type: application/json" \
  -d '{
    "primaryColor": "#ff6b35",
    "secondaryColor": "#1a1a2e",
    "accentColor": "#00d4ff",
    "companyName": "Acme Cloud",
    "supportEmail": "support@acme.com",
    "logoUrl": "https://acme.com/logo.png",
    "customCSS": ".btn-primary { border-radius: 12px; }"
  }'
```

---

## 📂 Available Services

### Server-Based (Requires Oracle VM)
| Service | Description |
|---|---|
| Nextcloud | Private file sync & collaboration |
| Pi-hole | Network-wide ad blocker |
| Vaultwarden | Self-hosted password manager |
| n8n | Workflow automation |
| Uptime Kuma | Service monitoring |

### Serverless (No VM Required)
| Service | Description |
|---|---|
| NextDNS | Ad blocking via DNS |
| Cloudflare Zero Trust | Free DNS ad blocking + security |
| Tailscale | Secure VPN remote access |
| Bitwarden | Hosted password manager |
| UptimeRobot | External monitoring |

---

## 🤖 AI Features

- **Brahma Assistant**: AI-powered guidance for service selection
- **Agent Memory**: Remembers user preferences across conversations
- **Personalized Help**: Context-aware responses based on past interactions
- **Multi-Agent Orchestration**: Swarm-based deployment automation

---

## ⚙️ CI/CD Setup (GitHub Actions)

Since **Vishwakarma** manages your infrastructure, it requires several GitHub Secrets to be configured in your repository settings (**Settings > Secrets and variables > Actions**).

### Required GitHub Secrets
> [!IMPORTANT]
> These are required for the `provision-client.yml` and `destroy-client.yml` workflows to function correctly.

| Secret | Purpose |
|---|---|
| `OCI_TENANCY_OCID` | Oracle Cloud Infrastructure Tenancy OCID |
| `OCI_USER_OCID` | IAM User OCID with provisioning permissions |
| `OCI_FINGERPRINT` | API Key Fingerprint |
| `OCI_PRIVATE_KEY` | API Private Key (PEM format) |
| `TF_API_TOKEN` | Terraform Cloud API token for state management |
| `CLOUDFLARE_API_KEY` | Global API Key for deployment cleanup |
| `CLOUDFLARE_ACCOUNT_ID` | Your Cloudflare Account ID |

---

## 🚀 Runtime Configuration (Cloudflare Pages)

To deploy the **Vishwakarma** control plane, use the following settings in your Cloudflare Dashboard:

### Dashboard Settings
| Setting | Value |
|---------|-------|
| **Build Command** | `None` |
| **Output Directory** | `pages` |
| **Compatibility Flags** | `nodejs_compat` |

### Required Environment Variables
> [!WARNING]
> These must be configured in the Cloudflare Pages **Settings > Functions > Environment Variables** section.

#### Infrastructure & Provisioning
| Variable | Purpose |
|---|---|
| `GH_TOKEN` | GitHub PAT for triggering workflows |
| `OCI_TENANCY_OCID` | (Shared with Actions) |
| `OCI_USER_OCID` | (Shared with Actions) |
| `OCI_PRIVATE_KEY` | (Shared with Actions) |

#### AI & Search (Brahma)
| Variable | Purpose |
|---|---|
| `GROQ_API_KEY` | Primary LLM engine |
| `REPLICATE_API_TOKEN` | Supplemental ML models |
| `GOOGLE_API_KEY` | Gemini and Search integration |

---

## 🔌 API Endpoints

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/health` | GET | Health status |
| `/api/swarm/status` | GET | Swarm status |
| `/api/swarm/execute` | POST | Execute task |
| `/api/swarm/workflow` | POST | Multi-agent workflow |
| `/api/agents` | GET | List agents |
| `/api/agents/:id` | GET | Get agent details |
| `/api/mle-star/run` | POST | ML workflow |
| `/api/auto-agent/run` | POST | Auto-agent |
| `/api/workflow/run` | POST | Workflow automation |
| `/api/rbac/roles` | GET | List roles |
| `/api/rbac/check` | POST | Check permission |
| `/api/auth/session` | POST | Create session |
| `/api/auth/session` | DELETE | Revoke session |
| `/api/sso/setup` | POST | Setup SSO |
| `/api/whitelabel/config` | GET | Default theme |
| `/api/whitelabel/client/:id` | GET | Client theme |
| `/api/whitelabel/client/:id` | POST | Set theme |
| `/api/helper` | POST | Brahma AI chat |
| `/api/agi/preferences` | POST | Save preferences |
| `/api/agi/memory` | GET | Get memory |
| `/api/backups/:clientId` | GET | List backups |
| `/api/restore/:clientId` | POST | Restore backup |

---

## 🚢 Deployment

### Deploy Control Plane
```bash
cd services/vishwakarma
npx wrangler pages deploy pages
```

### Infrastructure (via GitHub Actions)
Automatically triggered when client submits provisioning form.

---

*Vishwakarma — Nisha Platform*
