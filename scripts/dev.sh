#!/usr/bin/env bash
# Start Sepia locally.
#   scripts/dev.sh                       dev mode: Mailpit catches every letter (http://localhost:8025)
#   scripts/dev.sh --audit               just see where you are listed: no mailbox, no model key, nothing is sent
#   scripts/dev.sh --audit --docker-browser  the same with the browser inside Docker, which most of the sites turn away
#   scripts/dev.sh --self                self mode: your own mailbox (SMTP/IMAP) and model, web app on :8081
#   scripts/dev.sh --self --own-browser  self mode, reading sites with a browser installed on this computer (needs uv)
#   scripts/dev.sh --web                 dev mode, and also serve the static web export on :8081
#   scripts/dev.sh --down                stop everything (data volumes are kept)
# Checks prerequisites, creates .env from .env.example on first run (generating the secrets), builds the images and
# starts the stack in the background. Safe to run again: after an update it rebuilds what changed.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

mode=dev
self_flag=false
web=false
own_browser=false
audit=false
was_audit=false
docker_browser=false
down=false
own_pidfile=.data/own-browser.pid
own_log=.data/own-browser.log

say() { printf '\033[1m%s\033[0m\n' "$*"; }
warn() { printf '\033[33mnote:\033[0m %s\n' "$*"; }
die() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }

# The browser service started by --own-browser runs on this computer, outside Docker; stop it with the stack.
# own_pid prints its process id, and fails when it is not running. The pid file alone is not proof: after a reboot
# or a crash the same number can belong to any other program, which must be neither trusted nor stopped. (-ww: the
# whole command line, or a long path in front cuts off the part we look for.)
own_pid() {
  local pid
  [ -f "$own_pidfile" ] || return 1
  pid="$(cat "$own_pidfile" 2>/dev/null || true)"
  case "$pid" in ''|*[!0-9]*) return 1 ;; esac
  kill -0 "$pid" 2>/dev/null || return 1
  case "$(ps -ww -p "$pid" -o command= 2>/dev/null || true)" in *'uvicorn app.main:app'*) ;; *) return 1 ;; esac
  printf '%s' "$pid"
}
stop_own_browser() {
  local pid
  if pid="$(own_pid)"; then
    kill "$pid" 2>/dev/null || true
    # Wait until it is gone, so a restart finds its port free.
    for _ in $(seq 1 50); do kill -0 "$pid" 2>/dev/null || break; sleep 0.2; done
  fi
  rm -f "$own_pidfile"
}

for arg in "$@"; do
  case "$arg" in
    --self) mode=self; self_flag=true ;;
    --audit) mode=self; audit=true ;;
    --docker-browser) docker_browser=true ;;
    --web) web=true ;;
    --own-browser) own_browser=true ;;
    --down) down=true ;;
    -h|--help) sed -n '2,11p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $arg (try --help)" >&2; exit 2 ;;
  esac
done

[ "$audit" = false ] || [ "$self_flag" = false ] || { echo "Choose one: --audit (search only) or --self (everything)." >&2; exit 2; }
[ "$docker_browser" = false ] || { [ "$audit" = true ] && [ "$own_browser" = false ]; } || { echo "--docker-browser goes with --audit, and without --own-browser." >&2; exit 2; }

get_env() { grep -E "^$1=" .env 2>/dev/null | tail -n1 | cut -d= -f2- || true; }
# from_env <key>: the value this run uses: the shell's, else .env's.
from_env() { local v="${!1:-}"; [ -n "$v" ] || v="$(get_env "$1")"; printf '%s' "$v"; }

