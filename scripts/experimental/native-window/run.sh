#!/bin/bash
# Use the bound device command after installing the Release fixture.
set -euo pipefail
: "${BOUND:?Pass the agent-device command bound to the selected simulator or emulator}"
platform=${1:?Use ios or android}
case $platform in
    ios) id=dev.legend.list.coverage ;;
    android) id=${ANDROID_FIXTURE_ID:-dev.legend.list.rewritefixture} ;;
    *) exit 2 ;;
esac
"$BOUND" open "$id" --relaunch --no-snapshot --wait 15000 >/dev/null
if [[ $platform == ios ]]; then
    for trial in 'sync quiet' 'rewrite quiet' 'rewrite observer' 'sync observer' 'sync fallback' 'rewrite fallback'; do
        "$BOUND" wait text "Swipe $trial" 20000 >/dev/null || { "$BOUND" snapshot >&2; exit 1; }
        "$BOUND" swipe 155 610 155 245 --no-post-gesture-stabilization >/dev/null
    done
fi
"$BOUND" wait text 'Windows complete' 110000 >/dev/null || { "$BOUND" snapshot >&2; exit 1; }
# Text snapshots can abbreviate long records or suppress an unchanged tree after wait.
"$BOUND" snapshot --force-full --json | node -e '
    const { nodes } = JSON.parse(require("node:fs").readFileSync(0, "utf8")).data;
    const seen = new Set();
    for (const { label } of nodes) {
        if (!label?.startsWith("WindowCheck ")) continue;
        console.log(label);
        const { arm, mode, failures } = JSON.parse(label.slice(12));
        if (failures.length) process.exitCode = 1;
        seen.add(arm + " " + mode);
    }
    for (const arm of ["sync", "rewrite"]) {
        for (const mode of ["quiet", "observer", "fallback"]) {
            if (!seen.has(arm + " " + mode)) throw Error("Missing " + arm + " " + mode);
        }
    }
'
