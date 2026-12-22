# Measuring the independent viewport

Run from the package root with its dependencies, the example dependencies and the Git object for `7b6d92f449bf10933035fd1db3ef540d045b3954`. The scripts extract the reference into a temporary directory and check each production module graph before running it. Both arms use the same fixture and optional collection implementation. The collection is constructed outside the timed list operations.

Use an idle host, the same display refresh rate and an exclusive benchmark slot for each timed run. Preserve the raw files and bundle hashes. For timing runs, round zero warms both implementations. Each subsequent round runs both arms in alternating order. The reporter pairs samples by round, mode and stage and rejects incomplete runs.

## Chrome

Use an installed Chrome with Playwright. Set `PLAYWRIGHT_MODULE` to the path of the Playwright entry file if it is outside the project's dependency tree.

```sh
PAIRS=20 node benchmarks/independent/browser.mjs /tmp/list-browser.json
node benchmarks/independent/compare.mjs /tmp/list-browser.json
METRIC=script node benchmarks/independent/compare.mjs /tmp/list-browser.json
MOUNT_ONLY=1 PAIRS=84 node benchmarks/independent/browser.mjs /tmp/list-mounts.json
METRIC=commit node benchmarks/independent/compare.mjs /tmp/list-mounts.json
METRIC=frameSpan node benchmarks/independent/compare.mjs /tmp/list-mounts.json
```

Each arm gets a fresh page with 100,000 rows. The modes are fixed heights, measured heights, two columns and a collection. Stages cover initial render, 60 scroll frames, six distant jumps and 12 each of prepend, append and replacement. Each replacement changes one visible and one distant row. The fixture checks the first row's identity and position, coverage at the bottom, the anchor and changed content. A scroll miss means the expected row or bottom coverage was absent at the frame check. Frame timing is recorded separately.

The mount starts inside an animation frame. `commit` measures time to the first DOM mutation containing a row. `frameSpan` measures the interval between the starting frame timestamp and the first frame when both edges have rows. `event` on mount includes any delay until the browser delivers that frame and the cost of checking coverage. These checks do not measure actual screen presentation.

Chrome reports aggregated renderer process CPU and main thread task, script, layout and style durations. The JSON summary includes p95 and maximum scroll frame time and the count above 25 ms. The 25 ms count is useful at 60 Hz. Use the raw intervals for other refresh rates.

### Long sessions and retained memory

```sh
PAIRS=3 WINDOWS=256 node benchmarks/independent/browser.mjs /tmp/list-memory.json --memory
node benchmarks/independent/compare.mjs /tmp/list-memory.json
METRIC=cpu node benchmarks/independent/compare.mjs /tmp/list-memory.json
```

Each arm warms up on a small list in a fresh document. The fixture allocates one million numeric IDs before mounting. It compares fixed heights, DOM measurements and a measured collection. All rows are 24 pixels tall to keep the total below Chrome's scroll limit and let us check the expected ID and position after every jump. The viewport is 480 pixels tall. `WINDOWS` sets the number of one-viewport moves per pass.

- `short` covers the first 16 moves. `long` completes the pass. Subtract the post-GC `mount` reading from `long` to measure growth since mount. Compare `repeat` with `long` for the same path, then `sparse` with `repeat` for 48 jumps of 20,000 rows.
- `streamEarly` and `streamLate` each perform 24 visible collection updates with a stable key and preserved layout. The fixture verifies the rendered value after every edit. `prepend` adds two rows eight times and checks the anchor. This includes the cost of constructing replacement arrays or growing the collection.
- `reset` clears the list caches. `unmount` removes the list, `release` drops the fixture's input, and `dispose` unmounts the React root. React can retain the previous element through an alternate fiber until another commit. Check the weak reference (`alive`) after disposal along with DOM nodes and listeners.

The reporter shows the median absolute retained heap in KiB by default. Compute growth within each round before taking the median. Read the raw JSON by round, arm, mode and stage. `heap` is JS heap usage before forced GC and `retained` is JS heap bytes after settling and forced GC. These include the harness, React and compiled code. They exclude native process memory. `cpu` measures aggregate renderer CPU in milliseconds up to the end of the operation, excluding the subsequent settling delay and explicit GC. `late` counts scroll moves that needed more than one animation frame to cover both edges. This measures DOM readiness. Actual screen presentation and native memory require separate profiling.

## Native

