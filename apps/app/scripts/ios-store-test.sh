#!/usr/bin/env bash
# Try purchases on an iPhone simulator without any store account: the real app, Apple's local StoreKit environment with
# the two plans (storekit/Sepia.storekit), the real API and a stand-in for RevenueCat. storekit/README.md says what this
# proves and what it cannot.
#
#   1. DATABASE_URL=postgres://… pnpm --filter @sepia/api local-stack --port 8797 --store      in another terminal
#   2. apps/app/scripts/ios-store-test.sh                build the app for it, run every purchase test
#
#   --today CODE      today's state instead: against a local-stack without --store, with the access code it printed
#   --people CODE     the access code local-stack printed: also buys behind a free plan for more people
#   --only NAME       one test, such as testAskToBuy
#   --skip-build      the app that is built already
#   --port PORT       the port of local-stack (default 8797; the stand-in is on PORT+2)
#   --name NAME       the simulator (default sepia-store)
#   --shots DIR       keep a screenshot of every step there
#   --delete          delete the simulator and the build output, and stop
set -euo pipefail

APP="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
port=8797 name=sepia-store only='' build=true shots='' today='' people='' failed=false
while [ $# -gt 0 ]; do
  case "$1" in
    --people) people="$2"; shift ;;
    --only) only="$2"; shift ;;
    --today) today="$2"; only=testNothingForSaleYet; shift ;;
    --skip-build) build=false ;;
    --port) port="$2"; shift ;;
    --name) name="$2"; shift ;;
    --shots) shots="$2"; shift ;;
    --delete) rm -rf "$APP/ios/build/store-test"; exec "$APP/scripts/ios-sim.sh" --name "$name" --delete ;;
    -h|--help) sed -n '2,18p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Unknown option: $1 (try --help)" >&2; exit 2 ;;
  esac
  shift
done
api="http://localhost:$port" store="http://localhost:$((port + 2))"
curl -fs "$api/api/health" >/dev/null || { echo "No API at $api. Start local-stack with --store first." >&2; exit 1; }
[ -n "$today" ] || curl -fs "$store/log" >/dev/null || { echo "No stand-in at $store. local-stack needs --store." >&2; exit 1; }

# The key names no account: the stand-in takes any, and the SDK only looks at how it begins.
if [ "$build" = true ]; then
  EXPO_PUBLIC_REVENUECAT_IOS_KEY=appl_local EXPO_PUBLIC_REVENUECAT_PROXY="$store" "$APP/scripts/ios-sim.sh" --name "$name" --api "$api" --build-only
fi
udid="$(xcrun simctl list devices available | sed -n "s/^ *$name (\([0-9A-F-]\{36\}\)).*/\1/p" | head -n1)"
xcrun simctl bootstatus "$udid" -b >/dev/null
# A test project of its own, made here and never committed: `expo prebuild` writes the app's project again and again.
# Needs the gem that CocoaPods is made with (`gem install xcodeproj`).
work="$APP/ios/build/store-test"
mkdir -p "$work" ${shots:+"$shots"}
ruby - "$work/StoreTest.xcodeproj" "$APP/storekit" <<'RUBY'
require 'fileutils'
require 'xcodeproj'
path, files = ARGV
FileUtils.rm_rf(path)
project = Xcodeproj::Project.new(path)
target = project.new_target(:ui_test_bundle, 'StoreTest', :ios, '16.4')
group = project.new_group('StoreTest', files)
target.add_file_references([group.new_file('PurchaseTests.swift')])
target.add_resources([group.new_file('Sepia.storekit')])
target.build_configurations.each do |c|
  c.build_settings.merge!('PRODUCT_BUNDLE_IDENTIFIER' => 'com.sepiaprivacy.app.storetest', 'GENERATE_INFOPLIST_FILE' => 'YES', 'SWIFT_VERSION' => '5.0',
                          'INFOPLIST_KEY_NSAppTransportSecurity_NSAllowsLocalNetworking' => 'YES', 'CODE_SIGN_IDENTITY' => '-', 'CODE_SIGN_STYLE' => 'Manual', 'DEVELOPMENT_TEAM' => '')
