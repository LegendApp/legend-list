# Automated viewport rewrite checks

See the [regression inventory](experimental-regressions.md) for app findings, the assertions that cover them and the revisions where they failed.

Run from the repository root with Bun 1.3.14, Node and a checkout containing the reference commit `7b6d92f44`. Install once with the pinned web dependencies and browser.

```sh
bun install --frozen-lockfile
bun install --cwd example-web --frozen-lockfile
example-web/node_modules/.bin/playwright install --only-shell chromium
```

Run **`bun run test:experimental`** for the focused suite, package build, browser comparison and source fixtures. The command prints one line per passing stage and exits on the first failed stage. Use `LIST_BROWSER_CHANNEL=chrome` to run against an installed Chrome.

CI already runs all Bun tests with `--isolate`, so it runs only the package and browser stages afterward with `bun run test:experimental:web`. No simulator, timing benchmark or extra randomized run is required.

## What a failure means

- [Shared behavior](experimental-shared-tests.md) exercises the same assertions against the original and independent native entries. The original here is the source in the checkout.
- [App scenarios](../__tests__/experimental/AppScenarios.test.ts) replay list operations from App A, Markdown, Code and Settings with synthetic data. They check a chat reader's position, changing sticky indices, a shrinking and growing viewport, streaming at the end, paragraph focus and edits, a million-line indexed document with an insertion above the viewport, and the settings window releasing temporary measurement pins after a jump. A failure names the sequence. These tests do not run the apps or their native text editors.
- [Native row tests](../__tests__/experimental/LegendList.native.test.tsx) count work on a mocked host. Two warm 30-row legs allow 60 cell renders and no mounts or unmounts. Repeated identical layouts must cause zero measurements, then resizing one message must measure only that message. Typing six characters in the Markdown scenario should publish exactly six updates to that paragraph. Four long jumps and an insertion in Code must use fewer than 1,000 key and item reads.
- [Bundle tests](../__tests__/experimental/Bundle.test.js) check the source import graph with production flags and cap minified/gzip bytes at 78,000/27,750 on web and 96,000/34,500 on native. The old gzip limits of 27,000 and 30,000 predated the v4 compatibility work. The reviewed v4 source graph measured 76,696/27,292 and 94,680/33,807 respectively. Adding the data source may cost up to 3,000/1,000 more. Inspect growth with `node example-web/tests/experimental-bundle.mjs --breakdown` before changing a limit.
- To measure what an app bundles, run `bun run build` followed by `node example-web/tests/experimental-bundle.mjs --package`. This includes the package build’s private field renaming and measures whether the app bundler can remove development diagnostics. Each line gives minified and gzip bytes for the list alone and then with the data source.
- Chromium compares the built package against `7b6d92f44` in nine [browser scenarios](../example-web/tests/experimental-list.mjs) and exercises [web fixtures](../example-web/tests/experimental-fixtures.mjs) against source. Run either file directly with Node for full output. Pass `--package` to the comparison to select the package.

## App transition regressions

[AppRegressions.test.ts](../__tests__/experimental/AppRegressions.test.ts) runs in the normal suite. The 22 cases include app transitions, editing and resize controls.

- Review Files mixes 2,940 mostly fixed diff lines with measured file groups. The end, middle, start and repeated end must survive a parent render with equivalent inline callbacks. Controls omit that render or keep the callbacks stable. Change the size callback, type callback, both, or only the array identity. On the affected code the middle is row 840 instead of 1,470. The iOS variation checks that releasing the first jump does not change the acknowledged content height. Previously it shrank by 241 pt.
- Chat prepends eight pages of 35 messages. The same key must stay within 2 pt before and after measuring new rows. With 10 pt of top padding the position previously held at insertion and changed after measurement. The zero-padding control holds throughout. With padding, compare offsets 9 and 10 to isolate the first visible pixel of the preceding row.
- Instant jumps reach the requested alignment before a 50 pt estimate becomes 110 pt. Check the first request and the retry separately after measurement. The top alignment and web end controls pass. Before the fix a centered target missed by 30 pt when the target grows and 60 pt when its predecessor grows. Bottom alignment and native end also missed by 60 pt.
- Settings measures all 30 pages, releases the temporary pins, scrolls into page 15, then receives a copy of the same array. The selected page must stay within 2 pt of its previous screen position. Before the fix only the variation with a preceding width change lost its place.

