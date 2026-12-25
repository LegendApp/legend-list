# Migrating from Legend List v3.10 to v4

Keep your existing arrays, children and wrappers built with `LegendListProps<T>`
or `Omit`. The main change is when the list learns row sizes. It can find an
item by key before it knows the item's size. It can also align a visible item
while the total content size is still an estimate.

## Check these call sites first

| If your app uses | What to check in v4 |
| --- | --- |
| `@legendapp/list/keyboard-legacy` | Replace `KeyboardAvoidingLegendList` with `KeyboardAwareLegendList` from `@legendapp/list/keyboard`. Use `react-native-keyboard-controller` 1.21.7 or newer. Recheck inset handling, especially if you passed the legacy `safeAreaInsetBottom` prop. |
| `getState().sizeAtIndex(index)` | Handle `undefined` before doing arithmetic. Zero is a valid known size. |
| Saved scroll offsets | Save a stable item key and its offset within the viewport when the same item should stay in view across layout changes. |
| `getState().listen(...)` | Remove subscriptions to `lastPositionUpdate`, `numContainers` and `numContainersPooled`. To track a row's position, use `getState().listenToPosition(key, callback)`. `lastItemKeys` is still supported. |
| `useRecyclingEffect` | It now runs on mount. Pass `[]` for mount and recycling, or list any extra dependencies. Omitting the array runs the effect after every render. |
| `waitForInteraction: true` | Expect initial viewability callbacks to wait for interaction. Call `ref.current?.recordInteraction?.()` to count an interaction explicitly. |

The React Native ref types now use `React.ComponentRef`. If you typed a scroll
view ref using an internal React Native class, use
`React.ComponentRef<typeof ScrollView>` for the instance.

## Sparse state queries

`getState()` exposes the current layout. Read it again after a data or layout
change. For example, `indexByKey(id)` can return `9999` while `sizeAtIndex(9999)`
still returns `undefined`.

| Query | Result and cost |
| --- | --- |
| `indexByKey(key)` | Finds an existing key even outside the rendered range. Returns `undefined` when missing. A cache miss can scan the entire array or source. Supply `getIndex` on large data sources for fast reverse lookup. |
| `positionByKey(key)` | Uses the same lookup, then returns the current layout position. A missing key returns `undefined`. |
| `positionAtIndex(index)` | Returns the current position for an in-range index. Both position queries include estimates for unresolved rows. |
| `sizeAtIndex(index)` | Returns the known fixed or measured size, or `undefined` until it is known. Querying it does not invoke `getFixedItemSize`. |
| `sizes` | A map of known sizes by key. Reading it for the first time builds a key index over known sizes. Prefer `sizeAtIndex` for one row. |
| `data` | The supplied array in array mode, or `[]` with a data source. Read source items through the source handle. |

`scrollToKey` looks up the key on the next list commit. If it is missing then,
the promise resolves without scrolling. If a row will arrive on a later page,
request the jump after that page has been added. Awaiting the promise alone
does not tell you whether the key existed.

## Approximate distant layout

v4 calls `getFixedItemSize` on demand. Keep sizing, key and item-type callbacks
pure. Do not rely on a call for every item or on a particular call order.

- **Initial position.** With fixed sizes, an array list can sample up to 20
  leading items and prepare the window around `initialScrollIndex` or
  `initialScrollAtEnd`. It can skip most of the intervening rows. Zero-height
  rows do not fill a viewport, so a long run of them can still require a full scan.
- **Imperative index jumps.** For arrays with `getFixedItemSize`,
  `scrollToIndex` resolves the fixed sizes through the target. The first distant
  jump can call your sizing function for every unresolved item up to that
  index. This includes SectionList index navigation. A row whose callback
  returns `undefined` still needs measurement. Data-source jumps prepare the
  destination without resolving all earlier fixed sizes.
- **End jumps.** `scrollToEnd` and end following account for the tallest cell in
  the last row, trailing padding and the footer. A positive `viewOffset` stops
  that far short of the end. The destination can move as rows measure.

Choose a representative `estimatedItemSize`. For uniform fixed rows, use the
actual size. Unknown rows generally share a list-wide estimate. The list can
refine it from samples. `getAverageItemSizes()` reports measured averages by
type. A data source can use these as local hints when filling rows, but they
do not determine every unknown row's size.

