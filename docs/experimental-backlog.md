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

The investigation reached its 30-minute limit. Before recommending general editor adoption, repeat with the same named block, selection and window sizes. Check when the resize reaches the list independently of the next accessibility action. Physical trackpad momentum and thumb dragging also remain unverified.

## Measured row appends on web

At `8cb88c8bd`, twelve single-item appends to a 100,000-row array after a measured scroll used an extra 18.7 ms of paired process CPU against `005fa3f1` and 25.5 ms against `4c50ed9ef`. Each append waits for two animation frames and checks the anchor. Across 120 operations per arm in each comparison the median was 33.3 ms and the maximum was at most 35.4 ms. This bounds the observed delay in this fixture only. The collection path had no corresponding CPU penalty.

Heap drops during append became more frequent after the scroll began measuring all rows. A GC trace would be needed to attribute that CPU difference. If a real append workload stalls, capture the allocation and collection timeline across the preceding scroll as well as the edits.

## iOS momentum after a reversal

In the [uneven chat gesture test](experimental-adoption.md#ios-scroll-coverage), the second drag started during momentum from the first. In two of four rewrite trials, one on each native adapter, the app received two consecutive `onMomentumScrollEnd` callbacks after the second drag. The other two trials and all four synchronous trials received one. With a pause between swipes every drag had its own momentum-end callback.

A follow-up iOS Fabric trace reproduced two duplicate callbacks in twelve rewrite trials. In both cases the list wrote a nonanimated offset correction while momentum settled. Fabric emitted one end event for the gesture and a second at the corrected offset. Synchronous used native content anchoring for the same adjustment.

Commit `ea6d23cce` filters a matching correction after momentum closes. On the same iOS Release simulator, zero of twelve rewrite trials delivered duplicates after the fix. In two of those trials the native pair still arrived and the app received one callback. Each set of four synchronous trials also had zero duplicates. The [coverage checks](experimental-adoption.md#ios-scroll-coverage) passed throughout.

The filter also runs on Android, where the event sequence needs verification. A correction that produces no event can leave its offset recorded until another drag or write. Include a caller animation ending at that offset in future checks.
