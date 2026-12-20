# Independent viewport rewrite

The candidate lives under [src/experimental](../src/experimental). Its baseline is `005fa3f192b7684fc5e377013b9134bccd7ddabc`, the synchronous list rebased on sparse layout. The published entry points still use the existing runtime. A result for those entry points says nothing about the candidate.

## Reproduce

Install the root, example and example-web dependencies, then run these commands from the package root. The browser comparison needs Chrome and Playwright. Set `PLAYWRIGHT_MODULE` to a Playwright ESM entry if it lives outside the project.

```sh
bun test __tests__/experimental
bunx tsc --project tsconfig.experimental.json
node example-web/tests/experimental-bundle.mjs --breakdown
bun run build:experimental
node example-web/tests/experimental-bundle.mjs --package
node example-web/tests/experimental-list.mjs
node example-web/tests/experimental-fixtures.mjs
```

The [comparison](../example-web/tests/experimental-list.mjs) extracts the baseline from Git. Both sides run every scenario. The [bundle check](../example-web/tests/experimental-bundle.mjs) inspects esbuild's input graph and emitted bytes. It requires the experimental platform adapter, matching window module, React hook, controls, viewport and geometry. It rejects imports from the public runtime, including external package imports. The [bundle regression test](../__tests__/experimental/Bundle.test.js) builds both platforms with and without the collection as part of the regular suite. It also rejects mixed web and native windows, the public list alone, a mixture of both lists, an external public import and an incomplete candidate. The shared grid packer is allowed. Tests that request the optional collection can also use its module and index transform. Both sides use the same collection fixture because the baseline predates the separate export.

The [type check](../tsconfig.experimental.json) resolves the two list entry points to the candidate while compiling the existing public inference, compatibility and wrapper cases. A collection retains its editing methods inside renderItem. Passing an arbitrary object implementing the historical subscription API is a type error.

## Size by implementation step

These are gzip bytes for the named list export. Measurements use minified ES2020 ESM with external packages, esbuild, Node 24.19.0 and gzip level 9. They exclude React, platform dependencies, the optional native controller and separately imported hooks. Gzip deltas depend on order.

| Cumulative implementation | Web | Native |
| --- | ---: | ---: |
| Vertical prototype | 4,211 | 4,524 |
| Pinned and sticky items, typed recycling, grid gaps and layout policies | 5,474 | 5,765 |
| Navigation, list state, subscriptions and shared input handling | 7,688 | 7,981 |
| Visibility, lifecycle and adaptive rendering events | 9,066 | 9,355 |
| Both platform adapters, row hooks and initial browser parity | 10,157 | 10,499 |
| External scroll owners, anchor fallback, unmeasured sizes and native rounding | 11,276 | 11,118 |
| Native wrapper support and column spacing | 11,293 | 11,516 |
| Animated target correction through delayed measurements | 11,400 | 11,621 |
| Initial alignment through late data, footer and viewport changes | 11,507 | 11,728 |
| Viewability configuration changes and dwell timers | 11,532 | 11,756 |
| Animated end following and top restoration | 11,656 | 11,895 |
| User scroll gestures | 12,133 | 11,904 |
| Estimated first commit and scroll owner selection | 12,235 | 12,002 |
| Platform scroll view props | 12,613 | 12,234 |
| Ignore stale web scroll events during collection moves | 12,621 | 12,241 |
| Measurement and full cache resets | 12,706 | 12,330 |
| Nested input, native motion, end following and anchored space | 13,408 | 13,403 |
| Typed entry points and single-row animation context | 13,414 | 13,373 |
| Late viewability subscriptions and Android programmatic momentum | 13,587 | 13,840 |
| Scrollbar preparation, zero-height layout and physical edge distance | 13,828 | 14,152 |
| Row recycling, list signals and intrinsic sizing | 14,114 | 14,487 |
| Scroll view refs, owner offsets and native animation targets | 14,547 | 14,519 |
| Visible sample, staged buffering and scroll indicators | 15,225 | 14,877 |
| Paging, window visibility and measured size reporting | 15,802 | 15,408 |
| Targeted useSyncLayout measurements | 15,926 | 15,457 |
| Same build with useDataSource | 16,825 | 16,352 |
| Hybrid renderer before scroll changes (`5c4dbd50`) | 22,090 | 24,187 |
| Shared end target and native scroll completion | 22,132 | 24,203 |
| Same hybrid build with useDataSource | 23,160 | 25,190 |
| Shared measurement and anchor lookup | 22,076 | 24,154 |
| Same lookup with useDataSource | 23,101 | 25,137 |
| Before skipping unchanged recycled frames (`b1eb261be`) | 23,165 | 25,510 |
| Skip unchanged recycled frames and empty native scans | 23,251 | 25,650 |
| Same build with useDataSource | 24,241 | 26,640 |
| Position recycled chat rows relative to the end | 23,299 | 25,756 |
| Same build with useDataSource | 24,293 | 26,750 |
| Before targeted signal fixes (`10598a9f9`) | 23,269 | 26,102 |
| Targeted readiness, exits, key lookups, separators and sticky pinning | 23,795 | 26,593 |
| Same build with useDataSource | 24,761 | 27,588 |
| Pinned reference, for comparison | 68,923 | 65,422 |

