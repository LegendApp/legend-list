# Should the independent viewport become the default?

Compare the [experimental entry points](experimental-viewport.md) with the original synchronous baseline `005fa3f1` and the newer synchronous build `4c50ed9ef`. Pin each comparison to the actual code tested. Keep the current default intact during evaluation.

## Execution order

Complete each phase and record the evidence before moving on. Mark unavailable checks as gaps with the reason and impact. Keep independent checks moving if one environment is blocked. Check off and commit each completed phase. Reserve time for a verdict even when some checks remain blocked.

- [x] **1. Signaling.** Cover missed updates and redundant renders with targeted tests. Verify the browser fixtures and a matched App A first swipe before and after the fixes. Check the bundle cost.
- [x] **2. App behavior.** Exercise App A chat scrolling, reversals, keyboard changes, incoming messages and history pagination. Exercise Markdown long documents, editing, variable heights, resizing and large scroll jumps. Record anchor movement, blank areas, misplaced controls and failures against the same app with synchronous.
- [ ] **3. Performance.** Compare [matched workloads](../benchmarks/independent/README.md) on both references and the candidate. Prioritize Release frame intervals, coverage and memory for fixed, variable and expensive rows. Include large sparse lists and data mutations. Separate cold and warm runs, keep run order and spread, and repeat suspected regressions.
- [ ] **4. Feature parity.** Inventory the public exports, props, methods, hooks, events and integrations. For each behavior distinguish tested equivalence, accepted differences, missing behavior and unverified paths. Flag any consumer migration.
- [ ] **5. Simplification.** Review the complexity and measured bundle cost of the remaining differences. Remove redundant mechanisms where tests demonstrate equivalent behavior. Rerun affected checks and report final gzip sizes with and without the collection.
- [ ] **6. Verdict.** Recommend adoption, a limited trial or continued experimental status. Tie blockers to evidence, identify unverified risks, and specify what would change the recommendation.

## Decision rules

Spend up to 30 minutes investigating an individual issue. Continue beyond that only if it prevents the next phase. Interrupt the sequence for correctness failures, visible glitches, missing important features or reproducible user-facing performance regressions. Put other findings in the [backlog](experimental-backlog.md). Avoid speculative architecture changes. Measure bundle size after significant changes. Keep evidence for the affected workload separate from internal render counters.

## Evidence

### 1. Signaling

