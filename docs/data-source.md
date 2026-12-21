# Mutation-aware data sources

For an immutable array, keep passing `data={items}`. For frequent edits, import `createDataSource` or `useDataSource` from `@legendapp/list/data-source`. Both can start empty, take an initial array or [read existing storage](#storage-you-already-own) on demand. Each attached list receives the edits in order.

```tsx
import { useDataSource } from "@legendapp/list/data-source";
import { LegendList } from "@legendapp/list/react-native";

function Messages({ initial }: { initial: Message[] }) {
    const messages = useDataSource(initial, { keyExtractor: message => message.id });

    return (
        <LegendList
            dataSource={messages}
            estimatedItemSize={56}
            renderItem={({ item }) => item && <MessageRow message={item} />}
        />
    );
}
```

Use `createDataSource(initial, options)` outside React or to share the same collection between lists. Both factories shallow-copy the initial array. Omit the array to start empty, as in `createDataSource<Message>({ keyExtractor })`. The hook keeps its original instance and key extractor across renders. Use stable, unique keys and call `replace` to load a new snapshot.

```ts
messages.append(message);
messages.prepend(olderMessages);
messages.update(index, editedMessage);
messages.move(from, to);
messages.splice(index, deleteCount, ...inserted);
messages.remove(index);
messages.replace(snapshot);
```

An update invalidates the item's measurement by default. Pass `"preserve"` as the third argument when the layout stays the same. Changing the key replaces the row. For a range move, pass a third argument for the count and calculate the destination after removal.

```ts
messages.batch(() => {
    messages.prepend(olderMessages);
    messages.append(newMessage);
});
```

A synchronous batch publishes once, including completed edits if its callback throws. Each edit uses the indexes left by earlier edits. The collection uses an array, so prepending and moving items can still shift many elements. Key lookup by `getIndex` is linear. Lists receive precise edits without needing to rediscover them by scanning both snapshots.

## Storage you already own

When rows live in another store, such as parsed Markdown blocks, pass reads instead of an array. Nothing is copied, and rows are read only when the list needs them. Use `getKey` to key rows that are not loaded yet. Otherwise pass `keyExtractor` and return every item from `getItem`. Add `getIndex` for fast `scrollToKey` and `alwaysRender.keys` lookups. Without it, lookups scan the keys. The hook captures these functions once, so read from a stable store.

```ts
import { createDataSource } from "@legendapp/list/data-source";

const blocks = createDataSource({
    getLength: () => store.blockCount,
    getItem: (index) => store.blockAt(index), // undefined while unloaded
    getKey: (index) => store.idAt(index),
    getIndex: (id) => store.indexOf(id),
});

function insertBlocks(index: number, parsed: Block[]) {
    store.insertBlocks(index, parsed);
    blocks.applyChanges([{ type: "splice", index, deleteCount: 0, insertCount: parsed.length }]);
}
```

Pass `blocks` as the list’s `dataSource`. Change the store first, then describe the change with `applyChanges`. For an edit to an existing row, use `{ type: "update", index, count: 1, layout: "invalidate" }`. Use `"preserve"` when the edit cannot change the size.

Operations use the same `splice`, `move`, `update` and `reset` shapes as list mutation batches, and each one uses the indexes left by the previous one. One call publishes one batch, and `batch` groups several calls. The handle reports the length from the last `applyChanges`. If the operations do not lead to the store's current length or leave its bounds, the handle publishes a `reset` so lists resynchronize, then throws a `RangeError`. Pass `[{ type: "reset" }]` when a precise description is unavailable.

## Source types in the independent list

The React and React Native lists, Animated, Reanimated and both keyboard wrappers accept either kind of source. The source supplies the keys, so omit the list's `keyExtractor`. Keep using `keyExtractor` on the list for ordinary arrays.

Use `ListDataSource<Row>` from `@legendapp/list/data-source` or `LegendListDataSource<Row>` from the platform entry when a component accepts either handle. For code that edits the source, use `DataSource<Row>` for a collection or `IndexedDataSource<Row>` for external storage.

Let JSX infer the types from `dataSource={blocks}` to keep the handle's specific methods inside `renderItem`. If you specify the row type explicitly, supply the handle type too, as in `<LegendList<Block, typeof blocks> ... />`. With only `<LegendList<Block> ... />`, the callback sees the methods common to both handles. A source row can be `undefined` until it loads.

## Moving from an array

1. Pass the initial array and its stable key extractor to `useDataSource`. Use the returned collection as `dataSource`. Remove the list's `data` and `keyExtractor` props.
2. Replace array state updates with the methods above. Call `replace` when a fresh snapshot arrives, even if the parent has rendered with a different initial array.
3. Keep render dependencies outside the items in `extraData`. The collection tracks item changes, so you can remove `itemsAreEqual` and `dataVersion`. Changing `dataKey` or `dataVersion` requests a full reconciliation.
4. Keep recycling, anchoring, end following, sticky headers, viewability and imperative scrolling configured as usual.

## Navigation and measurement

The collection supplies its own key lookup for `scrollToKey` and `alwaysRender.keys`. Use `scrollToIndex` when the index is known. Looking up an item by identity with `scrollToItem` may scan the array. An item may have no measurement yet. In that case `getState().sizeAtIndex(index)` returns `undefined`. A measured size of zero is valid.

## Performance characteristics

- After the collection copies its input, ordinary single-column rendering reads items for the visible and buffered rows and any explicitly requested positions.
- Single-column layout stores unknown ranges as aggregate runs and known measurements in packed blocks.
- Layout work for splice, move and invalidation depends on tree depth, affected packed blocks and the materialized state. These savings concern list layout. Editing the backing array can still take linear time.
- Regular multi-column layout derives rows and columns mathematically and keeps known measurements sparse.
- Variable spans require explicit topology because one span can change all following row groupings. Same-length updates can repack from the affected row. Structural changes may require rebuilding the dense topology.
- Fully materializing all one million measurements remains linear by definition. Sparse jumps and ordinary edits do not perform that pass.
- Changing estimates updates unknown aggregate contribution without rewriting known rows.

See [the V8 and Hermes profile](../benchmarks/engine-profile.md) for the reproducible benchmark, recorded mutation timings, heap behavior, and the explicit cost of materializing every row.
