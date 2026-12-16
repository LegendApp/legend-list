# Viewport rewrite

The comparison baseline is `005fa3f192b7684fc5e377013b9134bccd7ddabc`, the synchronous implementation rebased onto sparse layout. There are two implementations in this checkout.

## Public entry points

All list entry points, including the integrations, use the same rewritten core. Existing platform components still handle events, rendering, imperative commands and the feature-specific policies for anchoring, sticky headers, viewability and synchronous scrolling. No prop selects an older layout engine.

- [PrefixLayoutStore](../src/core/PrefixLayoutStore.ts) stores gaps and blocks of up to 128 known sizes in an implicit treap. A gap carries a row count, so a change in the default estimate takes constant time. Blocks distinguish cached sizes from measurements even at zero. Subtree summaries support offset and index lookup, range edits and measured averages.
- [RowLayoutStore](../src/core/RowLayoutStore.ts) uses the same sequence for row heights. Uniform grids compute their rows directly. [PackedRows](../src/core/packRows.ts) indexes custom spans and supports repacking a suffix after a span change.
- [Viewport](../src/core/Viewport.ts) computes the draw budget once per pass, covers the observed and projected windows, and computes the mounted range, visible range and anchor in an ordered traversal. [calculateItemsInView](../src/core/calculateItemsInView.ts) coordinates layout changes and feature callbacks.
- [Container allocation](../src/utils/findAvailableContainers.ts) groups requests by type and sticky status, reserves matching slots before cross-type reuse and keeps protected and focused rows mounted.

Pass an array with `data` or import [useDataSource](data-source.md) from `@legendapp/list/data-source` for mutation methods. The list still includes the code to apply edits to mounted rows, layout, scroll targets and anchors. The collection and mutation methods are only bundled when imported.

## Vertical prototype

The original independent [prototype](../src/experimental) remains a size and behavior comparison for a subset of features. It shares span packing and index transforms with the public runtime. It has its own geometry and rendering loop.

### One update, one set of rows

[Viewport](../src/experimental/Viewport.ts) accepts committed inputs, a batch of measurements, an observed offset, an explicit target or a controller preparation. It chooses a clamped offset and assigns recycled slots to the union of the required ranges. A controller can prepare rows at a distant destination while the original viewport stays mounted. If its landing arrives before the scroll event, both ranges remain until the observed offset catches up. A structural change invalidates old controller commands. Measurements belong to the frame that produced them.

The [web adapter](../src/experimental/LegendList.tsx) measures cells with ResizeObserver. The [React Native adapter](../src/experimental/LegendList.native.tsx) batches View measurements and hosts the optional synchronous controller inside its ScrollView. Single-column preparations expire after 500 ms without a refresh. Grids use ordinary scroll events.

[Geometry](../src/experimental/Geometry.ts) represents each row as an estimate plus a correction. A sparse Fenwick tree aggregates corrections so a seek or measurement takes logarithmic work in the row count for a single column. A grid uses the tallest cell in each row. Uniform grids derive row numbers arithmetically. Custom spans require packing the dataset. Offsets do not require reading the preceding items. Explicit array index navigation with a fixed-size callback resolves the prefix to calculate an exact offset. Indexed sources resolve the destination and window only.

For structural edits the optional collection supplies the index transform. The viewport relocates measurements and checks the anchor key before adjusting scroll. For a batch of layout-preserving updates it refreshes just the changed mounted rows, including any prepared destination. An entirely offscreen edit retains the frame. Replacing the collection or missing a revision triggers a reset. Rebuilding the sparse corrections after structural edits depends on the number of measurements and operations. Array replacements can scan the array to relocate measured keys.

Both hosts render vertical arrays, LegendList collections with optional placeholder items and grids with optional spans. The [shared hook](../src/experimental/useViewport.ts) writes scroll offsets after React commits the corresponding extent. It supports a positive estimate, optional recycling, initial index, offset or end placement, aligned instant jumps, boolean anchoring and end following. Instant requests resolve at the host commit, before any later measurement corrections.

## Reproduce

Run from the package root with dependencies installed in the root and example. The browser test uses Chrome and Playwright. Set `PLAYWRIGHT_MODULE` to a Playwright ESM entry if it is installed elsewhere.

```sh
bun test
bun run build
node example-web/tests/experimental-list.mjs
node example-web/tests/bundle-properties.mjs
```

