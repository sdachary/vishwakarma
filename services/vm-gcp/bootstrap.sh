#!/bin/bash
# vishwakarma (bare VM) bootstrap — shared by services/vm-gcp and services/vm-oci.
# A bare VM installs exactly one thing: a systemd unit that answers
# http://<ip>:8080/healthz with 200, so the engine's readiness gate has
# something honest to probe ("the box responds") without installing any app.
# The machine is otherwise untouched — your SSH key lands via cloud metadata
# (GCP ssh-keys / OCI ssh_authorized_keys), not through this script.
# Idempotent — safe to re-run. Runs as root via cloud-init startup-script.
set -euo pipefail

HEALTHZ_PORT="${HEALTHZ_PORT:-8080}"
HEALTHZ_DIR=/srv/vishwakarma/healthz
HEALTHZ_SERVICE=vishwakarma-healthz

log() { echo -e "\e[36m→ $1\e[0m"; }
ok()  { echo -e "\e[32m✓ $1\e[0m"; }

[ "$(id -u)" -eq 0 ] || { echo "run as root"; exit 1; }

# python3 ships on the Ubuntu images we offer; http.server is the lightest
# thing that serves a 200 for /healthz. A plain file answers generated pages
# and keeps certificates, TLS and app code out of the image entirely.
mkdir -p "$HEALTHZ_DIR"
printf 'ok\n' > "$HEALTHZ_DIR/healthz"

cat > "/etc/systemd/system/${HEALTHZ_SERVICE}.service" <<UNIT
[Unit]
Description=vishwakarma — bare VM readiness responder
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