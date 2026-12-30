# Independent viewport follow-ups

Use this list for issues that can wait until after the [adoption decision](experimental-adoption.md). Record the behavior, supporting evidence and what would make it worth revisiting.

- **Buffer refill after reversing direction.** Twenty two-row moves rendered 43 distinct items. Three were ahead of the viewport. An earlier change improved command latency but increased CPU use. Revisit if matched expensive-row scrolling shows worse coverage or latency. See the [experiment](experimental-viewport.md#deferred-follow-up-on-expensive-rows).
- **Remaining sticky slot renders.** Changes in the next header's offset can move the current header's push boundary. Revisit only if the [slot breakdown](experimental-viewport.md#what-the-app-a-slot-counter-measures) shows notifications without a changed input or a visible regression.

## App A history loading

In the iOS Debug chat, pause the publication of older messages near the beginning of the list. Track the same visible message before and after releasing the page, then inspect the date headers after three seconds without scrolling.

- **Anchor drift.** In two launches each, the first two pages moved the anchor down 24.0–24.2 points on the candidate and 23.9 points on synchronous. The third page moved it 24 points on the candidate. Neither synchronous run settled in time to measure that page.
- **Date headers.** After history loaded, date pills overlapped message bubbles while leaving gaps in the list. Both builds showed the issue until the next scroll.

Investigate these together when addressing pagination on both implementations. Reopen the adoption assessment if a controlled comparison shows a worse outcome on the candidate.

## Markdown resize

After editing and selecting text in the full Release scenario at `ca359ed1c`, narrowing, widening and restoring the window moved the focused block up about 192 points. It stayed visible. Synchronous restored the original position, but the two lists had landed on different blocks after a separate jump to 100% and back. In the isolated resize the candidate moved 25 points on narrowing and returned exactly on restore.

When only the width changes in a measured single-column list, the viewport now keeps old heights as estimates and asks mounted rows for their new heights. This keeps the first visible row in place while wrapped text reflows. Fixed-size callbacks and grids still recompute their layouts. The [regression tests](../__tests__/experimental/Viewport.test.ts) cover a partially visible block, a paragraph much taller than the viewport and a responsive grid.

In isolated macOS Release copies of Markdown at Legend Apps `3990de35`, edit block B1202 of the same 2,401-block document, select `-test` and resize the window through widths of 1,000, 640, 1,500 and 1,000 points. The synchronous list (`4c50ed9ef`) held the paragraph at 116 points. The rewrite at `20157e012` moved it from 117 to 142 and back to 117. Keeping the old heights as estimates held it at 117 throughout. Typing after restoring the window replaced the selection.

In the longer sequence, visit the end, jump back to the middle, edit B1180 and move the caret into B1181. The top visible block stayed within half a point of its starting position. Text above B1181 wrapped as the window narrowed, moving B1181 from 787 to 837 points. Widening and restoring returned it to 787 with the caret at character 207. The long run preceded the guard that limits the change to single-column lists. Both runs used the original app source. Physical trackpad momentum and thumb dragging remain unverified.

The indexed Markdown trial at Legend Apps `58aa0290` selected six characters at offset 144 in B1202. Across the same widths the paragraph moved 192 → 481 → 306 → 306 pt before the fix and 192 → 217 → 192 → 192 pt with `381a8d422`. Synchronous moved 193 → 192 → 193 → 193 pt. The rewrite held the first visible block within 0.1 pt while text above the selection wrapped. The selection survived, typing replaced it and Enter moved focus to the new block.

## Markdown caret after two jumps

In the same Release document, set the scrollbar to 0.50062 and then 0.50032. Click 60 pt from the left and 10 pt from the top of B1202. Synchronous puts the caret at character 7. With the original native editor, the rewrite placed it at 140, the paragraph end. Typing ten characters advances it to 150. A single jump to 0.5 followed by the same relative click gives 7 and then 17 on the rewrite.

The failure followed the rewrite JavaScript when swapping the two bundles between native executables. It also occurred with the original Markdown source. Waiting longer, rounding recycled positions and disabling recycling each failed to correct the click. The JavaScript trace showed that pinning B1202 after the short reverse scroll brought three more blocks into the buffer. Their heights were 144, 58 and 58 pt against an estimate of 274.625 pt each. During editor activation the row moved up 564 pt before the scroll view corrected its offset. Converting the original window point at that moment clamped the click to the bottom of the paragraph.

Legend Apps `e66f38a5` saves the point in block coordinates at mouse-down. The isolated macOS Release editor with the same JavaScript bundle still measured the three rows and now placed the caret at 7, then 17 after typing. The traced and uninstrumented runs agreed. A deliberate click at the end still produced 140. The selection survived resizing, and the typed text and split appeared in the correct place. The AppKit lifecycle test covers both a caret and a word selection when the row moves before the input mounts.

The rewrite now keeps the current window when only `alwaysRender` changes, all requested rows are mounted and no row held solely by a pin needs releasing. After the 128 pt reversal the existing 137 pt buffer was enough. Pinning B1202 used to refill it to 375 pt, which triggered the three measurements. In the repeated macOS Release trace, rows 1198–1205 stayed mounted, the pin triggered zero measurements and B1202 stayed at content y = 329403 pt throughout activation. Both versions of the native editor placed the caret at 7 and then 17 with the new list bundle. The native fix remains useful when an actual layout change moves a block during activation. In a separate resize after the click, the paragraph returned 2 pt low once and exactly in two repeats. Selection, replacement and splitting passed in all three runs.

## Measured row appends on web

At `8cb88c8bd`, twelve single-item appends to a 100,000-row array after a measured scroll used an extra 18.7 ms of paired process CPU against `005fa3f1` and 25.5 ms against `4c50ed9ef`. Each append waits for two animation frames and checks the anchor. Across 120 operations per arm in each comparison the median was 33.3 ms and the maximum was at most 35.4 ms. This bounds the observed delay in this fixture only. The collection path had no corresponding CPU penalty.

Heap drops during append became more frequent after the scroll began measuring all rows. A GC trace would be needed to attribute that CPU difference. If a real append workload stalls, capture the allocation and collection timeline across the preceding scroll as well as the edits.

## iOS momentum after a reversal

In the [uneven chat gesture test](experimental-adoption.md#ios-scroll-coverage), the second drag started during momentum from the first. In two of four rewrite trials, one on each native adapter, the app received two consecutive `onMomentumScrollEnd` callbacks after the second drag. The other two trials and all four synchronous trials received one. With a pause between swipes every drag had its own momentum-end callback.

A follow-up iOS Fabric trace reproduced two duplicate callbacks in twelve rewrite trials. In both cases the list wrote a nonanimated offset correction while momentum settled. Fabric emitted one end event for the gesture and a second at the corrected offset. Synchronous used native content anchoring for the same adjustment.

Commit `ea6d23cce` filters a matching correction after momentum closes. On the same iOS Release simulator, zero of twelve rewrite trials delivered duplicates after the fix. In two of those trials the native pair still arrived and the app received one callback. Each set of four synchronous trials also had zero duplicates. The [coverage checks](experimental-adoption.md#ios-scroll-coverage) passed throughout.

The filter also runs on Android, where the event sequence needs verification. A correction that produces no event can leave its offset recorded until another drag or write. Include a caller animation ending at that offset in future checks.