end
project.save
scheme = Xcodeproj::XCScheme.new
scheme.add_test_target(target)
scheme.save_as(path, 'StoreTest')
RUBY
xcodebuild build-for-testing -project "$work/StoreTest.xcodeproj" -scheme StoreTest -destination "id=$udid" -derivedDataPath "$work/derived" > "$work/build.log" 2>&1 ||
  { grep -E 'error:' "$work/build.log" | head -n 20 >&2; echo "The test did not build: $work/build.log" >&2; exit 1; }

# The runner is started by hand: `xcodebuild test` waits for ever on a macOS newer than its Xcode ("The test runner hung
# before establishing connection", Xcode 26.3 on macOS 27).
xcrun simctl install "$udid" "$work/derived/Build/Products/Debug-iphonesimulator/StoreTest-Runner.app"
# Every test with a new install and a store that remembers no purchase: it is started again without its records. Its process
# is a child of this simulator's own launchd, so no other simulator is touched.
data="$HOME/Library/Developer/CoreSimulator/Devices/$udid/data"
sim="$(pgrep -f "launchd_sim .*$udid" | head -n1)"
: > "$work/test.log"
app="$APP/ios/build/sim/Build/Products/Release-iphonesimulator/Sepia.app"
# Where the simulator's store reads test plans. A new simulator makes the folder's container a moment after its store first
# starts, and has no Octane in it yet: the test makes that one.
store_folder() {
  local d
  for _ in $(seq 1 30); do
    for d in "$data"/Containers/Shared/AppGroup/*; do
      [ "$(plutil -extract MCMMetadataIdentifier raw "$d/.com.apple.mobile_container_manager.metadata.plist" 2>/dev/null)" != group.com.apple.storekit ] || { echo "$d"; return; }
    done
    sleep 1
  done
  echo "This simulator's store has no folder: $data" >&2
  return 1
}
for test in ${only:-$(sed -n 's/^  func \(test[A-Za-z]*\)().*/\1/p' "$APP/storekit/PurchaseTests.swift")}; do
  # Before the app is removed: with it would go the plans of the last test, which stay for sale for whoever wants to try them.
  if [ "$test" = testNothingForSaleYet ] && [ -z "$today" ]; then echo "skipped $test (--today)"; continue; fi
  if [ "$test" = testBuyBehindABiggerFreePlan ] && [ -z "$people" ]; then echo "skipped $test (--people)"; continue; fi
  xcrun simctl uninstall "$udid" com.sepiaprivacy.app || true
  xcrun simctl spawn "$udid" launchctl kickstart -k user/foreground/com.apple.storekitd >/dev/null 2>&1 || true
  [ -z "$sim" ] || pkill -P "$sim" -f ASOctaneSupportXPCService || true
  rm -f "$data"/Containers/Data/System/*/Documents/Persistence/store.db*
  xcrun simctl install "$udid" "$app"
  plans="$(store_folder)/Documents/Persistence/Octane/com.sepiaprivacy.app"
  SIMCTL_CHILD_API="$api" SIMCTL_CHILD_STORE="$store" SIMCTL_CHILD_SHOTS="$shots" SIMCTL_CHILD_ONLY="$test" SIMCTL_CHILD_PLANS="$plans" SIMCTL_CHILD_CODE="$today" SIMCTL_CHILD_PEOPLE_CODE="$people" \
    xcrun simctl launch --console --terminate-running-process "$udid" com.sepiaprivacy.app.storetest.xctrunner > "$work/$test.log" 2>&1 || true
  cat "$work/$test.log" >> "$work/test.log"
  # The end of the runner is the end of the test, however it ended: only a "passed" counts.
  if grep -qE "Test Case .*$test\]' passed" "$work/$test.log"; then echo "passed  $test"; else
    echo "FAILED  $test  $(grep -m1 -oE 'error: .*' "$work/$test.log" | sed 's/.* : //')"
    failed=true
  fi
done
[ "$failed" = false ] || { echo "Everything they said: $work" >&2; exit 1; }