These are deterministic geometry checks using representative heights. Use the app runs to measure what reaches the screen.

## Regression tests and work limits

The default Bun suite runs the [edit and recycling budgets](../__tests__/experimental/RegressionBudgets.test.tsx), [browser ownership tests](../__tests__/experimental/BrowserMotion.test.tsx), native animation checks and editor scenarios without launching a device. It checks work by counting calls, renders, mounts and scroll commands. Elapsed time and memory depend on the host and are reported separately.

Run **`bun run test:experimental:regressions`** to enforce every expectation. Each case below now runs in the ordinary suite as well.

- After a distant seek, a prepend, append or update must size at most four mounted windows in both a list and a two-column grid.
- With a 50 px follow threshold, End landing 26 or 50 px short should still follow the next append. The 51 px control must stay put.
- Reassigning an outer row must not show the previous parent's horizontal offset. An explicit `dataKey` is the passing control.

[Native velocity](../__tests__/experimental/NativeVelocity.test.tsx) uses controlled scroll offsets and timestamps. It separates native movement from layout corrections, covers delayed delivery and checks that a sub-frame event replaces the prior sample. Shared tests check the weighted speed during acceleration, deceleration and reversal. The controls and navigation tests check that the first movement and an isolated fast frame leave adaptive rendering in normal mode. Instant and animated jumps clear velocity until two new samples arrive. Run the [native window checks](../scripts/experimental/native-window/README.md) as well to verify the actual draw range between events.

## Trusted browser input

After installing Chromium above, run from the root with Node 24.

```sh
bun run test:experimental:input --compare --out "$OUT"
bun run test:experimental:input --only keys-after-jump,follow-end
```

The [runner](../example-web/tests/input/input.mjs) exercises the independent entry by default. `--compare` adds the public entry from this checkout. Its 32 cases per entry include trusted wheel and keyboard events, left and right scrollbar interruption, RTL, focus recycling, small scroll steps after fast movement, nested keyboard controls, reduced motion, following the end and paging once per End key. It writes `input-results.json` and per-case frame logs. Any failed case returns nonzero. Compare movement with the plain scroller, and inspect painted blank edges separately from geometry. `--no-screencast` omits pixel checks. Single-frame misses can vary by run.

Score full timing and 256-window memory captures with `node benchmarks/independent/check-work.mjs "$TIMING_JSON"` and `node benchmarks/independent/check-work.mjs "$MEMORY_JSON"`. These are separate from the edit limits.

For a saved independent browser timing result, run `node benchmarks/independent/check-fixed-edits.mjs "$TIMING_JSON" rewrite` and repeat with `base`. Each measured stage contains 12 edits. The scorer checks complete rounds, zero coverage misses and the four-window size-call limit per edit.

## Verify the native render window

Run the [render window checks](../scripts/experimental/native-window/README.md) in both Release hosts before comparing scroll work. Use the same adapter sources, generated Fabric components and fixture on both arms. Check all six records. A quiet list must receive native window requests without receiving JS scroll samples. A list with an observer must receive both, and a list without an adapter must still respond to ordinary scroll events. The test also checks the physical landing before and after a row changes height.

## iOS Release on demand

Use an Apple Silicon Mac with Xcode and an iPhone simulator. The [build script](../scripts/experimental/ios/build.sh) compiles the checkout's adapter, both Fabric components and a UIKit observer. It uses the following inputs from a React Native 0.88.1 installation.