# ── one install per person ────────────────────────────────────────────────────────────────────────
# Docker keeps containers and data by project name, not by folder. Two copies of Sepia under one name would share a
# database: starting the second would replace the first one's containers and open its data with the wrong key.
project="$(from_env COMPOSE_PROJECT_NAME)"; project="${project:-sepia}"
# other_install: the folder of another copy of Sepia whose containers use this project name. A folder that is gone
# was moved or renamed, so it is not another copy.
other_install() {
  local dir
  while IFS= read -r dir; do
    if [ -n "$dir" ] && [ -d "$dir" ] && ! [ "$dir" -ef "$ROOT" ]; then printf '%s' "$dir"; return 0; fi
  done < <(docker ps --all --filter "label=com.docker.compose.project=$project" --format '{{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null)
}
# copied_from: the folder this one was copied from, .env and all, while that install still exists under the same name.
# When it is stopped it has no containers for other_install to find, but its database would be opened from here.
copied_from() {
  local dir name
  dir="$(get_env SEPIA_INSTALL_DIR)"
  [ -n "$dir" ] && [ -f "$dir/.env" ] && ! [ "$dir" -ef "$ROOT" ] || return 0
  name="$(grep -E '^COMPOSE_PROJECT_NAME=' "$dir/.env" | tail -n1 | cut -d= -f2- || true)"
  [ "${name:-sepia}" != "$project" ] || printf '%s' "$dir"
}
# audit_on: is this install an audit only? As the API reads the setting (apps/api/src/env.ts): 0, off, false, no and
# empty are "no".
audit_on() { case "$(get_env AUDIT_ONLY | tr '[:upper:]' '[:lower:]')" in 1|on|true|yes) return 0 ;; *) return 1 ;; esac; }
second_install="Each install needs a name and ports of its own. See 'A household' in docs/self-host.md."

if [ "$down" = true ]; then
  other="$(other_install)"
  [ -z "$other" ] || die "The Docker project '$project' belongs to the copy of Sepia in $other. Nothing was stopped. Run scripts/dev.sh --down there."
  stop_own_browser
  docker compose --profile dev --profile self --profile web down
  exit 0
fi

# ── prerequisites ─────────────────────────────────────────────────────────────────────────────────
command -v docker >/dev/null 2>&1 || die "Docker is not installed. Get Docker Desktop (macOS/Windows) or Docker Engine (Linux)."
docker compose version >/dev/null 2>&1 || die "Docker Compose v2 is missing ('docker compose'). Update Docker."
docker info >/dev/null 2>&1 || die "Docker is installed but not running. Start Docker Desktop (or 'sudo systemctl start docker')."
command -v openssl >/dev/null 2>&1 || die "openssl is needed to generate secrets."
command -v curl >/dev/null 2>&1 || die "curl is needed for the health check."
[ -f services/browser/Dockerfile ] || die "services/browser/Dockerfile is missing; the browser service has not been added yet."

compose_minor="$(docker compose version --short 2>/dev/null | sed 's/^v//' | awk -F. '{ printf "%d%03d", $1, $2 }')"
if [ -n "$compose_minor" ] && [ "$compose_minor" -lt 2024 ]; then
  die "Docker Compose 2.24 or newer is required (found $(docker compose version --short))."
fi

# set_env KEY VALUE — replace KEY=... in .env (portable across GNU and BSD sed by rewriting through awk)
set_env() {
  local key="$1" value="$2" tmp
  tmp="$(mktemp)"
  awk -v k="$key" -v v="$value" 'BEGIN { done = 0 }
    $0 ~ "^" k "=" { print k "=" v; done = 1; next }
    { print }
    END { if (!done) print k "=" v }' .env > "$tmp"
  cat "$tmp" > .env
  rm -f "$tmp"
}

other="$(other_install)"
[ -z "$other" ] || die "The Docker project '$project' belongs to the copy of Sepia in $other. $second_install"
other="$(copied_from)"
[ -z "$other" ] || die "This folder is a copy of the install in $other, with the same name and database ('$project'). $second_install If this folder is meant to replace that one, move the other one away first."

