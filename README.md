# Legend List

**This branch is for v4.** Start fixes for 3.x on [v3](https://github.com/LegendApp/legend-list/tree/v3) (`@legendapp/list@3`). Develop 4.x on [main](https://github.com/LegendApp/legend-list/tree/main) (`@legendapp/list@next`). [Choose the right PR base](CONTRIBUTING.md) before editing.

Version 4 requires React 18 or later. React Native apps must use the New Architecture (Fabric).

**Legend List** is a high-performance list component for **React Native**, written purely in Typescript with no native dependencies. It is a drop-in replacement for `FlatList` and `FlashList` with better performance, especially when handling dynamically sized items.

<video src="https://github.com/user-attachments/assets/8641e305-ab06-4fb3-a96a-fd220df84985"></video>

---

## 🤔 Why Legend List?

*   **Performance:** Designed from the ground up and heavily optimized for performance, it is faster than FlatList and other list libraries in most scenarios.
*   **Dynamic Item Sizes:** Natively supports items with varying heights without performance hits.
*   **Drop-in Replacement:** API compatibility with `FlatList` and `FlashList` for easier migration.
*   **100% JS:** No native module linking required, ensuring easy integration and compatibility across platforms.
*   **Lightweight:** Our goal is to keep LegendList as small of a dependency as possible. For more advanced use cases, we plan on supporting optional plugins. This ensures that we keep the package size as small as possible.
*   **Bidirectional infinite lists:** Supports infinite scrolling in both directions with no flashes or scroll jumping
*   **Chat UIs without inverted:** Chat UIs can align their content to the bottom and maintain scroll at end, so that the list doesn't need to be inverted, which causes weird behavior (in animations, etc...)

For more information, listen to the Legend List episode of the [React Native Radio Podcast](https://infinite.red/react-native-radio/rnr-325-legend-list-with-jay-meistrich) and the [livestream with Expo](https://www.youtube.com/watch?v=XpZMveUCke8).

---
## Masonry

Import `MasonryList` from `@legendapp/list/masonry` for React Native or `@legendapp/list/masonry-react` for React DOM. The regular list leaves out the masonry implementation.

```tsx
import { MasonryList } from "@legendapp/list/masonry";

<MasonryList
    data={photos}
    keyExtractor={(photo) => photo.id}
    numColumns={2}
    columnWrapperStyle={{ gap: 8 }}
    estimatedItemSize={180}
    renderItem={({ item }) => <PhotoCard photo={item} />}
/>
```

Masonry uses two equal-width columns by default. Each new card goes in the shortest column using its known or estimated height. Cards can change columns on first measurement. After that, they keep their column when heights change. Use stable keys to preserve placement across appends and prepends. Supply `getFixedItemSize` for more accurate placement when heights are known in advance. Each column reuses the list’s sparse size index. Unvisited stretches use the estimated height, so distant jumps can settle as more sizes become known.

This entry supports vertical arrays. Use gaps for spacing. Column spans, sticky headers, horizontal layout and synchronous native scrolling are unsupported.

## ✨ Additional Features

Beyond standard `FlatList` capabilities:

*   `recycleItems`: (boolean) Toggles item component recycling.
    *   `true`: Reuses item components for optimal performance. Be cautious if your item components contain local state, as it might be reused unexpectedly.
    *   `false` (default): Creates new item components every time. Less performant but safer if items have complex internal state.
*   `maintainScrollAtEnd`: Keeps the list pinned to the tail when the user is already near the end (within `maintainScrollAtEndThreshold * screen height`). Pass `true` for all triggers, or `{ animated?: boolean, on?: { dataChange?: boolean, dataAppend?: boolean, footerLayout?: boolean, layout?: boolean, itemLayout?: boolean } }`; `dataAppend` follows only additions that preserve existing item keys in order. If `on` is omitted, the object form also enables all triggers.
*   `onUserScroll` (experimental): Runs once per accepted user gesture, including inferred native accessibility scrolling. See the [API JSDoc](https://github.com/LegendApp/legend-list/blob/main/src/types.base.ts#L376-L394) for supported input, gesture grouping, and native commands that require `cancelScroll()`.
*   `maintainVisibleContentPosition`: Keeps visible content steady during size/layout changes while scrolling up or when items resize above the viewport (default). Pass `true` or `{ data: true }` to also anchor during data updates; pass `false` to disable JS size/data stabilization; pass `{ size: false }` to opt out of scroll-time stabilization. Set `{ anchor: "end" }` to keep the last visible item in place during resizing, or `{ anchor: "end", data: true }` to also anchor when prepending messages. Native maintainVisibleContentPosition is enabled when either size or data stabilization is enabled. Set `{ data: true, autoscrollToTopThreshold: 100 }` to animate to the start after prepending when the pre-adjustment offset is at or within the threshold.
*   `showImmediately`: (boolean, opt-in) Renders rows on the first commit from an estimated viewport instead of waiting for layout. Wrong size estimates or an initial scroll target can shift the first frame.
*   `alignItemsAtEnd`: (boolean) Useful for chat UIs, content smaller than the View will be aligned to the bottom of the list.

---

## 📚 Documentation

For comprehensive documentation, guides, and the full API reference, please visit:

➡️ **[Legend List Documentation Site](https://www.legendapp.com/open-source/list)**

---

## 💻 Usage

### Installation

```bash
# Using Bun
bun add @legendapp/list

# Using npm
npm install @legendapp/list

# Using Yarn
yarn add @legendapp/list
```

### Typed Imports

- React Native: `@legendapp/list/react-native`
- React: `@legendapp/list/react`

### Example
```tsx
import React, { useRef } from "react"
import { View, Image, Text, StyleSheet } from "react-native"
import { LegendList, LegendListRef, LegendListRenderItemProps } from "@legendapp/list/react-native"

// Define the type for your data items
interface UserData {
    id: string;
    name: string;
    photoUri: string;
}

const LegendListExample = () => {
    // Optional: Ref for accessing list methods (e.g., scrollToIndex)
    const listRef = useRef<LegendListRef | null>(null)

    const data = []

    const renderItem = ({ item }: LegendListRenderItemProps<UserData>) => {
        return (
            <View>
                <Image source={{ uri: item.photoUri }} />
                <Text>{item.name}</Text>
            </View>
        )
    }

    return (
        <LegendList
            // Required Props
            data={data}
            renderItem={renderItem}

            // Recommended props (Improves performance)
            keyExtractor={(item) => item.id}
            recycleItems={true}

            // Recommended if data can change
            maintainVisibleContentPosition

            ref={listRef}
        />
    )
}

export default LegendListExample

```

### Mutation-aware data sources

Pass an array as `data={items}`. If your app owns a document, paged cache or other store, use `dataSource` to read rows on demand and notify the list of edits.

```tsx
import { LegendList, useDataSource } from "@legendapp/list/react-native";

function Document({ store }: { store: LineStore }) {
    const lines = useDataSource({
        getLength: () => store.lineCount,
        getItem: index => store.getLine(index),
        getKey: index => store.getLineId(index),
    });

    return (
        <LegendList
            dataSource={lines}
            estimatedItemSize={24}
            recycleItems
            renderItem={({ item }) => item && <Line line={item} />}
        />
    );
}
```

Edit the store first, then call `lines.insert(index, count)`, `lines.remove(index, count)`, `lines.move(from, to)` or `lines.update(index)`. Use `lines.batch(() => { ... })` to publish several edits together. On the web, import the same helpers from `@legendapp/list/react`.

See the [data-source guide](docs/data-source.md) for batching, key lookup and performance considerations, and [v4 sparse layout migration](docs/v4-migration.md) for changes to distant offsets, estimates and state queries.

---

### Synchronous scroll (experimental)

[Try synchronous scrolling in Legend List 4](SYNCHRONOUS.md) for a walkthrough and the 10,000-message chat example.

With Expo Prebuild, use Expo CLI to install the adapter and add the plugin to `app.json` automatically.

```sh
npx expo install @legendapp/list@next @legendapp/list-synchronous-scroll@next
```

Rebuild your native app. See [platform setup](SYNCHRONOUS.md#install-the-preview) for dynamic Expo configs and projects without Expo Prebuild.

```tsx
import { LegendList } from "@legendapp/list/react-native";
import { synchronousScroll } from "@legendapp/list-synchronous-scroll";

<LegendList data={items} renderItem={renderItem} synchronous={synchronousScroll} />;
```

The same adapter works with the native Animated, Reanimated, keyboard-aware, and SectionList exports. Omit the prop to use ordinary scrolling. The native controller is available for opted-in vertical, single-column lists on supported Fabric builds. Apps that use only `@legendapp/list` have no companion package to autolink.

During a gesture the controller can hold the viewport while JavaScript prepares an uncovered destination. A distant move may take longer to appear, especially when JavaScript is busy.

### Paging at reached edges

Inside their thresholds, `onEndReached` and `onStartReached` fire again when the data length changes, or when a new data array arrives and the content size differs from the size at the last callback. A new array with the same length and content size does not re-arm an edge. An empty page that leaves both unchanged does not automatically request another page.

A new user gesture toward an edge can retry unchanged data inside its threshold. If the current array already received a callback for changed content, that delivery counts toward the next gesture; a later gesture can retry it. Keep the data reference stable between updates to preserve that duplicate-callback protection.

While the scroll offset stays unchanged, row measurements, loading footers and other layout changes do not re-arm an already reached edge, even if they temporarily move it outside its hysteresis band. Scroll-offset changes, including MVCP compensation and native clamping, retain the existing distance-based reset behavior. Empty data fires neither callback.

### Native scroll offsets and top insets

`scrollToOffset({ offset })` and `initialScrollOffset` use raw native scroll offsets, like React Native's `ScrollView`. With a vertical iOS `contentInset.top` of `T`, the resting start is `-T`: use `scrollToOffset({ offset: -T })` or `initialScrollOffset={-T}` to request it. An explicit `0` still requests native offset `0`, subject to the reachable content bounds. Omitting the initial target starts at `-T`.

`scrollToEnd()` lands at `-T` when the content plus both insets fits within the viewport. Start thresholds and `distanceFromStart` measure from this resting start.

React Native does not report an inset that UIKit adds itself, such as with `contentInsetAdjustmentBehavior="automatic"` under a translucent bar. With such an inset, also set `scrollToOverflowEnabled` on the list, or on the iOS `ScrollView` from `renderScrollComponent`, and pass the bar height yourself: `scrollToOffset({ offset: -barHeight })` or `scrollToIndex({ index: 0, viewOffset: barHeight })`. Without `scrollToOverflowEnabled`, both stop at `0`, like `ScrollView.scrollTo`.

### Sharing a scrollbar on the web

React DOM lists can use an ancestor element's scrollbar with `scrollElement`:

```tsx
import { LegendList } from "@legendapp/list/react";
import { useState } from "react";

function History({ swaps, renderSwap }) {
    const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null);

    return (
        <div ref={setScrollElement} style={{ height: 600, overflow: "auto" }}>
            <ProfileHeader />
            <LegendList
                data={swaps}
                renderItem={renderSwap}
                keyExtractor={(swap) => swap.id}
                scrollElement={scrollElement}
            />
        </div>
    );
}
```

Use a state-backed callback ref so the list receives the element after mounting and whenever it changes. `null` waits for an external element; `undefined` keeps the default list-owned scrollbar. The element must be an ancestor of the list. Keep the list's own height unconstrained so its content contributes to the parent's scroll range.

Multiple lists can share the same element, including lists in separate columns. Each uses the owner's viewport on the scroll axis and its own width/height on the cross axis. Content above the list is accounted for automatically, including preceding content that resizes. `scrollToIndex`, `scrollToOffset`, and `scrollToEnd` remain list-relative and move the shared owner.

`maintainVisibleContentPosition` anchors changes to the list's own rows; it does not freeze the layout of surrounding content. An offscreen list does not pull the owner back into view to apply a measurement correction.

`useWindowScroll` continues to use the browser window. Both modes share the same web implementation; `scrollElement` takes precedence when provided. As with window scrolling, external mode does not configure the owner's scrollbar styling or CSS snapping. It is not supported with `renderScrollComponent`.

## How to Build

1. `bun i`
2. `bun run build` will build the package to the `dist` folder.

### Publishing the two packages

List and its synchronous adapter have independent versions. Set the new List version in the root manifest. Only bump the adapter version in `packages/synchronous-scroll/package.json` when its published files change. The build pins that version as an optional peer.

After setting an unpublished List version, use `bun run publish:next --dry-run` to check the plan. The `publish:next`, `publish:beta` and `publish` scripts use the same channel for both packages. A new adapter publishes first. An existing version with the same tarball integrity is reused without moving its tags, including on retry. A mismatch blocks publication. Check for packaging or toolchain differences before bumping a version.

## Running the Example

1. `cd example`
2. `bun i`
3. `bun run ios`

## PRs gladly accepted!

There's not a ton of code so hopefully it's easy to contribute. If you want to add a missing feature or fix a bug please post an issue to see if development is already in progress so we can make sure to not duplicate work 😀.

## Upcoming Roadmap

- [] Column spans
- [] overrideItemLayout
- [] Sticky headers
- [] Masonry layout
- [] getItemType
- [] React DOM implementation

## Community

Join us on [Discord](https://discord.gg/tuW2pAffjA) to get involved with the Legend community.

## 👩‍⚖️ License

[MIT](LICENSE)
