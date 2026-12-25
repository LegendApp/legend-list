import { WorkKey } from "@/core/ScheduledWork";
import { Signal } from "@/state/Signal";
import * as slotSignal from "@/state/slotSignals";
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import { getContainerSlot } from "../../src/core/containerItemMetadata";
import { getLayoutValue, setLayoutValue } from "../helpers/layoutStore";
import "../setup";

import { calculateItemsInView } from "../../src/core/calculateItemsInView";
import { cancelImperativeScroll } from "../../src/core/cancelImperativeScroll";
import { createContainerItemMetadata } from "../../src/core/containerItemMetadata";
import { rearmEndFollowIfSettled } from "../../src/core/finishMaintainScrollAtEnd";
import { finishScrollTo } from "../../src/core/finishScrollTo";
import * as initialScrollLifecycleModule from "../../src/core/initialScrollLifecycle";
import { rebuildLayoutStoreExact } from "../../src/core/layoutStoreLifecycle";
import { runScrollIfIdle } from "../../src/core/scrollRequestTracker";
import { scrollToEnd } from "../../src/core/scrollToEnd";
import * as scrollToIndexModule from "../../src/core/scrollToIndex";
import { updateItemSizesBatch } from "../../src/core/updateItemSizes";
import { updateScroll } from "../../src/core/updateScroll";
import { Platform } from "../../src/platform/Platform";
import { createImperativeHandle } from "../../src/utils/createImperativeHandle";
import { getId } from "../../src/utils/getId";
import { createMockContext } from "../__mocks__/createMockContext";

