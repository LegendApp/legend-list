# Sparse layout 63 baseline

The [architecture review](sparse-layout-architecture.md) uses runtime `e9ab0aff` and compares it with `main` at `8ac8fd1a`. The [transition tests](../__tests__/components/LegendList.datasetTransitions.native.test.tsx) and the [dwell tests](../__tests__/components/LegendList.viewabilityDwell.test.tsx) are in `d1993fd2`. The earlier refill experiment is set aside. It fixed some cases but broke the measured index control.

## Reproduce the failures

Use the transition file from `d1993fd2` for the historical comparison below. The current suite runs all of these assertions as ordinary tests without an environment switch.

```sh
LIST_STRICT_TRANSITIONS=1 bun test ./__tests__/components/LegendList.datasetTransitions.native.test.tsx
bun test ./__tests__/components/LegendList.viewabilityDwell.test.tsx
```

Strict mode runs ordinary assertions. For comparison, copy the transition file to the same path on main and omit the single `prepareScroll` spy because that export is absent there. Use the same dependencies. These are mounted component tests with a simulated iOS surface, a fake clock and, for scroll commands, the native implementation with a simulated echo.

| Strict transition cases | Pass | Fail |
| --- | ---: | ---: |
| main | 19 | 1 |
| sparse layout 63 | 8 | 12 |
| sparse layout 63 with the set-aside experiment | 13 | 7 |

The default suite on Bun 1.3.14 reported 5,198 passing, 7 skipped and 0 unexpected failures. That includes 12 cases registered with `it.failing`. Bun flags an unexpected pass but accepts any thrown error. Strict mode exposed the assertion and observed value for each failure.

| First failing observation on sparse layout 63 | Cases | Expected | Observed | On main |
| --- | ---: | --- | --- | --- |
| Fill a measured empty list or change its dataKey, 30 fixed rows, either showImmediately setting | 4 | Height 1,500 | 2,200 | Pass |
| Clear and refill the same array with dataVersion 0 → 1 → 2, initial index 8 | 2 | Scroll 400 | 0 | Fails only with showImmediately off |
| Fill before viewport measurement, initial index 8 with sticky rows 0 and 4 | 1 | Scroll 400 | 500 | Pass |
| Estimated fill, then append before the first measurement, then measure | 1 | Opacity 1 → 1 → 1 | 0 → 0 → 1 | Pass |
| Refill after measuring 80, inspect row 1 in the child layout effect | 2 | Position 80 | 50 with both key policies. The implicit key also retains 80 as a confirmed size | Pass |
| First row measures 125 during the refill commit in a 150-point viewport | 1 | Buffered range 0–1 | 0–3 despite position 125 | Pass |
| Subscribe to total size before filling a list under Suspense | 1 | One notification of 1,500 | 2,800 then 2,750 before hiding | Pass |

Eleven failing scenarios distinguish these two revisions. Several can share one cause. An early failure leaves later assertions untested, especially Suspense reveal and sticky callbacks. A stale intermediate extent can be observable even if the final extent eventually settles.

**Controls worth protecting.** Direct mount and immutable refill pass with both visibility settings. Sticky delivery passes with either viewport order when there is no initial target. The initial target works after viewport measurement. With recycling, a measured 200-point row at index 7 amid 50-point rows puts index 10 at 650 after clearing and refilling. The experiment reported position 500. It also changed the append opacity sequence to 1 → 0 → 1. Dwell tests separately require a fresh minimum view time after emptying, even when the same keys return.

## iOS check

The built native entry from `e9ab0aff` ran in an Expo 54 debug app on an iPhone Air simulator, iOS 26.5, React Native 0.81.5, Fabric and Hermes. Four recycling lists used 150-point viewports, string keys, fixed 50-point rows and default visibility. Sample `getState()` every 1.2 seconds, change the data after the first two samples, then sample twice without changes.

- Start empty and fill with 30 rows, or start full and replace all keys plus dataKey. Both finish at contentLength 2,200. Direct mount starts at 1,500.
- Start at index 8 with estimatedItemSize 50, clear and restore 30 rows with a version bump at each change. In-place mutation finishes at scroll 0. Swapping array references finishes at 400. Both report positionAtIndex(8) of 400 and contentLength 1,500.

