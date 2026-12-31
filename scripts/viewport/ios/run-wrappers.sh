#!/bin/bash
# After installing the List QA simulator client with the current integration entry.
set -euo pipefail
: "${BOUND:?Provide the agent-device command bound to your selected iPhone}"
dir=${1:?Fresh output directory}
direction=${2:-rtl}
[[ $direction == ltr || $direction == rtl ]] || exit 2
mkdir "$dir"
cd "$dir"
args=(open dev.legend.list.integrations --relaunch --no-snapshot --wait 15000)
if [[ $direction == rtl ]]; then
    args+=(--launch-args=-AppleLanguages '--launch-args=(ar)' --launch-args=-AppleTextDirection --launch-args=YES --launch-args=-NSForceRightToLeftWritingDirection --launch-args=YES)
fi
"$BOUND" "${args[@]}"
"$BOUND" record start "$direction.mp4" --hide-touches
trap '"$BOUND" record stop' EXIT
"$BOUND" wait text DONE 65000
trap - EXIT
"$BOUND" record stop
"$BOUND" snapshot --force-full >integration.snap
grep -Fq "RTL $([[ $direction == rtl ]] && echo true || echo false)" integration.snap
press_label() {
    local ref
    ref=$("$BOUND" snapshot --force-full | awk -v name="\"$1\"" 'index($0, name) && $1 ~ /^@e[0-9]+$/ {print $1; exit}')
    [[ -n $ref ]] || { echo "Missing $1" >&2; return 1; }
    "$BOUND" press "$ref" --settle >/dev/null
}
for arm in plain sync exp; do
    title=$arm
    if [[ $arm == exp ]]; then title=rewrite; fi
    press_label "Test $title"
    "$BOUND" wait text "$arm refresh 0 settled" 5000 >/dev/null
    "$BOUND" wait text 'Entry 0' 5000 >/dev/null
    "$BOUND" swipe 180 290 180 610 >/dev/null
    # Allow the 650 ms refresh and the native bounce to finish, even if no callback fired.
    sleep 2
    "$BOUND" snapshot --force-full >"$arm-refresh.snap"
    grep -Fq "$arm refresh 1 settled" "$arm-refresh.snap" || echo "No single settled refresh in $arm" >&2
    press_label 'Show row 120'
    "$BOUND" wait text 'Entry 120' 5000 >/dev/null || echo "No row 120 in $arm" >&2
    "$BOUND" snapshot --force-full >"$arm-jump.snap"
done