describe("createImperativeHandle.scrollToEnd", () => {
    let scrollToIndexSpy: ReturnType<typeof spyOn>;

    beforeEach(() => {
        scrollToIndexSpy = spyOn(scrollToIndexModule, "scrollToIndex");
        scrollToIndexSpy.mockImplementation(() => undefined);
    });

    afterEach(() => {
        scrollToIndexSpy.mockRestore();
    });

    const installRafMock = () => {
        const originalRAF = globalThis.requestAnimationFrame;
        const rafCallbacks: FrameRequestCallback[] = [];

        globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
            rafCallbacks.push(cb);
            return rafCallbacks.length;
        }) as any;

        return {
            flushRaf: () => {
                const callbacks = rafCallbacks.splice(0, rafCallbacks.length);
                callbacks.forEach((cb) => cb(Date.now()));
            },
            restore: () => {
                globalThis.requestAnimationFrame = originalRAF;
            },
        };
    };

    it("forwards the caller offset unchanged for a content-end target", () => {
        const ctx = createMockContext(
            { footerSize: 10 },
            {
                props: {
                    contentInset: { bottom: 14, left: 0, right: 0, top: 0 },
                    data: [1, 2, 3],
                    stylePaddingBottom: 6,
                },
            },
        );

        const handle = createImperativeHandle(ctx);
        handle.scrollToEnd({ animated: false, viewOffset: 5 });

        expect(scrollToIndexSpy).toHaveBeenCalledWith(
            ctx,
            expect.objectContaining({
                animated: false,
                index: 2,
                isScrollToEnd: true,
                viewOffset: 5,
                viewPosition: 1,
            }),
        );
    });

    it("runs tracked internal end scrolls without creating the imperative handle", async () => {
        const ctx = createMockContext({}, {
            didDataChange: true,
            didFinishInitialScroll: true,
            props: { data: [1] },
        } as any);

        await runScrollIfIdle(ctx, () => scrollToEnd(ctx, { animated: false }));

        expect(scrollToIndexSpy).toHaveBeenCalledWith(
            ctx,
            expect.objectContaining({ animated: false, index: 0, viewPosition: 1 }),
        );
        expect(ctx.state.scheduledWork.has(WorkKey.imperativeScrollReady)).toBe(false);
        expect(ctx.state.scrollRequest?.pendingEnd).toBeUndefined();
    });

    it("resolves tracked internal end scrolls through the shared completion owner", async () => {
        scrollToIndexSpy.mockImplementation((nextCtx) => {
            nextCtx.state.scrollingTo = { offset: 100 };
        });
        const ctx = createMockContext({}, { didFinishInitialScroll: true, props: { data: [1] } });
        createImperativeHandle(ctx);

        const scrollPromise = runScrollIfIdle(ctx, () => scrollToEnd(ctx, { animated: true }));
        let resolved = false;
        void scrollPromise.then(() => {
            resolved = true;
        });
        await Promise.resolve();

        expect(resolved).toBe(false);
        expect(ctx.state.scrollRequest?.pendingEnd).toBeUndefined();

        finishScrollTo(ctx);
        await scrollPromise;
        expect(resolved).toBe(true);
    });

    it("does not let a tracked internal end scroll supersede an active imperative scroll", async () => {
        scrollToIndexSpy.mockImplementation((nextCtx, params) => {
            nextCtx.state.scrollingTo = { animated: params.animated, index: params.index, offset: 100 };
        });
        const ctx = createMockContext({}, { didFinishInitialScroll: true, props: { data: [1, 2] } });
        const handle = createImperativeHandle(ctx);
        const imperativePromise = handle.scrollToIndex({ animated: true, index: 0 });
        const imperativeTarget = ctx.state.scrollingTo;
        let imperativeResolved = false;
        void imperativePromise.then(() => {
            imperativeResolved = true;
        });

        await runScrollIfIdle(ctx, () => scrollToEnd(ctx, { animated: true }));

        expect(imperativeResolved).toBe(false);
        expect(ctx.state.scrollingTo).toBe(imperativeTarget);
        expect(scrollToIndexSpy).toHaveBeenCalledTimes(1);

        finishScrollTo(ctx);
        await imperativePromise;
        expect(imperativeResolved).toBe(true);
    });

    it("does not let a tracked internal end scroll supersede an imperative request awaiting commit", async () => {
        scrollToIndexSpy.mockImplementation((nextCtx, params) => {
            nextCtx.state.scrollingTo = { animated: params.animated, index: params.index, offset: 100 };
        });
        const scheduleCommit = mock(() => {});
        const ctx = createMockContext({}, { didFinishInitialScroll: true, props: { data: [1, 2] } });
        const handle = createImperativeHandle(ctx, scheduleCommit);
        const imperativePromise = handle.scrollToEnd({ animated: true });
        let imperativeResolved = false;
        void imperativePromise.then(() => {
            imperativeResolved = true;
        });

        await runScrollIfIdle(ctx, () => scrollToEnd(ctx, { animated: true }));

        expect(imperativeResolved).toBe(false);
        expect(ctx.state.scrollRequest?.pendingEnd).toBeDefined();
        expect(scrollToIndexSpy).not.toHaveBeenCalled();

        ctx.state.scrollRequest?.pendingEnd?.();
        finishScrollTo(ctx);
        await imperativePromise;
        expect(imperativeResolved).toBe(true);
    });

    it("returns full content size in getState().contentLength", () => {
        const ctx = createMockContext(
            {
                footerSize: 12,
                headerSize: 24,
                [Signal.stylePaddingTop]: 8,
                totalSize: 200,
            },
            {
                props: {
                    contentInset: { bottom: 10, left: 0, right: 0, top: 0 },
                    stylePaddingBottom: 16,
                },
            },
        );

        const handle = createImperativeHandle(ctx);
        const state = handle.getState();

        expect(state.contentLength).toBe(24 + 12 + 8 + 16 + 200 + 10);
    });

    it("reads the source length once per snapshot only when a trailing gap can affect it", () => {
        const getLength = mock(() => 3);
        const ctx = createMockContext(
            { totalSize: 180 },
            {
                props: {
                    dataSource: {
                        getItem: (index) => index,
                        getKey: String,
                        getLength,
                        getRevision: () => 0,
                        subscribe: () => () => {},
                    },
                },
                scroll: 20,
                scrollLength: 100,
            },
        );
        const handle = createImperativeHandle(ctx);
        getLength.mockClear();
        expect(handle.getState()).toMatchObject({ contentLength: 180, distanceFromEnd: 60 });
        expect(getLength).not.toHaveBeenCalled();

        ctx.scrollAxisGap = 8;
        expect(handle.getState()).toMatchObject({ contentLength: 172, distanceFromEnd: 52 });
        expect(getLength).toHaveBeenCalledTimes(1);
    });

    it("returns average item sizes by public item type keys", () => {
        const ctx = createMockContext(
            {},
            {
                averageSizes: {
                    "": { avg: 72, num: 5 },
                    header: { avg: 40, num: 2 },
                },
            },
        );

        const state = createImperativeHandle(ctx).getState();

        expect(state.getAverageItemSizes()).toEqual({
            default: { average: 72, count: 5 },
            header: { average: 40, count: 2 },
        });
    });

    it("returns the native scroll ref as the animatable ref when available", () => {
        const nativeScrollRef = { __nativeTag: 7 };
        const scroller = {
            flashScrollIndicators: () => {},
            getNativeScrollRef: () => nativeScrollRef,
            getScrollableNode: () => ({}),
            getScrollResponder: () => ({}),
            scrollTo: () => {},
            scrollToEnd: () => {},
        };
        const ctx = createMockContext(
            {},
            {
                refScroller: { current: scroller },
            },
        );

        expect(createImperativeHandle(ctx).getAnimatableRef().__nativeTag).toBe(7);
    });

    it("falls back to the scroller as the animatable ref", () => {
        const scroller = {
            flashScrollIndicators: () => {},
            getScrollableNode: () => ({}),
            getScrollResponder: () => ({}),
            scrollTo: () => {},
            scrollToEnd: () => {},
        };
        const ctx = createMockContext(
            {},
            {
                refScroller: { current: scroller },
            },
        );

        const handle = createImperativeHandle(ctx);
        expect(handle.getAnimatableRef()).toBe(handle.getNativeScrollRef());
    });

    it("does not mark synthetic content inset reports as scroll progress", () => {
        const ctx = createMockContext(
            {},
            {
                hasScrolled: false,
                initialScroll: {
                    index: 2,
                },
                props: {
                    data: [1, 2, 3],
                },
                scroll: 120,
                scrollingTo: {
                    index: 2,
                    isInitialScroll: true,
                    offset: 120,
                },
            },
        );

        const handle = createImperativeHandle(ctx);
        handle.reportContentInset({ bottom: 20 });

        expect(ctx.state.contentInsetOverride).toEqual({ bottom: 20 });
        expect(ctx.state.hasScrolled).toBe(false);
    });

    it("retargets active bottom initial scrolls when synthetic content inset changes", () => {
        const retargetSpy = spyOn(initialScrollLifecycleModule, "retargetActiveInitialScrollAtEnd");
        retargetSpy.mockImplementation(() => true);
        const ctx = createMockContext(
            {},
            {
                didFinishInitialScroll: false,
                initialScroll: {
                    index: 2,
                    kind: "index",
                    viewPosition: 1,
                },

                props: {
                    data: [1, 2, 3],
                },
            },
        );

        const handle = createImperativeHandle(ctx);
        handle.reportContentInset({ bottom: 20 });
        handle.reportContentInset({ bottom: 20 });

        expect(retargetSpy).toHaveBeenCalledTimes(1);
        expect(retargetSpy).toHaveBeenCalledWith(ctx);

        retargetSpy.mockRestore();
    });

    it("exposes positions and indices through accessors", () => {
        const ctx = createMockContext(
            {},
            {
                idCache: ["a", "b"],
                indexByKey: new Map([
                    ["a", 0],
                    ["b", 1],
                ]),
                positions: [10, 40],
                props: {
                    data: [{ id: "a" }, { id: "b" }],
                    dataKey: "thread-1",
                },
            },
        );

        const state = createImperativeHandle(ctx).getState();

        expect(state.dataKey).toBe("thread-1");
        expect((state as Record<string, unknown>).positions).toBeUndefined();
        expect(state.indexByKey("b")).toBe(1);
        expect(state.indexByKey("missing")).toBeUndefined();
        expect(state.positionAtIndex(0)).toBe(10);
        expect(state.positionByKey("b")).toBe(40);
    });

    it("clearCaches invalidates known sizes while retaining provisional extent", () => {
        const calls: string[] = [];
        const triggerCalculateItemsInView = mock(() => {
            calls.push("calculate");
        });
        const ctx = createMockContext(
            { totalSize: 420 },
            {
                averageSizes: { "": { avg: 50, num: 4 }, header: { avg: 20, num: 2 } },
                props: {
                    data: [{ id: "a" }, { id: "b" }],
                },
                scrollForNextCalculateItemsInView: { bottom: 300, top: 100 },
                sizes: new Map([
                    ["a", 42],
                    ["b", 63],
                ]),
                sizesKnown: new Map([
                    ["a", 45],
                    ["b", 64],
                ]),
                totalSize: 420,
                triggerCalculateItemsInView,
            },
        );
        const triggerFirstLayout = mock(() => {
            calls.push("layout:0");
        });
        const triggerSecondLayout = mock(() => {
            calls.push("layout:1");
        });
        ctx.viewRefs.set(0, { current: null, triggerLayout: triggerFirstLayout });
        ctx.viewRefs.set(1, { current: null, triggerLayout: triggerSecondLayout });

        const handle = createImperativeHandle(ctx);
        handle.clearCaches();

        expect(Array.from(ctx.state.sizes)).toEqual([
            ["a", 42],
            ["b", 63],
        ]);
        expect(ctx.state.sizesKnown.size).toBe(0);
        expect(Object.keys(ctx.state.averageSizes)).toEqual([]);
        expect(ctx.state.scrollForNextCalculateItemsInView).toBeUndefined();
        expect(ctx.state.totalSize).toBe(420);
        expect(ctx.values.get("totalSize")).toBe(420);
        expect(triggerFirstLayout).toHaveBeenCalledTimes(0);
        expect(triggerSecondLayout).toHaveBeenCalledTimes(0);
        expect(ctx.values.get(Signal.containerLayoutEpoch)).toBe(1);
        expect(calls).toEqual(["calculate"]);
        expect(triggerCalculateItemsInView).toHaveBeenCalledWith({ doMVCP: true, forceFullItemPositions: true });
    });

    it("clearCaches invalidates fixed sizes without discarding container types", () => {
        const item = { id: "a" };
        const getFixedItemSize = () => 40;
        const ctx = createMockContext(
            {},
            {
                props: {
                    data: [item],
                    getFixedItemSize,
                },
            },
        );
        const metadata = createContainerItemMetadata(ctx.state, 0, item, "row");
        metadata.getFixedItemSize = getFixedItemSize;
        metadata.fixedItemSize = 40;
        getContainerSlot(ctx.state, 0).item = metadata;

        createImperativeHandle(ctx).clearCaches();

        expect(ctx.state.containerSlots[0]?.item?.itemType).toBe("row");
        expect(ctx.state.containerSlots[0]?.item?.getFixedItemSize).toBeUndefined();
        expect(ctx.state.containerSlots[0]?.item?.fixedItemSize).toBeUndefined();
    });

    it("clearCaches leaves variable fixed-size offsets estimated until rows are materialized", () => {
        const ctx = createMockContext(
            {},
            {
                props: {
                    data: [{ id: "a" }, { id: "b" }, { id: "c" }],
                    estimatedItemSize: 100,
                    getFixedItemSize: (_item, index) => (index === 0 ? 300 : 60),
                    keyExtractor: (item: { id: string }) => item.id,
                },
            },
        );
        rebuildLayoutStoreExact(ctx);

        const handle = createImperativeHandle(ctx);
        handle.clearCaches();
        const state = handle.getState();

        expect(state.positionAtIndex(1)).toBe(100);
        expect(state.positionAtIndex(2)).toBe(200);
        expect(ctx.state.sizes.size).toBe(0);
        expect(ctx.state.sizesKnown.size).toBe(0);
        expect(ctx.state.totalSize).toBe(300);
    });

    it("setItemSize updates item measurement through the public ref", () => {
        const onItemSizeChanged = mock(() => {});
        const ctx = createMockContext(
            {},
            {
                didContainersLayout: true,
                didFinishInitialScroll: true,
                endBuffered: 1,
                indexByKey: new Map([["item_0", 0]]),
                props: {
                    data: [{ id: "a" }],
                    onItemSizeChanged,
                },
                sizes: new Map([["item_0", 40]]),
                sizesKnown: new Map([["item_0", 40]]),
                startBuffered: 0,
                totalSize: 40,
            },
        );

        const handle = createImperativeHandle(ctx);
        handle.setItemSize("item_0", { height: 72, width: 320 });

        expect(ctx.state.sizesKnown.get("item_0")).toBe(72);
        expect(ctx.state.totalSize).toBe(72);
        expect(ctx.values.get("totalSize")).toBe(72);
        expect(onItemSizeChanged).toHaveBeenCalledWith({
            index: 0,
            itemData: { id: "a" },
            itemKey: "item_0",
            previous: 40,
            size: 72,
        });
    });

    it("keeps every assigned slot addressable after a full cache clear with a smaller range", () => {
        const data = Array.from({ length: 1000 }, (_, i) => ({ id: `item_${i}` }));
        const ctx = createMockContext(
            { numContainers: 16, numContainersPooled: 16, otherAxisSize: 320, readyToRender: true },
            {
                didContainersLayout: true,
                didFinishInitialScroll: true,
                isFirst: false,
                props: {
                    data,
                    drawDistance: 0,
                    estimatedItemSize: 40,
                    keyExtractor: (item) => item.id,
                    recycleItems: true,
                },
                scrollLength: 640,
            },
        );
        try {
            ctx.state.triggerCalculateItemsInView = (params) => calculateItemsInView(ctx, params);
            rebuildLayoutStoreExact(ctx);
            calculateItemsInView(ctx, { forceFullItemPositions: true });
            const handle = createImperativeHandle(ctx);
            handle.clearCaches();
            const before = ctx.state.containerItemKeys.size;
            expect(before).toBeGreaterThan(5);
            ctx.state.scrollLength = 80;
            handle.clearCaches({ mode: "full" });
            expect(ctx.state.endBuffered).toBeLessThan(before - 1);
            expect(ctx.state.containerItemKeys.size).toBeGreaterThan(0);
            for (const [key, id] of ctx.state.containerItemKeys) {
                expect(ctx.state.indexByKey.get(key)).toBe(ctx.values.get(slotSignal.index(id)));
                expect(ctx.values.get(`containerItemKey${id}`)).toBe(key);
            }
        } finally {
            ctx.state.scheduledWork.dispose();
        }
    });

    it("clearCaches full mode also clears key and position caches", () => {
        const ctx = createMockContext(
            {},
            {
                columnSpans: [1],
                columns: [1],
                idCache: ["a", "b"],
                indexByKey: new Map([
                    ["a", 0],
                    ["b", 1],
                ]),
                positions: [0, 50],
                props: {
                    data: [{ id: "a" }, { id: "b" }],
                },
            },
        );

        const handle = createImperativeHandle(ctx);
        handle.clearCaches({ mode: "full" });

        expect(ctx.state.indexByKey.size).toBe(0);
        expect(ctx.state.idCache.length).toBe(0);
    });

    it("clearCaches full mode discards sizes and the reader anchor without MVCP", () => {
        const triggerCalculateItemsInView = mock(() => {});
        const ctx = createMockContext(
            { totalSize: 100 },
            {
                didContainersLayout: true,
                positions: [0, 50],
                props: { data: [{ id: "a" }, { id: "b" }] },
                scroll: 60,
                sizes: new Map([
                    ["item_0", 50],
                    ["item_1", 50],
                ]),
                triggerCalculateItemsInView,
                visibleContentAnchor: { key: "item_1", offset: 10 },
            },
        );

        createImperativeHandle(ctx).clearCaches({ mode: "full" });

        expect(ctx.state.sizes.size).toBe(0);
        expect(ctx.state.totalSize).toBe(0);
        expect(ctx.values.get("totalSize")).toBe(0);
        expect(ctx.state.visibleContentAnchor).toBeUndefined();
        expect(triggerCalculateItemsInView).toHaveBeenCalledWith({ doMVCP: false, forceFullItemPositions: true });
    });

    for (const owner of ["following", "scrollingTo"] as const) {
        it(`clearCaches does not capture a reader anchor while ${owner} owns the position`, () => {
            const ctx = createMockContext(
                { isFollowingEnd: owner === "following" },
                {
                    didContainersLayout: true,
                    idCache: ["item_0", "item_1"],
                    positions: [0, 50],
                    props: { data: [{ id: "a" }, { id: "b" }] },
                    scroll: 60,
                    scrollingTo: owner === "scrollingTo" ? { offset: 50 } : undefined,
                },
            );

            createImperativeHandle(ctx).clearCaches();

            expect(ctx.state.visibleContentAnchor).toBeUndefined();
        });
    }

    it("clearCaches captures the reader anchor when nothing owns the position", () => {
        const ctx = createMockContext(
            {},
            {
                didContainersLayout: true,
                idCache: ["item_0", "item_1"],
                positions: [0, 50],
                props: { data: [{ id: "a" }, { id: "b" }], estimatedItemSize: 50 },
                scroll: 60,
            },
        );

        createImperativeHandle(ctx).clearCaches();

        expect(ctx.state.visibleContentAnchor).toEqual({ key: "item_1", offset: 10, sizeOnly: true });
    });

    it("returns a promise that resolves when finishScrollTo runs", async () => {
        scrollToIndexSpy.mockImplementation((nextCtx) => {
            nextCtx.state.scrollingTo = { offset: 100 };
        });
        const ctx = createMockContext(
            {},
            {
                props: {
                    data: [1, 2, 3],
                },
            },
        );

        const handle = createImperativeHandle(ctx);
        const scrollPromise = handle.scrollToEnd({ animated: false });

        let resolved = false;
        void scrollPromise.then(() => {
            resolved = true;
        });
        await Promise.resolve();
        expect(resolved).toBe(false);

        finishScrollTo(ctx);
        await scrollPromise;
        expect(resolved).toBe(true);
    });

    it("resolves previous pending promise when a new imperative scroll starts", async () => {
        scrollToIndexSpy.mockImplementation((nextCtx) => {
            nextCtx.state.scrollingTo = { offset: 100 };
        });
        const ctx = createMockContext(
            {},
            {
                props: {
                    data: [1, 2, 3],
                },
            },
        );

        const handle = createImperativeHandle(ctx);
        const firstPromise = handle.scrollToEnd({ animated: true });
        const secondPromise = handle.scrollToEnd({ animated: true });

        await firstPromise;
        finishScrollTo(ctx);
        await secondPromise;
    });

    it("supersedes unfinished initial scroll ownership before queuing scrollToEnd", async () => {
        const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;
        const canceledFrames: number[] = [];
        globalThis.cancelAnimationFrame = ((frame: number) => {
            canceledFrames.push(frame);
        }) as typeof cancelAnimationFrame;

        try {
            const scheduleCommit = mock(() => {});
            const ctx = createMockContext({}, {
                didFinishInitialScroll: false,
                initialScroll: {
                    bootstrap: {
                        mountFrameCount: 1,
                        passCount: 1,
                        scroll: 100,
                        seedContentOffset: 0,
                    },
                    index: 2,
                    kind: "index",
                    viewPosition: 1,
                },

                props: {
                    data: [1, 2, 3],
                },
                scrollingTo: {
                    index: 2,
                    isInitialScroll: true,
                    offset: 100,
                },
            } as any);
            ctx.state.scheduledWork.register(WorkKey.initialScrollFrame, () => cancelAnimationFrame(42));
            const handle = createImperativeHandle(ctx, scheduleCommit);
            const promise = handle.scrollToEnd({ animated: true });

            expect(canceledFrames).toContain(42);
            expect(ctx.state.didFinishInitialScroll).toBe(true);
            expect(ctx.state.initialScroll ?? ctx.state.initialScrollAnchor).toBeUndefined();
            expect(ctx.state.initialScroll ?? ctx.state.initialScrollAnchor).toBeUndefined();
            expect(ctx.state.scrollingTo).toBeUndefined();
            expect(ctx.state.scrollRequest?.pendingEnd).toBeDefined();
            expect(scheduleCommit).toHaveBeenCalledTimes(1);

            cancelImperativeScroll(ctx.state);
            await promise;
        } finally {
            globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
        }
    });

    it("does not let stale completion work resolve a superseding request", async () => {
        const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
        const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;
        const scheduledFrames: FrameRequestCallback[] = [];
        let nextFrameId = 0;

        globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => {
            scheduledFrames.push(callback);
            return nextFrameId++;
        }) as typeof requestAnimationFrame;
        globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;
        scrollToIndexSpy.mockImplementation((nextCtx, params) => {
            nextCtx.state.scrollingTo = {
                animated: true,
                index: params.index,
                offset: params.index * 100,
            };
            nextCtx.state.scheduledWork.frame(() => finishScrollTo(nextCtx), WorkKey.checkFinishedScrollFrame);
        });

        try {
            const ctx = createMockContext({}, { props: { data: [1, 2, 3] } } as any);
            const handle = createImperativeHandle(ctx);
            let firstResolveCount = 0;
            let secondResolveCount = 0;

            const firstPromise = handle.scrollToIndex({ animated: true, index: 1 }).then(() => {
                firstResolveCount++;
            });
            const staleCompletionFrame = scheduledFrames[0]!;
            const secondPromise = handle.scrollToIndex({ animated: true, index: 2 }).then(() => {
                secondResolveCount++;
            });

            await firstPromise;
            expect(firstResolveCount).toBe(1);
            expect(secondResolveCount).toBe(0);
            expect(ctx.state.scrollingTo?.index).toBe(2);

            staleCompletionFrame(0);
            await Promise.resolve();

            expect(secondResolveCount).toBe(0);
            expect(ctx.state.scrollingTo?.index).toBe(2);

            scheduledFrames[1]!(0);
            await secondPromise;

            expect(secondResolveCount).toBe(1);
            expect(ctx.state.scrollingTo).toBeUndefined();
        } finally {
            globalThis.requestAnimationFrame = originalRequestAnimationFrame;
            globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
        }
    });

    it("waits for data and MVCP settling before starting imperative scroll", async () => {
        const originalRAF = globalThis.requestAnimationFrame;
        const rafCallbacks: FrameRequestCallback[] = [];

        globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
            rafCallbacks.push(cb);
            return rafCallbacks.length;
        }) as any;

        const flushRaf = () => {
            const callbacks = rafCallbacks.splice(0, rafCallbacks.length);
            callbacks.forEach((cb) => cb(Date.now()));
        };

        try {
            const ctx = createMockContext({}, {
                didDataChange: true,
                ignoreScrollFromMVCP: { lt: 10 },
                props: {
                    data: [1, 2, 3],
                },
            } as any);

            const handle = createImperativeHandle(ctx);
            const promise = handle.scrollToEnd({ animated: false });

            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            ctx.state.didDataChange = false;
            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            ctx.state.ignoreScrollFromMVCP = undefined;
            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            flushRaf();
            expect(scrollToIndexSpy).toHaveBeenCalledTimes(1);

            await promise;
        } finally {
            globalThis.requestAnimationFrame = originalRAF;
        }
    });

    it("does not wait when only dataChangeNeedsScrollUpdate is true", async () => {
        const ctx = createMockContext({}, {
            dataChangeNeedsScrollUpdate: true,
            didColumnsChange: false,
            didDataChange: false,
            ignoreScrollFromMVCP: undefined,
            props: {
                data: [1, 2, 3],
            },
        } as any);

        const handle = createImperativeHandle(ctx);
        const promise = handle.scrollToEnd({ animated: false });

        expect(scrollToIndexSpy).toHaveBeenCalledTimes(1);
        await promise;
    });

    it("does not delay imperative scrolls for an active mvcp anchor lock alone", async () => {
        const ctx = createMockContext({}, {
            mvcpAnchorLock: {
                expiresAt: Date.now() + 1000,
                id: "item_1",
                position: 120,
                quietPasses: 0,
            },
            props: {
                data: [1, 2, 3],
            },
        } as any);

        const handle = createImperativeHandle(ctx);
        const promise = handle.scrollToEnd({ animated: false });

        expect(scrollToIndexSpy).toHaveBeenCalledTimes(1);
        await promise;
    });

    it("does not wait for measurement when the target index starts in range", async () => {
        const ctx = createMockContext({}, {
            props: {
                data: [1, 2, 3],
            },
        } as any);

        const handle = createImperativeHandle(ctx);
        const promise = handle.scrollToIndex({ animated: false, index: 2 });

        expect(scrollToIndexSpy).toHaveBeenCalledTimes(1);
        expect(scrollToIndexSpy).toHaveBeenCalledWith(
            ctx,
            expect.objectContaining({
                animated: false,
                index: 2,
            }),
        );
        await promise;
    });

    it("waits for anchored tail measurement when the target index starts in range", async () => {
        const { flushRaf, restore } = installRafMock();

        try {
            const ctx = createMockContext({}, {
                props: {
                    anchoredEndSpace: { anchorIndex: 2 },
                    data: [1, 2, 3, 4],
                },
            } as any);
            ctx.state.sizesKnown.set("item_2", 64);

            const handle = createImperativeHandle(ctx);
            const promise = handle.scrollToIndex({ animated: false, index: 3 });

            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            ctx.state.sizesKnown.set("item_3", 88);
            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            flushRaf();
            expect(scrollToIndexSpy).toHaveBeenCalledTimes(1);
            expect(scrollToIndexSpy).toHaveBeenCalledWith(
                ctx,
                expect.objectContaining({
                    animated: false,
                    index: 3,
                }),
            );

            await promise;
        } finally {
            restore();
        }
    });

    it("waits for anchored tail measurement before scrolling to the end", async () => {
        const { flushRaf, restore } = installRafMock();

        try {
            const ctx = createMockContext({}, {
                props: {
                    anchoredEndSpace: { anchorIndex: 2 },
                    data: [1, 2, 3],
                },
            } as any);

            const handle = createImperativeHandle(ctx);
            const promise = handle.scrollToEnd({ animated: false });

            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            ctx.state.sizesKnown.set("item_2", 72);
            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            flushRaf();
            expect(scrollToIndexSpy).toHaveBeenCalledTimes(1);
            expect(scrollToIndexSpy).toHaveBeenCalledWith(
                ctx,
                expect.objectContaining({
                    animated: false,
                    index: 2,
                    viewPosition: 1,
                }),
            );

            await promise;
        } finally {
            restore();
        }
    });

    it("waits for an out-of-range target index to become valid when the request starts during settling", async () => {
        const originalRAF = globalThis.requestAnimationFrame;
        const rafCallbacks: FrameRequestCallback[] = [];

        globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
            rafCallbacks.push(cb);
            return rafCallbacks.length;
        }) as any;

        const flushRaf = () => {
            const callbacks = rafCallbacks.splice(0, rafCallbacks.length);
            callbacks.forEach((cb) => cb(Date.now()));
        };

        try {
            const ctx = createMockContext({}, {
                didDataChange: true,
                props: {
                    data: [1, 2, 3],
                },
            } as any);

            const handle = createImperativeHandle(ctx);
            const promise = handle.scrollToIndex({ animated: false, index: 5 });

            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            ctx.state.didDataChange = false;
            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            ctx.state.props.data = [1, 2, 3, 4, 5, 6];
            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            flushRaf();
            expect(scrollToIndexSpy).toHaveBeenCalledTimes(1);
            expect(scrollToIndexSpy).toHaveBeenCalledWith(
                ctx,
                expect.objectContaining({
                    animated: false,
                    index: 5,
                }),
            );

            await promise;
        } finally {
            globalThis.requestAnimationFrame = originalRAF;
        }
    });

    it("waits for an out-of-range anchored target index to become valid and measured", async () => {
        const originalRAF = globalThis.requestAnimationFrame;
        const rafCallbacks: FrameRequestCallback[] = [];

        globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
            rafCallbacks.push(cb);
            return rafCallbacks.length;
        }) as any;

        const flushRaf = () => {
            const callbacks = rafCallbacks.splice(0, rafCallbacks.length);
            callbacks.forEach((cb) => cb(Date.now()));
        };

        try {
            const ctx = createMockContext({}, {
                didDataChange: false,
                props: {
                    data: [1, 2, 3],
                },
            } as any);

            const handle = createImperativeHandle(ctx);
            const promise = handle.scrollToIndex({ animated: false, index: 3 });

            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            ctx.state.didDataChange = true;
            ctx.state.props.data = [1, 2, 3, 4, 5];
            ctx.state.props.anchoredEndSpace = { anchorIndex: 3 };
            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            ctx.state.didDataChange = false;
            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            ctx.state.sizesKnown.set("item_3", 72);
            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            ctx.state.sizesKnown.set("item_4", 88);
            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            flushRaf();
            expect(scrollToIndexSpy).toHaveBeenCalledTimes(1);
            expect(scrollToIndexSpy).toHaveBeenCalledWith(
                ctx,
                expect.objectContaining({
                    animated: false,
                    index: 3,
                }),
            );

            await promise;
        } finally {
            globalThis.requestAnimationFrame = originalRAF;
        }
    });

    it("does not wait for tail measurement when anchored target is before the anchor", async () => {
        const { flushRaf, restore } = installRafMock();

        try {
            const ctx = createMockContext({}, {
                props: {
                    data: [1, 2, 3],
                },
            } as any);

            const handle = createImperativeHandle(ctx);
            const promise = handle.scrollToIndex({ animated: false, index: 3 });

            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            ctx.state.props.data = [1, 2, 3, 4, 5];
            ctx.state.props.anchoredEndSpace = { anchorIndex: 4 };
            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            flushRaf();
            expect(scrollToIndexSpy).toHaveBeenCalledTimes(1);
            expect(scrollToIndexSpy).toHaveBeenCalledWith(
                ctx,
                expect.objectContaining({
                    animated: false,
                    index: 3,
                }),
            );

            await promise;
        } finally {
            restore();
        }
    });

    it("does not wait for tail measurement when anchoredEndSpace has an invalid anchor", async () => {
        const { flushRaf, restore } = installRafMock();

        try {
            const ctx = createMockContext({}, {
                props: {
                    data: [1, 2, 3],
                },
            } as any);

            const handle = createImperativeHandle(ctx);
            const promise = handle.scrollToIndex({ animated: false, index: 3 });

            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            ctx.state.props.data = [1, 2, 3, 4, 5];
            ctx.state.props.anchoredEndSpace = { anchorIndex: -1 };
            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            flushRaf();
            expect(scrollToIndexSpy).toHaveBeenCalledTimes(1);
            expect(scrollToIndexSpy).toHaveBeenCalledWith(
                ctx,
                expect.objectContaining({
                    animated: false,
                    index: 3,
                }),
            );

            await promise;
        } finally {
            restore();
        }
    });

    it("does not wait for tail measurement when fixed item size is available", async () => {
        const { flushRaf, restore } = installRafMock();

        try {
            const ctx = createMockContext({}, {
                props: {
                    data: [1, 2, 3],
                    getFixedItemSize: () => 48,
                },
            } as any);

            const handle = createImperativeHandle(ctx);
            const promise = handle.scrollToIndex({ animated: false, index: 3 });

            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            ctx.state.props.data = [1, 2, 3, 4, 5];
            ctx.state.props.anchoredEndSpace = { anchorIndex: 3 };
            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            flushRaf();
            expect(scrollToIndexSpy).toHaveBeenCalledTimes(1);
            expect(scrollToIndexSpy).toHaveBeenCalledWith(
                ctx,
                expect.objectContaining({
                    animated: false,
                    index: 3,
                }),
            );

            await promise;
        } finally {
            restore();
        }
    });

    it("runs a deferred anchored scroll after timeout when the tail never measures", async () => {
        const { flushRaf, restore } = installRafMock();
        const originalDateNow = Date.now;
        let now = 0;

        Date.now = () => now;

        try {
            const ctx = createMockContext({}, {
                props: {
                    data: [1, 2, 3],
                },
            } as any);

            const handle = createImperativeHandle(ctx);
            const promise = handle.scrollToIndex({ animated: false, index: 3 });

            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            ctx.state.props.data = [1, 2, 3, 4, 5];
            ctx.state.props.anchoredEndSpace = { anchorIndex: 3 };
            now = 100;
            flushRaf();
            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            now = 801;
            flushRaf();
            expect(scrollToIndexSpy).toHaveBeenCalledTimes(1);
            expect(scrollToIndexSpy).toHaveBeenCalledWith(
                ctx,
                expect.objectContaining({
                    animated: false,
                    index: 3,
                }),
            );

            await promise;
        } finally {
            Date.now = originalDateNow;
            restore();
        }
    });

    it("does not run a deferred out-of-range scroll after a later imperative scroll supersedes it", async () => {
        const { flushRaf, restore } = installRafMock();

        try {
            const ctx = createMockContext({}, {
                props: {
                    data: [1, 2, 3],
                },
            } as any);

            const handle = createImperativeHandle(ctx);
            const firstPromise = handle.scrollToIndex({ animated: false, index: 3 });

            expect(scrollToIndexSpy).not.toHaveBeenCalled();

            const secondPromise = handle.scrollToIndex({ animated: false, index: 1 });

            expect(scrollToIndexSpy).toHaveBeenCalledTimes(1);
            expect(scrollToIndexSpy).toHaveBeenCalledWith(
                ctx,
                expect.objectContaining({
                    animated: false,
                    index: 1,
                }),
            );

            ctx.state.props.data = [1, 2, 3, 4, 5];
            ctx.state.sizesKnown.set("item_4", 88);
            flushRaf();
            flushRaf();
            expect(scrollToIndexSpy).toHaveBeenCalledTimes(1);

            await firstPromise;
            await secondPromise;
        } finally {
            restore();
        }
    });

    it("cancels readiness polling and settles its promise during disposal", async () => {
        const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
        const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;
        const callbacks = new Map<number, FrameRequestCallback>();
        const cancelCalls: number[] = [];
        let lateCallback: FrameRequestCallback | undefined;
        globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => {
            lateCallback = callback;
            callbacks.set(0, callback);
            return 0;
        }) as typeof requestAnimationFrame;
        globalThis.cancelAnimationFrame = ((id: number) => {
            cancelCalls.push(id);
            callbacks.delete(id);
        }) as typeof cancelAnimationFrame;

        try {
            const ctx = createMockContext({}, { didDataChange: true, props: { data: [1, 2, 3] } } as any);
            const handle = createImperativeHandle(ctx);
            const promise = handle.scrollToIndex({ animated: false, index: 2 });
            let resolved = false;
            void promise.then(() => {
                resolved = true;
            });

            cancelImperativeScroll(ctx.state);
            lateCallback?.(0);
            await Promise.resolve();

            expect(cancelCalls).toEqual([0]);
            expect(callbacks.size).toBe(0);
            expect(resolved).toBe(true);
            expect(scrollToIndexSpy).not.toHaveBeenCalled();
        } finally {
            globalThis.requestAnimationFrame = originalRequestAnimationFrame;
            globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
        }
    });

    it("settles a scrollToEnd promise that is pending a layout commit during disposal", async () => {
        const scheduleCommit = mock(() => {});
        const ctx = createMockContext({}, { props: { data: [1, 2, 3] } } as any);
        const handle = createImperativeHandle(ctx, scheduleCommit);
        const promise = handle.scrollToEnd({ animated: false });
        let resolveCount = 0;
        void promise.then(() => {
            resolveCount++;
        });

        expect(scheduleCommit).toHaveBeenCalledTimes(1);
        expect(ctx.state.scrollRequest?.pendingEnd).toBeDefined();

        cancelImperativeScroll(ctx.state);
        cancelImperativeScroll(ctx.state);
        await promise;

        expect(resolveCount).toBe(1);
        expect(ctx.state.scrollRequest?.pendingEnd).toBeUndefined();
        expect(ctx.state.scrollRequest).toBeUndefined();
        expect(scrollToIndexSpy).not.toHaveBeenCalled();
    });

    it("can queue a fresh end scroll when cleanup replays on a live state", async () => {
        const ctx = createMockContext({}, { props: { data: [1, 2, 3] } } as any);
        const handle = createImperativeHandle(ctx, () => {});
        const canceled = handle.scrollToEnd({ animated: false });
        const stale = ctx.state.scrollRequest!.pendingEnd!;
        cancelImperativeScroll(ctx.state);
        await canceled;
        const promise = handle.scrollToEnd({ animated: true });
        stale();
        expect(scrollToIndexSpy).not.toHaveBeenCalled();
        ctx.state.scrollRequest!.pendingEnd!();
        expect(scrollToIndexSpy).toHaveBeenCalledWith(
            ctx,
            expect.objectContaining({
                animated: true,
                index: 2,
                viewPosition: 1,
            }),
        );
        await promise;
    });

    it("settles an active scrollToOffset promise during cancellation", async () => {
        const ctx = createMockContext(
            { totalSize: 1000 },
            {
                didFinishInitialScroll: true,
                refScroller: {
                    current: {
                        getScrollableNode: () => ({}),
                        scrollTo: mock(() => {}),
                    },
                } as any,
                scrollLength: 200,
            },
        );
        const handle = createImperativeHandle(ctx);
        const promise = handle.scrollToOffset({ animated: false, offset: 300 });
        let resolveCount = 0;
        void promise.then(() => {
            resolveCount++;
        });

        expect(ctx.state.scrollingTo).toBeDefined();

        cancelImperativeScroll(ctx.state);
        await promise;

        expect(resolveCount).toBe(1);
        expect(ctx.state.scrollingTo).toBeUndefined();
        expect(ctx.state.scrollRequest).toBeUndefined();
    });
});

