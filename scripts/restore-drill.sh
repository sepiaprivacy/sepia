#!/usr/bin/env bash
# Rehearse restoring a database backup on your own machine. Runs deploy/backup/restore-drill.sh (the same script the
# server runs) against the database in DATABASE_URL: it dumps it the way the nightly backup does, restores the dump
# into a new throwaway database next to it, compares every table and drops the throwaway database again. The
# database you point it at is only read.
#
#   DATABASE_URL=postgres://sepia:sepia@localhost:5432/sepia scripts/restore-drill.sh
#   scripts/restore-drill.sh            # DATABASE_URL from .env, else the local compose default above
#
# Uses pg_dump, pg_restore, psql (version 17) and openssl from your PATH. Without them it builds the backup image and
# runs the drill in a container (--docker forces this), which then reaches a database on this machine through
# host.docker.internal.
set -euo pipefail
cd "$(dirname "$0")/.."

use_docker=false
[ "${1:-}" = "--docker" ] && use_docker=true

if [ -z "${DATABASE_URL:-}" ] && [ -f .env ]; then
  DATABASE_URL="$(grep -E '^DATABASE_URL=' .env | tail -n1 | cut -d= -f2- || true)"
fi
url="${DATABASE_URL:-postgres://sepia:sepia@localhost:5432/sepia}"

# postgres://user:password@host:port/database -> PG* (the scripts take the connection the way the container does).
rest="${url#*://}"
creds="${rest%@*}"
hostpart="${rest##*@}"
export PGUSER="${creds%%:*}"
export PGPASSWORD="${creds#*:}"
hostport="${hostpart%%/*}"
export PGHOST="${hostport%%:*}"
export PGPORT="5432"
[ "$hostport" != "$PGHOST" ] && PGPORT="${hostport##*:}"
database="${hostpart#*/}"
export PGDATABASE="${database%%\?*}"

for tool in pg_dump pg_restore psql openssl; do
  command -v "$tool" >/dev/null 2>&1 || use_docker=true
done

if [ "$use_docker" = false ]; then
  exec deploy/backup/restore-drill.sh
fi

echo "restore-drill: running in the backup image"
docker build --quiet --tag sepia-backup:drill deploy/backup >/dev/null
case "$PGHOST" in localhost | 127.0.0.1 | ::1) PGHOST=host.docker.internal ;; esac
exec docker run --rm --add-host host.docker.internal:host-gateway \
  -e PGHOST -e PGPORT -e PGUSER -e PGPASSWORD -e PGDATABASE -e BACKUP_PASSPHRASE -e DRILL_STRICT \
  sepia-backup:drill drill
