#!/bin/sh
# shellcheck shell=busybox
# Restore one backup into the database named by PG*. The target must exist and be empty: this never overwrites.
#   restore.sh s3://sepia-files-123456789012/backups/sepia-20261222T031700Z.dump.enc
#   restore.sh /path/to/sepia-20261222T031700Z.dump.enc        (or file:///path/...)
#   PGHOST, PGUSER, PGPASSWORD, PGDATABASE   the empty database to restore into
#   BACKUP_PASSPHRASE                        for a name ending in .enc
#   AWS_*                                    for s3:// (credentials that may read backups/: not the app's, not the
#                                            backup job's; see docs/deploy.md)
# The dump is streamed: read, decrypted and restored without being written to disk.
# After restoring over a production database, redo the deletions made since the backup (docs/deploy.md).
set -eu
set -o pipefail

src="${1:?usage: restore.sh <s3://bucket/backups/name.dump[.enc] | file>}"
: "${PGDATABASE:?PGDATABASE is not set}"

fetch() {
  case "$src" in
    s3://*) aws s3 cp "$src" - --only-show-errors ;;
    file://*) cat "${src#file://}" ;;
    *) cat "$src" ;;
  esac
}
decrypt() {
  case "$src" in
    *.enc)
      : "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE is needed to read an encrypted backup}"
      openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass env:BACKUP_PASSPHRASE
      ;;
    *) cat ;;
  esac
}

tables="$(psql -qAt -v ON_ERROR_STOP=1 -c "select count(*) from pg_tables where schemaname not in ('pg_catalog', 'information_schema')")"
if [ "$tables" != "0" ]; then
  echo "restore: the database ${PGDATABASE} already has ${tables} tables. Restore into a new, empty database." >&2
  exit 1
fi

echo "restore: ${src} -> ${PGDATABASE}"
fetch | decrypt | pg_restore --no-owner --exit-on-error --dbname "$PGDATABASE"
echo "restore: done"