describe("createImperativeHandle visible anchors", () => {
    const createKeyedList = (keyExtractor?: (item: string, index: number) => string) => {
        const data = ["a", "b", "c"];
        const ctx = createMockContext(
            { totalSize: 300 },
            {
                didContainersLayout: true,
                didFinishInitialScroll: true,
                positions: [0, 100, 200],
                props: { data, getFixedItemSize: () => 100, keyExtractor },
                queuedInitialLayout: true,
                scroll: 110,
                scrollLength: 100,
            },
        );
        ctx.state.indexByKey = new Map(data.map((_, index) => [getId(ctx.state, index), index]));
        return ctx;
    };

    it("returns a string anchor key without a keyExtractor", () => {
        const ctx = createKeyedList();
        try {
            expect(createImperativeHandle(ctx).anchorVisibleContent()).toEqual({ key: "1", offset: 10 });
            expect(ctx.state.visibleContentAnchor).toEqual({ key: getId(ctx.state, 1), offset: 10 });
        } finally {
            ctx.state.scheduledWork.dispose();
        }
    });

    it("reads without changing an existing hold, observed scroll state, or end intent", () => {
        const ctx = createKeyedList();
        const existing = { key: "0", offset: 25 };
        ctx.state.visibleContentAnchor = existing;
        ctx.state.scroll = 0;
        ctx.state.refScroller.current = { getCurrentScrollOffset: () => 110 } as any;
        ctx.values.set("isFollowingEnd", true);
        try {
            const handle = createImperativeHandle(ctx);
            expect(handle.anchorVisibleContent({ hold: false })).toEqual({ key: "1", offset: 10 });
            expect(handle.anchorVisibleContent({ hold: false, key: "2" })).toEqual({ key: "2", offset: -90 });
            expect(ctx.state.visibleContentAnchor).toBe(existing);
            expect(ctx.state.scroll).toBe(0);
            expect(ctx.state.scrollHistory).toEqual([]);
            expect(ctx.state.endFollowInterrupted).toBeUndefined();
            expect(ctx.values.get("isFollowingEnd")).toBe(true);
        } finally {
            ctx.state.scheduledWork.dispose();
        }
    });

    for (const getter of [false, true]) {
        it(`captures and holds the observed offset with a synchronous getter ${getter}`, () => {
            const ctx = createKeyedList();
            ctx.state.scroll = 0;
            ctx.state.lastNativeScroll = 110;
            if (getter) ctx.state.refScroller.current = { getCurrentScrollOffset: () => 125 } as any;
            ctx.values.set("isFollowingEnd", true);
            try {
                const offset = getter ? 25 : 10;
                expect(createImperativeHandle(ctx).anchorVisibleContent()).toEqual({ key: "1", offset });
                expect(ctx.state.visibleContentAnchor).toEqual({ key: getId(ctx.state, 1), offset });
                expect(ctx.state.scroll).toBe(100 + offset);
                expect(ctx.state.hasScrolled).toBeUndefined();
                expect(ctx.values.get("isFollowingEnd")).toBe(false);
            } finally {
                ctx.state.scheduledWork.dispose();
            }
        });
    }

    it("returns the chosen item's offset and holds that item instead of the first visible item", () => {
        const ctx = createKeyedList();
        try {
            expect(createImperativeHandle(ctx).anchorVisibleContent({ key: "2" })).toEqual({ key: "2", offset: -90 });
            expect(ctx.state.visibleContentAnchor).toEqual({ key: getId(ctx.state, 2), offset: -90 });
        } finally {
            ctx.state.scheduledWork.dispose();
        }
    });

    it("returns a snapshot at the following end without replacing a hold or changing scroll state", () => {
        const ctx = createKeyedList();
        const existing = { key: "0", offset: 0 };
        ctx.state.visibleContentAnchor = existing;
        ctx.values.set("isFollowingEnd", true);
        ctx.values.set("isAtEnd", true);
        ctx.state.refScroller.current = { getCurrentScrollOffset: () => 125 } as any;
        try {
            expect(createImperativeHandle(ctx).anchorVisibleContent()).toEqual({ key: "1", offset: 25 });
            expect(ctx.state.visibleContentAnchor).toBe(existing);
            expect(ctx.state.scroll).toBe(110);
            expect(ctx.values.get("isFollowingEnd")).toBe(true);
        } finally {
            ctx.state.scheduledWork.dispose();
        }
    });

    for (const hold of [false, true]) {
        for (const key of [undefined, "1"]) {
            it(`waits for initial and fresh-data placement with hold ${hold} and key ${key}`, () => {
                const ctx = createKeyedList();
                ctx.values.set("isFollowingEnd", true);
                const handle = createImperativeHandle(ctx);
                try {
                    ctx.state.didFinishInitialScroll = false;
                    expect(handle.anchorVisibleContent({ hold, key })).toBeUndefined();
                    expect(ctx.state.visibleContentAnchor).toBeUndefined();
                    expect(ctx.values.get("isFollowingEnd")).toBe(true);
                    ctx.state.didFinishInitialScroll = true;
                    ctx.state.freshDataTransitionEpoch = 1;
                    ctx.state.handledFreshDataTransitionEpoch = 0;
                    expect(handle.anchorVisibleContent({ hold, key })).toBeUndefined();
                    expect(ctx.state.visibleContentAnchor).toBeUndefined();
                    expect(ctx.values.get("isFollowingEnd")).toBe(true);
                    ctx.state.handledFreshDataTransitionEpoch = 1;
                    expect(handle.anchorVisibleContent({ hold, key })).toEqual({ key: "1", offset: 10 });
                    expect(ctx.state.visibleContentAnchor).toEqual(
                        hold ? { key: getId(ctx.state, 1), offset: 10 } : undefined,
                    );
                    expect(ctx.values.get("isFollowingEnd")).toBe(!hold);
                } finally {
                    ctx.state.scheduledWork.dispose();
                }
            });
        }
    }

    it("leaves an existing hold and scroll untouched when no positioned item can be captured", () => {
        const ctx = createKeyedList();
        const existing = { key: "0", offset: 25 };
        ctx.state.visibleContentAnchor = existing;
        ctx.values.set("isFollowingEnd", true);
        try {
            const handle = createImperativeHandle(ctx);
            expect(handle.anchorVisibleContent({ key: "missing" })).toBeUndefined();
            ctx.state.layout = undefined;
            expect(handle.anchorVisibleContent({ key: "1" })).toBeUndefined();
            expect(handle.anchorVisibleContent()).toBeUndefined();
            expect(ctx.state.visibleContentAnchor).toBe(existing);
            expect(ctx.state.scroll).toBe(110);
            expect(ctx.values.get("isFollowingEnd")).toBe(true);
        } finally {
            ctx.state.scheduledWork.dispose();
        }
    });

    for (const keyExtractor of [undefined, (_: string, index: number) => `0${index}`]) {
        it(`resolves an anchor string through anchorVisibleContent ${keyExtractor ? "with" : "without"} a keyExtractor`, () => {
            const ctx = createKeyedList(keyExtractor);
            try {
                const handle = createImperativeHandle(ctx);
                const anchor = handle.anchorVisibleContent({ hold: false })!;
                handle.anchorVisibleContent({ key: anchor.key });

                expect(ctx.state.visibleContentAnchor).toEqual({ key: getId(ctx.state, 1), offset: anchor.offset });
                expect(ctx.state.indexByKey.get(ctx.state.visibleContentAnchor!.key)).toBe(1);
            } finally {
                ctx.state.scheduledWork.dispose();
            }
        });

        it(`resolves an anchor string through scrollToKey ${keyExtractor ? "with" : "without"} a keyExtractor`, async () => {
            const ctx = createKeyedList(keyExtractor);
            try {
                const handle = createImperativeHandle(ctx);
                const anchor = handle.anchorVisibleContent({ hold: false })!;
                ctx.state.scroll = 0;
                const result = handle.scrollToKey({ animated: false, key: String(anchor.key) });

                expect(ctx.state.scrollingTo?.index).toBe(1);
                expect(ctx.state.scrollingTo?.key).toBe(getId(ctx.state, 1));
                expect(ctx.state.indexByKey.get(ctx.state.scrollingTo!.key!)).toBe(1);
                finishScrollTo(ctx);
                expect(await result).toBeUndefined();
            } finally {
                cancelImperativeScroll(ctx.state);
                ctx.state.scheduledWork.dispose();
            }
        });
    }

    for (const capture of ["anchorVisibleContent", "clearCaches"] as const) {
        it(`${capture} finds visible rows despite nonoccluding trailing space`, () => {
            const data = Array.from({ length: 10 }, (_, index) => String(index));
            const sizes = new Map(data.map((key) => [key, 100]));
            const ctx = createMockContext(
                { totalSize: 1000 },
                {
                    didContainersLayout: true,
                    didFinishInitialScroll: true,
                    positions: data.map((_, index) => index * 100),
                    props: {
                        contentInsetEndAdjustment: 1000,
                        data,
                        estimatedItemSize: 100,
                        keyExtractor: (item: string) => item,
                    },
                    scroll: 100,
                    scrollLength: 300,
                    sizes: new Map(sizes),
                    sizesKnown: new Map(sizes),
                },
            );
            const handle = createImperativeHandle(ctx);
            try {
                if (capture === "clearCaches") {
                    handle.clearCaches();
                    expect(ctx.state.visibleContentAnchor).toEqual({ key: "1", offset: 0, sizeOnly: true });
                } else {
                    expect(handle.anchorVisibleContent()).toEqual({ key: "1", offset: 0 });
                    expect(ctx.state.visibleContentAnchor).toEqual({ key: "1", offset: 0 });
                }
            } finally {
                ctx.state.scheduledWork.dispose();
            }
        });

        it(`${capture} selects an intersecting cell in a multi-column row`, () => {
            const data = ["tall", "short", "nextTall", "nextShort"];
            const sizes = new Map(data.map((key, index) => [key, index % 2 === 0 ? 300 : 50]));
            const ctx = createMockContext(
                { [Signal.numColumns]: 2, totalSize: 600 },
                {
                    didContainersLayout: true,
                    didFinishInitialScroll: true,
                    indexByKey: new Map(data.map((key, index) => [key, index])),
                    positions: [0, 0, 300, 300],
                    props: { data, keyExtractor: (item: string) => item, numColumns: 2 },
                    scroll: 100,
                    scrollLength: 420,
                    sizes: new Map(sizes),
                    sizesKnown: new Map(sizes),
                },
            );
            const handle = createImperativeHandle(ctx);
            try {
                if (capture === "clearCaches") {
                    handle.clearCaches();
                    expect(ctx.state.visibleContentAnchor).toEqual({ key: "tall", offset: 100, sizeOnly: true });
                } else {
                    expect(handle.anchorVisibleContent()).toEqual({ key: "tall", offset: 100 });
                    expect(ctx.state.visibleContentAnchor).toEqual({ key: "tall", offset: 100 });
                }
            } finally {
                ctx.state.scheduledWork.dispose();
            }
        });
    }
});

