#!/usr/bin/env bash
# Fake a broker's reply to one of your letters (dev mode). It goes through Mailpit like real mail: the reply threads on
# the newest letter with that reference, and the API picks it up within a minute.
#   scripts/reply.sh <ref> "<text>" [from@broker.example]
#   scripts/reply.sh req-1234567890abcdef "We could not find any record of you."
#   MAILPIT_API_URL=http://localhost:8025 scripts/reply.sh ...   (the default)
set -euo pipefail

if [ $# -lt 2 ]; then
  echo "usage: $0 <ref> \"<text>\" [from-address]" >&2
  exit 2
fi

ref="$1"
text="$2"
from="${3:-}"
mailpit="${MAILPIT_API_URL:-http://localhost:8025}"
mailpit="${mailpit%/}"

case "$ref" in ''|*[!A-Za-z0-9-]*) echo "That is not a reference: $ref (it looks like req-1234567890abcdef)" >&2; exit 2 ;; esac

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

# The newest letter with this reference that a customer mailbox sent (Mailpit lists newest first). A reply faked
# earlier carries the same reference in its subject, but starts with "Re:".
found="$(curl -fsS "$mailpit/api/v1/search?limit=50&query=subject%3A%22$ref%22")" || { echo "Mailpit did not answer at $mailpit. Is scripts/dev.sh running?" >&2; exit 1; }
letter="$(printf '%s' "$found" | awk '{ gsub(/\{"ID":/, "\n{\"ID\":"); print }' | grep '^{"ID":' | grep -v '"Subject":"Re:' | head -n1 || true)"
if [ -z "$letter" ]; then
  echo "No letter with the reference $ref is in Mailpit. (A request sent through a web form has no letter to reply to.)" >&2
  exit 1
fi
field() { printf '%s' "$letter" | sed -n "s/$1/\\1/p"; }
message_id="$(field '.*"MessageID":"\([^"]*\)".*')"
mailbox="$(field '.*"From":{[^}]*"Address":"\([^"]*\)".*')"
broker="$(field '.*"To":\[{[^}]*"Address":"\([^"]*\)".*')"
# Kept as Mailpit wrote it (already JSON-escaped), so it goes back into the body below unchanged.
subject="$(field '.*"Subject":"\(.*\)","Created":.*')"

body="{\"From\":{\"Email\":$(json_str "${from:-$broker}")},\"To\":[{\"Email\":$(json_str "$mailbox")}],\"Subject\":\"Re: $subject\",\"Text\":$(json_str "$text"),\"Headers\":{\"In-Reply-To\":\"<$message_id>\",\"References\":\"<$message_id>\"}}"

curl -fsS -X POST "$mailpit/api/v1/send" -H 'content-type: application/json' --data-binary "$body" >/dev/null
echo "Sent a reply from ${from:-$broker} to $mailbox. The API reads it within a minute."
