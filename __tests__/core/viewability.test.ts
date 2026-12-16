import { Signal } from "@/state/Signal";
import { beforeEach, describe, expect, it, spyOn } from "bun:test";
import "../setup"; // Import global test setup

import { hasViewabilityConsumers, setupViewability, updateViewableItems } from "../../src/core/viewability";
import type { StateContext } from "../../src/state/state";
import type {
    OnViewableItemsChangedInfo,
    ViewAmountToken,
    ViewabilityConfig,
    ViewabilityConfigCallbackPair,
    ViewToken,
} from "../../src/types.base";
import type { InternalState } from "../../src/types.internal";
import { createMockContext } from "../__mocks__/createMockContext";
import { createMockState as createMockStateOrig } from "../__mocks__/createMockState";
import { setLayoutValue } from "../helpers/layoutStore";

function createMockState(
    overrides: Partial<Omit<InternalState, "props"> & { props: Partial<InternalState["props"]> }> = {},
): InternalState {
    const sizes = new Map([
        ["item-0", 100],
        ["item-1", 150],
        ["item-2", 200],
        ["item-3", 100],
        ["item-4", 180],
    ]);

    const positions = [0, 100, 250, 450, 550];

    return createMockStateOrig({
        hasScrolled: false,
        idCache: ["item-0", "item-1", "item-2", "item-3", "item-4"],
        indexByKey: new Map([
            ["item-0", 0],
            ["item-1", 1],
            ["item-2", 2],
            ["item-3", 3],
            ["item-4", 4],
        ]),
        positions,
        props: {
            data: [
                { id: 0, text: "Item 0" },
                { id: 1, text: "Item 1" },
                { id: 2, text: "Item 2" },
                { id: 3, text: "Item 3" },
                { id: 4, text: "Item 4" },
            ],
            keyExtractor: (item: any) => `item-${item.id}`,
        },
        scrollLength: 500,
        sizes,
        ...overrides,
    });
}

function updateMockViewableItems(
    state: InternalState,
    ctx: StateContext,
    ...args: Parameters<typeof updateViewableItems> extends [StateContext, ...infer Rest] ? Rest : never
) {
    ctx.state = state;
    updateViewableItems(ctx, ...args);
}

