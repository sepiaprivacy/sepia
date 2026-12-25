#!/usr/bin/env bash
# Makes the store pictures from the running app: a throwaway API with the reviewers' demo account in it, the release build
# on its own simulators, a real sign-in by typing, and one plain frame with one line of text around each screen.
#
#   DATABASE_URL=postgres://…@127.0.0.1:55432/postgres apps/app/store/screenshots/shots.sh
#   --port N       the throwaway API's port, and N+1 (default 8857)
#   --keep         leave the simulators, the build and the captures without a frame (faster next time)
#   --android DIR  frame captures of the Android app instead of making drafts from the iPhone (README.md "Pictures")
#
# Output: ios/1320x2868, ios/1206x2622 and android/1080x2340. Look at every picture before you commit it.
# Needs what ios-sim.sh needs, and Mailpit on this computer. No Apple account. Nothing leaves this computer.
set -euo pipefail
port=8857 keep=false android=''
while [ $# -gt 0 ]; do
  case "$1" in
    --port) port="$2"; shift ;;
    --keep) keep=true ;;
    --android) android="$2"; shift ;;
    *) sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
  esac
  shift
done
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo="$(cd "$here/../../../.." && pwd)"
if [ -n "$android" ]; then
  exec node "$here/frame.mjs" "$android" "$here/android/1080x2340" --size 1080x2340
fi
[ -n "${DATABASE_URL:-}" ] || { echo 'Set DATABASE_URL to a Postgres on this computer.' >&2; exit 2; }
work="$(mktemp -d)"
sim="$repo/apps/app/scripts/ios-sim.sh"
cd "$repo"
REVIEW_EMAIL=store-review@example.com REVIEW_KEY="$(pnpm -s --filter @sepia/api review key)"
export REVIEW_EMAIL REVIEW_KEY CAPTURE_WORK="$work/capture"
mkdir -p "$CAPTURE_WORK"
done_with() {
  status=$?
  # pnpm starts it two processes down, so it is named by its command line: this port's, nobody else's.
  pkill -f "local-stack.ts --port $port " 2>/dev/null || true
  wait "$api" 2>/dev/null || true
  pnpm --filter @sepia/api local-stack --port "$port" --drop >/dev/null || true
  [ "$keep" = true ] || for name in sepia-shots-max sepia-shots; do "$sim" --name "$name" --delete || true; done
  if [ "$status" = 0 ] && [ "$keep" = false ]; then rm -rf "$work"; else echo "Left behind: $work" >&2; fi
}
pnpm --filter @sepia/api local-stack --port "$port" --fresh --set "REVIEW_EMAIL=$REVIEW_EMAIL" --set "REVIEW_KEY=$REVIEW_KEY" > "$work/api.log" 2>&1 &
api=$!
trap done_with EXIT
for _ in $(seq 1 60); do curl -fs "http://localhost:$port/api/health" >/dev/null 2>&1 && break; sleep 1; done
curl -fs "http://localhost:$port/api/health" >/dev/null || { tail -n 20 "$work/api.log" >&2; exit 1; }

shoot() { # simulator name, its model, size
  "$sim" --name "$1" --device "$2" --api "http://localhost:$port"
  udid="$(xcrun simctl list devices available | sed -n "s/^ *$1 (\([0-9A-F-]\{36\}\)).*/\1/p" | head -n1)"
  "$here/capture.sh" "$udid" "$work/$3"
  node "$here/frame.mjs" "$work/$3" "$here/ios/$3" --size "$3"
}
shoot sepia-shots-max 'iPhone 17 Pro Max' 1320x2868
shoot sepia-shots 'iPhone 17' 1206x2622
# Drafts: the same screens without the iPhone's clock. Replace them with captures of the Android app (README.md).
node "$here/frame.mjs" "$work/1206x2622" "$here/android/1080x2340" --size 1080x2340 --cut-bars
