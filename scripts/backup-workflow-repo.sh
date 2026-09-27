#!/bin/bash
# Archive a client's n8n workflow backup repo into dev-backup/<client>/<date>/.
# Safety net on top of the clients' own private backup repos.
set -euo pipefail

if [ $# -ne 2 ]; then
  echo "Usage: $0 <client-name> <backup-repo-https-url>" >&2
  echo "Example: $0 acme https://github.com/acme/acme-workflows.git" >&2
  exit 1
fi

CLIENT="$1"
REPO="$2"
DEST="dev-backup/$CLIENT/$(date +%Y-%m-%d)"

mkdir -p "$DEST"
if [ -d "$DEST/.git" ]; then
  git -C "$DEST" pull --ff-only -q
else
  git clone -q --depth 1 "$REPO" "$DEST"
fi

echo "Archived $(date +%Y-%m-%d) -> $DEST"
ls -1 "$DEST" | sed 's/^/  /'