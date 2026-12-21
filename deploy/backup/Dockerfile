# Nightly pg_dump -> S3. Tiny cron container: Postgres 17 client tools + AWS CLI + busybox crond.
FROM postgres:17.5-alpine
RUN apk add --no-cache aws-cli openssl tzdata
COPY backup.sh /usr/local/bin/backup.sh
COPY entrypoint.sh /usr/local/bin/entrypoint.sh
RUN chmod 0755 /usr/local/bin/backup.sh /usr/local/bin/entrypoint.sh
ENTRYPOINT ["/usr/local/bin/entrypoint.sh"]
