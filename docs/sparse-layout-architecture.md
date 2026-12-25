# Sparse layout 63 architecture review

**Keep the sparse stores. Change who prepares them.** The first simplification should remove the second decision about what a new dataset contains. A list can currently sample sizes, resolve a target, and discard the geometry that justified that target during the same update. The best evidence is a 30-row list with a constant size and no complicated scrolling.

The [baseline](sparse-layout-baseline.md) records the reproductions, controls and measurements for `e9ab0aff`. The first two findings below have concrete failure traces. Later sections identify risks and opportunities to delete code. They do not establish additional bugs.

The [bundle size review](sparse-layout-size-review.md) measures dependency costs, tests a smaller design in Chromium and proposes an order for deleting duplicate decisions.

## 1. Let one place decide what changed

[LegendList](../src/components/LegendList.tsx#L590) reads the previous length from the old adapter. [ArrayDataAdapter](../src/core/IndexedData.ts) reads the array live. On an in-place refill both adapters see 30, even though the last committed length was zero. The version bump signals a change, but the fresh-data check misses the empty boundary. The initial scroll code has its own previous length, stored on a target that can already have finished. On iOS, the correct row position is available at 400 while the list stays at 0.

Today the component advances data and fresh-data epochs, layout tracks the last applied epoch, effects remember two handled epochs and bootstrap tracks whether it has seen nonempty data. Each answers part of the same question. **Preserve the distinction between prepared and committed work.** A render can be repeated, an effect can replay and a descendant can measure before its parent's layout effect.

Use the last committed length and identity to classify the incoming data once. Reuse the existing data epoch to identify the result. Keep the prior length as a scalar even when the array reference survives. Record whether this is the first nonempty dataset or a return from empty. Keep the current source revision check for mutable data sources. Advance committed history only for the update React commits. Repeating preparation for the same inputs must leave the old anchor and pending measurements intact.

| Event | Geometry work | Target and presentation |
| --- | --- | --- |
| Empty | Remember the empty boundary, end outgoing dwell intervals and invalidate outgoing assignments | Preserve eligible initial intent, including an absolute offset |
| Direct mount or first nonempty data | Size the store and sample once | Resolve the requested start from that geometry |
| Return from empty or changed dataKey | Restore compatible keyed history and prepare the new sample | Cancel outgoing work and replay eligible initial intent once |
| Ordinary update, append or reorder | Remap retained keys or apply validated source operations | Keep visible rows presented, retarget the active request if needed |
| Source reset, revision gap or invalid key mapping | Invalidate unsafe history and request mounted measurements | Keep reset recovery separate from initial intent |

Axis, gap, column, span and size-input changes can invalidate geometry independently of dataset identity. They should not replay an initial target by themselves. Once the matrix passes, remove the independent fresh-data counter and target-local length test wherever the committed transition supplies the same answer. Exercise an interrupted render, the same array with consecutive version bumps and a real empty commit versus a batched-away empty render.

## 2. Prepare geometry before allocation or targeting

A trace of the empty-to-filled case with default draw distance, with no estimatedItemSize prop, shows the actual order.

1. [Allocation](../src/core/doInitialAllocateContainers.ts) calls [sampleFixedItemSizes](../src/core/fixedLayoutMaterialization.ts). It asks for 20 sizes while the store still has length zero. It learns 50 but cannot store those 20 entries.
2. [Range calculation](../src/core/calculateItemsInView.ts#L732) resizes to 30. The extent is now correct at 1,500.
3. [Reconciliation](../src/core/layoutStoreLifecycle.ts#L294) replaces the known entries with an empty seed. It preserves an estimate only after an initial estimate flush with retained entries. Sampling did not set that flag. The prop fallback of 100 produces 3,000.
4. Each resolved row removes 50. At 16 resolved rows, the extent is 16 × 50 + 14 × 100 = 2,200. Replacement also loses the estimate. Refill can skip sampling entirely because the pool already exists.

Two other paths make ordering fragile. [Initial scroll](../src/core/scrollWindow.ts) samples conditionally on pool existence. [Fresh bootstrap](../src/core/initialScrollLifecycle.ts#L169) clears and reconstructs the key map, may scan the array for retained sizes, then rebuilds and publishes. Range calculation can subsequently reset and reconcile again. On the reconciliation path both [resetLayoutCachesForDataChange](../src/core/resetLayoutCachesForDataChange.ts) and reconciliation clear the same two index maps. The zero-viewport path has yet another preparation site.

**Move this work into the existing layout lifecycle.** Capture old anchor positions and materialized identities before destructive edits. Choose one of incremental source mutation, array reconciliation or reset. Establish length and row topology, restore compatible entries, then sample unresolved fixed sizes. Use that store for both pool sizing and target lookup, even without a viewport or with a retained pool. Late layout can expand the destination window without reseeding the dataset.

Delete the bootstrap rebuild, duplicate map clears, pool-dependent sample decisions and separate no-viewport reconciliation as their responsibilities move. Keep one explicit recovery path for failed reconciliation. An empty visible range alone cannot tell us whether reconciliation failed. Do not carry a sample across changed size inputs or assume that every row has the same fixed size. Preserve zero-size runs, mixed fixed and unknown rows, row maxima and the bounded destination walk.

**Size ownership matters.** The prefix store holds current geometry. The row store wraps it for row maxima and spans. Keyed history answers which measurements can survive a move. A sampled row may have no materialized key, and a retained key may have no current index. The [cross-mount cache](../src/core/itemSizeCache.ts) supplies estimates only. Keep these lifetimes explicit. Route invalidation of sizes, sizesKnown and fixed-size metadata through the same key policy. A reused implicit index can provide a hint without establishing that the new row measured. The 650-point control catches dropping a real measurement outside the target window.

Preserve the [source observer](../src/core/DataSourceObserver.ts) and [mutation coordinator](../src/core/DataSourceMutationCoordinator.ts). A validated operation stream can shift sparse entries directly. An arbitrary array reorder may require one scan to locate retained keys without an inverse lookup. Share the resulting invalidation and publication steps. Avoid converting all inputs to full diffs. Measure key calls separately for cold mount, returning keyed data, append, compound edits and source resets.

## 3. Make measurement and visibility consume the prepared layout

[updateItemSizes](../src/core/updateItemSizes.ts#L78) batches changes per list, merges adjustment closures by keeping the first, and defers work when the parent still owes a data layout. A child can already see position 125 while the rendered range still covers four rows. [syncLayoutStoreState](../src/core/layoutStoreLifecycle.ts#L455) also updates totals, snap offsets and position subscribers while geometry is being explored. The Suspense test observes two wrong totals before hiding the list.

- Capture the pre-change anchor once per batch. Apply valid measurements directly to current geometry. Keep the slot, key and generation checks in [useContainerMeasurement](../src/hooks/useContainerMeasurement.tsx), including invalidation when a key survives new content.
- If a child measures before the parent finishes, let the parent consume that geometry before publishing the final range. If it measures later, recalculate from the current store. Separate internal reads needed to converge from subscriber delivery. Preserve synchronous reads and genuine subsequent changes. Test position, extent, snap offsets, rendered rows and callback order together.
- [handleLayout](../src/core/handleLayout.ts) clears the estimated viewport flag on real measurement. [Native containers](../src/components/Containers.native.tsx#L71) also use that flag to permit estimated content. An empty list can consume that permission before rows arrive. Derive visibility from the current valid assignments, showImmediately and any unresolved initial target. Keep already presented estimates through a same-dataset append. Keep [readiness](../src/utils/setInitialRenderState.ts) for measured layout, target completion and callbacks.
- Revisit [the visibility effect](../src/hooks/useFreshDataTransitionVisibility.ts) once the incoming slots are coherent. Remove its extra transition render only if native never flashes old rows and web stays painted. Preserve onLoad once per mount, onReady at readiness, bootstrap callback suppression and separate minimum-view-time deadlines. Exercise Strict Mode and Suspense replay through the final assertions.

The set-aside experiment tied visibility to skipping reconciliation. Its 500-point index position and second-page blink illustrate why a presentation decision must never invalidate geometry.

## 4. Decide once what must stay mounted

[calculateItemsInView](../src/core/calculateItemsInView.ts) spans 1,392 lines. It handles dataset reconciliation, projected buffers, sticky headers, anchor preservation, target correction, allocation, recycling and callbacks. Splitting it by line count would leave callers negotiating the same decisions.

The clearest seam is which rows need geometry, which need a slot, which existing slots must survive, and which rows actually count as visible. [Pinned materialization](../src/core/calculateItemsInView.ts#L257), [slot protection and allocation](../src/core/calculateItemsInView.ts#L1081) and native source keys answer overlapping versions. A sticky row may require a measured predecessor. A source slot may need protection without becoming viewable. A buffered row may become visible without moving to another slot.

Have the range pass enumerate the buffered interval and exceptional rows with their purposes. Reuse the exceptional ranges for fixed-size resolution, allocation and recycle protection. Preserve disjoint source and destination ranges on long jumps. Avoid creating a set per frame on the normal contiguous path. Keep the convergence loop when resolving zero-size rows or shrinking a tail changes the reachable viewport. Test a sticky destination with no current header, a distant jump across a prepend and a recycled slot receiving a late measurement.

Keep the cached fast path. Compare its visible identities and first-visible, sticky and viewability events with a forced full pass over the same geometry. Use the existing deferred slot notifications and share the final event decisions where the two paths agree. Retain separate per-config dwell clocks. A viewability deadline can expire with no layout or scroll.

## 5. Give a scroll request its own completion

The [request tracker](../src/core/scrollRequestTracker.ts) owns tokens, a waiting request and an owed stop. The resolver and deferred end request live separately on list state. The active destination lives in scrollingTo. [finishScrollTo](../src/core/finishScrollTo.ts) checks whether a newer request is waiting before resolving. [Cancellation](../src/core/cancelImperativeScroll.ts), [user interruption](../src/core/cancelScroll.ts) and [initial completion](../src/core/finishInitialScroll.ts) each clear overlapping state.

Keep the tracker and attach the resolver, deferred work and owned pins to the request that acquired them. Allow a waiting replacement while an issued command still has outstanding events. Share one idempotent release operation keyed by request, then run the appropriate finish, interruption or unmount effects. A cancelled request must settle once. Unmount must avoid recalculation. An old completion must never resolve a newer request. Release ownership before a callback can start another scroll.

Preserve three different offsets. The requested destination may change as rows measure. A command can be issued before an event arrives. The [observed position](../src/core/observedScroll.ts) may reflect clamping, rounding or an older command. Keep superseded bounds and the native stop obligation until the replacement actually dispatches. Let [initial scroll](../src/core/initialScroll.ts) describe the target and readiness criteria, with [bootstrap](../src/core/bootstrapInitialScroll.ts) refining measured geometry. A retained footer or padding anchor can outlive completion without reviving a promise.

[ScheduledWork](../src/core/ScheduledWork.ts) already supports cancellation and coalescing. The same platformScrollCompletion key covers Android extent checks, native motion frames, clamped-end retries and web completion. Some are mutually exclusive. No collision was demonstrated. Test the handoffs before splitting keys or removing retries. Include a delayed extent, silent dispatch, stale echo after replacement, a drag between issue and acknowledgement, repeated cancellation and unmount. Also review the unowned allocation frame and web item-size microtask against a dataset switch. Keep platform timing local and tie callbacks to the owning request or dataset.

## 6. Choose one correction for each geometry change

[MVCP](../src/core/mvcp.ts) preserves a visible anchor and predicts native clamping. [Estimate refresh](../src/core/layoutStoreLifecycle.ts#L94) can separately request an adjustment. [Retained initial anchors](../src/core/initialScrollAnchor.ts) can correct late footer growth. [End following](../src/core/doMaintainScrollAtEnd.ts) can replay after measurement or scroll completion. [requestAdjust](../src/utils/requestAdjust.ts) changes the model and filters some echoes. [ScrollAdjustHandler](../src/core/ScrollAdjustHandler.ts) can defer a write and recalculate again.

Before moving these branches, trace the old anchor, geometry delta, current intent, issued write, native movement and residual correction in the same test. Start with a prepend plus measurement while following the end. The invariant is that any given displacement is consumed once. Several acknowledgements or a subsequent geometry change can still require more work.

| Situation | Decision to preserve |
| --- | --- |
| User interrupts | Retire stale programmatic intent. Preserve legitimate momentum events and eligible size compensation |
| Explicit absolute offset | Keep the requested coordinate through item measurement, subject to actual limits |
| Index or end target | Recompute against current geometry. Exclude movement already reflected in the destination |
| Following the end | Follow only while eligible. Recheck after interruption, deferred work or pending native movement |
| Retained initial anchor or ordinary visible anchor | Apply only the eligible residual movement after platform clamping and previously issued corrections |

Use these as characterization cases before consolidating policy. Start with a single choice at the measurement flush boundary and reuse it for estimate changes. Keep platform-specific transport for Android extent gating, legacy shrink deferral, RTL conversion, web subpixel remainder and native acknowledgement. Preserve pending versus superseded adjustments. Recheck headers, insets, footer growth and content shorter than the viewport. The current transition failures do not justify a rewrite of native scrolling.

## 7. Integration with synchronous

The local `synchronous` tip `fd00f33c` shares `7dc68d82` with this line. Its useSynchronousScroll hook prepares source and destination indices, tags them with the data epoch, handles coalesced landings and releases pins after an event or 500 ms. It also handles a macOS scroller moving away from the end without a drag.

Keep the Fabric controller as an adapter. Feed its two windows into the shared exceptional ranges from section 4. Let the owner release pins on acknowledgement, supersession, dataset replacement or timeout. Preserve native preparation deadlines and macOS interaction signals. Verify tail resize during a jump, replacement while pins are held and a missing first event. This review compared source only. No integration or synchronous runtime verification was performed.

## Size and order of work

The [built-entry measurements](sparse-layout-baseline.md#size-and-work) show 19,538 additional gzipped native bytes. To locate contributors, a second esbuild build bundled src/react-native.ts directly with packages external, ESM, es2020, tree shaking and minification. Resolution preferred .native.tsx, .native.ts, .tsx, .ts, then .json. The table sums metafile bytesInOutput for selected source files. These are uncompressed contributions in that separate build, with moved code and deleted files affecting comparisons.

| Selected files in src/core | main | Sparse layout 63 |
| --- | ---: | ---: |
| LayoutStore, PrefixLayoutStore, RowLayoutStore, rowSpanMutations | 0 | 18,522 |
| DataSourceMutationCoordinator, DataSourceObserver, IndexedData | 0 | 10,390 |
| layoutStoreLifecycle, LayoutStoreRuntime, fixedLayoutMaterialization, scrollWindow | 0 | 12,809 |
| calculateItemsInView | 11,519 | 14,751 |
| scrollRequestTracker, scrollTo, doScrollTo.native, doScrollParams, checkFinishedScroll, cancelImperativeScroll, cancelScroll, finishScrollTo | 10,253 | 18,910 |
| initialScroll, initialScrollSession, initialScrollLifecycle, bootstrapInitialScroll, finishInitialScroll, initialScrollAnchor | 16,985 | 13,846 |
| mvcp, doMaintainScrollAtEnd, finishMaintainScrollAtEnd, ScrollAdjustHandler | 11,942 | 12,060 |

The initial-scroll group actually shrank. Focus on deleting the duplicated handoff into layout. Removing a module or changing a filename proves little about shipped size. Compare full built entries after each step and record callback counts alongside bytes. Check whether the no-store delta path in [setSize](../src/core/setSize.ts) is reachable during construction, legacy mount and reset before deleting it. Preserve deferred total publication on legacy native.

1. **Track the last committed dataset length and identity.** Make both in-place cases pass and retain immutable, source and replay controls. Cover aborted renders.
2. **Prepare the store once.** Eliminate the second seed and allocation-owned sampling. Require mount, fill and replacement parity. Check the 650-point retained position, mixed sizes, zero tails, grids, sticky targets and source mutations. Repeat the browser work counts and iOS probe.
3. **Publish coherent geometry and presentation.** Finish the remaining strict transition tests and dwell, layout-effect, Suspense and callback-order checks. Retire expected failures as they turn green.
4. **Share exceptional ranges.** Compare cached and full passes, then validate recycling and long jumps. This is the earliest useful point to revisit synchronous integration.
5. **Consolidate request cleanup and correction decisions separately.** Require trace evidence of equivalent behavior and less duplicated policy for each removal. Run real web and native motion cases on affected platforms before accepting timing changes.

The first three changes address known failures. Stop and reassess after them. The later work has separate risks and should earn its place through simpler ownership, fewer operations or measured size reduction.
