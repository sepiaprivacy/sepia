#!/usr/bin/env bash
# Runs ON the Lightsail instance, in /opt/brokerhub. Pulls the images for one release and restarts what changed.
#   ./deploy.sh <image-tag>      deploy (the GitHub Action passes the commit SHA)
#   ./deploy.sh <older-sha>      roll back to an earlier release
#   ./deploy.sh                  re-deploy the tag already in release.env
# Registry login, if the images are private, happens before this (the Action pipes a token to `docker login`).
set -euo pipefail
cd "$(dirname "$0")"

[ -f .env ] || { echo "missing /opt/brokerhub/.env (copy deploy/production.env.example and fill it)" >&2; exit 1; }
[ -f docker-compose.prod.yml ] || { echo "missing docker-compose.prod.yml" >&2; exit 1; }

if [ $# -ge 1 ]; then
  printf 'IMAGE_TAG=%s\n' "$1" > release.env
fi
[ -f release.env ] || printf 'IMAGE_TAG=latest\n' > release.env

compose() { docker compose --env-file .env --env-file release.env -f docker-compose.prod.yml "$@"; }

echo "deploy: $(cat release.env)"
compose pull --quiet
compose up -d --remove-orphans --wait --wait-timeout 180 || {
  compose ps
  compose logs --tail 80 api
  exit 1
}
compose ps
docker image prune -f --filter "until=168h" >/dev/null
echo "deploy: done"