describe("createImperativeHandle.anchorVisibleContent", () => {
    const followingList = (isAtEnd: boolean) => {
        const ctx = createMockContext(
            { isAtEnd, isFollowingEnd: true, isWithinMaintainScrollAtEndThreshold: true, totalSize: 1000 },
            {
                didFinishInitialScroll: true,
                props: { data: ["reader"], keyExtractor: (item: string) => item, maintainScrollAtEnd: true },
                queuedInitialLayout: true,
                scroll: isAtEnd ? 500 : 450,
                scrollLength: 500,
            },
        );
        ctx.state.indexByKey.set("reader", 0);
        setLayoutValue(ctx.state, "positions", 0, 0);
        return ctx;
    };

    it("keeps an explicit reader anchor near the end until the reader releases it", () => {
        const ctx = followingList(false);
        createImperativeHandle(ctx).anchorVisibleContent({ key: "reader" });

        expect(ctx.state.visibleContentAnchor).toEqual({ key: "reader", offset: 450 });
        expect(ctx.values.get("isFollowingEnd")).toBe(false);
        rearmEndFollowIfSettled(ctx);
        expect(ctx.values.get("isFollowingEnd")).toBe(false);

        ctx.state.visibleContentAnchor = undefined;
        rearmEndFollowIfSettled(ctx);
        expect(ctx.values.get("isFollowingEnd")).toBe(true);
    });

    it("keeps following when disclosure begins at the actual end", () => {
        const ctx = followingList(true);
        createImperativeHandle(ctx).anchorVisibleContent({ key: "reader" });
        expect(ctx.state.visibleContentAnchor).toBeUndefined();
        expect(ctx.values.get("isFollowingEnd")).toBe(true);
    });

    it("preserves the reader through growth near the end until a user scroll releases the anchor", () => {
        const originalPlatform = Platform.OS;
        Platform.OS = "ios";
        const originalRAF = globalThis.requestAnimationFrame;
        const frames: FrameRequestCallback[] = [];
        globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => frames.push(callback)) as any;
        const flushFrames = () => {
            for (const callback of frames.splice(0)) callback(Date.now());
        };
        const data = Array.from({ length: 12 }, (_, index) => index);
        const ctx = createMockContext(
            {
                headerSize: 0,
                isFollowingEnd: true,
                isWithinMaintainScrollAtEndThreshold: true,
                [Signal.numColumns]: 1,
                numContainers: 12,
                readyToRender: true,
                [Signal.stylePaddingTop]: 0,
                totalSize: 1200,
            },
            {
                didContainersLayout: true,
                didFinishInitialScroll: true,
                didLoad: true,
                endBuffered: 11,
                idCache: data.map((index) => `item_${index}`),
                indexByKey: new Map(data.map((index) => [`item_${index}`, index])),
                positions: data.map((index) => index * 100),
                props: { data, estimatedItemSize: 100, maintainScrollAtEnd: true },
                queuedInitialLayout: true,
                scroll: 680,
                scrollLength: 500,
                sizes: new Map(data.map((index) => [`item_${index}`, 100])),
                sizesKnown: new Map(data.map((index) => [`item_${index}`, 100])),
                startBuffered: 0,
            },
        );
        const scrollToEndSpy = mock(() => true);
        ctx.scrollToEnd = scrollToEndSpy;
        ctx.state.triggerCalculateItemsInView = (params) => calculateItemsInView(ctx, params);
        const grow = (key: string, height: number) => {
            updateItemSizesBatch(ctx, [{ itemKey: key, size: { height, width: 400 } }]);
            flushFrames();
        };

        try {
            createImperativeHandle(ctx).anchorVisibleContent({ key: "item_6" });

            grow("item_5", 160);
            grow("item_6", 140);
            expect(ctx.state.scroll - getLayoutValue(ctx.state, "positions", 6)!).toBe(80);
            expect(ctx.state.scroll).toBe(740);
            expect(ctx.values.get("isFollowingEnd")).toBe(false);
            expect(scrollToEndSpy).not.toHaveBeenCalled();

            updateScroll(ctx, 760, false, { fromNativeScrollEvent: true });
            expect(ctx.state.visibleContentAnchor).toBeUndefined();
            expect(ctx.values.get("isFollowingEnd")).toBe(true);

            grow("item_11", 150);
            expect(scrollToEndSpy).toHaveBeenCalledTimes(1);
        } finally {
            ctx.state.scheduledWork.dispose();
            globalThis.requestAnimationFrame = originalRAF;
            Platform.OS = originalPlatform;
        }
    });

    it("resumes following when scrollToEnd releases the reader anchor", () => {
        const ctx = followingList(false);
        const handle = createImperativeHandle(ctx);
        handle.anchorVisibleContent({ key: "reader" });

        void handle.scrollToEnd({ animated: false });

        expect(ctx.state.visibleContentAnchor).toBeUndefined();
        expect(ctx.state.endFollowInterrupted).toBe(false);
        expect(ctx.values.get("isFollowingEnd")).toBe(true);
    });
});

