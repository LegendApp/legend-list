# Data source API review for 4.0

The [current API](data-source.md) separates array snapshots from caller-owned stores. Both construction paths use one source type.

## Pick the owner first

- **React or a store already provides an array.** Pass `data={messages}` and `keyExtractor={message => message.id}`.
- **A component owns the subscription.** Call `useDataSource` with stable readers. The hook captures them once for the lifetime of that mount.
- **A model owns the subscription.** Call `createDataSource` when the model is constructed. Share its handle across views so they receive the same edits.

### Editor lifetimes

Markdown's shared-file mode keeps one backing per resolved document and adapter. A backing can preload, serve multiple panes and outlive the last view while queued edits finish. A per-pane hook would create independent lengths, revisions and listeners. An app-level provider could own the handle but would duplicate lifetime management already in the document backing.

Code's editor can own a hook. It must support both a prepared first chunk and a native ready event followed immediately by append or edit events. The current event handler installs the model in a ref synchronously. A replacement must make the same handle available before the next render, keep the prepared model on acknowledgement, and distinguish native edit revisions from list layout changes.

## Keep a single key owner

Keep `keyExtractor` on the list for arrays. A source supplies `getKey` even when a row is unloaded. Its optional reverse lookup must use the same keys. This gives all subscribers the same identity rules.

An `update` retains keys. Report a change of identity with `remove` and `insert` inside a batch. The source combines those notifications at the same index into a replacement so an anchor can follow the replacement range without inheriting the previous key’s measurement.

## Evidence and limits

A disposable React test mounted two hook callers over the same storage. After an append published to one, the lengths were 2 and 1. A separate viewport probe confirmed that two subscribers to one model handle both saw an append, and a remounted subscriber saw edits made with no views. These are lifecycle probes, not editor runs.

## Platform exports

Import the helpers and their types alongside `LegendList` from `@legendapp/list/react` or `@legendapp/list/react-native`. The implementation stays in a shared internal module. The [bundle check](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/example-web/tests/experimental-bundle.mjs) verifies that list-only ESM imports drop it. CommonJS consumers load the platform entry as a whole, including the renderer even for a factory-only import. In the first combined build, minifying the entire CommonJS entry with esbuild and compressing with gzip level 9 added 791 bytes on web and 817 bytes on native compared with `e80ff7ed0`.