# ── .env ──────────────────────────────────────────────────────────────────────────────────────────
if [ ! -f .env ]; then
  # A new .env means a new ENCRYPTION_KEY. Data left by another install could not be read with it.
  if [ "$mode" = self ] && [ -n "$(docker volume ls --quiet --filter "name=^${project}_pgdata\$" 2>/dev/null)" ]; then
    die "Docker already holds a Sepia database under the project name '$project' (volume ${project}_pgdata), but there is no .env here. If it is yours, put its .env back: without that key its data cannot be read. If this install is for another person: $second_install"
  fi
  say "Creating .env from .env.example"
  cp .env.example .env
  chmod 600 .env
  set_env BETTER_AUTH_SECRET "$(openssl rand -hex 32)"
  set_env ENCRYPTION_KEY "$(openssl rand -base64 32)"
  # A name or a port given on the command line of the first run is kept, so later runs need only the plain command.
  for key in COMPOSE_PROJECT_NAME POSTGRES_PORT API_PORT BROWSER_PORT WEB_PORT OWN_BROWSER_PORT; do
    [ -z "${!key:-}" ] || set_env "$key" "${!key}"
  done
  if [ "$mode" = self ]; then
    set_env MODE self
    set_env EXPO_PUBLIC_MODE self
    set_env COMPOSE_PROFILES self
    set_env MAIL_DRIVER smtp
    set_env MAIL_DOMAIN ""
    # People-search sites: submit an opt-out only for listings you confirmed as yours (docs/self-host.md).
    set_env PEOPLE_SEARCH_MODE approve
  fi
fi
[ -n "$(get_env BETTER_AUTH_SECRET)" ] || set_env BETTER_AUTH_SECRET "$(openssl rand -hex 32)"
[ -n "$(get_env ENCRYPTION_KEY)" ] || set_env ENCRYPTION_KEY "$(openssl rand -base64 32)"

# After an update .env.example may list settings an older .env does not have. They fall back to their defaults;
# say so instead of leaving the person to find out.
new_keys="$(comm -23 <(grep -oE '^[A-Z][A-Z0-9_]+=' .env.example | sort -u) <(grep -oE '^[A-Z][A-Z0-9_]+=' .env | sort -u) | tr -d '=' | tr '\n' ' ')"
if [ -n "${new_keys// /}" ]; then
  warn ".env.example has settings your .env does not: ${new_keys}"
  echo "      They use their defaults. See .env.example for what each does, and CHANGELOG.md for what changed."
fi

