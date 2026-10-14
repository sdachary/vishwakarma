#!/bin/bash
# vishwakarma (Vaultwarden) bootstrap — shared by services/vaultwarden-gcp and
# services/vaultwarden-oci, in the same shape as the n8n bootstrap: Docker runs
# the app bound to loopback only, then the customer's Cloudflare tunnel is
# attached. Nothing listens on the public interface — the tunnel hostname is
# the only way in, and no firewall or security list is touched.
#
# Signups start open so the customer can create the first account. The admin
# token that closes them again is generated on this machine into a root-only
# file: it never exists in this script, in the env file, or in our records.
# Idempotent — safe to re-run. Runs as root via cloud-init startup-script.
set -euo pipefail

ENV_SRC="${ENV_SRC:-/tmp/.env.provision}"
VAULT_DIR=/var/lib/vaultwarden

log() { echo -e "\e[36m→ $1\e[0m"; }
ok()  { echo -e "\e[32m✓ $1\e[0m"; }

[ "$(id -u)" -eq 0 ] || { echo "run as root"; exit 1; }
[ -f "$ENV_SRC" ] || { echo "missing $ENV_SRC — the engine did not write an env file"; exit 1; }

# The env file is the single input: DOMAIN (the https tunnel hostname) and the
# tunnel token arrive from the manifest, none of them hardcoded here.
set -a; . "$ENV_SRC"; set +a
: "${DOMAIN:?missing from env — the https tunnel hostname}"
: "${TUNNEL_TOKEN:?missing from env}"

export DEBIAN_FRONTEND=noninteractive

# Docker's own apt repo rather than Ubuntu's docker.io: docker-ce and
# docker-compose-plugin are the package names the handover copy refers to.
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

mkdir -p "$VAULT_DIR"
cd "$VAULT_DIR"

# The admin token is born here, readable only by root on this box: it is how
# the customer closes signups after creating their account, and we never hold
# a copy — the handover tells them the one SSH command that fetches it.
if [ ! -f admin_token ]; then
  openssl rand -base64 32 | tr -d '\n' > admin_token
  chmod 600 admin_token
fi
VAULT_ADMIN_TOKEN=$(cat admin_token)

if [ ! -f docker-compose.yml ]; then
  cat > docker-compose.yml <<EOF
services:
  vaultwarden:
    # latest, not a pin: a stale vault server is worse than an unpinned one —
    # the container only re-pulls when this file is rewritten.
    image: vaultwarden/server:latest
    container_name: vaultwarden
    restart: unless-stopped
    environment:
      DOMAIN: "${DOMAIN}"
      WEBSOCKET_ENABLED: "true"
      SIGNUPS_ALLOWED: "true"
      ADMIN_TOKEN: "${VAULT_ADMIN_TOKEN}"
    ports:
      - "127.0.0.1:80:80"
    volumes:
      - ./data:/data
EOF
fi

log "start vaultwarden + wait for /alive (local — the tunnel is verified from outside)"
docker compose up -d
for i in $(seq 1 30); do
  curl -fs http://127.0.0.1:80/alive >/dev/null 2>&1 && break
  sleep 2
done
if curl -fs http://127.0.0.1:80/alive >/dev/null 2>&1; then
  ok "vaultwarden answering on 127.0.0.1:80/alive"
else
  echo -e "\e[31m✗ vaultwarden did not come up — docker logs vaultwarden\e[0m" >&2
  exit 1
fi

log "cloudflared tunnel → ${DOMAIN}"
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
  ok "cloudflared attached — reachable at ${DOMAIN}"
else
  echo -e "\e[31m✗ cloudflared did not start — check: journalctl -u cloudflared -e\e[0m" >&2
  exit 1
fi

ok "vaultwarden live: ${DOMAIN} — create your account there, then close signups: sudo cat ${VAULT_DIR}/admin_token → open ${DOMAIN}/admin"