describe("createImperativeHandle.scrollIndexIntoView", () => {
    let scrollToIndexSpy: ReturnType<typeof spyOn>;

    beforeEach(() => {
        scrollToIndexSpy = spyOn(scrollToIndexModule, "scrollToIndex");
        scrollToIndexSpy.mockImplementation(() => undefined);
    });

    afterEach(() => {
        scrollToIndexSpy.mockRestore();
    });

    // Rows of 100 with the observed viewport at 1000-1300 while JS state still reads 0.
    const createList = (contentInsetBottom = 0) => {
        const data = Array.from({ length: 20 }, (_, index) => index);
        const ctx = createMockContext(
            {},
            {
                positions: data.map((index) => index * 100),
                props: {
                    contentInset: { bottom: contentInsetBottom, left: 0, right: 0, top: 0 },
                    data,
                    getFixedItemSize: () => 100,
                },
                scroll: 0,
                scrollLength: 300,
            },
        );
        ctx.state.refScroller.current = { getCurrentScrollOffset: () => 1000 } as NonNullable<
            typeof ctx.state.refScroller.current
        >;
        return createImperativeHandle(ctx);
    };

    it("aligns a row below the observed viewport to the bottom margin", async () => {
        await createList().scrollIndexIntoView({ animated: false, index: 15, viewportMargin: { end: 20 } });

        expect(scrollToIndexSpy).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ animated: false, index: 15, viewOffset: -20, viewPosition: 1 }),
        );
    });

    it("aligns a row hidden by the top margin to the top margin", async () => {
        await createList().scrollIndexIntoView({ index: 10, viewportMargin: { start: 40 } });

        expect(scrollToIndexSpy).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ index: 10, viewOffset: 40, viewPosition: 0 }),
        );
    });

    it("does not scroll for a fully visible or out-of-range row", async () => {
        const handle = createList();
        for (const index of [11, 12, -1, 20]) {
            await handle.scrollIndexIntoView({ index });
        }

        expect(scrollToIndexSpy).not.toHaveBeenCalled();
    });

    it("treats a row behind the bottom content inset as below the viewport", async () => {
        await createList(50).scrollIndexIntoView({ index: 12 });

        expect(scrollToIndexSpy).toHaveBeenCalledWith(
            expect.anything(),
            expect.objectContaining({ index: 12, viewPosition: 1 }),
        );
    });
});