The hybrid measurements use the same host and Node version. Compared with the scroll completion build (`ba07974d`), changing the anchor lookup added 112 minified bytes on native and removed 38 on web. Gzip shrank by 49 and 56 bytes respectively. Compare compressed files on the same host because the compressor can change the result.

### What ships in the native list

The `--breakdown` option reports minified contributions before compression. The module sizes below add up to the full 69,869 bytes. Shared code serves several features, so deleting a feature would rarely save its entire module.

| Responsibility | Minified bytes |
| --- | ---: |
| Viewport, including window selection, placement, anchor policies and slot assignment | 16,933 |
| Native host, position wrapper and sticky headers | 12,416 |
| Controls, including the public ref, state and subscriptions | 9,519 |
| React lifecycle and host props | 8,674 |
| Sparse geometry and grid packing | 9,417 |
| Edge, viewability and lifecycle events | 6,928 |
| Native motion, gesture handling and startup | 4,672 |
| Recycled slot subscriptions | 964 |
| Validation, hooks and entry point | 320 |
| Bundle overhead | 26 |

Keep the per-slot subscriptions. They isolate recycling work at a small cost. The collection export adds 983 gzip bytes when imported alongside the native list. Further splits should account for how the feature interacts with measurements and scrolling in both hosts. For example, removing the native motion adapter would also remove handling for late mounts and screen-reader gestures.

## Architecture

- [Geometry](../src/experimental/Geometry.ts) stores sparse row corrections in a Fenwick tree. Lists without an explicit estimate track positive measurements and known counts so a new mean preserves measured sizes. When a caller supplies an estimate, the first fully measured visible window can adjust it using at least two positive, nonfixed measurements. Changing callback identity preserves this sample. A hidden row contributes zero height and stays out of the mean. Custom grid spans use the shared row packer.
- [Viewport](../src/experimental/Viewport.ts) owns scroll position, layout changes and row assignments. It keeps the current and prepared windows during a synchronous seek. Row keys survive structural edits. A disappearing anchor falls back to a surviving visible row. Collection operations move measured indexes without scanning the prefix. A scroll event reporting the previously committed browser offset cannot overwrite a pending anchor adjustment. Clearing sizes keeps the learned estimate and the visible row’s offset. A full reset drops the estimate and held key.
- [useViewport](../src/experimental/useViewport.ts) subscribes to the optional collection and writes offsets after React commits the matching extent. [Controls](../src/experimental/Controls.ts) handles navigation, cancellation, state and subscriptions. [Events](../src/experimental/Events.ts) compares committed frames for viewability and list callbacks. External lists measure visibility relative to the window or shared parent, even when the rendered range has reached an edge. A page request can settle after a data change, so the list checks the committed rows again before requesting another page.
- The [web window](../src/experimental/window.ts) covers one contiguous range. The [native window](../src/experimental/window.native.ts) can also keep the source and destination of a jump mounted, prepare for a fling and reuse rows in place. When bundling the native source directly, resolve `.native.tsx` and `.native.ts` before `.tsx` and `.ts`. The experimental package build and the source size check verify which window module was bundled.
- [Web](../src/experimental/LegendList.tsx) observes sizes and supports local, window and shared scroll containers. [Native](../src/experimental/LegendList.native.tsx) coalesces measurements and supports the synchronous controller. A mounted list normally starts with at most 50 points of overscan and expands after 100 ms in half-viewport increments. Synchronous controllers and aligned initial jumps start with the full budget. Both platforms use the same [row hooks](../src/experimental/hooks.ts).

