# Viewport regression inventory

Use [the run guide](experimental-checks.md) for commands, fixture setup and capture formats. This inventory tracks the behavior each test can observe. A model test can check where rows should be. Only a presented frame can show that the user saw them there.

- **Replayed** means the current assertion failed with earlier source and passed with the fixes. The revision names below identify the earlier source. A trailing `^` selects the parent of a fix.
- **Guard** means the assertion protects an outcome without a verified failure on that earlier source.
- **Device** and **browser** checks need their own runners. The normal Bun suite does not launch them.

## v3 compatibility audit

The [v3 parity tests](../__tests__/viewport/V3Parity.test.tsx) cover changes from v3.10.0 through `4987fb42e`. Run `bun test ./__tests__/viewport/V3Parity.test.tsx`. All cases now run as ordinary assertions.

| Area | What v4 preserves |
| --- | --- |
| Visible rows | Explicit start and end anchors work for insertions and resizes. An end-aligned following list preserves the bottom row even when reading older items. If all visible keys disappear, the row touching the lower boundary can hold the position. |
| Header and footer | The initial native commit measures both edges. Disabling size anchoring also disables compensation for later header growth. |
| Shared web scroll | A sibling measuring 100 estimated 50 px rows in the first commit sees 5,000 px of content. Hidden rows keep their sizes and visible empty rows can measure zero. |
| Empty list fill | With a known viewport and `showImmediately`, the first commit with data contains the initial rows. |
| Dataset replacement | Changing `dataKey` restarts the delay before the render window expands. |
| Slot reservation | The initial iOS pool accommodates expansion from 5 to 35 rows without mounting extra slots. |

The platform checks exercised the fixes on an iOS 26.5 simulator and Android emulator. During four iOS Safari swipes, keyed prepends retained the offset correction through drag and momentum. Like v3, compensating for an insertion can interrupt the gesture.

A native Release fixture jumped near the end of 100,000 rows of 50.25 points each and inserted rows twelve times with an end anchor. The tracked row finished 0.33 points from its starting position on iOS and at the same position on Android. Android had up to 1 dp of transient movement. The first layout measured an 81 point header and a 35 point footer to within device rounding. These checks preceded the separate fallback for removing all visible keys.

## Where the historical failures reproduce

