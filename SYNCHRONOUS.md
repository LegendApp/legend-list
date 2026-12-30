# Try synchronous scrolling in Legend List 4

**Experimental · React Native Fabric · Vertical, single-column lists**

Fling through a long chat and the native scroll view can move faster than React can render messages. For a few frames you might see empty space where the messages should be.

Synchronous scrolling lets the native scroll view check whether mounted rows cover the next viewport. If a fling would reveal a gap, the list can hold the current position while React prepares the missing rows. On supported iOS versions, momentum can also carry you partway through a step using the rows already on screen.

React still renders asynchronously. The tradeoff is that a heavy row can briefly slow the fling. Images can also take time to load after their rows have mounted. Try it on a screen where you see blank rows during fast scrolling and compare how momentum feels with and without it.

## Compare scrolling in a 100,000-message chat

[![Fast scrolling through the same chat in Legend List 3.9.4, 4.0 and 4.0 Sync](docs/synchronous-chat.jpg)](docs/synchronous-chat.mp4?raw=true)

[Watch the 18-second comparison (MP4)](docs/synchronous-chat.mp4?raw=true)

Watch the top of each list as older messages come into view. Across 11 fast swipes, the demo counted **13 gaps on 3.9.4, 5 on regular 4.0 and 0 on 4.0 Sync**. Both 4.0 modes loaded in 104 ms, compared with 272 ms on 3.9.4.

We recorded one run per mode on an iOS simulator in Release, adding 12 ms of work per row to make gaps easier to see. The counter tracks gaps where mounted rows leave more than 1% of the viewport uncovered.

The demo used an array on 3.9.4 and `dataSource` on both 4.0 modes. We recorded 4.0 at `77dd2033a`.

## Install the preview

Use React 19 or later and React Native 0.81.5 or later with Fabric enabled.

### Expo Prebuild

```sh
npx expo install @legendapp/list@next @legendapp/list-synchronous-scroll@next
```

Expo CLI adds the plugin to `app.json` automatically. During prebuild, the plugin registers the Android scroll manager for you.

If you use `app.config.js` or `app.config.ts`, or installed the packages directly with npm, Bun, Yarn or pnpm, add `"@legendapp/list-synchronous-scroll"` to the `plugins` array in your Expo config. Keep any existing plugins.

Rebuild your development app. Expo Go does not include the adapter.

- **Local Android build** — Run `npx expo prebuild --platform android`, then `npx expo run:android`.
- **Local iOS build** — Run `npx expo run:ios`.
- **EAS Build** — If EAS generates your native project, start a new development build.

### Without Expo Prebuild

```sh
npm install @legendapp/list@next @legendapp/list-synchronous-scroll@next
```

- **iOS and macOS** — Install pods in the app’s native project and rebuild.
- **Android** — In `MainApplication.kt`, import `dev.legendapp.synchronousscroll.SynchronousScrollPackage`. Register it first in the existing package list, then rebuild.

```kt
PackageList(this).packages.apply {
    add(0, SynchronousScrollPackage())
}
```

## Enable it on one list

```tsx
import { LegendList } from "@legendapp/list/react-native";
import { synchronousScroll } from "@legendapp/list-synchronous-scroll";
import { Text } from "react-native";

type Message = { id: string; text: string };

export function Chat({ messages }: { messages: Message[] }) {
    return (
        <LegendList
            data={messages}
            keyExtractor={(message) => message.id}
            renderItem={({ item }) => <Text>{item.text}</Text>}
            initialScrollAtEnd
            recycleItems
            synchronous={synchronousScroll}
        />
    );
}
```

To compare, remove the `synchronous` prop and remount the list. Android chooses its scroll view at mount time. Other lists can keep using regular scrolling.

### What to expect

- The adapter falls back to regular scrolling if the native controller is unavailable. Web, Windows, horizontal lists and multi-column layouts use regular scrolling.
- Custom scroll components must forward the list’s children and scroll ref. Headers, footers, gaps and padding can limit where the adapter can check coverage.
- On iOS 17.4 and later, partial momentum steps apply to flings without paging or snapping. Android has additional restrictions for paging, nested scrolling and clipping. See [platform details](packages/synchronous-scroll/README.md).

## Try the 10,000-message chat

In the [native example app](example/README.md), open **Messaging → Weekend Trip**. Choose **Regular**, fling toward older messages, then go back and try **Sync**. Both modes start at the newest message in the same locally generated history. The photos are bundled and the video cards are still previews.

The time shown is the list’s `onLoad` measurement. It excludes app startup, building the message history and fetching data. The goal of synchronous scrolling is to keep rows visible during motion. Measure load time separately.

## Tell us what you see

[Open an issue](https://github.com/LegendApp/legend-list/issues/new) if you see gaps, a jump, a pause or a fling that stops early. Include the device, OS, React Native version, both package versions and whether the behavior changes when you remove `synchronous`. A short recording or a small reproduction helps.