describe("createImperativeHandle.scrollIndexIntoView oversized rows", () => {
    for (const [itemSize, contentInsetBottom] of [
        [480, 0],
        [500, 0],
        [600, 0],
        [480, 50],
    ] as const) {
        it(`uses the top margin when a ${itemSize}px row exceeds the space inside margins with ${contentInsetBottom}px inset`, async () => {
            const data = Array.from({ length: 30 }, (_, index) => index);
            let observedOffset = 0;
            const scrollTo = mock(({ y }: { y: number }) => {
                observedOffset = y;
            });
            const ctx = createMockContext(
                {},
                {
                    didFinishInitialScroll: true,
                    positions: data.map((index) => index * 100 + (index > 10 ? itemSize - 100 : 0)),
                    props: {
                        contentInset: { bottom: contentInsetBottom, left: 0, right: 0, top: 0 },
                        data,
                        getFixedItemSize: (_, index) => (index === 10 ? itemSize : 100),
                    },
                    scrollLength: 500,
                    totalSize: 3000 + itemSize - 100,
                },
            );
            ctx.state.refScroller.current = {
                getCurrentScrollOffset: () => observedOffset,
                getScrollableNode: () => ({}),
                scrollTo,
            } as NonNullable<typeof ctx.state.refScroller.current>;

            const pending = createImperativeHandle(ctx).scrollIndexIntoView({
                animated: false,
                index: 10,
                viewportMargin: { end: 20, start: 10 },
            });

            expect(scrollTo).toHaveBeenLastCalledWith({ animated: false, x: 0, y: 990 });
            expect(getLayoutValue(ctx.state, "positions", 10)! - observedOffset).toBe(10);
            finishScrollTo(ctx);
            expect(await pending).toBeUndefined();
        });
    }
});

