# Experimental shared behavior tests

[SharedBehavior.test.tsx](../__tests__/experimental/SharedBehavior.test.tsx) runs one set of public behavior cases against the original list (`@/react-native`) and the independent list (`@/experimental/react-native`). The [shared harness](../__tests__/helpers/sharedListHarness.tsx) lists both implementations, mounts a list on the mocked native host, lays it out, sends scroll events and reads the rendered `Text`. Cases assert only public props, callbacks, ref methods and rendered output. They do not read internal state or mock list modules.

## Running

- `bun test __tests__/experimental/SharedBehavior.test.tsx` runs the cases on their own.
- `bun test --isolate __tests__/experimental/SharedBehavior.test.tsx` runs them in a fresh global environment, as isolated CI does.
- `bun test` includes the file through the default discovery, so no script change is needed.

A passing run prints only the summary. The harness suppresses react-test-renderer's deprecation notice during mount, and every case passes `recycleItems`, so neither list warns. A failure names the implementation (`original list > …` or `independent list > …`) and the behavior.

## Counts

At the commit that adds this file, on Big with Bun 1.3.14:

| Run | Result |
| --- | --- |
| `bun test __tests__/experimental/SharedBehavior.test.tsx` | 30 pass, 0 fail, 56 `expect()` calls |
| `bun test --isolate` on the shared file and the two source tests it ports | 35 pass, 0 fail |

The 30 tests are 15 cases on each implementation. No case is skipped, marked `todo` or given implementation-specific expectations.

## Cases

| Case | Behavior | Source |
| --- | --- | --- |
| Viewport rows | Renders the first viewport of a 200-row list and not the far end | New |
| Scrolled rows | Renders rows 100 to 107 after a scroll to 5000 | New |
| Header, footer, empty | Renders all three. Rows replace the empty component when data arrives | New |
| Separators | `ItemSeparatorComponent` gets `leadingItem` and is omitted after the last row | New |
| Data changes | Appended rows appear. Replaced row contents render and old contents leave | New |
| `extraData` | Rows rerender when `extraData` changes | New |
| Key extraction | `keyExtractor` runs once per row on initial load with mixed fixed sizes | [keyExtractorCalls](../__tests__/components/LegendList.keyExtractorCalls.test.tsx) |
| `onEndReached` | Fires once when a scroll crosses the threshold, and not again nearby | New |
| Edge loops, end and start | A callback that rerenders with a new data array and no new rows fires once | [edgeLoop](../__tests__/components/LegendList.edgeLoop.test.tsx) |
| Viewability | `onViewableItemsChanged` reports the eight visible rows | New |
| `scrollToIndex` | Writes the row offset to the host | New |
| `initialScrollIndex` | Lands at the row offset, through `contentOffset` or a host write, and renders the row | New |
| Horizontal | Sets the host to horizontal, renders the first rows and follows an x scroll | New |
| `onScroll` | Forwards host scroll events | New |

The two ported cases keep the original assertions. The edge loop case drops the `loading` state variant, which exercises the same path as the counter variant, and lays out through the default host instead of a custom one.

## Harness notes

- The mocked React Native `ScrollView` drops refs. `scrollToIndex` and `initialScrollIndex` therefore render through `createRecordingScrollHost`, a `renderScrollComponent` host that records `scrollTo` calls. The original list also requires `getScrollableNode` on that handle. Other cases use each list's default host.
- The host is found as the deepest host element with both `onScroll` and `onLayout`. That is `AnimatedScrollView` in the original and `ScrollView` in the independent list.
- Rows use `getFixedItemSize` and `drawDistance={0}` unless a case needs otherwise, so expected rows follow from 50 px rows in a 320 × 400 viewport.

## Discrepancies

None open. Every case passed on both implementations on its first complete run. One early failure was a harness fault, not a list difference: both lists' `scrollToIndex` wrote nothing because the mocked `ScrollView` drops refs.

## Applicability of `__tests__/components`

The audit counted 83 files: `*.test.ts`, `*.test.tsx`, `*.cases.ts` and `*.cases.tsx`. A file counts as internal if it mocks a module, reads list state (`useStateContext`, `peek$`, `set$`, mock state or context), imports from `src/core`, `src/state`, `src/hooks` or `src/utils`, or tests an original-only component (`Container*`, `PositionView`, `ScrollAdjust`, `ListComponent*`, `SnapWrapper`, `AnchoredEndSpace`).

| Class | Files | Treatment |
| --- | --- | --- |
| Internal by the rule above | 65 | Excluded. They test the original's modules, state or scheduling, which the independent list does not have. Behaviors they protect can be restated as public cases in later passes |
| Ported | 2 | `keyExtractorCalls`, `edgeLoop` |
| Spawn wrappers for `.cases` files | 7 | `measurementOwnership`, `scrollbarMeasurements`, `viewabilityInteraction`, `viewabilitySubscriptions`, `viewabilityTiming`, `viewabilityWindow` and `ChatEndFollow.fixture` only run a `.cases` file in a child process. Their cases files are internal, or an app fixture |
| Web only | 5 | `fixedSizeSeek.web`, `sharedScroll.web`, `showImmediately.web`, `webScrollUtils`, `observeScrollLayout`. The harness drives the native host only |
| Original components | 2 | `Containers.grid.native`, `ListComponent` |
| Package build | 1 | `package.cases` belongs to the parent's CI and packaging work |
| Not yet ported | 1 | `viewabilityDataReplace` uses only public props and is the next candidate |

The rule is a text search, so it is conservative. Some internal files, for example `reachedEdges.integration`, `dataVersion`, `numColumnsReset`, `hiddenRows` and `imperativeScroll`, describe public behavior but drive it through internal mocks. Restating those is the main source of further coverage.

## Exclusions and gaps

- Web. The independent web list has its own [web tests](../__tests__/experimental/LegendList.web.test.tsx). A DOM host variant of this harness would let the web-only files above join.
- App fixtures, performance contracts, CI scripts, real platforms and combined runs belong to the parent task.
- Not covered yet: `numColumns`, sticky headers, `maintainVisibleContentPosition`, `maintainScrollAtEnd`, `onStartReached` after a scroll, `scrollToEnd`, `scrollToOffset`, `scrollToItem`, dynamic row measurement, `ListEmptyComponent` with headers in horizontal lists, and `dataSource` input.