# The flag wins over whatever .env says, for this run (shell env overrides .env in compose).
if [ "$mode" = self ]; then
  # Whose .env this is: a copy of the folder is then not taken for the install itself (copied_from, above).
  [ "$(get_env SEPIA_INSTALL_DIR)" = "$ROOT" ] || set_env SEPIA_INSTALL_DIR "$ROOT"
  export MODE=self EXPO_PUBLIC_MODE=self MAIL_DRIVER=smtp COMPOSE_PROFILES=self API_BIND=127.0.0.1
  # Self mode has no sign-in: the API asks for this token on every request and the web app is built with it.
  [ -n "$(get_env SELF_API_TOKEN)" ] || set_env SELF_API_TOKEN "$(openssl rand -hex 32)"
  # The addresses in .env follow the ports, or the web app would call a port nothing listens on. Only an address of
  # the form http://localhost:<port> is changed: any other one was chosen by the person.
  follow_port() { # <port> <address key>...
    local port="$1" key
    shift
    for key in "$@"; do
      if [[ "$(get_env "$key")" =~ ^(http://localhost:[0-9]+/?)?$ ]]; then set_env "$key" "http://localhost:$port"; fi
    done
  }
  port="$(from_env API_PORT)"; follow_port "${port:-8787}" PUBLIC_URL EXPO_PUBLIC_API_URL
  port="$(from_env WEB_PORT)"; follow_port "${port:-8081}" APP_URL
  missing=()
  if [ "$audit" = true ]; then
    # Written to .env, so a plain 'docker compose up -d' or a restart stays an audit too. The API reads it.
    [ -z "$(get_env SMTP_HOST)" ] || warn "This install has a mailbox. Letters, replies and forms stop until you run scripts/dev.sh --self again."
    set_env AUDIT_ONLY 1
  else
    for key in SMTP_HOST SMTP_USER SMTP_PASS IMAP_HOST IMAP_USER IMAP_PASS SELF_MAILBOX; do
      [ -n "$(get_env "$key")" ] || missing+=("$key")
    done
    # A model: an OpenRouter key, or your own OpenAI-compatible server (MODEL_BASE_URL) and the model it should use.
    if [ -n "$(get_env MODEL_BASE_URL)" ]; then
      [ -n "$(get_env AGENT_MODEL)" ] || missing+=("AGENT_MODEL (a model your MODEL_BASE_URL server has)")
    else
      [ -n "$(get_env OPENROUTER_API_KEY)" ] || missing+=("OPENROUTER_API_KEY (or MODEL_BASE_URL for a local model)")
    fi
    if [ "${#missing[@]}" -gt 0 ]; then
      die "self mode needs these in .env: ${missing[*]}. See docs/self-host.md, then run scripts/dev.sh --self again. Only want to see where you are listed? scripts/dev.sh --audit needs none of them."
    fi
    # Everything is there, so an install that was an audit becomes the full one, with the same data.
    if audit_on; then say "Removal is on from now: this install was an audit only"; was_audit=true; fi
    [ -z "$(get_env AUDIT_ONLY)" ] || set_env AUDIT_ONLY ""
  fi
else
  [ "$own_browser" = false ] || die "--own-browser goes with --self or --audit."
  ! audit_on || die "This install is an audit only (AUDIT_ONLY in .env). Start it with scripts/dev.sh --audit, or with --self to turn everything on."
  export MODE=dev EXPO_PUBLIC_MODE=dev MAIL_DRIVER=mailpit
  if [ "$web" = true ]; then export COMPOSE_PROFILES=dev,web; else export COMPOSE_PROFILES=dev; fi
  [ -n "$(get_env OPENROUTER_API_KEY)$(get_env MODEL_BASE_URL)" ] || say "Note: OPENROUTER_API_KEY is empty in .env; the agent and the browser service cannot call models until you set it (or MODEL_BASE_URL)."
fi

# ── your own browser (optional) ───────────────────────────────────────────────────────────────────
# Many people-search sites turn away the browser inside Docker. This starts the same browser service on this
# computer instead, driving a browser you have installed, in a profile of its own and a visible window.
start_own_browser() {
  command -v uv >/dev/null 2>&1 || die "--own-browser needs uv (https://docs.astral.sh/uv/). Install it, then run this again."
  local port bind docker_os
  port="$(from_env OWN_BROWSER_PORT)"; port="${port:-8791}"
  # Docker Desktop (macOS, Windows) reaches this computer's 127.0.0.1 as host.docker.internal. Docker Engine on
  # Linux reaches it at the bridge address instead, so listen there: containers can connect, the network cannot.
  bind=127.0.0.1
  docker_os="$(docker info --format '{{.OperatingSystem}}' 2>/dev/null || true)"
  if [ "$(uname -s)" = Linux ] && [ "$docker_os" != "Docker Desktop" ]; then
    bind="$(docker network inspect bridge --format '{{(index .IPAM.Config 0).Gateway}}' 2>/dev/null || true)"
    [ -n "$bind" ] || die "Could not find the Docker bridge address. Start the browser service yourself (docs/self-host.md)."
  fi
  mkdir -p .data
  # Always a fresh start: one left from an earlier run may have been started with settings .env no longer has.
  stop_own_browser
  say "Starting the browser service on this computer (${bind}:${port})"
  (cd services/browser && uv sync --quiet) || die "uv sync failed in services/browser."
  # One browser profile per install: it holds the cookies of one person's searches, and a browser cannot open a
  # profile that another one is using.
  local profile
  profile="$(from_env BROWSER_OWN_PROFILE_DIR)"
  [ -n "$profile" ] || [ "$project" = sepia ] || profile="$HOME/.sepia/browser-profile-$project"
  # Only the settings the browser service needs, as in docker-compose.yml. MODE=self makes it refuse addresses on
  # this computer and network unless BROWSER_BLOCK_PRIVATE says otherwise. Inside Docker the model server is
  # host.docker.internal; from here it is this computer.
  local model_url
  model_url="$(from_env MODEL_BASE_URL | sed 's/host\.docker\.internal/127.0.0.1/')"
  (
    cd services/browser
    # The service writes its own process id before it starts, so the pid file never names a process that is not
    # (yet) the service.
    # shellcheck disable=SC2016  # $$ and the arguments are for the inner shell
    MODE=self BROWSER_PROVIDER=own BROWSER_BLOCK_PRIVATE="$(from_env BROWSER_BLOCK_PRIVATE)" BROWSER_ALLOWED_HOSTS="$(from_env BROWSER_ALLOWED_HOSTS)" \
      OPENROUTER_API_KEY="$(from_env OPENROUTER_API_KEY)" MODEL_BASE_URL="$model_url" MODEL_API_KEY="$(from_env MODEL_API_KEY)" \
      BROWSER_MODEL="$(from_env BROWSER_MODEL)" BROWSER_OWN_PROFILE_DIR="$profile" \
      BROWSER_EXECUTABLE_PATH="$(from_env BROWSER_EXECUTABLE_PATH)" BROWSER_PERSON_WAIT_SECONDS="$(from_env BROWSER_PERSON_WAIT_SECONDS)" \
      nohup sh -c 'echo $$ > "$0.tmp" && mv "$0.tmp" "$0" && exec uv run uvicorn app.main:app --host "$1" --port "$2"' \
      "$ROOT/$own_pidfile" "$bind" "$port" > "$ROOT/$own_log" 2>&1 &
  )
  local own_ok=false
  for _ in $(seq 1 60); do
    if [ -f "$own_pidfile" ]; then
      # It must be our process that answers: if it has exited (say the port was taken), whatever answers there is
      # something else.
      own_pid >/dev/null || break
      if curl -fsS "http://${bind}:${port}/health" >/dev/null 2>&1; then own_ok=true; break; fi
    fi
    sleep 0.5
  done
  if [ "$own_ok" != true ]; then
    stop_own_browser
    die "The browser service did not start. See $own_log (if the port is taken, set OWN_BROWSER_PORT in .env)."
  fi
  export COMPOSE_BROWSER_URL="http://host.docker.internal:${port}"
}
# The audit is worth little without it, so there it is on when it can be. Why it cannot be, in one plain sentence.
# Which browsers count is the service's own answer (app/providers.py), not a second list here.
no_own_browser() {
  command -v uv >/dev/null 2>&1 || { echo "uv is not installed. Install it (https://docs.astral.sh/uv/), then run this again."; return; }
  if [ "$(uname -s)" = Linux ] && [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then echo "This session has no screen to show a browser window on."; return; fi
  (cd services/browser && uv sync --quiet) >&2 || { echo "uv could not set up the browser service (the lines above say why)."; return; }
  (cd services/browser && uv run python -c 'import sys; from app.providers import find_own_browser; find_own_browser(sys.argv[1])' "$1") >/dev/null 2>&1 \
    || echo "No supported browser was found on this computer. Install Google Chrome, Brave, Microsoft Edge or BrowserOS, then run this again."
}
if [ "$audit" = true ] && [ "$own_browser" = false ] && [ "$docker_browser" = false ]; then
  why_not="$(no_own_browser "$(from_env BROWSER_EXECUTABLE_PATH)")"
  if [ -z "$why_not" ]; then own_browser=true; else
    warn "$why_not"
    echo "      For now Sepia reads the sites with the browser inside Docker. Most of them turn that one away."
  fi
fi
# Without --own-browser the API uses the one inside Docker: a service left from an earlier run has nothing to do.
if [ "$own_browser" = true ]; then start_own_browser; else stop_own_browser; fi

# ── start ─────────────────────────────────────────────────────────────────────────────────────────
version="$(sed -n 's/^  "version": "\(.*\)",$/\1/p' package.json | head -n1)"
commit="$(git rev-parse --short HEAD 2>/dev/null || true)"
say "Starting Sepia ${version:-} ${commit:+(${commit}) }(mode: $MODE$([ "$audit" = false ] || printf ', audit only'), profiles: $COMPOSE_PROFILES)"
# Host ports can be moved in .env (POSTGRES_PORT, API_PORT, BROWSER_PORT, WEB_PORT) if something else uses them.
for key in POSTGRES_PORT API_PORT BROWSER_PORT WEB_PORT; do
  value="$(get_env "$key")"
  if [ -n "$value" ] && [ -z "${!key:-}" ]; then export "$key=$value"; fi
done
api_port="${API_PORT:-8787}"
web_port="${WEB_PORT:-8081}"
# An audit with your own browser needs no browser container, and that is the largest image to build.
services=()
if [ "$audit" = true ] && [ "$own_browser" = true ]; then services=(--no-deps postgres api web); fi
if ! docker compose up --build --detach --remove-orphans ${services[@]+"${services[@]}"}; then
  die "docker compose up failed. If a port is already in use (e.g. a local Postgres on 5432), set POSTGRES_PORT / API_PORT / BROWSER_PORT / WEB_PORT in .env."
fi

say "Waiting for the API to become healthy"
for _ in $(seq 1 90); do
  if curl -fsS "http://localhost:${api_port}/api/health" >/dev/null 2>&1; then
    ok=true; break
  fi
  sleep 2
done
if [ "${ok:-false}" != true ]; then
  docker compose ps
  die "The API did not answer on http://localhost:${api_port}/api/health. Check: docker compose logs api"
fi

# self: the API tries your mailbox when it starts. Say now if it does not work, not after a week of silence.
mailbox=""
if [ "$MODE" = self ] && [ "$audit" = false ]; then
  for _ in $(seq 1 20); do
    status="$(curl -fsS "http://localhost:${api_port}/api/health" 2>/dev/null | grep -o '"mail":{[^}]*}' || true)"
    case "$status" in
      *'"ok":true'*) mailbox="working"; break ;;
      *'"ok":false'*) mailbox="NOT working"; break ;;
    esac
    sleep 2
  done
fi

if [ "$audit" = true ]; then
  echo
  say "Sepia is running, as an audit only"
  echo "  Open         http://localhost:${web_port}   and type your name and where you live. The search takes a few minutes."
  if [ "$own_browser" = true ]; then
    echo "  Browser      your own, in a window of its own that opens and closes by itself (log: $own_log)"
  else
    echo "  Browser      the one inside Docker"
  fi
  echo "  Nothing is sent or submitted to anyone. Your name and place are typed into the sites that are searched."
  echo
  echo "  Want them to remove you? Add a mailbox and a model to .env (docs/self-host.md), then:"
  echo "    scripts/dev.sh --self$([ "$own_browser" = false ] || printf ' --own-browser')"
  echo "  What you see now stays. Listings you said are you get their opt-out once you approve in the app."
  echo
  echo "  Logs: docker compose logs -f api     Stop: scripts/dev.sh --down"
  exit 0
fi

echo
say "Sepia is running"
echo "  API          http://localhost:${api_port}   (health: /api/health)"
if [ "$own_browser" = true ]; then
  echo "  Browser svc  your own browser, on this computer (log: $own_log)"
else
  echo "  Browser svc  http://localhost:${BROWSER_PORT:-8790}/health"
fi
echo "  Postgres     postgres://sepia:***@localhost:${POSTGRES_PORT:-5432}/sepia"
if [ "$MODE" = dev ]; then
  echo "  Mailpit      http://localhost:8025   (every letter lands here)"
  if [ "$web" = true ]; then
    echo "  Web app      http://localhost:${web_port}"
  else
    echo "  Web app      run: pnpm install && pnpm --filter @sepia/app web   (Expo dev server on :8081)"
  fi
  echo "  Fake a broker reply: scripts/reply.sh <ref> \"We have deleted your data.\""
  echo "  Website      run: pnpm --filter @sepia/site dev   (the marketing site, http://localhost:4321)"
else
  echo "  Web app      http://localhost:${web_port}"
  echo "  Mailbox      ${mailbox:-not checked yet (see the web app)}"
  if [ "$mailbox" = "NOT working" ]; then
    warn "Sepia could not log in to your mailbox. The web app shows which setting to check, and so does:"
    echo "        docker compose logs api | grep 'mailbox problem'"
  fi
fi
if [ "$was_audit" = true ]; then
  echo
  echo "  Your details, listings and answers from the audit are still there. Listings you said are you get their opt-out"
  echo "  once you approve the first letters in the app, or now if you approved them before."
fi
echo
echo "  Logs: docker compose logs -f api browser     Stop: scripts/dev.sh --down"