- Set `RN_MODULES` to the absolute path of the host's `node_modules`. It needs React 19.3, React Native 0.88.1, matching codegen and `@react-native/metro-config`, and the Metro CLI.
- The script reads the Release archives from `~/Library/Caches/ReactNative` or `RN_CACHE`. It needs `reactnative-core-0.88.1-release.tar.gz`, `reactnative-dependencies-0.88.1-release.tar.gz` and `hermes-ios-260318099.0.5-release.tar.gz`.
- The uneven-row reference defaults to synchronous `7b6d92f44`. It must be available to `git archive`. Set `LIST_UNEVEN_REFERENCE` explicitly for another compatible revision. Both lists use the checkout's native adapter.

Build into a fresh directory before acquiring a simulator. Rebuild after any source or native changes.

```sh
bash scripts/experimental/ios/build.sh "$OUT"
```

With an iOS Simulator session open, set `BOUND` to its bound agent-device executable. Run **`bun run test:experimental:ios "$OUT/ListCoverage.app"`**. The command installs the dedicated fixture, relaunches it, swipes once and checks the result. The caller owns the device session and closes it after the command.

1. Both lists animate to the end and back on 10,000 rows with the adapter enabled, then disabled. The UIKit probe checks visible coverage, header pinning and final agreement between JS and native offsets.
2. With the adapter enabled on the rewrite, the swipe starts on row 4,015 and must pass the next sticky boundary, report one drag and momentum sequence, and finish with the correct header.
3. The [uneven chat fixture](../benchmarks/independent/nativeUneven.tsx) checks indices 6,000, 80, 8,200 and 1,200 for arrays and collections on both lists. It checks native row positions, order, coverage, promise resolution and drift after settling.

The UIKit observer matches the most recent committed layout to each display-link timestamp. It can miss changes between refreshes. The uneven fixture checks settled geometry separately. These are correctness checks. Keep CPU, memory and actual device frame timing in [matched performance runs](../benchmarks/independent/README.md).

### First fling, large offsets and overlapping jumps

Use the same iOS setup. Pin the synchronous reference to the version whose iOS adapter matches this checkout.

```sh
LIST_UNEVEN_REFERENCE=88f61f181 LIST_PRECISION=1 bash scripts/experimental/ios/build.sh "$OUT"
bun run test:experimental:ios "$OUT/ListCoverage.app" --precision
```

The [fixture](../scripts/experimental/ios/precision.js) runs each case against both lists. It checks consecutive row IDs, gaps and overlaps at display ticks and again at rest.

- Fling a fresh list with alternating 32 and 96 pt rows. The first 600 ms may call `renderItem` at most 19 times.
- Open at the end of 100,000 measured rows with fractional padding and at most six initial renders. Above 2²⁴ pt, Fabric can round adjacent edges by two points. The last row must still be visible and aligned at the end.
- Place 21 pt editor lines immediately below and above 2²⁴ pt. Check every visible line's height and both edges. A tap in the fifteenth line from the end must reach that line. Keep the layer translation specific to UIKit because AppKit reports the untranslated frame to accessibility.
- Without the adapter, issue three instant jumps one animation frame apart. The final offset must be 9,600 pt. The simulator may combine writes. The deterministic overlapping-jump tests separately exercise late native receipts.

### Reproduce intermittent animated jump gaps

Build a separate fixture and run it with the same simulator setup.

```sh
LIST_JUMP_ROUNDS=4 bash scripts/experimental/ios/build.sh "$TRACE_OUT"
bun run test:experimental:ios "$TRACE_OUT/ListCoverage.app" --trace-jumps
```

Each round reverses the order of the four list and adapter combinations. Each combination jumps to the end and back with normal JS, then repeats with one 34 ms JS stall during motion. The 64-jump run must finish with zero failures, including missing stall triggers. The command returns nonzero on any failure and keeps the results of every jump in the fixture's Documents/jumps.json. Collect that file before replacing the app. Compare ordinary and delayed samples separately.

For each failed jump, compare the visible row intervals at the last sample before the display tick with the next layout. A correct final position can hide a one-refresh gap. A recording can confirm which gaps reached the screen. The [deterministic replay](../__tests__/experimental/JumpCoverage.test.ts) exercises the observer against a captured boundary without relying on the simulator producing the same scheduling delay.