A scroll can move a row out of the buffer while leaving it mounted in a spare slot. For native recycling, the viewport can reuse the frame when the same rows retain their slots and positions, the first row and active section stay the same, and the extent is unchanged. The buffered indices and visible range still advance. Native sticky transforms use the header’s natural position. The JS fallback still computes its pinned position.

[Slots](../src/experimental/slots.ts) records whether a recycled frame contains rows of unknown size during assignment. If all sizes are known, a position correction can skip the measurement loop. New attachments, explicit requests, changed extra data and recovery from a hidden host still request measurements.

### Data changes and anchors

The viewport picks eligible keys in priority order before reusing or rebuilding geometry. Geometry tracks measurements by key and returns the old and new indices of the first surviving anchor. The viewport adjusts the scroll position by the difference in row offsets. A held anchor keeps its index between edits, so measuring another row does not require a key search.

Collection edits supply an index transformation. A reset or an array replacement can require a scan. The list probes the original position and the position shifted by the change in length, then searches once for any remaining keys. A moved key with higher priority still wins over a lower-priority key found by the probes. A held key removed and reinserted in one batch can also require a lookup.

In Chrome 158, a production build held row 80,000 five pixels above the viewport edge in a 100,000-row recycled list. Row 79,999 alternated between 50 and 80 pixels for three cycles. At `ba07974d`, each expansion called the key extractor 79,984 times and each contraction called it 159,968 times. The shared lookup made zero calls during all six resizes. Both builds kept the same row at the same offset. These counts measure key lookups only.

### Scroll coordination

1. The viewport evaluates end following against the old layout. An explicit request takes precedence. Array updates compare every existing key only when append and ordinary change policies differ and the array grew. Collection updates can use their edit records.
2. Layout preserves an eligible anchor and applies measurements. Immediate end following uses the same end target as navigation. During a drag, only growth left over after anchor correction is deferred. A synchronous seek keeps both windows mounted until the host reports its position.
3. The controls layer owns the next native motion. It can start after a matching commit or after the intermediate jump for a long Android scroll. Receipt of the expected offset retires the missing-event timer before scheduling the frame. Cancellation clears the pending motion. The platform drives the animation and reports momentum.

Preserve visible keys through edits, explicit destinations, gesture interruption, edge delivery, scroll promise settlement and correct row state during recycling. Exact buffer boundaries, retry intervals and the number of intermediate writes are implementation choices. Check them against visible coverage, latency, CPU and memory before tuning them. Keep public options until their removal has a measured benefit and a migration plan.

## Verification scope

