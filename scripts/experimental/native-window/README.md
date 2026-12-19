# Native window delivery

This Release fixture drives both lists in three configurations with the same content. Use the native adapter from the tested revisions. Rebuild the host if the platform source or codegen spec changes. A JS bundle swap alone cannot add native window support.

| Mode | Native windows | List scroll handler | Application callback |
| --- | --- | --- | --- |
| quiet | Required | Detached during the gesture | Absent |
| observer | Required | Attached | Receives samples up to the native resting offset |
| fallback | No adapter | Attached | Absent |

The controller wrapper counts actual requests before forwarding them. The Metro transformer instruments the React Native ScrollView event boundary only in this test bundle. It counts raw events separately from events forwarded to the list's handler. React Native on iOS can still receive raw events while that handler is absent. No extra listener is attached in quiet mode.

Each gesture must travel at least a viewport. Draw observations come from UIKit display ticks on iOS and the Android host's ListMemory probe. Each trial then jumps to row 601, grows row 600 by 32 points, checks the target is still aligned and checks that event suppression returned to its original state. Afterwards each trial jumps its native host with a raw `scrollTo({ y, animated: false })` to y 80000, 112000 and 20000, into rows it has never rendered. The fixture adds no listener for these jumps. Each record keeps the landing, the final gap, the milliseconds until the viewport was first covered, the rows mounted since the jump and the raw and delivered scroll events. Quiet lists must stay detached. These observations check correctness. Avoid using the instrumented bundle for timing.

## iOS

Use the [iOS host prerequisites](../../../docs/experimental-checks.md). From the checkout under the build gate with a fresh output directory, run

```sh
LIST_WINDOW=1 LIST_NATIVE_REFERENCE=$REFERENCE bash scripts/experimental/ios/build.sh "$OUT"
```

Install the resulting ListCoverage.app on the selected simulator. With the bound device tool in BOUND run `scripts/experimental/native-window/run.sh ios`. It launches the fixture, swipes each list at the prompt and exits nonzero if a check fails.

## Android

Use the Android Release host with both [draw observation and fling support](../../../benchmarks/independent/android). Emit the [native modules](../../../benchmarks/independent/native.mjs) with LIST_NATIVE_REFERENCE set to the same reference. Place this folder's index.js, score.js and scroll-transformer.cjs alongside perf-base.js, perf-rewrite.js and the adapter package. Configure Metro with the supplied transformer and RN_MODULES pointing at the host dependencies. The fixture registers as main and uses the native fling probe without synthesizing a JS scroll. Install the signed bundle in the host and run `scripts/experimental/native-window/run.sh android` with BOUND set.

The independent Android controller also receives two non-animated host commands in one batch.
It must land at 64,000 without delivering a scroll callback for 100,000. The command test
runs with and without an observer. Use the matching controller JavaScript and rebuild
the host after a component spec change.

Keep the six WindowCheck records even on failure. The same scorer runs on both platforms. The node-level tests replay representative observations without making claims about a device.
