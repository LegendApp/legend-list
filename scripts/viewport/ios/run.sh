#!/bin/bash
# Start only after obtaining a bound session. This runner never owns the lease.
set -euo pipefail
: "${BOUND:?Pass the agent-device command bound to the selected iOS Simulator}"
app=${1:?Pass the built ListCoverage.app}
test -f "$app/ListCoverage"
"$BOUND" open --no-snapshot --wait 15000 >/dev/null
"$BOUND" install "$app" >/dev/null
"$BOUND" open dev.legend.list.coverage --relaunch --wait 10000 >/dev/null
screen() {
    "$BOUND" snapshot | cut -c1-350 | sed -n '1,15p'
}
if [[ ${2:-} == --precision ]]; then
    for arm in base rewrite; do
        "$BOUND" wait text "Swipe $arm" 30000 >/dev/null || { screen >&2; exit 1; }
        "$BOUND" swipe 155 610 155 245 --no-post-gesture-stabilization >/dev/null
        for mode in below above; do
            "$BOUND" wait text "Tap $arm $mode" 15000 >/dev/null || { screen >&2; exit 1; }
            "$BOUND" tap 155 395 >/dev/null
        done
    done
    "$BOUND" wait text 'Precision complete' 30000 >/dev/null || { screen >&2; exit 1; }
    result=$("$BOUND" snapshot)
    echo "$result"
    for arm in base rewrite; do
        for mode in fling large replace below above; do
            grep -q "$arm $mode OK" <<<"$result"
        done
    done
    exit 0
fi
if [[ ${2:-} == --app-cases ]]; then
    "$BOUND" wait text 'App cases complete' 150000 >/dev/null
    result=$("$BOUND" snapshot)
    echo "$result"
    grep -Eq 'App cases complete 12/12 failures=0([^0-9]|$)' <<<"$result"
    exit 0
fi
if [[ ${2:-} == --trace-jumps ]]; then
    if ! "$BOUND" wait text 'Trace complete.' 180000 >/dev/null; then
        screen >&2
        exit 1
    fi
    result=$(screen)
    echo "$result"
    grep -Eq 'Trace complete[.] jumps=[1-9][0-9]* failures=0([^0-9]|$)' <<<"$result"
    exit 0
fi
if ! "$BOUND" wait text 'Fixed complete.' 30000 >/dev/null; then
    screen >&2
    exit 1
fi
ready=$(screen)
if [[ "$ready" != *"Ready for swipe"* ]]; then
    echo "$ready" >&2
    exit 1
fi
"$BOUND" swipe 155 610 155 245 --no-post-gesture-stabilization >/dev/null
if ! "$BOUND" wait text 'DONE functional' 90000 >/dev/null; then
    screen >&2
    exit 1
fi
result=$(screen)
if [[ "$result" != *"DONE functional 1 rounds failures=0"* ]]; then
    echo "$result" >&2
    exit 1
fi
echo "iOS Release passed (8 animated jumps, sticky fling, 16 uneven jumps)"
