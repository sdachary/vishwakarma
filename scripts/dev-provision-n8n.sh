#!/bin/bash
# dev-provision-n8n.sh — stand up the n8n-selfhosted service on a GCP e2-micro
# (Always Free) from your laptop, without going through the cart. The cart does
# not exist yet; this is the path that lets the service be tested for real
# before the paid flow is built.
#
# Everything service-specific is read from the manifest, not repeated here:
# network tags, firewall name, port, machine type and the bootstrap artifact.
# A copy-pasted tag in this script is exactly how the dev path and the engine end
# up creating two different firewall rules.
#
# Usage (all optional; unset → interactive prompts):
#   ./scripts/dev-provision-n8n.sh [--project P] [--zone us-central1-a]
#                                 [--name N] [--gh-user sdachary] [--gh-token T]
#                                 [--ssh-key ~/.ssh/id_ed25519]
#                                 [--env-file F  (reuse an env file, skips prompts)]
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
SERVICE_ID=n8n-selfhosted
MANIFEST="$ROOT/services/$SERVICE_ID/service.json"
BOOTSTRAP="$ROOT/services/$SERVICE_ID/bootstrap.sh"
ENV_DEST=/tmp/.env.provision

# ─── manifest is the source of truth ──────────────────────────────────────────
read -r MACHINE_TYPE TAGS TAG0 IMAGE_PROJECT IMAGE_FAMILY DISK_GB PORT SSH_USER <<<"$(
  node -e '
    const p = require(process.argv[1]).provision;
    // projects/<project>/global/images/<family>/<name> — a wrong index here means
    // creating a VM from the wrong image in the wrong project, which is a real
    // money bug, so the shape is asserted rather than assumed.
    const img = p.image.split("/");
    if (img.length !== 6 || img[0] !== "projects" || img[2] !== "global"
        || img[3] !== "images") {
      console.error("unrecognised provision.image, expected " +
        "projects/<project>/global/images/<family>/<name>, got: " + p.image);
      process.exit(1);
    }
    console.log([p.machine_type, p.network_tags.join(","), p.network_tags[0],
      img[1], img[img.length - 1], p.disk_gb, p.http_port,
      p.ssh_user].join(" "));
  ' "$MANIFEST"
)"
FIREWALL="allow-$TAG0"
ALLOW="tcp:$PORT"

# ─── prompts ───────────────────────────────────────────────────────────────
ask() { local p="$1" v="$2" d="${3:-}"; read -rp "$p ${d:+[$d] }: " "$v"; eval "$v=\${$v:-$d}"; }
secret() { local p="$1" v="$2"; read -srp "$p: " "$v"; echo; }

# ─── args ──────────────────────────────────────────────────────────────────
ZONE=us-central1-a NAME=$SERVICE_ID SSH_KEY=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --project)   PROJECT="$2"; shift 2 ;;
    --zone)      ZONE="$2"; shift 2 ;;
    --name)      NAME="$2"; shift 2 ;;
    --gh-user)   GH_USER="$2"; shift 2 ;;
    --gh-token)  GH_TOKEN="$2"; shift 2 ;;
    --ssh-key)   SSH_KEY="$2"; shift 2 ;;
    --env-file)  ENV_FILE="$2"; shift 2 ;;
    *) echo "unknown arg: $1"; exit 1 ;;
  esac
done

# Default after arg parsing — the key is used by cat, scp and ssh below, so
# leaving it empty made a bare run die on `cat ".pub"`.
SSH_KEY="${SSH_KEY:-$HOME/.ssh/id_ed25519}"
if [ ! -f "${SSH_KEY}.pub" ]; then
  echo "No SSH key at ${SSH_KEY}.pub" >&2
  echo "  create one:  ssh-keygen -t ed25519 -f $SSH_KEY -N ''" >&2
  echo "  or reuse an existing one:  --ssh-key ~/.ssh/id_rsa" >&2
  exit 1
fi

echo "═ $SERVICE_ID on GCP $MACHINE_TYPE ($ZONE) ═"
HAS_GCLOUD=$(command -v gcloud || true)

