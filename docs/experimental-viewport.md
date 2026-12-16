# Experimental viewport

The reference is `005fa3f192b7684fc5e377013b9134bccd7ddabc`, the synchronous implementation rebased onto sparse layout. The package entry points still use that implementation. The experiment lives under [src/experimental](../src/experimental) and shares only the sparse prefix geometry with the existing runtime.

## One update, one set of rows

[Viewport](../src/experimental/Viewport.ts) accepts committed inputs, a batch of measurements, an observed offset, an explicit target or a controller preparation. It chooses a clamped offset and assigns recycled slots to the union of the required ranges. A controller can prepare rows at a distant destination while the original viewport stays mounted. If its landing arrives before the scroll event, both ranges remain until the observed offset catches up. A dataset change invalidates old controller commands. Measurements belong to the frame that produced them.

The [web adapter](../src/experimental/LegendList.tsx) renders vertical keyed arrays, measures cells with ResizeObserver and writes scroll offsets after React commits the corresponding extent. It supports a positive estimate, explicit draw distance, optional recycling, numeric initial index, instant jumps, boolean anchoring and end following. Array replacements can scan the array to relocate measured keys. Instant requests resolve at the DOM commit, before any later measurement corrections.

## Reproduce

Run from the package root with dependencies installed in the root and example. The browser test uses Chrome and Playwright. Set `PLAYWRIGHT_MODULE` to a Playwright ESM entry if it is installed elsewhere.

```sh
bun test __tests__/experimental
node example-web/tests/experimental-list.mjs
```

The [browser comparison](../example-web/tests/experimental-list.mjs) extracts the pinned source from Git, runs the same 10,000-row scenario on both versions and checks visible row identity, pixel alignment, offset, content length, recycling and a mounted-row bound. It reports the experimental web entry size with external packages excluded. The engine tests include a million-row jump and a dense reference model for fractional measurements and edits.

Native controller wiring and timing remain unverified. The next comparison should exercise delayed Fabric mounts, cancellation and a missing landing event on a real host. Grids, data sources, animated requests, horizontal and RTL layouts, sticky headers, viewability and the remaining public API are outside this slice.