### Check app behavior across input and scrolling modes

Run `bun test __tests__/experimental/AppScenarios.test.ts` for the fast viewport checks.
The App A case runs all four combinations of array or factory source and synchronous scrolling on or off.
It checks the sticky date and message position after loading older messages, appending while reading,
resizing the keyboard area and changing the height of the last message.

The [Release fixture](../scripts/experimental/appMatrix.js) runs 16 cases on each platform.
It checks chat startup, append and prepend, feed jumps and returns, Markdown block resizing and splitting,
and Code seeking and insertion in a 10,000-line document. Each runs with both inputs and both adapter settings.
It measures mounted rows in window coordinates over four consecutive samples. Use the native window
checks for transient blank frames. Keep the desktop million-line and app navigation checks separate.

Build with the iOS prerequisites above or the Android Fabric host below. Both require the synchronous
adapter from this checkout and Release Hermes. Set `LIST_NATIVE_REFERENCE` to a compatible reference
for the shared benchmark builder. Only the local implementation runs in this fixture.

```sh
export LIST_APP_MATRIX=1 LIST_NATIVE_REFERENCE=fd00f33cc
# iOS
bash scripts/experimental/ios/build.sh "$OUT"
# Android, in a host with the adapter at node_modules/@legendapp/list-synchronous-scroll
node benchmarks/independent/native.mjs "$HOST" --uneven
cp scripts/experimental/appMatrix.js "$HOST/index.js"
```

Bundle the Android entry as component `main`. After installing the matching Release app, set `BOUND`
to the device command for that session. Set `ANDROID_FIXTURE_ID` if using a custom application ID.

```sh
bash scripts/experimental/run-app-matrix.sh ios
bash scripts/experimental/run-app-matrix.sh android
```

The runner checks all 16 distinct outcomes and prints the snapshot. Pass `--snapshot FILE` to rescore it offline.

### Replay mixed-size files, chat paging and horizontal layout on iOS

With the same dependencies and simulator workflow, build a separate app and run it with the matching flag.

```sh
LIST_APP_CASES=1 bash scripts/experimental/ios/build.sh "$OUT"
bun run test:experimental:ios "$OUT/ListCoverage.app" --app-cases
```

The [app cases](../scripts/experimental/ios/appCases.js) run on both lists without the optional adapter. They use representative synthetic rows in a 320 × 584 pt viewport. Each number is a signed difference in points from the expected native edge, measured with `measureInWindow`. More than 2 pt, an absent target, or a timeout fails the run. An absent target prints the range of rows intersecting the viewport. The runner prints all 12 results before failing.

- **Files and refresh** use the same 2,940 mixed-size rows. Each pair of readings checks the requested edge after a jump and again after a parent update. The sequence is end, row 1,470, start, end. Only refresh replaces the size and type callbacks.
- **Chat** compares the same message before and after each prepend of 35 rows, with 0 or 10 pt top padding. The final check waits 1.5 seconds to catch drift that survives settling.
- **Horizontal** checks the leading edge at indices 0, 157, 311 and 0, once from the left and once from the right.

These checks measure settled positions. Use the separate jump trace and a recording to check coverage during motion.

## Native startup and integrations

Use the iOS prerequisites above. Build the startup variant into a fresh folder with `LIST_STARTUP=1 LIST_NATIVE_REFERENCE=330072c65 bash scripts/experimental/ios/build.sh "$OUT"`. Install and launch the resulting simulator app and save its accessibility snapshot at “Startup complete” as `startup.snap`. The [scorer](../scripts/experimental/ios/score.py) requires four runs in reference, rewrite, rewrite, reference order. Each needs a load and first-visible reading, at least ten frames, no coverage misses and at most 24 renders.

The [integration entry](../scripts/experimental/ios/integrations.jsx) needs a separate React Native host with module name `main`, BootSplash, Reanimated, keyboard-controller and a software keyboard. Install the candidate as `@legendapp/list`. Provide a sibling `control/index.js` exporting `AnimatedLegendList` and `KeyboardAwareLegendList` from the reference package's `reanimated` and `keyboard` entries. Resolve that module against its own reference installation. Verify both packages in the bundle.

