# Public list behavior tests

[SharedBehavior.test.tsx](../__tests__/components/SharedBehavior.test.tsx) exercises the native list through the public package import. The browser comparison uses a pinned reference from Git.

See [automated rewrite checks](experimental-checks.md) for the full suite, browser checks and iOS Release app.

## Running

- `bun test __tests__/components/SharedBehavior.test.tsx` runs the cases on their own.
- `bun test --isolate __tests__/components/SharedBehavior.test.tsx` runs them in a fresh global environment, as isolated CI does.
- `bun test` includes the file through the default discovery, so no script change is needed.

The harness mounts recycling lists through the public React Native entrypoint.

## Coverage

The [viewability replacement suite](../__tests__/components/LegendList.viewabilityDataReplace.test.tsx) also checks data replacement on native.

## Cases

| Case | Behavior | Source |
| --- | --- | --- |
| Viewport rows | Renders the first viewport of a 200-row list and not the far end | New |
| iOS fling without the adapter | Once a fast swipe slows, both lists cover 600–800 pt beyond an 800 pt viewport with 250 pt draw distance | [Fling buffer](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/__tests__/core/flingBuffer.test.ts) |
| Adaptive rendering | With a 400 pt viewport and zero velocity, the first scroll of 800 pt keeps the default mode and 801 pt requests light rendering. | New |
| Scroll velocity | The first movement after mount or idle reports zero. Irregular intervals give the same weighted velocity during acceleration and deceleration. Reversing direction drops earlier movement. Idle time clears the reading. | [Scroll velocity](../__tests__/utils/getScrollVelocity.test.ts) |
| Scrolled rows | Renders rows 100 to 107 after a scroll to 5000 | New |
| Header, footer, empty | Renders all three. Rows replace the empty component when data arrives | New |
| Separators | `ItemSeparatorComponent` gets `leadingItem` and is omitted after the last row | New |
| Data changes | Appended rows appear. Replaced row contents render and old contents leave | New |
| Same-size source edit | Changing a row from text to photo keeps its key and height and gives `renderItem` the new type | New |
| `extraData` | Rows rerender when `extraData` changes | New |
| Tail keys, arrays and sources | `lastItemKeys` follows data changes, column changes and source batches. Scrolling and edits after unsubscribe produce no events. | New |
| Key extraction | `keyExtractor` runs once per row on initial load with mixed fixed sizes | [keyExtractorCalls](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/__tests__/components/LegendList.keyExtractorCalls.test.tsx) |
| `onEndReached` | Fires once when a scroll crosses the threshold, and not again nearby | New |
| Edge loops, end and start | A callback that rerenders with a new data array and no new rows fires once | [edgeLoop](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/__tests__/components/LegendList.edgeLoop.test.tsx) |
| Viewability | `onViewableItemsChanged` reports the eight visible rows | New |
| `scrollToIndex` | Writes the row offset to the host | New |
| `initialScrollIndex` | Lands at the row offset, through `contentOffset` or a host write, and renders the row | New |
| Horizontal | Sets the host to horizontal, renders the first rows and follows an x scroll | New |
| `onScroll` | Forwards host scroll events | New |

The two ported cases keep the original assertions. The edge loop case drops the `loading` state variant, which exercises the same path as the counter variant, and lays out through the default host instead of a custom one.

## Harness notes

- The mocked React Native `ScrollView` drops refs. `scrollToIndex` and `initialScrollIndex` therefore render through `createRecordingScrollHost`, a `renderScrollComponent` host that records `scrollTo` calls. The original list also requires `getScrollableNode` on that handle. Other cases use each list's default host.
- The host is found as the deepest host element with both `onScroll` and `onLayout`. The native host is `ScrollView`.
- Rows use `getFixedItemSize` and `drawDistance={0}` unless a case needs otherwise, so expected rows follow from 50 px rows in a 320 × 400 viewport.

## Scope

Add cases here when the behavior can be checked with public props, callbacks, refs and rendered output.