Chrome 158 matched 367 checkpoints against the pinned reference across six scenarios. The counts were 25 for the basic list, 23 for additional features, 220 for policies, 10 for end changes, 45 for regression pages and 44 for lifecycle behavior. The first 25 include FixedSizeItems, ExtraData, sparse updates, grids and aligned seeks. Another 23 cover horizontal and RTL lists, sticky headers, children, empty state, separators, pins, recycling, visibility and imperative navigation. Thirty exercise scroll view refs and scroll events on vertical and horizontal hosts, RTL lists in both page directions, the window and an external scroll parent. Seven compare per-type averages, measured sizes and positions, including fixed and collapsed items. Forty-six check edge flags, callbacks and thresholds. Twenty-six track page requests through asynchronous edits. Thirteen check minimum view time across scrolling, leaving and reentering the window, changing callbacks and unmounting. Four isolate manual layout requests with automatic resize delivery paused on both axes. Six cover hidden indicators, cross-axis padding and settled buffer sizes. Additional checks cover stale row setters, recycling effects, list subscriptions, offscreen grid keys, automatic horizontal height in standards and quirks modes, late visibility subscriptions, interaction gating, Home during a resize, pausing and resuming end following, cancellation, nested input, a capped anchor, animated prepend and append, user gestures, the first commit with and without showImmediately, chat marker replacement, dataset reset, viewport margins, alignment, anchored space, padding, window scrolling and two lists sharing one scroll owner. Ten chat cases check gated and ungated changes at the end. Five pinned data cases check transient end exits and footer changes. The sparse layout page covers 16 array cases and 24 collection cases across both axes with and without Strict Mode. The collection exercises update, replace and swapping sources. The custom revision-gap test only applies to the historical source API. Shared-owner alignment is checked within half a CSS pixel on each build because the browser rounds scroll offsets.

The [example runner](../example-web/tests/experimental-fixtures.mjs) mounts all 32 web examples with the candidate. Each mount checks the rendered window, viewport, content extent and first visible element. Six examples also have interaction checks for chat history and end following, delayed initial alignment, row expansion, ancestor scaling, viewability dwell and animated scroll promises. The slow-row test checks row 300 at resolution and 600 ms later in vertical, horizontal and horizontal RTL lists. The runner provides the three numeric defaults used by the adaptive rendering example to avoid importing its production runtime dependency.

The scroll coordination and anchor changes also passed an Android 15 Release run of the [native fixture](../benchmarks/independent/native.tsx) for both implementations with fixed, dynamic and collection data. This run used the validation and warmup stages with zero timed pairs. The iOS and macOS results below predate these changes.

Release Hermes fixtures on iOS 27.2 and Android 15 checked the candidate with the Fabric controller active. A 2,000-row collection opened at index 1,500. Both platforms reported the expected offsets for initial placement, prepend, move, batched edits, a layout-preserving content update, key lookup, scrolling an item into view, an animated jump and the return to the updated anchor. Both retained offset 75,500 and content length 100,050 through a sizes reset and then a full cache reset.

The Android fixture also recorded a single pair of momentum callbacks for the animated jump. The same apps mounted the existing Animated and SectionList wrappers over the candidate. The animated list landed on item 15 at offset 750. Scrolling to the second section’s eleventh item landed on row 30. An isolated [integration test](../__tests__/experimental/Integrations.cases.tsx) checks all five wrappers, including Reanimated and both keyboard variants with mocked native peers. It asserts that each wrapper mounted the experimental list before checking the resulting scroll window.

A standalone macOS Release app used React Native macOS 0.83 and the Fabric controller with 2,000 fixed rows. The fixture invoked the mounted controller callbacks directly. Both lists reported buffered indices 0–13 initially, 0–4 during preparation and drag, and 0–13 on release. Both reached offsets 75,000 and 400 with buffered ranges 1,494–1,506 and 2–14. A parent render recreated the fixed-size callback between samples. This tests preparation and release, leaving physical thumb input unverified.