| Finding | In-repository test and invariant | Earlier source or scope |
| --- | --- | --- |
| A same-size edit kept the old row type | [Shared behavior](../__tests__/viewport/SharedBehavior.test.tsx) checks the item and type together. [Data source](../__tests__/viewport/DataSource.test.ts) checks a released placeholder returning with its loaded type, slot and height. [Chromium](../example-web/tests/viewport-list.mjs) checks the loaded type after a prepend | Replayed both Bun cases on `c1d7a1a6f`. The browser case is a guard |
| A left scrollbar press let an animation continue to its destination | [Browser motion](../__tests__/viewport/BrowserMotion.test.tsx) distinguishes each track from the border and content. [Trusted input](../example-web/tests/input/input.mjs) holds a real press on each track until the jump should have stopped | Replayed on `c1d7a1a6f`. The left track let the jump reach 52,000 px |
| Appending after a distant seek extracted every visible key | [Geometry](../__tests__/viewport/Geometry.test.ts) limits extractor calls to one per column, checks an index-dependent key after a replacement and prepend, and replaces one entry among 1,000 cached keys | Replayed on `c1d7a1a6f` with 20 and 40 calls. The warm cache case made 1,000 calls on `618d01e89` |
| Review Files landed hundreds of rows short on jump two and on the return to the end | [AppRegressions, Review Files][app] checks row 1470, both ends, an intervening parent render, changes in callback and array identity, and iOS content height | Replayed on `cc2928dca`, five variants failed |
| Legend AI lost the top message as older pages measured | [Chat preserves][app] loads eight pages of 35, comparing the key within 2 pt both before and after measurements. Offsets 9 and 10 straddle the padded edge | Replayed on `cc2928dca`, fixed by `8a830decd` |
| Legend AI lost the middle of the transcript on window shrink | [Paged transcript][app] loads 315 messages, finds index 157, resizes three times, reports the prior offset and remeasures. The row must remain visible within 2 pt | Replayed on `914ce8de6` and `d2b57a36c^` when the app replaces the array during reflow. Stable array passed. Both pass at `d2b57a36c` |
| Legend AI lost the last message when the window shrank | Run `bun benchmarks/independent/check-transcript.mjs path/to/transcript/list-probe.json` on a transcript run with resize enabled. The final index must stay visible within 2 pt of the end. The sidebar has no end-following contract. | Both orders lost 140 pt at `4c847c698`. The [macOS transcript test][native] replays a rounded report of the old offset before the end correction lands and checks a subsequent append and scrollbar move. The real client at `d124e5bd1` kept the last message visible with zero gap at all three sizes. |
| Settings selected another page after reflow and a refresh | [Settings keeps page 15][app] releases measurement pins, changes width and supplies an equivalent array | Replayed on `cc2928dca` with a width change. The control passed |
| App A chat centering, variable-height bottom jumps and native end requests drifted on the first attempt | [First and repeat jumps][app] grows the target or the preceding row by 60. [Controls][controls] covers replacement, cancellation, key moves and stale acknowledgements | Four of six alignments failed at `cc2928dca`. All six passed at `8d5056e73` |
| App A media needed a second scroll | [Media grid][motion] grows the last pair in a two-column grid. One scroll must advance from 2000 to 2125, then release when the reader scrolls away | Replayed on `2fa81c829^`, exactly 125 px short |
| App feed New activity stopped mid-animation | [Browser scroll owns the offset][motion] and [measured-end Chromium scenario][chrome] require no competing correction, then restoration of normal anchoring | Ownership replayed on `2fa81c829^`. Trusted input coverage remains separate below |
| Markdown focus, typing and resizing displaced text | [First visible block and tall paragraph][viewport], [editor wrapping][app] and [native pinning][native] check the visible anchor, positions on either side of the edit and renders | Resize replayed on `b8f64f7e4^`, pinning on `f174cab06^`. Wrapping is a guard against the synchronous editor's 25 pt shift. Native caret hit testing needs the editor |
| Markdown scroll thumb and padding made a jump stall | [AppKit coverage](../__tests__/tooling/PreparationSource.mm) checks the final viewport, clamp and row gaps. [Native scrollbar coverage][native] excludes intentional top and bottom space | Padding replayed on `02aff622c^`. The AppKit test requires macOS |
| Markdown lost the last block after wheeling to the end and narrowing the window | [Markdown editor][native] uses an indexed 2401-block source and four width changes. [Queued end][viewport] distinguishes a delayed report from a real scroll up | Replayed on `7de932b95^`. Block 2399 was last instead of 2400 |
| Markdown split mounted and rendered too many rows | [Split scenarios](../__tests__/viewport/MarkdownSplit.test.tsx) bound the window, mounted pool and renderer calls for jumps and two new blocks | Two failures replayed on `e23311301` |
| Markdown direction changed on size corrections. Offscreen rows remounted on the way back | [Buffer direction][viewport] and [released and mixed-type cells][native] check direction, a genuine reversal and zero new mounts on warm legs | Direction replayed on `674ebce04^`. Mount counts guard the work. Full-process instructions and footprint require a Release run |
| Large documents built an index on a single far lookup or scanned it on every pinned edit | [KeyLookup](../__tests__/viewport/KeyLookup.test.ts), [indexed storage](../__tests__/viewport/DataSource.test.ts), [Code and Markdown][native] check reads, relocation and transactions | Two lookup failures replayed on `a9ddb1607^` |
| Long fixed seeks stalled. Fractional offsets selected the preceding row and moved the target 125 pt | [Geometry](../__tests__/viewport/Geometry.test.ts) checks a long alternating prefix and the inverse at each row start. [Viewport][viewport] measures the preceding row | Replayed on `0e5accb58^` and `bceaf00fa^` respectively |
| iOS opening chat exposed the beginning. A reversal sent a duplicate momentum end | [Native dropped initial write and momentum end][native] check visibility through the wait and one real callback | Replayed on `5ab815fb2^` and `6ba2d8683^` |
| Overlapping native jumps left the physical screen uncovered | [Navigation](../__tests__/viewport/Navigation.test.tsx) covers four acknowledgement orderings, including a report during jump three | All four replayed on `4105cc960^` |
| Refresh spinner overlapped padding on Android | [Refresh indicator][native] checks built-in and custom controls with top padding | Replayed on `26d3adbd8^`. This checks placement only |
| Hidden web rows lost their cached size. Integration imports or custom hosts failed | [Web observer and host tests][web], [bundle entry tests](../__tests__/viewport/Bundle.test.js) and [browser fixtures](../example-web/tests/viewport-fixtures.mjs) | Guards for hidden versus visible zero-height rows and integration support |
| End during a browser smooth scroll briefly went backwards in an app feed | [Queued frame][motion] delivers the pending browser frame after End. The first frame cannot reverse. [Chromium](../example-web/tests/input/input.mjs) also checks interruption with trusted keys | Replayed on `07be66419^`. The app showed a 213 px reversal |
| A new feed page arrived during a fast scroll, causing dropped rows to render twice | [Page arrival][web] traverses three pages in 400 px steps and checks the final item and the render history | Replayed on `0885b0265^`. A new request must also wait for the user to finish a jump |
| Minification broke the controller row estimate | [Production controller test](../__tests__/viewport/ControllerBuild.test.tsx) builds both public and independent entries and reads the property received by the adapter | Replayed on `1b91c4584^` |
| A distant Android jump restarted the animation on each measurement | [Native glide](../__tests__/viewport/AndroidRetarget.test.tsx) checks a single glide, the final target and drag takeover during preparation and motion | Also score coverage throughout the jump on Android |
| Android could show the old rows at a new native offset | [Window delivery](../__tests__/viewport/NativeWindow.test.tsx) checks command preparation on supported controllers. The [Release probe](../scripts/viewport/native-window/README.md) checks observed, quiet and fallback jumps, including superseded destinations | The raw feed jump exposed a full-height gap in 1 of 22 draws before command preparation. The follow-up covered all 25 draws |

