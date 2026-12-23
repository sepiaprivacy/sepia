#!/usr/bin/env bash
# Self-host smoke test: the documented path (docs/self-host.md), start to finish, on a throwaway install.
#   scripts/smoke-self.sh            bring it up, run the checks, take it down again
#   KEEP=1 scripts/smoke-self.sh     leave it running afterwards, to look around
#   SMOKE_OWN_BROWSER=1 scripts/smoke-self.sh   start with --own-browser (needs uv) and check the API reaches it;
#                                               leaves out 7 and 8 below, because that browser can reach the internet
#
# What it proves:
#   1. `scripts/dev.sh --self` creates .env, stops and names the settings that are missing.
#   2. `scripts/dev.sh --audit` starts with nothing filled in, runs an audit, and can send nothing: the routes refuse,
#      no draft letter exists, nothing reaches the mail server.
#   3. With a mailbox filled in, `--self` turns that same install, with its data, into the full one, and the API answers.
#   4. The API refuses callers that are not its own app: no token, another site's Origin, another Host.
#   5. Setup works through the API: profile, then an address confirmed by an email that really goes out over SMTP
#      and is really read back over IMAP, up to the "Approve your first letters" card.
#   6. The mailbox check reports the mailbox as working, the web app is served and carries the local token, and
#      the browser container holds none of the secrets, refuses private addresses and refuses other host names.
#   7. After approval the day's letters go out over SMTP. A broker's answer to one is read back over IMAP, read by the
#      model behind MODEL_BASE_URL and recorded, and the request closes. Private mail in the same mailbox is ignored.
#   8. Stopping and starting again keeps the data, and the next agent turn sends no letter twice.
#   9. The documented removal leaves no container, volume or image behind.
#
# What it never does: reach a broker, a people-search site or a model provider. The API and browser containers cannot
# look up any name on the internet (scripts/smoke/compose.yml), which is checked before the letters are approved;
# every letter goes to the throwaway mail server; and the model is a stand-in with one fixed rule.
#
# It needs Docker, curl, openssl and perl, and a checkout with no .env (it will not touch a real install). It runs as
# its own compose project with its own ports, and removes only what it created.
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
export SMOKE_IMAP_PORT="${SMOKE_IMAP_PORT:-23143}" SMOKE_SMTP_PORT="${SMOKE_SMTP_PORT:-23025}"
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
    echo "  Take it down:  COMPOSE_PROJECT_NAME=$COMPOSE_PROJECT_NAME COMPOSE_FILE=$COMPOSE_FILE docker compose --profile self down -v && docker image rm $COMPOSE_PROJECT_NAME-{api,browser,web}:local && rm .env"
  else
    # Only this run's own project, volumes, images and .env (and the own-browser service, if this run started it).
    if [ -f .data/own-browser.pid ]; then
      own="$(cat .data/own-browser.pid 2>/dev/null || true)"
      # Only if that process really is the browser service (as scripts/dev.sh checks): never some other program.
      case "$(ps -ww -p "${own:-0}" -o command= 2>/dev/null || true)" in *'uvicorn app.main:app'*) kill "$own" 2>/dev/null || true ;; esac
      rm -f .data/own-browser.pid .data/own-browser.log
    fi
    docker compose --profile self down -v --remove-orphans >/dev/null 2>&1 || true
    docker image rm "$COMPOSE_PROJECT_NAME-api:local" "$COMPOSE_PROJECT_NAME-browser:local" "$COMPOSE_PROJECT_NAME-web:local" >/dev/null 2>&1 || true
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
# mail N -> the Nth message of the throwaway mailbox, as the person's own mail program would read it
mail() { curl -sS --max-time 10 -u "$SELF:smoke" "imap://127.0.0.1:${SMOKE_IMAP_PORT}/INBOX;MAILINDEX=$1" 2>/dev/null | tr -d '\r' || true; }
# mail_count -> how many messages the throwaway mailbox holds. Fails when the mail server does not say: no answer is not 0.
mail_count() {
  local n
  for _ in $(seq 1 30); do
    n="$(curl -sS --max-time 10 -u "$SELF:smoke" "imap://127.0.0.1:${SMOKE_IMAP_PORT}/" -X 'STATUS INBOX (MESSAGES)' 2>/dev/null | grep -oE 'MESSAGES [0-9]+' | grep -oE '[0-9]+' || true)"
    if [ -n "$n" ]; then echo "$n"; return 0; fi
    sleep 1
  done
  echo "the throwaway mail server did not answer" >&2
  return 1
}
# letters_on_record -> how many letters the database holds as sent
letters_on_record() { docker compose --profile self exec -T postgres psql -U sepia -d sepia -tAc "select count(*) from messages where direction = 'out'"; }
# header MESSAGE NAME -> that header's value on one line (long ones are folded over several)
header() { printf '%s\n' "$1" | sed '/^$/q' | perl -0777 -pe 's/\n[ \t]+/ /g' | sed -n "s/^$2: *//p" | head -n1; }
# deliver FROM FILE -> puts a message into the mailbox over SMTP, as another mail server would
deliver() { curl -sS --max-time 10 --mail-from "$1" --mail-rcpt "$SELF" -T "$2" "smtp://127.0.0.1:${SMOKE_SMTP_PORT}"; }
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

