# Experimental feature parity

For the December 20 comparison with synchronous, see [current behavior and tradeoffs](experimental-comparison.md). The historical findings below include differences in web input and momentum that have since changed.

This inventory compares the experimental entry points at `8cb88c8bd` with the synchronous references `005fa3f1` and `4c50ed9ef`. Later commits up to `452b5be23` change only documentation. It supports phase 4 of the [adoption plan](experimental-adoption.md). Evidence for each behavior falls into one of four classes.

- **Tested equivalence.** A check compared the candidate with a reference on the same inputs.
- **Partial coverage.** The candidate implements the behavior, and tests or app runs cover only part of it, a single platform or mocked hosts.
- **Intended change.** The candidate deliberately differs from the references. Consumers may need to migrate.
- **Missing or regressed.** The candidate lacks a reference behavior, or the behavior fails.

A matching prop type or a working wrapper type does not establish runtime parity. The public type files are shared with the existing runtime.

## Method

- **Type surface.** A script extracted the member names of `LegendListSpecificProps`, the data mode props, `LegendListRef`, `LegendListState` and ten configuration interfaces from `src/types.base.ts` at each commit. All three commits had identical sets, for example 60 list props, 21 ref methods and 29 state fields. `src/types.web.ts`, `src/types.react-native.ts` and `src/section-list` are unchanged from both references. The candidate overrides only the types in [react.ts](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/src/experimental/react.ts), [react-native.ts](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/src/experimental/react-native.ts) and [collectionTypes.ts](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/src/experimental/collectionTypes.ts).
- **Runtime handling.** Each type member was searched for in `src/experimental`. Every list prop, ref method and state field has a code path. At `8cb88c8bd` web `renderScrollComponent` had none. A code path shows only that the candidate handles the member, not that it matches the reference.
- **Package.** `scripts/experimental/tsup.config.ts` replaces only the `react` and `react-native` entries. The integrations and `section-list` are built unchanged and import `@legendapp/list/react-native` as an external package. That import therefore resolves through the package exports to whichever list ships. Export names in `scripts/experimental/dist` were listed for each entry. That build is from 13:15, five minutes after `8cb88c8bd`. The public `dist` served as the control.
- **Integration bridge.** The ref methods and internal props that `src/integrations` and `src/section-list` call were compared with those implemented in `src/experimental`.
- **Consumers.** Imports and notable APIs were searched for in App A mobile and web, App B app and web, and Legend Apps. The [adoption plan](experimental-adoption.md#consumer-migration) covers the data source migration.
- **Diagnostics.** A disposable probe bundled `section-list`, `reanimated` and `keyboard` with esbuild using the `browser` condition and required `section-list` in Node with a stubbed `react-native`. It ran against both packages and is described under [Missing or regressed](#missing-or-regressed).

Existing evidence in [experimental-viewport.md](experimental-viewport.md#verification-scope) and the adoption plan was reused without rerunning those checks.

## Exports

| Entry | References | Candidate |
| --- | --- | --- |
| `react` | `LegendList`, `internal`, nine hooks, types | Same. `internal` comes from [Position.native.tsx](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/src/experimental/Position.native.tsx) and is tree-shaken when unused |
| `react-native` | `LegendList`, `internal`, nine hooks, types | Same. `internal` comes from [Position.native.tsx](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/src/experimental/Position.native.tsx) and adds `nativeMomentum` |
| `react-native.web`, the Metro alias | Re-exports `react` | Same |
| `data-source` | Absent at both references | `createDataSource`, `useDataSource` and the `DataSource` and `DataSourceOptions` types |
| `animated`, `reanimated`, `keyboard`, `keyboard-legacy`, `section-list` | Unchanged | Unchanged source. They bind to the candidate list through the external import |

The nine hooks are `useAdaptiveRender`, `useAdaptiveRenderChange`, `useIsLastItem`, `useListScrollSize`, `useRecyclingEffect`, `useRecyclingState`, `useSyncLayout`, `useViewability` and `useViewabilityAmount`. All nine are implemented in [hooks.ts](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/src/experimental/hooks.ts) on both platforms. Since `4c50ed9ef` the only non-experimental change to integration source is the `nativeMomentum` check in `src/integrations/reanimated.tsx:247`.

## Missing or regressed

1. **Fixed. Integration entries crashed on web.** At `8cb88c8bd` the web entry lacked `internal`, which `section-list`, `reanimated` and `keyboard` destructure at module scope. Under the `browser` condition the ESM builds failed with `No matching export … for import "internal"`, and requiring the CommonJS `section-list` threw. The web list now exports `internal` and honors the wrapper-only props `renderScrollComponent` and `positionComponentInternal` at runtime. Both references also omit `renderScrollComponent` from the public web types, and [collection.types.tsx](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/__tests__/experimental/collection.types.tsx) asserts that it stays private.
   - Verified: the built package bundles all three entries with the `browser` condition, and CommonJS `section-list` and the `react-native.web` alias load. In Chrome with React Native Web 0.21, Reanimated 4.3 and keyboard-controller 1.22, a harness passed 35 checks in development and production builds. `SectionList` mounted, pinned its section header and landed `scrollToLocation`. A direct custom `ScrollView`, the Reanimated wrapper with and without a custom host, and the keyboard wrapper followed DOM scrolling, wheel input and imperative scrolls. Rows kept measured heights, `refScrollView` received the host, and the shared `scrollOffset` tracked the list. With `itemLayoutAnimation`, rows rendered through the wrapper's position view and a prepend kept visible content in place. [Bundle.test.js](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/__tests__/experimental/Bundle.test.js) builds the entries against the web source, and a [web test](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/__tests__/experimental/LegendList.web.test.tsx) drives a custom host and position view.
   - Remaining risks: the harness used esbuild, not Metro or Expo web, and no worklet event handlers. Keyboard behavior on web was checked only for mounting and scrolling. A custom host must attach its ref during commit, and a later host node is not rebound. Horizontal RTL rows in a custom position view get both `right` and the wrapper's `left`. Only `style` and `contentContainerStyle` arrays are flattened. The minified web list grows by about 0.5 KB gzipped.
2. **Fixed. Web ignored `renderScrollComponent`.** See item 1. As in the references, window and element scrolling are ignored with a custom host, and [validation.ts](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/src/experimental/validation.ts) still warns about the combination.
3. **Low. Reanimated layout animation hints are ignored.** The candidate drops the integration-only props `hasItemLayoutAnimationInternal` and `nativeAnimatedScrollViewInternal`. On `4c50ed9ef` the first prevents a recycled list with `itemLayoutAnimation` from reassigning mounted offscreen containers (`findAvailableContainers.ts:71`). The second selects how sticky headers are driven in the scroll handler (`LegendList.tsx:1019`). `ReanimatedPositionView` skips the transition when a slot changes key, and the [iOS Release recording](experimental-adoption.md#ios-wrapper-checks) shows the same swap animation and immediate reuse on both builds.
4. **Low. Web input is classified differently.** The candidate ignores keys only when the target itself is an input, textarea, select or button ([LegendList.tsx:208](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/src/experimental/LegendList.tsx)). The reference uses `closest` and also skips links, `summary` and ARIA widget roles. A press of Space or an arrow key on a focused link or `role=button` row can therefore count as a user gesture, which cancels end following. The candidate also recognizes a scrollbar press only in the right or bottom gutter. In an RTL page the vertical scrollbar sits on the left, and the reference detects that gutter through `clientLeft`. The Chrome gesture checks cover only LTR.
5. **Fixed. Instant web jumps stopped short.** A non-animated `scrollToEnd` could settle before the final rows measured. Chrome reproduced a 17 px gap on the default and custom hosts and a 60 px gap in the [browser regression](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/example-web/tests/experimental-list.mjs). The list now corrects the offset until the mounted rows have sizes. User input cancels the correction. See the [landing and append checks](experimental-adoption.md#instant-web-end-jumps).

## Intended changes needing migration

- **Factory-created data sources.** The [type tests](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/__tests__/experimental/collection.types.tsx) accept the same handle from `createDataSource` and `useDataSource` and reject hand-written sources. The [source](data-source.md) reads caller-owned storage on demand, including unloaded rows, and receives notifications through individual methods and `batch`. The runtime still accepts the older read and subscribe interface. The [Markdown](experimental-adoption.md#indexed-markdown-trial) and [source editor](experimental-adoption.md#indexed-source-editor-trial) trials each preserved the editor’s existing storage. See the [consumer migration checks](experimental-adoption.md#consumer-migration).
- **Fewer `listen` signals.** `ViewportState` omits `lastPositionUpdate`, `numContainers` and `numContainersPooled`. JavaScript callers can subscribe to these three names without an error, but receive no events. No consumer was found using them.
- **Native momentum only.** The candidate's native `internal.nativeMomentum` turns off the Reanimated wrapper's synthetic Android momentum pacing (`reanimated.tsx:247`). The platform reports momentum for programmatic scrolls, matching Jay's decision against synthetic momentum and a custom animation engine. [LegendList.native.test.tsx](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/__tests__/experimental/LegendList.native.test.tsx) checks that only native Android momentum events are forwarded. The Android Release fixture recorded one begin/end pair for an animated jump.
- **`scrollToKey` timing.** The candidate looks the key up at the next list commit and resolves without scrolling if the key is missing ([Controls.ts](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/src/experimental/Controls.ts)). The reference can wait for readiness across commits. Its internal unreachable result also settles the promise without scrolling.
- **Web `testID`.** The candidate maps `testID` to `data-testid`. The references have no mapping for it. No web test covers it.

## Behavior coverage

Chrome means the [browser comparison](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/example-web/tests/experimental-list.mjs) against `005fa3f1`, which matched 372 checkpoints in both the source and package builds after the instant end jump fix, plus the [fixture runner](https://github.com/LegendApp/legend-list/blob/2e8813b7815bc877df860f18f6116f1b21c639aa/example-web/tests/experimental-fixtures.mjs). No browser comparison used `4c50ed9ef`. Native unit tests use the React Native test renderer with mocked hosts and count as partial coverage. Results from the [phase 2 app runs](experimental-adoption.md#2-app-behavior) and [native checks](experimental-viewport.md#verification-scope) are cited where they exist.

| Area | Web | Native | Gaps |
| --- | --- | --- | --- |
| Vertical, horizontal and RTL layout | Tested equivalence in Chrome, including RTL in both page directions | Unit tests in `Navigation` and `Signals`, including negative RTL snap offsets and sticky headers | Explicit RTL jumps matched on iOS Release. System RTL remains untested |
| Grid: `numColumns`, spans, `columnWrapperStyle`, gaps | Tested equivalence in Chrome | Unit tests. An iOS prototype run placed index 1,500 the same as the reference | The iOS run predates the hybrid renderer |
| Sticky headers and `onStickyHeaderChange` | Tested equivalence in Chrome | App A iOS Debug matched the reference sticky sections | Reanimated pinning, push and events matched on iOS Release |
| Initial position: index, offset, end, `estimatedListSize`, `showImmediately` | Tested equivalence in Chrome, including aligned seeks and late data | iOS and Android Release fixtures opened at 1,500. App A opened at its end | [Android fixed jumps passed](experimental-adoption.md#android-release-follow-up). iOS results predate the geometry change |
| Data edits, `maintainVisibleContentPosition`, `dataKey`, `dataVersion`, `extraData` | Tested equivalence in Chrome: 16 array and 24 collection cases in Strict Mode | `DataSource`, `KeyLookup` and `Viewport` tests plus Release collection fixtures | Markdown [resize](experimental-backlog.md#markdown-resize) restores the selection. The [click after two jumps](experimental-backlog.md#markdown-caret-after-two-jumps) passed with the native editor fix. |
| End following, `anchoredEndSpace`, `alignItemsAtEnd` | Tested equivalence in Chrome, including 10 chat cases | App A iOS incoming messages. Android keyboard wrappers matched | [iOS Release matched keyboard lift](experimental-adoption.md#app-a-release-first-swipe) and composer insets. Dismissal remains open |
| Edge events, viewability, dwell, `recordInteraction` | Tested equivalence in Chrome: 46 edge, 26 paging and 13 dwell checks | `Policies` and `Signals` tests. The macOS app paged a short list | `viewabilityConfigCallbackPairs` has unit tests only |
| Imperative ref methods | Tested equivalence in Chrome for scroll, cancel and Home during resize | Release fixtures covered key lookup, scroll into view, animated jumps and cache resets | `flashScrollIndicators`, `setScrollProcessingEnabled` and `setVisibleContentAnchorOffset` have unit tests only |
| `getState` and `listen` | Fixtures cover `isAtEnd` | `listen` works before the first native layout (unit test) | Field values are unit-tested only. `sizes` and `getAverageItemSizes` rebuild a map on each read |
| Row hooks | `useIsLastItem` and recycling hooks in the fixture runner | Unit tests for recycling, `useSyncLayout` sizes on macOS, and the viewability exit token | `useRecyclingEffect` has no native test |
| Window, element and shared scroll owners, nested input | Tested equivalence in Chrome | Nested horizontal lists on Android | [Android flings passed, programmatic steps exposed gaps](experimental-adoption.md#android-release-follow-up) |
| `synchronous` controller | Not applicable | iOS, Android and macOS Release fixtures | Physical scrollbar thumb input is unverified |
| `refreshing`, `onRefresh`, `progressViewOffset` | Not applicable | [Android Release verified both controls, padding sources and indicator placement](experimental-adoption.md#android-release-follow-up) | iOS refresh behavior unverified |
| `contentInsetEndAdjustment`, `itemsAreEqual`, `onItemSizeChanged`, `snapToIndices` | `snapToIndices` web path in `Controls` tests | Unit tests and iOS Release composer inset changes | Remaining three props have no device run |
| Accessibility | Neither implementation adds ARIA roles. See [input classification](#missing-or-regressed) | Unit tests cover screen reader toggles and independent motion bursts | No live VoiceOver or TalkBack run |
| Test identity: synchronous row `nativeID`, `testID` | `data-testid` is unverified | Matches the reference's `legend-list-sync-row:` IDs | None |
| `Animated`, `SectionList` | `SectionList` mounted in Chrome with React Native Web, pinned headers and landed `scrollToLocation` | Mounted in native apps and landed on the expected rows | `scrollToLocation` edge cases |
| Reanimated and keyboard wrappers | Partial coverage in Chrome with React Native Web. See [item 1](#missing-or-regressed) | Android Release matched offsets. App A on iOS uses the keyboard wrapper | [iOS recycled transitions matched](experimental-adoption.md#ios-wrapper-checks). Worklet handlers and Metro on web remain unverified |

## Unexamined

- No suites, type checks or device runs were repeated. The package was not rebuilt.
- Old architecture, React 18 hosts, server rendering and web without React Native Web were not examined.
- Not every prop was compared at runtime. Props marked as code path only have no runtime evidence.
- The `.d.ts` files were not diffed textually. Their export names match the source entries.

## Suggested next steps

1. Run the web wrappers through Metro or Expo web, including Reanimated worklet scroll handlers.
2. Repeat the [million-line Legend Code trial](experimental-adoption.md#indexed-source-editor-trial) in Release to compare startup and memory before switching entries.
3. Warn in development about the removed `listen` signals.
4. Match the reference's key target filter and left scrollbar gutter detection in web input handling.
5. Recheck Android nested scroll coverage and verify software keyboard dismissal on iOS Release.