describe("viewability system", () => {
    describe("explicit viewport occlusion", () => {
        function measure(size: number, inset: number | undefined, config: ViewabilityConfig) {
            const state = createMockState({
                idCache: ["row"],
                indexByKey: new Map([["row", 0]]),
                positions: [0],
                props: { contentInset: { bottom: 1000 }, data: ["row"], keyExtractor: (item: string) => item },
                scroll: 0,
                sizes: new Map([["row", size]]),
                viewabilityInsetEnd: inset,
            });
            const ctx = createMockContext({ containerItemKey0: "row", numContainers: 1 });
            ctx.state = state;
            let items: ViewToken[] = [];
            updateViewableItems(
                ctx,
                [
                    {
                        onViewableItemsChanged: (info) => {
                            items = info.viewableItems;
                        },
                        viewabilityConfig: { id: "occlusion", ...config },
                    },
                ],
                580,
                0,
                0,
            );
            return { items, token: ctx.mapViewabilityAmountValues.get(0)! };
        }

        it("keeps scroll-range padding separate from an integration's occluded viewport", () => {
            const { token } = measure(1000, undefined, { itemVisiblePercentThreshold: 50 });
            expect(token.sizeVisible).toBe(580);
            expect(token.scrollSize).toBe(580);
            expect(token.isViewable).toBe(true);
        });

        it("preserves the item percentage threshold when a tall row fills the remaining viewport", () => {
            const { token, items } = measure(1000, 335, { itemVisiblePercentThreshold: 50 });
            expect(token.scrollSize).toBe(245);
            expect(measure(1000, 0, { itemVisiblePercentThreshold: 50 }).token.scrollSize).toBe(580);
            expect(token.sizeVisible).toBe(245);
            expect(token.percentVisible).toBe(24.5);
            expect(token.percentOfScroller).toBe(100);
            expect(token.isViewable).toBe(false);
            expect(items).toEqual([]);
        });

        it("uses the remaining visible area for a viewport coverage threshold", () => {
            const { token, items } = measure(1000, 335, { viewAreaCoveragePercentThreshold: 100 });
            expect(token.percentOfScroller).toBe(100);
            expect(items).toHaveLength(1);
        });

        it("reports no viewable rows or non-finite coverage when the viewport is fully covered", () => {
            const { token, items } = measure(100, 600, { viewAreaCoveragePercentThreshold: 0 });
            expect(token.scrollSize).toBe(0);
            expect(token.sizeVisible).toBe(0);
            expect(token.percentOfScroller).toBe(0);
            expect(token.isViewable).toBe(false);
            expect(items).toEqual([]);
        });

        it("keeps zero-coverage rows viewable at a zero threshold without occlusion", () => {
            // The default config is a zero viewport-coverage threshold, which
            // historically admits rows with no visible pixels, such as a
            // zero-height row inside the viewport. Occlusion alone, not a
            // blanket visible-pixel requirement, gates this.
            const { token, items } = measure(0, undefined, { viewAreaCoveragePercentThreshold: 0 });
            expect(token.scrollSize).toBe(580);
            expect(token.sizeVisible).toBe(0);
            expect(token.isViewable).toBe(true);
            expect(items).toHaveLength(1);
        });
    });

    for (const rtl of [false, true]) {
        it(`uses horizontal start padding for visible pixels (rtl=${rtl})`, () => {
            const state = createMockState({
                idCache: ["row"],
                indexByKey: new Map([["row", 0]]),
                positions: [0],
                props: {
                    data: ["row"],
                    horizontal: true,
                    keyExtractor: (item: string) => item,
                    rtl,
                    stylePaddingLeft: rtl ? 70 : 20,
                    stylePaddingRight: rtl ? 20 : 70,
                },
                scroll: 0,
                sizes: new Map([["row", 100]]),
            });
            const ctx = createMockContext({
                [Signal.alignItemsAtEndPadding]: 10,
                containerItemKey0: "row",
                headerSize: 5,
                numContainers: 1,
                [Signal.stylePaddingTop]: 50,
            });
            ctx.state = state;

            updateViewableItems(
                ctx,
                [{ viewabilityConfig: { id: "horizontal", itemVisiblePercentThreshold: 60 } }],
                100,
                0,
                0,
            );

            const token = ctx.mapViewabilityAmountValues.get(0)!;
            expect(token.sizeVisible).toBe(65);
            expect(token.percentVisible).toBe(65);
            expect(token.isViewable).toBe(true);
        });
    }

    describe("setupViewability", () => {
        it("should create an inactive default config when no viewability props are provided", () => {
            const props = {};
            const result = setupViewability(props);
            const ctx = createMockContext();
            expect(result).toHaveLength(1);
            expect(result[0].viewabilityConfig).toMatchObject({ id: "", viewAreaCoveragePercentThreshold: 0 });
            expect(hasViewabilityConsumers(ctx, result)).toBe(false);
        });

        it("should keep a config without callbacks on the cheap viewability path", () => {
            const result = setupViewability({ viewabilityConfig: { startOffset: 40 } });
            const ctx = createMockContext();

            expect(result[0].viewabilityConfig).toMatchObject({
                id: "",
                startOffset: 40,
                viewAreaCoveragePercentThreshold: 0,
            });
            expect(hasViewabilityConsumers(ctx, result)).toBe(false);
        });

        it("should create viewability config from viewabilityConfig and onViewableItemsChanged", () => {
            const onViewableItemsChanged = () => {};
            const viewabilityConfig: ViewabilityConfig = {
                id: "test-config",
                viewAreaCoveragePercentThreshold: 50,
            };

            const props = {
                onViewableItemsChanged,
                viewabilityConfig,
            };

            const result = setupViewability(props);
            expect(result).toHaveLength(1);
            expect(result?.[0].onViewableItemsChanged).toBe(onViewableItemsChanged);
            expect(result?.[0].viewabilityConfig).toBe(viewabilityConfig);
        });

        it("should create default viewability config when only onViewableItemsChanged provided", () => {
            const onViewableItemsChanged = () => {};
            const props = { onViewableItemsChanged };

            const result = setupViewability(props);
            expect(result).toHaveLength(1);
            expect(result?.[0].viewabilityConfig.viewAreaCoveragePercentThreshold).toBe(0);
        });

        it("should merge existing viewabilityConfigCallbackPairs with new config", () => {
            const existingCallback = () => {};
            const newCallback = () => {};

            const existingPairs: ViewabilityConfigCallbackPair[] = [
                {
                    onViewableItemsChanged: existingCallback,
                    viewabilityConfig: { id: "existing", itemVisiblePercentThreshold: 25 },
                },
            ];

            const props = {
                onViewableItemsChanged: newCallback,
                viewabilityConfig: { id: "new", viewAreaCoveragePercentThreshold: 75 },
                viewabilityConfigCallbackPairs: existingPairs,
            };

            const result = setupViewability(props);
            expect(result).toHaveLength(2);
            expect(result?.[0]).toBe(existingPairs[0]);
            expect(result?.[1].onViewableItemsChanged).toBe(newCallback);
        });

        it("should handle viewabilityConfigCallbackPairs without additional config", () => {
            const callback = () => {};
            const pairs: ViewabilityConfigCallbackPair[] = [
                {
                    onViewableItemsChanged: callback,
                    viewabilityConfig: { id: "test", itemVisiblePercentThreshold: 50 },
                },
            ];

            const props = { viewabilityConfigCallbackPairs: pairs };
            const result = setupViewability(props);
            expect(result).toHaveLength(2);
            expect(result[0]).toEqual(pairs[0]);
            expect(result[1].viewabilityConfig.id).toBe("");
        });

        it("should handle edge case with missing viewabilityConfig id", () => {
            const props = {
                onViewableItemsChanged: () => {},
                viewabilityConfig: { viewAreaCoveragePercentThreshold: 50 } as ViewabilityConfig,
            };

            // Should handle gracefully even without id
            expect(() => setupViewability(props)).not.toThrow();
        });
    });

    describe("updateViewableItems", () => {
        let mockCtx: StateContext;
        let mockState: InternalState;
        let viewabilityPairs: ViewabilityConfigCallbackPair[];
        let onViewableItemsChangedCalls: any[];

        beforeEach(() => {
            onViewableItemsChangedCalls = [];

            mockCtx = createMockContext({
                containerItemKey0: "item-0",
                containerItemKey1: "item-1",
                containerItemKey2: "item-2",
                containerItemKey3: "item-3",
                containerItemKey4: "item-4",
                headerSize: 0,
                numContainers: 5,
                [Signal.stylePaddingTop]: 0,
            });

            mockState = createMockState();

            // Add viewability amount values for testing
            mockCtx.mapViewabilityAmountValues.set(0, {
                containerId: 0,
                index: 0,
                isViewable: true,
                item: mockState.props.data[0],
                key: "item-0",
                percentOfScroller: 20,
                percentVisible: 100,
                scrollSize: 500,
                size: 100,
                sizeVisible: 100,
            });

            viewabilityPairs = [
                {
                    onViewableItemsChanged: (info: OnViewableItemsChangedInfo<any>) => {
                        onViewableItemsChangedCalls.push(info);
                    },
                    viewabilityConfig: {
                        id: "test-config",
                        itemVisiblePercentThreshold: 50,
                    },
                },
            ];

            // Setup viewability first
            setupViewability({
                viewabilityConfigCallbackPairs: viewabilityPairs,
            });
        });

        it("replays current item data without changing membership or mutating old snapshots", () => {
            const sample = () => updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, 0, 2);
            sample();
            const initial = onViewableItemsChangedCalls[0].viewableItems;
            const replacement = { id: 0, text: "new" };
            mockState = createMockState();
            mockState.props.data![0] = replacement;
            sample();
            expect(onViewableItemsChangedCalls).toHaveLength(1);
            expect(initial[0].item.text).toBe("Item 0");
            expect(mockCtx.mapViewabilityConfigStates.get("test-config")?.byContainer[0]?.item).toBe(replacement);
        });

        it("retains an already visible row when it takes an exiting row's container", () => {
            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, 0, 1);
            mockState.containerItemKeys.set("item-1", 0);
            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, 1, 1);
            const current = mockCtx.mapViewabilityConfigStates.get("test-config")!;
            expect(current.byContainer[0]).toMatchObject({ isViewable: true, key: "item-1" });
            expect(onViewableItemsChangedCalls[1].changed.map((t: ViewToken) => t.key)).toEqual(["item-0"]);
        });

        it("drops row snapshots along with a removed config", () => {
            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, 0, 2);
            expect(mockCtx.mapViewabilityConfigStates.get("test-config")?.byContainer[0]?.isViewable).toBe(true);
            setupViewability({ viewabilityConfig: { id: "different" } }, mockCtx);
            expect(mockCtx.mapViewabilityConfigStates.get("test-config")?.byContainer[0]).toBeUndefined();
        });

        it("should update viewable items immediately when no minimumViewTime", () => {
            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, 0, 2, 0, 4);

            // Should trigger callback immediately
            expect(onViewableItemsChangedCalls).toHaveLength(1);
            expect(onViewableItemsChangedCalls[0]).toMatchObject({
                end: 2,
                endBuffered: 4,
                start: 0,
                startBuffered: 0,
            });
        });

        it("should exclude startOffset from the effective viewability viewport", () => {
            const calls: OnViewableItemsChangedInfo<any>[] = [];
            const pairs: ViewabilityConfigCallbackPair[] = [
                {
                    onViewableItemsChanged: (info) => calls.push(info),
                    viewabilityConfig: { id: "offset", startOffset: 100, viewAreaCoveragePercentThreshold: 0 },
                },
            ];

            updateMockViewableItems(mockState, mockCtx, pairs, 200, 0, 1);

            expect(calls).toHaveLength(1);
            expect(calls[0].viewableItems.map((token) => token.index)).toEqual([1]);
            expect(mockCtx.mapViewabilityAmountValues.get(1)).toMatchObject({
                index: 1,
                scrollSize: 100,
                sizeVisible: 100,
            });
        });

        it("should apply each callback pair's own startOffset", () => {
            const calls: number[][] = [];
            const pairs: ViewabilityConfigCallbackPair[] = [
                {
                    onViewableItemsChanged: (info) => calls.push(info.viewableItems.map((token) => token.index)),
                    viewabilityConfig: { id: "full", startOffset: 0, viewAreaCoveragePercentThreshold: 0 },
                },
                {
                    onViewableItemsChanged: (info) => calls.push(info.viewableItems.map((token) => token.index)),
                    viewabilityConfig: { id: "offset", startOffset: 100, viewAreaCoveragePercentThreshold: 0 },
                },
            ];

            updateMockViewableItems(mockState, mockCtx, pairs, 200, 0, 1);

            expect(calls).toEqual([[0, 1], [1]]);
        });

        it("publishes an exit exactly once when a row ends at the top edge", () => {
            const amounts: ViewAmountToken[] = [];
            mockCtx.mapViewabilityAmountCallbacks.set(0, new Set([(value: ViewAmountToken) => amounts.push(value)]));
            viewabilityPairs[0].viewabilityConfig = { id: "edge", viewAreaCoveragePercentThreshold: 0 };
            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 200, 0, 1);
            mockState.scroll = 100;
            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 200, 1, 2);
            mockState.scroll++;
            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 200, 1, 2);

            expect(onViewableItemsChangedCalls).toHaveLength(2);
            expect(onViewableItemsChangedCalls[1].changed).toMatchObject([
                { isViewable: false, key: "item-0" },
                { isViewable: true, key: "item-2" },
            ]);
            expect(amounts.at(-1)).toMatchObject({ isViewable: false, key: "item-0" });
        });

        it("reuses prepared keys and reads missing keys once across multiple thresholds", () => {
            const reads: number[] = [];
            mockState.props.keyExtractor = (item: { id: number }) => {
                reads.push(item.id);
                return `item-${item.id}`;
            };
            const pairs = [...viewabilityPairs, { viewabilityConfig: { id: "second", startOffset: 60 } }];
            updateMockViewableItems(mockState, mockCtx, pairs, 500, 0, 3);
            expect(reads).toEqual([]);
            mockState.idCache.length = 2;
            updateMockViewableItems(mockState, mockCtx, pairs, 500, 0, 3);
            expect(reads).toEqual([2, 3]);
            expect(onViewableItemsChangedCalls).toHaveLength(1);
        });

        it("should delay updates when minimumViewTime is set", async () => {
            const pairs: ViewabilityConfigCallbackPair[] = [
                {
                    onViewableItemsChanged: (info) => onViewableItemsChangedCalls.push(info),
                    viewabilityConfig: {
                        id: "delayed-config",
                        itemVisiblePercentThreshold: 50,
                        minimumViewTime: 100,
                    },
                },
            ];

            setupViewability({ viewabilityConfigCallbackPairs: pairs });

            updateMockViewableItems(mockState, mockCtx, pairs, 500, 0, 2);

            // Should not trigger immediately
            expect(onViewableItemsChangedCalls).toHaveLength(0);

            // Wait for timeout
            await new Promise((resolve) => setTimeout(resolve, 150));
            expect(onViewableItemsChangedCalls).toHaveLength(1);
        });

        it("should handle empty data gracefully", () => {
            const emptyState = createMockState({
                props: {
                    data: [],
                    keyExtractor: (item: any) => `item-${item.id}`,
                },
            });

            expect(() => {
                updateMockViewableItems(emptyState, mockCtx, viewabilityPairs, 500, 0, 0);
            }).not.toThrow();
        });

        it("should track viewable items changes correctly", () => {
            // First update with items 0-2 visible
            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, 0, 2);
            expect(onViewableItemsChangedCalls).toHaveLength(1);

            const firstCall = onViewableItemsChangedCalls[0];
            expect(firstCall.viewableItems).toHaveLength(3);
            expect(firstCall.changed.every((item: ViewToken) => item.isViewable)).toBe(true);
            expect(firstCall.start).toBe(0);
            expect(firstCall.end).toBe(2);
            expect(firstCall.startBuffered).toBe(0);
            expect(firstCall.endBuffered).toBe(2);

            // Reset calls
            onViewableItemsChangedCalls.length = 0;

            // Second update with different range (items 1-3)
            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, 1, 3);
            expect(onViewableItemsChangedCalls).toHaveLength(1);

            const secondCall = onViewableItemsChangedCalls[0];
            // Should have items becoming visible and invisible
            expect(secondCall.changed.length).toBeGreaterThan(0);
        });

        it("should recompute cached viewability when a prepended item keeps the same key at a new index", () => {
            const data = Array.from({ length: 13 }, (_, i) => ({ id: i < 10 ? `new-${i}` : `${i - 10}` }));
            const key = "item-2";
            const positions = Array.from({ length: 13 }, () => 1000);
            positions[12] = 0;
            mockState = createMockState({
                containerItemKeys: new Map([[key, 2]]),
                idCache: data.map((item) => `item-${item.id}`),
                indexByKey: new Map(data.map((item, index) => [`item-${item.id}`, index])),
                positions,
                props: {
                    data,
                    keyExtractor: (item: { id: string }) => `item-${item.id}`,
                },
                sizes: new Map([[key, 100]]),
            });
            mockCtx.values.set("containerItemKey2", key);
            mockCtx.mapViewabilityAmountValues.set(2, {
                containerId: 2,
                index: 2,
                isViewable: false,
                item: { id: "2" },
                key,
                percentOfScroller: 0,
                percentVisible: 0,
                scrollSize: 500,
                size: 100,
                sizeVisible: 0,
            });

            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, 12, 12);

            expect(onViewableItemsChangedCalls).toHaveLength(1);
            expect(onViewableItemsChangedCalls[0].viewableItems).toEqual([
                expect.objectContaining({ index: 12, isViewable: true, key }),
            ]);
        });

        it("should keep a moved previous viewable item viewable at its current index", () => {
            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, 0, 2);
            expect(onViewableItemsChangedCalls).toHaveLength(1);
            expect(onViewableItemsChangedCalls[0].viewableItems.map((token: ViewToken) => token.key)).toContain(
                "item-2",
            );

            onViewableItemsChangedCalls.length = 0;

            const data = Array.from({ length: 13 }, (_, i) => ({ id: i < 10 ? `new-${i}` : `${i - 10}` }));
            mockState.props.data = data;
            mockState.idCache = data.map((item) => `item-${item.id}`);
            mockState.indexByKey = new Map(data.map((item, index) => [`item-${item.id}`, index]));
            Array.from({ length: 13 }, (_, i) => i * 100).forEach((offset, index) =>
                setLayoutValue(mockState, "positions", index, offset),
            );
            mockState.scroll = 1000;
            mockState.sizes.set("item-2", 100);

            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, 10, 12);

            expect(onViewableItemsChangedCalls).toHaveLength(0);
            expect(mockCtx.mapViewabilityConfigStates?.get("test-config")?.viewableItems).toContainEqual(
                expect.objectContaining({ index: 12, isViewable: true, key: "item-2" }),
            );
            expect(mockCtx.mapViewabilityConfigStates?.get("test-config")?.viewableItems).toContainEqual(
                expect.objectContaining({ index: 10, isViewable: true, key: "item-0" }),
            );
        });

        it("should report a moved previous viewable item as not viewable when it leaves the range", () => {
            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, 0, 2);
            expect(onViewableItemsChangedCalls).toHaveLength(1);
            expect(onViewableItemsChangedCalls[0].viewableItems.map((token: ViewToken) => token.key)).toContain(
                "item-2",
            );

            onViewableItemsChangedCalls.length = 0;

            const data = Array.from({ length: 13 }, (_, i) => ({ id: i < 10 ? `new-${i}` : `${i - 10}` }));
            mockState.props.data = data;
            mockState.idCache = data.map((item) => `item-${item.id}`);
            mockState.indexByKey = new Map(data.map((item, index) => [`item-${item.id}`, index]));
            Array.from({ length: 13 }, (_, i) => i * 100).forEach((offset, index) =>
                setLayoutValue(mockState, "positions", index, offset),
            );
            mockState.sizes.set("item-2", 100);

            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, 0, 1);

            expect(onViewableItemsChangedCalls).toHaveLength(1);
            expect(onViewableItemsChangedCalls[0].viewableItems.map((token: ViewToken) => token.key)).not.toContain(
                "item-2",
            );
            expect(onViewableItemsChangedCalls[0].changed).toContainEqual(
                expect.objectContaining({ index: 12, isViewable: false, key: "item-2" }),
            );
        });

        it("should report a removed previous viewable item as not viewable", () => {
            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, 0, 2);
            expect(onViewableItemsChangedCalls).toHaveLength(1);
            expect(onViewableItemsChangedCalls[0].viewableItems.map((token: ViewToken) => token.key)).toContain(
                "item-2",
            );

            onViewableItemsChangedCalls.length = 0;

            const data = mockState.props.data.filter((item: { id: number }) => item.id !== 2);
            mockState.props.data = data;
            mockState.idCache = ["item-0", "item-1", "item-3", "item-4"];
            mockState.indexByKey = new Map([
                ["item-0", 0],
                ["item-1", 1],
                ["item-3", 2],
                ["item-4", 3],
            ]);
            [0, 100, 250, 450].forEach((offset, index) => setLayoutValue(mockState, "positions", index, offset));

            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, 0, 1);

            expect(onViewableItemsChangedCalls).toHaveLength(1);
            expect(onViewableItemsChangedCalls[0].changed).toContainEqual(
                expect.objectContaining({ index: 2, isViewable: false, key: "item-2" }),
            );
        });

        it("should report a previous viewable item with a missing current position as not viewable", () => {
            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, 0, 2);
            expect(onViewableItemsChangedCalls).toHaveLength(1);
            expect(onViewableItemsChangedCalls[0].viewableItems.map((token: ViewToken) => token.key)).toContain(
                "item-2",
            );

            onViewableItemsChangedCalls.length = 0;
            const store = mockState.layout!;
            const getOffset = store.getOffset.bind(store);
            const offsetSpy = spyOn(store, "getOffset").mockImplementation((index) =>
                index === 2 ? undefined : getOffset(index),
            );

            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, 0, 1);

            expect(onViewableItemsChangedCalls).toHaveLength(1);
            expect(onViewableItemsChangedCalls[0].changed).toContainEqual(
                expect.objectContaining({ index: 2, isViewable: false, key: "item-2" }),
            );
            offsetSpy.mockRestore();
        });

        it("should handle scroll position changes affecting viewability", () => {
            // Scroll down so first items are out of view
            const scrolledState = createMockState({ scroll: 300 });

            updateMockViewableItems(scrolledState, mockCtx, viewabilityPairs, 500, 2, 4);
            expect(onViewableItemsChangedCalls).toHaveLength(1);
        });

        it("should clean up negative sizeVisible entries", () => {
            // Create a mock setup where an item would compute to negative sizeVisible
            // This happens when an item is positioned way above the visible area
            mockState.sizes.set("item-99", 100);
            setLayoutValue(mockState, "positions", "item-99", -500); // Position way above visible area
            mockState.idCache[99] = "item-99";

            // Add a container mapping for this item
            mockCtx.values.set("containerItemKey99", "item-99");
            mockCtx.values.set("numContainers", 100);

            // Add an entry that will be recomputed
            mockCtx.mapViewabilityAmountValues.set(99, {
                containerId: 99,
                index: 99,
                isViewable: false,
                item: { id: 99, text: "Item 99" },
                key: "item-99",
                percentOfScroller: 0,
                percentVisible: 0,
                scrollSize: 500,
                size: 100,
                sizeVisible: 50, // Positive initially
            });

            expect(mockCtx.mapViewabilityAmountValues.has(99)).toBe(true);

            // Run updateViewableItems - the computeViewability should calculate negative sizeVisible
            // and the cleanup should remove it
            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, 0, 2);

            expect(mockCtx.mapViewabilityAmountValues.has(99)).toBe(false);
        });

        it("should fall back to estimated positions when stored positions are missing", () => {
            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, 0, 2);
            expect(onViewableItemsChangedCalls).toHaveLength(1);

            onViewableItemsChangedCalls.length = 0;
            setLayoutValue(mockState, "positions", 1, undefined);

            updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, 0, 2);

            expect(mockCtx.mapViewabilityAmountValues.has(1)).toBe(true);
            expect(onViewableItemsChangedCalls).toHaveLength(0);
        });

        it("should handle corrupted viewability state gracefully", () => {
            const corruptedPairs: ViewabilityConfigCallbackPair[] = [
                {
                    onViewableItemsChanged: null as any, // Corrupted callback
                    viewabilityConfig: {
                        id: "corrupted",
                        itemVisiblePercentThreshold: 50,
                    },
                },
            ];

            // First setup the viewability to create the map entry
            setupViewability({ viewabilityConfigCallbackPairs: corruptedPairs });

            expect(() => {
                updateMockViewableItems(mockState, mockCtx, corruptedPairs, 500, 0, 2);
            }).not.toThrow();
        });

        it("should handle very large scroll ranges", () => {
            const largeState = createMockState();
            largeState.props.data = Array.from({ length: 1000 }, (_, i) => ({ id: i, text: `Item ${i}` }));

            // Add idCache entries for the range we're testing
            for (let i = 0; i < 10; i++) {
                largeState.idCache[i] = `item-${i}`;
            }

            // Update with smaller range to avoid performance issues
            expect(() => {
                updateMockViewableItems(largeState, mockCtx, viewabilityPairs, 500, 0, 9);
            }).not.toThrow();
        });

        it("should handle performance with rapid successive calls", () => {
            const start = performance.now();

            // Simulate rapid scrolling with 100 updates
            for (let i = 0; i < 100; i++) {
                updateMockViewableItems(mockState, mockCtx, viewabilityPairs, 500, i % 3, (i % 3) + 2);
            }

            const duration = performance.now() - start;
            expect(duration).toBeLessThan(100); // Should complete in reasonable time
        });
    });

    describe("edge cases and error handling", () => {
        let mockCtx: StateContext;
        let mockState: InternalState;

        beforeEach(() => {
            mockCtx = createMockContext();
            mockState = createMockState();
        });

        it("should handle missing container mappings", () => {
            const pairs: ViewabilityConfigCallbackPair[] = [
                {
                    onViewableItemsChanged: () => {},
                    viewabilityConfig: {
                        id: "test",
                        itemVisiblePercentThreshold: 50,
                    },
                },
            ];

            setupViewability({ viewabilityConfigCallbackPairs: pairs });

            // Context has no container mappings
            expect(() => {
                updateMockViewableItems(mockState, mockCtx, pairs, 500, 0, 2);
            }).not.toThrow();
        });

        it("should handle viewability config without id", () => {
            const pairs: ViewabilityConfigCallbackPair[] = [
                {
                    onViewableItemsChanged: () => {},
                    viewabilityConfig: {
                        itemVisiblePercentThreshold: 50,
                    } as ViewabilityConfig, // Missing id
                },
            ];

            expect(() => {
                setupViewability({ viewabilityConfigCallbackPairs: pairs });
            }).not.toThrow();
        });

        it("should handle extreme scroll positions", () => {
            const extremeState = createMockState({
                scroll: Number.MAX_SAFE_INTEGER,
            });

            const pairs: ViewabilityConfigCallbackPair[] = [
                {
                    onViewableItemsChanged: () => {},
                    viewabilityConfig: {
                        id: "extreme",
                        itemVisiblePercentThreshold: 50,
                    },
                },
            ];

            setupViewability({ viewabilityConfigCallbackPairs: pairs });

            expect(() => {
                updateMockViewableItems(extremeState, mockCtx, pairs, 500, 0, 2);
            }).not.toThrow();
        });

        it("should handle NaN and Infinity values in viewability calculations", () => {
            const corruptedState = createMockState();
            corruptedState.sizes.set("item-0", NaN);
            setLayoutValue(corruptedState, "positions", "item-1", Infinity);

            const pairs: ViewabilityConfigCallbackPair[] = [
                {
                    onViewableItemsChanged: () => {},
                    viewabilityConfig: {
                        id: "nan-test",
                        itemVisiblePercentThreshold: 50,
                    },
                },
            ];

            setupViewability({ viewabilityConfigCallbackPairs: pairs });

            expect(() => {
                updateMockViewableItems(corruptedState, mockCtx, pairs, 500, 0, 2);
            }).not.toThrow();
        });
    });

    describe("viewability calculations", () => {
        let mockCtx: StateContext;
        let mockState: InternalState;

        beforeEach(() => {
            mockCtx = createMockContext({
                containerItemKey0: "item-0",
                containerItemKey1: "item-1",
                containerItemKey2: "item-2",
                containerItemKey3: "item-3",
                containerItemKey4: "item-4",
                headerSize: 30,
                numContainers: 5,
                [Signal.stylePaddingTop]: 20,
            });

            mockState = createMockState({ scroll: 100 });
        });

        it("should calculate viewability with itemVisiblePercentThreshold", () => {
            const pairs: ViewabilityConfigCallbackPair[] = [
                {
                    onViewableItemsChanged: () => {},
                    viewabilityConfig: {
                        id: "item-threshold",
                        itemVisiblePercentThreshold: 75,
                    },
                },
            ];

            setupViewability({ viewabilityConfigCallbackPairs: pairs });
            updateMockViewableItems(mockState, mockCtx, pairs, 400, 0, 4);

            // Check viewability amount values were computed
            expect(mockCtx.mapViewabilityAmountValues.size).toBeGreaterThan(0);
        });

        it("should calculate viewability with viewAreaCoveragePercentThreshold", () => {
            const pairs: ViewabilityConfigCallbackPair[] = [
                {
                    onViewableItemsChanged: () => {},
                    viewabilityConfig: {
                        id: "area-threshold",
                        viewAreaCoveragePercentThreshold: 25,
                    },
                },
            ];

            setupViewability({ viewabilityConfigCallbackPairs: pairs });
            updateMockViewableItems(mockState, mockCtx, pairs, 400, 0, 4);

            expect(mockCtx.mapViewabilityAmountValues.size).toBeGreaterThan(0);
        });

        it("should handle zero-sized items", () => {
            mockState.sizes.set("item-0", 0);

            const pairs: ViewabilityConfigCallbackPair[] = [
                {
                    onViewableItemsChanged: () => {},
                    viewabilityConfig: {
                        id: "zero-size",
                        itemVisiblePercentThreshold: 50,
                    },
                },
            ];

            setupViewability({ viewabilityConfigCallbackPairs: pairs });

            expect(() => {
                updateMockViewableItems(mockState, mockCtx, pairs, 400, 0, 2);
            }).not.toThrow();
        });

        it("should handle items entirely outside scroll area", () => {
            mockState.scroll = 1000; // Scroll far past all items

            const pairs: ViewabilityConfigCallbackPair[] = [
                {
                    onViewableItemsChanged: () => {},
                    viewabilityConfig: {
                        id: "outside",
                        itemVisiblePercentThreshold: 1,
                    },
                },
            ];

            setupViewability({ viewabilityConfigCallbackPairs: pairs });
            updateMockViewableItems(mockState, mockCtx, pairs, 400, 0, 4);

            // Should handle gracefully
            expect(mockCtx.mapViewabilityAmountValues.size).toBeGreaterThanOrEqual(0);
        });

        it("should trigger viewability amount callbacks", () => {
            let callbackTriggered = false;
            let callbackValue: ViewAmountToken | undefined;

            mockCtx.mapViewabilityAmountCallbacks.set(
                0,
                new Set([
                    (value: ViewAmountToken) => {
                        callbackTriggered = true;
                        callbackValue = value;
                    },
                ]),
            );

            const pairs: ViewabilityConfigCallbackPair[] = [
                {
                    onViewableItemsChanged: () => {},
                    viewabilityConfig: {
                        id: "callback-test",
                        itemVisiblePercentThreshold: 50,
                    },
                },
            ];

            setupViewability({ viewabilityConfigCallbackPairs: pairs });
            updateMockViewableItems(mockState, mockCtx, pairs, 400, 0, 2);

            expect(callbackTriggered).toBe(true);
            expect(callbackValue).toBeDefined();
            expect(callbackValue?.containerId).toBe(0);
        });
    });

    describe("performance and stress testing", () => {
        it("should handle large datasets efficiently", () => {
            const largeData = Array.from({ length: 10000 }, (_, i) => ({ id: i, text: `Item ${i}` }));
            const mockCtx = createMockContext({
                headerSize: 0,
                numContainers: 100,
                [Signal.stylePaddingTop]: 0,
            });

            // Create container mappings for first 100 items
            for (let i = 0; i < 100; i++) {
                mockCtx.values.set(`containerItemKey${i}`, `item-${i}`);
            }

            const mockState = createMockState({
                props: {
                    data: largeData,
                    keyExtractor: (item: any) => `item-${item.id}`,
                },
            });

            // Populate sizes, positions, and idCache for test
            for (let i = 0; i < 100; i++) {
                mockState.sizes.set(`item-${i}`, 100);
                setLayoutValue(mockState, "positions", `item-${i}`, i * 100);
                mockState.idCache[i] = `item-${i}`;
            }

            const pairs: ViewabilityConfigCallbackPair[] = [
                {
                    onViewableItemsChanged: () => {},
                    viewabilityConfig: {
                        id: "large-dataset",
                        itemVisiblePercentThreshold: 50,
                    },
                },
            ];

            setupViewability({ viewabilityConfigCallbackPairs: pairs });

            const start = performance.now();
            updateMockViewableItems(mockState, mockCtx, pairs, 1000, 0, 99);
            const duration = performance.now() - start;

            expect(duration).toBeLessThan(50); // Should be fast even with large dataset
        });

        it("should handle rapid updates without memory leaks", () => {
            const mockCtx = createMockContext({
                headerSize: 0,
                numContainers: 10,
                [Signal.stylePaddingTop]: 0,
            });

            const mockState = createMockState();

            const pairs: ViewabilityConfigCallbackPair[] = [
                {
                    onViewableItemsChanged: () => {},
                    viewabilityConfig: {
                        id: "rapid-test",
                        itemVisiblePercentThreshold: 50,
                    },
                },
            ];

            setupViewability({ viewabilityConfigCallbackPairs: pairs });

            // Perform many rapid updates
            for (let i = 0; i < 1000; i++) {
                updateMockViewableItems(mockState, mockCtx, pairs, 500, i % 5, (i % 5) + 2);
            }

            // Check that maps don't grow unbounded
            expect(mockCtx.mapViewabilityAmountValues.size).toBeLessThan(100);
        });
    });
});

