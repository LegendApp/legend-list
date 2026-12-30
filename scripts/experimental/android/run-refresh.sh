#!/bin/bash
# Run on the bound Android panel after installing the refresh fixture.
set -euo pipefail
: "${BOUND:?Use the bound agent-device command}"
out=${1:?Output directory}
mkdir "$out"
cd "$out"
"$BOUND" open dev.legend.list.rewritefixture --relaunch --no-snapshot --wait 15000
for i in {0..7}; do
    "$BOUND" wait text "Case $i refresh 0" 7500 >/dev/null
    "$BOUND" scroll refresh --no-post-gesture-stabilization >/dev/null
    "$BOUND" wait text "Case $i refresh 1" 5000 >/dev/null || echo "Check callback in case $i" >&2
    sleep 0.7
    "$BOUND" screenshot "$i.png" >/dev/null
    "$BOUND" snapshot --force-full > "$i.snap"
    if [[ $i != 7 ]]; then
        ref=$(awk '/Next case/ && $1 ~ /^@e[0-9]+$/ { print $1; exit }' "$i.snap")
        [[ -n $ref ]] || { echo "Missing advance control for case $i" >&2; exit 1; }
        "$BOUND" press "$ref" --settle >/dev/null
    fi
done
