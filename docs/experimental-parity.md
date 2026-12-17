# Experimental feature parity

This inventory compares the experimental entry points at `8cb88c8bd` with the synchronous references `005fa3f1` and `4c50ed9ef`. Later commits up to `452b5be23` change only documentation. It supports phase 4 of the [adoption plan](experimental-adoption.md). Evidence for each behavior falls into one of four classes.

- **Tested equivalence.** A check compared the candidate with a reference on the same inputs.
- **Partial coverage.** The candidate implements the behavior, and tests or app runs cover only part of it, a single platform or mocked hosts.
- **Intended change.** The candidate deliberately differs from the references. Consumers may need to migrate.
- **Missing or regressed.** The candidate lacks a reference behavior, or the behavior fails.

A matching prop type or a working wrapper type does not establish runtime parity. The public type files are shared with the existing runtime.

## Method

- **Type surface.** A script extracted the member names of `LegendListSpecificProps`, the data mode props, `LegendListRef`, `LegendListState` and ten configuration interfaces from `src/types.base.ts` at each commit. All three commits had identical sets, for example 60 list props, 21 ref methods and 29 state fields. `src/types.web.ts`, `src/types.react-native.ts` and `src/section-list` are unchanged from both references. The candidate overrides only the types in [react.ts](../src/experimental/react.ts), [react-native.ts](../src/experimental/react-native.ts) and [collectionTypes.ts](../src/experimental/collectionTypes.ts).
- **Runtime handling.** Each type member was searched for in `src/experimental`. Every list prop, ref method and state field has a code path except web `renderScrollComponent`. A code path shows only that the candidate handles the member, not that it matches the reference.
- **Package.** `scripts/experimental/tsup.config.ts` replaces only the `react` and `react-native` entries. The integrations and `section-list` are built unchanged and import `@legendapp/list/react-native` as an external package. That import therefore resolves through the package exports to whichever list ships. Export names in `scripts/experimental/dist` were listed for each entry. That build is from 13:15, five minutes after `8cb88c8bd`. The public `dist` served as the control.
- **Integration bridge.** The ref methods and internal props that `src/integrations` and `src/section-list` call were compared with those implemented in `src/experimental`.
- **Consumers.** Imports and notable APIs were searched for in App A mobile and web, App B app and web, and Legend Apps. The [adoption plan](experimental-adoption.md#consumer-migration) covers the data source migration.
- **Diagnostics.** A disposable probe bundled `section-list`, `reanimated` and `keyboard` with esbuild using the `browser` condition and required `section-list` in Node with a stubbed `react-native`. It ran against both packages and is described under [Missing or regressed](#missing-or-regressed).

Existing evidence in [experimental-viewport.md](experimental-viewport.md#verification-scope) and the adoption plan was reused without rerunning those checks.

## Exports

| Entry | References | Candidate |
| --- | --- | --- |
| `react` | `LegendList`, `internal`, nine hooks, types | Same apart from `internal`, which is **missing** |
| `react-native` | `LegendList`, `internal`, nine hooks, types | Same. `internal` comes from [Position.native.tsx](../src/experimental/Position.native.tsx) and adds `nativeMomentum` |
| `react-native.web`, the Metro alias | Re-exports `react` | Re-exports `react` and therefore lacks `internal` |
| `data-source` | Absent at both references | `createDataSource`, `useDataSource` and the `DataSource` type |
| `animated`, `reanimated`, `keyboard`, `keyboard-legacy`, `section-list` | Unchanged | Unchanged source. They bind to the candidate list through the external import |

The nine hooks are `useAdaptiveRender`, `useAdaptiveRenderChange`, `useIsLastItem`, `useListScrollSize`, `useRecyclingEffect`, `useRecyclingState`, `useSyncLayout`, `useViewability` and `useViewabilityAmount`. All nine are implemented in [hooks.ts](../src/experimental/hooks.ts) on both platforms. Since `4c50ed9ef` the only non-experimental change to integration source is the `nativeMomentum` check in `src/integrations/reanimated.tsx:247`.

## Missing or regressed

1. **High. Integration entries crash on web.** `src/experimental/react.ts` does not export `internal`. With the `browser` condition, or with Metro without package exports, `@legendapp/list/react-native` resolves to `react`. `section-list`, `reanimated` and `keyboard` destructure `internal` at module scope.
   - With esbuild and the `browser` condition the ESM build fails with `No matching export … for import "internal"` in all three entries.
   - Requiring the CommonJS `section-list` throws `Cannot destructure property 'typedForwardRef' of 'reactNative.internal' as it is undefined`.
   - The public package bundles and loads with the same probe.

   Exporting `internal` alone would not restore Reanimated on web. The web list does not accept `positionComponentInternal` or provide the state context that `ReanimatedPositionView` reads. No current App A, App B or Legend Apps web code imports these entries. The [bundle regression test](../__tests__/experimental/Bundle.test.js) and [Integrations.cases.tsx](../__tests__/experimental/Integrations.cases.tsx) cover only native resolution.
2. **Medium. Web ignores `renderScrollComponent`.** The references render it through `ListComponent` on both platforms. The candidate removes it from host props in `useViewport.ts` `listKeys`, and [LegendList.tsx](../src/experimental/LegendList.tsx) never reads it. [validation.ts](../src/experimental/validation.ts) warns only when it is combined with window or element scrolling. No known web consumer uses it. App A mobile and the App B app use it on native only.
3. **Low. Reanimated layout animation hints are ignored.** The candidate drops the integration-only props `hasItemLayoutAnimationInternal` and `nativeAnimatedScrollViewInternal`. On `4c50ed9ef` the first prevents a recycled list with `itemLayoutAnimation` from reassigning mounted offscreen containers (`findAvailableContainers.ts:71`). The second selects how sticky headers are driven in the scroll handler (`LegendList.tsx:1019`). `ReanimatedPositionView` skips the transition when a slot changes key, so reuse probably shows no animation. Device runs have not tested recycled `itemLayoutAnimation` or sticky headers inside `AnimatedLegendList`.
4. **Low. Web input is classified differently.** The candidate ignores keys only when the target itself is an input, textarea, select or button ([LegendList.tsx:208](../src/experimental/LegendList.tsx)). The reference uses `closest` and also skips links, `summary` and ARIA widget roles. A press of Space or an arrow key on a focused link or `role=button` row can therefore count as a user gesture, which cancels end following. The candidate also recognizes a scrollbar press only in the right or bottom gutter. In an RTL page the vertical scrollbar sits on the left, and the reference detects that gutter through `clientLeft`. The Chrome gesture checks cover only LTR.

## Intended changes needing migration

- **Collection-only data source type.** `dataSource` accepts only the class from [data-source.ts](../src/data-source.ts). Private fields make it nominal, and [collection.types.tsx](../__tests__/experimental/collection.types.tsx) asserts that other implementations are rejected. Jay intends arrays plus the optional collection, without public custom sources. At runtime the candidate still duck-types any source. `Geometry.index` falls back to a linear key scan without `getIndex` (`Geometry.ts:363`), and an undefined `getItem` result is treated as an unloaded row (`Geometry.ts:419`). Markdown works through that undocumented fallback because it implements `getIndexForBlockId` rather than `getIndex`, and it cannot type-check. The collection copies its initial array and cannot represent unloaded rows. Lazy sources such as Markdown blocks and source editor runs would have to materialize their contents. See the [consumer migration](experimental-adoption.md#consumer-migration).
- **Fewer `listen` signals.** `ViewportState` omits `lastItemKeys`, `lastPositionUpdate`, `numContainers` and `numContainersPooled`. JavaScript callers get no error. `Controls.signal` falls through to a state field that does not exist, so these signals always read `undefined`. No consumer was found using them.
- **Native momentum only.** The candidate's native `internal.nativeMomentum` turns off the Reanimated wrapper's synthetic Android momentum pacing (`reanimated.tsx:247`). The platform reports momentum for programmatic scrolls, matching Jay's decision against synthetic momentum and a custom animation engine. [LegendList.native.test.tsx](../__tests__/experimental/LegendList.native.test.tsx) checks that only native Android momentum events are forwarded. The Android Release fixture recorded one begin/end pair for an animated jump.
- **`scrollToKey` timing.** The candidate looks the key up at the next list commit and resolves without scrolling if the key is missing ([Controls.ts](../src/experimental/Controls.ts)). The reference keeps the lookup until the target is ready to scroll and reports a missing key as unreachable.
- **Web `testID`.** The candidate maps `testID` to `data-testid`. The references have no mapping for it. No web test covers it.

## Behavior coverage

Chrome means the [browser comparison](../example-web/tests/experimental-list.mjs) against `005fa3f1`, which matched 367 checkpoints, plus the [fixture runner](../example-web/tests/experimental-fixtures.mjs). No browser comparison used `4c50ed9ef`. Native unit tests use the React Native test renderer with mocked hosts and count as partial coverage. Results from the [phase 2 app runs](experimental-adoption.md#2-app-behavior) and [native checks](experimental-viewport.md#verification-scope) are cited where they exist.

| Area | Web | Native | Gaps |
| --- | --- | --- | --- |
| Vertical, horizontal and RTL layout | Tested equivalence in Chrome, including RTL in both page directions | Unit tests in `Navigation` and `Signals`, including negative RTL snap offsets and sticky headers | No native device run of RTL |
| Grid: `numColumns`, spans, `columnWrapperStyle`, gaps | Tested equivalence in Chrome | Unit tests. An iOS prototype run placed index 1,500 the same as the reference | The iOS run predates the hybrid renderer |
| Sticky headers and `onStickyHeaderChange` | Tested equivalence in Chrome | App A iOS Debug matched the reference sticky sections | Sticky headers inside Reanimated are untested |
| Initial position: index, offset, end, `estimatedListSize`, `showImmediately` | Tested equivalence in Chrome, including aligned seeks and late data | iOS and Android Release fixtures opened at 1,500. App A opened at its end | Native jumps need a rerun on the final build ([phase 3](experimental-adoption.md#3-performance)) |
| Data edits, `maintainVisibleContentPosition`, `dataKey`, `dataVersion`, `extraData` | Tested equivalence in Chrome: 16 array and 24 collection cases in Strict Mode | `DataSource`, `KeyLookup` and `Viewport` tests plus Release collection fixtures | Markdown editing matched, but [resize drift](experimental-backlog.md#markdown-resize) is open |
| End following, `anchoredEndSpace`, `alignItemsAtEnd` | Tested equivalence in Chrome, including 10 chat cases | App A iOS incoming messages. Android keyboard wrappers matched | iOS Reanimated and keyboard development client crashed before loading JavaScript |
| Edge events, viewability, dwell, `recordInteraction` | Tested equivalence in Chrome: 46 edge, 26 paging and 13 dwell checks | `Policies` and `Signals` tests. The macOS app paged a short list | `viewabilityConfigCallbackPairs` has unit tests only |
| Imperative ref methods | Tested equivalence in Chrome for scroll, cancel and Home during resize | Release fixtures covered key lookup, scroll into view, animated jumps and cache resets | `flashScrollIndicators`, `setScrollProcessingEnabled` and `setVisibleContentAnchorOffset` have unit tests only |
| `getState` and `listen` | Fixtures cover `isAtEnd` | `listen` works before the first native layout (unit test) | Field values are unit-tested only. `sizes` and `getAverageItemSizes` rebuild a map on each read |
| Row hooks | `useIsLastItem` and recycling hooks in the fixture runner | Unit tests for recycling, `useSyncLayout` sizes on macOS, and the viewability exit token | `useRecyclingEffect` has no native test |
| Window, element and shared scroll owners, nested input | Tested equivalence in Chrome | Not applicable | Nested native lists are unverified |
| `synchronous` controller | Not applicable | iOS, Android and macOS Release fixtures | Physical scrollbar thumb input is unverified |
| `refreshing`, `onRefresh`, `progressViewOffset` | Not applicable | Code path only | **No test** |
| `contentInsetEndAdjustment`, `itemsAreEqual`, `onItemSizeChanged`, `snapToIndices` | `snapToIndices` web path in `Controls` tests | Unit tests | No device run |
| Accessibility | Neither implementation adds ARIA roles. See [input classification](#missing-or-regressed) | Unit tests cover screen reader toggles and independent motion bursts | No live VoiceOver or TalkBack run |
| Test identity: synchronous row `nativeID`, `testID` | `data-testid` is unverified | Matches the reference's `legend-list-sync-row:` IDs | None |
| `Animated`, `SectionList` | `SectionList` crashes on web | Mounted in native apps and landed on the expected rows | `scrollToLocation` edge cases |
| Reanimated and keyboard wrappers | Broken on web | Android Release matched offsets. App A on iOS uses the keyboard wrapper | Reanimated layout animation on device |

## Unexamined

- No suites, type checks or device runs were repeated. The package was not rebuilt.
- Old architecture, React 18 hosts, server rendering and web without React Native Web were not examined.
- Not every prop was compared at runtime. Props marked as code path only have no runtime evidence.
- The `.d.ts` files were not diffed textually. Their export names match the source entries.

## Suggested next steps

1. Export a web `internal` and decide whether web supports `positionComponentInternal`. Extend [Bundle.test.js](../__tests__/experimental/Bundle.test.js) to build `section-list`, `reanimated` and `keyboard` with the `browser` condition against the experimental package.
2. Support web `renderScrollComponent` or warn about it in `validation.ts`.
3. Choose a runtime policy for sources other than the collection. Either keep the fallback until Markdown and the source editor migrate, or add a development diagnostic.
4. Warn in development about the removed `listen` signals.
5. Match the reference's key target filter and left scrollbar gutter detection in web input handling.
6. Add tests for `refreshing` and `onRefresh`, `contentInsetEndAdjustment`, and recycled Reanimated `itemLayoutAnimation`.