describe("createImperativeHandle inner-item regions", () => {
    for (const platform of ["ios", "android", "web"] as const) {
        for (const horizontal of [false, true]) {
            for (const method of ["scrollIndexIntoView", "scrollItemIntoView"] as const) {
                for (const [name, region, expectedOffset] of [
                    ["above", { itemLength: 20, itemOffset: 0 }, 990],
                    ["below", { itemLength: 40, itemOffset: 350 }, 1110],
                    ["visible", { itemLength: 100, itemOffset: 50 }, undefined],
                    ["at the margins", { itemLength: 270, itemOffset: 10 }, undefined],
                    ["a point by default", { itemOffset: 350 }, 1070],
                    ["at the item start by default", { itemLength: 20 }, 990],
                    ["taller than the available space", { itemLength: 300, itemOffset: 50 }, 1040],
                    ["covering the viewport", { itemLength: 600, itemOffset: 0 }, 990],
                    ["the whole item by default", {}, undefined],
                ] as const) {
                    it(`${method} reveals ${name} on ${platform} (horizontal: ${horizontal})`, async () => {
                        const originalPlatform = Platform.OS;
                        Platform.OS = platform;
                        const data = Array.from({ length: 30 }, (_, id) => ({ id }));
                        let observedOffset = 1000;
                        const scrollTo = mock(({ x, y }: { x: number; y: number }) => {
                            observedOffset = horizontal ? x : y;
                        });
                        const ctx = createMockContext(
                            {},
                            {
                                didFinishInitialScroll: true,
                                positions: data.map((_, index) => index * 100 + (index > 10 ? 900 : 0)),
                                props: {
                                    data,
                                    getFixedItemSize: (_, index) => (index === 10 ? 1000 : 100),
                                    horizontal,
                                },
                                scrollLength: 300,
                                totalSize: 3900,
                            },
                        );
                        ctx.state.refScroller.current = {
                            getCurrentScrollOffset: () => observedOffset,
                            getScrollableNode: () => ({}),
                            scrollTo,
                        } as unknown as NonNullable<typeof ctx.state.refScroller.current>;
                        try {
                            const handle = createImperativeHandle(ctx);
                            const options = { animated: false, ...region, viewportMargin: { end: 20, start: 10 } };
                            const pending =
                                method === "scrollIndexIntoView"
                                    ? handle.scrollIndexIntoView({ ...options, index: 10 })
                                    : handle.scrollItemIntoView({ ...options, item: data[10] });
                            if (expectedOffset === undefined) {
                                expect(scrollTo).not.toHaveBeenCalled();
                            } else {
                                expect(scrollTo).toHaveBeenLastCalledWith({
                                    animated: false,
                                    x: horizontal ? expectedOffset : 0,
                                    y: horizontal ? 0 : expectedOffset,
                                });
                                finishScrollTo(ctx);
                            }
                            expect(await pending).toBeUndefined();
                        } finally {
                            ctx.state.scheduledWork.dispose();
                            Platform.OS = originalPlatform;
                        }
                    });
                }
            }
        }
    }
});