- Save the DONE accessibility snapshot as `integration.snap`. It contains the animated reuse, sticky, horizontal and keyboard results.
- The Reanimated fixture also jumps to index 123 during a 380 ms swap. A worklet must confirm the swap started. The eight incoming rows must land within 1 pt of their targets without inheriting any outgoing host or starting a transition longer than a row. The scorer rejects snapshots that lack this probe. Rebuild older fixtures before scoring.
- For a Reanimated jump, pair each measured row top with the scroll offset. Until the offset advances, row 165 should be 6,600 pt below the viewport. It must be at the top after the jump. The scorer allows one sample of skew between the two callbacks and reports a separate failure if the scroll takes over 34 ms to move. Run `python3 -B scripts/experimental/ios/test_score.py` to replay the scoring cases.
- Select Test plain, Test sync and Test rewrite in turn. The plain scroll view controls for the gesture and host. Require one completed refresh in each. Save the settled snapshots as `{plain,sync,exp}-refresh.snap`, then jump to row 120 and save `{plain,sync,exp}-jump.snap`. Require exactly the eight accessible rows beginning at 0 and 120 respectively.
- With the fixture installed as `dev.legend.list.integrations` and an open session, set `BOUND` to the bound command and run `bash scripts/experimental/ios/run-wrappers.sh "$OUT" ltr`. Repeat with `rtl` in a fresh folder. The runner records both directions and saves full snapshots.
- For system RTL, record the automated run on a 402 × 874 pt simulator as `rtl.mp4`. The pixels can disagree with the reported row coordinates. The scorer uses ffmpeg to check them.

Run `python3 scripts/experimental/ios/score.py "$CAPTURE_DIR"` for either fixture or both. A missing required sample or a failed check returns nonzero.

## Android Release

Use a Fabric benchmark host with the synchronous adapter and React Native 0.88.1. Register [MemoryProbe](../benchmarks/independent/MemoryProbe.java) and [ViewportProbe](../benchmarks/independent/android/ViewportProbe.java) in its test package. The optional host extension `ListMemory.heap(collect)` returns a JSON string with Hermes counters and requests collection when passed true. Without it the fixture reports natural memory checkpoints only.

```sh
LIST_NATIVE_REFERENCE=330072c65 node benchmarks/independent/native.mjs "$HOST" --android
cp benchmarks/independent/android/register.js "$HOST/"
```

In the host entry import `register` from `./register` and call it once per process with a workload, arm (`sync` or `rewrite`) and unique integer turn. The host must start component `main` and preserve ReactNativeJS logs. Use the same device and alternate arms. Keep raw captures outside the checkout.

- `interact` exercises nested scrolling, recycling, flings and 11 animated jumps. Follow the logged GESTURE requests with device swipes in physical pixels. Score both the end of motion and the settled row so a late snap cannot hide a wrong landing.
- `present` issues RECORD markers for the nested walk and jumps. Record the marked sections separately. Magenta bands indicate uncovered space.
- For `feedChat` and `chatOnly`, repeat the build command with `--memory` in place of `--android`. This replaces the fixture module. Compare matching idle stages, and compare post-collection stages only when both hosts support them.

Capture threadtime logcat through DONE as `session.logcat` in each run directory. An optional `launches.json` array selects measured processes with a role beginning with `keep` and matching `pid`, `turn`, `arm` and `group`. Without it every captured launch counts. Run the log, video and offline scorer tests separately.

```sh
python3 benchmarks/independent/android/summarize.py "$RUN_A" "$RUN_B" --json
python3 benchmarks/independent/android/present.py "$WALK_VIDEO" "$JUMP_VIDEO"
python3 -B benchmarks/independent/android/test_scores.py
```

Video scoring requires ffmpeg and ffprobe. The replay tests use synthetic records and pixel strips to check the scorers. Only a fresh device capture exercises the current native app.
