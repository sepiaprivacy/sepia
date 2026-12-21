#!/usr/bin/env bash
# Inject a fake broker reply into a request (dev mode only): POST /api/dev/reply
#   scripts/reply.sh <ref> "<text>" [from@broker.example]
#   API_URL=http://localhost:8787 scripts/reply.sh BH-1234 "We could not find any record of you."
set -euo pipefail

if [ $# -lt 2 ]; then
  echo "usage: $0 <ref> \"<text>\" [from-address]" >&2
  exit 2
fi

ref="$1"
text="$2"
from="${3:-}"
api="${API_URL:-http://localhost:8787}"

# Minimal JSON string escaping (backslash, quote, control characters we expect in typed text).
json_str() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  s="${s//$'\n'/\\n}"
  s="${s//$'\r'/\\r}"
  s="${s//$'\t'/\\t}"
  printf '"%s"' "$s"
}

body="{\"ref\":$(json_str "$ref"),\"text\":$(json_str "$text")"
if [ -n "$from" ]; then body="$body,\"from\":$(json_str "$from")"; fi
body="$body}"

curl -fsS -X POST "$api/api/dev/reply" \
  -H 'content-type: application/json' \
  --data-binary "$body"
echo
