#!/bin/sh
# Installs the cron schedule and runs crond in the foreground.
#   BACKUP_SCHEDULE  cron expression, default "17 3 * * *" (03:17 every night, container TZ, default UTC)
# Or pass a command as the first argument to do one thing and exit:
#   docker compose -f docker-compose.prod.yml run --rm backup now              one backup, now
#   docker compose -f docker-compose.prod.yml run --rm backup drill            rehearse a restore (restore-drill.sh)
#   docker compose -f docker-compose.prod.yml run --rm backup restore <src>    restore into PGDATABASE (restore.sh)
set -eu

case "${1:-}" in
  now) exec /usr/local/bin/backup.sh ;;
  drill) exec /usr/local/bin/restore-drill.sh ;;
  restore)
    shift
    exec /usr/local/bin/restore.sh "$@"
    ;;
esac

schedule="${BACKUP_SCHEDULE:-17 3 * * *}"
# crond does not pass the container environment to jobs, so hand it over through a file only root can read.
umask 077
: > /root/backup.env
env | grep -E '^(PG[A-Z]*|BACKUP_[A-Z_]*|AWS_[A-Z_]*|TZ)=' | while IFS= read -r line; do
  name="${line%%=*}"
  value="$(printf '%s' "${line#*=}" | sed "s/'/'\\\\''/g")"
  printf "export %s='%s'\n" "$name" "$value" >> /root/backup.env
done
echo "$schedule . /root/backup.env && /usr/local/bin/backup.sh >> /proc/1/fd/1 2>&1" > /etc/crontabs/root
echo "backup: scheduled \"$schedule\" -> ${BACKUP_S3_URI:-<BACKUP_S3_URI not set>}"
exec crond -f -l 8
