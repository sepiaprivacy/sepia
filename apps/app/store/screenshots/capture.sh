#!/usr/bin/env bash
# Signs in to the demo account in the app on a running simulator, by typing, and photographs the screens (capture/Tests).
#
#   REVIEW_EMAIL=… REVIEW_KEY=… capture.sh <simulator id> <output folder> [test name, default testScreens]
set -euo pipefail
udid="$1" out="$2" test="${3:-testScreens}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="${CAPTURE_WORK:-$(mktemp -d)}"
mkdir -p "$out"
# The clock Apple uses, full signal and battery: nothing of this computer is in the pictures.
xcrun simctl status_bar "$udid" override --time 9:41 --batteryState discharging --batteryLevel 100 --cellularMode active --cellularBars 4 --wifiBars 3 --operatorName ''
xcodebuild build-for-testing -project "$here/capture/Capture.xcodeproj" -scheme Capture -destination "id=$udid" -derivedDataPath "$work" CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= > "$work/build.log" 2>&1 || { tail -n 30 "$work/build.log" >&2; exit 1; }
export TEST_RUNNER_OUT="$out" TEST_RUNNER_REVIEW_EMAIL="$REVIEW_EMAIL" TEST_RUNNER_REVIEW_KEY="$REVIEW_KEY"
xcodebuild test-without-building -xctestrun "$work"/Build/Products/*.xctestrun -destination "id=$udid" -only-testing:"Capture/Capture/$test" > "$work/test.log" 2>&1 &
run=$!
# Xcode 26.3 on a newer macOS starts the test runner stopped and does not always let it go. This does, on this simulator only.
while kill -0 "$run" 2>/dev/null; do
  sleep 3
  for pid in $(pgrep -f "$udid/.*Capture-Runner.app/Capture-Runner" || true); do
    case "$(ps -o stat= -p "$pid")" in T*) kill -CONT "$pid" ;; esac
  done
done
wait "$run" || { grep -E 'error:|never showed|nothing to tap|no field' "$work/test.log" | cut -c1-400 | head -n 10 >&2; echo "Everything it said: $work/test.log" >&2; exit 1; }
grep SCRAMBLED "$work/test.log" || true
echo "Captured into $out"