Use a dedicated Fabric app with the synchronous scroll adapter installed. Generate three modules in the host's entry directory and retain the printed hashes. The generator overwrites `perf-base.js`, `perf-rewrite.js` and `perf-fixture.js` in that directory.

```sh
node benchmarks/independent/native.mjs /path/to/fixture
```

Register the benchmark using the host's component name. For example, this Android app provides a synchronous process CPU counter through its test module.

```js
import { AppRegistry, NativeModules } from "react-native";
import { synchronousScroll } from "@legendapp/list-synchronous-scroll";
import { LegendList as base } from "./perf-base";
import { LegendList as rewrite } from "./perf-rewrite";
import { nativeBenchmark } from "./perf-fixture";

const App = nativeBenchmark({
    adapter: synchronousScroll,
    base,
    rewrite,
    pairs: 20,
    modes: ["fixed", "dynamic", "collection"],
    itemSize: 48,
    cpu: () => NativeModules.ViewportProbe.cpuMillis(),
    report: (line) => console.log("ListPerf " + line),
});
AppRegistry.registerComponent("main", () => App);
```

Use a Release build with Hermes. Keep the reporting channel enabled. Android's synchronous `cpuMillis()` returns `android.os.Process.getElapsedCpuTime()`. On Apple platforms sum user and system process time from `getrusage(RUSAGE_SELF)` in milliseconds. Omit `cpu` on hosts without a counter and compare event times there. The macOS test host uses 50 point rows and supplies an async `visibleRow(testID)` returning the native scroll offset and the row's top relative to the viewport. It reads the scroll view's document visible rectangle and converts the rendered row's bounds into document coordinates. Mobile uses `measureInWindow` on the row and its containing view.

For a focused startup comparison pass `mountOnly: true` to `nativeBenchmark`. Use `METRIC=commit` and `METRIC=event` with the progress log to separate attaching the last visible row from observing it on a subsequent frame. The log also records `mountTicks`, the number of frame callbacks until that row appeared.

On Android, the replacement checks interrupt a running animation in each direction after observing movement. They wait for every pending promise and verify the physical offset, row position and active header. The candidate must also keep its header at the configured inset.

All three timed modes in [native.tsx](native.tsx) render uniform rows at `itemSize`. The `fixed` and `collection` modes supply `getFixedItemSize`. The `dynamic` mode omits it so the list must measure the rows. The mixed heights in the startup checks do not carry into the timed stages.

For each seek, the event timer stops at the first scroll event within one point of `index * itemSize`. The elapsed timer includes the scroll promises, deliberate frame waits and position checks. Neither measures when a person first sees the target. For uneven rows, check the requested row's position relative to the native viewport. Unmeasured rows above the target can change the estimated absolute offset even when the row lands correctly.

Before timing, both lists exercise startup, animation, mixed heights, sticky handoffs, rapid replacement jumps, clipped anchors, late measurement, readiness and trimming. The timed lists have 10,000 rows. They mount, seek to four distant targets, issue 20 consecutive two-row moves, issue another 20 moves spaced by at least three frame ticks and prepend eight pairs. The fixture checks rendered row positions against the native viewport and reported scroll. A boundary count records an adjacent starting index within one physical pixel of the expected edge. The macOS pacing tick is a 16 ms timer. Mount timing starts at a frame boundary. The raw log also records the interval from setting the list input to attaching the eighth row ref. Use the commit metric for this interval. It excludes the wait for the next frame and does not measure presentation on screen. Device snapshots omit this metric.

Save the complete reporting stream through the final `PASS` line. The reporter also accepts raw device snapshots that retain all sample labels.

```sh
node benchmarks/independent/compare.mjs /tmp/mac.log /tmp/android.log
METRIC=event node benchmarks/independent/compare.mjs /tmp/mac.log /tmp/android.log
METRIC=commit node benchmarks/independent/compare.mjs /tmp/mac.log /tmp/android.log
JSON_OUTPUT=1 node benchmarks/independent/compare.mjs /tmp/mac.log /tmp/android.log /tmp/list-browser.json
```

### Measured chat jumps

Use a separate Fabric Release build for the [uneven-height check](./nativeUneven.tsx). Generate the modules with `node benchmarks/independent/native.mjs /path/to/fixture --uneven`. All modes use the synchronous reference sources at `7b6d92f44` by default. Set `LIST_UNEVEN_REFERENCE` to compare against another compatible revision in this mode.

