#!/usr/bin/env bash
# Self-host smoke test: the documented path (docs/self-host.md), start to finish, on a throwaway install.
#   scripts/smoke-self.sh            bring it up, run the checks, take it down again
#   KEEP=1 scripts/smoke-self.sh     leave it running afterwards, to look around
#   SMOKE_OWN_BROWSER=1 scripts/smoke-self.sh   also start with --own-browser (needs uv) and check the API reaches it
#
# What it proves:
#   1. `scripts/dev.sh --self` creates .env, stops and names the settings that are missing.
#   2. With a mailbox filled in, the same command builds and starts the self profile and the API answers.
#   3. The API refuses callers that are not its own app: no token, another site's Origin, another Host.
#   4. Setup works through the API: profile, then an address confirmed by an email that really goes out over SMTP
#      and is really read back over IMAP, up to the "Approve your first letters" card.
#   5. The mailbox check reports the mailbox as working, the web app is served and carries the local token, and
#      the browser container holds none of the secrets, refuses private addresses and refuses other host names.
#
# What it never does: approve the first letters. That would write to real brokers and search real people-search
# sites. No model is called either: the model endpoint points at a closed local port.
#
# It needs Docker, curl, openssl and perl, and a checkout with no .env (it will not touch a real install). It runs as
# its own compose project with its own ports and image names, and removes only what it created.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

MARK="# created by scripts/smoke-self.sh"
say() { printf '\033[1m%s\033[0m\n' "$*"; }
pass() { printf '  \033[32mok\033[0m  %s\n' "$*"; }
fail() { printf '\033[31mFAILED:\033[0m %s\n' "$*" >&2; exit 1; }

command -v perl >/dev/null 2>&1 || fail "perl is needed to read the confirmation email."
if [ -f .env ]; then
  grep -qF "$MARK" .env || fail "A .env already exists here. The smoke test only runs in a checkout without one, so it can never touch a real install."
  rm -f .env
fi

export COMPOSE_PROJECT_NAME="${SMOKE_PROJECT:-sepia-smoke-$$}"
[ "$COMPOSE_PROJECT_NAME" != sepia ] || fail "SMOKE_PROJECT must not be 'sepia': that is the name of a real local install."
export COMPOSE_FILE="docker-compose.yml:scripts/smoke/compose.yml"
export POSTGRES_PORT="${SMOKE_POSTGRES_PORT:-25432}" API_PORT="${SMOKE_API_PORT:-28787}" BROWSER_PORT="${SMOKE_BROWSER_PORT:-28790}" WEB_PORT="${SMOKE_WEB_PORT:-28081}"
export SMOKE_IMAP_PORT="${SMOKE_IMAP_PORT:-23143}"
export OWN_BROWSER_PORT="${SMOKE_OWN_BROWSER_PORT:-28791}"
API="http://localhost:${API_PORT}"
WEB="http://localhost:${WEB_PORT}"
SELF=jordan.privacy@example.org
OTHER=jordan.old@example.org

cleanup() {
  code=$?
  if [ "$code" -ne 0 ]; then
    say "Smoke test failed. Last lines of the API log:"
    docker compose --profile self logs --tail 60 api 2>/dev/null || true
  fi
  if [ "${KEEP:-}" = 1 ]; then
    say "Left running (KEEP=1). Project: $COMPOSE_PROJECT_NAME. Web app: $WEB"
    echo "  Take it down:  COMPOSE_PROJECT_NAME=$COMPOSE_PROJECT_NAME COMPOSE_FILE=$COMPOSE_FILE docker compose --profile self down -v && rm .env"
  else
    # Only this run's own project, volumes, images and .env (and the own-browser service, if this run started it).
    if [ -f .data/own-browser.pid ]; then
      own="$(cat .data/own-browser.pid 2>/dev/null || true)"
      # Only if that process really is the browser service (as scripts/dev.sh checks): never some other program.
      case "$(ps -ww -p "${own:-0}" -o command= 2>/dev/null || true)" in *'uvicorn app.main:app'*) kill "$own" 2>/dev/null || true ;; esac
      rm -f .data/own-browser.pid .data/own-browser.log
    fi
    docker compose --profile self down -v --remove-orphans >/dev/null 2>&1 || true
    docker image rm sepia-smoke-api:local sepia-smoke-browser:local sepia-smoke-web:local >/dev/null 2>&1 || true
    if [ -f .env ] && grep -qF "$MARK" .env; then rm -f .env; fi
  fi
  exit "$code"
}
trap cleanup EXIT