The macOS app also mounted the [horizontal sizing fixture](../example/screens/fixtures/horizontal-cross-axis.tsx). Both implementations measured a 200-point card inside a 232-point list and wrapper with 32 points of bottom padding. In a variable-height fixture both lists reported 50 and 75 points before announcing readiness. When the parent supplied 90 points, neither list reported an intrinsic size. Growing the second card after layout left both list heights unchanged. The stock scroll view and a custom wrapper with a separate native animation target returned matching refs, scrollable nodes and responders before and after the resize.

A separate Android Release app ran both builds with Reanimated and Keyboard Controller. Both reported animated and shared offsets of 1,500 after a jump and 1,600 after prepending two rows. With Gboard visible, both keyboard wrappers scrolled from 4,624 to 4,960 and back with a 476-point viewport. In a shorter viewport the legacy wrapper briefly collapsed the list to height zero. The final runs retained row 101 and returned to row 96. The last positive height varied by 1.14 points across the two animations, with a corresponding difference in the distance reported while open. Both closed at 4,823.81.

On both axes, repeated useSyncLayout requests changed the requested size from 50 to 80 and moved its neighbor from 100 to 130. The neighbor’s size remained 50. The macOS Release app also compared mixed row heights and paged a short list while a promise was pending. Both lists reported five positive measurements averaging 55 and end distances of −100, −50 and 0. With a zero threshold both stopped at −50.

Four native suites from the pinned commit ran in an isolated copy with 127 passing cases. The test host used the candidate ScrollView, public size updates and header and footer layout events in place of the original private context. The window scenarios run separately in Chrome. This was a one-time comparison. The focused native tests in this tree cover the fractional scroll and empty-page regressions it found.

The rewrite remains experimental. Native event tests cover drag release with and without momentum, dropped momentum-end, cancellation, screen-reader toggles and keyboard-owned insets. Timed pans moved the visible window in both directions in both Release fixtures. Live screen reader interaction remains unverified. The separate iOS development client for Reanimated and Keyboard Controller terminated in UIKit before loading JavaScript. Animated placement waits for 160 ms without further commits after the animation, bounded by one second. Rows changing after this window can still shift a target.

These comparisons cover a subset of the full library. In particular, they do not verify every integration, momentum and keyboard interaction, sparse mutation pattern or performance characteristic. The package build and tests of its existing runtime do not count as evidence for those behaviors.

### First swipe in a chat with variable heights

An instrumented Debug Fabric test on an iOS 26.5 simulator compared the pinned reference, `b1eb261be` and the change above in a 112-entry chat. Each fresh launch started at the end with the same 610-point viewport. The swipe crossed a sticky date boundary and the return action landed within a point of the end. The first visible index after the swipe varied by one. The numbers are medians over the first two seconds, excluding recorded launches.

| Measurement | `005fa3f1` | `b1eb261be` | Updated |
| --- | ---: | ---: | ---: |
| Launches | 5 | 3 | 5 |
| Native row measurement callbacks | 15 | 11 | 12 |
| React commits | 29 | 36 | 28 |
| React Profiler list duration (ms) | 101.8 | 132.2 | 125.7 |
| JS callback interval p95 (ms) | 31.55 | 34.90 | 37.20 |
| UI callback interval p95 (ms) | 16.67 | 16.67 | 16.67 |

The rewrite previously scanned the rows 32 times per swipe, including 21 empty scans. The updated version had a median of 12 scans and no empty scans in these runs. The reference schedules measurement differently, so only the native callbacks are comparable across implementations. The updated list rendered fewer messages than the reference but still spent more time in React. These samples do not establish performance parity or a Release frame-time improvement.

### Measuring a row above the visible messages

When an earlier message grows by 30 points, both the content height and the position of every subsequent message grow by 30. In a vertical recycled native list with `alignItemsAtEnd`, [PlacedView](../src/experimental/LegendList.native.tsx) now positions ordinary rows from the bottom of the row layer. A change in the layer height moves these rows together. Their offsets change only when their distance from the end changes. The viewport keeps absolute coordinates for navigation and viewability. Sticky headers and custom position components keep their existing placement.

