#!/bin/bash
# Run an installed Release fixture, or rescore a saved accessibility snapshot.
set -euo pipefail
case ${1:-} in
    ios) id=dev.legend.list.coverage ;;
    android) id=${ANDROID_FIXTURE_ID:-dev.legend.list.rewritefixture} ;;
    --snapshot) snapshot=$(cat "${2:?Pass the snapshot path}") ;;
    *) echo "Use ios, android or --snapshot FILE" >&2; exit 2 ;;
esac
if [[ $1 != --snapshot ]]; then
    : "${BOUND:?Pass the agent-device command bound to the selected simulator or emulator}"
    "$BOUND" open "$id" --relaunch --no-snapshot --wait 15000 >/dev/null
    "$BOUND" wait text 'Matrix complete' 118000 >/dev/null || { "$BOUND" snapshot >&2; exit 1; }
    snapshot=$("$BOUND" snapshot --force-full)
fi
printf '%s\n' "$snapshot"
require_result() {
    grep -Fq "\"$1\"" <<<"$snapshot" || { echo "Missing result: $1" >&2; exit 1; }
}
require_result 'Matrix complete 16/16 failures=0'
for scenario in chat feed markdown code; do
    for input in data source; do
        for adapter in fallback sync; do
            require_result "$scenario $input $adapter OK"
        done
    done
done