As more sizes become known, `contentLength`, the scroll indicator, offsets in
`onScroll` and positions used for snapping can change. Pass a new
`snapToIndices` array when its contents or order change.

## Index keys

Give editable arrays a stable, unique `keyExtractor`. Without one, measurements
stay with the index, as in v3. Appending retains existing measurements, but
inserting, removing or reordering items can leave a moved item with another
item's size until it measures again.

## Recycling

As in v3, `recycleItems` defaults to `false`. When enabled, the list can keep a
component mounted offscreen and reuse it for a different key. Use viewability
callbacks to track when rows enter and leave the viewport.

- `useRecyclingState` resets row-local state when the key changes. In v4 a
  setter captured for an earlier assignment cannot update the next item.
- A prepend can call `renderItem` again for retained rows that read their index.
  Keep the renderer pure and use the key for persistent item state.

### Migrating useRecyclingEffect

v3 skipped the initial mount and could rerun the effect when the item, index
or callback changed. In v4 the hook follows React's `useEffect` rules inside a
row, with the row key as an extra dependency. Cleanup runs before the next
setup and on unmount.

| Call | When setup runs |
| --- | --- |
| `useRecyclingEffect(effect)` | After every committed render of the row |
| `useRecyclingEffect(effect, [])` | On mount and when the row receives a different key |
| `useRecyclingEffect(effect, [roomId])` | On mount, on a key change, and when `roomId` changes |

Include any values the effect needs to track within the same key. For
example, if a subscription depends on a message's channel, pass the channel
as a dependency. React will clean up the old subscription even if the row
stays mounted.

```tsx
useRecyclingEffect(() => subscribeToChannel(channelId), [channelId]);
```

Here `subscribeToChannel` returns an unsubscribe function. If you only want
to reset a control on recycling, check `prevIndex` explicitly. It can be zero.
Only a key change supplies the previous index and item, taken from the last
committed render. An unloaded previous item can still be `undefined`.

```tsx
useRecyclingEffect(({ prevIndex }) => {
    if (prevIndex !== undefined) swipeable.current?.close();
}, []);
```

## End following

v3.10 already supports choosing which row to anchor. By default, lists with
both `alignItemsAtEnd` and `maintainScrollAtEnd` anchor from the end. Other
lists anchor from the start. Set `maintainVisibleContentPosition` to
`{ data: true, anchor: "start" }` or `{ data: true, anchor: "end" }` to choose
which visible row to preserve across edits and size changes. Set `{ size: false }`
to disable size corrections, including those for a resizing header. A distant
jump can land outside the previous render window, leaving no row to anchor.

Programmatic scroll requests cancel end following, including queued requests.
A native drag or an upward user scroll on web also cancels it. As in v3,
native wheel, keyboard or accessibility input that sends no drag-begin event
may have trouble leaving the end while content streams continuously.

## Other behavior corrections

- Viewability hooks replay the current value after subscription. Amount hooks
  use the list's default configuration. As in v3.10, `minimumViewTime` requires
  uninterrupted eligibility for each key and configuration. If a resize takes
  an item below `itemVisiblePercentThreshold: 60` before it reaches
  `minimumViewTime: 120`, it must qualify again for the full 120 ms.
- Invalid `numColumns` values fall back to 1. Negative or non-finite estimates
  fall back to 100. Invalid fixed sizes and scroll-axis measurements become
  zero. Development builds warn about invalid input. Valid zero and fractional
  fixed sizes are supported.

## Optional data sources

Use a [data source](data-source.md) when your app owns indexed storage or
loads rows on demand. Import `createDataSource` or `useDataSource` alongside
`LegendList` from `@legendapp/list/react-native` or `@legendapp/list/react`.
Pass the handle as `dataSource` and provide `getKey` on the source. An unloaded
`item` can be `undefined` in `renderItem`. For wrappers use
`LegendListDataSourceProps<T>` or Reanimated's `AnimatedLegendListDataSourceProps<T>`.

The [native synchronous scroll adapter](../README.md#synchronous-scroll-experimental)
is optional. If you enable it, match the List release's adapter version and
rebuild the native app.