A fresh series on the same chat compared this change with `d199c85ec` in six alternating pairs. The native Debug build differed from the previous series. All numbers below are medians over the first two seconds of each swipe.

| Measurement | `d199c85ec` | End-relative rows |
| --- | ---: | ---: |
| PlacedView renders | 208 | 21 |
| Nested React updates | 11 | 11 |
| Time in nested updates (ms) | 40.9 | 28.3 |
| Total list render time (ms) | 121.4 | 107.3 |
| JS callback interval p95 (ms) | 33.39 | 31.16 |
| UI callback interval p95 (ms) | 16.67 | 16.67 |

Nested updates took less time in every pair. Total React time improved in five pairs, and JS p95 improved in four. The first candidate swipe included a 76.8 ms React commit. Two reference launches on `005fa3f1` measured 104.0 ms of React time and 30.79 ms JS p95. That small reference sample cannot establish parity. Across 401 visible row checks before scrolling, after scrolling and on return, native positions and heights agreed with the reported layout to within 0.17 points.

### Matching synchronous row updates

A separate App A comparison used the same 112-entry chat on an iOS 26.5 simulator with Debug Hermes and Fabric. The chat uses the keyboard wrapper and recycling. It does not enable the optional synchronous scroll controller. Each build ran four first swipes from fresh launches, reversing order between runs. The reference here is `synchronous-on-sparse-layout-63` at `4c50ed9ef`. The prototype used absolute top coordinates for every recycled vertical row and sent position, measurement readiness and sticky push limits directly to the positioning view.

| Median per swipe, first two seconds | Synchronous | Rewrite `dd7854f78` | Prototype |
| --- | ---: | ---: | ---: |
| Recycled slot renders in nested commits | 0 | 54 | 0 |
| Nested commits | 11 | 11 | 11 |
| React time in nested commits (ms) | 36.2 | 28.5 | 36.7 |
| React time in commits calling renderItem (ms) | 58.7 | 72.2 | 71.7 |
| Total React render time (ms) | 102.8 | 106.3 | 115.0 |

Position updates were already batched. The prototype matched the reference's slot behavior but spent more time in React than the rewrite in three runs and tied in one. Keep the current positioning path. All three reached the same sticky section and returned to the end. The first visible index after the swipe was 93 on the reference and 92 on both rewrites. Four Debug runs cannot establish smoothness or performance parity.

The rewrite's list parent rendered in all 48 commits that called renderItem. In 24 of them the mounted row count stayed the same. The synchronous list root and container pool skipped all 58 comparable commits, and its size layer rendered once. The profiler measured the whole subtree and cannot attribute the time difference to the parent alone.

### Recycling rows without the list

A published frame now renders the native list only when something the list itself reads has changed. This includes the generation, total extent, layout inputs, viewport height and offsets, insets and sticky headers. Otherwise the slot signals update the affected rows, and a small child runs the commit work for that frame. That work covers the scroll write, callbacks, pending keys, end following, the synchronous scroll tag and measurement. A memoized pool component mounts new slots as the pool grows. Lists without recycling and lists with a custom position component keep the previous path, and the web list is unchanged.

The same App A chat compared this change with `dd7854f78` and the synchronous reference on Dev. Each build had three unrecorded first swipes from fresh launches in alternating order, and the candidate had one additional recorded launch. Medians cover the first two seconds.

| Median per swipe, first two seconds | Synchronous | Rewrite `dd7854f78` | Updated |
| --- | ---: | ---: | ---: |
| Commits calling renderItem that rendered the list (all swipes) | 0 of 46 | 36 of 36 | 3 of 36 |
| Total React render time (ms) | 102.8 | 107.1 | 92.9 |
| React time in commits calling renderItem (ms) | 62.2 | 73.1 | 58.4 |
| React time in nested commits (ms) | 35.1 | 26.4 | 29.2 |
| Time outside message rows in commits calling renderItem (ms) | 10.8 | 29.9 | 12.9 |
| JS callback interval p95 (ms) | 31.71 | 30.02 | 30.02 |