Keep the same list and adapter imports as above. Register the component returned by the fixture.

```js
import { nativeUneven } from "./perf-fixture";

const App = nativeUneven({ adapter: synchronousScroll, base, rewrite });
AppRegistry.registerComponent("Fixture", () => App);
```

Each fresh mount jumps to rows 6000, 80, 8200 and 1200 in 10,000 messages with wrapped text, quotes and media. The default two rounds reverse the order of the builds and exercise arrays and collections. Expect `DONE functional 2 rounds failures=0` and eight result records, covering 16 jumps per build.

The fixture reads the target's position relative to the list with `measureInWindow`. It allows four seconds for alignment within one physical pixel for 250 ms. After alignment or timeout it checks again at 500 and 2500 ms. The result labels record each check as `[delayMs, targetY, firstVisibleId]`. A resolved promise and continuous coverage can both hide a wrong landing. Check the actual first row, alignment, order, gaps, overlaps and drift before collecting timings in a separate build.

## Seeded layout checks

The [shared runner](./layout.ts) replays the same generated updates, height changes, keyboard transitions and navigation steps on web and native. Each step compares the reported scroll position to the physical offset and checks visible row identity, order, height and coverage. A failure records the seed, the operation prefix and a second measurement 25 frames later.

```sh
node example-web/tests/experimental-layout.mjs
LL_FUZZ_SEED=13 node example-web/tests/experimental-layout.mjs --reference
LL_FUZZ_FIRST_SEED=25 LL_FUZZ_SEEDS=60 LL_FUZZ_STEPS=24 node example-web/tests/experimental-layout.mjs
node benchmarks/independent/native.mjs /path/to/fixture --layout
```

The browser also accepts `--package` after `bun run build:experimental` and `LL_FUZZ_REPLAY` containing the JSON array from a failure. The native command replaces the timing fixture for a separate functional build. Register the exported component with the same Fabric host.

```js
import { AppRegistry } from "react-native";
import { synchronousScroll } from "@legendapp/list-synchronous-scroll";
import { LegendList } from "./perf-rewrite";
import { nativeLayout } from "./perf-fixture";

const App = nativeLayout({
    List: LegendList,
    adapter: synchronousScroll,
    first: 1,
    count: 24,
    steps: 24,
    report: message => console.log("ListPerf " + message),
});
AppRegistry.registerComponent("main", () => App);
```

Use `./perf-base` to replay the reference build and omit `adapter` to run the stock scroll view. The keyboard operations change the host height or apply external padding and report the inset. Drag operations issue a short series of physical offsets through the host. These checks cover layout under those changes. Actual keyboard gestures and touchscreen input need separate tests.

## Android memory and variable-height rows

Generate the fixture with `node benchmarks/independent/native.mjs /path/to/fixture --memory`. Copy [MemoryProbe.java](./MemoryProbe.java) into the release host's Java sources under `dev/legend/benchmark` and include `new dev.legend.benchmark.MemoryProbe(context)` in the host's React package. Keep both list modules in one APK and supply the same synchronous adapter. Use the host's launch configuration to select one arm per process.

```js
import { AppRegistry } from "react-native";
import { LegendList as base } from "./perf-base";
import { LegendList as rewrite } from "./perf-rewrite";
import { nativeMemory } from "./perf-fixture";

const App = nativeMemory({
    adapter, base, rewrite,
    arm, // "base" or "rewrite"
    report: line => console.log("ListMemory " + line),
});
AppRegistry.registerComponent("main", () => App);
```

For expensive rows, set `richText: true` to render each word in a separate styled text span. For longer retention runs, set `passes: 6` to revisit the same feed window six times. Additional passes report `repeat3` through `repeat6`. Keep these settings identical within each comparison.

Alternate launch order across pairs. Save each process's JSON lines, warnings and final `DONE` separately. Verify distinct PIDs. A `FAIL` invalidates the run. `DONE` means collection finished, even if a correctness warning fired.

