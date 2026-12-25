# Mutation-aware data sources

Pass an array as `data={items}` with a list `keyExtractor`. Use `dataSource` when your app already owns the rows and can report which ranges changed. The list reads your storage on demand without copying or modifying it.

## Storage you already own

```tsx
import { LegendList, useDataSource } from "@legendapp/list/react-native";

function Document({ store }: { store: BlockStore }) {
    const blocks = useDataSource({
        getLength: () => store.blockCount,
        getItem: index => store.blockAt(index),
        getKey: index => store.idAt(index),
        getIndex: id => store.indexOf(id),
    });

    return (
        <LegendList
            dataSource={blocks}
            estimatedItemSize={56}
            renderItem={({ item }) => item === undefined ? <Placeholder /> : <BlockRow block={item} />}
        />
    );
}
```

The hook captures the callbacks once. Use a stable store and remount the component when switching documents. For a shared model, construct a single handle with `createDataSource` outside React and pass it to each list. Both functions take the same options and return `DataSource<T>`.

- `getLength()` includes unloaded rows.
- `getItem(index)` can return `undefined` until a row loads.
- `getKey(index)` must return a stable unique string even for an unloaded row. Omit the list’s `keyExtractor` in source mode.
- `getIndex(key)` is optional. Provide it for efficient `scrollToKey` and pinned keys. Without it, a lookup can scan every key.

## Reusing measurements on remount

Both arrays and data sources can reuse up to 1,000 measured sizes as estimates when a single-column list without an item separator remounts. The list measures visible rows again. This helps when returning to a view with the same layout.

Keep the same data source handle and a stable `renderItem` across mounts to allow reuse. The source revision and layout inputs, including the available width for a vertical list, must still match. Report changes even while the list is unmounted. The list can then reject stale estimates without loading offscreen rows.

## Report changes

Change the store first. Then notify the source using row indexes and counts. Counts default to one.

```ts
store.insertBlocks(index, parsed);
blocks.insert(index, parsed.length);

store.editBlock(index, text);
blocks.update(index);
```

| Call | Meaning |
| --- | --- |
| `insert(index, count)` | New rows start at this index. Use zero to prepend or the previous length to append. |
| `remove(index, count)` | Rows starting at this old index were removed. |
| `move(from, to, count)` | Move a retained range. Compute the destination after removing the range. |
| `update(index, count)` | Refresh the same keys and invalidate their measured sizes. Pass `"preserve"` as a third argument when sizes stay the same. |
| `reset()` | Reconcile the whole store when the changes are unknown. |

When keys change, report a removal and insertion. Group related notifications in a synchronous batch so all views receive one revision. Indexes follow each preceding change, even when your store has already committed the whole transaction.

```ts
store.replaceBlocks(index, removedCount, parsed);
blocks.batch(() => {
    blocks.remove(index, removedCount);
    blocks.insert(index, parsed.length);
});
```

Nested batches publish once at the outer boundary. An invalid range or a final length that disagrees with storage causes a reset and a `RangeError`. The source cannot verify that your keys or row contents match a notification. A thrown callback does not roll back storage edits.

## Migrating earlier previews

For a collection created with an initial array, use the list’s `data` prop or keep the array in your own store and supply the three required reads. For an indexed source, replace `applyChanges` with the methods above. Import `createDataSource`, `useDataSource`, `DataSource<T>` (also named `LegendListDataSource<T>`) and `DataSourceOptions<T>` alongside `LegendList` from `@legendapp/list/react` or `@legendapp/list/react-native`. The web, native, Animated, Reanimated and keyboard components infer the item type from the same handle. If specifying the row type explicitly, use `<LegendList<Block> ... />`.

## Performance characteristics

- For ordinary single-column scrolling, the list reads visible, buffered and pinned items on demand. A distant index jump can prepare its destination without reading all preceding items. A key lookup without `getIndex` can still scan the entire source.
- The list tracks known measurements by index. Structural edits can require relocating those measurements. The more rows you have measured, the more work this can take. The cost of editing your storage is separate.
- Regular grids derive rows and columns from the index. With variable spans (`overrideItemLayout`), the list can read every item to work out which items share a row. Account for that cost before using spans on a large lazy source.

See [the v4 migration guide](v4-migration.md#sparse-state-queries) for the difference between finding an item, estimating its position and knowing its size.