for (const useDataSource of [false, true]) {
    it(`discards delayed viewability after replacing ${useDataSource ? "dataSource" : "data"}`, () => {
        const source = (id: string) => ({ getItem: () => ({ id }), getKey: () => id, getLength: () => 1 });
        const calls: OnViewableItemsChangedInfo[] = [];
        const ctx = createMockContext(
            {},
            {
                idCache: ["old"],
                indexByKey: new Map([["old", 0]]),
                props: {
                    data: [{ id: "old" }],
                    ...(useDataSource ? { dataSource: source("old") } : {}),
                    estimatedItemSize: 100,
                    keyExtractor: (item: any) => item.id,
                },
                scrollLength: 500,
            },
        );
        setLayoutValue(ctx.state, 0, 0, 100);
        const pairs = setupViewability({
            onViewableItemsChanged: (info) => calls.push(info),
            viewabilityConfig: { minimumViewTime: 100 },
        });
        ctx.state.viewabilityConfigCallbackPairs = pairs;
        let now = 0;
        const clock = spyOn(performance, "now").mockImplementation(() => now);
        const callbacks: Array<() => void> = [];
        const timer = spyOn(ctx.state.scheduledWork, "timeout").mockImplementation((callback: any) => {
            callbacks.push(callback);
            return 1 as any;
        });
        try {
            updateViewableItems(ctx, pairs, 500, 0, 0);
            if (useDataSource) ctx.state.props.dataSource = source("new");
            else ctx.state.props.data = [{ id: "new" }];
            ctx.state.idCache = ["new"];
            ctx.state.indexByKey = new Map([["new", 0]]);
            callbacks.shift()!();
            expect(calls).toHaveLength(0);
            updateViewableItems(ctx, pairs, 500, 0, 0);
            expect(calls).toHaveLength(0);
            now = 100;
            callbacks.shift()!();
            expect(calls[0].viewableItems[0]).toMatchObject({ item: { id: "new" }, key: "new" });
        } finally {
            timer.mockRestore();
            clock.mockRestore();
            ctx.state.scheduledWork.dispose();
        }
    });
}