The [browser comparison](../example-web/tests/experimental-list.mjs) extracts the pinned source from Git. It runs 25 shared checkpoints on the reference, prototype and public implementation, including a 10,000-row list, the FixedSizeItems and ExtraData fixtures, a placeholder replacement, a moved anchor and batched edits. It checks row identity, pixel alignment, offset, extent, recycling and a bound on mounted rows. The reference and public hosts also run 23 checks for horizontal and RTL lists, children, sticky headers, empty state, separators, pinned rows, hooks, viewability and imperative navigation including animation.

The script bundles the named `LegendList` export with identical esbuild settings and external dependencies, then measures minified JavaScript and gzip level 9. It checks the input graph for the absence of the collection when only the list is imported. These measurements exclude platform dependencies and the optional native controller. The prototype omits features and cannot predict the full bundle size.

The Chrome 158 comparison matched all 48 checkpoints. Measured gzip sizes in bytes follow.

| JavaScript entry | Reference | Public list | Public list with collection | Vertical prototype |
| --- | ---: | ---: | ---: | ---: |
| Web | 68,923 | 68,359 | 69,154 | 4,211 |
| React Native | 65,422 | 64,844 | 65,647 | 4,524 |

The full exports saved less than 1% against the pinned source. The comparison includes intervening branch changes. It measures the combined result and does not isolate the effect of each change.

## Public native checks

A Release Hermes app with the Fabric controller enabled starts at index 1,500 in a 2,000-row collection of measured 50-point rows. Fabric can report measurements before the scroll view ref attaches. In that case the public host retries the initial write on the next frame if the request is still current.

On iOS 27.2 the initial offset was 75,000. Prepending two rows, moving the anchor ten places forward and batching a removal and append yielded offsets of 75,100, 75,600 and 75,500. Updating the label with preserved layout kept that offset. Key navigation, scrolling a row into view, an animated jump and returning to the anchor reached 5,000, 1,500, 2,000 and 75,500. The updated label was visible at the top on return.

Android 15 ran the same nine steps with the React Native 0.88.1 adapter. The fixture allowed a one-point tolerance for native rounding of offsets and content length. The largest observed offset difference was 0.77 points after moving the anchor. The return offset was 75,500.19 with the updated anchor first on screen. These checks cover the navigation and edit sequence on both platforms. They do not measure frame pacing or exercise every native integration.

## Earlier native checks on the vertical prototype

An iOS 27.2 simulator comparison used a Release Hermes fixture with React Native 0.88.1 and the same Fabric controller for both lists. The fixture starts with 2,000 keyed rows of height 50, a draw distance of 100 and recycling enabled. The reference and experiment reached offsets 75,000 and 400 for indices 1,500 and 8. Prepending two rows and growing the preceding row by 60 kept row 8 at the top at offsets 500 and 560. Both followed an append at the end. With three columns and the first cell spanning two, both placed index 1,500 at offset 25,000.

Fixed-size rows alternated between 40 and 60 points, with a 900-point row at index 31. Initial centering with a 10-point offset, centering index 1,500, and aligning the oversized row to the end matched at offsets 658, 75,508 and 1,736.

The first scroll event below 300 points stalled JavaScript for 175 ms. A floating-point difference between the observed and calculated offsets led to a redundant scroll command that cancelled momentum. The host now ignores differences under 0.001 points. The controller lifetime tests also cover interrupted React renders, stale commands and missing acknowledgements.

After this change, five alternating flings on each implementation triggered preparation, landed and reported no cancellations. The experiment traveled 2,433–2,520 points and the reference traveled 2,390–2,485 points. The center strip of the viewport showed no significant exposed magenta background in 1,481 recorded frames. This checks coverage during the gesture and does not establish timing or performance parity.

The simulator build used executable SHA-256 `8590569c9fe99378476859e6106b1761ce19a374f63e5d05fea277c3813f57f6` and Hermes bundle SHA-256 `3848a72d68964c7cf0d1b3dd156763df3f5641a3ba4377898665c34edc7152f8`. The fixture included both implementations and the unmodified synchronous controller.

### Optional collection

A separate iOS 27.2 Release Hermes smoke test used the built data-source module and the experimental native list with the Fabric controller active. A 2,000-row collection started at item 1,500 with 50-point rows. Prepending two rows changed the offset from 75,000 to 75,100. Moving the anchored row ten places forward raised it to 75,600. A single batch removed the two prepended rows and appended one item, leaving the offset at 75,500 and the content length at 100,050. Updating the anchor label with `"preserve"` left it visible at the top at that same offset. This run checked behavior only.

## Prototype limitations

Animated requests, horizontal and RTL layouts, sticky headers, viewability and the remaining public API are outside the vertical prototype. The public implementation covers these features. The prototype was exercised on iOS and web.