Each candidate swipe rendered the list once while scrolling, when a date header became the next sticky boundary. Every candidate run spent less total React time than every run of either reference. Nested commits still render the list because measured rows change the extent, and they took 2.8 ms more than the rewrite. JS p95 did not improve. All runs reached the same sticky section and returned to the end. Across 289 visible row checks, native positions and heights agreed with the reported layout to within 0.17 points. Three Debug launches per build cannot establish a frame-time improvement.

### What the App A slot counter measures

The synchronous list at `4c50ed9ef` subscribes to an item key in `ContainerSlot`. Its position views subscribe separately to movement, visibility and sticky header changes. The rewrite's [Slot](../src/experimental/slots.ts) also handles measurement readiness and sticky layout. A slot render can therefore leave the message subtree untouched.

Grouping events by list commit in the same two-second window gave the following counts in each of the three swipes before and three swipes after parent isolation.

| Reason for a slot render | Count |
| --- | ---: |
| Called `renderItem` | 13 |
| Revealed a measured row | 10 |
| Sticky header moved | 29 |
| Header 41 stayed in place while its push boundary at header 102 moved | 10 |
| Header 39 received a geometry revision and the memoized native row skipped rendering | 9 |
| Cleared a slot | 3 |
| Total | 74 |

The synchronous medians were 16 slot renders, 16 calls to `renderItem` and 57 sticky position renders. The rewrite's 14th call to `renderItem` in the full swipe occurred after the two-second cutoff. Within the window it rendered 12 distinct indices, including two calls for date header 39 as it left and reentered the mounted set.

A header's own position alone is insufficient because the following header sets its travel limit. A header slot now records that limit, the following header's offset minus the header's size, instead of the geometry revision. It publishes when the limit, its row or its measurement readiness changes. The native row computes its travel with the same function. Measurements after the following header no longer render the slot.

One pair on the same Dev simulator and App A build compared `b6d43c5b3` with `8c532d48e`. In the first two seconds the baseline rendered 80 slots and the change rendered 65. Row 84 entered at 1.645 s and 2.034 s respectively, so the cutoff excluded one measurement cycle in the second run.

Through 2.25 s both runs made the same 14 `renderItem` calls and measured the same 12 rows. All 67 native row renders matched in order, including index, position and readiness. Slot renders fell from 80 to 70. All ten removed renders were for header 39 in slot 19, where the native row previously skipped rendering. Both runs reached sticky header 41 and returned to the end with sticky header 102.

The first two seconds took 98.0 and 104.1 ms of list React time respectively. JS callback interval p95 was 29.6 and 32.5 ms. One Debug pair cannot establish a timing difference.

### Values that notify only their consumers

These changes followed an audit of the signals at `10598a9f9`. Counts come from focused renderer tests before and after the change, with regressions covered by [Signals](../__tests__/experimental/Signals.native.test.tsx), [Controls](../__tests__/experimental/Controls.test.ts) and the web list tests. They measure logical work, not frame time.

- A recycled web row hidden by `experimental_hideItemsUntilMeasured` now becomes visible when its measurement equals the estimate. The slot publishes readiness directly instead of relying on a geometry revision. Web slots skip the native sticky travel limit because CSS handles pinning.
- `useViewabilityAmount` reports an exit once, with `isViewable` false, both percentages 0 and `sizeVisible` −1. A row waiting for its minimum view time keeps its last amount. A recycled slot ignores a callback for its previous item.
- A custom position component receives the adjustment epoch in the render that applies the correction, not after the commit. Reanimated therefore skips only that transition.
- `listenToPosition` resolves its key after data changes only. It checks the previous index and the index shifted by the length change before scanning. Ordinary scrolling made 0 key extractions, down from 399,680 in the test. State listeners read their fields directly instead of building a state snapshot. Snap offsets reuse their array while the values stay the same.
- Native snap offsets and `listen('snapToOffsets')` use the host's coordinates, including inverted and negative horizontal RTL. Recycled RTL sticky headers update when the extent changes or the host switches to negative offsets.
- Only the cell that is first when it renders measures `ItemSeparatorComponent`. A later first row reuses that size. Scrolling 29 rows rendered the native list 0 times instead of 29, and web row hooks rendered 30 times instead of 384. The web list no longer repositions the active sticky header on each scroll. In the test it rendered 60 times per 300 scroll events, down from 300.