### Verify motion between settled positions

| Failure | Regression check |
| --- | --- |
| A browser paint briefly overlapped two incoming app feed rows. A reversal could then expose the other edge. | The [trusted input suite](../example-web/tests/input/input.mjs) compares consecutive row edges after painting a smooth scroll. Check its `smooth-native-seams` result alongside the focused input and reversal cases. |
| Android dropped the source window before the native offset changed. The destination itself was correct. | [Navigation](../__tests__/viewport/Navigation.test.tsx) holds the old and new rows through acknowledgement. The [native window fixture](../scripts/viewport/native-window) samples measured jumps as well as flings. Its [recording check](../benchmarks/independent/android/stages.py) assigns gaps to the adapter mode and phase, including gaps missed by native callbacks. |
| Without a controller, two fast scroll steps could pass the last mounted row. | The [Android walk](../__tests__/viewport/AndroidObservedWalk.test.ts) bounds coverage, mounted rows and publications during a direct walk. It also replays approximate measured offsets from a Release fling. Confirm the actual frame coverage on device. |
| Tall editor documents placed adjacent lines one or two points apart or on top of each other. | [iOS precision](../scripts/viewport/ios/precision.js) checks the placement and hit target of 21 pt lines around the float precision boundary. The translation used on iOS gives incorrect accessibility frames on macOS. Keep testing macOS line positions on the large document independently. |

## Consumer-owned behavior

