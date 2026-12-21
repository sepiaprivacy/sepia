#!/bin/sh
# pg_dump (custom format, compressed) streamed to S3. Nothing is written to the instance disk.
#   PGHOST, PGUSER, PGPASSWORD, PGDATABASE   Postgres connection (set by docker-compose.prod.yml)
#   BACKUP_S3_URI                            e.g. s3://brokerhub-files-123456789012/backups
#   BACKUP_PASSPHRASE                        optional: also encrypt client-side (AES-256, PBKDF2) before upload
#   AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY / AWS_REGION   the backup IAM user (terraform output)
# The bucket encrypts at rest (SSE-S3) and its lifecycle rule deletes backups/ objects after 30 days.
# Restore: see docs/deploy.md ("Restore a backup").
set -eu
set -o pipefail

: "${BACKUP_S3_URI:?BACKUP_S3_URI is not set}"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
key="${BACKUP_S3_URI%/}/${PGDATABASE:-brokerhub}-${stamp}.dump"

echo "backup: starting ${stamp}"
if [ -n "${BACKUP_PASSPHRASE:-}" ]; then
  key="${key}.enc"
  pg_dump --format=custom --compress=6 --no-owner \
    | openssl enc -aes-256-cbc -pbkdf2 -iter 200000 -salt -pass env:BACKUP_PASSPHRASE \
    | aws s3 cp - "$key" --sse AES256 --expected-size 10737418240 --only-show-errors
else
  pg_dump --format=custom --compress=6 --no-owner \
    | aws s3 cp - "$key" --sse AES256 --expected-size 10737418240 --only-show-errors
fi
echo "backup: uploaded ${key}"
