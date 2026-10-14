#!/bin/bash
# vishwakarma (Docker host) bootstrap — shared by services/docker-gcp and
# services/docker-oci, in the same shape as the bare-VM bootstrap: a systemd
# unit answering http://<ip>:8080/healthz. One deliverable comes before it —
# Docker Engine and Compose — so a 200 on /healthz means the machine is ready
# to run containers, not merely that the OS booted.
# Idempotent — safe to re-run. Runs as root via cloud-init startup-script.
set -euo pipefail

HEALTHZ_PORT="${HEALTHZ_PORT:-8080}"
HEALTHZ_DIR=/srv/vishwakarma/healthz
HEALTHZ_SERVICE=vishwakarma-healthz

log() { echo -e "\e[36m→ $1\e[0m"; }
ok()  { echo -e "\e[32m✓ $1\e[0m"; }

[ "$(id -u)" -eq 0 ] || { echo "run as root"; exit 1; }

# Docker's own apt repo rather than Ubuntu's docker.io: docker-ce and
# docker-compose-plugin are the package names the handover copy refers to, and
# Compose is the half customers actually use.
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

# The Docker API is deliberately never bound to a TCP port: an unauthenticated
# Docker socket is root for anyone who can reach it, and this box has a public
# IP. The route in is SSH, which needs no port beyond 22 — both checks below
# fail the install loudly rather than handing over a box that cannot run
# containers.
docker info >/dev/null
docker compose version >/dev/null
ok "docker ready (engine + compose; reach it over SSH only)"

# python3 ships on the Ubuntu images we offer; http.server is the lightest
# thing that serves a 200 for /healthz. A plain file answers generated pages
# and keeps certificates, TLS and app code out of the image entirely.
mkdir -p "$HEALTHZ_DIR"
printf 'ok\n' > "$HEALTHZ_DIR/healthz"

cat > "/etc/systemd/system/${HEALTHZ_SERVICE}.service" <<UNIT
[Unit]
Description=vishwakarma — Docker host readiness responder
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/usr/bin/python3 -m http.server ${HEALTHZ_PORT} --bind 0.0.0.0 --directory ${HEALTHZ_DIR}
Restart=on-failure
RestartSec=5
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable -q "${HEALTHZ_SERVICE}"
systemctl restart "${HEALTHZ_SERVICE}"

# Readiness loop: the healthz file is static, so a 200 on the unit's port is
# the whole story — the server is up, bound, and the firewall the customer
# owns (security list on OCI, tag rule on GCP) is outside this script.
for i in $(seq 1 30); do
  if curl -fs "http://127.0.0.1:${HEALTHZ_PORT}/healthz" >/dev/null 2>&1; then
    ok "readiness on 127.0.0.1:${HEALTHZ_PORT}/healthz"
    exit 0
  fi
  sleep 1
done
echo -e "\e[31m✗ healthz did not come up — journalctl -u ${HEALTHZ_SERVICE} -e\e[0m" >&2
exit 1
