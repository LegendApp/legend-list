import { Signal } from "@/state/Signal";
import { afterEach, describe, expect, it } from "bun:test";
import { getLayoutOffsets, getLayoutValue, setLayoutValue } from "../helpers/layoutStore";
import "../setup";

import { calculateItemsInView } from "../../src/core/calculateItemsInView";
import { interruptUserScroll } from "../../src/core/cancelScroll";
import { rearmEndFollowIfSettled } from "../../src/core/finishMaintainScrollAtEnd";
import { finishScrollTo } from "../../src/core/finishScrollTo";
import { restoreItemSizeEstimates, saveItemSizeEstimates } from "../../src/core/itemSizeCache";
import { prepareMVCP } from "../../src/core/mvcp";
import { updateItemSizesBatch } from "../../src/core/updateItemSizes";
import { Platform } from "../../src/platform/Platform";
import { listen$ } from "../../src/state/state";
import { createImperativeHandle } from "../../src/utils/createImperativeHandle";
import { createMockContext } from "../__mocks__/createMockContext";

const originalPlatform = Platform.OS;

afterEach(() => {
    Platform.OS = originalPlatform;
});

describe("size-cache invalidation reader anchoring", () => {
    it("does not restore the old reader after a queued target executes and late sizes arrive", async () => {
        Platform.OS = "ios";
        const originalRAF = globalThis.requestAnimationFrame;
        const originalCancelRAF = globalThis.cancelAnimationFrame;
        const frames = new Map<number, FrameRequestCallback>();
        let nextFrame = 0;
        globalThis.requestAnimationFrame = (callback) => {
            frames.set(++nextFrame, callback);
            return nextFrame;
        };
        globalThis.cancelAnimationFrame = (id) => {
            frames.delete(id);
        };
        const flushFrame = () => {
            const callbacks = Array.from(frames.values());
            frames.clear();
            for (const callback of callbacks) callback(Date.now());
        };
        const data = Array.from({ length: 30 }, (_, index) => index);
        const ctx = createMockContext(
            {
                headerSize: 0,
                [Signal.numColumns]: 1,
                numContainers: 16,
                readyToRender: true,
                [Signal.stylePaddingTop]: 0,
            },
            {
                didContainersLayout: true,
                didDataChange: true,
                didFinishInitialScroll: true,
                didLoad: true,
                endBuffered: 8,
                idCache: data.map((index) => `item_${index}`),
                indexByKey: new Map(data.map((index) => [`item_${index}`, index])),
                positions: data.map((index) => index * 100),
                props: { data, estimatedItemSize: 100 },
                scroll: 425,
                scrollLength: 320,
                sizes: new Map(data.map((index) => [`item_${index}`, 100])),
                sizesKnown: new Map(data.map((index) => [`item_${index}`, 100])),
                startBuffered: 3,
                totalSize: 3000,
                visibleContentAnchor: { key: "item_4", offset: 25 },
            },
        );
        const dispatchedOffsets: number[] = [];
        ctx.state.refScroller.current = {
            getScrollableNode: () => ({}),
            scrollTo: ({ y }) => {
                dispatchedOffsets.push(y!);
            },
        } as NonNullable<typeof ctx.state.refScroller.current>;
        ctx.state.triggerCalculateItemsInView = (params) => calculateItemsInView(ctx, params);
        try {
            const handle = createImperativeHandle(ctx);
            const pending = handle.scrollToIndex({ animated: false, index: 20 });
            expect(ctx.state.scrollingTo).toBeUndefined();
            expect(!!ctx.state.scrollRequest?.waiting).toBe(true);
            handle.clearCaches();
            ctx.state.didDataChange = false;
            flushFrame();
            flushFrame();
            expect(dispatchedOffsets).toEqual([2000]);
            finishScrollTo(ctx);
            await pending;
            updateItemSizesBatch(ctx, [{ itemKey: "item_19", size: { height: 140, width: 400 } }]);
            expect(handle.anchorVisibleContent({ hold: false })).toEqual({ key: "item_20", offset: 0 });
            expect(ctx.state.scroll).toBeGreaterThan(2000);
        } finally {
            ctx.state.scheduledWork.dispose();
            globalThis.requestAnimationFrame = originalRAF;
            globalThis.cancelAnimationFrame = originalCancelRAF;
        }
    });

    it("refreshes authoritative fixed sizes ahead of retained estimates", () => {
        let fixedSize = 80;
        const ctx = createMockContext(
            { [Signal.numColumns]: 1, numContainers: 2, numContainersPooled: 2, readyToRender: true },
            {
                didFinishInitialScroll: true,
                idCache: ["item_0", "item_1"],
                props: {
                    data: [0, 1],
                    estimatedItemSize: 72,
                    getFixedItemSize: () => fixedSize,
                    keyExtractor: (_, index) => `item_${index}`,
                },
                scrollLength: 400,
                sizes: new Map([
                    ["item_0", 80],
                    ["item_1", 80],
                ]),
                sizesKnown: new Map([
                    ["item_0", 80],
                    ["item_1", 80],
                ]),
                totalSize: 160,
            },
        );
        ctx.state.triggerCalculateItemsInView = () => calculateItemsInView(ctx, { forceFullItemPositions: true });
        const handle = createImperativeHandle(ctx);
        fixedSize = 120;
        handle.clearCaches();
        expect(getLayoutOffsets(ctx.state)).toEqual([0, 120]);
        expect(ctx.state.totalSize).toBe(240);
        expect(ctx.state.sizesKnown.get("item_0")).toBe(120);
    });

    for (const platform of ["ios", "android", "web"] as const) {
        for (const explicit of [false, true]) {
            it(`respects data MVCP after cache invalidation with an explicit anchor ${explicit} on ${platform}`, () => {
                Platform.OS = platform;
                const data = Array.from({ length: 10 }, (_, index) => ({ id: `row-${index}` }));
                const ctx = createMockContext(
                    { isWithinMaintainScrollAtEndThreshold: true, [Signal.numColumns]: 1, readyToRender: true },
                    {
                        didContainersLayout: true,
                        didFinishInitialScroll: true,
                        endFollowInterrupted: true,
                        idCache: data.map((item) => item.id),
                        idsInView: ["row-2"],
                        indexByKey: new Map(data.map((item, index) => [item.id, index])),
                        positions: data.map((_, index) => index * 100),
                        props: {
                            data,
                            estimatedItemSize: 100,
                            keyExtractor: (item) => item.id,
                            maintainScrollAtEnd: true,
                        },
                        scroll: 225,
                        scrollLength: 500,
                        sizes: new Map(data.map((item) => [item.id, 100])),
                        totalSize: 1000,
                    },
                );
                try {
                    const handle = createImperativeHandle(ctx);
                    handle.clearCaches();
                    if (explicit) handle.anchorVisibleContent({ key: "row-2" });

                    rearmEndFollowIfSettled(ctx);
                    const remainedInterrupted = ctx.state.endFollowInterrupted;

                    const adjust = prepareMVCP(ctx, true);
                    const nextData = [{ id: "new-0" }, { id: "new-1" }, { id: "new-2" }, ...data];
                    ctx.state.props.data = nextData;
                    ctx.state.indexByKey.clear();
                    for (const [index, item] of nextData.entries()) {
                        ctx.state.indexByKey.set(item.id, index);
                        setLayoutValue(ctx.state, "positions", index, index * 100);
                    }
                    adjust?.();

                    expect(ctx.state.scroll).toBe(explicit ? 525 : 225);
                    expect(remainedInterrupted).toBe(explicit);
                    if (!explicit) expect(ctx.state.visibleContentAnchor).toBeUndefined();
                } finally {
                    ctx.state.scheduledWork.dispose();
                }
            });
        }

        it(`keeps the partially visible key and offset through grow/shrink remeasurement on ${platform}`, () => {
            Platform.OS = platform;
            const data = Array.from({ length: 30 }, (_, index) => ({ id: `row-${index}` }));
            const heights = data.map((_, index) => (index % 3 === 0 ? 180 : 80));
            let position = 0;
            const positions = heights.map((height) => {
                const top = position;
                position += height;
                return top;
            });
            const ctx = createMockContext(
                {
                    headerSize: 0,
                    [Signal.numColumns]: 1,
                    numContainers: 16,
                    readyToRender: true,
                    [Signal.stylePaddingTop]: 0,
                },
                {
                    didContainersLayout: true,
                    didFinishInitialScroll: true,
                    didLoad: true,
                    endBuffered: 20,
                    idCache: data.map((item) => item.id),
                    indexByKey: new Map(data.map((item, index) => [item.id, index])),
                    positions,
                    props: {
                        data,
                        estimatedItemSize: 72,
                        keyExtractor: (item) => item.id,
                    },
                    scroll: positions[16] + 25,
                    scrollLength: 320,
                    sizes: new Map(data.map((item, index) => [item.id, heights[index]])),
                    sizesKnown: new Map(data.map((item, index) => [item.id, heights[index]])),
                    startBuffered: 14,
                    totalSize: position,
                },
            );
            ctx.state.triggerCalculateItemsInView = (params) => calculateItemsInView(ctx, params);
            const handle = createImperativeHandle(ctx);
            const publishedSizes: number[] = [];
            const stop = listen$(ctx, "totalSize", (size) => publishedSizes.push(size));
            const originalScroll = ctx.state.scroll;

            for (const scale of [1.4, 1]) {
                handle.clearCaches({ mode: "sizes" });
                expect(ctx.state.sizesKnown.size).toBe(0);
                expect(ctx.state.scroll - getLayoutValue(ctx.state, "positions", 16)!).toBe(25);
                // Independent committed batches arrive below, at, and above the reader.
                for (const indices of [[17, 18, 19], [16], [14, 15]]) {
                    updateItemSizesBatch(
                        ctx,
                        indices.map((index) => ({
                            itemKey: data[index].id,
                            size: { height: Math.round(heights[index] * scale), width: 400 },
                        })),
                    );
                    expect(ctx.state.scroll - getLayoutValue(ctx.state, "positions", 16)!).toBe(25);
                    expect(handle.anchorVisibleContent({ hold: false })).toEqual({ key: "row-16", offset: 25 });
                }
            }

            expect(ctx.state.scroll).toBe(originalScroll);
            expect(ctx.state.totalSize).toBe(position);
            expect(publishedSizes.length).toBeGreaterThan(0);
            expect(publishedSizes.every((size) => size > 0)).toBe(true);
            interruptUserScroll(ctx);
            expect(ctx.state.visibleContentAnchor).toBeUndefined();
            stop();
            ctx.state.scheduledWork.dispose();
        });
    }
});

