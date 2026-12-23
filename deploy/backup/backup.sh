#!/bin/sh
# shellcheck shell=busybox
# pg_dump (custom format, compressed), encrypted with BACKUP_PASSPHRASE, streamed to S3. Nothing is written to the
# instance disk.
#   PGHOST, PGUSER, PGPASSWORD, PGDATABASE   Postgres connection (set by docker-compose.prod.yml)
#   BACKUP_S3_URI                            s3://sepia-files-123456789012/backups, or file:///some/folder (the
#                                            restore drill, or a self-hoster's own disk)
#   BACKUP_PASSPHRASE                        required. The dump is encrypted here (AES-256, PBKDF2) before it leaves
#                                            the server, so whoever can read the bucket cannot read the dump.
#                                            Keep it in a password manager: without it no backup can be restored.
#   BACKUP_UNENCRYPTED=yes                   the one way to run without a passphrase (your own disk, your own risk)
#   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY / AWS_REGION   the backup IAM user (tofu output)
# The bucket also encrypts at rest (SSE-S3) and its lifecycle rule deletes backups/ objects after 30 days.
#
# Each run records its result in the database (ops_state, key heartbeat:backup). The API's health check emails the
# operator when the last run failed or the last good backup is older than a day (apps/api/src/ops.ts).
# Restore: deploy/backup/restore.sh, docs/deploy.md ("Restore a backup"). Rehearse: deploy/backup/restore-drill.sh.
set -eu
set -o pipefail

: "${BACKUP_S3_URI:?BACKUP_S3_URI is not set}"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
name="${PGDATABASE:-sepia}-${stamp}.dump"

# Tell the API how the run went. A failure only adds ok=false: the time of the last good backup stays in the row.
beat() {
  [ "${BACKUP_HEARTBEAT:-on}" = "on" ] || return 0
  now_ms="$(date +%s)000"
  if [ "$1" = "ok" ]; then value="{\"ok\":true,\"at\":${now_ms},\"okAt\":${now_ms}}"; else value="{\"ok\":false,\"at\":${now_ms}}"; fi
  psql -qAt -v ON_ERROR_STOP=1 -c "insert into ops_state (key, value, updated_at) values ('heartbeat:backup', '${value}'::jsonb, ${now_ms}) on conflict (key) do update set value = ops_state.value || excluded.value, updated_at = excluded.updated_at" >/dev/null 2>&1 \
    || echo "backup: could not record the result in the database" >&2
}
finish() {
  status=$?
  if [ "$status" -ne 0 ]; then
    echo "backup: FAILED (exit ${status})" >&2
    beat failed
  fi
}
trap finish EXIT

if [ -z "${BACKUP_PASSPHRASE:-}" ] && [ "${BACKUP_UNENCRYPTED:-}" != "yes" ]; then
  echo "backup: BACKUP_PASSPHRASE is not set. Set it (and keep a copy off the server), or set BACKUP_UNENCRYPTED=yes to store dumps unencrypted on purpose." >&2
  exit 1
fi

encrypt() {
  if [ -n "${BACKUP_PASSPHRASE:-}" ]; then
    openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE
  else
    cat
  fi
}
[ -z "${BACKUP_PASSPHRASE:-}" ] || name="${name}.enc"

store() {
  case "$BACKUP_S3_URI" in
    s3://*) aws s3 cp - "${BACKUP_S3_URI%/}/${name}" --sse AES256 --expected-size 10737418240 --only-show-errors ;;
    file://*)
      dir="${BACKUP_S3_URI#file://}"
      mkdir -p "$dir"
      cat > "${dir%/}/${name}"
      ;;
    *)
      echo "backup: BACKUP_S3_URI must start with s3:// or file://" >&2
      return 1
      ;;
  esac
}

echo "backup: starting ${stamp}"
pg_dump --format=custom --compress=6 --no-owner | encrypt | store
echo "backup: stored ${BACKUP_S3_URI%/}/${name}"
beat ok
