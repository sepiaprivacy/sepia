#!/usr/bin/env bash
# Start Sepia locally.
#   scripts/dev.sh           dev mode: Mailpit catches every letter (http://localhost:8025)
#   scripts/dev.sh --self    self mode: your own mailbox (SMTP/IMAP) and OpenRouter key, web app on :8081
#   scripts/dev.sh --web     dev mode, and also serve the static web export on :8081
#   scripts/dev.sh --down    stop everything (data volumes are kept)
# Checks prerequisites, creates .env from .env.example on first run (generating BETTER_AUTH_SECRET and
# ENCRYPTION_KEY), builds the images and starts the stack in the background.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

mode=dev
web=false
for arg in "$@"; do
  case "$arg" in
    --self) mode=self ;;
    --web) web=true ;;
    --down) docker compose --profile dev --profile self --profile web down; exit 0 ;;
    -h|--help) sed -n '2,8p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $arg (try --help)" >&2; exit 2 ;;
  esac
done

say() { printf '\033[1m%s\033[0m\n' "$*"; }
die() { printf '\033[31merror:\033[0m %s\n' "$*" >&2; exit 1; }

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
get_env() { grep -E "^$1=" .env 2>/dev/null | tail -n1 | cut -d= -f2- || true; }

# ── .env ──────────────────────────────────────────────────────────────────────────────────────────
if [ ! -f .env ]; then
  say "Creating .env from .env.example"
  cp .env.example .env
  chmod 600 .env
  set_env BETTER_AUTH_SECRET "$(openssl rand -hex 32)"
  set_env ENCRYPTION_KEY "$(openssl rand -base64 32)"
  if [ "$mode" = self ]; then
    set_env MODE self
    set_env EXPO_PUBLIC_MODE self
    set_env COMPOSE_PROFILES self
    set_env MAIL_DRIVER smtp
    set_env MAIL_DOMAIN ""
    set_env APP_URL http://localhost:8081
  fi
fi
[ -n "$(get_env BETTER_AUTH_SECRET)" ] || set_env BETTER_AUTH_SECRET "$(openssl rand -hex 32)"
[ -n "$(get_env ENCRYPTION_KEY)" ] || set_env ENCRYPTION_KEY "$(openssl rand -base64 32)"

# The flag wins over whatever .env says, for this run (shell env overrides .env in compose).
if [ "$mode" = self ]; then
  export MODE=self EXPO_PUBLIC_MODE=self MAIL_DRIVER=smtp COMPOSE_PROFILES=self API_BIND=127.0.0.1
  missing=()
  for key in OPENROUTER_API_KEY SMTP_HOST SMTP_USER SMTP_PASS IMAP_HOST IMAP_USER IMAP_PASS SELF_MAILBOX; do
    [ -n "$(get_env "$key")" ] || missing+=("$key")
  done
  if [ "${#missing[@]}" -gt 0 ]; then
    die "self mode needs these in .env: ${missing[*]}. See docs/self-host.md, then run scripts/dev.sh --self again."
  fi
else
  export MODE=dev EXPO_PUBLIC_MODE=dev MAIL_DRIVER=mailpit
  if [ "$web" = true ]; then export COMPOSE_PROFILES=dev,web; else export COMPOSE_PROFILES=dev; fi
  [ -n "$(get_env OPENROUTER_API_KEY)" ] || say "Note: OPENROUTER_API_KEY is empty in .env; the agent and the browser service cannot call models until you set it."
fi

# ── start ─────────────────────────────────────────────────────────────────────────────────────────
say "Starting Sepia (mode: $MODE, profiles: $COMPOSE_PROFILES)"
# Host ports can be moved in .env (POSTGRES_PORT, API_PORT, BROWSER_PORT, WEB_PORT) if something else uses them.
for key in POSTGRES_PORT API_PORT BROWSER_PORT WEB_PORT; do
  value="$(get_env "$key")"
  if [ -n "$value" ] && [ -z "${!key:-}" ]; then export "$key=$value"; fi
done
api_port="${API_PORT:-8787}"
web_port="${WEB_PORT:-8081}"
if ! docker compose up --build --detach --remove-orphans; then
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

echo
say "Sepia is running"
echo "  API          http://localhost:${api_port}   (health: /api/health)"
echo "  Browser svc  http://localhost:${BROWSER_PORT:-8790}/health"
echo "  Postgres     postgres://sepia:***@localhost:${POSTGRES_PORT:-5432}/sepia"
if [ "$MODE" = dev ]; then
  echo "  Mailpit      http://localhost:8025   (every letter lands here)"
  if [ "$web" = true ]; then
    echo "  Web app      http://localhost:${web_port}"
  else
    echo "  Web app      run: pnpm install && pnpm --filter @sepia/app web   (Expo dev server on :8081)"
  fi
  echo "  Fake a broker reply: scripts/reply.sh <ref> \"We have deleted your data.\""
else
  echo "  Web app      http://localhost:${web_port}"
fi
echo "  Website      run: pnpm --filter @sepia/site dev   (sepiaprivacy.com locally, http://localhost:4321)"
echo
echo "  Logs: docker compose logs -f api browser     Stop: scripts/dev.sh --down"