set_env() {
  local key="$1" value="$2" tmp
  tmp="$(mktemp)"
  awk -v k="$key" -v v="$value" 'BEGIN { done = 0 } $0 ~ "^" k "=" { print k "=" v; done = 1; next } { print } END { if (!done) print k "=" v }' .env > "$tmp"
  cat "$tmp" > .env
  rm -f "$tmp"
}
# api METHOD PATH [JSON] -> prints "<status> <body>", as the web app would call it (token and origin)
api() {
  local method="$1" path="$2" body="${3:-}" out args=()
  out="$(mktemp)"
  if [ -n "$body" ]; then args=(-H 'content-type: application/json' -d "$body"); fi
  curl -sS -o "$out" -w '%{http_code}' -X "$method" "$API$path" -H "authorization: Bearer $TOKEN" -H "origin: $WEB" ${args[@]+"${args[@]}"}
  printf ' '
  cat "$out"; rm -f "$out"
}
# expect "<what>" "<got>" "<glob pattern>"
expect() {
  # shellcheck disable=SC2254  # the third argument is a pattern on purpose
  case "$2" in $3) pass "$1" ;; *) fail "$1: got: $(printf '%s' "$2" | head -c 400)" ;; esac
}

# ── 1. first run: .env is created and the missing settings are named ─────────────────────────────
say "1. First run"
first="$(scripts/dev.sh --self 2>&1 || true)"
[ -f .env ] || fail "scripts/dev.sh --self did not create .env"
echo "$MARK" >> .env
expect "stops and names the mailbox settings" "$first" "*self mode needs these in .env:*SMTP_HOST*SELF_MAILBOX*"
expect "asks for a model: an OpenRouter key or a local model" "$first" "*OPENROUTER_API_KEY (or MODEL_BASE_URL for a local model)*"
# shellcheck disable=SC2012  # ls is the portable way to read permission bits (stat differs on macOS and Linux)
[ "$(ls -l .env | cut -c1-10)" = "-rw-------" ] || fail ".env is not readable by the owner only"
pass ".env is readable by the owner only"
# Without this line a self-hosted Sepia stays on dry_run and never submits a people-search opt-out.
grep -qx 'PEOPLE_SEARCH_MODE=approve' .env || fail "the first run did not set people-search to approve"
pass "people-search opt-outs are set to approve (submitted after you confirm a listing)"
TOKEN="$(grep -E '^SELF_API_TOKEN=' .env | cut -d= -f2-)"
[ "${#TOKEN}" -ge 32 ] || fail "no local token was generated"
pass "a local token was generated"

# ── 2. fill in a mailbox (the throwaway server) and start ────────────────────────────────────────
say "2. Start with a mailbox"
set_env SELF_MAILBOX "$SELF"
set_env SMTP_HOST 127.0.0.1; set_env SMTP_PORT 3025; set_env SMTP_SECURE false; set_env SMTP_USER "$SELF"; set_env SMTP_PASS smoke
set_env IMAP_HOST 127.0.0.1; set_env IMAP_PORT 3143; set_env IMAP_USER "$SELF"; set_env IMAP_PASS smoke
echo "IMAP_SECURE=false" >> .env
# A model endpoint nobody listens on: nothing can reach a real model provider from this test.
set_env MODEL_BASE_URL http://127.0.0.1:9/v1; set_env AGENT_MODEL smoke-none
# Belt and braces: even a letter sent by mistake would go to the throwaway server's own mailbox.
set_env MAIL_REDIRECT_TO "$SELF"
set_env PUBLIC_URL "$API"; set_env EXPO_PUBLIC_API_URL "$API"; set_env APP_URL "$WEB"
started="$(mktemp)"
if [ "${SMOKE_OWN_BROWSER:-}" = 1 ]; then
  [ ! -f .data/own-browser.pid ] || fail "an own-browser service from a real install is recorded in .data/own-browser.pid; stop it first"
  scripts/dev.sh --self --own-browser 2>&1 | tee "$started"
else
  scripts/dev.sh --self 2>&1 | tee "$started"
fi
second="$(cat "$started")"; rm -f "$started"
expect "says which version is starting" "$second" "*Starting Sepia 0.*(mode: self, profiles: self)*"
expect "health answers in self mode" "$(curl -fsS "$API/api/health")" '*"ok":true*"mode":"self"*'

# ── 3. only this computer's own app may use the API ──────────────────────────────────────────────
say "3. The local API is closed to everyone else"
expect "no token: refused" "$(curl -sS -o /dev/null -w '%{http_code}' "$API/api/me")" 401
expect "wrong token: refused" "$(curl -sS -o /dev/null -w '%{http_code}' -H 'authorization: Bearer nope' "$API/api/me")" 401
expect "another site's page: refused" "$(curl -sS -o /dev/null -w '%{http_code}' -X POST -H "authorization: Bearer $TOKEN" -H 'origin: https://evil.example' -H 'content-type: text/plain' -d '{"legalName":"Mallory","jurisdiction":"us-ca"}' "$API/api/onboarding/profile")" 403
expect "another host name (DNS rebinding): refused" "$(curl -sS -o /dev/null -w '%{http_code}' -H "authorization: Bearer $TOKEN" -H 'host: evil.example' "$API/api/me")" 403
expect "the app itself: allowed" "$(api GET /api/me)" '200 *"onboardingStep":"profile"*'

