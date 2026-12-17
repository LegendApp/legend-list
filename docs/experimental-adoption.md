# Should the independent viewport become the default?

Compare the [experimental entry points](experimental-viewport.md) with the original synchronous baseline `005fa3f1` and the newer synchronous build `4c50ed9ef`. Pin each comparison to the actual code tested. Keep the current default intact during evaluation.

## Execution order

Complete each phase and record the evidence before moving on. Mark unavailable checks as gaps with the reason and impact. Keep independent checks moving if one environment is blocked. Check off and commit each completed phase. Reserve time for a verdict even when some checks remain blocked.

- [x] **1. Signaling.** Cover missed updates and redundant renders with targeted tests. Verify the browser fixtures and a matched App A first swipe before and after the fixes. Check the bundle cost.
- [ ] **2. App behavior.** Exercise App A chat scrolling, reversals, keyboard changes, incoming messages and history pagination. Exercise Markdown long documents, editing, variable heights, resizing and large scroll jumps. Record anchor movement, blank areas, misplaced controls and failures against the same app with synchronous.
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
