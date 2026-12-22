#!/usr/bin/env bash
# Runs ON the Lightsail instance, in /opt/sepia. Pulls the images for one release and restarts what changed.
#   ./deploy.sh <image-tag>      deploy (the GitHub Action passes the commit SHA)
#   ./deploy.sh <older-sha>      roll back to an earlier release
#   ./deploy.sh                  re-deploy the tag already in release.env
# Registry login, if the images are private, happens before this (the Action pipes a token to `docker login`).
#
# If the new release does not come up healthy, the release that was running is started again and this script exits
# with an error (so the GitHub job fails and the owner is emailed). The database is not rolled back: a migration the
# new release ran stays, which is fine for the usual case of a migration that only adds things.
set -euo pipefail
cd "$(dirname "$0")"

[ -f .env ] || { echo "missing /opt/sepia/.env (copy deploy/production.env.example and fill it)" >&2; exit 1; }
[ -f docker-compose.prod.yml ] || { echo "missing docker-compose.prod.yml" >&2; exit 1; }

previous=""
[ -f release.env ] && previous="$(cat release.env)"
if [ $# -ge 1 ]; then
  printf 'IMAGE_TAG=%s\n' "$1" > release.env
fi
[ -f release.env ] || printf 'IMAGE_TAG=latest\n' > release.env

compose() { docker compose --env-file .env --env-file release.env -f docker-compose.prod.yml "$@"; }
up() { compose up -d --remove-orphans --wait --wait-timeout 180; }

echo "deploy: $(cat release.env)"
# A setting the compose file requires but .env lacks stops here, before anything running is touched.
if ! compose pull --quiet; then
  [ -n "$previous" ] && printf '%s\n' "$previous" > release.env
  echo "deploy: FAILED before anything was restarted (missing setting in .env, or the images could not be pulled)" >&2
  exit 1
fi
if ! up; then
  compose ps
  compose logs --tail 80 api
  if [ -n "$previous" ] && [ "$previous" != "$(cat release.env)" ]; then
    echo "deploy: FAILED. Going back to ${previous}" >&2
    printf '%s\n' "$previous" > release.env
    up || echo "deploy: the previous release did not come up either. The service is DOWN." >&2
  fi
  exit 1
fi
compose ps

# Every release pulls four images tagged with its commit, and a tagged image is never "dangling", so a plain prune
# would keep them all until the disk (which also holds the database) is full. Remove every image no container uses
# that is older than three days: the running release stays, and so do the last days' releases for a quick rollback.
docker image prune --all --force --filter "until=72h" >/dev/null
df -h / | awk 'NR == 2 { print "deploy: disk " $5 " used" }'
echo "deploy: done"
