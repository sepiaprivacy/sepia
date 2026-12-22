# Nightly pg_dump -> S3, plus the restore and restore-drill scripts. Tiny cron container: Postgres 17 client tools,
# AWS CLI, openssl and busybox crond.
FROM postgres:17.5-alpine
RUN apk add --no-cache aws-cli openssl tzdata
COPY backup.sh restore.sh restore-drill.sh entrypoint.sh /usr/local/bin/
RUN chmod 0755 /usr/local/bin/backup.sh /usr/local/bin/restore.sh /usr/local/bin/restore-drill.sh /usr/local/bin/entrypoint.sh
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
