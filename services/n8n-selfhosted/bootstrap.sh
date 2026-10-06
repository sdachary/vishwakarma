#!/bin/bash
# vishwakarma (n8n) bootstrap for any cloud VM (GCP, OCI). The memory ceiling is
# read from the machine at boot, so the same script serves every size we sell.
# Shared by services/n8n-selfhosted and services/n8n-oci — change once, both
# clouds get it. Idempotent — safe to re-run. Runs as root via cloud-init
# startup-script. Reads the env file the engine wrote to $ENV_SRC.
set -euo pipefail

N8N_VERSION=1.111.0
N8N_USER=n8n
N8N_DIR=/var/lib/n8n
ENV_SRC="${ENV_SRC:-/tmp/.env.provision}"
ENV_FILE=/etc/vishwakarma/n8n.env

log() { echo -e "\e[36m→ $1\e[0m"; }
ok()  { echo -e "\e[32m✓ $1\e[0m"; }

[ "$(id -u)" -eq 0 ] || { echo "run as root"; exit 1; }
[ -f "$ENV_SRC" ] || { echo "missing $ENV_SRC — the engine did not write an env file"; exit 1; }

# The env file is the single input: WEBHOOK_URL, the backup repo and the tunnel
# token all arrive from the manifest, none of them hardcoded here.
set -a; . "$ENV_SRC"; set +a
: "${N8N_SOURCECONTROL_HTTPS_TOKEN:?missing from env}"
: "${N8N_ENCRYPTION_KEY:?missing from env}"
: "${TUNNEL_TOKEN:?missing from env}"
: "${WEBHOOK_URL:?missing from env}"
: "${N8N_SOURCECONTROL_REPO:?missing from env}"
: "${N8N_SOURCECONTROL_BRANCH:=n8n}"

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
mkdir -p "$N8N_DIR" "$N8N_DIR/backups" /etc/vishwakarma
chown -R "$N8N_USER:$N8N_USER" "$N8N_DIR"

# WEBHOOK_URL is already the tunnel hostname — no public-IP discovery, no sed, and
# nothing that breaks when the cloud hands the machine a different address tomorrow.
log "install env → $ENV_FILE"
install -m 600 "$ENV_SRC" "$ENV_FILE"
grep -q '^N8N_USER_FOLDER=' "$ENV_FILE" || echo "N8N_USER_FOLDER=$N8N_DIR" >> "$ENV_FILE"
grep -q '^N8N_DATABASE_TYPE=' "$ENV_FILE" || echo "N8N_DATABASE_TYPE=sqlite" >> "$ENV_FILE"

N8N_BIN=$(command -v n8n)
# Cap the unit against the RAM this box actually has, not against the size one
# option happens to offer. A hardcoded 768M was tuned for the 1GB option, and
# a customer who paid for the 4GB option would have been throttled to a quarter of
# what they bought. 75% leaves the OS and its headroom alone, and on the 1GB option
# works out to the same 768M this always used.
MEM_TOTAL_KB=$(awk '/^MemTotal:/ {print $2; exit}' /proc/meminfo || true)
# Fall back to the 1GB figure rather than trusting a failed read: `set -e` would
# otherwise kill the whole bootstrap, and MemoryMax=0M would drop the ceiling
# entirely on a box that is not even 1GB.
MEM_MAX_M=$(( ${MEM_TOTAL_KB:-0} / 1024 * 3 / 4 ))
[ "$MEM_MAX_M" -ge 128 ] || MEM_MAX_M=768
log "systemd unit (MemoryMax ${MEM_MAX_M}M of $(( ${MEM_TOTAL_KB:-0} / 1024 ))M box)"
cat > /etc/systemd/system/n8n.service <<UNIT
[Unit]
Description=vishwakarma — n8n ${N8N_VERSION} (cloud VM)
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
    # Ceiling scaled to the box this was built on (see MEM_MAX_M above).
    MemoryMax=${MEM_MAX_M}M
    MemorySwapMax=0
NoNewPrivileges=true
ProtectSystem=full
ProtectHome=true
ReadWritePaths=${N8N_DIR} /tmp

[Install]
WantedBy=multi-user.target
UNIT

