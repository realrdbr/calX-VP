#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

# A single exec propagates database/provisioning failures to start-all.
# Credentials remain inside VP and go through the signed internal provisioner.
PROFILE="${1:-docker}"
case "$PROFILE" in
  docker|docker-proxy|full) COMPOSE_OPTIONS=(--profile full) ;;
  vp-only) COMPOSE_OPTIONS=(--profile vp-only) ;;
  *) echo "Nutzung: ./sync-ntfy-users.sh [docker|docker-proxy|full|vp-only]" >&2; exit 1 ;;
esac
docker compose "${COMPOSE_OPTIONS[@]}" exec -T vp node /app/dist/vp-main.mjs sync-users