# ── 2. an audit, with nothing filled in ──────────────────────────────────────────────────────────
# With the browser inside Docker, never one on this computer: that one could reach the sites. This one cannot look up
# any name (checked first), so every search ends without an answer. What is tested is that the audit runs without a
# mailbox or a model, ends, and leaves nothing sent.
say "2. Audit only"
audit="$(scripts/dev.sh --audit --docker-browser 2>&1)" || fail "scripts/dev.sh --audit did not start: $(printf '%s' "$audit" | tail -n 20)"
expect "starts with no mailbox and no model" "$audit" "*Sepia is running, as an audit only*Nothing is sent or submitted*"
expect "the browser container cannot look up names on the internet" "$(docker compose --profile self exec -T browser sh -c 'getent hosts localhost >/dev/null || echo broken; getent hosts example.com >/dev/null && echo CAN || echo cannot')" cannot
expect "health says it is an audit, and claims no mailbox" "$(curl -fsS "$API/api/health")" '*"ok":true*"mode":"self"*"auditOnly":true*'
expect "a name and a place are enough" "$(api POST /api/onboarding/profile '{"legalName":"Jordan Lee","jurisdiction":"us-ca","city":"Oakland","region":"CA"}')" '200 *"auditOnly":true*"mailbox":null*'
expect "optional details are saved" "$(api POST /api/people-search/hints '{"birthYear":1980}')" '200 *"ok":true*'
expect "the audit starts" "$(api POST /api/people-search/scan)" '200 *"status":"running","trigger":"audit"*'
report=""
# With no internet every site runs into its time limit, one after the other: over 4 minutes on a small CI machine.
for _ in $(seq 1 240); do
  report="$(api GET /api/people-search)"
  case "$report" in *'"status":"running"'*) sleep 2 ;; *) break ;; esac
done
expect "the audit ends, and every site that did not answer is said to be unread" "$report" '200 *"status":"done","trigger":"audit"*"status":"error"*'
expect "approving letters is refused, with what to do instead" "$(api POST /api/onboarding/approve)" '409 *scripts/dev.sh --self*'
expect "adding an address for letters is refused" "$(api POST /api/onboarding/emails "{\"address\":\"$OTHER\"}")" '409 *scripts/dev.sh --self*'
expect "running the agent is refused" "$(api POST /api/agent/run)" '409 *audit_only*'
expect "no letter, no draft and no opt-out exists" "$(docker compose --profile self exec -T postgres psql -U sepia -d sepia -tAc "select (select count(*) from messages) + (select count(*) from requests) + (select count(*) from people_search_opt_outs) + (select count(*) from form_runs)")" 0
expect "nothing reached the mail server" "$(mail_count)" 0