A consumer test exercises the actual invalidation or data publication. Keep the List test independent of the app and its dependencies.

| Consumer | Consumer test | List check and limits |
| --- | --- | --- |
| App B Home | An app test checks unchanged descriptor identity and holder data. The parent lacks the helper used by the test | [Home holder details][work] allows 21 initial calls and two changed rows among 23 tokens. The app previously used 42 calls. This is a guard using the corrected props |
| App B Web feed | An app test checks the old last divider after pagination and reaction isolation | [300-row feed sweep][web] allows one call per row, one for the reaction and no position change. The fixed-size model also passes on `914ce8de6`. Real query and divider behavior belongs in the consumer |
| Music selection | `__tests__/selectLegendList.test.tsx` checks the actual checkmarks after two picks, deselection and an external selection change | Both cases failed on `b7ee585^` and passed at `b7ee585`. Zero list renders can be correct when the checkbox subscribes directly |
| Kitchen Sink Markdown Parser | `apps/test-kitchen-sink/tests/markdownParserDataSource.test.ts` checks publication order and fresh payloads under retained block IDs | Both failed on `0b838561^` and passed at `0b838561`. The failing app bundled the older parser |
| Legend AI stale bubble | Check the committed text and the accessibility text against visible message keys in the running transcript | [Recycled transcript][native] verifies the same cell shows 442 then 562, including its recycled state. It also passed at `914ce8de6`. The lone screenshot remains unconfirmed |

Two earlier reports were test setup errors. The apparent 8 px transcript gap was the content inset. Review's six type errors went away when the check preserved the consumer's relative dependency links.

## Platform checks and outstanding failures

- **Work and position.** [Edit budgets and nested recycling][work] limit fixed size calls after a distant seek to four mounted windows for each prepend, append and update in one and two columns. An independent assertion checks index-dependent sizes and changes to the payload. Only an explicit shared data key may carry a horizontal offset across parents. [End following][motion] resumes after a landing 26 or 50 px short. A 51 px gap and an intentional reversal must keep the reader in place. All nine previously failing assertions now pass.
- **Browser.** [Trusted inputs](../example-web/tests/input/input.mjs) compare plain-scroller movement, direction, cancellation, focus and painted edges. At `2f4ee9495` all 29 cases passed on the rewrite in Chrome 158. They include PageUp, Shift+Space, interrupting a jump, smooth scrolling, resuming small steps, End, growing rows and horizontal RTL input. Repeat the recorded run after changes to scroll or paint. A geometry assertion alone cannot detect a missed paint.
- **Native timing and coverage.** [Velocity tests](../__tests__/viewport/NativeVelocity.test.tsx) distinguish samples captured on native from React commits. [Release window probes](../scripts/viewport/native-window/README.md) check physical alignment and coverage along with what a listener receives, including the configuration without a listener.
- **iOS.** [Jump captures](../scripts/viewport/ios/coverage.js) and the [scorer tests](../__tests__/viewport/JumpCoverage.test.ts) check one missed refresh and sticky coverage, including a 34 ms stall. [App cases](../scripts/viewport/ios/appCases.js) cover mixed files and chat. [Integrations](../scripts/viewport/ios/integrations.jsx) and [scoring](../scripts/viewport/ios/score.py) check sticky pinning, recycled layout animation displacement, keyboard, RTL pixels, ordered labels, startup and one refresh callback. The callback recovered after preserving overscroll during a pull. Actual screen-reader navigation and announcements remain manual.
- **Android.** The [fixture](../benchmarks/independent/android/fixture.tsx), [log scorer][android] and [recording scorer](../benchmarks/independent/android/present.py) check nested coverage, flings, eleven animated targets at motion end and after settling, and the streamed tail. Check the measured target position even when an adjacent row is partially visible. In a Release recording after the glide change, no gaps appeared in 64 walk frames or 349 jump frames. Check raw jumps through the underlying scroll view separately in the memory feed. Older native builds cannot hold the command while the new rows mount.
- **Android pull to refresh.** The [Release fixture](../scripts/viewport/android/refresh.js) compares list and content padding with default and custom controls. The [device runner](../scripts/viewport/android/run-refresh.sh) captures one real pull per case. The [pixel check](../scripts/viewport/android/refresh.py) expects exactly one callback and a spinner centered 124 ± 3 dp from the cyan list boundary. The old regression placed it 60 dp too high.
- **Application and host measurements.** App startup, editor text drawing, native scrolling with real input, synthetic feed versus real chat memory, and full process CPU require matched runs. A count or geometry test does not certify any of those. [App scenarios](../__tests__/viewport/AppScenarios.test.ts) and [shared behavior](experimental-shared-tests.md) cover common successful controls.

