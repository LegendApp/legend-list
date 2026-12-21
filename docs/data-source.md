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

- Ordinary single-column rendering reads items for the visible and buffered rows and any explicitly requested positions.
- Single-column layout stores unknown ranges as aggregate runs and known measurements in packed blocks.
- Layout work for splice, move and invalidation depends on tree depth, affected packed blocks and the materialized state. These savings concern list layout. Editing the backing array can still take linear time.
- Regular multi-column layout derives rows and columns mathematically and keeps known measurements sparse.
- Variable spans require explicit topology because one span can change all following row groupings. Same-length updates can repack from the affected row. Structural changes may require rebuilding the dense topology.
- Fully materializing all one million measurements remains linear by definition. Sparse jumps and ordinary edits do not perform that pass.
- Changing estimates updates unknown aggregate contribution without rewriting known rows.

See [the V8 and Hermes profile](../benchmarks/engine-profile.md) for the reproducible benchmark, recorded mutation timings, heap behavior, and the explicit cost of materializing every row.