# ── 4. setup through the API, with a real confirmation email ─────────────────────────────────────
say "4. Setup"
# No email address is required, so the next step is the approval; none may be listed without being added.
expect "profile saved, no address listed by itself" "$(api POST /api/onboarding/profile '{"legalName":"Jordan Lee","jurisdiction":"us-ca","city":"Oakland","region":"CA"}')" '200 *"knownEmails":[]*"onboardingStep":"approve"*'
expect "address added, confirmation sent from the own mailbox" "$(api POST /api/onboarding/emails "{\"address\":\"$OTHER\"}")" '200 *"verifiedAt":null*'
# MAIL_REDIRECT_TO sends every outgoing message to the Sepia mailbox itself, so that is where it is read.
link=""
for _ in $(seq 1 30); do
  for n in 1 2 3; do
    mail="$(curl -sS --max-time 10 -u "$SELF:smoke" "imap://127.0.0.1:${SMOKE_IMAP_PORT}/INBOX;MAILINDEX=$n" 2>/dev/null || true)"
    link="$(printf '%s' "$mail" | perl -MMIME::QuotedPrint -0777 -ne 'print decode_qp($_)' | grep -oE 'https?://[^[:space:]]+/api/emails/confirm\?token=[^[:space:]]+' | head -n1 || true)"
    [ -z "$link" ] || break 2
  done
  sleep 2
done
[ -n "$link" ] || fail "the confirmation email never arrived in the throwaway mailbox"
pass "the confirmation email arrived over IMAP"
expect "the email came from the own mailbox" "$mail" "*From: *<$SELF>*"
expect "it was meant for the address being confirmed" "$mail" "*X-Original-To: $OTHER*"
expect "the link confirms the address" "$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' "$link")" "302 $WEB/onboarding?email=confirmed"
expect "setup reached 'Approve your first letters'" "$(api GET /api/me)" '200 *"onboardingStep":"approve"*'
expect "the approval card is on the dashboard" "$(api GET /api/dashboard)" '200 *"kind":"approve_first_letters"*'
pass "stopping here on purpose: approving would write to real brokers"

# ── 5. mailbox status, web app, browser container ────────────────────────────────────────────────
say "5. Mailbox, web app, browser"
status=""
for _ in $(seq 1 90); do
  status="$(curl -fsS "$API/api/health" | grep -o '"mail":{[^}]*}' || true)"
  case "$status" in *'"ok":true'*) break ;; esac
  sleep 2
done
expect "the mailbox check reports the mailbox as working" "$status" '*"ok":true*'
case "$(api GET /api/dashboard)" in
  *"Sepia cannot use your mailbox"*) fail "the mailbox card is still open although the mailbox works" ;;
  200\ *) pass "no mailbox card is left on the dashboard" ;;
  *) fail "the dashboard did not answer" ;;
esac
page="$(curl -fsS "$WEB/")"
expect "the web app is served" "$page" '*<html*'
scripts_found=0 token_found=0
for src in $(printf '%s' "$page" | grep -oE '/_expo/static/js/web/[^"]+\.js' | sort -u); do
  scripts_found=$((scripts_found + 1))
  js="$(curl -fsS "$WEB$src")"
  case "$js" in *"$TOKEN"*) token_found=1 ;; esac
done
[ "$scripts_found" -gt 0 ] || fail "no script found in the web app's page"
[ "$token_found" = 1 ] || fail "the web app was not built with the local token, so it could not use the API"
pass "the web app carries the local token"
expect "the browser service answers" "$(curl -fsS "http://localhost:${BROWSER_PORT}/health")" '*"ok":true*'
leaked="$(docker compose --profile self exec -T browser env | grep -cE '^(SMTP_PASS|IMAP_PASS|ENCRYPTION_KEY|BETTER_AUTH_SECRET|SELF_API_TOKEN|DATABASE_URL|POSTGRES_PASSWORD)=' || true)"
[ "$leaked" = 0 ] || fail "the browser container holds $leaked secret(s) it must not have"
pass "the browser container holds no mailbox, database or encryption secret"
if [ "${SMOKE_OWN_BROWSER:-}" = 1 ]; then
  # The API container must reach the browser service that now runs on this computer, outside Docker.
  reach="$(docker compose --profile self exec -T api node -e "fetch(process.env.BROWSER_URL + '/health').then(async (r) => console.log(process.env.BROWSER_URL, r.status, await r.text())).catch((e) => console.log('unreachable', String(e)))")"
  expect "the API reaches your own browser service" "$reach" "http://host.docker.internal:${OWN_BROWSER_PORT} 200 *\"ok\":true*"
fi
# Asked of the service itself, not read from the variable: the script sets no BROWSER_BLOCK_PRIVATE, so this is what a
# plain `docker compose up -d` of the same .env gives too.
expect "the browser refuses private addresses in self mode" "$(docker compose --profile self exec -T browser /app/.venv/bin/python -c 'from app.config import Settings; print(Settings.from_env().block_private)')" 'True*'
expect "the browser service refuses another host name (DNS rebinding)" "$(curl -sS -o /dev/null -w '%{http_code}' -H 'host: evil.example' "http://localhost:${BROWSER_PORT}/health")" 400

echo
say "Self-host smoke test passed"
