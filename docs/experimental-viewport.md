# Experimental viewport

The reference is `005fa3f192b7684fc5e377013b9134bccd7ddabc`, the synchronous implementation rebased onto sparse layout. The production list entry points still use that implementation. The experiment lives under [src/experimental](../src/experimental) and shares index transforms with the existing runtime. The optional [data source](data-source.md) works with both. The geometry and rendering loop are independent.

## One update, one set of rows

[Viewport](../src/experimental/Viewport.ts) accepts committed inputs, a batch of measurements, an observed offset, an explicit target or a controller preparation. It chooses a clamped offset and assigns recycled slots to the union of the required ranges. A controller can prepare rows at a distant destination while the original viewport stays mounted. If its landing arrives before the scroll event, both ranges remain until the observed offset catches up. A structural change invalidates old controller commands. Measurements belong to the frame that produced them.

The [web adapter](../src/experimental/LegendList.tsx) measures cells with ResizeObserver. The [React Native adapter](../src/experimental/LegendList.native.tsx) batches View measurements and hosts the optional synchronous controller beside its ScrollView so the native tag lookup can resolve the scroll view. Single-column preparations expire after 500 ms without a refresh. Grids use ordinary scroll events.

[Geometry](../src/experimental/Geometry.ts) represents each row as an estimate plus a correction. A sparse Fenwick tree aggregates corrections so a seek or measurement takes logarithmic work in the row count for a single column. A grid uses the tallest cell in each row. Uniform grids derive row numbers arithmetically. Custom spans require packing the dataset. Offsets do not require reading the preceding items. Explicit array index navigation with a fixed-size callback resolves the prefix to calculate an exact offset. Indexed sources resolve the destination and window only.

For structural edits the optional collection supplies the index transform. The viewport relocates measurements and checks the anchor key before adjusting scroll. For a batch of layout-preserving updates it refreshes just the changed mounted rows, including any prepared destination. An entirely offscreen edit retains the frame. Replacing the collection or missing a revision triggers a reset. Rebuilding the sparse corrections after structural edits depends on the number of measurements and operations. Array replacements can scan the array to relocate measured keys.

Both hosts render vertical arrays, LegendList collections with optional placeholder items and grids with optional spans. The [shared hook](../src/experimental/useViewport.ts) writes scroll offsets after React commits the corresponding extent. It supports a positive estimate, optional recycling, initial index, offset or end placement, aligned instant jumps, boolean anchoring and end following. Instant requests resolve at the host commit, before any later measurement corrections.

## Reproduce

Run from the package root with dependencies installed in the root and example. The browser test uses Chrome and Playwright. Set `PLAYWRIGHT_MODULE` to a Playwright ESM entry if it is installed elsewhere.

```sh
bun test __tests__/experimental
node example-web/tests/experimental-list.mjs
```

The [browser comparison](../example-web/tests/experimental-list.mjs) extracts the pinned source from Git, runs the same 10,000-row scenario on both versions and checks visible row identity, pixel alignment, offset, content length, recycling and a mounted-row bound. It also compares the minified and gzipped LegendList export for both platforms, with external packages excluded. With the same esbuild settings the web export measured 4,065 bytes gzipped versus 68,923 for the reference. The native JavaScript export measured 4,394 versus 65,422 bytes. Including the optional hook yielded 4,976 bytes on web and 5,301 on native. The test checks that the collection module is absent from both list-only bundles. The native controller is separate. The experimental export has a smaller API, so these numbers cannot predict the size at full parity. The comparison includes the existing FixedSizeItems and ExtraData fixtures with minimal CSS, along with updating an initially missing item, moving the anchor and applying a batch of edits through the collection. The engine tests compare 1,500 measurement changes with the reference prefix and grid stores, model fractional measurements and edits, and bound source reads for a million-row jump and mutation sequence.

## Native checks

An iOS 27.2 simulator comparison used a Release Hermes fixture with React Native 0.88.1 and the same Fabric controller for both lists. The fixture starts with 2,000 keyed rows of height 50, a draw distance of 100 and recycling enabled. The reference and experiment reached offsets 75,000 and 400 for indices 1,500 and 8. Prepending two rows and growing the preceding row by 60 kept row 8 at the top at offsets 500 and 560. Both followed an append at the end. With three columns and the first cell spanning two, both placed index 1,500 at offset 25,000.

Fixed-size rows alternated between 40 and 60 points, with a 900-point row at index 31. Initial centering with a 10-point offset, centering index 1,500, and aligning the oversized row to the end matched at offsets 658, 75,508 and 1,736.

The first scroll event below 300 points stalled JavaScript for 175 ms. A floating-point difference between the observed and calculated offsets led to a redundant scroll command that cancelled momentum. The host now ignores differences under 0.001 points. The controller lifetime tests also cover interrupted React renders, stale commands and missing acknowledgements.

After this change, five alternating flings on each implementation triggered preparation, landed and reported no cancellations. The experiment traveled 2,433–2,520 points and the reference traveled 2,390–2,485 points. The center strip of the viewport showed no significant exposed magenta background in 1,481 recorded frames. This checks coverage during the gesture and does not establish timing or performance parity.

The simulator build used executable SHA-256 `8590569c9fe99378476859e6106b1761ce19a374f63e5d05fea277c3813f57f6` and Hermes bundle SHA-256 `3848a72d68964c7cf0d1b3dd156763df3f5641a3ba4377898665c34edc7152f8`. The fixture included both implementations and the unmodified synchronous controller.

### Optional collection

A separate iOS 27.2 Release Hermes smoke test used the built data-source module and the experimental native list with the Fabric controller active. A 2,000-row collection started at item 1,500 with 50-point rows. Prepending two rows changed the offset from 75,000 to 75,100. Moving the anchored row ten places forward raised it to 75,600. A single batch removed the two prepended rows and appended one item, leaving the offset at 75,500 and the content length at 100,050. Updating the anchor label with `"preserve"` left it visible at the top at that same offset. This run checked behavior only.

## Scope

Animated requests, horizontal and RTL layouts, sticky headers, viewability and the remaining public API are outside this experiment. Android and macOS have not been exercised.
