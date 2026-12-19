# Viewport regression inventory

Use [the run guide](experimental-checks.md) for commands, fixture setup and capture formats. This inventory tracks the behavior each test can observe. A model test can check where rows should be. Only a presented frame can show that the user saw them there.

- **Replayed** means the current assertion failed with earlier source and passed with the fixes. The revision names below identify the earlier source. A trailing `^` selects the parent of a fix.
- **Guard** means the assertion protects an outcome without a verified failure on that earlier source.
- **Device** and **browser** checks need their own runners. The normal Bun suite does not launch them.

## Where the historical failures reproduce

| Finding | In-repository test and invariant | Earlier source or scope |
| --- | --- | --- |
| Review Files landed hundreds of rows short on jump two and on the return to the end | [AppRegressions, Review Files][app] checks row 1470, both ends, an intervening parent render, changes in callback and array identity, and iOS content height | Replayed on `cc2928dca`, five variants failed |
| Legend AI lost the top message as older pages measured | [Chat preserves][app] loads eight pages of 35, comparing the key within 2 pt both before and after measurements. Offsets 9 and 10 straddle the padded edge | Replayed on `cc2928dca`, fixed by `8a830decd` |
| Legend AI lost the middle of the transcript on window shrink | [Paged transcript][app] loads 315 messages, finds index 157, resizes three times, reports the prior offset and remeasures. The row must remain visible within 2 pt | Replayed on `914ce8de6` and `d2b57a36c^` when the app replaces the array during reflow. Stable array passed. Both pass at `d2b57a36c` |
| Settings selected another page after reflow and a refresh | [Settings keeps page 15][app] releases measurement pins, changes width and supplies an equivalent array | Replayed on `cc2928dca` with a width change. The control passed |
| App A chat centering, variable-height bottom jumps and native end requests drifted on the first attempt | [First and repeat jumps][app] grows the target or the preceding row by 60. [Controls][controls] covers replacement, cancellation, key moves and stale acknowledgements | Four of six alignments failed at `cc2928dca`. All six passed at `8d5056e73` |
| App A media needed a second scroll | [Media grid][motion] grows the last pair in a two-column grid. One scroll must advance from 2000 to 2125, then release when the reader scrolls away | Replayed on `2fa81c829^`, exactly 125 px short |
| App feed New activity stopped mid-animation | [Browser scroll owns the offset][motion] and [measured-end Chromium scenario][chrome] require no competing correction, then restoration of normal anchoring | Ownership replayed on `2fa81c829^`. Trusted input coverage remains separate below |
| Markdown focus, typing and resizing displaced text | [First visible block and tall paragraph][viewport], [editor wrapping][app] and [native pinning][native] check the visible anchor, positions on either side of the edit and renders | Resize replayed on `b8f64f7e4^`, pinning on `f174cab06^`. Wrapping is a guard against the synchronous editor's 25 pt shift. Native caret hit testing needs the editor |
| Markdown scroll thumb and padding made a jump stall | [AppKit coverage](../__tests__/tooling/PreparationSource.mm) checks the final viewport, clamp and row gaps. [Native scrollbar coverage][native] excludes intentional top and bottom space | Padding replayed on `02aff622c^`. The AppKit test requires macOS |
| Markdown lost the last block after wheeling to the end and narrowing the window | [Markdown editor][native] uses an indexed 2401-block source and four width changes. [Queued end][viewport] distinguishes a delayed report from a real scroll up | Replayed on `7de932b95^`. Block 2399 was last instead of 2400 |
| Markdown split mounted and rendered too many rows | [Split scenarios](../__tests__/experimental/MarkdownSplit.test.tsx) bound the window, mounted pool and renderer calls for jumps and two new blocks | Two failures replayed on `e23311301` |
| Markdown direction changed on size corrections. Offscreen rows remounted on the way back | [Buffer direction][viewport] and [released and mixed-type cells][native] check direction, a genuine reversal and zero new mounts on warm legs | Direction replayed on `674ebce04^`. Mount counts guard the work. Full-process instructions and footprint require a Release run |
| Large documents built an index on a single far lookup or scanned it on every pinned edit | [KeyLookup](../__tests__/experimental/KeyLookup.test.ts), [indexed storage](../__tests__/experimental/DataSource.test.ts), [Code and Markdown][native] check reads, relocation and transactions | Two lookup failures replayed on `a9ddb1607^` |
| Long fixed seeks stalled. Fractional offsets selected the preceding row and moved the target 125 pt | [Geometry](../__tests__/experimental/Geometry.test.ts) checks a long alternating prefix and the inverse at each row start. [Viewport][viewport] measures the preceding row | Replayed on `0e5accb58^` and `bceaf00fa^` respectively |
| iOS opening chat exposed the beginning. A reversal sent a duplicate momentum end | [Native dropped initial write and momentum end][native] check visibility through the wait and one real callback | Replayed on `5ab815fb2^` and `6ba2d8683^` |
| Overlapping native jumps left the physical screen uncovered | [Navigation](../__tests__/experimental/Navigation.test.tsx) covers four acknowledgement orderings, including a report during jump three | All four replayed on `4105cc960^` |
| Refresh spinner overlapped padding on Android | [Refresh indicator][native] checks built-in and custom controls with top padding | Replayed on `26d3adbd8^`. This checks placement only |
| Hidden web rows lost their cached size. Integration imports or custom hosts failed | [Web observer and host tests][web], [bundle entry tests](../__tests__/experimental/Bundle.test.js) and [browser fixtures](../example-web/tests/experimental-fixtures.mjs) | Guards for hidden versus visible zero-height rows and integration support |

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
- **Browser.** [Trusted inputs](../example-web/tests/input/input.mjs) compare plain-scroller movement, direction, cancellation, focus and painted edges. The 27 cases passed on the rewrite in Chrome 158. They include PageUp, Shift+Space, interrupting a jump, smooth scrolling, resuming small steps, End, growing rows and horizontal RTL input. Repeat the recorded run after changes to scroll or paint. A geometry assertion alone cannot detect a missed paint.
- **Native timing and coverage.** [Velocity tests](../__tests__/experimental/NativeVelocity.test.tsx) distinguish samples captured on native from React commits. [Release window probes](../scripts/experimental/native-window/README.md) check physical alignment and coverage along with what a listener receives, including the configuration without a listener.
- **iOS.** [Jump captures](../scripts/experimental/ios/coverage.js) and the [scorer tests](../__tests__/experimental/JumpCoverage.test.ts) check one missed refresh and sticky coverage, including a 34 ms stall. [App cases](../scripts/experimental/ios/appCases.js) cover mixed files and chat. [Integrations](../scripts/experimental/ios/integrations.jsx) and [scoring](../scripts/experimental/ios/score.py) check sticky pinning, recycled layout animation displacement, keyboard, RTL pixels, ordered labels, startup and one refresh callback. The callback recovered after preserving overscroll during a pull. Actual screen-reader navigation and announcements remain manual.
- **Android.** The [fixture](../benchmarks/independent/android/fixture.tsx), [log scorer][android] and [recording scorer](../benchmarks/independent/android/present.py) check nested coverage, flings, eleven animated targets at motion end and after settling, and the streamed tail. Check the measured target position even when an adjacent row is partially visible. In a Release recording after the glide change, no gaps appeared in 64 walk frames or 349 jump frames. Direct jumps through the underlying scroll view can still expose a frame before new rows mount. Check those separately in the memory feed.
- **Android pull to refresh.** The [Release fixture](../scripts/experimental/android/refresh.js) compares list and content padding with default and custom controls. The [device runner](../scripts/experimental/android/run-refresh.sh) captures one real pull per case. The [pixel check](../scripts/experimental/android/refresh.py) expects exactly one callback and a spinner centered 124 ± 3 dp from the cyan list boundary. The old regression placed it 60 dp too high.
- **Application and host measurements.** App startup, editor text drawing, native scrolling with real input, synthetic feed versus real chat memory, and full process CPU require matched runs. A count or geometry test does not certify any of those. [App scenarios](../__tests__/experimental/AppScenarios.test.ts) and [shared behavior](experimental-shared-tests.md) cover common successful controls.

