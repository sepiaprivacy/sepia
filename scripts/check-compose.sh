#!/usr/bin/env bash
# Checks the compose files hold the lines that matter for safety. Starts nothing: it only reads what `docker compose
# config` resolves. Run by CI and by hand: scripts/check-compose.sh
#   1. The browser container (it opens hostile pages) gets no env_file and none of the secrets a .env can hold.
#   2. Production: the backup passphrase is required; the API container does not see the backup job's secrets; the
#      browser shares no network with Postgres.
set -euo pipefail
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
fail() {
  echo "check-compose: $*" >&2
  exit 1
}

# A .env with every kind of secret in it, each with a value this script can look for.
secrets="SMTP_PASS IMAP_PASS ENCRYPTION_KEY BETTER_AUTH_SECRET POSTMARK_SERVER_TOKEN POSTMARK_WEBHOOK_SECRET AWS_ACCESS_KEY_ID AWS_SECRET_ACCESS_KEY REVENUECAT_SECRET_KEY STRIPE_CHECK_KEY GOOGLE_CLIENT_SECRET POSTGRES_PASSWORD BACKUP_PASSPHRASE BACKUP_AWS_SECRET_ACCESS_KEY"
env_file="$work/env"
for name in $secrets; do echo "${name}=LEAK-${name}" >> "$env_file"; done
cat >> "$env_file" <<'ENV'
OPENROUTER_API_KEY=model-key
IMAGE_PREFIX=ghcr.io/example/sepia
API_HOST=api.example.com
APP_HOST=app.example.com
ACME_EMAIL=ops@example.com
AWS_REGION=us-east-1
BACKUP_S3_URI=s3://example/backups
BACKUP_AWS_ACCESS_KEY_ID=backup-key-id
ENV

# The environment the shell hands to compose must not supply (or hide) any of these.
clean() { env -i PATH="$PATH" HOME="$HOME" "$@"; }

for profile in dev self; do
  out="$(clean docker compose --env-file "$env_file" -f docker-compose.yml --profile "$profile" config --format json)"
  browser="$(printf '%s' "$out" | python3 -c 'import json,sys; print(json.dumps(json.load(sys.stdin)["services"]["browser"]))')"
  [[ "$browser" != *'"env_file"'* ]] || fail "docker-compose.yml ($profile): the browser service has an env_file"
  [[ "$browser" != *LEAK-* ]] || fail "docker-compose.yml ($profile): a secret reaches the browser container"
  [[ "$browser" == *model-key* ]] || fail "docker-compose.yml ($profile): the browser container did not get OPENROUTER_API_KEY"
done

# The production file reads .env next to it (the API's env_file), so it is resolved from a copy in a scratch folder.
cp docker-compose.prod.yml "$work/docker-compose.prod.yml"
cp "$env_file" "$work/.env"
prod() { (cd "$work" && clean docker compose --env-file "$1" -f docker-compose.prod.yml config "${@:2}"); }
out="$(prod .env --format json)"
browser="$(printf '%s' "$out" | python3 -c 'import json,sys; print(json.dumps(json.load(sys.stdin)["services"]["browser"]))')"
[[ "$browser" != *'"env_file"'* ]] || fail "docker-compose.prod.yml: the browser service has an env_file"
[[ "$browser" != *LEAK-* ]] || fail "docker-compose.prod.yml: a secret reaches the browser container"
printf '%s' "$out" | python3 -c '
import json, sys
s = json.load(sys.stdin)["services"]
nets = lambda name: set(s[name].get("networks") or {})
assert not (nets("browser") & nets("postgres")), "the browser shares a network with postgres"
assert nets("browser") & nets("api"), "the API cannot reach the browser"
assert nets("api") & nets("postgres"), "the API cannot reach postgres"
assert nets("caddy") & nets("api"), "caddy cannot reach the API"
api = s["api"]["environment"]
for name in ("BACKUP_PASSPHRASE", "BACKUP_AWS_ACCESS_KEY_ID", "BACKUP_AWS_SECRET_ACCESS_KEY"):
    assert api.get(name) in ("", None), "the API container can read " + name
assert s["backup"]["environment"]["BACKUP_PASSPHRASE"] == "LEAK-BACKUP_PASSPHRASE"
' || fail "docker-compose.prod.yml: see the assertion above"

# Without a passphrase the production file must refuse to resolve at all.
grep -v '^BACKUP_PASSPHRASE=' "$env_file" > "$work/env.nopass"
if prod env.nopass --quiet 2>/dev/null; then
  fail "docker-compose.prod.yml: resolves without BACKUP_PASSPHRASE (backups would be stored unencrypted)"
fi
echo "check-compose: ok"