## Work limits and replay

The limits below are regression alarms for the named fixtures. They are not general performance promises. Score both alternating orders on the same host before interpreting timing. Keep benchmark JSON and recordings outside the repository.

- The million-row browser run also checks 48 jumps spaced 20,000 rows apart. The requested row must start at the top and the bottom edge must hit a row on the first frame. At `4c847c698`, jumps 35–48 failed in all three modes in both orders. Past 2²⁴ CSS pixels, Chrome missed hit tests in the translated layer even when the row rectangles were correct. The [browser regression](../example-web/tests/viewport-list.mjs) checks each of 480 vertical pixels on jumps and small steps around the boundary. With the inner layer positioned by layout at `9d5d1a56c`, all 288 jumps passed the first-frame check in the same two orders.
- [Browser scorer](../benchmarks/independent/check-work.mjs) allows 32 mounted rows and renders on initial load, 48 for the grid. The 60-frame pass must have zero misses and at most 300 renders, 420 for the grid. With 256 windows, allow 80 mounted rows, 24 renders per 20-row step, zero late moves, 512 KiB more retained on repeat and 1 MiB above warm after disposal. The list must be released. A paired slowdown must exceed 25% plus 4 ms for first commit or 20 ms for scroll CPU in **every** round of at least two. Inconsistent slowdowns still warrant inspection of raw samples. [Scorer tests](../__tests__/viewport/BenchmarkScores.test.js) include incomplete data, work, timing and retention failures. Run [fixed edit scoring](../benchmarks/independent/check-fixed-edits.mjs) separately.
- [Android scorer][android] allows 18, 4 and 96 rewrite renders for chat mount, prepend and stream, and 20 mounted rows. The measured counts were 12, 2 and 72, with at most 15 mounted. An interaction marked quiet must settle the return from the end to row 1000 in 1200 ms including 500 ms of required stillness. This is a provisional target for the Release emulator. The observed 1430 ms exceeds it. Missing load information disables this timing check. [Offline tests](../benchmarks/independent/android/test_scores.py) check both paths.

To reproduce a historical comparison, keep today's tests, configuration and dependencies in an isolated copy. Replace only its `src` directory with `git archive <revision> src` extracted at the copy root. For example, run `bun test --isolate __tests__/viewport/AppRegressions.test.ts -t 'paged transcript'` with `d2b57a36c^` and then `d2b57a36c`. Check the failing assertion and the passing control. A missing module, unmatched filter or setup error is insufficient evidence. When fixing an open case, retain its assertion and remove only its known-failure marker.

[app]: ../__tests__/viewport/AppRegressions.test.ts
[chrome]: ../example-web/tests/viewport-list.mjs
[controls]: ../__tests__/viewport/Controls.test.ts
[motion]: ../__tests__/viewport/BrowserMotion.test.tsx
[native]: ../__tests__/viewport/LegendList.native.test.tsx
[viewport]: ../__tests__/viewport/Viewport.test.ts
[web]: ../__tests__/viewport/LegendList.web.test.tsx
[work]: ../__tests__/viewport/RegressionBudgets.test.tsx
[android]: ../benchmarks/independent/android/summarize.py