# ── 3. fill in a mailbox (the throwaway server) and start ────────────────────────────────────────
say "3. The same install with a mailbox"
set_env SELF_MAILBOX "$SELF"
set_env SMTP_HOST 127.0.0.1; set_env SMTP_PORT 3025; set_env SMTP_SECURE false; set_env SMTP_USER "$SELF"; set_env SMTP_PASS smoke
set_env IMAP_HOST 127.0.0.1; set_env IMAP_PORT 3143; set_env IMAP_USER "$SELF"; set_env IMAP_PASS smoke
echo "IMAP_SECURE=false" >> .env
# The stand-in model server in the same Docker network (scripts/smoke/model.mjs).
set_env MODEL_BASE_URL http://model:11434/v1; set_env MODEL_API_KEY smoke-key; set_env AGENT_MODEL smoke-model
# Belt and braces: even a letter sent by mistake would go to the throwaway server's own mailbox.
set_env MAIL_REDIRECT_TO "$SELF"
started="$(mktemp)"
if [ "${SMOKE_OWN_BROWSER:-}" = 1 ]; then
  [ ! -f .data/own-browser.pid ] || fail "an own-browser service from a real install is recorded in .data/own-browser.pid; stop it first"
  scripts/dev.sh --self --own-browser 2>&1 | tee "$started"
else
  scripts/dev.sh --self 2>&1 | tee "$started"
fi
second="$(cat "$started")"; rm -f "$started"
expect "says which version is starting" "$second" "*Starting Sepia 0.*(mode: self, profiles: self)*"
for pair in "PUBLIC_URL=$API" "EXPO_PUBLIC_API_URL=$API" "APP_URL=$WEB"; do
  grep -qxF "$pair" .env || fail "the addresses in .env did not follow the moved ports: no $pair"
done
pass "the addresses in .env follow the moved ports"
expect "health answers in self mode" "$(curl -fsS "$API/api/health")" '*"ok":true*"mode":"self"*"mail":*'
expect "removal is on, and the name given for the audit is still there" "$(api GET /api/me)" '200 {"mode":"self","user"*"legalName":"Jordan Lee"*"onboardingStep":"approve"*'

# ── 4. only this computer's own app may use the API ──────────────────────────────────────────────
say "4. The local API is closed to everyone else"
expect "no token: refused" "$(curl -sS -o /dev/null -w '%{http_code}' "$API/api/me")" 401
expect "wrong token: refused" "$(curl -sS -o /dev/null -w '%{http_code}' -H 'authorization: Bearer nope' "$API/api/me")" 401
expect "another site's page: refused" "$(curl -sS -o /dev/null -w '%{http_code}' -X POST -H "authorization: Bearer $TOKEN" -H 'origin: https://evil.example' -H 'content-type: text/plain' -d '{"legalName":"Mallory","jurisdiction":"us-ca"}' "$API/api/onboarding/profile")" 403
expect "another host name (DNS rebinding): refused" "$(curl -sS -o /dev/null -w '%{http_code}' -H "authorization: Bearer $TOKEN" -H 'host: evil.example' "$API/api/me")" 403
expect "the app itself: allowed" "$(api GET /api/me)" '200 *"onboardingStep":"approve"*'

# ── 5. setup through the API, with a real confirmation email ─────────────────────────────────────
say "5. Setup"
# Saved again, as from Settings. No email address is required, so the next step is the approval; none may be listed
# without being added.
expect "profile saved, no address listed by itself" "$(api POST /api/onboarding/profile '{"legalName":"Jordan Lee","jurisdiction":"us-ca","city":"Oakland","region":"CA"}')" '200 *"knownEmails":[]*"onboardingStep":"approve"*'
expect "address added, confirmation sent from the own mailbox" "$(api POST /api/onboarding/emails "{\"address\":\"$OTHER\"}")" '200 *"verifiedAt":null*'
# MAIL_REDIRECT_TO sends every outgoing message to the Sepia mailbox itself, so that is where it is read.
link=""
for _ in $(seq 1 30); do
  for n in 1 2 3; do
    mail="$(mail $n)"
    link="$(printf '%s' "$mail" | perl -MMIME::QuotedPrint -0777 -ne 'print decode_qp($_)' | grep -oE 'https?://[^[:space:]]+/api/emails/confirm\?token=[^[:space:]]+' | head -n1 || true)"
    [ -z "$link" ] || break 2
  done
  sleep 2