## Deferred follow-up on expensive rows

Revisit how [Viewport](../src/experimental/Viewport.ts) replenishes the buffer after a direction change. At `ad04e0a8`, the 20 two-row moves in the [native benchmark](../benchmarks/independent/native.tsx) rendered 43 distinct items. The first move added seven rows, then six refills added six rows each. The extra three items were ahead of the viewport.

A separate Android 15 Release experiment used a 60 Hz emulator, synchronous scrolling, 48-point rows with five text fields and a 14-bar chart, and 3 ms of additional JS work per row. Across four runs, updating the window on every command reduced p95 command-to-scroll-event latency from 36.5 to 19.9 ms and raised median process CPU from 254 to 357.5 ms. That variant changed only imperative commands. During four native flings the hybrid had 17 intervals over 25 ms between position changes and no observed gaps in row coverage.

Try smaller incremental refills before the buffer runs low. Compare CPU, movement intervals and viewport coverage during native flings separately from command latency. Keep this tuning independent of the decision to use per-slot subscriptions.

## Earlier native checks on the vertical prototype

An iOS 27.2 simulator comparison used a Release Hermes fixture with React Native 0.88.1 and the same Fabric controller for both lists. The fixture starts with 2,000 keyed rows of height 50, a draw distance of 100 and recycling enabled. The reference and experiment reached offsets 75,000 and 400 for indices 1,500 and 8. Prepending two rows and growing the preceding row by 60 kept row 8 at the top at offsets 500 and 560. Both followed an append at the end. With three columns and the first cell spanning two, both placed index 1,500 at offset 25,000.

Fixed-size rows alternated between 40 and 60 points, with a 900-point row at index 31. Initial centering with a 10-point offset, centering index 1,500, and aligning the oversized row to the end matched at offsets 658, 75,508 and 1,736.

The first scroll event below 300 points stalled JavaScript for 175 ms. A floating-point difference between the observed and calculated offsets led to a redundant scroll command that cancelled momentum. The host now ignores differences under 0.001 points. The controller lifetime tests also cover interrupted React renders, stale commands and missing acknowledgements.

After this change, five alternating flings on each implementation triggered preparation, landed and reported no cancellations. The experiment traveled 2,433–2,520 points and the reference traveled 2,390–2,485 points. The center strip of the viewport showed no significant exposed magenta background in 1,481 recorded frames. This checks coverage during the gesture and does not establish timing or performance parity.

The simulator build used executable SHA-256 `8590569c9fe99378476859e6106b1761ce19a374f63e5d05fea277c3813f57f6` and Hermes bundle SHA-256 `3848a72d68964c7cf0d1b3dd156763df3f5641a3ba4377898665c34edc7152f8`. The fixture included both implementations and the unmodified synchronous controller.

### Optional collection

A separate iOS 27.2 Release Hermes smoke test used the built data-source module and the experimental native list with the Fabric controller active. A 2,000-row collection started at item 1,500 with 50-point rows. Prepending two rows changed the offset from 75,000 to 75,100. Moving the anchored row ten places forward raised it to 75,600. A single batch removed the two prepended rows and appended one item, leaving the offset at 75,500 and the content length at 100,050. Updating the anchor label with `"preserve"` left it visible at the top at that same offset. This run checked behavior only.
