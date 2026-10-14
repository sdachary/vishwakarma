#!/bin/bash
# vishwakarma (Uptime Monitor) bootstrap — shared by services/uptime-gcp and
# services/uptime-oci, in the same shape as the n8n bootstrap: Uptime Kuma in
# Docker bound to loopback only, then the customer's Cloudflare tunnel is
# attached. No port is opened on the machine; Telegram alerts are configured
# by the customer inside Kuma after handover (no token ever passes through us).
# Idempotent — safe to re-run. Runs as root via cloud-init startup-script.
set -euo pipefail

ENV_SRC="${ENV_SRC:-/tmp/.env.provision}"
KUMA_DIR=/var/lib/uptime-kuma

log() { echo -e "\e[36m→ $1\e[0m"; }
ok()  { echo -e "\e[32m✓ $1\e[0m"; }

[ "$(id -u)" -eq 0 ] || { echo "run as root"; exit 1; }
[ -f "$ENV_SRC" ] || { echo "missing $ENV_SRC — the engine did not write an env file"; exit 1; }

set -a; . "$ENV_SRC"; set +a
: "${TUNNEL_TOKEN:?missing from env}"

export DEBIAN_FRONTEND=noninteractive

log "installing Docker Engine"
install -m 0755 -d /etc/apt/keyrings
curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
chmod a+r /etc/apt/keyrings/docker.asc
. /etc/os-release
echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" > /etc/sources.list.d/docker.list
apt-get update -q
DEBIAN_FRONTEND=noninteractive apt-get install -y -q \
  docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
systemctl enable -q docker
systemctl restart docker
docker info >/dev/null
docker compose version >/dev/null
ok "docker ready (engine + compose)"

mkdir -p "$KUMA_DIR"
cd "$KUMA_DIR"

if [ ! -f docker-compose.yml ]; then
  cat > docker-compose.yml <<'EOF'
services:
  uptime-kuma:
    # Major tag, not latest: v1 is the line every alert integration (Telegram
    # included) is written against; the container only re-pulls on rewrite.
    image: louislam/uptime-kuma:1
    container_name: uptime-kuma
    restart: unless-stopped
    ports:
      - "127.0.0.1:3001:3001"
    volumes:
      - ./data:/app/data
EOF
fi

log "start uptime-kuma + wait for / (local — the tunnel is verified from outside)"
docker compose up -d
for i in $(seq 1 30); do
  curl -fs http://127.0.0.1:3001/ >/dev/null 2>&1 && break
  sleep 2
done
if curl -fs http://127.0.0.1:3001/ >/dev/null 2>&1; then
  ok "uptime-kuma answering on 127.0.0.1:3001/"
else
  echo -e "\e[31m✗ uptime-kuma did not come up — docker logs uptime-kuma\e[0m" >&2
  exit 1
fi

log "cloudflared tunnel attach"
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
  sleep 1
done
if systemctl is-active --quiet cloudflared; then
  ok "cloudflared attached"
else
  echo -e "\e[31m✗ cloudflared did not start — check: journalctl -u cloudflared -e\e[0m" >&2
  exit 1
fi

ok "uptime monitor live — open your tunnel hostname, finish setup, then add Telegram: Kuma → Settings → Notifications → Telegram"
