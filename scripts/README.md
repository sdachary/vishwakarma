# Platform Utility Scripts

This directory contains standalone utility scripts for platform maintenance, cleanup, and operational automation.

## 🛠️ Available Scripts

### 1. Cloudflare Cleanup (`cloudflare-cleanup.js`)

A Node.js script that prunes old Cloudflare Pages deployments to keep the project clean and within account limits.

- **Purpose**: Deletes older "preview" and "production" deployments for all projects in a Cloudflare account.
- **Rules**:
  - Keeps the last **6** production deployments.
  - Keeps the last **5** preview deployments.
- **Requirements**:
  - `CLOUDFLARE_ACCOUNT_ID`: Your Cloudflare Account ID.
  - `CLOUDFLARE_API_KEY`: A Cloudflare API Token with Pages/Edit permissions.
- **Usage**:
  ```bash
  export CLOUDFLARE_ACCOUNT_ID=your_id
  export CLOUDFLARE_API_KEY=your_key
  node scripts/cloudflare-cleanup.js
  ```

---

## 🚦 Automation

These scripts are typically executed via GitHub Actions or local maintenance tasks. Refer to `.github/workflows/` for automated triggers.
