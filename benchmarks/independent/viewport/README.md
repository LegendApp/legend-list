# Viewport architecture experiment

This experiment compares a subset of Legend List with the current web Viewport. It does not change the list entry points. From the package root run `node benchmarks/independent/viewport/run.mjs --verify` to check the traces in Chrome, or omit `--verify` for timings on an idle machine. Install the root and example dependencies first. Set `PLAYWRIGHT_MODULE` to the absolute path of the installed Playwright entry if needed. Both React packages come from the example.

The control uses the actual Viewport with getFixedItemSize on scroll and measured rows on resize. All variants use the same small memoized React DOM row, keyed by index. The renderer deliberately excludes Legend List's host, slot recycling, event delivery and browser observers. The timings cannot establish app performance, paint or native behavior.

## What changes

- Rebuild starts with v4 sparse Geometry. Every range change rebuilds row descriptions. An unbatched resize commits once per row.
- Transaction updates all measurements before resolving the destination and publishing. V4 already batches measurements from one delivery. The unbatched version measures the cost of losing that behavior.
- Incremental keeps descriptions inside the intersection of the old and new ranges. It still copies references into a new array so earlier snapshots cannot change.
- Combined enables transaction and incremental together.
- Uniform replaces sparse Geometry with arithmetic for a guaranteed constant size. UniformIncremental adds reuse. Never infer this contract from estimatedItemSize or by sampling getFixedItemSize.
- Reserved combines transaction and incremental with a 400 px safety margin inside a larger mounted window. FixedReserved uses the same policy with uniform geometry.

All candidates are single-column vertical lists with stable index identity. They lack structural edits, sticky and pinned rows, adaptive estimates, native scroll acknowledgments, accessibility behavior, animations and the full public API. Engine sizes count minified standalone IIFEs, including instrumentation. The V4 module exports more functionality. The difference is not projected package savings.

## Interpretation

Scroll covers 600 observations with one reversal in a 10,000-row list, 50 px per row, 600 px viewport. Each run starts with a jump. Core measures the update loop. React includes synchronous rendering when the row array changes and checks the final DOM after timing. Both exclude setup. Volume counts row entries across changed arrays. Built counts descriptions created by the prototype.

Resize measures 300 deliveries of six row sizes at a time. All implementations must end at the same scroll position. Separate verification checks visible coverage throughout scrolling and jumps. The variable prototypes also check a clipped anchor, temporary clamping, header changes, following the end, user takeover and 200 changes against a prefix-sum oracle.

The runner reports milliseconds as medians of seven samples after two warmups, then reverses variant order. Treat differences near clock resolution or improvements that reverse with order as inconclusive.

## Reference run

Chrome 158, v4 at 243b5aa5b. Each pair gives the forward and reverse order medians in milliseconds for the entire trace. Counts come from a separate verification pass that also instruments v4's describe method.

| Variant | New descriptions | Changed arrays | React (ms) | Resize (ms) | Engine gzip bytes |
| --- | ---: | ---: | ---: | ---: | ---: |
| v4 | 169 | 46 | 0.8 / 0.6 | 0.9 / 0.9 | 14953 |
| Rebuild | 9970 | 289 | 2.0 / 1.8 | 1.4 / 1.3 | 7194 |
| Transaction | 9970 | 289 | 2.0 / 1.8 | 0.4 / 0.3 | 7186 |
| Incremental | 178 | 289 | 1.8 / 1.7 | 1.4 / 1.3 | 7243 |
| Combined | 178 | 289 | 1.8 / 1.6 | 0.4 / 0.3 | 7237 |
| Uniform | 9970 | 289 | 1.8 / 1.5 | — | 919 |
| UniformIncremental | 178 | 289 | 1.8 / 1.6 | — | 972 |
| Reserved | 169 | 46 | 0.6 / 0.6 | 0.3 / 0.3 | 7297 |
| FixedReserved | 169 | 46 | 0.6 / 0.5 | — | 1028 |

Reusing row objects alone leaves most of the React work intact. Retaining the window between observations matches v4's work counts. The resize result warrants profiling v4's work per delivery. Both v4 and Reserved already perform 300 writes, so batching alone cannot explain that difference. A constant-size contract eliminates most geometry code but also eliminates dynamic resizing.

## Sticky headers

Run `bun benchmarks/independent/viewport/sticky.ts` for a separate web Viewport model check. The trace exercises the current Viewport with fixed rows, sorted headers and a requested 400 px margin. The trace includes five extra jumps. Every observation checks the active header, row and slot uniqueness, and coverage.

In the original experiment at 243b5aa5b, with a header every 20 rows, v4 changed frames 173 times with 31 rows at peak. Reuse alone reduced changes to 149. Adding 50 px on each side gave 77 changes and 33 peak rows. Adding 100 px gave 54 and 35. At the same 100 px extra, v4 still changed frames 173 times. Increasing the reserve to 133⅓ px gave 52 changes with 36 peak rows. The 100 px case also passed with headers every 5 and 100 rows (62 and 52 changes respectively).

The integrated web implementation uses the same reserve and directional margin as ordinary vertical lists. With headers every 5, 20 and 100 rows, it changed frames 62, 53 and 51 times respectively, with 34, 36 and 36 rows at peak. These counts measure model work. They do not measure paint or native performance.

## Integrated resize changes

Against 93635c5d5 in Chrome 158, each sample summed the timed portions of 30 calls to the v4 batch fixture (9,000 deliveries). With the original first, medians were 19.7 ms original and 17.4 ms updated. Reversing order gave 16.7 ms updated and 19.2 ms original. Both produced 300 changed frames per call and finished at offset 10026. Ordinary scrolling still produced 46 changes. The isolated web Viewport went from 14,953 to 15,018 gzip bytes.

In a separate instrumented call including setup, Geometry.at calls fell from 2,112 to 1,209 and releaseRows calls from 302 to 2. Once the opening estimate is settled, the batch can skip the old visible range. When every mounted web row retains its slot, only the positions need updating.
