## Unreleased

- Fix: Short end-aligned lists in `KeyboardAwareLegendList` move up once instead of twice when the keyboard opens. With `keyboardLiftBehavior="never"` they stay in place. #599

- Fix: A web list that scrolls just before Suspense or `Activity` hides it no longer comes back blank. #649
- Fix: On web, `paddingHorizontal`, `paddingVertical`, `marginHorizontal` and `marginVertical` now work in the list, content, header and footer styles. #629 #632
- Fix: Web lists place the first row below padding set on the header itself, and keep the right content padding when it changes after mount. #632
- Fix: `onContentSizeChange` now runs on web, with the first content size and then each change. #662 #667
- Fix: On web, React Native-only props such as `keyboardShouldPersistTaps` and `bounces` no longer reach the DOM, so React stops warning about them. #521 #576 #627 #628
- Fix: On web, a horizontal list with `rtl` starts at the right edge in a left-to-right page instead of opening blank. Without `rtl`, or with `scrollElement` or `useWindowScroll`, it follows the direction of its scroller.
- Fix: Server-rendered lists with `useWindowScroll` hydrate without a style mismatch, and horizontal ones scroll with the window.
- Fix: A row cut off by more than 10px at the top edge changes size without moving the rows below it, as in v3. #683
- Fix: Native lists measure rows, headers and footers at their layout size when a parent is scaled, for example during a modal or screen transition, instead of leaving gaps or overlaps. #694
- Fix: On Android, a horizontal list with `rtl` and `getFixedItemSize` keeps its item on screen when its width changes, for example on a foldable or in split view, instead of flashing blank or a neighboring item. In a right-to-left app it no longer ends up on another item after a resize or when items are appended. #682
- Fix: On iOS, `onMomentumScrollEnd` no longer runs when the list adjusts its own position, such as while it opens at the end or follows a new item.
- Perf: Chats use nearby measured rows to estimate the opening layout, reducing the effect of a single unusually tall message.
- Perf: The synchronous scroll adapter 0.2.4 paces precise macOS wheel input and recognizes a zero offset when opening at the last item. Rebuild the native app after updating the adapter.
- Feat: On React Native, set `clipItemOverflow` to `true` or pass a per-item function to clip content to row bounds. Clipping is off by default.
- Fix: Android lists retry the opening scroll when the first write is dropped, including horizontal RTL lists starting at index zero.
- Feat: Use `MasonryList` from `@legendapp/list/masonry` on React Native or `@legendapp/list/masonry-react` on web for variable-height cards and responsive columns.
- Perf: Native lists can update visible rows without rendering the entire scroll container.
- Perf: Lists that start empty render the first screen before preparing extra rows when data arrives.
- Fix: Chats keep their position more reliably when rows resize or the list opens at the end. On Android, jumping near the start while older messages load no longer leaves a gap or shifts the messages.
- Perf: Vertical Android lists with `initialScrollAtEnd` show their last rows as soon as they are measured when using the default scroll view or `KeyboardAwareLegendList` with `contentInsetEndAdjustment`.
- Perf: Vertical native lists with `initialScrollAtEnd` mount rows upward from the last one before they show, so rows taller than `estimatedItemSize` open without laying out rows far above the screen.
- Fix: On Android, a list that opens at the end stays there when a row above changes height or new items arrive just after it shows.
- Fix: On these lists, `showImmediately` with `initialScrollAtEnd` no longer shows rows at estimated positions before the list reaches its end.
- Fix: On Android, a list that opens at the end no longer stops short of it when measuring the rows above first shrinks and then grows the content.
- Fix: On Android, a list with `initialScrollAtEnd` that mounts before its data opens at the end without a blank screen.
- Fix: The synchronous scroll adapter 0.2.2 keeps Android flings more consistent as rows mount. Update the adapter and rebuild the native app if you use synchronous scrolling.
- Fix: On iOS, a list with a top `contentInset` opens below the inset, as in v3, instead of under it. It stays there when the inset changes, for example when a header reports its height after the first render.
- Fix: On iOS, a chat that starts empty below a top inset follows its first messages.
- Fix: Jumping to an offset lands there even if the rows it shows turn out taller or shorter than estimated.
- Fix: On iOS, far jumps in regular and masonry lists stay at the requested offset or item when the rows above them measure.
- Fix: On iOS with the synchronous scroll adapter, far jumps no longer flash an empty frame before they land, and landing near the start calls `onStartReached`.
- Fix: On iOS, an instant jump that interrupts an animated scroll keeps its rows mounted and reports a steady position while the animation's last events arrive.
- Fix: On Android, animated scrolls across a long list no longer show blank areas. On iOS and Android they land on the same item if older items load on the way, and reaching the start calls `onStartReached`.
- Fix: On iOS and Android, a fling in a list with an end inset, such as a chat with a composer, keeps its position tracked when rows above it resize or older items load.
- Fix: On Android, `KeyboardAwareLegendList` stays at its end when rows change while the keyboard closes, for example after a message is sent.
- Fix: Native lists stop reporting that they follow the end once an animated scroll leaves it.
- Fix: On native, an animated scroll to the end no longer stops short when `maintainScrollAtEnd` is set and the content grows during each step.
- Fix: On iOS and Android, a list with `maintainScrollAtEnd` no longer rests short of its end when rows change before native applies a scroll.
- Fix: On iOS, a short jump or a drag between jumps no longer makes the next jump finish early.
- Fix: With `itemLayoutAnimation`, rows keep their own heights after an item is inserted above them.
- Fix: The synchronous scroll adapter 0.2.3 keeps pending Android jumps when content shrinks and waits for overlapping rows to settle before scrolling on iOS. Rebuild the native app after updating the adapter.
- Fix: On Android, an end-aligned list with a fractional footer height no longer lays out every frame. #548 #550
- Fix: On iOS, `contentInsetAdjustmentBehavior` reaches the native scroll view again. It still defaults to `"never"`.
- Fix: Touches beside a sticky header on native reach the rows underneath.
- Fix: Rows on screen stay in place when `getFixedItemSize` or `extraData` changes the heights above them. Lists with a `dataSource` no longer shift when a parent renders again with an inline `getFixedItemSize`.
- Fix: On iOS, scroll methods can reach the start under a translucent bar when the scroll view sets `scrollToOverflowEnabled` and UIKit adds the inset. See [native top insets](README.md#native-scroll-offsets-and-top-insets).
- Fix: On iOS, a pinned sticky header stays at the top after an instant scroll made in the same commit that changes row heights.
- Fix: On Android, an instant scroll made in the same commit that shifts the rows on screen lands on its target, for example a jump sent with a prepend.
- Fix: On native, columns with a gap fit inside the content container's side padding instead of running past the edge. `paddingStart` and `paddingEnd` count as padding too, including in a horizontal list's length.
- Fix: End-aligned web lists keep rows visible during large scroll steps.
- Fix: On web, a list sized by its content, such as one with `maxHeight`, shows its rows again.
- Fix: On web, in a list whose content is longer than its own scroll area, a row or header that changes height moves the rows below it in the same frame, and a tall row that mounts above the screen no longer covers it for a frame.
- Fix: On web, a footer that changes together with the rows no longer leaves the list short of its end for a frame.
- Fix: On web, a list with `display: "flex"` on its scroll area keeps its full scroll length, including `anchoredEndSpace`.
- Fix: On web, rows no longer clip shadows, focus rings and other content drawn outside their box.
- Fix: On web, a new `onScroll` callback during a scroll event no longer loses the event.
- Fix: On web, rows kept with `alwaysRender` stay in item order in the document.
- Fix: On web, `maintainScrollAtEnd: { animated: true }` slides to a message that arrives above a typing indicator instead of jumping, and `isFollowingEnd` stays true during the slide.
- Fix: On web, a scrollbar jump to the end of a list that loads pages with `onEndReached` loads one page and keeps its position, instead of loading every page.
- Feat: The optional synchronous scroll adapter now includes an Expo config plugin that registers the Android scroll manager during prebuild.
- Fix: Retain index-keyed measurements across array edits and preserve existing public wrapper and handwritten-ref types.
- Fix: Clamp invalid fixed sizes and measurements to zero and fall back to 100 for invalid estimates, with a development warning instead of propagating NaN or negative geometry.
- Breaking: Replace `KeyboardAvoidingLegendList` from `@legendapp/list/keyboard-legacy` with `KeyboardAwareLegendList` from `@legendapp/list/keyboard`.
- Breaking: `getState().listen` no longer exposes `lastPositionUpdate`, `numContainers` or `numContainersPooled`. `lastItemKeys` remains available.
- Breaking: `useRecyclingEffect` now runs on mount and accepts React effect dependencies. Pass `[]` for mount and key changes. Without dependencies it runs after every render. See [recycling examples](docs/v4-migration.md#migrating-userecyclingeffect).
- Breaking: Viewability now honors `waitForInteraction` and visibility hooks replay after subscription. Invalid `numColumns` values fall back to 1.
- Breaking: `sizeAtIndex` can return `undefined` until a size is known. Key lookups can find unrendered items and may require a linear scan. A missing `scrollToKey` target resolves without scrolling on the next list commit.
- Breaking: Sparse layout uses a shared estimate for unknown rows. Distant offsets, total size and snap points can change as rows resolve. An array jump with `getFixedItemSize` can resolve the entire prefix through the target. See the [v4 migration guide](docs/v4-migration.md).
- Feat: Use [`createDataSource` or `useDataSource`](docs/data-source.md) for indexed storage and incremental edits.

## 3.10.0

- Feat: Set `maintainVisibleContentPosition.anchor` to `"start"` or `"end"` to keep the first or last visible item in place independently of whether the list follows the end. #597
- Fix: Hidden or detached web lists keep their measured row sizes when data changes, preventing runaway rendering in hidden tabs. #559
- Fix: On iOS and Android, fractional scroll adjustments keep rows aligned more precisely on long lists. #602
- Fix: On native, visible rows stay in place when a header above the viewport resizes, including when the list shrinks near the end. #607
- Fix: On iOS Safari, scroll corrections keep the visible row in place when older messages load or rows resize, though loading older messages can stop an active drag or fling. #636 #642
- Fix: Lists with fixed row sizes no longer warn about inaccurate estimates when all newly requested rows have known sizes.
- Perf: When `dataKey` changes, the list reuses spare rows and waits for the new rows to render before expanding the scroll buffer.

## 3.9.4

- Perf: On web, lists sharing a scroll element or the window no longer mount extra rows when other content, including another list, sits above them.

## 3.9.3

- Perf: With `showImmediately` enabled and the list layout already known, visible rows mount in the same commit that removes the empty loader when data first arrives or refills the list.

## 3.9.2

- Fix: On web, items no longer jump for a frame when a scroll event repositions them before a pending size correction is applied. #596
- Fix: New data that arrives right after a large scroll jump keeps the visible items in place instead of pushing them for a frame. #598
- Fix: On native, `initialScrollIndex` lands on its target without a visible jump on mount when item sizes miss their estimate, with no added mount delay. #600
- Fix: Lists using both `alignItemsAtEnd` and `maintainScrollAtEnd` keep the last visible row in place when rows resize or data changes, so loading older messages no longer moves the newest ones. #597
- Fix: Rows stay mounted when `itemLayoutAnimation` is turned off and on again. Lists that never use it keep the plain position view.
- Fix: On native, `scrollToOffset` reports the correct first visible row when called after the list shrinks, even if a scroll correction is still pending.
- Fix: Throttled `onScroll` callbacks drop pending events when throttling is turned off or the list unmounts.
- Perf: Scrolling does less work per event. Edge checks are skipped while the list is far from both edges, including after a drag, adaptive render and velocity work is skipped when unused, and the `onScroll` throttle keeps one timer per window instead of resetting it on every event.
- Perf: `AnimatedLegendList` skips JS throttling for native Reanimated scroll worklets and avoids an extra list render when the ref attaches.
- Perf: Scroll range passes can skip unchanged containers, notify each container subscriber once per pass, and reuse the settle timer across scroll events.
- Perf: Row positions stay current when a row's first measurement matches its estimate, and measured sizes round to the nearest eighth of a point instead of down, so rows no longer shift 0.125 pt in an extra reposition pass.
- Perf: Lists with a large draw distance show the first rows before mounting spare containers and widening the range over several frames.
- Perf: On Fabric, lists without `anchoredEndSpace` update the content size and row positions in the same commit.

## 3.9.1

- Perf: Lists wait until after first paint to widen the initial render range, so first rows render as fast as before while fast scrolls still find rows ready.

## 3.9.0

- Feat: `showImmediately` renders rows on the first commit from an estimated viewport, before layout. It is opt-in; wrong size estimates or an initial scroll target can shift the first frame.
- Fix: On web, lists following the end stay at the end while rows are measured, including after a large content shrink.
- Fix: Changing `numColumns` takes effect when the list renders again before layout, as in Strict Mode.

## 3.8.0

- Feat: `maintainVisibleContentPosition.autoscrollToTopThreshold` animates the list to the start after a prepend when the previous offset is at or within the threshold.
- Fix: In `KeyboardAwareLegendList`, collapsing or deleting a row no longer drops the anchored message or detaches the footer from the rows while the list shrinks, with the keyboard open or closed. #595
- Fix: Capped chats that trim old rows from the front keep following the end as new rows arrive. #462

## 3.7.3

- Fix: scrollToOffset and scrollToIndex land at their target even when rows above are measured during the scroll.
- Fix: Pinned sticky headers report their pinned position to measure() after scrolling stops.
- Fix: While following the end on native, a row re-measure or a taller viewport now lands at the new end in the same pass instead of a frame later.
- Fix: Ignore NaN item measurements from Fabric measure(), which could loop until "Maximum update depth exceeded".
- Fix: On web, rows inside a CSS-transformed (scaled) ancestor are measured at their layout size, so they no longer keep a scaled size and leave gaps.
- Fix: With minimumViewTime, a row becomes viewable only after it has stayed visible for the full time itself. Leaving resets its dwell, and a callback or config replaced during a pending dwell takes effect without another scroll.
- Fix: On web, pressing Home keeps the list at the top when rows are measured during or after the browser's scroll.
- Fix: Native sticky headers no longer add a JS listener to the scroll value, whose removal could race iOS native cleanup when sticky headers, data or the list unmount.

## 3.7.2

- Fix: Preserve web row order and focus, and keep pinned rows updated.
- Fix: End-following, sticky offsets, and edge callbacks after geometry or data changes.
- Fix: Preserve anchors through prepends and prevent duplicate pending edge requests.
- Fix: Keep wheel scrolling responsive.
- Fix: Prevent native geometry corrections from inventing velocity or reversing the render buffer.
- Perf: Reduce rendering work through directional buffers, reused size estimates, and faster initial indexing.

## 3.7.1

- Fix: Loading callbacks respond reliably to data changes and new scroll gestures.
- Fix: Lists preserve scroll positions as rows, insets, and viewport sizes change.
- Fix: iOS lists with `contentInset.top` now rest at and measure from the inset start.
- Fix: Keyboard dismissal and interrupted scrolling no longer cause jumps or doubled movement.
- Fix: Rows stay correctly positioned after items are inserted, removed, or reordered.
- Perf: Lists prepare more rows before the first scroll.

## 3.7.0

- Feat: `LegendListRef` gains `cancelScroll`, `scrollToKey`, `anchorVisibleContent`; state gains `distanceFromEnd`, `isFollowingEnd`.
- Feat: Expose end-following state and allow following only newly appended items.
- Feat: `onUserScroll` reports user scroll gestures.
- Fix: Scroll promises resolve reliably when scrolling finishes or is interrupted.
- Fix: Lists follow new content smoothly and respect users scrolling away from the end. #563 #568
- Fix: Scrolling to the end while closing the keyboard moves smoothly in one motion. #557
- Fix: Row sizing and layout changes preserve visible content and improve viewability accuracy.
- Perf: Recycled lists reuse rows more efficiently and process appended data faster.

## 3.6.0

- Feat: Add `viewPositionFallback` to align oversized items to the start or end of the viewport during initial or programmatic scrolling, while keeping `viewPosition` alignment for items that fit.

## 3.5.0

- Feat: Add `scrollElement` so web lists can share an ancestor element's scrollbar
- Fix: Stopping scrolling keeps rows prepared in the last scroll direction instead of shifting the render buffer backward.
- Perf: Single-column lists do less layout work during initial rendering and scrolling when item sizes and data are unchanged.

## 3.4.0

- Feat: Add `onReady`, called after each initial placement and scroll cycle completes, including cycles restarted by a `dataKey` change.
- Fix: End-following and animated programmatic scrolling now stay aligned through footer, viewport, and native layout changes, while user dragging cancels queued follow requests.
- Fix: `onStartReached` and `onEndReached` callbacks now fire reliably after layout and dataset resets, including short lists and gestures that cross a threshold over multiple events.
- Fix: Numeric `initialScrollIndex` values that target the last row now include the footer when opening at the end.
- Perf: Fast scrolling now prepares rows in the direction you are moving, including upward and end-aligned scrolling, so the next content is ready sooner.

## 3.3.11

- Fix: `scrollToEnd` and `maintainScrollAtEnd` keep reaching the end as content changes, while scrolling away or requesting another position cancels automatic following.
- Fix: Switching datasets cancels old scroll requests so they cannot override the new dataset's initial position.
- Fix: `anchoredEndSpace` shrinks excess blank space as rows are measured instead of waiting for every remaining row.
- Fix: Resizing the chat composer preserves the combined keyboard and composer spacing.
- Fix: Web scroll adjustments no longer leave extra padding at the end of the list.
- Fix: Web row reordering happens sooner when idle and preserves focus, animations, and embedded content state in browsers that support state-preserving moves.

## 3.3.10

- Fix: Changing `dataKey` no longer loses the new dataset's initial scroll position when React retries a render.

## 3.3.9

- Fix: Rows after an item that changes size stay in the correct positions while scrolling

## 3.3.8

- Feat: Add `experimental_hideItemsUntilMeasured` to make items never display at provisional layouts and wait for correct sizing, at the cost of an extra render per recycled row. This fixes cases where slow item renders could display with gaps/overlaps when scrolling up quickly on slow phones.

## 3.3.7

- Fix: Recycled rows no longer briefly show content from the wrong item when data is prepended.

## 3.3.6

- Fix: Animated `maintainScrollAtEnd` follows rapid and first-load content growth, including short `alignItemsAtEnd` lists, and stops when the user scrolls away.
- Fix: Item size changes no longer interrupt momentum scrolling when `maintainVisibleContentPosition` adjusts the scroll position.
- Fix: A numeric `initialScrollIndex` targeting the last item stays at the end when the viewport is measured or resized, while object targets and explicit offsets keep their requested alignment.

## 3.3.5

- Fix: Changing `dataKey` no longer leaves the new dataset invisible. #519
- Fix: `maintainScrollAtEnd` stays pinned as newly inserted rows are measured, and scroll corrections preserve `anchoredEndSpace` padding. #520
- Fix: Programmatic scrolls no longer throw in browsers, get lost when they replace unfinished initial scrolling, or stop working after a previous request is canceled. #518

## 3.3.4

- Feat: `getState().indexByKey(key)` looks up an item’s current index by key.
- Feat: `anchoredEndSpace` now works with standard React Native `LegendList`, including horizontal and RTL lists, and stays accurate after content measurements change. It supports single-column lists only.
- Fix: `maintainScrollAtEnd` continues following content growth unless the user scrolls away.
- Fix: Changing `dataKey` no longer briefly displays stale rows from the previous dataset.
- Fix: Initial scrolling and `scrollToIndex` correctly account for padding, direction, and final-item gaps.
- Fix: Web content-container sizing remains correct when callers provide padding or `content-box` styles.
- Fix: `useRecyclingEffect` and `useRecyclingState` no longer crash outside a `LegendList`. #498
- Fix: Programmatic scrolls settle reliably when superseded, already aligned on iOS, or interrupted by unmounting. #508
-
## 3.3.3

- Fix: Row measurements are applied together in a batch, so item positions don't sometimes move after rendering.
- Fix: `onStartReached` and `onEndReached` no longer bounce between opposite edges during the same scroll gesture after data changes, MVCP adjustments, or residual scroll events.
- Fix: Prepending items with `maintainVisibleContentPosition` was sometimes flashing the wrong items for one frame
- Fix: SectionList sticky headers follow their current positions after section data changes. #445
- Fix: `LegendList` can now be wrapped with `Animated.createAnimatedComponent`.
- Fix: Horizontal web lists keep their calculated content width, so item containers do not shrink when the content is wider than the viewport.
- Perf: Lists reuse inactive containers across item types before creating more, preventing the container pool from growing for every previously seen item type.
- Perf: Reanimated lists skip scroll-offset tracking when neither shared scroll values nor sticky headers need it.

## 3.3.2

- Perf: Recycled rows update their current item without changing the container context, so recycling hooks avoid extra rerenders during scroll.
- Perf: Internal signal hooks recreate subscriptions less often

## 3.3.1

- Perf: Animated `scrollToIndex` and `scrollToOffset` calls now mount the destination rows before native scrolling starts, so long programmatic jumps are less likely to show blank space at the target.
- Perf: Fast scrolling shifts more of the render buffer in the direction of travel and settles back after scrolling stops, so rows ahead of the user are ready sooner without keeping the buffer displaced afterward.
- Perf: Scroll velocity favors recent movement and ignores stale samples, preventing old scroll events from keeping the render buffer pointed in the wrong direction after scrolling slows or stops.
- Perf: On Fabric, row measurements wait for all expected layout-effect measurements before recalculating positions, reducing the number of computations while scrolling quickly.

## 3.3.0

- Feat: Add `dataKey` so apps can tell the list when the current array represents a different dataset, such as switching conversations or feeds without remounting `LegendList`.
- Feat: `experimental_adaptiveRender.onChange` now receives a reason (`initial`, `ready`, or `scroll`) so item components can tell why the render mode changed.
- Fix: Large user scroll jumps render the visible rows first and fill the normal draw distance on the next frame, making long jumps less likely to land on a blank range.
- Fix: `maintainScrollAtEnd` reruns a pending keep-at-end request after the current one settles, so a footer resize and a new message arriving together keep chat-style lists pinned to the end.
- Fix: Replacing data after clearing the list, or changing `dataKey` for a non-empty replacement, resets layout readiness and uses the latest initial scroll target for the new dataset.

## 3.2.0

- Feat: Add `onFirstVisibleItemChanged` so apps can track the item at the top of the viewport without setting up full viewability callbacks.
- Feat: Add `experimental_adaptiveRender.initialMode` for choosing whether adaptive rendering starts in `normal` or `light` mode before the list is ready.
- Perf: On Fabric, replacement container measurements are batched into the same layout pass, so scroll anchoring and item positioning recalculate once instead of once per pending row.

## 3.1.2

- Fix: On Android, end-aligned lists could double apply scroll clamping during MVCP and be slightly underscrolled

## 3.1.1

- Fix: `maintainScrollAtEnd` now stays pinned when a `ListFooterComponent` appears, disappears, or changes size, so chat typing indicators and other dynamic footers do not leave the list slightly above the end. If you use an explicit `maintainScrollAtEnd.on` config, add `footerLayout` to opt into footer size changes.

## 3.1.0

- Feat: Add `experimental_adaptiveRender` prop, with `useAdaptiveRender` and `useAdaptiveRenderChange` hooks, so item components can render a lighter version while the list is moving quickly and return to normal after scrolling slows.
- Feat: Add `setItemSize` to the list ref for updating a known item's measured size directly when its content changes outside normal layout measurement.
- Fix: Web maintainVisibleContentPosition keeps the intended anchor when headers change, browser scroll anchoring runs, or an animated `scrollToEnd` is already in progress. #468 #463
- Fix: `initialScrollIndex` and `initialScrollAtEnd` use the latest initial scroll props when data starts empty and loads later, so lists do not scroll to an old startup target.
- Fix: Changing `gap` now refreshes cached item measurements, and fixed-size rows include the gap in their positions.
- Fix: SectionList sticky headers update after the section data changes. #445
- Fix: Horizontal lists with end alignment now place items at the end instead of ignoring the alignment. #472
- Fix: Lists clear scheduled timers on unmount, preventing delayed adaptive-render or scroll work from running after the list is gone.
- Perf: The first render starts with a smaller draw distance and expands shortly after, reducing offscreen work before the initial content appears.
- Perf: `alignItemsAtEnd` spacer updates cause fewer ScrollView rerenders.
- Types: Export `AdaptiveRender` and `AdaptiveRenderConfig` from the React Native and web type entrypoints.

## 3.0.6

- Fix: KeyboardAwareLegendList now accounts for bottom insets when alignItemsAtEnd is used, so short chat-style lists stay pinned above the keyboard or safe area instead of being pushed too low or leaving extra scroll space.

## 3.0.5

- Fix: clearCaches now rechecks the rows that are already on screen, so resetting the size cache does not leave items stuck in old positions.
- Perf: Scrolling through content that is already rendered now updates viewability with less work.
- Perf: Trimmed repeated work during scrolls, especially around recycled containers, sticky headers, size checks, and viewability.
- Perf: Large and fast scrolls now reuse more of the same scroll state instead of recalculating it in multiple places.

## 3.0.4

- Fix: scrollToEnd now waits for newly committed data before targeting the final item, improving chat-style append-and-scroll flows.
- Fix: Anchored end space waits for measured or fixed tail sizes before reporting readiness, avoiding stale end-space values during append flows.
- Feat: Add anchoredEndSpace.onReady to notify when the anchored tail has authoritative sizing.

## 3.0.3

- Fix: MVCP was getting batched to improve big jumps, but was making scroll worse
- Fix: On native, ignore one-physical-pixel layout measurement noise, preventing unnecessary item size updates from Fabric and native onLayout rounding differences.
- Fix: Average item sizes update correctly when getFixedItemSize returns undefined for only some item types.

## 3.0.2

- Fix: Using viewability was causing scrolling to end to sometimes not update items in view if the JS thread was slammed

## 3.0.1

- Feat: SectionList now supports getFixedItemSize for items, headers, footers, and separators.
- Fix: Non-animated scrollTo calls now precompute the target range before scrolling, preventing temporary blank content around the destination.
- Fix: scrollToIndex was landing at the wrong location on iOS in some scenarios

## 3.0.0

- Feat: Web support
- Breaking: Some of the maintainVisibleContentPosition behavior for preventing jumping while scrolling is now core behavior, and the behavior for maintaining scroll position when adding data is controlled by the prop, which is now disabled by default.
- See https://legendapp.com/open-source/list/v3/migration/

## 2.0.18
- Improvement: KeyboardAvoidingLegendList now supports KeyboardGestureArea with improved interactive behavior

## 2.0.17
- Feat: Add stickyHeaderOffset property to control sticky header positioning
- Feat: Add sticky header backdrop component support
- Fix: Improve KeyboardAvoidingLegendList quality by using animated contentOffset y instead of reanimated scrollTo
- Fix: Initial scroll could sometimes be out of range beyond the ScrollView if some items are much larger than the estimated size
- Fix: Item layout updates now work correctly when container is the exact same size as previous item on old arch

## 2.0.16
- Feat: Add KeyboardAvoidingLegendList component for better keyboard handling integration
- Fix: Stale containers are not being removed and overlap with new data when using getItemType #335
- Fix: Suppress keyExtractor warning when using lazy list mode #330

## 2.0.15
- Fix: Container allocation for sticky headers could duplicate containers, causing rendering issues
- Fix: Sticky positioned components scrolling out of viewport after scrolling distance exceeded 5000

## 2.0.14
- Feat: Add dataVersion prop to trigger re-render when mutating the data array in place

## 2.0.13
- Feat: Allow returning undefined in getFixedItemSize to fall back to estimated size
- Fix: scrollToIndex viewOffset was being subtracted twice, causing incorrect scroll positioning
- Fix: Initial container allocation was not applying maintainVisibleContentPosition calculations
- Fix: updateItemSize was providing full data array to getEstimatedItemSize and getFixedItemSize instead of individual item

## 2.0.12
- Fix: Scroll velocity calculation was sometimes incorrect when item sizes were very different from estimate
- Fix: onScroll while scrolling was updating positions without maintainVisibleContentPosition calculations, which was breaking scroll position maintenance

## 2.0.11
- Fix: Missing React import in a file

## 2.0.10
- Feat: Add onStickyHeaderChange callback for sticky headers
- Fix: Items with a falsy value like 0 were not rendering
- Fix: Column positions sometimes not calculating correctly
- Perf: updateItemsPositions was not breaking early sometimes
- Perf: Changed idCache to be an array instead of a Map for better performance
- Perf: Speed up container reuse lookups

## 2.0.9
- Fix: Improve initialScrollIndex accuracy and reliability

## 2.0.8
- Fix: Data changing sometimes left blank spaces because it was ignoring scroll
- Fix: Toggling between empty and non-empty causing maintainVisibleContentPosition issues

## 2.0.7
- Fix: Layout not working on react-native-macos because of transform instead of position

## 2.0.6
- Fix: updateItemPositions edge case with items multiple screen heights long was breaking the loop too early

## 2.0.5
- Perf: Change updateAllPositions to constrain processing to the scroll range
- Fix: Crash when using snapTo in some environments
- Perf: Change Separator to use useIsLastItem which should reduce the number of times it runs

## 2.0.4
- Fix: Possible crash if refScroller is undefined

## 2.0.3
- Feat: Set activeStickyIndex for usage in getState()
- Revert changes from 2.0.1 and 2.0.2 which were buggy in an edge case

## 2.0.2
- Fix: Performance improvement in 2.0.1 caused a bug in an edge case

## 2.0.1
- Perf: Improve performance in very long lists (bad release)

## 2.0.0
Major version release with significant performance improvements and architectural changes:
- Feat: Complete rewrite of virtualization algorithm for better performance
- Feat: Add sticky headers support via stickyIndices prop
- Feat: Add snapToIndices prop for snap-to behavior
- Feat: Add getItemType prop for better item type handling
- Feat: Add getFixedItemSize prop for items with known fixed sizes
- Feat: Add itemsAreEqual prop to reduce re-rendering when data changes
- Feat: Expose positions in getState()
- Feat: Add enableAverages prop to control average size calculations
- Feat: Add viewOffset option to scrollToEnd
- Feat: Improve maintainScrollAtEnd with more granular options
- Feat: Add ref function to enable/disable scroll processing
- Feat: Support lazy rendering directly in LegendList component
- Perf: Optimize container positioning using transform instead of absolute positioning
- Perf: Improve scroll buffering algorithm with directional bias
- Perf: Enable batched updates for better rendering performance
- Perf: Optimize container allocation and reuse algorithms
- Perf: Improve average item size calculations
- Fix: Improve maintainVisibleContentPosition reliability
- Fix: Better handling of data changes and scroll position maintenance
- Fix: Improve initial scroll positioning accuracy
- Fix: Better handling of padding changes
- Fix: Resolve various edge cases with container recycling
- Fix: Improve viewability calculations

## 1.1.4
- Feat: Add sizes to getState()

## 1.1.3
- Fix: scrollToEnd was not always setting `viewPosition: 1` correctly

## 1.1.2
- Fix: Adding items in a list with item separators had a small layout jump as the previously last item re-rendered with a separator

## 1.1.1
- Fix: scrollTo accuracy when paddingTop changes

## 1.1.0
- Feat: Add LazyLegendList component for virtualizing regular children
- Feat: Support initialScrollIndex with viewOffset and viewPosition
- Feat: Add estimatedListSize prop for better initial size estimation

## 1.0.20
- Types: Fix type of ref in Reanimated LegendList

## 1.0.19
- Fix: scrollToEnd not including footerSize

## 1.0.18
- Feat: Add a useListScrollSize hook
- Fix: Support renderItem being a function component
- Fix: scrollToEnd being incorrect by the amount of the bottom padding

## 1.0.17
- Fix: initialScrollIndex not taking header component size into account
- Fix: PaddingAndAdjust for ListHeaderComponent
- Fix: ignore alignItemsAtEnd when the list is empty

## 1.0.16
- Fix: isAtEnd was going to false when overscrolling
- Fix: refreshControl not being top padded correctly
- Fix: type of useLastItem hook
- Fix: header component was not displaying if a list had no data
- Fix: scrollToIndex logic that fixes scroll after items layout was not using viewPosition/viewOffset
- Fix: Improve scrollToIndex accuracy
- Fix: Improve scrollToEnd accuracy

## 1.0.15
- Feat: Add a useIsLastItem hook
- Feat: Support horizontal lists without an intrinsic height, it takes the maximum height of list items
- Feat: Add onLoad prop
- Fix: maintainVisibleContentPosition not working on horizontal lists
- Perf: scrollForNextCalculateItemsInView was not taking drawDistance into account correctly
- Perf: Improved the algorithm for allocating containers to items
- Perf: Use useLayoutEffect in LegendList if available to get the outer ScrollView layout as soon as possible

## 1.0.14
- Fix: A container changing size while inactive but not yet recycled could potentially overlap with elements onscreen if large enough

## 1.0.13
- Fix: Missing React import in ListHeaderComponentContainer crashing some environments
- Fix: `initialScrollIndex` was off by padding if using "padding" or "paddingVertical" props

## 1.0.12
- Fix: Initial scroll index and scrollTo were not compensating for top padding
- Fix: Removed an overly aggressive optimization that was sometimes causing blank spaces after scrolling
- Fix: Adding a lot of items to the end with maintainScrollAtEnd could result in a large blank space
- Fix: ListHeaderComponent sometimes not positioned correctly with maintainVisibleContentPosition
- Fix: Gap styles not working with maintainVisibleContentPosition

## 1.0.11
- Fix: scrollTo was sometimes showing gaps at the bottom or bottom after reaching the destination

## 1.0.10
- Fix: Removed an optimization that only checked newly visible items, which could sometimes cause gaps in lists
- Fix: Scroll history resets properly during scroll operations, which was causing gaps after scroll
- Fix: Made scroll buffer calculations and scroll jump handling more reliable

## 1.0.9
- Fix: Use the `use-sync-external-store` shim to support older versions of react
- Fix: Lists sometimes leaving some gaps when reordering a list
- Fix: Sometimes precomputing next scroll position for calculation incorrectly

## 1.0.8
- Perf: The scroll buffering algorithm is smarter and adjusts based on scroll direction for better performance
- Perf: The container-finding logic keeps index order, reducing gaps in rendering
- Perf: Combine multiple hooks in Container to a single `useArray$` hook

## 1.0.7
- Fix: Containers that move out of view are handled better

## 1.0.6
- Fix: Average item size calculations are more accurate while scrolling
- Fix: Items in view are handled better when data changes
- Fix: Scroll position is maintained more accurately during updates

## 1.0.5
- Fix: Fast scrolling sometimes caused elements to disappear
- Fix: Out-of-range `scrollToIndex` calls are handled better

## 1.0.4
- Fix: Container allocation is more efficient
- Fix: Bidirectional infinite lists scroll better on the old architecture
- Fix: Item size updates are handled more reliably
- Fix: Container reuse logic is more accurate
- Fix: Zero-size layouts are handled better in the old architecture

## 1.0.3
- Fix: Items that are larger than the estimated size are handled correctly

## 1.0.2
- Fix: Initial layout works better in the old architecture
- Fix: Average size calculations are more accurate for bidirectional scrolling
- Fix: Initial scroll index behavior is more precise
- Fix: Item size calculations are more accurate overall

## 1.0.1
- Fix: Total size calculations are correct when using average sizes
- Fix: Keyboard avoiding behavior is improved for a smoother experience

## 1.0.0
Initial release! Major changes if you're coming from a beta version:

- Item hooks like `useRecyclingState` are no longer render props, but can be imported directly from `@legendapp/list`.
