# Historical evaluation of the independent viewport

The evaluation below records the earlier trial. The default build on `main` now uses the v4 viewport. See the [check guide](experimental-checks.md) for current verification.

Compare the [experimental entry points](experimental-viewport.md) with the original synchronous baseline `005fa3f1` and the newer synchronous build `4c50ed9ef`. Pin each comparison to the actual code tested. Keep the current default intact during evaluation.

**Decision.** Keep synchronous as the default. Trial the rewrite on selected array-backed web screens. See the [criteria for expanding the trial](#6-verdict).

See [automated checks](experimental-checks.md) for the shared behavior suite, app scenarios, work limits, Chromium comparison and iOS Release runner.

During validation of the runner, one rewrite-only run on the iPhone 17 simulator reported about 100 pt of uncovered space during an animated jump to offset 799,400 with the adapter disabled. The observer reported the interval 799,760–799,860.33. A repeat with both lists passed all eight animated jumps, the sticky-header fling and all 16 uneven-row jumps. The coverage assertion remains in place. The trigger and frequency are unknown.

## Execution order

Complete each phase and record the evidence before moving on. Mark unavailable checks as gaps with the reason and impact. Keep independent checks moving if one environment is blocked. Check off and commit each completed phase. Reserve time for a verdict even when some checks remain blocked.

- [x] **1. Signaling.** Cover missed updates and redundant renders with targeted tests. Verify the browser fixtures and a matched App A first swipe before and after the fixes. Check the bundle cost.
- [x] **2. App behavior.** Exercise App A chat scrolling, reversals, keyboard changes, incoming messages and history pagination. Exercise Markdown long documents, editing, variable heights, resizing and large scroll jumps. Record anchor movement, blank areas, misplaced controls and failures against the same app with synchronous.
- [x] **3. Performance.** Compare [matched workloads](../benchmarks/independent/README.md) on both references and the candidate. Prioritize Release frame intervals, coverage and memory for fixed, variable and expensive rows. Include large sparse lists and data mutations. Separate cold and warm runs, keep run order and spread, and repeat suspected regressions.
- [x] **4. Feature parity.** Inventory the public exports, props, methods, hooks, events and integrations. For each behavior distinguish tested equivalence, accepted differences, missing behavior and unverified paths. Flag any consumer migration.
- [x] **5. Simplification.** Review the complexity and measured bundle cost of the remaining differences. Remove redundant mechanisms where tests demonstrate equivalent behavior. Rerun affected checks and report final gzip sizes with and without the collection.
- [x] **6. Verdict.** Recommend adoption, a limited trial or continued experimental status. Tie blockers to evidence, identify unverified risks, and specify what would change the recommendation.

## Follow-up trials

- [x] Catch up with synchronous through `1db0c83c4` and cover hidden rows on web.
- [x] Exercise the indexed factory in [Legend Code](#indexed-source-editor-trial) with a million-line document, including distant jumps, edits and memory sampling.
- [x] Check recycled layout animations, sticky headers, horizontal RTL and composer insets in iOS Release.
- [x] Verify end following as the keyboard opens in the real App A Release chat.
- [ ] Check software keyboard dismissal in iOS Release.
- [x] Compare mounted row reuse in [Markdown](#mounted-row-reuse-and-scroll-direction-in-the-rewrite) and [App A Release](#app-a-release-with-mounted-row-reuse).
- [x] Compare the updated versions in [iOS Release with synchronous scrolling enabled](#ios-synchronous-carryover-through-1eab54323).
- [ ] Expand trials on isolated app copies. Finish Android coverage and memory checks before changing defaults.

### iOS synchronous carryover through `1eab54323`

The comparison uses the latest runtime in `synchronous-on-sparse-layout-63` at the time of the run. The subsequent `24cf091a5` changes versions and documentation only. In the rewrite, `aa6ec92a1` prepares one viewport three screens before the destination when an animated move exceeds four screens. `7beeb341f` updates the adapter, pins headers to the live scroll offset on iOS and supplies their inline positions for coverage. `56a1b5d86` keeps initial anchoring, size corrections and end following from interrupting native animations while their destination rows mount. Fixed-row shrinkage at the end already passed the regression test.

One Hermes Release fixture on an iPhone 17 simulator running iOS 26.5 used both list implementations. The adapter's iOS and JS sources match byte for byte, so the fixture linked one copy of the actual adapter and registered both Fabric components. The list entry points came from separate production bundles.

- In a 10,000-row fixed list, each implementation jumped to the bottom and back with the adapter enabled and disabled. All eight jumps first moved to within 1,800 pt of the target in a 600 pt viewport and landed exactly. No visible gap or missing pinned header appeared in the UIKit samples. Both reported two native end events per jump, one for each scroll command.
- Four separate flings with the adapter enabled crossed from header 4,000 to 4,025. Each moved 1,221–1,251 pt, reported one momentum end and showed no gap or missed pin in the samples.
- Two timed pairs in opposite orders used fresh processes, 10,000 uneven chat rows, recycling and a 250 pt draw distance. Each launch jumped to indices 6,000, 80, 8,200 and 1,200 from fresh mounts of both array and collection lists. All 32 non-animated jumps landed within one physical pixel. The settled scans found no gaps, overlaps or ordering errors. Both lists made 29 item renders per four jumps.

| Uneven jumps | Synchronous | Rewrite |
| --- | ---: | ---: |
| Median to first changed scroll event | 9.75 ms | 9.35 ms |
| Median to stable alignment | 133.55 ms | 17.05 ms |
| Process CPU for four array jumps, pairs 1 and 2 | 124 / 146 ms | 91 / 122 ms |
| Process CPU for four collection jumps, pairs 1 and 2 | 69 / 100 ms | 51 / 40 ms |
| Process footprint after the collection jumps | 228.0 / 228.1 MiB | 226.3 / 226.3 MiB |

Alignment starts at the first measured frame within a pixel that stays there for 250 ms. Synchronous made another correction on the last three targets. Both implementations reached the first target in about one frame. The CPU totals include waiting for alignment and the stability check. The footprint is a snapshot after both workloads in one process. The test sampled settled coverage for uneven rows and motion for fixed rows. Two simulator pairs cannot establish a general performance advantage, peak memory or physical-device frame delivery.

### Synchronous carryover

At `e69c13511` the adapter sources match `1db0c83c4` on iOS, macOS and Android. iOS preserves the original coast deadline across corrections and preparation callbacks. macOS lets AppKit handle wheel events. Both native helper regressions passed. A Release iPhone 17e simulator on iOS 26.5 ran two rapid reversals per JS implementation with the updated iOS adapter. All four runs settled on row 5,998 with one momentum-end callback, no ordering errors and at most 0.08 pt of uncovered space. This test used the rewrite JS at `93e68bdf3` to isolate the adapter change. Physical macOS wheel input remains untested.

At `7e7d60572` the rewrite keeps the prepared end window on iOS while the initial scroll is pending. It releases an inferred minimum when a parent shrinks, preserves it across one-point layout differences and widens the first fixed-row window sooner on eligible iOS mounts. The existing content layer already respects explicit dimensions.

At `d6975356b` the web observer ignores zero-size reports with no layout box. Filtering only row entries still let the hidden host report zero width and clear every measurement. In Chrome 159 the row kept its 90 px measurement while hidden, measured 65 px after being shown and accepted zero when emptied in view. A recycled-slot test covers detached nodes. Both checks failed before the fix. The full suite passed 5,672 tests with 8 skipped. The source and packaged lists each matched 372 Chrome checkpoints against `005fa3f1`.

### iOS wrapper checks

A separate Release fixture compared the built rewrite at `d6975356b` with `1db0c83c4` on the same iPhone 17e simulator running iOS 26.5. It used React Native 0.86.3, Reanimated 4.7.1 and Keyboard Controller 1.23.0. These were functional checks.

- **Recycling.** With 200 rows of 50 pt and a 380 ms linear transition, both recordings show rows 35 and 36 crossing during a swap. Both expose up to 23 pt of background on either side while the rows overlap. Neither recording shows that transition on a jump to row 165. After prepending two rows, item 165 stays at the top at index 167. Native measurements reported the final swap positions even during the visible animation.
- **Sticky headers.** Both report headers 0, 30, 40 and 0 in order. When header 40 reaches 20 pt, header 30 is at −30 pt. Each pins at zero.
- **Horizontal RTL.** With explicit `rtl`, row 0 starts at the right edge on the rewrite. Synchronous starts with an empty viewport and row 0 outside it. Both align row 33 and then row 3 on the right, with matching shared offsets. A system-wide RTL locale was not tested.
- **Keyboard wrapper.** A 112 pt change in `contentInsetEndAdjustment` moved the last row from 500 to 388 pt and back on both builds. The input focused, but the simulator reported zero keyboard height. The composer check cannot establish software keyboard behavior.

## Decision rules

Spend up to 30 minutes investigating an individual issue. Continue beyond that only if it prevents the next phase. Interrupt the sequence for correctness failures, visible glitches, missing important features or reproducible user-facing performance regressions. Put other findings in the [backlog](experimental-backlog.md). Avoid speculative architecture changes. Measure bundle size after significant changes. Keep evidence for the affected workload separate from internal render counters.

## Evidence

### 1. Signaling

`10598a9f9` to `76c390a55` covers [targeted notifications](experimental-viewport.md#values-that-notify-only-their-consumers). The full suite passed 5,634 tests with 8 skipped. The complete dependency copy passed the project type checks. Chrome 159 matched all 367 checkpoints against `005fa3f1`, mounted 32 fixtures without errors and completed 24 layouts. A recycled row measured exactly at its estimate became visible. The named export grew 491 gzip bytes on native to 26,593 and 526 on web to 23,795.

In the 112-entry App A chat, two iOS Debug launches per build crossed to sticky header 41 and returned to the end at header 102. Three of the four swipes rendered 14 items on the way up and 6 on return. The other baseline swipe rendered 13 and 7 and had an 879 ms JS stall. The candidate's JS p95 was 39–41 ms against 30 ms for the remaining baseline run. Treat this as an open question for phase 3. Memory deltas varied widely. The instrumented sources contained the expected differences, but their original file hashes could not be reproduced. An occupied simulator and insufficient free memory blocked a fresh comparison. These checks support the signaling behavior only.

### 2. App behavior

#### App A chat

The iOS 26.5 Debug fixture ran twice with each list. Fresh builds of `76c390a55` and `4c50ed9ef` produced native module hashes starting with `2a4cc66f` and `aa0225ba`. The candidate hash matches the clean module recorded before instrumentation in phase 1. Both apps used identical local test hooks and uninstrumented list builds.

Both opened on rows 103–111, reversed direction and returned to the end. In the middle of history, opening the keyboard moved the offset by 302 points and closing it restored the previous offset exactly in each build. Both followed incoming messages at the end with the keyboard open or closed. An incoming message left the settled reading position unchanged above the end. Messages were injected in memory. Network delivery and typing indicators remain untested.

Pagination exposed [two shared problems](experimental-backlog.md#app-a-history-loading). The candidate reached the top during a fling while synchronous loaded earlier pages before reaching it. Different page counts and landing rows prevent a direct comparison at the top. No candidate-specific failure was isolated in these runs.

#### Markdown

The first macOS Release pass at `3990de35` exposed three blockers in `76c390a55`. The reference was `4c50ed9ef`. The 2,401-block document mixed headings, long paragraphs, code blocks, lists and quotes. Both builds displayed the initial viewport and jumped to the middle without unexpected gaps or misplaced Copy controls.

1. Clicking a paragraph crashed all four candidate launches. Pinning a block called `Geometry.index` on a source without `getIndex`. Markdown implements the older source interface. Its reverse lookup is named `getIndexForBlockId`. Runtime compatibility and migration to the optional collection's public type need separate checks.
2. With a diagnostic guard for the missing method, typing after a visit to the end moved the focused block from 643 to 1,107 points in a 916-point viewport. The reference kept the block stationary. Retest editing, selection and resizing together after the fix.
3. Setting the scrollbar successively to 97%, 99.5% and 50% left the candidate near 99.5% in five trials. All three reference trials returned to the middle. Include this exact sequence because a separate step to 100% changed the outcome.

The latter two failures also reproduced with candidate JavaScript and the reference native implementation. Verify the final combined build in the app. Accessibility scrollbar steps and keyboard navigation do not establish wheel or trackpad momentum behavior.

**Release retest at `ca359ed1c`.** All three reproductions passed. The packaged list matched the tested build byte for byte. Seven runs completed without a click crash. The jump back to 50% reached 50.03% on the candidate and 50.06% on synchronous. The edited block stayed at 415 points after visiting the end and at 643 points in the full scenario. Both full runs preserved typed text and selection and showed no misplaced Copy buttons.

- `0d3584a88` falls back to key lookup when the runtime source has no reverse index. Check the retained key map on large sparse lists in phase 3. The public type still expects the optional collection.
- `82f027511` recognizes content edits from their operations. Previously a keystroke on the Markdown source discarded all measured heights.
- `ca359ed1c` avoids a competing scroll write while macOS prepares a jump and holds the original viewport.

The full suite passed 5,638 tests with 8 skipped. Lint, project type checks with complete dependencies, the experimental build, browser comparisons from source and package, and 32 fixtures passed. The three fixes added 100 gzip bytes to the native list and 89 to web, bringing them to 26,693 and 23,884 bytes respectively.

**Resize follow-up.** Replacing measured heights with a single estimate during a width change could move the active paragraph or unmount it. The [focused resize check](experimental-backlog.md#markdown-resize) now keeps the same selection and restores the same position in the Release editor. The [indexed source trial](#indexed-markdown-trial) repeated the resize with the new handle and uncovered a separate caret placement problem.

### 3. Performance

#### Sparse key lookup before the cache fix

Chrome 159 ran three rounds with rotated build order. Each fresh page held one million 24-pixel rows. The key lookup requested both the index and position of a distant row. Subtracting the retained heap after ordinary scrolling from the reading after that lookup, following two garbage collections each time, isolates the cost of the lookup.

At `ca359ed1c` the fixed-size case retained an additional 33.0 MiB with default keys and 36.8 MiB with a custom extractor. The map kept every key scanned. It made subsequent lookups fast, but a new array discarded it and pinning a distant row rebuilt it. Ordinary scrolling without pins or key requests avoided that work. Both synchronous references returned no position for a distant unloaded row, so their lookup timings cannot establish equivalent performance.

The pinned edit check pinned a distant row, then replaced the array twelve times, updating a visible row and a distant row each time. It checked the rendered value, anchor and pinned row. With custom keys and fixed heights, median elapsed time including frame waits was 2,056 ms at `ca359ed1c`, 465 ms at `2e11e154` and 914 ms on each synchronous reference. The candidate read about 13 million keys in this stage. A separate post-prepend assertion expected the old position despite the two inserted rows. Exclude that assertion from the initial comparison and correct it in the retest.

#### Native Release baseline before bounded key lookups

The [native fixtures](../benchmarks/independent/README.md#native) ran on isolated simulators with Hermes Release hosts and identical native code across the three JavaScript builds. The candidate source at `5ded00005` matches `ca359ed1c`. These measurements predate `8ad597610`. They exclude physical devices and 120 Hz displays.

**iOS 26.5.** Each reference ran in two blocks of ten alternating pairs with the rewrite. Both strict blocks against `4c50ed9ef` passed. The original `005fa3f1` failed to show row 100 within 650 ms on both strict attempts. The comparison against that version continued with the missing-row check bypassed for the reference only. Treat those timings separately.

The candidate used less median CPU during scrolling and fixed-size array jumps. All three [timed modes](../benchmarks/independent/README.md#native) rendered uniform 48-point rows. The measured array omitted the fixed-size callback. The collection and fixed-size array supplied it.

For the measured array and collection, the four nonanimated index jumps took an extra 12.8–14.1 ms in paired request-to-target-event time against `4c50ed9ef`. The same sequence with prescribed settling frames took about 233 ms on both. No landing check failed in the timed blocks. Neither mode showed a corresponding slowdown against `005fa3f1`. The fixed-size array was faster on the rewrite. The newer reference defers overscan work around jumps (`373e962b7`). Its contribution to the difference has not been isolated. For measured rows with different heights, see the [separate comparison](#ios-uneven-chat-jumps).

**Android 15.** Each build ran in 12 separate processes in balanced order. The two first launches after emulator boot both used the original reference. The fixture scanned a 50,000-row rich-text feed four times, jumped eight times and then ran a 10,000-message chat with 240 prepends and eight streaming messages. The following values are medians, including those two cold starts.

| Measure | `005fa3f1` | `4c50ed9ef` | `ca359ed1c` |
| --- | ---: | ---: | ---: |
| First scan CPU (ms) | 2,165 | 2,147 | 1,993 |
| First scan frame duration p95 (ms) | 19.9 | 19.8 | 19.8 |
| First scan interval between draws p95 (ms) | 19.7 | 20.3 | 21.7 |
| Chat mount to coverage (ms) | 86 | 89 | 37 |
| Prepend CPU (ms) | 573 | 574 | 389 |
| Process PSS after prepends (MiB) | 105.4 | 105.3 | 114.4 |
| Process PSS after unmount and three forced collections (MiB) | 90.3 | 89.8 | 94.4 |
| Hermes allocated after those collections (MiB) | 1.55 | 1.55 | 1.51 |

Across four feed passes per launch the Android draw listener found one gap over two pixels in 9,612 candidate draws. It measured 483 pixels during a first pass and did not recur in six further launches. Neither reference had a gap over two pixels in its feed passes. Both references clipped the growing last message by 29 pixels in every run. The candidate kept it visible in all 12 runs.

The separate eight-jump sequence reached a full viewport with no measured row coverage at least once in every process on all three builds. Gaps over two pixels occurred on 25 of 292 draws on `005fa3f1`, 33 of 294 on `4c50ed9ef` and 17 of 209 on the candidate. All finished and settled within two pixels of full coverage. The probe samples visible row bounds at Android's `onDraw`. It cannot tell us which draws reached the display, how long a gap lasted or how many distinct jumps were affected.

The higher process memory warrants a controlled comparison. At the end of prepends all candidate runs had completed one full Hermes collection and all reference runs had completed two. By the last sample every build had completed five and reported a 12 MiB heap. Total JavaScript allocation was lower on the candidate. These snapshots cannot show peak memory or establish a leak. PSS values convert Android's KiB readings to MiB by dividing by 1,024.

Rechecking the same 12 warm launches per arm against `4c50ed9ef`, median PSS was 10.7 MiB higher at idle. Across the three forced collections the difference stayed at 4.6 MiB while both processes released about 4 MiB between consecutive readings. At the last sample, the rewrite reported 25.56 MiB of native allocations and 5.17 MiB of Java heap in use, compared with 26.34 and 5.21 MiB on synchronous. The smaller live heaps leave that PSS difference unexplained. The sequence supports collection timing as a contributor to in-chat memory. It does not establish a settled footprint or identify which pages stayed resident. The timed device slot was busy for both attempts at isolating chat from the feed on `8ad597610`. Memory categories, coverage and frame intervals on that build remain unverified.

#### App A Release first swipe

On an iPhone Air simulator running iOS 26.5, App A used the same Hermes Release host with the package builds of synchronous `1db0c83c4` and rewrite `8248a0054`. The app uses `KeyboardAwareLegendList` with recycled rows and hidden unmeasured items. It does not pass the optional synchronous adapter. Both probes disabled read receipts. The app and list sources differ from the older Debug trial below.

One functional pair and one separately recorded pair opened the same 112-entry chat, focused the composer, swiped 224 pt into history and returned to the end. In all four launches the final message moved from 553⅓ to 241⅓ pt relative to the host when the keyboard opened. It returned to 241⅓ pt after the swipe and return. Sticky headers were 102 on open, 104 on focus, 41 after swiping and 104 on return. Keyboard dismissal was outside this sequence.

Synchronous settled 712 pt from the end with row 97 first. The rewrite settled 765–771 pt from the end with row 96 first. The extra distance affects comparisons of work per gesture. At focus, after the swipe and after returning, 86 visible nonsticky row checks had no layout gaps and at most ⅓ pt of native position or size error. Both recordings had a largest uniform horizontal band of 23 pt, with at most 8 pt at the top and none at the bottom. The 30 fps recordings cannot rule out shorter glitches. Both attempts to reserve an exclusive timing slot on the compatible host expired while other builds were running. Release JS frame intervals and process memory remain unmeasured.

#### App A first swipe on iOS

Six alternating pairs compared synchronous `4c50ed9ef` with rewrite `407de0e54` in App A. The same iOS 26.5 simulator ran the same installed Fabric Debug client. Each fresh launch opened the 112-entry chat, focused the composer and swiped from (266, 224) to (266, 448). All runs started on message index 103 with header 102, reached header 41 and returned to the end with header 102. Both packages were built from clean archives. The React Native entry hashes start with `aa0225ba` and `04755061`. The app probes were identical except for the build label. The list code had no instrumentation. The chat uses the keyboard wrapper without requesting the optional synchronous adapter.

Medians per launch over the first two seconds from JS touch handling, excluding a separate recorded launch of each build.

| Metric | Synchronous | Rewrite |
| --- | ---: | ---: |
| First shared offset change over 1 pt, ms | 39 | 39 |
| UI callback interval p95, ms | 16.67 | 16.67 |
| Longest UI interval, ms | 34.46 | 16.67 |
| JS callback interval p95, ms | 32.09 | 35.09 |
| Longest JS interval, ms | 67.84 | 45.99 |
| React time in the list subtree, ms | 106.25 | 96.75 |
| Calls to render an item | 16 | 14 |
| Peak process footprint above pre-swipe median, MiB | 14.14 | 13.72 |

The rewrite spent 6.2–15.5 ms less in React in every pair. Its reported offset changed about 50 pt farther, including any content corrections. It settled with row 92 first in five runs and 93 in one. Synchronous settled on 93 each time. The same input did different amounts of work. Sampling the shared value once per UI frame cannot resolve small differences in native input latency or explain the separate programmatic jump results.

Five synchronous runs had one UI interval over 25 ms around 330 ms into the swipe. The rewrite had none. JS had 79 intervals over 25 ms on the rewrite and 67 on synchronous, including 43 and 32 respectively in the first half-second. Only two rewrite intervals exceeded 50 ms, compared with eight on synchronous. Across paired launches the JS p95 difference ranged from −0.84 to +7.30 ms. These are callback intervals in Debug. They do not establish a production frame-rate win.

Process footprint was sampled every 50 ms against the preceding 700 ms median. The paired difference in growth ranged from −3.03 to +1.68 MiB. Individual processes sometimes released hundreds of MiB during settling, so retained memory remains unresolved. The native bounds of 343 nonsticky rows sampled before the swipe, after it and on return agreed with the reported layout within 0.17 pt. The two recordings had no nearly uniform horizontal band over 16 pt across the chat viewport in 580 captured frames. Capture gaps reached half a second. This check cannot rule out brief blanks.

#### What changed the JS p95 in App A

The JS probe clocks the interval between successive `requestAnimationFrame` callbacks. This version of React Native schedules those callbacks through its timer manager. Each two-second sample had about 110 intervals, so the sixth longest set p95. A higher p95 can coexist with fewer very long stalls.

In the original six pairs, the rewrite called `renderItem` separately for messages 91 and 90 on every swipe. Across those twelve intervals, the median gap was 41.1 ms. The first list render started a median 17.2 ms after the preceding callback, leaving 24.0 ms to the next callback. On synchronous, five of six swipes called `renderItem` for 91, 111 and 91 in a single interval. That concentrated work in fewer, longer bursts. Eight of the rewrite's 43 early intervals over 25 ms immediately followed 91 or 90 and contained no list render. Synchronous had no such early intervals. The rewrite also reached message 84 in four swipes and synchronous in none. Excluding only intervals with that message reduces the rewrite's median p95 from 35.09 to 33.32 ms. This is a sensitivity check, since a change in distance can affect the rest of the swipe too.

Four additional pairs on the original builds traced Fabric and list scroll events. In two rewrite launches the first scroll handler for message 91 started 1.31 and 16.62 ms into the interval. Fabric took 22.47 and 22.50 ms respectively, yet the JS callbacks were 26.00 and 41.26 ms apart. Across the four pairs, median time inside Fabric's `performWorkOnRoot` was 348 ms on synchronous and 308 ms on the rewrite. Time inside the list scroll handler was 19.6 and 15.6 ms respectively. Nested calls count once per category. Those elapsed times include other components and omit uninstrumented JS work. The extra tracing and timer changed the sampling conditions, so the traced p95 values are excluded from the comparison.

With the extra probes removed, six fresh pairs compared `ea6d23cce` (including the momentum fix) to the same synchronous package. JS p95 was lower on the rewrite in five pairs. Its median was 30.13 ms against 32.36 ms. Across the six swipes there were still more JS intervals over 25 ms (67 versus 63), fewer over 50 ms (2 versus 8), and fewer UI intervals over 25 ms (0 versus 6). React time was lower in every pair (median 95.25 versus 105.6 ms). All launches passed the same header, return and position checks across 343 nonsticky row samples. The rewrite reached 84 twice. It settled on 92, one row farther than synchronous. The first sampled movement came 0–18 ms later in the paired launches. A UI sample per refresh cannot establish native input latency.

The repeat still showed separate renders for 91 and 90. Nine of the twelve intervals started list rendering after at least 14 ms and three started earlier. Median times from render start to the next callback were similar (24.14 and 23.52 ms). The callback intervals themselves were 41.93 and 25.52 ms. Which side of a callback the scroll arrives on matters. These results do not isolate an effect of the momentum fix.

The three longest rewrite intervals across both batches (79–92 ms) coincided with process footprint drops of 259–336 MiB. The samples cannot establish a GC cause. Keep these stalls separate from the more frequent 40 ms intervals. Before tuning the list, repeat with a Release client and capture runtime pauses alongside the scroll and commit timeline.

#### iOS uneven chat jumps

The [functional check](../benchmarks/independent/README.md#measured-chat-jumps) at `6c6c068a0` with the proposed scroll margin (`f98eae9c`) missed the last jump to row 1200 three times in four attempts on each of the iPhone 17e and Air simulators. The promise resolved with 1199 on top and 1200 still 125 pt down after 2.5 s. A fractional estimate made the prefix search select 1199 at the exact start of 1200. Measuring 1199 at 350 pt against its 224.889 pt estimate moved 1200 by the difference. Commit `e3d00f705` tolerates rounding at this boundary. The same failure reproduced before the fix on iPhone 17 and cleared in all four attempts after it.

A separate Hermes Release run on Dev (iOS 26.5 simulator) used the same list modules as the successful functional check, rewrite `8866f2ab` including the uncommitted scroll margin and synchronous `4c50ed9ef` (`ea4ff579`). Both used the same prebuilt native host and 10,000 messages. This timed comparison has yet to be repeated with each version’s own native adapter. The collection came from the same helper in both builds. Each round mounted a fresh list and jumped to 6000, 80, 8200 and 1200. The table gives medians of **four-jump sums** over ten alternating pairs per data mode, excluding warm-up. The first event is the first reported offset change over 1 pt. Alignment starts at the first frame with the target within one physical pixel of the top for 250 ms. CPU covers the observation period including this stability check.

| Four jumps, ms | Array sync | Array rewrite | Collection sync | Collection rewrite |
| --- | ---: | ---: | ---: | ---: |
| First scroll event | 51.0 | 59.1 | 52.2 | 65.9 |
| Stable alignment | 417.9 | 83.6 | 417.7 | 99.9 |
| Process CPU | 105.7 | 74.6 | 114.1 | 82.8 |

Alignment and CPU improved in all 20 pairs. The first event arrived later in 19 pairs. All 352 jumps across both builds, including warm-up and separate coverage runs, resolved and landed within one pixel without final gaps, overlap or order errors.

A separate Release trace of 24 rewrite and eight synchronous jumps to row 6000 showed where the first event waits. The rewrite issued the scroll command after rendering destination rows. Median time from request to write was 1.44 ms and from write to first event was 4.66 ms, including native mounting. Synchronous issued the command immediately. First event medians were 6.37 and 5.22 ms respectively. The simulator used an ordinary slot, so treat these as diagnostic timings. Keep the current ordering to avoid scrolling into rows that have yet to mount.

During the coverage runs, measuring all mounted rows once per frame detected a single gap sample on 34 of 80 rewrite jumps and 17 of 80 synchronous jumps after warm-up. The native measurement and the display can sample different parts of a commit. Two separate 32-jump recordings with a moving marker and contrasting empty background showed no exposed list background in the captured jumps. The Dev recording included one rewrite and four synchronous measurement misses. The recordings averaged 60 fps with capture intervals up to 67 ms. They cannot rule out a transient blank between samples.

#### iOS scroll coverage

A 600 pt viewport scrolled by 170 pt per frame for 40 steps through 150 pt rows. Each test ran with plain rows and with horizontal lists inside the rows, with the outer synchronous adapter enabled and disabled. Both iOS 26.5 Release hosts used the same JS bundle. One had the rewrite's native adapter, the other the adapter from synchronous `4c50ed9ef`.

With 250 pt of draw distance the rewrite could reuse the mounted rows with only 125 pt remaining. UIKit could then apply the next 170 pt step before new rows mounted. In 120 walks the rewrite left a 20 pt gap at step 16 and a 10 pt gap at step 23 every time. Most disappeared before the next display refresh. One recording showed the 10 pt band while the replacement rows were late. The change in `889c4f296` requires enough room for another observed step in the same direction before reusing a window. It preserves the draw distance. The changed version and synchronous each covered all 120 walks.

After the fractional boundary fix, a second test on the same iPhone 17e simulator compared `0f9e34eda` with and without the margin change and synchronous. All 48 walks reached each step and landed at 6800 pt with row 45 first. Without the change, all 16 walks had both gaps in committed UIKit states. The changed rewrite and synchronous each had zero gaps across 16 walks. No inner lists lost coverage. The minimum trailing buffer for the rewrite went from −20 to +10 pt. A sudden increase in speed can still outrun this buffer.

A separate gesture test used 10,000 variable-height messages in an array. Each of the two hosts ran the rewrite and synchronous twice. Starting near row 6000, each trial swiped up and then down with time to settle in between. Across 16 swipes the largest measured seam was 0.08 pt. The rows stayed in order, each swipe produced one drag and one momentum sequence, and the reported first row matched UIKit after every pair.

With only 100 ms between opposite swipes, all eight trials reversed during momentum and settled on row 5998. Coverage, ordering and reported first rows still matched. Two of four rewrite trials delivered consecutive momentum-end callbacks after the reversal, compared with zero of four synchronous trials. The [follow-up trace](experimental-backlog.md#ios-momentum-after-a-reversal) identified the extra event from a correction write. After the fix, none of twelve rewrite trials delivered a duplicate.

The earlier uniform-row follow-up used the two native adapters in four comparison blocks. The original timing host used a different native build. With either adapter the rewrite's first event generally came later for measured arrays and collections, and earlier for fixed arrays. CPU was lower. These checks ran without exclusive timing capacity, sometimes under high host load. Treat them as functional checks. All 40 pairs passed the boundary checks.

#### Bounded key lookup and matched Chrome runs

At `8ad597610` default array keys resolve as canonical integer indices. Other keys use a cache of up to 128 requested results. The list checks retained indices against the current data and rechecks misses after edits. No public API changed. The minified named exports are 24,062 gzip bytes on web and 26,874 on native. With the collection they are 24,976 and 27,817 bytes.

In the repeated million-row probe, the first custom-key lookup changed retained heap by less than 10 KiB relative to the preceding scroll, compared with a 36.8 MiB increase at `ca359ed1c`. Twelve pinned array edits took 449 ms and 2,322 key reads, compared with 1,974 ms and about 13 million reads on the unbounded build in this run. Default keys needed no row reads. Fifty distinct uncached far custom keys still took about one second in total because each required a scan. The corrected prepend check passed. Three of 18 pinned scroll samples missed a single frame after remount, also observed on earlier versions. The isolated Markdown Release app passed the end edit and return jump followed by a click and typing.

Each synchronous reference ran against the candidate in ten alternating Chrome timing pairs and three memory pairs over 256 windows. Both timing files and both memory files record Chrome 159.0.8154.108. The rewrite retained less heap than either reference across the memory stages. Two repeatable problems also reproduced on the build before the cache change.

- In the 100,000-row fixed-size array, the first jump to row 80,000 took about 1.2 seconds. Six jumps used 1,750 ms of process CPU against 91 ms for `005fa3f1` and 1,728 ms against 93 ms for `4c50ed9ef`. All landed correctly. The two arms each requested roughly 95,000 sizes, so callback count alone does not explain the cost.
- With measured rows, the rewrite missed 30 of 60 scroll checks in every timing round. Both references missed zero. The fixture requires the exact expected row aligned to the top edge and a row at the bottom edge. A miss alone does not identify a blank frame.

#### Chrome fixes and phase 3 assessment

At `820ab4f1c` the geometry retains zero sums in the Fenwick tree. Repeatedly deleting and reinserting the same keys during a long jump dominated the CPU profile. Keeping the sums reduced the first profiled jump to row 80,000 from 1,318 ms to 13 ms. The alternating-size case stores 80,006 entries instead of 40,000. This trades memory for latency on that path. The sparse scrolling memory fixture does not reproduce the same prefix scan.

At `8cb88c8bd` the web list accepts measurements during a pending scroll frame if the inputs and data revision match. Previously the next scroll event could preempt every ResizeObserver delivery until scrolling ended. The trace showed 10-pixel overlaps before paint and missing measurements on 55 of 60 frames. The revised trace had no missing measurements or alignment failures. An edit awaiting commit still defers measurement of the old content.

Ten alternating production Chrome pairs per reference passed every boundary and alignment check in all four modes. The six fixed jumps used median process CPU of 70.1 ms against 82.2 ms on `005fa3f1`, and 69.2 ms against 94.6 ms on `4c50ed9ef`. The built package also passed the jump and measured-scroll checks. Three memory pairs against `005fa3f1` retained about 1.1 MiB less after the long measured scroll. The [append CPU difference](experimental-backlog.md#measured-row-appends-on-web) did not extend the two-frame checks.

The named list export measures 24,044 gzip bytes on web and 26,860 on native. Adding the collection brings those to 24,956 and 27,803 bytes. The test suite passed 5,646 tests with eight skipped. Lint and the source, types and web example type checks passed.

Performance testing is complete with gaps. The Android memory difference, draw intervals and rare feed gap remain open. The original native Release baseline predates both the bounded cache and the change to zero sums. The [Android follow-up](#android-release-follow-up) covers distant fixed jumps and a partial memory rerun. The iOS first-event delay persists with uneven rows even though those jumps reach stable alignment sooner. These results support further trials without establishing general performance parity.

### 4. Feature parity

#### Consumer migration

The [list types](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/src/experimental/collectionTypes.ts) accept a single handle from [`createDataSource` or `useDataSource`](../src/data-source.ts). Arrays use `data`. For [caller-owned storage](data-source.md#storage-you-already-own), supply `getLength`, `getItem` and `getKey`. The factory manages revisions, subscriptions and batching. Existing hand-written sources still fail the [type check](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/__tests__/experimental/collection.types.tsx) even if a JavaScript swap works.

A source inventory at Legend Apps `3990de35` found 14 class declarations implementing the old contract, including a test example. This counts declarations, not affected screens. Two production callers illustrate the migration cost.

- Markdown passes `MarkdownBlockDataSource` to the list. Its indexed mode reads block IDs from the document adapter on demand and can look up a block by ID without storing the whole document in JavaScript.
- The source editor passes `SourceLineDataSource`. It can represent a run of lines by the first ID and a count, and split runs on edits.

Both editors can keep their existing storage. Report each edit with the source methods and group related changes in `batch`. Keep the synchronous entry available until first paint, memory and editing have been checked in the apps. For App A's chat, the keyboard wrapper already receives an array via the `data` prop. That path needs no source conversion.

The native example app confirms this boundary. In an isolated copy at `412bb3595` with the pending native changes and complete example dependencies, `tsc:example` passed with the usual entry points. Pointing the two list aliases at `src/experimental` and the collection alias at `src/data-source.ts` produced four diagnostics. The [fixture source](../example/screens/fixtures/MutationDataSource.ts) has a different `splice` contract and the chat, grid and million-row Markdown fixtures pass that source to the list. No other diagnostics remained. Preserve the million-row fixture's lazy item creation when assessing any migration.

#### Large document migration checks

Use the editor's reverse lookup when pinning the active block or either end of a selection. Markdown exposes it as `getIndexForBlockId`. Pass it through as `getIndex` and convert the missing result from `-1` to `undefined`.

A viewport probe at `fa589bd51` used the Markdown and source editor classes from Legend Apps `dc51affd` with simulated native block access. Pinning the last of one million blocks by key took 1,000,005 block ID reads with the original Markdown interface. Exposing its existing reverse lookup took one such lookup and eight ID reads, including the mounted rows. These are access counts. Native lookup time and memory still need app measurements.

At `031614525` the same probe wrapped both editors with `createDataSource` and forwarded the operations from each storage change to `applyChanges`. Pinning the final block took eight ID reads and one reverse lookup. Deleting a preceding empty block and splitting the active block retained its slot with both Markdown storage modes. The source editor retained its compact runs through an append, a layout invalidation and an insertion, ending with 2,000,001 lines. The probe exercised the real TypeScript classes with simulated native reads. Neither app has switched entries.

The [generated-row test](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/__tests__/experimental/DataSource.test.ts) at `d6c839def` uses no backing array. It jumps to row 600,000 and pins the unloaded final row of a million with fewer than 100 key and item reads. A separate Chromium check of the built package used a dense ID array with lazy row contents. It counted 22 combined reads at mount and 44 cumulatively after jumping to row 300,000. The pinned key moved to the correct index after an insertion. Both indexed and array-backed collections showed a 24 px shift after the jump settled and occasional 2 px anchor changes after inserting above the viewport. Track those separately from storage migration.

Repeat these checks when changing each app.

- **Markdown.** Remove an empty block just before the active editor, then split the active block. Keep its original key and mounted input through both changes. Test indexed and fallback storage. Confirm the caret, focus and selection survive in the app.
- **Source editor.** Start with a million lines, append a million as a single run, invalidate a range of heights and edit near the start. Check the line count and IDs without expanding the runs. Keep native document revisions separate from list revisions because layout changes also advance the latter.

#### Indexed Markdown trial

Legend Apps `58aa0290` in an isolated checkout uses the indexed factory for both the lazy document adapter and the fallback ID array. Markdown owns storage and forwards each edit through `applyChanges`. The factory owns subscriptions and revisions. A test with 100,000 simulated blocks resolved the final key with one ID read and one reverse lookup.

The trial used the experimental package throughout the app bundle. The vendored package lacks this overload. Explicit React type imports in `8cf381191` restored contextual typing for inline list callbacks. Markdown type-checked against the built package and all 574 editor tests passed. The whole Legend Apps workspace still reported 98 diagnostics outside Markdown, including other hand-written sources.

In the 2,401-block macOS Release document, the return jump from 99.5% to 50% worked, as did editing at the end. With `381a8d422`, the [resize check](experimental-backlog.md#markdown-resize) restored the selected paragraph exactly. The [click after two jumps](experimental-backlog.md#markdown-caret-after-two-jumps) also landed correctly after Legend Apps `e66f38a5` preserved the click relative to the block while mounting the editor.

#### Markdown Release scrolling and editing

Two pairs on the same 60 Hz Mac compared the rewrite at `b5caf66a5` with synchronous `9dec8f148` in opposite orders. Legend Apps `6f9ae51e` used the same Release executable, macOS adapter, indexed source and 2,401-block document in both builds. Each run opened a fresh copy, jumped through the document, edited and split block B1804, returned to the middle, scrolled for five seconds each way, resized and saved. The input stepped the accessibility scrollbar at 60 Hz. Physical wheel and trackpad behavior remain unverified.

In all four runs, focusing B1804 left the scroll position and the next block fixed. The rewrite's focused text area changed from 225 to 226 pt on the 1× display. Both lists tolerate one physical pixel of variation in a measured row. The caret landed at offset 886 and advanced to 897 after typing. B1805 moved down 24 pt after typing and another 44 pt after the split in both lists. The four saved documents were byte-identical.

| Measurement | Synchronous, pairs 1 / 2 | Rewrite, pairs 1 / 2 |
| --- | ---: | ---: |
| Blocks traversed down | 84 / 84 | 88 / 88 |
| Blocks traversed up | 103 / 103 | 106 / 106 |
| JS thread group CPU down (ms) | 605 / 486 | 636 / 635 |
| JS thread group CPU up (ms) | 504 / 434 | 508 / 494 |
| Process instructions per second down (billions) | 2.30 / 2.32 | 3.37 / 3.36 |
| Process instructions per second up (billions) | 2.05 / 2.11 | 2.56 / 2.56 |
| Final process footprint (MiB) | 92.7 / 93.3 | 100.8 / 100.5 |
| Peak process footprint (MiB, rounded) | 189 / 189 | 197 / 198 |

Both builds presented 59.5–59.8 visible updates per second. Scroll CPU includes the settling interval and groups threads whose names contain JavaScript, Hermes or JSI. Instruction rates use the process counters nearest 0.5 and 4.5 seconds after input began. The extra work persists during continuous motion. The process counters include native work, and footprint alone cannot distinguish live objects from reserved memory. The runs also differed in setup before editing. Synchronous needed five extra scrollbar adjustments to reach the same paragraph.

#### Markdown memory diagnostics

Two separate pairs repeated the Release workload above with heap and VM snapshots. Before continuous scrolling, allocated native bytes were slightly lower on the rewrite. By the end of the return scroll its footprint was 9.7 / 9.0 MiB higher. The gap remained 9.3 / 8.5 MiB after saving and ten extra seconds idle. Both apps briefly incurred about 85 MiB of graphics memory during input, which drained before these readings.

For diagnosis only, the runner invoked React Native’s memory warning handler after the idle checkpoint. All four app logs confirmed that Hermes ran a collection. All four documents matched the timed runs byte for byte.

| Measurement (MiB) | Synchronous, pairs 1 / 2 | Rewrite, pairs 1 / 2 |
| --- | ---: | ---: |
| Native bytes allocated before collection | 36.0 / 35.6 | 40.1 / 41.6 |
| Native bytes allocated after collection | 31.5 / 31.6 | 31.2 / 31.4 |
| Dirty pages in Hermes segments after collection | 14.1 / 14.1 | 14.0 / 13.9 |
| Process footprint after collection | 85.7 / 85.6 | 87.3 / 92.2 |

The excess in allocated native bytes disappeared after collection. For example, the rewrite had 8,971 / 9,853 fewer AppKit color objects after collection, compared with 87 fewer in each synchronous run. Those colors account for less than 1 MiB per run. The snapshots do not identify the JavaScript owners or measure the total allocation rate. The remaining footprint difference was in dirty allocator pages, consistent with fragmentation. The Hermes figures measure pages in use rather than individual live JavaScript objects.

#### Repeated Markdown scrolling

Two more pairs in opposite orders repeated the same five-second down and five-second up scrollbar movements five times in each process. Each reading followed at least 5.5 seconds of visible quiet. The driver saved the same document in all four runs and requested no collections.

| Idle footprint (MiB) | Synchronous, pairs 1 / 2 | Rewrite, pairs 1 / 2 | Difference, pairs 1 / 2 |
| --- | ---: | ---: | ---: |
| Before scrolling | 75.4 / 76.6 | 73.3 / 75.6 | −2.1 / −1.0 |
| Cycle 1 | 88.8 / 90.1 | 97.4 / 98.3 | +8.6 / +8.2 |
| Cycle 2 | 94.7 / 92.2 | 106.0 / 106.4 | +11.3 / +14.2 |
| Cycle 3 | 96.7 / 97.4 | 110.9 / 110.6 | +14.2 / +13.2 |
| Cycle 4 | 102.0 / 102.9 | 119.1 / 118.9 | +17.1 / +16.0 |
| Cycle 5 | 107.2 / 107.8 | 127.0 / 128.3 | +19.8 / +20.5 |

Both grew across repeated visits to the same blocks. The gap widened by about 3 MiB per cycle after the first. Resident pages in the Hermes reservation accounted for only 3.1 / 3.4 MiB of the final difference. These counters cannot establish when garbage collection ran or whether the gap eventually levels off.

Cycles 3–5 covered B1178 to B1286 and back in both builds, 108 blocks each way with 301 inputs per leg. Earlier cycles differed in starting or ending block. The final offsets differed by about 200–240 pt across builds. In all six matched cycles the rewrite used more JS thread time, averaging 1,001 ms against 906 ms including settling. Frame-based travel estimates were 2.4% greater on the rewrite. Normalizing by those estimates reduced the difference from 10.5% to 7.8%.

Process CPU time rose 4.6% while process instructions rose 32%. The rewrite executed 2.82–2.86 hardware cycles per nanosecond of CPU time against 2.17–2.22 on synchronous. This explains why time alone understates the extra work. The counters cover the whole app and do not identify which code executed the instructions.

A separate diagnostic pair ran the rewrite first and repeated the five cycles, then saved and collected once through the same memory warning handler. The debugger attached only after the workload. Before collection the rewrite had 62.1 MiB of native allocations against 51.4 MiB. After collection the totals converged to 37.4 and 37.7 MiB. Dirty pages in Hermes segments also converged to 22.5 and 22.6 MiB.

The process footprint still differed by 14.5 MiB after collection (124.0 against 109.5 MiB). The allocator’s small-object pages accounted for 14.44 MiB of the gap, unchanged through collection. The practical cost is higher process memory during repeated scrolling, even though the snapshots show no excess in allocated native bytes after collection. This diagnostic does not establish a leak or identify the allocation sites.

#### Markdown scroll direction and row churn

On the first downward scrollbar pass, the rewrite changed its buffer direction 90 times in 385 published frames. Among 45 observed steps with a decreasing offset, 44 followed a change in estimated content height. In all 44, the fraction of the scrollable range still increased. For example, when height shrank 162 pt near the middle, the offset fell 11 pt even though the scrollbar advanced the equivalent of 70 pt. Flipping the buffer bias discarded rows that the next step needed again.

Two disposable experiments tested the cause on the same Release workload. Instruction counts came from builds without JS probes, measured in both orders against the rewrite.

| Downward scroll | Blocks traversed | Process instructions per block (millions) | JS thread instructions per block (millions) |
| --- | ---: | ---: | ---: |
| Synchronous control (one run) | 84 | 139 | 41 |
| Rewrite control (four runs) | 88 | 188–195 | 66–67 |
| Delay reversal by half the draw distance | 88 | 158–160 | 53 |
| Hold direction when the model total changes | 86 | 158–163 | 54 |

The distance threshold preserved both endpoints but failed an existing real-reversal test. Holding direction on changes to the model total passed the existing tests but shifted the preceding jump by four blocks. In a separate instrumented pair, this reduced downward row renders from 268 to 132, Fabric node creations from 1,845 to 1,053 and cumulative JS allocations from 40.9 to 28.7 MiB. These counts include probe overhead. Upward scrolling showed no consistent instruction savings.

Synchronous uses geometry reported by the native event. In a separate viewport test, checking the model total missed a delayed native resize and suppressed a real reversal while the resize was pending. Comparing successive native content sizes handled both sequences and preserved immediate reversals at stable sizes. That variant still needs real scrolling, coverage and jump checks. None of these prototypes changed the product. The first-pass results do not explain the entire repeated-scroll memory gap. Physical wheel and trackpad input remain untested.

#### Reusing released Markdown rows

Before the change below, the rewrite reused a row's mounted content if an incoming row of the same type needs its slot in the same update. Otherwise it cleared the slot and unmounted the subtree. Markdown distinguishes block types, heading levels and nesting depths, so compatible rows often arrive in different updates. Synchronous can reuse mounted content across those updates.

One experiment retained more nearby rows while a paragraph was pinned. This only reduced assignments to empty slots by 9% (589 to 534) in cycles 3–5. A second experiment kept released content mounted in the existing pool and preferred a spare of the same type. Neither included the direction change above.

The instrumented comparison below uses cycles 4–5. In cycle 3 the reuse build received fewer scroll events. In the last two cycles the app received 1,196 and 1,195 events, measured 438 rows in each build and completed 706 Fabric commits in each. Both traversed 108 blocks each way.

| Counter across the last two cycles | Rewrite | Reuse by type |
| --- | ---: | ---: |
| Assignments to empty slots | 395 | 0 |
| Item renders | 438 | 408 |
| Native row wrapper renders | 438 | 834 |
| Fabric node creations | 3,555 | 0 |
| React fiber unmounts | 11,455 | 0 |
| Cumulative JS allocations including probes (MiB) | 78.0 | 63.0 |

The extra 396 wrapper renders came from marking released rows inactive. The reduction in allocations came with almost as many item renders. The larger difference was whether the renderer rebuilt each subtree. Fabric continued to clone nodes for updates in both builds.

Two separate Release pairs on Big used the same builds without JS probes in opposite orders. Each used a fresh profile and identical scrollbar inputs. Both builds reached the same block and offset after each leg of cycles 3–5 and saved byte-identical documents. Two earlier pairs with concurrent device activity are excluded.

| Metric (pairs 1 / 2) | Rewrite | Reuse by type |
| --- | ---: | ---: |
| Idle footprint after cycle 5 (MiB) | 125.8 / 129.1 | 113.4 / 113.9 |
| Lifetime peak at cycle 5 (MiB) | 227.1 / 226.8 | 211.8 / 212.3 |
| Process instructions per round trip (billions) | 24.70 / 24.63 | 20.57 / 20.56 |
| Main thread instructions (billions) | 16.42 / 16.29 | 12.89 / 12.86 |
| JS thread instructions (billions) | 6.74 / 6.78 | 6.08 / 6.09 |
| JS thread CPU time (ms) | 1,055 / 1,092 | 1,170 / 1,131 |
| Process CPU time (ms) | 4,936 / 5,166 | 4,863 / 4,893 |

Instructions and CPU time are means per round trip across cycles 3–5, including settling. Most instruction savings came from the main thread. JS spent more time on efficiency cores (57% / 59% against 34% / 50%). This is consistent with fewer instructions taking longer. JS CPU time increased in both orders. These runs establish no speedup in visible scrolling. Idle memory kept growing in both builds. The earlier synchronous runs used different scroll endpoints, so a direct comparison is still needed.

The prototype passed 276 of 277 experimental tests. It kept header 0 mounted after a rapid sequence of jumps had settled. The accessibility probe found 14 text rows at each repeated endpoint against 5–8 on the rewrite. A production version should exclude inactive rows from focus, accessibility and measurement, clear obsolete content after jumps and edits, and avoid rendering the full row wrapper just to deactivate it. Moving a row far away depends on a position signal that sticky, horizontal and custom hosts do not all use. Web handling remains untested. No runtime change was applied.

#### Mounted row reuse and scroll direction in the rewrite

The updated native list (`40e31a6c9`) keeps ordinary recycled vertical rows mounted in their existing slots after they leave the buffer. It prefers a compatible slot released in the same update, then one of the same type released earlier. It does not grow the pool to keep a copy. A test tracks one component instance across items 2, 12 and 22 and verifies that moving back to its previous position requires no additional cell render. Horizontal rows, sticky headers, custom position views and web rows still release their content.

A released host loses its measurement registration, layout handler, synchronous ID and pointer events. It moves out of view and requests that the platform hide its descendants from accessibility. A data generation or renderer change discards released content. End-relative offsets can have any finite negative value, including −1,000,000 pt, so the inactive marker stays separate from the coordinates sent to native.

On a scroll event that reports a change in content extent, the viewport keeps its current buffer direction. This avoids reversing the buffer when the scrollbar fraction advances but a shorter document moves the offset backwards. A genuine reversal at stable size still takes effect immediately. One coinciding with a resize can take an extra event.

The comparison uses synchronous `23b0deea9`, the prior rewrite at `5239a25e1` and the updated rewrite at `40e31a6c9`. All three macOS Release apps use the same native executable verified after stripping signatures, indexed data source, editor and adapter. Among 1,204 modules, only the list differed. The shared adapter predates a change to iOS sticky headers. Each run starts with a clean profile, edits and splits B1804 in the 2,401-block document and scrolls five round trips using 301 accessibility scrollbar steps per leg. This does not measure trackpad input.

Two clean pairs ran in opposite orders on Big. All four saved byte-identical documents. The editor kept the focused paragraph within 0.15 pt of its starting position through typing, including the height change. After warm-up each leg traversed 108 blocks between B1178 and B1286. The builds ended on the same blocks and showed the same sequence of text markers, with offsets differing by 70–82 pt within the endpoint blocks. The first down pass crossed 84 blocks in synchronous and 86 in the rewrite, so first-pass work is normalized by block count. Repeated costs are means per round trip over cycles 3–5.

| Metric | Synchronous first | Rewrite second | Rewrite first | Synchronous second |
| --- | ---: | ---: | ---: | ---: |
| First down pass, million process instructions per block | 140.8 | 150.0 | 146.8 | 141.0 |
| Process instructions per round trip, billions | 19.01 | 21.05 | 20.65 | 19.06 |
| Main thread instructions, billions | 13.52 | 13.33 | 12.94 | 13.38 |
| JS thread instructions, billions | 4.10 | 6.09 | 6.09 | 4.15 |
| JS thread CPU time, ms | 954 | 1,197 | 1,237 | 1,002 |
| Process CPU time, ms | 5,098 | 5,106 | 5,439 | 5,228 |
| Idle footprint after cycle 5, MiB | 107.1 | 117.6 | 118.6 | 111.1 |
| Lifetime peak after cycle 5, MiB | 205.0 | 216.1 | 215.3 | 209.0 |

Main thread work is close. The rewrite still executes 47–49% more JS instructions and 8–11% more process instructions per repeated trip. Both apps grew in memory over five cycles. The rewrite ended 7.5–10.5 MiB higher. These are process footprints, including uncollected objects and allocator pages. This run cannot distinguish the two. Some legs showed fewer than 55 visible updates per second in both implementations, including two at 46 on the rewrite. These samples establish no frame-rate win.

The accessibility probe counted 14–15 text and code rows at the repeated endpoints in the rewrite and 19 in synchronous. The probe counts offscreen elements too. Keyboard traversal and screen-reader exclusion of individual released controls remain unverified. Three additional pairs flagged for concurrent device use are excluded.

One additional clean pair directly compared the two rewrites, updated first. First downward process instructions fell from 194.0 to 150.1 million per block (88 and 86 blocks). Repeated round trips fell from 24.20 to 21.28 billion process instructions, including 6.74 to 6.11 billion on the JS thread and 15.98 to 13.57 billion on the main thread. JS CPU went from 1,160 to 1,107 ms. Both reached B1178 and B1286, at different offsets inside those blocks. Before scrolling the old and updated builds occupied 71.5 and 76.2 MiB. After five round trips they occupied 121.0 and 119.0 MiB. Peak footprints were 222.4 and 217.6 MiB. This single pair shows a smaller footprint difference than the disposable prototype. It includes both changes, so it cannot attribute the savings to either change alone.

#### Why the rewrite did more JS work in Markdown

Markdown keeps the focused paragraph mounted with `alwaysRender`. A pinned row can sit far beyond the contiguous range, so the rewrite at `40e31a6c9` disabled both ways to keep the current frame. Every small scroll rebuilt the window and scheduled a React update. When measurements returned the existing sizes, the native list scheduled another update with the same frame.

The counters below cover three complete repeat trips (cycles 3–5, 648 blocks). The rewrite produced 738 frames identical to the previous rows and republished 601 unchanged measurement batches. The other 1,062 commits reached Fabric. These include moving released rows out of view in one commit and assigning new content in another.

| Release diagnostics | Scroll events | Markdown row renders | React commits | Fabric root completions |
| --- | ---: | ---: | ---: | ---: |
| Synchronous `23b0deea9` | 1,799 | 593 | 529 | 529 |
| Rewrite | 1,800 | 614 | 2,401 | 1,062 |
| Reuse identical ranges | 1,798 | 615 | 1,662 | 1,060 |
| Reuse covered windows and skip unchanged measurement publications | 1,802 | 612 | 345 | 345 |

The disposable prototypes excluded extra pinned rows from the trailing edge used to test coverage. The first reused a frame only for an unchanged range. The second also kept the mounted rows until less than one draw distance remained in the direction of travel. This lets multiple rows enter and leave in one update. The combined version also checked the result of the synchronous measurement batch before publishing it. It still measured 654 rows against 655 in the rewrite. All 1,457 reused frames in the combined diagnostic contained the expected visible indices. The prototype diagnostics overlapped unrelated device activity, so only counts are used from them.

Separate uninstrumented Release pairs on Big used the same native host, editor, indexed source and five-trip workload as above. Each row below is a single launch. Instructions and JS thread CPU are means per 216-block round trip across cycles 3–5. The footprint is the idle process footprint after cycle 5.

| Pair in launch order | JS instructions (billions) | Process instructions (billions) | JS CPU (ms) | Footprint (MiB) |
| --- | ---: | ---: | ---: | ---: |
| 1 · Rewrite | 6.22 | 21.49 | 1,233 | 120.0 |
| 1 · Combined | 3.35 | 16.94 | 846 | 109.0 |
| 2 · Reuse covered windows | 3.56 | 17.53 | 880 | 107.7 |
| 2 · Reuse identical ranges | 5.53 | 20.52 | 1,163 | 119.3 |
| 3 · Combined | 3.36 | 16.64 | 873 | 109.1 |
| 3 · Synchronous | 4.01 | 17.36 | 1,041 | 107.0 |

Reusing a covered window had the largest effect. In pair 2 it cut JS instructions 36% relative to the identical-range check. Pair 1 cut JS instructions 46% and process instructions 21% relative to the rewrite. The combined prototype ran second in pair 1 and first in pair 3. It finished 2.1 MiB above synchronous in pair 3, although memory grew in both apps. The isolated cost of the measurement check remains uncertain because the builds with and without it ran in different pairs.

All six launches edited and split B1804 and saved identical documents. The repeat trips traversed B1178–B1286 and the settled content hashes matched. In pair 3 both covered about 44,750 pt per trip, with endpoints within 10 pt. The first downward leg still cost 152 million process instructions per block on the prototype against 138 million on synchronous. It traversed 84 blocks on both builds but ended three blocks apart. Both had repeat legs around 45 visible updates per second. These scrollbar tests establish neither a frame-rate improvement nor coverage during physical gestures.

#### Markdown first scroll with pinned window reuse

The rewrite at `beff4e438` keeps a covered window when Markdown pins the active paragraph. It excludes rows appended solely for pins from the coverage check and keeps one draw distance ahead on observed native scrolls. A late measurement that returns the same frame no longer schedules a commit. A real size change still does. Tests cover a reversal with pins at both ends, zero draw distance and a stale layout notification followed by a real change. The native list grew by 26 gzip bytes and web by 4.

Two macOS Release pairs on Big used the same editor, fixture, indexed source and native executable as the prototype comparison with synchronous `23b0deea9`. Both first downward passes sent 301 scrollbar positions over five seconds and crossed 84 blocks. The rewrite went from B1194 to B1278 and synchronous from B1197 to B1281. Both preserved the edit and saved identical documents.

| Launch order | JS instructions per block, millions | Main thread instructions per block, millions | Process CPU, ms | Visible changes/s |
| --- | ---: | ---: | ---: | ---: |
| 1 · Synchronous | 40.7 | 88.9 | 2,591 | 59.4 |
| 1 · Rewrite | 33.9 | 87.5 | 2,397 | 59.3 |
| 2 · Rewrite | 36.5 | 108.2 | 2,462 | 58.9 |
| 2 · Synchronous | 38.7 | 87.5 | 2,697 | 58.6 |

JS work fell in both pairs. The first-pass process instruction gap changed sign. Launching the identical rewrite twice produced 145 and 152 million process instructions per block with nearly identical CPU time. The AX scrollbar call p95 was higher on the rewrite in both comparisons, but varied by 7 ms on the identical build. The first pair's return leg captured 51 vs 59 visible changes/s and the reverse pair captured about 59 on both. These runs leave physical input latency and frame delivery open.

A first visit still costs more than a repeat. In the earlier prototype trace 83 of 114 height reads filled missing sizes and the list rendered 83 times as the total changed. On pass three all 109 reads matched cached heights and the list never rendered. Fabric completed 160 updates in each implementation on first entry, then 58 on the prototype and 92 on synchronous on pass three. In the integrated build the five-trip comparison used 3.35 vs 4.15 billion JS instructions per repeat trip over trips 3–5. Idle footprint after trip five was 108.7 vs 109.7 MiB in that pair.

#### Markdown text redraws on macOS

The attributed text samples came from Markdown’s heading edit marker. Each native editor row mounted two React Native text labels, an H and the heading level. When the row had no active heading, the level was empty and the marker had zero opacity. AppKit still called the labels’ drawing code during scrolling. This probe covers React Native paragraph views only. The native Markdown preview uses a separate renderer.

On the first 84-block downward pass, the rewrite made 5,301 paragraph draw calls and synchronous made 2,641. Every string in both traces was H or empty. In the rewrite, 5,017 draws repeated the previous text, row assignment and row position. In 3,134 calls the row was parked at y = −1,000,000. The native stacks went through AppKit’s recursive backing-layer display path. The calls continued without a corresponding React Native paragraph update or direct display request on the text view.

In a second Release pair, a temporary editor change omitted the marker when it had no heading level. The same rewrite went from 6,001 calls on the first downward pass to zero. It stayed at zero over two round trips. Both apps reached the same blocks and offsets and saved identical documents.

Two further pairs in opposite launch orders ran without the draw probe. Omitting the hidden marker reduced main-thread instructions per block on the first downward pass from 104.5 to 63.2 million and from 87.4 to 73.1 million. Both versions showed 59.3–59.4 visible changes/s. Across the round trip JS CPU rose 12–13% and process CPU fell 2.4% in one pair and stayed flat in the other. This isolates a source of main-thread work. Two pairs of scrollbar steps cannot establish an improvement in physical scroll smoothness.

#### Reusing native rows in place

The rewrite now keeps ordinary recycled vertical native rows assigned at their actual positions until another row needs the slot. A returning key can use the existing view unchanged. A new row preferentially reuses a slot of the same type, taking the farthest eligible row first. Measurements above retained rows still move them. Edits and key changes revalidate their identity. Sticky headers, horizontal lists, custom position components and web lists keep their previous behavior.

The macOS Release comparison used the same editor at `6f9ae51e`, including the hidden marker labels, with the same indexed source, executable and native adapter. The control was `5152d1eb1` and the in-place build was `3f81c2eea`. The synchronous reference came from a separate run of the same probe.

| Native diagnostic | Previous rewrite | In place | Synchronous `23b0deea9` |
| --- | ---: | ---: | ---: |
| Row ID setter calls on the first 84 blocks down | 196 | 84 | 86 |
| Heading label draws on that pass | 3,860 | 1,881 | 2,646 |
| Row ID setter calls over ten short round trips | 240 | 60 | 41 |

On short reversals the old rewrite removed 80 IDs, restored 80 and changed 80 directly. Every setter call on the new build was a direct reassignment. At the start of the reversals the rewrite held 15 assignments and synchronous held 19. The rewrite swapped three rows at each turn and synchronous usually swapped two. The rewrite kept fewer views mounted in this workload.

Across 2,392 native hierarchy samples the new build had no duplicate IDs, ordering errors, gaps or overlaps beyond 1 pt. One sample in the old build had a 251 pt gap on the first return. These samples cannot establish what reached the display. The diagnostic run overlapped device activity, so its timing is excluded. The matched editor runs reached the same blocks and offsets and saved identical documents.

Two Release pairs ran without tracing in opposite launch orders on Big. Both used 301 scrollbar steps each way. The first downward leg crossed 84 blocks and the return crossed 100. Two additional pairs were excluded for overlapping device activity.

| First round trip | Previous rewrite | In place |
| --- | ---: | ---: |
| Process instructions, billions | 22.31 / 22.46 | 18.93 / 18.89 |
| JS thread instructions, billions | 5.11 / 5.13 | 4.57 / 4.59 |
| JS thread CPU, ms | 938 / 943 | 998 / 1,012 |
| Process CPU, ms | 4,823 / 4,799 | 4,795 / 4,909 |
| Idle footprint after return, MiB | 90.9 / 90.7 | 88.1 / 88.2 |

Process instructions fell 20–21% on the first downward leg and 15–16% over the round trip. JS thread CPU time rose 6–7% even though JS instructions fell 10.5%. The share of JS instructions executed on this Mac’s faster cores fell from 56–57% to 22–34%. The thread also ran at lower mean clock rates on both core types. Visible changes stayed near 59/s. These pairs show less work and slightly lower memory use. They leave the effect on frame delivery open.

The list-only gzip cost of this change is 442 bytes on native and 482 bytes on web. Both bundles include the shared viewport logic. Retained rows remain mounted with their original native IDs, accessibility and hit testing. This comparison covers macOS scrollbar stepping. It does not cover a screen reader, physical scrolling, iOS or Android.

#### App A Release with mounted row reuse

Six alternating pairs on Big’s iPhone Air simulator (iOS 26.5) used the same App A Release executable and app sources. Each fresh launch opened the 112-row fixture with the keyboard focused, swiped 224 pt, then returned to the end. App A uses its keyboard-aware list without the optional synchronous adapter. The two-second window starts at the JS touch callback. Launch order was synchronous, rewrite, rewrite, synchronous, repeated three times. Two separate recorded launches are excluded from these medians.

| Median over six launches | Synchronous `23b0deea9` | Rewrite `40e31a6c9` |
| --- | ---: | ---: |
| UI frame interval p95 (ms) | 16.67 | 16.67 |
| JS frame interval p95 (ms) | 16.76 | 16.84 |
| First reported offset change (ms) | 31 | 48 |
| Maximum travel (pt) | 793.0 | 809.7 |
| Item render calls | 7 | 8 |
| Peak footprint increase during swipe (MiB) | 2.21 | 1.81 |

All twelve launches switched from sticky header 104 to 41 and back to 104. Both arms returned to rows 106–111. Two rewrite swipes exposed row 96 above 97–105. The other ten ended at 97–105. At the sampled positions, no gap appeared in the reported layout and native row boxes agreed to within 0.34 pt. The first change of more than 1 pt in the UI worklet's shared scroll offset was a frame later on the rewrite in four pairs and within 1 ms in two. This does not measure the first visible pixel of motion. The travel differences, small sample and simulator limit conclusions about latency, rendering cost and memory.

The recorded passes had 286 and 294 frames at 30 fps. The largest uniform horizontal band measured 23 pt on both, with at most 8 pt at the top and 0 pt at the bottom. The check cannot detect textured gaps or frames the recorder missed.

#### Indexed source editor trial

Legend Apps QA commit `6f9ae51e` keeps compact runs of line IDs in `SourceLineDataSource`. It passes the indexed factory handle to LegendList and reports edits through `applyChanges`. A layout invalidation advances the list revision independently of the native edit revision. Reverse lookup searches an index of runs. A test appended a million lines to a million-line document, invalidated heights, edited near the start and found the last ID without reading any rows. A second test checked the lookup against an array across 10,000 random edits.

On macOS, Legend Code opened a 58 MB plain-text file with a million lines and every seventh line wrapping. Both the rewrite at `93e68bdf3` and the vendored synchronous build with the previous editor at `e66f38a5` showed correct text, wrapping and numbering during jumps to the middle and end, a split at line 999,990, an insertion near the top and wheel scrolling. Returning to the middle showed the original line 500,000 at 500,001 on both builds. Syntax highlighting and physical input remain unchecked. Code did not use the synchronous scroll adapter.

| App memory in MB, one run per build | After open | At end | After edits and jumps | Final |
| --- | ---: | ---: | ---: | ---: |
| Synchronous | 394 | 413 | 427 | 438 |
| Rewrite | 412 | 415 | 442 | 454 |

These snapshots justify repeating the memory check in Release. Both runs used production JavaScript on the same Debug native app with debugger probes. The wheel helper missed the shared focus lock, so exclude the burst from timing comparisons. Code's Release configuration excluded three modules required by its production bundle (`spark-desktop-links`, `spark-drag-drop` and `react-native-worklets`).

The experimental package passed 58 source-editor tests and 38 Code tests. A separate `LegendListRowIndex` test searches bundle text and failed with both packages. The source-editor files type-checked. The remaining two diagnostics in the targeted check concern the hand-written `SnapshotDataSource` and its use in a Code viewer test. The vendored package lacks the indexed overload. Keep this migration isolated until the package is available to consumers.

#### Interpreting the inventory

The [feature inventory](experimental-parity.md) distinguishes a matching API from behavior demonstrated in a running app. Two details affect which changes count as regressions.

- Both references omit `renderScrollComponent` from the direct web TypeScript props in [types.web.ts](../src/types.web.ts). Their implementation still calls it for wrappers that supply a custom scroll host. Restoring that runtime path matters for integrations and does not require a new public web prop.
- Both references document that `scrollToKey` resolves without scrolling for a missing key. The reference's `unreachable` value is internal. The timing difference matters for delayed data. The rewrite accepts a key inserted in the same batch but settles a missing key on the next commit, so a later unrelated append cannot move the viewport. [Navigation tests](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/__tests__/experimental/Navigation.test.tsx) exercise both cases. Consumers waiting for an asynchronous load should issue the request when the item is present.

#### Web integration check

The initial package at `8cb88c8bd` failed to load three web integrations. At `190cb33ce` the SectionList, Reanimated and keyboard entries resolve the shared internal helpers. The built package passed 35 checks in each of the development and production Chrome runs with React Native Web, including custom scroll hosts and layout animation positioning. See the [remaining integration limits](experimental-parity.md#missing-or-regressed).

#### Instant web end jumps

The instant `scrollToEnd` path used to discard its target at the first commit. ResizeObserver could then report taller rows and leave the viewport 17 pixels short. Waiting for the animated path's timer fixed the landing but held the position through a new append at 75 ms. The final change releases the jump at the commit where all mounted rows have known sizes. The existing timeout remains a fallback. The [control test](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/__tests__/experimental/Controls.test.ts) fails on both earlier implementations.

In production Chrome the packaged list reached the exact end on the default host, a custom React Native Web ScrollView, the keyboard wrapper and both Reanimated hosts. All five promises had resolved by the 75 ms sample. On the default and custom ScrollView hosts an immediate 80 px append left the viewport 80 px from the new end, and wheel input during the jump kept the user's position. The same package passed the 35 integration checks.

#### Android Release follow-up

On an Android 15 emulator the native list at `8cb88c8bd` ran against both references and the code immediately before `820ab4f1c`. All used the same native host. Each build used six processes in alternating order, with three passes of six jumps through 100,000 alternating 40 and 60 dp rows. All 108 jumps per build landed at the expected offset with at most two pixels of uncovered space in the measured draws.

| Build | First pass CPU for six jumps (ms) | First jump to 80,000, event latency (ms) | Hermes heap growth after three passes (KiB) |
| --- | ---: | ---: | ---: |
| Original `005fa3f1` | 331 | 216.5 | 1,384 |
| Synchronous `4c50ed9ef` | 419 | 288.6 | 1,263 |
| Before the zero-sum fix | 2,903.5 | 1,685.3 | 2,269 |
| Rewrite `8cb88c8bd` | 194.5 | 111.6 | 2,281 |

Medians include the first jump in each process. The zero-sum change accounts for about 12 KiB of the roughly 1 MiB of additional heap growth relative to synchronous. The separate rich-text feed and chat memory test remains open.

**Nested lists.** A 600 dp viewport showed 150 dp rows containing horizontal lists. Real flings worked on both axes. All implementations sometimes carried an old horizontal offset into a recycled row. Only the rewrite missed coverage during a programmatic walk of 40 steps at 170 dp per frame. Each of three launches had two misses with a worst gap of 52 pixels. The five reference launches had none. All landed correctly.

The same walk through the viewport calculation with no child lists predicts 20 and 10 dp gaps at steps 16 and 23. With a draw distance of 250 dp, the old reuse check could allow a remaining margin of 125 dp before the next 170 dp step. Requiring room for one more observed step or half the draw distance, whichever is larger, covers both directions in the regression tests. The configured draw distance stays the same.

**Pull to refresh.** All builds fired the callback. With 60 dp of top padding and a 20 dp indicator offset, both references supplied 80 dp to the refresh control. The rewrite supplied 20 dp, placing the spinner 60 dp too high. This affected both custom and built-in controls with either source of padding. The corrected props include top padding from both styles and preserve a custom control's own offset.

**Android 15 Release retest.** The fixture used the same native host with three JS builds. The candidate included the refresh fix at `e5e00a982` and a local change to the observed scroll margin. The controls were synchronous `4c50ed9ef` and the earlier rewrite `8cb88c8bd`. The functional run excluded the first launch after boot and the interrupted session. The four regression cases fail on the earlier rewrite and pass with the combined changes.

- The candidate fired all 12 refresh callbacks across three launches. Both controls received 80 dp with either padding source. All 12 screenshots placed the indicator at 106–142 dp from the list top, matching the earlier reference screenshots. The earlier rewrite still supplied 20 dp in both launches.
- All 28 real flings, both axes of the settled position checks and all horizontal steps passed. The earlier rewrite missed two vertical draws in each of two runs, up to 52 px. Synchronous missed zero of 82 draws. With the proposed margin, the first candidate walk missed one of 40 draws by 131 px and the next two walks missed none. The aggregate counters cannot identify the step or show whether the gap reached the display. The [iOS replay](#ios-scroll-coverage) confirms the margin fix on that platform. The Android miss still needs a per-step trace before rollout.

**Feed and chat memory.** A separate timed run used the same candidate and synchronous modules. Nine warm processes finished before the emulator stalled. Exclude the cold process, the process with 20-second memory reads and the failed launch. The table shows median process PSS in MiB after unmount and three forced collections. Counts are independent processes per build. The two chat-only rows use the same processes.

| Workload | Synchronous | Candidate | Processes, sync / candidate |
| --- | ---: | ---: | ---: |
| Feed then chat | 84.7 | 90.5 | 1 / 2 |
| Feed, collect, then chat | 77.5 | 75.7 | 2 / 2 |
| Chat only, first pass | 72.3 | 68.2 | 1 / 1 |
| Chat only, second pass | 68.7 | 65.2 | 1 / 1 |

After feed then chat, the candidate used 9.7 MiB more at idle and 5.9 MiB more after collection. Android attributed a 6.3 MiB difference to native heap PSS. Allocated native memory was about 23.9 MiB in both builds, with 12 MiB Hermes heaps and slightly less live JS in the rewrite. The result is consistent with native heap pages remaining resident after allocations are freed. These samples cannot establish the cause or how long those pages stay resident. The forced collections are diagnostic only.

The feed scans had no gaps over two pixels in 3,204 candidate draws and 2,403 synchronous draws. The separate jump stage still had misses in both builds. Across the four passes per process, the median of the draw interval p95s was 20.7 ms for the candidate and 19.7 ms for synchronous. The corresponding frame duration figures were 19.6 and 19.9 ms. Each figure takes the median within a process first, then across processes. The sample fell short of the planned three processes per build per workload.

### 5. Simplification

The [bundle check](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/example-web/tests/experimental-bundle.mjs) measures the named `LegendList` export with React and the platform renderer external. These historical measurements added `useDataSource` from the separate entry used at the time. All values are bytes compressed with Node 24.19.0 gzip level 9. The references use the older source API and have no equivalent collection export.

| Revision | Web | Web + source | Native | Native + source |
| --- | ---: | ---: | ---: | ---: |
| Original `005fa3f1` | 68,923 | — | 65,422 | — |
| Synchronous `4c50ed9ef` | 68,822 | — | 65,353 | — |
| Rewrite `934cdc0d4` | 24,592 | 25,522 | 26,860 | 27,803 |
| With instant web end fix | 24,633 | 25,561 | 26,902 | 27,846 |
| With refresh fix and proposed scroll margin | 24,645 | 25,573 | 26,986 | 27,942 |
| Rewrite `889c4f296` including fractional boundaries | 24,655 | 25,583 | 26,997 | 27,952 |
| Rewrite `d6c839def` with indexed storage support | 24,655 | 25,906 | 27,071 | 28,362 |
| Rewrite `51eb5157e` before the second audit | 24,908 | 26,166 | 27,346 | 28,628 |
| Shared key probes and listener cleanup | 24,856 | 26,111 | 27,284 | 28,565 |
| Synchronous carryover and hidden rows `d6975356b` | 24,951 | 26,210 | 27,373 | 28,651 |
| Mounted native row reuse and direction handling `40e31a6c9` | 25,267 | 26,526 | 27,758 | 29,031 |

At `d6c839def`, the list alone is 64% smaller on web and 59% smaller on native than either reference. Importing `useDataSource` adds 1,251 and 1,291 bytes respectively. The graph check confirms that consumers using arrays omit the data source module. The only runtime code imported from the existing core by the list alone is `packRows`.

Run `node example-web/tests/experimental-bundle.mjs --breakdown` to inspect the graph. Shared code accounts for roughly four fifths of the minified bytes. The largest components are the viewport (19.6 kB), the platform list (12.7–13.1 kB), scroll controls (10.7 kB) and geometry (9.9 kB). Splitting the controls by platform would require changing how they coordinate scroll requests and measurements. The web integrations add about 0.5 kB compressed and keep one list entry usable from all three wrappers.

A prototype replacing the default React scroll handler with the custom host's DOM listener saved nine compressed bytes. It risked losing React event batching on legacy roots. The prototype was discarded. Both measurement paths also serve distinct use cases, observer delivery and synchronous reads. No runtime edits resulted from this review. The combined checkout passed the full suite (5,653 passed, eight skipped).

#### Second audit after the Markdown fixes

Keep the shared scroll controller and the existing feature set. Since `d6c839def` the list has grown by 201 bytes on web and 213 on native after cleanup. It remains 64% smaller on web and 58% smaller on native than `005fa3f1`.

Geometry now checks unchanged and shifted keys for position listeners, cached lookups and measured rows. Key-only checks use the indexed source’s `getKey` directly. In a 10,000-row list, a prepend moved the watched key from index 9,999 to 10,001. The old listener loaded both distant rows. The new listener loaded neither and reported the same position. Controls also owns listener dispatch, compares references before scanning arrays and shares one viewability cleanup path through Events.

| Discarded prototype against `51eb5157e` | Web gzip change | Native gzip change | Tradeoff |
| --- | ---: | ---: | --- |
| Remove the slot measurement flag | −25 B | −55 B | Adds a mounted-row scan to recycled commits with nothing to measure. |
| Subclass the scroll controller for native | −463 B | +192 B | Adds five shared hooks and splits cancellation between classes. |
| Move only native scroll acknowledgements into standalone functions | −335 B | +8 B | Exposes the controller’s private timers and completion state. |
| Strip native window and acknowledgement paths with a compile-time flag | −977 B | +2 B | Adds platform checks throughout shared code and a separate build configuration. |

The last two were size probes only. In separate builds with individual features stubbed out, viewability and public state with listeners each accounted for roughly 1 kB compressed. Paging accounted for about 0.5 kB, and the remount cache and anchored end space each cost about 0.3 kB. These estimates overlap and exclude the cost of any replacement. No single feature explains the gap to 22 kB web or 24 kB native. Keep the data source optional through its existing entry.

The full suite passed (5,664 tests, eight skipped). Chrome 159 matched all 372 checkpoints against `005fa3f1` for both source and package and confirmed zero distant row loads on the prepend. All 32 browser fixtures mounted and the package passed 24 seeded layouts of 24 steps each. On the iPhone 17e simulator with iOS 26.5, the Hermes Release fixture ran 16 uneven-height jumps each for the rewrite and `4c50ed9ef`, split between arrays and collections. Both aligned within one physical pixel at 500 ms and 2.5 s with no gaps, overlaps or ordering errors. This was a correctness run. No new frame-time or memory measurements were taken.

### 6. Verdict

**Run a limited trial.** The size reduction survives the wrapper fixes. Chrome covered the main list behaviors, the integration checks passed, and the matched scroll tests found no alignment failures after the measurement fix. Keep the current architecture and continue to measure changes against both synchronous references. These results support trying the implementation in more screens. They do not establish full parity.

| Consumer | Recommendation | Evidence needed to expand |
| --- | --- | --- |
| Array-backed web feeds and grids | Trial behind a reversible entry selection. Prefer an existing screen with real variable-height rows. | Compare initial content, rapid scrolling, distant jumps, append and prepend on the same data. Require correct visible rows and stable anchors. Include instant `scrollToEnd` followed by an append with end following disabled. |
| App A and other native lists | Continue side-by-side QA. Keep the current app dependency. | Check whether the [first reported movement](#app-a-release-with-mounted-row-reuse) difference affects visible motion on hardware. Repeat Android compatibility checks before rollout. |
| Markdown and other lazy readers | Retain the synchronous entry. | Include the [editor fix](experimental-backlog.md#markdown-caret-after-two-jumps), verify [pinned window reuse](#markdown-first-scroll-with-pinned-window-reuse) with physical scrolling and repeat the memory checks. Repeat the [Legend Code trial](#indexed-source-editor-trial) in Release with syntax highlighting. |

**Native priorities**

1. Check [Markdown window reuse](#markdown-first-scroll-with-pinned-window-reuse) under physical scrolling. Verify [heading marker visibility](#markdown-text-redraws-on-macos) in the editor. The earlier [App A JS p95 gap](#what-changed-the-js-p95-in-app-a) was small in the Release comparison. The [uneven chat jumps](#ios-uneven-chat-jumps) now land correctly. Investigate any visible blanks with a capture that identifies presented frames.
2. Before Android rollout, resolve any remaining nested scroll misses and repeat the Release memory workloads in balanced blocks on a stable device. Follow native heap PSS and allocated bytes through a longer idle interval after collection.
3. Before changing defaults, close the [integration and accessibility gaps](experimental-parity.md), including software keyboard lift, system RTL and screen readers. Document the collection migration, the four removed listener fields, missing-key timing and native-only momentum behavior for callers.

The Android results come from different revisions and the matched App A timings cover one conversation in Debug and Release. A faster jump, fewer React renders or a passing test count alone cannot answer the remaining frame-time and memory questions. Keep the trial opt-in until the relevant screen passes the checks above.