it("keeps a full cache clear invalidated after the reopened data changes", () => {
    const data = [{ id: "a" }, { id: "b" }];
    const keyExtractor = (item: { id: string }) => item.id;
    const renderItem = () => null;
    const context = (items: typeof data) =>
        createMockContext(
            {},
            {
                indexByKey: new Map(items.map((item, index) => [item.id, index])),
                lastLayout: { height: 200, width: 320, x: 0, y: 0 },
                props: { data: items, estimatedItemSize: 50, keyExtractor, renderItem },
            },
        );
    const measured = context(data);
    measured.state.sizesKnown.set("b", 400);
    saveItemSizeEstimates(measured, keyExtractor);
    const reopened = context([...data]);
    restoreItemSizeEstimates(reopened, 320, keyExtractor);
    expect(reopened.state.sizes.get("b")).toBe(400);

    createImperativeHandle(reopened).clearCaches({ mode: "full" });
    reopened.state.props.data = [...data, { id: "c" }];
    restoreItemSizeEstimates(reopened, 320, keyExtractor);
    expect(reopened.state.sizes.has("b")).toBe(false);
    // The original array and extractor aliases must not resurrect the discarded snapshot either.
    const again = context(data);
    restoreItemSizeEstimates(again, 320, keyExtractor);
    expect(again.state.sizes.size).toBe(0);
});