## Work limits and replay

The limits below are regression alarms for the named fixtures. They are not general performance promises. Score both alternating orders on the same host before interpreting timing. Keep benchmark JSON and recordings outside the repository.

- [Browser scorer](../benchmarks/independent/check-work.mjs) allows 32 mounted rows and renders on initial load, 48 for the grid. The 60-frame pass must have zero misses and at most 300 renders, 420 for the grid. With 256 windows, allow 80 mounted rows, 24 renders per 20-row step, zero late moves, 512 KiB more retained on repeat and 1 MiB above warm after disposal. The list must be released. A paired slowdown must exceed 25% plus 4 ms for first commit or 20 ms for scroll CPU in **every** round of at least two. Inconsistent slowdowns still warrant inspection of raw samples. [Scorer tests](../__tests__/experimental/BenchmarkScores.test.js) include incomplete data, work, timing and retention failures. Run [fixed edit scoring](../benchmarks/independent/check-fixed-edits.mjs) separately.
- [Android scorer][android] allows 18, 4 and 96 rewrite renders for chat mount, prepend and stream, and 20 mounted rows. The measured counts were 12, 2 and 72, with at most 15 mounted. An interaction marked quiet must settle the return from the end to row 1000 in 1200 ms including 500 ms of required stillness. This is a provisional target for the Release emulator. The observed 1430 ms exceeds it. Missing load information disables this timing check. [Offline tests](../benchmarks/independent/android/test_scores.py) check both paths.

To reproduce a historical comparison, keep today's tests, configuration and dependencies in an isolated copy. Replace only its `src` directory with `git archive <revision> src` extracted at the copy root. For example, run `bun test --isolate __tests__/experimental/AppRegressions.test.ts -t 'paged transcript'` with `d2b57a36c^` and then `d2b57a36c`. Check the failing assertion and the passing control. A missing module, unmatched filter or setup error is insufficient evidence. When fixing an open case, retain its assertion and remove only its known-failure marker.

[app]: ../__tests__/experimental/AppRegressions.test.ts
[chrome]: ../example-web/tests/experimental-list.mjs
[controls]: ../__tests__/experimental/Controls.test.ts
[motion]: ../__tests__/experimental/BrowserMotion.test.tsx
[native]: ../__tests__/experimental/LegendList.native.test.tsx
[viewport]: ../__tests__/experimental/Viewport.test.ts
[web]: ../__tests__/experimental/LegendList.web.test.tsx
[work]: ../__tests__/experimental/RegressionBudgets.test.tsx
[android]: ../benchmarks/independent/android/summarize.py