done
[ -n "$link" ] || fail "the confirmation email never arrived in the throwaway mailbox"
pass "the confirmation email arrived over IMAP"
expect "the email came from the own mailbox" "$mail" "*From: *<$SELF>*"
expect "it was meant for the address being confirmed" "$mail" "*X-Original-To: $OTHER*"
expect "the link confirms the address" "$(curl -sS -o /dev/null -w '%{http_code} %{redirect_url}' "$link")" "302 $WEB/email-confirmed?status=ok"
expect "setup is at 'Approve your first letters', with the address confirmed" "$(api GET /api/me)" '200 *"verifiedAt":1*"onboardingStep":"approve"*'
expect "the approval card is on the dashboard" "$(api GET /api/dashboard)" '200 *"kind":"approve_first_letters"*'

# ── 6. mailbox status, web app, browser container ────────────────────────────────────────────────
say "6. Mailbox, web app, browser"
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

# ── 7. letters out, a broker's answer in ─────────────────────────────────────────────────────────
# Not with --own-browser: that browser runs on this computer and can reach the internet, and approving starts a
# people-search scan. The test stops before it.
if [ "${SMOKE_OWN_BROWSER:-}" != 1 ]; then
  say "7. Letters and a reply"
  # Before anything is approved: neither container may be able to find a real broker or people-search site.
  for box in api browser; do
    expect "the $box container cannot look up names on the internet" "$(docker compose --profile self exec -T $box sh -c 'getent hosts localhost >/dev/null || echo broken; getent hosts example.com >/dev/null && echo CAN || echo cannot')" cannot
  done
  before="$(mail_count)"
  expect "first letters approved" "$(api POST /api/onboarding/approve)" '200 *"onboardingStep":"done"*'
  letters=0
  for _ in $(seq 1 60); do
    now="$(mail_count)"
    letters=$((now - before))
    [ "$letters" -lt 20 ] || break
    sleep 1
  done
  [ "$letters" = 20 ] || fail "expected the day's 20 letters in the throwaway mailbox, got $letters"
  pass "the day's 20 letters went out over SMTP"
  expect "the database holds the same 20 letters" "$(letters_on_record)" 20
  letter="$(mail $((before + 1)))"
  broker="$(header "$letter" X-Original-To)"
  subject="$(header "$letter" Subject)"
  letter_id="$(header "$letter" Message-ID)"
  ref="$(printf '%s' "$letter" | perl -MMIME::QuotedPrint -0777 -ne 'print decode_qp($_)' | grep -oE 'req-[0-9a-z]+' | head -n1)"
  if [ -z "$broker" ] || [ -z "$ref" ] || [ -z "$letter_id" ]; then fail "the first letter has no recipient, reference or Message-ID"; fi
  expect "a letter is from the own mailbox, for a broker" "$letter" "*From: *$SELF*"
  expect "the request is waiting for an answer" "$(api GET "/api/requests/$ref")" '200 *"state":"sent"*'
  work="$(mktemp -d)"
  # A private message, which is none of Sepia's business, and the broker's answer with the verdict line a mail provider
  # adds when it receives a message.
  printf 'From: Friend <friend@example.net>\r\nTo: %s\r\nSubject: Dinner on Friday\r\nMessage-ID: <smoke-private@example.net>\r\n\r\nSeven at my place?\r\n' "$SELF" > "$work/private"
  printf 'Authentication-Results: mx.example.org; spf=pass smtp.mailfrom=%s; dkim=pass header.d=%s\r\nFrom: Privacy Team <%s>\r\nTo: %s\r\nSubject: Re: %s\r\nMessage-ID: <smoke-reply@%s>\r\nIn-Reply-To: %s\r\nReferences: %s\r\n\r\nHello,\r\n\r\nWe have deleted all personal information we held about you.\r\n\r\nPrivacy Team\r\n' \
    "${broker#*@}" "${broker#*@}" "$broker" "$SELF" "$subject" "${broker#*@}" "$letter_id" "$letter_id" > "$work/reply"
  deliver friend@example.net "$work/private"
  deliver "$broker" "$work/reply"
  rm -rf "$work"
  answer=""
  for _ in $(seq 1 90); do
    answer="$(api GET "/api/requests/$ref")"
    case "$answer" in *'"state":"deleted"'*) break ;; esac
    sleep 2
  done
  expect "the answer was read over IMAP and the request is closed as deleted" "$answer" '200 *"state":"deleted"*'
  expect "the broker's own words are kept with it" "$answer" '*We have deleted all personal information we held about you.*'
  model_log="$(docker compose --profile self logs --no-log-prefix model)"
  expect "the model behind MODEL_BASE_URL read it, twice before closing" "$model_log" '*model=smoke-model -> record_reply*model=smoke-model -> record_reply*'
  case "$model_log" in *refused*) fail "the model server was called without MODEL_API_KEY" ;; esac
  case "$(docker compose --profile self exec -T postgres pg_dump -U sepia sepia; docker compose --profile self logs api)" in
    *smoke-private*|*friend@example.net*|*"Dinner on Friday"*) fail "private mail was stored or logged" ;;
    *smoke-reply@*) pass "private mail in the same mailbox was not stored or logged" ;;
    *) fail "could not read the database to check what was stored" ;;
  esac

  # ── 8. stop, start again ─────────────────────────────────────────────────────────────────────────
  say "8. Stop and start again"
  scripts/dev.sh --down >/dev/null 2>&1
  [ -z "$(docker ps --quiet --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME")" ] || fail "containers are still running after scripts/dev.sh --down"
  pass "scripts/dev.sh --down stops everything"
  expect "the same command starts it again" "$(scripts/dev.sh --self 2>&1)" '*Sepia is running*'
  expect "the closed request is still there" "$(api GET "/api/requests/$ref")" '200 *"state":"deleted"*'
  expect "setup is still done" "$(api GET /api/me)" '200 *"legalName":"Jordan Lee"*"onboardingStep":"done"*'
  expect "the day's letters are still counted" "$(api GET /api/dashboard)" '200 *"contacted":20*'
  # The daily turn is hours away, so ask for one: it is the code that would send the day's letters again. The API's log
  # is new since the restart, and nothing else starts a turn of the "user" kind.
  expect "an agent turn is started after the restart" "$(api POST /api/agent/run)" '200 *"queued":true*'
  turn=""
  for _ in $(seq 1 60); do
    turn="$(docker compose --profile self logs --no-log-prefix api | grep 'agent turn done' | grep -E 'trigger[^a-z]+user' || true)"
    [ -z "$turn" ] || break
    sleep 2
  done
  [ -n "$turn" ] || fail "the agent turn after the restart never finished"
  pass "that turn ran to its end"
  # The throwaway mail server forgot its mail when it stopped, so anything in it now was sent after the restart.
  now="$(mail_count)"
  [ "$now" = 0 ] || fail "letters were sent again after the restart: $now in the mailbox"
  expect "the database still holds 20 letters" "$(letters_on_record)" 20
  pass "no letter was sent twice"
fi

# ── 9. remove it as documented ───────────────────────────────────────────────────────────────────
if [ "${KEEP:-}" != 1 ]; then
  say "9. Remove everything"
  scripts/dev.sh --down >/dev/null 2>&1
  docker compose --profile self down -v >/dev/null 2>&1
  docker image rm "$COMPOSE_PROJECT_NAME-api:local" "$COMPOSE_PROJECT_NAME-browser:local" "$COMPOSE_PROJECT_NAME-web:local" >/dev/null
  left="$(docker ps --all --quiet --filter "label=com.docker.compose.project=$COMPOSE_PROJECT_NAME"; docker volume ls --quiet --filter "name=^${COMPOSE_PROJECT_NAME}_"; docker network ls --quiet --filter "name=^${COMPOSE_PROJECT_NAME}_"; docker image ls --quiet "$COMPOSE_PROJECT_NAME-*")"
  [ -z "$left" ] || fail "something was left behind: $left"
  pass "no container, volume, network or image is left"
fi

echo
say "Self-host smoke test passed"
