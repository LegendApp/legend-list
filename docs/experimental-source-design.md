# Data source API review for 4.0

Design recommendation based on the independent list at `3674d0493`. The [current API](data-source.md) already supports these usage examples. The type and packaging recommendations below are proposals.

## Pick the owner first

- **React or a store already provides an array.** Pass `data={messages}` and `keyExtractor={message => message.id}`. No hook, copy or mutation stream is needed. Keep the existing array path, including its fixed-size optimizations.
- **A component owns incremental edits.** Use `const messages = useDataSource<Message>({ keyExtractor: message => message.id })`. Pass `dataSource={messages}`. This starts empty. An optional initial array seeds the collection once. Use `replace` for subsequent snapshots.
- **A model owns incremental edits.** Use `createDataSource` when the model is constructed. Pass the same handle to each view. A component that only reads an existing handle needs no second hook.
- **Storage already exists.** Either function can take indexed reads. Only the owner changes storage and calls `applyChanges`. Allow `getKey(index)` for identity without fetching rows. Keep `getIndex(key)` optional for fast reverse lookup.

Both functions construct the same objects. The hook keeps the first object for the lifetime of that mount. Changing arguments does not switch documents. A hook-only design is possible if one stable React owner outlives all views and provides the same handle to them.

### Editor lifetimes

Markdown's shared-file mode keeps one backing per resolved document and adapter. A backing can preload, serve multiple panes and outlive the last view while queued edits finish. A per-pane hook would create independent lengths, revisions and listeners. An app-level provider could own the handle but would duplicate lifetime management already in the document backing.

Code's editor can own a hook. It must support both a prepared first chunk and a native ready event followed immediately by append or edit events. The current event handler installs the model in a ref synchronously. A replacement must make the same handle available before the next render, keep the prepared model on acknowledgement, and distinguish native edit revisions from list layout changes.

## Keep a single key owner

Keep `keyExtractor` on the list for arrays. For a source, supply identity once at construction. Reject a simultaneous list extractor in the public source props. Today that prop can type-check even though the source wins. Keep reverse lookup and key extraction in the same namespace.

A collection's `update` checks the old and new keys. A changed key produces a replacement splice even with `layout: "preserve"`. This prevents the previous row's measurement and identity from following a new item. Indexed stores must describe a replacement as a splice themselves.

Moving identity onto the list for `useDataSource<Message>()` is feasible. It would require a policy for shared sources. An update that changes a row's ID but keeps its slug is a replacement for an ID-keyed view and an in-place edit for a slug-keyed view. A prototype classified each operation per subscriber using its before and after items. It preserved measurements for the slug view and dropped them for the ID view. This adds work to batching and requires retaining old values until publication. Avoid this complexity unless differing identities over one source are a requirement.

## Public surface

1. Document the hook first. Keep the standalone factory for model owners. Keep both in the platform-independent `@legendapp/list/data-source` entry. There is no separate install.
2. Use one general source type for list inputs, including a variable that can hold either handle. Preserve inferred editing methods on the specific factory results. Keep unloaded rows typed as possibly undefined and require an independent key for them.
3. Accept the same inputs through React, React Native, Animated, Reanimated and both keyboard wrappers. Add positive and negative type tests against source and package declarations. Include the common handle type, both concrete handles, wrong item fields and conflicting key owners.
4. Keep revision and notification bookkeeping in the factory. Consumers should only need to supply reads and edits.

## Evidence and limits

A disposable React test mounted two hook callers over the same storage. After an append published to one, the lengths were 2 and 1. A separate viewport probe confirmed that two subscribers to one model handle both saw an append, and a remounted subscriber saw edits made with no views. These are lifecycle probes, not editor runs.

A disposable esbuild test re-exported both helpers alongside the list from a combined entry over the built modules. ESM list-only imports had identical minified sizes, and the unused source implementation was eliminated. With a forwarding CommonJS entry, list-only gzip grew by about 1.3 KB. A factory-only CommonJS import also included the renderer. These are packaging observations for that build, not a Metro measurement. The standalone function still shares a module with the hook and imports React.
