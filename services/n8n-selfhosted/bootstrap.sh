#!/bin/bash
# indra (n8n) bootstrap for a GCP e2-micro Always Free VM.
# Idempotent — safe to re-run. Run as root:  sudo bash gcp-micro-setup.sh
# Reads /tmp/.env.gcp (chmod 600, generated locally from .env.render).
set -euo pipefail

N8N_VERSION=1.111.0
N8N_USER=n8n
N8N_DIR=/var/lib/n8n
ENV_SRC="${ENV_SRC:-/tmp/.env.gcp}"
ENV_FILE=/etc/indra/n8n.env

log() { echo -e "\e[36m→ $1\e[0m"; }
ok()  { echo -e "\e[32m✓ $1\e[0m"; }

[ "$(id -u)" -eq 0 ] || { echo "run as root (sudo bash gcp-micro-setup.sh)"; exit 1; }
[ -f "$ENV_SRC" ] || { echo "missing $ENV_SRC — scp .env.gcp to /tmp first"; exit 1; }

export DEBIAN_FRONTEND=noninteractive

log "system packages"
apt-get update -qq
# Lazy host pick: only the daemonized service (n8n native, no container so the
# whole 1GB belongs to n8n instead of half going to dockerd).
command -v node >/dev/null || { curl -fsSL https://deb.nodesource.com/setup_24.x | bash -; apt-get install -y nodejs; }
apt-get install -y sqlite3 git curl >/dev/null
ok "node $(node -v) / npm $(npm -v)"

if ! command -v n8n >/dev/null; then
  log "install n8n@${N8N_VERSION} (global — pinned, matches Dockerfile)"
  npm install -g "n8n@${N8N_VERSION}"
fi
ok "n8n $(command -v n8n)"

log "system user + dirs"
id -u "$N8N_USER" >/dev/null 2>&1 || useradd -r -m -d "$N8N_DIR" -s /usr/sbin/nologin "$N8N_USER"
mkdir -p "$N8N_DIR" "$N8N_DIR/backups" /etc/indra
chown -R "$N8N_USER:$N8N_USER" "$N8N_DIR"

log "render env → $ENV_FILE (WEBHOOK_URL ← public IP)"
# GCP metadata first (free, authoritative, no egress); ifconfig.me fallback for bare metal
IP="${INSTALL_PUBLIC_IP:-$(curl -sf -H 'Metadata-Flavor: Google' --max-time 2 \
  http://metadata.google.internal/computeMetadata/v1/instance/network-interfaces/0/access-configs/0/external-ip \
  || curl -s4 --max-time 8 ifconfig.me)}"
sed -e "s|^WEBHOOK_URL=[^#]*$|WEBHOOK_URL=http://${IP}:5678|" "$ENV_SRC" > "$ENV_FILE"
grep -q '^N8N_USER_FOLDER=' "$ENV_FILE" || echo "N8N_USER_FOLDER=$N8N_DIR" >> "$ENV_FILE"
grep -q '^N8N_DATABASE_TYPE=' "$ENV_FILE" || echo "N8N_DATABASE_TYPE=sqlite" >> "$ENV_FILE"
chmod 600 "$ENV_FILE"

N8N_BIN=$(command -v n8n)
log "systemd unit (MemoryMax 768M → 1GB box keeps OS + postgres headroom)"
cat > /etc/systemd/system/n8n.service <<UNIT
[Unit]
Description=indra — n8n ${N8N_VERSION} (GCP e2-micro Always Free)
After=network-online.target
Wants=network-online.target

[Service]
User=${N8N_USER}
Group=${N8N_USER}
EnvironmentFile=${ENV_FILE}
WorkingDirectory=${N8N_DIR}
ExecStart=${N8N_BIN} start
Restart=on-failure
RestartSec=5
# 1GB e2-micro: hard ceiling (env NODE_OPTIONS caps the heap at 384MB)
MemoryMax=768M
MemorySwapMax=0
NoNewPrivileges=true
ProtectSystem=full
ProtectHome=true
ReadWritePaths=${N8N_DIR} /tmp

[Install]
WantedBy=multi-user.target
UNIT

log "sqlite → backup.git branch n8n-db (exports live on branch n8n — never collide)"
cat > /usr/local/bin/indra-db-backup.sh <<'SH'
#!/bin/bash
# Hourly: push a consistent SQLite snapshot to sdachary/backup branch n8n-db.
# Branch is separate from n8n's own source-control exports (branch n8n).
set -euo pipefail
ENV=/etc/indra/n8n.env
[ -f "$ENV" ] || exit 0
set -a; . "$ENV"; set +a
DB="${N8N_USER_FOLDER:-/var/lib/n8n}/database.sqlite"
[ -f "$DB" ] || exit 0
REPO=/var/lib/n8n/.backup-repo
URL="https://x-access-token:${N8N_SOURCECONTROL_HTTPS_TOKEN}@github.com/sdachary/backup.git"
export GIT_TERMINAL_PROMPT=0
if [ ! -d "$REPO/.git" ]; then
  mkdir -p "$REPO"
  git -C "$REPO" init -q -b n8n-db
  git -C "$REPO" remote add origin "$URL"
  git -C "$REPO" pull -q origin n8n-db 2>/dev/null || true
fi
sqlite3 "$DB" -cmd ".timeout 15000" ".backup '$REPO/database.sqlite'"
git -C "$REPO" add -A
git -C "$REPO" -c user.name=indra -c user.email=n8n@indra commit -qm "n8n db $(date -u +%FT%TZ)" || true
git -C "$REPO" push -q -u origin n8n-db 2>/dev/null || git -C "$REPO" push -q origin n8n-db
SH
chmod 700 /usr/local/bin/indra-db-backup.sh
cat > /etc/cron.d/indra-db-backup <<CRON
# indra sqlite → backup.git n8n-db (n8n exports are self-synced on branch n8n)
15 * * * * root /usr/local/bin/indra-db-backup.sh >/dev/null 2>&1
CRON

log "start n8n + wait for /healthz"
systemctl daemon-reload
systemctl enable -q n8n
systemctl restart n8n
for i in $(seq 1 30); do
  curl -fs "http://127.0.0.1:5678/healthz" >/dev/null 2>&1 && break
  sleep 2
done

if curl -fs "http://127.0.0.1:5678/healthz" >/dev/null 2>&1; then
  ok "n8n healthy on http://${IP}:5678  (/healthz → OK)"
else
  echo -e "\e[31m✗ healthz not up — check: journalctl -u n8n -e\e[0m"
  exit 1
fi

echo
echo "──────────────────────────────────────────────────────"
echo "  indra is live:  http://${IP}:5678  (first-run setup)"
echo "  env:            ${ENV_FILE} (WEBHOOK_URL filled)"
echo "  db backup:      hourly → sdachary/backup, branch n8n-db"
echo "  exports:        n8n Source Control → backup.git, branch n8n"
echo "──────────────────────────────────────────────────────"
# ponytail: WEBHOOK_URL uses the ephemeral external IP — a stop/start changes
# it and breaks production webhooks. Upgrade path: static IP (~$3/mo, not free)
# or a Cloudflare tunnel against a real domain. Fine for interval/poll usage.