- After warming and removing a small list, mount 50,000 items with text wrapping, reaction labels and variable-size media placeholders. The fixture uses real native measurement and recycling. It does not fetch or decode images. Each pass issues 480 scroll commands of 320 dp at JS animation frame cadence. The reset to zero is outside the repeat timing. The Android scorer compares mounted rows on the two walks and records the settled count after the first reset. When Hermes counters are available, it subtracts cumulative allocations at reset from those at the end of the repeat. This measures allocation volume through settling, even across collections. Older captures without a reset sample omit this metric. Eight distant jumps follow.
- Mount a fresh 10,000-message chat at the end using the same collection helper for both implementations. Prepend 24 batches of 10, then append eight messages with eight growth updates each. Check for `START_MISSED`, `ANCHOR_DRIFT` and `TAIL_MISSED`. Inspect `settled.last` (ID and word count) and `settled.bottom` (pixels below the viewport). A clipped last row and a missing last row both trigger the tail warning.
- `activity` samples native row bounds at Android draw callbacks. A miss is a vertical gap over two physical pixels. Compare `misses`, `frames`, `worst` and the settled viewport after 350 ms. These checks use geometry and cannot verify actual pixel colors. Draw intervals include idle time when nothing invalidates the view. Compare p95 only during continuous scrolling. Process CPU and elapsed time are in milliseconds. Discard speed comparisons when the two versions show different content or coverage.
- Memory samples are process-wide KiB at stage boundaries. PSS apportions shared resident pages. Native heap allocation, private dirty pages and used Java heap overlap with PSS. Do not add them. Compare warm, mounted, first pass, repeat, jumps and unmounted values within each run. The final idle sample follows a 700 ms unmount wait and another 1.5 seconds. No GC is forced. These snapshots cannot establish peak usage or a leak.

## Interpreting the measurements

The default metric is process CPU in milliseconds, except on iOS where the default is event time. Elapsed time includes deliberate settling and pacing. Event time sums the individual observations in a stage. On native these are the first tick that sees eight rows, requests through the receiving scroll event, or prepend through two ticks. On Chrome they are first visible coverage, scroll intervals, seek promise latency or mutation through two frames.

Each row reports the two medians, then the median of paired differences and its two-sided sign interval with at least 95% coverage. Positive differences mean the rewrite took longer. A missing interval means too few pairs. Intervals apply to individual rows. Inspect any slowdown alongside frame intervals, misses and CPU use, then repeat affected cases before drawing conclusions. Simulator and desktop results describe these workloads on these hosts.

## iOS chat opening

Use a short portrait recording of a full-width conversation opening from the right. Start on the conversations screen and end with at least two settled frames. For each `run.mp4`, provide `runopen.json` from the same launch. The capture should contain only test data. Keep the video local.

```sh
python3 -B -m unittest discover -s benchmarks/independent -p test_startup.py
python3 -B benchmarks/independent/startup.py --max-shift 20 /path/to/run.mp4
```

The scorer uses ffprobe frame timestamps and ffmpeg grayscale images scaled to one pixel per point. The input JSON records `coords: [host, rows]` with boxes in `[top, height, left, width]` order and rows in `[index, offset, size, box]` order. The last and third-last visible rows must both contain distinctive high-contrast details. Include `chat: {n, last, atEnd}`, `errors: []`, `loadMs`, `endBoxMs` and the nonempty array of `startup` layout samples.

- The video clock starts when over 3% of sampled list pixels change from the first frame. It excludes any wait before the transition starts. Callback and layout times use a separate clock starting at the first render.
- `messageMs` identifies the first of two consecutive frames matching both rows at the same vertical displacement. It allows right-edge clipping and searches ±64 pt vertically. `shiftPt` measures this initial displacement from the final positions. Positive values mean the messages started too low. `alignedMs` is the first confirmed zero displacement.
- `finalRowMs` and `fullListMs` require 90% of sampled contrast edges to stay at their final positions. These include the navigation animation.
- Choose the displacement budget from a matched control. The 20 pt example separates an observed 48 pt jump from a 13 pt adjustment. It is a diagnostic threshold for this fixture. The test cannot detect movement before enough content is visible to match, or reliably distinguish repeated identical rows.

## Structural edits in measured documents

Run `bun benchmarks/independent/structural-edits.ts` to compare a text update, a paragraph split, a join and a single-block move. The document always has 20,000 blocks. The first 1,000 or 10,000 have measured heights. Each workload edits near the beginning, middle or end of that measured range. This distinguishes edits that shift most known positions from those that leave nearly all positions unchanged.

The median covers source notification through the viewport update. It excludes changes to backing storage, React rendering and platform layout. Four warmup cycles precede twelve measured cycles with two opposite moves per cycle. The benchmark checks the visible keys, heights, anchor, distant measurement, total and key-read budget. Timing is diagnostic.
