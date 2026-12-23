#!/bin/sh
# shellcheck shell=busybox
# Rehearse a restore, end to end, without touching the data: dump the database named by PG* exactly as the nightly
# job does (backup.sh, encrypted), restore that dump into a new throwaway database on the same server (restore.sh),
# compare every table, check that a wrong passphrase cannot read the dump, then drop the throwaway database.
#
#   On the server:   docker compose --env-file .env --env-file release.env -f docker-compose.prod.yml run --rm backup drill
#   On a laptop:     scripts/restore-drill.sh            (against DATABASE_URL; see that script)
#
#   PGHOST, PGUSER, PGPASSWORD, PGDATABASE   the database to rehearse with (read only; the user must be able to
#                                            create a database)
#   BACKUP_PASSPHRASE                        the real one when set, so the drill proves that passphrase works
#   DRILL_STRICT=0                           on a busy database: accept row counts that moved while the drill ran
#                                            (the same tables must still be there, and none may come back empty)
# Needs room for one dump and one more copy of the database while it runs. Exit code 0 means the backup restores.
set -eu
set -o pipefail

: "${PGDATABASE:?PGDATABASE is not set}"
here="$(cd "$(dirname "$0")" && pwd)"
work="$(mktemp -d)"
drill_db="sepia_restore_drill_$(date -u +%Y%m%d%H%M%S)_$$"
started="$(date +%s)"

admin() { psql -qAt -v ON_ERROR_STOP=1 -d "$PGDATABASE" -c "$1"; }
cleanup() {
  admin "drop database if exists \"${drill_db}\" with (force)" >/dev/null 2>&1 || true
  admin "drop database if exists \"${drill_db}_x\" with (force)" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

# Every table outside the system schemas and the job queue (its rows change every second), with its row count.
counts() {
  psql -qAt -v ON_ERROR_STOP=1 -d "$1" -c "select format('%I.%I', schemaname, tablename) from pg_tables where schemaname not in ('pg_catalog', 'information_schema', 'pgboss') order by 1" \
    | while IFS= read -r table; do
        printf '%s %s\n' "$table" "$(psql -qAt -v ON_ERROR_STOP=1 -d "$1" -c "select count(*) from ${table}")"
      done
}

if [ -z "${BACKUP_PASSPHRASE:-}" ]; then
  BACKUP_PASSPHRASE="$(openssl rand -hex 24)"
  echo "drill: BACKUP_PASSPHRASE is not set, using a random one for this run"
fi
export BACKUP_PASSPHRASE

echo "drill: 1/5 dump ${PGDATABASE} as the nightly job does"
counts "$PGDATABASE" > "$work/before"
BACKUP_S3_URI="file://$work/out" BACKUP_HEARTBEAT=off "$here/backup.sh" >/dev/null
dump="$(ls "$work"/out/*.dump.enc)"
# A plain pg_dump file starts with the letters PGDMP. An encrypted one must not.
magic="$(head -c 5 "$dump" | tr -cd '[:upper:]')"
if [ "$magic" = "PGDMP" ]; then
  echo "drill: FAILED: the dump is not encrypted" >&2
  exit 1
fi

echo "drill: 2/5 restore into ${drill_db}"
admin "create database \"${drill_db}\""
PGDATABASE="$drill_db" "$here/restore.sh" "$dump" >/dev/null

echo "drill: 3/5 compare tables"
counts "$drill_db" > "$work/after"
cut -d' ' -f1 "$work/before" > "$work/tables.before"
cut -d' ' -f1 "$work/after" > "$work/tables.after"
if ! cmp -s "$work/tables.before" "$work/tables.after"; then
  echo "drill: FAILED: the restored database does not have the same tables" >&2
  diff "$work/tables.before" "$work/tables.after" >&2 || true
  exit 1
fi
if ! cmp -s "$work/before" "$work/after"; then
  if [ "${DRILL_STRICT:-1}" != "0" ]; then
    echo "drill: FAILED: row counts differ (source, then restored). On a database in use, run with DRILL_STRICT=0." >&2
    diff "$work/before" "$work/after" >&2 || true
    exit 1
  fi
  # Not strict: rows may have been written while the drill ran, but a table with rows must not come back empty.
  # (Both lists name the same tables in the same order, so the lines pair up.)
  if paste -d' ' "$work/before" "$work/after" | awk '$2 > 0 && $4 == 0 { bad = 1; print "drill: FAILED: " $1 " came back empty" > "/dev/stderr" } END { exit bad }'; then
    echo "drill: row counts moved while the drill ran (accepted, DRILL_STRICT=0)"
  else
    exit 1
  fi
fi

echo "drill: 4/5 a wrong passphrase must not read the dump"
admin "create database \"${drill_db}_x\""
if BACKUP_PASSPHRASE="not-the-passphrase" PGDATABASE="${drill_db}_x" "$here/restore.sh" "$dump" >/dev/null 2>&1; then
  echo "drill: FAILED: the dump restored with a wrong passphrase" >&2
  exit 1
fi

echo "drill: 5/5 drop ${drill_db}"
tables="$(wc -l < "$work/after" | tr -d ' ')"
rows="$(awk '{ n += $2 } END { print n + 0 }' "$work/after")"
size="$(wc -c < "$dump" | tr -d ' ')"
echo "drill: PASSED. ${tables} tables and ${rows} rows restored from a ${size}-byte encrypted dump in $(( $(date +%s) - started )) seconds."