This separates a replay failure from a bad position calculation. Other scenarios above have component evidence only. Android, legacy native rendering and macOS were outside this run.

## Size and work

Count physical lines in tracked source at each revision, including types and blank lines. Build both with `bun run build` and the same installed dependencies. For each ESM entry, measure bytes on disk, then the UTF-8 output of esbuild 0.27.2 `transformSync` with minification, ESM and target es2020, then gzip that output at level 9.

| Metric | main | Sparse layout 63 | Change |
| --- | ---: | ---: | ---: |
| src lines | 21,041 | 25,312 | +4,271 |
| src/core lines | 8,637 | 12,350 | +3,713 |
| react-native.mjs bytes | 407,790 | 546,037 | +138,247 |
| Native minified bytes | 169,557 | 230,860 | +61,303 |
| Native minified gzip bytes | 53,761 | 73,299 | +19,538 |
| react.mjs bytes | 436,470 | 540,639 | +104,169 |
| Web minified bytes | 180,997 | 226,184 | +45,187 |
| Web minified gzip bytes | 58,366 | 72,254 | +13,888 |

These figures measure library text. Consumer tree shaking, Metro and Hermes can change application size.

For the work comparison, bundle each built web entry with the same production React DOM and use createRoot on a fresh headless Chromium 153.0.8010.12 page. Use a 360 × 400 flex column at the top of a marginless body, 10,000 string rows, recycling, fixed and estimated size 50 and drawDistance 250. Count renderItem, keyExtractor and getFixedItemSize calls. Jump without animation via scrollToOffset to rows 1000, 7000, 200, 9000 and 0. On each animation frame check both the row's DOM top within half a pixel of zero and the model offset at index × 50. Await completion and two more frames before the next jump. Sample initial counts two frames after the first correct frame.

| Calls | main at mount | Sparse at mount | main through five jumps | Sparse through five jumps |
| --- | ---: | ---: | ---: | ---: |
| renderItem | 10 | 10 | 98 | 98 |
| keyExtractor | 20,042 | 12 | 20,241 | 89 |
| getFixedItemSize | 10,030 | 51 | 10,118 | 252 |

Both landed all five jumps and ended at extent 500,000. First correct frame was 22.5 ms on main and 13.2 ms on sparse. Jump times ranged from 17.0–18.2 ms and 16.7–17.5 ms respectively. One ordered pair under shared load supports a work-count comparison only. Repeat with alternating order and identical machine conditions for timing decisions. This workload supplies an accurate estimate at mount and cannot detect the refill failures above.

## After dataset preparation and measurement changes

All 12 former expected failures pass as ordinary assertions. On the same iOS Fabric simulator, both fill and replacement reported 1,500 points. Both in-place and immutable refills landed on row 8 at offset 400. The measured-key control still lands at 650 in the component suite and Chromium.

The web workload above ran in alternating order against `8d26b836`, with eight mounts and 40 jumps per build. Through five jumps, both builds used 98 renders, 89 key lookups and 252–260 fixed-size calls. Median time to the first correct frame went from 11.95 to 12.20 ms on mount and from 17.0 to 17.1 ms on jumps. The ranges overlapped.

To isolate replacements, alternate the original array with a prebuilt copy whose keys have a different prefix. Change dataKey each time. After eight warmups and two frames, count 80 synchronous React DOM updates per run. Four runs per build gave the same counts per update.

| Calls per replacement | Before | After |
| --- | ---: | ---: |
| renderItem | 10 | 10 |
| keyExtractor | 10,090 | 12 |
| getFixedItemSize | 10 | 51 |

The replacement samples incoming sizes before choosing the range. That costs extra fixed-size calls and avoids searching all 10,000 rows for old keys. The median of the four per-run means went from 0.384 to 0.367 ms with a constant size callback. Costs can differ with expensive application callbacks. These timings cover production Chromium only.

Using the same [bundle measurement](../benchmarks/bundle-size.mjs), full entries shrank by 115 bytes on native and 140 bytes on web after minification and gzip.
