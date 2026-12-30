# How small can Legend List get?

**Keep the sparse geometry. Replace the control flow around it.** A working web experiment using both existing layout stores fits in 6,832 gzipped bytes for a limited feature set. The current native scroll command and its dependencies alone weigh 19,870 bytes. An 80% reduction requires changing the responsibilities of that code. Splitting files, changing the minifier and moving a few features out of the entry cannot account for the gap.

The [earlier review](sparse-layout-architecture.md) traces the correctness failures. This review asks which parts belong together, what can be deleted, and how to tell whether the result actually gets smaller. The runtime under review is `e9ab0aff`, unchanged through `187a780e`. The main comparison uses `8ac8fd1a`. The experiments are separate from the shipped library.

## Define success before moving code

Use the [same full-entry measure](sparse-layout-baseline.md#size-and-work) as the original comparison. All sizes below are bytes after minification and gzip unless stated otherwise.

| Full ESM entry | Current | Maximum for an 80% cut | Bytes to remove | main |
| --- | ---: | ---: | ---: | ---: |
| React Native | 73,299 | 14,659 | 58,640 | 53,761 |
| React DOM | 72,254 | 14,450 | 57,804 | 58,366 |

Even reverting to main would save only 26.7% on native and 19.2% on web. Keep a second score for the actual modules reachable when a consumer imports LegendList. Count the union of required chunks, including shared helpers and any newly introduced dependencies. A separate entry with fewer behaviors would need its own name, measurements and compatibility decision. Measure hook-only savings separately.

Run the [size benchmark](../benchmarks/bundle-size.mjs) from the package root. The first command builds the entries. The last command always uses the current source tree.

```sh
bun run build
node benchmarks/bundle-size.mjs
node benchmarks/bundle-size.mjs --source
```

Pass multiple dist directories to compare builds. The recorded results used Node 24.19.0, tsup 8.5.1 and esbuild 0.27.2. The full entry uses transform with ES2020 ESM and gzip level 9. Each consumer uses a fresh production bundle with external packages excluded. Native selects the native ESM file directly. These are JS size comparisons. Metro, Hermes bytecode and application download size need separate measurements.

## Findings that change the design

### 1. Rendering a slot imports most of the list

The table measures an isolated named export and all code retained under it. Values overlap. For example, the row store already contains the prefix store.

| Source import | Native | Web |
| --- | ---: | ---: |
| PrefixLayoutStore | 3,480 | 3,480 |
| RowLayoutStore | 5,250 | 5,250 |
| reconcileLayoutStoreDataChange | 1,452 | 1,452 |
| updateViewableItems | 2,595 | 2,580 |
| getScrollRequestTracker | 9,222 | 9,113 |
| doScrollTo | 14,015 | 13,467 |
| scrollTo | 19,870 | 18,647 |
| calculateItemsInView | 37,141 | 36,010 |
| updateItemSizes | 40,203 | 39,013 |
| ContainerSlot | 44,014 | 42,564 |

[ContainerSlot](../src/components/ContainerSlot.tsx) renders a container. Its [measurement hook](../src/hooks/useContainerMeasurement.tsx) imports [updateItemSizes](../src/core/updateItemSizes.ts), which can recalculate the range, preserve an initial anchor, follow the end and compensate a visible row. [Range calculation](../src/core/calculateItemsInView.ts) reaches bootstrap, scroll dispatch and readiness. Even [setDidLayout](../src/utils/setDidLayout.ts) can trigger end following. In the other direction, the [native command](../src/core/doScrollTo.native.ts) imports completion checks, which can finish a request and restart following.

To locate the dependencies, I rebuilt individual native roots while marking selected imports external. These artificial builds are incomplete. They indicate where a boundary would help, with **zero credit toward shipped savings**.

| Isolated root | Dependency omitted in that build | Before | After |
| --- | --- | ---: | ---: |
| ContainerSlot | Measurement hook → updateItemSizes | 44,014 | 5,589 |
| updateItemSizes | Measurement → calculateItemsInView | 40,203 | 21,237 |
| doScrollTo | Native transport → checkFinishedScroll | 14,015 | 3,656 |
| getScrollRequestTracker | Tracker → cancellation and end-follow cleanup | 9,222 | 1,162 |

An injected callback for every removed import would make this table look better while shipping the same policies. The useful deletion is the second and third implementation of when to recalculate, what to correct and who finishes a request.

### 2. Too many modules can invalidate the same result

A TypeScript syntax walk over src counted files with direct assignments, increments or deletes on state, ctx.state and the corresponding ref or instance paths. It excludes nested map mutations, aliases and initial object literals. Of 109 field names, 48 were written in multiple files and 14 in at least four. These counts identify coordination risks. They cannot establish a bug.

| State | Files writing | Proposed owner and removal |
| --- | ---: | --- |
| scrollForNextCalculateItemsInView | 17 | The range calculation owns its reuse check. Replace scattered clears with a comparison of the inputs that justify reuse |
| scroll | 14 | One scroll decision updates the projected offset. Platform events report observed movement |
| scrollPending | 10 | The outstanding command records what was issued and what remains unacknowledged |
| scrollTargetPinnedRange | 6 | The request retains and releases its own destination |
| visibleContentAnchor | 6 | Capture once before a geometry change and consume once when choosing the correction |
| pendingMaintainScrollAtEnd | 5 | Keep end-follow intent with the scroll decision and reevaluate it against current geometry |

One surprising writer is [draw-distance prewarming](../src/utils/getEffectiveDrawDistance.ts#L44). It samples an external scroller and sets both offsets. Widening the buffer does require a fresh viewport when a preceding list has grown. Pass that observation through the same path as other viewport changes. Keep the delayed widening and remove its authority to move the model independently.

The range cache needs the committed data identity, store offset version, viewport and buffer inputs, pending adjustment, sticky state and exceptional ranges. Reuse the existing version and scalar inputs. A changed key or span can matter even when offsets match. If the check becomes as expensive as calculating the interval, benchmark deleting the shortcut. Keep visible identity and callback comparisons even on a cache hit.

### 3. There is one real packaging win, with a narrow audience

The [shared entry](../src/entrypoints/shared.ts) exports hooks and the list together. Top-level calls to typedMemo and typedForwardRef retain component factories when a consumer asks only for a hook. A scratch build marked the component factories and web scroll view forwardRef call with pure annotations. The package went through prebuild, tsup and postbuild.

| Consumer import | Native now | Native experiment | Web now | Web experiment |
| --- | ---: | ---: | ---: | ---: |
| useRecyclingState | 72,032 | 1,207 | 70,917 | 1,260 |
| useViewability | 72,212 | 1,653 | 71,087 | 1,699 |
| LegendList | 71,836 | 71,835 | 70,723 | 70,723 |
| LegendList and useRecyclingState | 72,053 | 72,053 | 70,935 | 70,936 |

Both full entries retained their original sizes. Chromium verified the hook outside a list and the item identity after recycling through rows 0, 200, 15, 350 and 0 with both builds. This is worth a small independent change for consumers that split screens or import only a hook. Preserve one copy of the React contexts across entry points and validate downstream bundlers. The experiment kept the existing public entries.

For scale, I also specialized source for production, one fixed OS and Fabric on native, then ran three Terser compression passes. The resulting LegendList imports still weighed 61,691 bytes for iOS and 63,648 for web. These restricted builds lose platform flexibility. They are diagnostic only.

## A smaller design tested in Chromium

I built two standalone web experiments using the actual [prefix](../src/core/PrefixLayoutStore.ts) and [row](../src/core/RowLayoutStore.ts) stores. Both use a scalar committed length, a prepared store for incoming data, a single buffered range and a recycled slot map. The wider version also uses row topology and one choice between a fresh target, following an eligible end, preserving a key and retaining the current offset. A layout effect measures mounted rows in a batch and compensates for movement above the visible anchor. Neither imports the existing list coordinator.

| Experiment | Minified | Gzip | Remaining web budget |
| --- | ---: | ---: | ---: |
| Vertical array list with recycling and DOM measurement | 13,080 | 4,722 | 9,728 |
| Same design with grids, spans, index and end jumps, basic prepend anchoring and end following | 21,961 | 6,832 | 7,618 |

In headless Chromium 153.0.8010.12 with React DOM 19.3.0 in production mode, the current web build and both experiments landed at rows 1000, 7000, 200, 9000 and 0 of 10,000 fixed rows. All reported a total height of 500,000 with at most 20 rows mounted at each sampled landing. The harness checked row top and list offset. It also measured a 200-point row among 50-point rows, cleared the list and restored index 10 at 650.

- Both experiments returned 1,500 after filling and replacing 30 uniform rows. The current web build returned 1,950 after 12 animation frames in this run. The intermediate extent depends on how far rendering has progressed.
- Both experiments landed at 400 after versioned in-place refill. The current build stayed at 0 with index 8 positioned at 400. The copied-array control landed at 400 on all three.
- The grid version and current build both placed a two-column span at width 240 in a 360-wide three-column list. A 90-point cell set the next row's top to 90. Prepending two rows kept item 8 at the top at offset 500. Growing a preceding row by 60 kept it there at 460. Appending at the end followed to 1,150 in a 400-point viewport.

**These are feasibility results for a subset.** The probes assume a numeric viewport height and uniform positive fixed sizes when a fixed callback is supplied. They rebuild stores on array changes, restore only same-index keyed history, scan for a data anchor and use a simple observer and slot map. They do not implement full promise settlement, native motion, interrupted React renders, mixed fixed sizes, large mutation streams, sticky headers, viewability deadlines, RTL, external scrollers, accessibility behavior or the full public ref and hook contracts. They establish no runtime performance or native parity claim. Shipping a second implementation would reintroduce the coordination problem.

Bundling the working grid probe alongside existing exports exposes the cost of reusing current policies. This retains the exports without implementing the integration.

| Web probe plus retained exports | Gzip | Room under 14,450 |
| --- | ---: | ---: |
| Grid probe alone | 6,832 | 7,618 |
| Add the existing request tracker alone | 15,609 | −1,159 |
| Instead add indexed data, source observer, mutation application, row store export and viewability | 12,073 | 2,377 |
| Add the request tracker to that group | 20,125 | −5,675 |

The cost extends beyond scrolling. In a deliberately broken source build I excluded 12 modules covering grids, sources, viewability, sticky headers, caching, adaptive rendering and diagnostics. The native public LegendList import went from 68,704 to 59,807. Excluding another 30 scroll and imperative modules and 12 geometry modules still left 31,367 bytes of callers, rendering and other behavior. This is neither a lower bound nor a proposal to cut those features. It tells us to scrutinize the code that wires features together.

## Proposed architecture

**One pass owns the decision. The existing sparse stores, slot subscriptions and platform code can stay specialized.** A pass starts on a dataset change, viewport observation, measurement batch or explicit request. Use ordinary calls and the existing per-list state. Avoid a general event bus, a new React state mirror or a second implementation behind a permanent flag.

| Step | Single result | What goes away |
| --- | --- | --- |
| Prepare data | Committed length and identity determine one transition. Capture the outgoing anchor, establish length and spans, restore eligible sizes and sample unresolved fixed rows | Bootstrap rebuild, pool-dependent sampling, separate zero-viewport reconciliation and target-local length history |
| Apply measurements | Reject stale slot, key or generation. Apply the batch to the prepared store. Preserve hints separately from exact measurements | Adjustment closures created per measurement and competing recalculations from children and parent |
| Resolve viewport | Select one destination. Materialize the buffered interval and disjoint exceptional ranges. Re-evaluate privately if exact sizes change the destination or reachable tail | Separate pin walks for measurement, recycling and allocation, and a second target choice in dispatch |
| Publish | Commit total, offsets, snap points, slot assignments and readiness from the same geometry. Send position-only updates through existing subscriptions | Speculative total notifications and extra visibility passes that only conceal stale assignments |
| Dispatch and observe | The active request issues a command when needed. Transport reports movement, limits or timeout. Release only that request's pins, timers and resolver before callbacks | Independent finish, cancel, initial-target and follow cleanup scattered through the stack |

The order describes dependencies. React may replay or discard a render. Only committed work advances the previous dataset. A child layout effect must see prepared positions synchronously and its measurement can change the parent's final range before publication. Later measurements start a new pass. Viewability deadlines still run without a geometry change. Keep the common scroll path allocation-light with a contiguous range, stable slots and no whole-array scan. Arbitrary keyed reorders may still require a scan. Preserve the incremental path for validated source operations.

**Example of one decision.** Start at offset 1,100 with 1,500 points of content in a 400-point viewport. Prepend 100 and measure another 60 above the viewport. End following and visible-key preservation both suggest 1,260. If the platform already moved to 1,200, only 60 remains. If a write to 1,260 is already in flight, wait for its outcome before requesting the same movement again. An explicit absolute target of 1,100 still means 1,100. A drag cancels stale programmatic intent. Keep requested, issued and observed offsets distinct. A replacement may wait while the earlier command still owes a stop or sends late events.

## Order of work and stop conditions

1. **Fix the transition boundary in place.** Start with committed length and single store preparation. Require 1,500 on direct mount, fill and replacement, 400 on refill, and 650 for the retained-measurement control. Then make the child measurement, Suspense publication, visibility and sticky cases pass. Retire all 12 expected failures individually in [strict mode](sparse-layout-baseline.md#reproduce-the-failures). A passing default suite alone cannot establish this.
2. **Make the range pass consume prepared geometry.** Share one exceptional range calculation and one visible identity comparison. Preserve sparse work on long jumps, zero-size runs and large source changes. Compare cached and uncached results, callback order, mounted slots, key calls and render counts. Remove redundant clears and alternate publish paths only after those agree.
3. **Test the hardest size constraint early.** Extend the small experiment with real request ownership, cancellation, delayed extent, old echoes, user interruption and a native adapter. Target at most 10,000 gzipped bytes for that working slice on each platform, leaving 4,450 web or 4,659 native for remaining behavior. Use that proposed checkpoint to test feasibility. If it misses, revisit the design before migrating more features. Avoid building two full lists.
4. **Replace one correction path at a time.** Start at measurement flush, then move estimate changes and end following. Record pre-change anchor, chosen target, issue, observed movement and residual. Preserve platform-specific stopping, RTL, clamping, subpixel remainder, legacy deferral and callbacks started during completion. Validate on real web and native runtimes. Bring in synchronous only as a producer of source and destination ranges and acknowledgements once those have a shared owner.
5. **Rebuild both complete entries after each deletion.** Compare main, this baseline and the candidate with the same dependencies. Require public type, ref, hook and callback parity, native motion checks and unchanged sparse work bounds. Check a real consumer bundle as well. If compatibility still exceeds 14,659 native or 14,450 web, report the gap explicitly. Any narrower public product is a separate decision.

The first two steps address current correctness failures independently of the size experiment. The 80% goal remains open for the full library. The working subset is small enough to justify testing the next constraint before committing to a wholesale rewrite.
