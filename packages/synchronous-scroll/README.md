# Legend List Synchronous Scroll

This experimental, opt-in adapter works with vertical, single-column Legend Lists
on Fabric. React still renders asynchronously. Native code checks whether mounted
rows cover the next viewport. If scrolling would reveal a missing row, the list
can hold the current view until Fabric mounts that row.

Install this package alongside a build of Legend List that exposes the
`synchronous` prop. Follow the platform setup below and rebuild the app.

```tsx
import { LegendList } from "@legendapp/list/react-native";
import { synchronousScroll } from "@legendapp/list-synchronous-scroll";

<LegendList
    data={items}
    keyExtractor={keyExtractor}
    renderItem={renderItem}
    synchronous={synchronousScroll}
/>;
```

On iOS and Android, the adapter requests new render windows as scrolling
approaches the edge of the mounted rows. The list disconnects its ordinary
JS scroll handler when no observers or other features need it.

When upgrading from a build with a sibling controller, update both packages
and rebuild the native app together. The controller now lives inside the scroll
view so a wrapping GestureDetector has one native child. Custom scroll
components must forward the list's children and scroll ref.

### Platform setup

- **iOS and macOS.** Install the app’s CocoaPods dependencies and rebuild with Fabric.
- **Android.** Use the [Expo plugin](#expo-prebuild) or [manual registration](#android-registration). Set `synchronous` on
  the first mount so Android can create the opted-in native scroll view.
- **Windows and web.** Lists use ordinary scrolling.

The adapter uses ordinary scrolling when its native controller is unavailable.

On macOS, the adapter paces precise vertical wheel input on standard Fabric
scroll views while a synchronous list is attached. The first movement passes
through immediately. If another arrives before AppKit proposes a position,
the adapter queues it until the proposal or a one-refresh timeout. This
reduces combined jumps and gives the list time to prepare the next rows.
The adapter checks coverage before allowing the clip to move. On release,
the experimental list refills around the last observed position.

The adapter temporarily disables process-wide mouse coalescing during a
paced gesture. It restores the previous setting when the gesture ends or
times out. Detaching restores the scroll view's original class and the last
detach removes the local wheel monitor. For a comparison, launch the app
with `-LegendListDisablePacing 1` and restart without it to re-enable pacing.

On macOS, installing the package also enables precise placement of distant
vertical rows, even when synchronous scrolling is off. Rebuild both packages
together. LegendList keeps the row and its children near zero in Yoga, then
positions the row in AppKit so drawing, hit testing and accessibility share
the same frame. Older native builds continue to use ordinary row positioning.

On iOS 17.4 and later, a fling can keep moving through already mounted rows
while React prepares the next viewport. The list can resume as soon as the
visible rows are ready, even if the offscreen buffer is still rendering.
This partial movement applies to momentum without paging or snapping. UIKit
still selects and settles pages. React Native snap intervals and offsets use
ordinary scrolling on iOS versions below 17.4.

Sticky rows count at their natural position in the list. On iOS, a native
header view pins each row using the scroll view’s current offset. Rebuild the
app after updating the adapter. Older clients keep using Animated headers.
Layouts with gaps, padding, headers, or footers can limit where the controller
can verify viewport coverage.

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

### Android registration

The Android library and Fabric descriptor autolink with a disabled package.
Remove any previous dependency override for this library from the app’s
`react-native.config.js`. The enabled package must precede React Native’s
standard vertical scroll manager.

In the app’s `MainApplication.kt`, import
`dev.legendapp.synchronousscroll.SynchronousScrollPackage` and put an enabled
instance first in the package list.

```kt
PackageList(this).packages.apply {
    add(0, SynchronousScrollPackage())
}
```

Rebuild the app. A list mounted in ordinary mode needs a remount to enable
preparation. The native host preserves the caller’s `nativeID`, including an
empty ID. The Android package reserves `legend-list-sync-scroll:v1:` for
internal scroll host registration. Android uses ordinary scrolling for overscroll, paging or snap offsets, nested interception,
clipped subviews, and native vertical padding. RN’s nested ScrollView and
scroll-view recycling feature flags disable the Android registration. If RN
ends a fling before the destination is ready, the list stays at its current
position.