describe("native scroll refs", () => {
    it("returns the native instances unchanged", () => {
        Platform.OS = "ios";
        const ctx = createMockContext();
        const responder = {};
        const raw = { getScrollResponder: () => responder, scrollTo: () => {} };
        ctx.state.refScroller.current = raw as any;
        const handle = createImperativeHandle(ctx);
        expect(handle.getNativeScrollRef()).toBe(raw);
        expect(handle.getAnimatableRef()).toBe(raw);
        expect(handle.getScrollResponder()).toBe(responder);
    });
});

describe("createImperativeHandle.cancelScroll", () => {
    it("holds following off during the external native command handoff", () => {
        const platform = Platform.OS;
        Platform.OS = "ios";
        const ctx = createMockContext(
            { isAtEnd: true, isFollowingEnd: true, isWithinMaintainScrollAtEndThreshold: true, totalSize: 1000 },
            {
                didContainersLayout: true,
                didFinishInitialScroll: true,
                props: { data: ["a"], maintainScrollAtEnd: { animated: true }, maintainScrollAtEndThreshold: 0.1 },
                refScroller: {
                    current: {
                        getCurrentScrollOffset: () => 700,
                        getMaxScrollOffset: () => 700,
                        scrollTo: mock(() => {}),
                    },
                } as any,
                scroll: 700,
                scrollLength: 300,
                scrollPending: 700,
            },
        );
        try {
            createImperativeHandle(ctx).cancelScroll();
            expect(ctx.values.get("isFollowingEnd")).toBe(false);
            expect(ctx.state.endFollowInterrupted).toBe(true);
            expect(ctx.state.scheduledWork.has(WorkKey.appScrollRearm)).toBe(true);
        } finally {
            ctx.state.scheduledWork.dispose();
            Platform.OS = platform;
        }
    });
});

describe("indexed imperative item lookup", () => {
    for (const mode of ["array", "source"] as const) {
        for (const method of ["scrollToItem", "scrollItemIntoView"] as const) {
            it(`${method} finds the retained item in ${mode} mode and stops reading at it`, async () => {
                const items = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
                const getItem = mock((index: number) => items[index]);
                const ctx = createMockContext(
                    {},
                    {
                        didFinishInitialScroll: true,
                        endNoBuffer: 1,
                        positions: [0, 100, 200, 300],
                        props:
                            mode === "array"
                                ? { data: items }
                                : {
                                      dataSource: {
                                          getItem,
                                          getKey: (index) => items[index].id,
                                          getLength: () => items.length,
                                          getRevision: () => 0,
                                          subscribe: () => () => {},
                                      },
                                  },
                        scroll: 100,
                        scrollLength: 100,
                        startNoBuffer: 1,
                    },
                );
                const scroll = spyOn(scrollToIndexModule, "scrollToIndex").mockImplementation(() => undefined);
                try {
                    const handle = createImperativeHandle(ctx);
                    if (method === "scrollToItem") {
                        await handle.scrollToItem({ animated: false, item: items[2], viewOffset: 7 });
                        expect(scroll).toHaveBeenCalledWith(
                            ctx,
                            expect.objectContaining({ animated: false, index: 2, viewOffset: 7 }),
                        );
                    } else {
                        await handle.scrollItemIntoView({ animated: false, item: items[2] });
                        expect(scroll).toHaveBeenCalledWith(
                            ctx,
                            expect.objectContaining({ animated: false, index: 2, viewPosition: 1 }),
                        );
                    }
                    if (mode === "source") expect(getItem.mock.calls.map(([index]) => index)).toEqual([0, 1, 2]);
                    scroll.mockClear();
                    getItem.mockClear();
                    await handle[method]({ item: { id: "c" } });
                    expect(scroll).not.toHaveBeenCalled();
                    if (mode === "source") expect(getItem.mock.calls.map(([index]) => index)).toEqual([0, 1, 2, 3]);
                } finally {
                    scroll.mockRestore();
                    ctx.state.scheduledWork.dispose();
                }
            });
        }
    }

    it("scrolls an item above the viewport to the start and leaves visible items alone", async () => {
        const items = [{ id: "a" }, { id: "b" }, { id: "c" }];
        const ctx = createMockContext(
            {},
            {
                didFinishInitialScroll: true,
                endNoBuffer: 1,
                positions: [0, 100, 200],
                props: { data: items },
                scroll: 100,
                scrollLength: 100,
                startNoBuffer: 1,
            },
        );
        const scroll = spyOn(scrollToIndexModule, "scrollToIndex").mockImplementation(() => undefined);
        try {
            const handle = createImperativeHandle(ctx);
            await handle.scrollItemIntoView({ item: items[0] });
            expect(scroll).toHaveBeenCalledWith(ctx, expect.objectContaining({ index: 0, viewPosition: 0 }));
            scroll.mockClear();
            await handle.scrollItemIntoView({ item: items[1] });
            expect(scroll).not.toHaveBeenCalled();
        } finally {
            scroll.mockRestore();
            ctx.state.scheduledWork.dispose();
        }
    });
});
