# Experimental viewport

The reference is `005fa3f192b7684fc5e377013b9134bccd7ddabc`, the synchronous implementation rebased onto sparse layout. The package entry points still use that implementation. The experiment lives under [src/experimental](../src/experimental) and shares the sparse prefix and grid geometry with the existing runtime.

## One update, one set of rows

[Viewport](../src/experimental/Viewport.ts) accepts committed inputs, a batch of measurements, an observed offset, an explicit target or a controller preparation. It chooses a clamped offset and assigns recycled slots to the union of the required ranges. A controller can prepare rows at a distant destination while the original viewport stays mounted. If its landing arrives before the scroll event, both ranges remain until the observed offset catches up. A dataset change invalidates old controller commands. Measurements belong to the frame that produced them.

The [web adapter](../src/experimental/LegendList.tsx) measures cells with ResizeObserver. The [React Native adapter](../src/experimental/LegendList.native.tsx) batches View measurements and hosts the optional synchronous controller beside its ScrollView so the native tag lookup can resolve the scroll view. Single-column preparations expire after 500 ms without a refresh. Grids use ordinary scroll events.

Both hosts render vertical keyed arrays and grids with optional spans. The [shared hook](../src/experimental/useViewport.ts) writes scroll offsets after React commits the corresponding extent. It supports a positive estimate, explicit draw distance, optional recycling, numeric initial index, instant jumps, boolean anchoring and end following. Array replacements can scan the array to relocate measured keys. Instant requests resolve at the host commit, before any later measurement corrections.

## Reproduce

Run from the package root with dependencies installed in the root and example. The browser test uses Chrome and Playwright. Set `PLAYWRIGHT_MODULE` to a Playwright ESM entry if it is installed elsewhere.

```sh
bun test __tests__/experimental
node example-web/tests/experimental-list.mjs
```

The [browser comparison](../example-web/tests/experimental-list.mjs) extracts the pinned source from Git, runs the same 10,000-row scenario on both versions and checks visible row identity, pixel alignment, offset, content length, recycling and a mounted-row bound. It also compares the minified and gzipped LegendList export for both platforms, with external packages excluded. The experimental export has a smaller API, so the difference measures the headroom for adding features. The engine tests include a million-row jump and a dense reference model for fractional measurements and edits.

## Native checks

An iOS 27.2 simulator comparison used a Release Hermes fixture with React Native 0.88.1 and the same Fabric controller for both lists. The fixture starts with 2,000 keyed rows of height 50, a draw distance of 100 and recycling enabled. The reference and experiment reached offsets 75,000 and 400 for indices 1,500 and 8. Prepending two rows and growing the preceding row by 60 kept row 8 at the top at offsets 500 and 560. Both followed an append at the end. With three columns and the first cell spanning two, both placed index 1,500 at offset 25,000.

A 175 ms JavaScript stall during a fling triggered preparation and landing callbacks. One short coast on the experiment did not repeat on two fresh mounts. This does not establish motion or performance parity. The controller lifetime test covers interrupted React renders, stale commands and missing acknowledgements.

Data sources, animated requests, horizontal and RTL layouts, sticky headers, viewability and the remaining public API are outside this experiment. Android and macOS have not been exercised.