`10598a9f9` to `76c390a55` covers [targeted notifications](experimental-viewport.md#values-that-notify-only-their-consumers). The full suite passed 5,634 tests with 8 skipped. The complete dependency copy passed the project type checks. Chrome 159 matched all 367 checkpoints against `005fa3f1`, mounted 32 fixtures without errors and completed 24 layouts. A recycled row measured exactly at its estimate became visible. The named export grew 491 gzip bytes on native to 26,593 and 526 on web to 23,795.

In the 112-entry App A chat, two iOS Debug launches per build crossed to sticky header 41 and returned to the end at header 102. Three of the four swipes rendered 14 items on the way up and 6 on return. The other baseline swipe rendered 13 and 7 and had an 879 ms JS stall. The candidate's JS p95 was 39–41 ms against 30 ms for the remaining baseline run. Treat this as an open question for phase 3. Memory deltas varied widely. The instrumented sources contained the expected differences, but their original file hashes could not be reproduced. An occupied simulator and insufficient free memory blocked a fresh comparison. These checks support the signaling behavior only.

### 2. App behavior

#### App A chat

The iOS 26.5 Debug fixture ran twice with each list. Fresh builds of `76c390a55` and `4c50ed9ef` produced native module hashes starting with `2a4cc66f` and `aa0225ba`. The candidate hash matches the clean module recorded before instrumentation in phase 1. Both apps used identical local test hooks and uninstrumented list builds.

Both opened on rows 103–111, reversed direction and returned to the end. In the middle of history, opening the keyboard moved the offset by 302 points and closing it restored the previous offset exactly in each build. Both followed incoming messages at the end with the keyboard open or closed. An incoming message left the settled reading position unchanged above the end. Messages were injected in memory. Network delivery and typing indicators remain untested.

Pagination exposed [two shared problems](experimental-backlog.md#app-a-history-loading). The candidate reached the top during a fling while synchronous loaded earlier pages before reaching it. Different page counts and landing rows prevent a direct comparison at the top. No candidate-specific failure was isolated in these runs.

#### Markdown

The first macOS Release pass at `3990de35` exposed three blockers in `76c390a55`. The reference was `4c50ed9ef`. The 2,401-block document mixed headings, long paragraphs, code blocks, lists and quotes. Both builds displayed the initial viewport and jumped to the middle without unexpected gaps or misplaced Copy controls.

1. Clicking a paragraph crashed all four candidate launches. Pinning a block called `Geometry.index` on a source without `getIndex`. Markdown implements the older source interface. Its reverse lookup is named `getIndexForBlockId`. Runtime compatibility and migration to the optional collection's public type need separate checks.
2. With a diagnostic guard for the missing method, typing after a visit to the end moved the focused block from 643 to 1,107 points in a 916-point viewport. The reference kept the block stationary. Retest editing, selection and resizing together after the fix.
3. Setting the scrollbar successively to 97%, 99.5% and 50% left the candidate near 99.5% in five trials. All three reference trials returned to the middle. Include this exact sequence because a separate step to 100% changed the outcome.

The latter two failures also reproduced with candidate JavaScript and the reference native implementation. Verify the final combined build in the app. Accessibility scrollbar steps and keyboard navigation do not establish wheel or trackpad momentum behavior.

**Release retest at `ca359ed1c`.** All three reproductions passed. The packaged list matched the tested build byte for byte. Seven runs completed without a click crash. The jump back to 50% reached 50.03% on the candidate and 50.06% on synchronous. The edited block stayed at 415 points after visiting the end and at 643 points in the full scenario. Both full runs preserved typed text and selection and showed no misplaced Copy buttons.

- `0d3584a88` falls back to key lookup when the runtime source has no reverse index. Check the retained key map on large sparse lists in phase 3. The public type still expects the optional collection.
- `82f027511` recognizes content edits from their operations. Previously a keystroke on the Markdown source discarded all measured heights.
- `ca359ed1c` avoids a competing scroll write while macOS prepares a jump and holds the original viewport.

The full suite passed 5,638 tests with 8 skipped. Lint, project type checks with complete dependencies, the experimental build, browser comparisons from source and package, and 32 fixtures passed. The three fixes added 100 gzip bytes to the native list and 89 to web, bringing them to 26,693 and 23,884 bytes respectively.

**Remaining gap.** [Resize drift](experimental-backlog.md#markdown-resize) still needs a comparison on the same focused block. The app pass establishes that the three blocking cases are fixed. It does not establish full editor parity.

### 3. Performance

#### Sparse key lookup before the cache fix

Chrome 159 ran three rounds with rotated build order. Each fresh page held one million 24-pixel rows. The key lookup requested both the index and position of a distant row. Subtracting the retained heap after ordinary scrolling from the reading after that lookup, following two garbage collections each time, isolates the cost of the lookup.

At `ca359ed1c` the fixed-size case retained an additional 33.0 MiB with default keys and 36.8 MiB with a custom extractor. The map kept every key scanned. It made subsequent lookups fast, but a new array discarded it and pinning a distant row rebuilt it. Ordinary scrolling without pins or key requests avoided that work. Both synchronous references returned no position for a distant unloaded row, so their lookup timings cannot establish equivalent performance.

The pinned edit check pinned a distant row, then replaced the array twelve times, updating a visible row and a distant row each time. It checked the rendered value, anchor and pinned row. With custom keys and fixed heights, median elapsed time including frame waits was 2,056 ms at `ca359ed1c`, 465 ms at `2e11e154` and 914 ms on each synchronous reference. The candidate read about 13 million keys in this stage. A separate post-prepend assertion expected the old position despite the two inserted rows. Exclude that assertion from the initial comparison and correct it in the retest.