# ─── cloud side ─────────────────────────────────────────────────────────────
if [ -n "$HAS_GCLOUD" ]; then
  PROJECT=${PROJECT:-$(gcloud config get-value project 2>/dev/null)}
  PUB=$(cat "${SSH_KEY}.pub")
  echo "→ creating VM '${NAME}' in ${ZONE} (${MACHINE_TYPE}, ${DISK_GB}GB) + firewall $ALLOW"
  gcloud compute instances create "$NAME" --zone="$ZONE" --machine-type="$MACHINE_TYPE" \
    --image-family="$IMAGE_FAMILY" --image-project="$IMAGE_PROJECT" \
    --boot-disk-size="$DISK_GB" --boot-disk-type=pd-standard \
    --tags="$TAGS" --metadata="ssh-keys=${SSH_ADMIN:-$SSH_USER}:${PUB}" --quiet
  gcloud compute firewall-rules create "$FIREWALL" --allow="$ALLOW" \
    --target-tags="$TAGS" --quiet 2>/dev/null || true
  echo "→ waiting for external IP"
  for i in $(seq 1 30); do
    IP=$(gcloud compute instances describe "$NAME" --zone="$ZONE" \
      --format='value(networkInterfaces[0].accessConfigs[0].natIP)' 2>/dev/null || true)
    [ -n "$IP" ] && break; sleep 2
  done
else
  # No local gcloud → emit the Cloud Shell block, then take the IP.
  PUB=$(cat "${SSH_KEY}.pub")
  echo
  echo "You don't have gcloud locally. In Google Cloud Console → activate Cloud Shell:"
  echo
  echo "─────────────────────────────────────────────────────────────────"
  echo "gcloud compute instances create $NAME \\"
  echo "  --zone=$ZONE --machine-type=$MACHINE_TYPE \\"
  echo "  --image-family=$IMAGE_FAMILY --image-project=$IMAGE_PROJECT \\"
  echo "  --boot-disk-size=$DISK_GB --boot-disk-type=pd-standard \\"
  echo "  --tags=$TAGS --metadata=\"ssh-keys=$SSH_USER:${PUB}\""
  echo "gcloud compute firewall-rules create $FIREWALL --allow=$ALLOW --target-tags=$TAGS"
  echo "gcloud compute instances describe $NAME --zone=$ZONE --format='value(networkInterfaces[0].accessConfigs[0].natIP)'"
  echo "─────────────────────────────────────────────────────────────────"
  echo
  [ -z "${IP:-}" ] && ask "External IP of the new VM" IP
fi

# ─── env file ───────────────────────────────────────────────────────────────
if [ -n "${ENV_FILE:-}" ]; then
  cp "$ENV_FILE" "$ENV_DEST"
else
  echo "→ building $(basename "$ENV_DEST")"
  ask "GitHub username" GH_USER
  secret "GitHub PAT (repo scope — pushes workflow exports to backup.git)" GH_TOKEN
  ENC=$(openssl rand -hex 16)
  cat > "$ENV_DEST" <<EOF
N8N_ENCRYPTION_KEY=$ENC
N8N_SOURCECONTROL_HTTPS_TOKEN=$GH_TOKEN
WEBHOOK_URL=
N8N_PORT=$PORT
PORT=$PORT
N8N_VERSION_NOTIFICATIONS_ENABLED=true
EXECUTIONS_DATA_PRUNE=true
EXECUTIONS_DATA_MAX_AGE=168
NODE_OPTIONS=--max-old-space-size=384
N8N_SOURCECONTROL_ENABLED=true
N8N_SOURCECONTROL_REPO_URL=https://github.com/${GH_USER}/backup.git
N8N_SOURCECONTROL_HTTPS_USER=$GH_USER
N8N_SOURCECONTROL_BRANCH=n8n
N8N_SOURCECONTROL_PULL_ON_STARTUP=true
EOF
  echo "→ NOTE: this assumes you have a 'backup' repo (branch n8n) OR edit"
  echo "  \$N8N_SOURCECONTROL_REPO_URL afterwards in /etc/indra/n8n.env on the VM"
fi
sed -i "s|^WEBHOOK_URL=[^#]*$|WEBHOOK_URL=http://${IP}:${PORT}|" "$ENV_DEST"
chmod 600 "$ENV_DEST"

# ─── ship + bootstrap ───────────────────────────────────────────────────────
echo "→ shipping env + bootstrap to the VM"
scp -q -i "$SSH_KEY" -o StrictHostKeyChecking=accept-new \
  "$ENV_DEST" "$BOOTSTRAP" "${SSH_USER}@${IP}:/tmp/"
# The engine exports ENV_SRC before running the artifact; do the same here, or
# the bootstrap falls back to its own default path and finds no env.
ssh -q -i "$SSH_KEY" "${SSH_USER}@${IP}" \
  "sudo ENV_SRC=$ENV_DEST bash /tmp/$(basename "$BOOTSTRAP")"

echo
echo "Done. Dashboard:  http://${IP}:${PORT}   (first-run admin setup)"
echo "Workflow exports → your backup.git branch n8n; DB snapshots → n8n-db (hourly)."
# ponytail: WEBHOOK_URL uses an ephemeral external IP — stop/start flips it.
# Free upgrade: Cloudflare tunnel to a real domain. Static IP is ~$3/mo.