log "sqlite → backup repo branch n8n-db (exports live on ${N8N_SOURCECONTROL_BRANCH} — never collide)"
cat > /usr/local/bin/vishwakarma-db-backup.sh <<'SH'
#!/bin/bash
# Hourly: push a consistent SQLite snapshot to the CUSTOMER's backup repo, branch
# n8n-db. n8n's own source-control exports go to $N8N_SOURCECONTROL_BRANCH; this
# script deliberately never touches that branch.
set -euo pipefail
ENV=/etc/vishwakarma/n8n.env
[ -f "$ENV" ] || exit 0
set -a; . "$ENV"; set +a
DB="${N8N_USER_FOLDER:-/var/lib/n8n}/database.sqlite"
[ -f "$DB" ] || exit 0
REPO=/var/lib/n8n/.backup-repo
URL="https://x-access-token:${N8N_SOURCECONTROL_HTTPS_TOKEN}@${N8N_SOURCECONTROL_REPO}"
export GIT_TERMINAL_PROMPT=0
if [ ! -d "$REPO/.git" ]; then
  mkdir -p "$REPO"
  git -C "$REPO" init -q -b n8n-db
  git -C "$REPO" remote add origin "$URL"
  git -C "$REPO" pull -q origin n8n-db 2>/dev/null || true
fi
sqlite3 "$DB" -cmd ".timeout 15000" ".backup '$REPO/database.sqlite'"
git -C "$REPO" add -A
git -C "$REPO" -c user.name=vishwakarma -c user.email=n8n@localhost commit -qm "n8n db $(date -u +%FT%TZ)" || true
git -C "$REPO" push -q -u origin n8n-db 2>/dev/null || git -C "$REPO" push -q origin n8n-db
SH
chmod 700 /usr/local/bin/vishwakarma-db-backup.sh
cat > /etc/cron.d/vishwakarma-db-backup <<CRON
# vishwakarma sqlite → customer backup repo, branch n8n-db
15 * * * * root /usr/local/bin/vishwakarma-db-backup.sh >/dev/null 2>&1
CRON

log "start n8n + wait for /healthz (local — the tunnel is verified from outside)"
systemctl daemon-reload
systemctl enable -q n8n
systemctl restart n8n
for i in $(seq 1 30); do
  curl -fs "http://127.0.0.1:5678/healthz" >/dev/null 2>&1 && break
  sleep 2
done

if curl -fs "http://127.0.0.1:5678/healthz" >/dev/null 2>&1; then
  ok "n8n healthy on 127.0.0.1:5678"
else
  echo -e "\e[31m✗ healthz not up — check: journalctl -u n8n -e\e[0m"
  exit 1
fi

# n8n must answer before the tunnel points at it, or Cloudflare returns a 502 the
# customer sees as "your n8n is broken" rather than "it is still starting".
log "cloudflared tunnel → $WEBHOOK_URL"
if ! command -v cloudflared >/dev/null; then
  curl -fsSL https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64 \
    -o /usr/local/bin/cloudflared
  chmod +x /usr/local/bin/cloudflared
fi
cloudflared --version
if systemctl is-active --quiet cloudflared; then
  cloudflared service uninstall >/dev/null 2>&1 || true
fi
cloudflared --no-autoupdate service install "$TUNNEL_TOKEN"
systemctl enable -q cloudflared
systemctl restart cloudflared
for i in $(seq 1 15); do
  systemctl is-active --quiet cloudflared && sleep 2 && break
  sleep 2
done
if systemctl is-active --quiet cloudflared; then
  ok "tunnel connected (no inbound port is open on this machine)"
else
  echo -e "\e[31m✗ cloudflared did not start — check: journalctl -u cloudflared -e\e[0m"
  exit 1
fi

echo
echo "──────────────────────────────────────────────────────"
echo "  n8n is live:  $WEBHOOK_URL  (first-run setup)"
echo "  env:          $ENV_FILE (chmod 600)"
echo "  db backup:    hourly → $N8N_SOURCECONTROL_REPO, branch n8n-db"
echo "  exports:      n8n Source Control → branch $N8N_SOURCECONTROL_BRANCH"
echo "  ssh:          the only inbound path is your own key"
echo "──────────────────────────────────────────────────────"