import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import "../setup";

import {
    clearFinishedBootstrapInitialScrollTargetIfMovedAway,
    evaluateBootstrapInitialScroll,
    handleBootstrapInitialScrollDataChange,
    handleBootstrapInitialScrollFooterLayout,
    handleBootstrapInitialScrollLayoutChange,
    startBootstrapInitialScrollOnMount,
} from "../../src/core/bootstrapInitialScroll";
import { interruptUserScroll } from "../../src/core/cancelScroll";
import { doMaintainScrollAtEnd } from "../../src/core/doMaintainScrollAtEnd";
import { finishScrollTo } from "../../src/core/finishScrollTo";
import { onScroll } from "../../src/core/onScroll";
import { scrollToEnd } from "../../src/core/scrollToEnd";
import { updateItemSizesBatch } from "../../src/core/updateItemSizes";
import { Platform } from "../../src/platform/Platform";
import type { StateContext } from "../../src/state/state";
import { set$ } from "../../src/state/state";
import { createMockContext } from "../__mocks__/createMockContext";
import { installFakeClock } from "../helpers/webScrollHarness";

describe("bootstrapInitialScroll", () => {
    let originalRequestAnimationFrame: typeof requestAnimationFrame;
    let originalPlatform: typeof Platform.OS;
    let rafHandle = 0;

    beforeEach(() => {
        originalPlatform = Platform.OS;
        originalRequestAnimationFrame = globalThis.requestAnimationFrame;
        globalThis.requestAnimationFrame = ((_cb: FrameRequestCallback) => ++rafHandle) as typeof requestAnimationFrame;
    });

    afterEach(() => {
        Platform.OS = originalPlatform;
        globalThis.requestAnimationFrame = originalRequestAnimationFrame;
        rafHandle = 0;
    });

    for (const [previousDataLength, dataLength] of [
        [0, 3],
        [3, 3],
        [3, 4],
        [0, 0],
    ]) {
        it(`rearms an idle preserved index target only for arriving data (${previousDataLength} to ${dataLength})`, () => {
            const ctx = createMockContext(
                {},
                {
                    didFinishInitialScroll: false,
                    initialScroll: { index: 2, viewPosition: 0 },
                    initialScrollSession: { kind: "bootstrap", previousDataLength },
                    positions: [0, 100, 200, 300],
                    props: { data: Array.from({ length: dataLength }, (_, i) => i), estimatedItemSize: 100 },
                    scrollLength: 100,
                },
            );
            handleBootstrapInitialScrollDataChange(ctx, {
                dataLength,
                didDataChange: true,
                initialScrollAtEnd: false,
                previousDataLength,
                stylePaddingEnd: 0,
            });
            expect(!!ctx.state.initialScrollSession?.bootstrap).toBe(previousDataLength === 0 && dataLength > 0);
            ctx.state.scheduledWork.dispose();
        });
    }

    for (const os of ["ios", "web"] as const) {
        it(`replaces the outgoing bootstrap seed on mount restart (${os})`, () => {
            Platform.OS = os;
            const ctx = createMockContext(
                {},
                {
                    initialScroll: { index: 4 },
                    initialScrollSession: {
                        bootstrap: { mountFrameCount: 1, passCount: 2, scroll: 100, seedContentOffset: 100 },
                        kind: "bootstrap",
                        previousDataLength: 5,
                    },
                    positions: [0, 100, 200, 300, 400],
                    props: { data: [0, 1, 2, 3, 4], getFixedItemSize: () => 100 },
                    scrollLength: 100,
                },
            );
            startBootstrapInitialScrollOnMount(ctx, { initialScrollAtEnd: false, target: { index: 4 } });
            expect(ctx.state.initialScrollSession?.bootstrap).toMatchObject({
                mountFrameCount: 1,
                scroll: 400,
                seedContentOffset: os === "web" ? 0 : 400,
            });
            ctx.state.scheduledWork.dispose();
        });
    }

    it("leaves offset-only sessions to the offset completion path", () => {
        const ctx = createMockContext(
            {},
            {
                initialScroll: { contentOffset: 200, index: 0 },
                initialScrollSession: { kind: "offset", previousDataLength: 3 },
                props: { data: [0, 1, 2] },
            },
        );
        const session = ctx.state.initialScrollSession;
        evaluateBootstrapInitialScroll(ctx);
        expect(ctx.state.initialScrollSession).toBe(session);
        expect(ctx.state.initialScroll).toMatchObject({ contentOffset: 200 });
        expect(ctx.state.scrollingTo).toBeUndefined();
    });

    for (const mode of [undefined, "negative", "inverted"] as const) {
        for (const interrupt of [false, true]) {
            it(`keeps measurement corrections in the logical viewport and yields to user input (RTL ${mode}, interrupt ${interrupt})`, async () => {
                Platform.OS = "web";
                const clock = installFakeClock();
                const data = Array.from({ length: 20 }, (_, index) => index);
                const ctx = createMockContext(
                    {
                        headerSize: 0,
                        numColumns: 1,
                        numContainers: 20,
                        numContainersPooled: 20,
                        readyToRender: true,
                        stylePaddingTop: 0,
                    },
                    {
                        didContainersLayout: true,
                        didFinishInitialScroll: true,
                        endBuffered: 10,
                        horizontalRTLScrollType: mode,
                        idCache: data.map((index) => `item_${index}`),
                        indexByKey: new Map(data.map((index) => [`item_${index}`, index])),
                        initialScroll: { index: 5, viewPosition: 1 },
                        initialScrollSession: { kind: "bootstrap", previousDataLength: 20 },
                        positions: data.map((index) => index * 100),
                        props: {
                            data,
                            drawDistance: 100,
                            estimatedItemSize: 100,
                            horizontal: !!mode,
                            maintainVisibleContentPosition: { data: false, size: false },
                            rtl: !!mode,
                        },
                        queuedInitialLayout: true,
                        scroll: 300,
                        scrollLength: 300,
                        scrollPending: 300,
                        sizes: new Map(data.map((index) => [`item_${index}`, 100])),
                        sizesKnown: new Map(data.map((index) => [`item_${index}`, 100])),
                        startBuffered: 1,
                        totalSize: 2000,
                    },
                );
                let rawOffset = mode === "negative" ? -300 : mode === "inverted" ? 1400 : 300;
                const max = () => ctx.state.totalSize - 300;
                const logicalOffset = () =>
                    mode === "negative" ? -rawOffset : mode === "inverted" ? max() - rawOffset : rawOffset;
                const clampRaw = (offset: number) =>
                    mode === "negative" ? Math.max(-max(), Math.min(0, offset)) : Math.max(0, Math.min(max(), offset));
                ctx.state.refScroller.current = {
                    getCurrentScrollOffset: () => rawOffset,
                    getMaxScrollOffset: max,
                    getScrollableNode: () => ({}),
                    scrollTo: ({ x = 0, y = 0 }) => {
                        rawOffset = clampRaw(mode ? x : y);
                    },
                } as any;
                ctx.state.scrollAdjustHandler.requestAdjust = () => {
                    rawOffset = clampRaw(ctx.state.scroll);
                };
                try {
                    // Growth below the target must not produce a scroll correction.
                    updateItemSizesBatch(ctx, [
                        { itemKey: "item_6", size: { height: mode ? 100 : 150, width: mode ? 150 : 100 } },
                    ]);
                    if (mode === "inverted") rawOffset += 50; // Browser preserves the logical offset as content grows.
                    if (interrupt) {
                        interruptUserScroll(ctx);
                        rawOffset = mode === "negative" ? -200 : mode === "inverted" ? max() - 200 : 200;
                    }
                    await Promise.resolve();
                    clock.tick();
                    expect(logicalOffset()).toBe(interrupt ? 200 : 300);
                    if (interrupt) {
                        expect(ctx.state.initialScroll).toBeUndefined();
                        expect(ctx.state.preservedEndAnchorCorrection).toBeUndefined();
                    } else {
                        expect(ctx.state.preservedEndAnchorCorrection).toBeUndefined();
                        // Growth above the target moves its logical offset by 50px.
                        updateItemSizesBatch(ctx, [
                            { itemKey: "item_4", size: { height: mode ? 100 : 150, width: mode ? 150 : 100 } },
                        ]);
                        if (mode === "inverted") rawOffset += 50;
                        await Promise.resolve();
                        clock.tick();
                        expect(logicalOffset()).toBe(350);
                        clock.tick();
                        expect(ctx.state.preservedEndAnchorCorrection).toBeUndefined();
                    }
                } finally {
                    ctx.state.scheduledWork.dispose();
                    clock.restore();
                }
            });
        }
    }

    it("retries a preserved end correction after silent DOM extent growth", async () => {
        Platform.OS = "web";
        const clock = installFakeClock();
        const data = Array.from({ length: 20 }, (_, index) => index);
        const ctx = createMockContext(
            { headerSize: 0, numColumns: 1, numContainers: 20, numContainersPooled: 20, readyToRender: true },
            {
                didContainersLayout: true,
                didFinishInitialScroll: true,
                endBuffered: 19,
                idCache: data.map((index) => `item_${index}`),
                indexByKey: new Map(data.map((index) => [`item_${index}`, index])),
                initialScroll: { index: 19, viewPosition: 1 },
                initialScrollSession: { kind: "bootstrap", previousDataLength: 20 },
                positions: data.map((index) => index * 100),
                props: {
                    data,
                    estimatedItemSize: 100,
                    maintainVisibleContentPosition: { data: false, size: false },
                },
                queuedInitialLayout: true,
                scroll: 1700,
                scrollLength: 300,
                scrollPending: 1700,
                sizes: new Map(data.map((index) => [`item_${index}`, 100])),
                sizesKnown: new Map(data.map((index) => [`item_${index}`, 100])),
                startBuffered: 1,
                totalSize: 2000,
            },
        );
        let domHeight = 2000;
        let observed = 1700;
        ctx.state.refScroller.current = {
            getCurrentScrollOffset: () => observed,
            getMaxScrollOffset: () => domHeight - 300,
            getScrollableNode: () => ({}),
            scrollTo: ({ y = 0 }) => {
                observed = Math.max(0, Math.min(y, domHeight - 300));
            },
        } as any;
        try {
            updateItemSizesBatch(ctx, [{ itemKey: "item_19", size: { height: 200, width: 100 } }]);
            await Promise.resolve();
            clock.tick();
            expect(observed).toBe(1700);
            expect(ctx.state.preservedEndAnchorCorrection).toBeDefined();
            // A clamped no-op emits no scroll event; committing height alone does not either.
            clock.advance(64);
            domHeight = ctx.state.totalSize;
            clock.tick();
            expect(observed).toBe(1800);
            clock.tick();
            expect(ctx.state.preservedEndAnchorCorrection).toBeUndefined();
        } finally {
            ctx.state.scheduledWork.dispose();
            clock.restore();
        }
    });

    for (const os of ["web", "ios"] as const) {
        it(`releases a preserved end target when an app scroll moves away while rows measure (${os})`, async () => {
            Platform.OS = os;
            const clock = installFakeClock();
            const data = Array.from({ length: 20 }, (_, index) => index);
            const ctx = createMockContext(
                { headerSize: 0, numColumns: 1, numContainers: 20, numContainersPooled: 20, readyToRender: true },
                {
                    didContainersLayout: true,
                    didFinishInitialScroll: true,
                    endBuffered: 19,
                    idCache: data.map((index) => `item_${index}`),
                    indexByKey: new Map(data.map((index) => [`item_${index}`, index])),
                    initialScroll: { index: 19, viewPosition: 1 },
                    positions: data.map((index) => index * 100),
                    props: {
                        data,
                        estimatedItemSize: 100,
                        maintainVisibleContentPosition: { data: false, size: false },
                    },
                    queuedInitialLayout: true,
                    scroll: 1700,
                    scrollLength: 300,
                    scrollPending: 1700,
                    sizes: new Map(data.map((index) => [`item_${index}`, 100])),
                    sizesKnown: new Map(data.map((index) => [`item_${index}`, 100])),
                    startBuffered: 14,
                    totalSize: 2000,
                },
            );
            let observed = 1700;
            ctx.state.refScroller.current = {
                getCurrentScrollOffset: () => observed,
                getMaxScrollOffset: () => ctx.state.totalSize - 300,
                getScrollableNode: () => ({}),
                scrollTo: ({ y = 0 }) => {
                    observed = Math.max(0, Math.min(y, ctx.state.totalSize - 300));
                },
            } as any;
            // Rows mounted at the new offset measure while the scroll is processed.
            ctx.state.triggerCalculateItemsInView = () => {
                ctx.state.triggerCalculateItemsInView = undefined;
                ctx.state.startBuffered = 0;
                ctx.state.endBuffered = 6;
                updateItemSizesBatch(ctx, [{ itemKey: "item_3", size: { height: 160, width: 100 } }]);
            };
            try {
                observed = 200;
                onScroll(ctx, {
                    nativeEvent: {
                        contentOffset: { x: 0, y: 200 },
                        contentSize: { height: 2000, width: 100 },
                        layoutMeasurement: { height: 300, width: 100 },
                    },
                } as any);
                for (let frame = 0; frame < 4; frame++) {
                    await Promise.resolve();
                    clock.advance(16);
                    clock.tick();
                }
                expect(observed).toBe(200);
                expect(ctx.state.initialScroll).toBeUndefined();
                expect(ctx.state.preservedEndAnchorCorrection).toBeUndefined();
            } finally {
                ctx.state.scheduledWork.dispose();
                clock.restore();
            }
        });
    }

    it("resets render readiness when finished bootstrap initial scroll is replayed for arriving data", () => {
        const data = Array.from({ length: 5 }, (_, index) => ({ id: `item-${index}` }));
        const ctx = createMockContext(
            {
                adaptiveRender: "normal",
                footerSize: 0,
                readyToRender: true,
            },
            {
                didContainersLayout: true,
                didFinishInitialScroll: true,
                initialScroll: {
                    index: 0,
                    viewOffset: 0,
                    viewPosition: 1,
                } as StateContext["state"]["initialScroll"],
                initialScrollSession: {
                    kind: "bootstrap",
                    previousDataLength: 0,
                } as StateContext["state"]["initialScrollSession"],
                props: {
                    adaptiveRender: {
                        initialMode: "light",
                    },
                    data,
                    estimatedItemSize: 50,
                    stylePaddingBottom: 0,
                },
                scrollLength: 100,
            },
        );

        handleBootstrapInitialScrollDataChange(ctx, {
            dataLength: data.length,
            didDataChange: true,
            initialScrollAtEnd: true,
            previousDataLength: 0,
            stylePaddingEnd: 0,
        });

        expect(ctx.state.didContainersLayout).toBe(true);
        expect(ctx.state.didFinishInitialScroll).toBe(false);
        expect(ctx.values.get("readyToRender")).toBe(false);
        expect(ctx.values.get("adaptiveRender")).toBe("light");
        expect(ctx.state.initialScrollSession).toMatchObject({
            bootstrap: {
                passCount: 0,
                targetIndexSeed: data.length - 1,
            },
            kind: "bootstrap",
        });
    });

    it("preserves footer relayout tracking across repeated end-target rebuilds", () => {
        const data = Array.from({ length: 3 }, (_, index) => ({ id: `item-${index}` }));
        const ctx = createMockContext(
            {
                footerSize: 20,
                totalSize: 150,
            },
            {
                idCache: ["item-0", "item-1", "item-2"],
                indexByKey: new Map(
                    data.map((item, index) => {
                        return [item.id, index];
                    }),
                ),
                initialScroll: {
                    contentOffset: undefined,
                    index: 2,
                    preserveForFooterLayout: true,
                    viewOffset: -20,
                    viewPosition: 1,
                } as StateContext["state"]["initialScroll"],
                initialScrollSession: {
                    bootstrap: {
                        frameHandle: undefined,
                        mountFrameCount: 1,
                        passCount: 0,
                        scroll: 0,
                        seedContentOffset: 0,
                        targetIndexSeed: 2,
                    },
                    kind: "bootstrap",
                    previousDataLength: data.length,
                } as StateContext["state"]["initialScrollSession"],
                positions: [0, 50, 100],
                props: {
                    data,
                    estimatedItemSize: 50,
                    stylePaddingBottom: 0,
                },
                scrollHistory: [{ scroll: 0, time: Date.now() }],
                scrollingTo: {
                    animated: false,
                    isInitialScroll: true,
                    offset: 0,
                } as StateContext["state"]["scrollingTo"],
                sizes: new Map(
                    data.map((item) => {
                        return [item.id, 50];
                    }),
                ),
                sizesKnown: new Map(
                    data.map((item) => {
                        return [item.id, 50];
                    }),
                ),
                totalSize: 150,
            },
        );

        handleBootstrapInitialScrollFooterLayout(ctx, {
            dataLength: data.length,
            footerSize: 40,
            initialScrollAtEnd: true,
            stylePaddingEnd: 0,
        });

        expect(ctx.state.initialScroll).toMatchObject({
            index: 2,
            preserveForFooterLayout: true,
            viewOffset: -40,
            viewPosition: 1,
        });

        finishScrollTo(ctx);

        expect(ctx.state.initialScroll).toMatchObject({
            index: 2,
            preserveForFooterLayout: true,
            viewOffset: -40,
            viewPosition: 1,
        });
        expect(ctx.state.initialScrollSession).toMatchObject({
            kind: "bootstrap",
        });

        handleBootstrapInitialScrollFooterLayout(ctx, {
            dataLength: data.length,
            footerSize: 60,
            initialScrollAtEnd: true,
            stylePaddingEnd: 0,
        });

        expect(ctx.state.initialScroll).toMatchObject({
            index: 2,
            preserveForFooterLayout: true,
            viewOffset: -60,
            viewPosition: 1,
        });
        expect(ctx.state.initialScrollSession).toMatchObject({
            bootstrap: {
                passCount: 0,
                targetIndexSeed: 2,
            },
            kind: "bootstrap",
        });
    });

    it("clears preserved footer state once footer layout settles after bootstrap has finished", () => {
        const data = Array.from({ length: 3 }, (_, index) => ({ id: `item-${index}` }));
        const ctx = createMockContext(
            {
                footerSize: 40,
                totalSize: 150,
            },
            {
                didFinishInitialScroll: true,
                idCache: ["item-0", "item-1", "item-2"],
                indexByKey: new Map(
                    data.map((item, index) => {
                        return [item.id, index];
                    }),
                ),
                initialScroll: {
                    contentOffset: undefined,
                    index: 2,
                    preserveForFooterLayout: true,
                    viewOffset: -40,
                    viewPosition: 1,
                } as StateContext["state"]["initialScroll"],
                initialScrollSession: {
                    kind: "bootstrap",
                    previousDataLength: data.length,
                } as StateContext["state"]["initialScrollSession"],
                positions: [0, 50, 100],
                props: {
                    data,
                    estimatedItemSize: 50,
                    stylePaddingBottom: 0,
                },
                scroll: 10,
                scrollPending: 10,
                sizes: new Map(
                    data.map((item) => {
                        return [item.id, 50];
                    }),
                ),
                sizesKnown: new Map(
                    data.map((item) => {
                        return [item.id, 50];
                    }),
                ),
                totalSize: 150,
            },
        );

        handleBootstrapInitialScrollFooterLayout(ctx, {
            dataLength: data.length,
            footerSize: 40,
            initialScrollAtEnd: true,
            stylePaddingEnd: 0,
        });

        expect(ctx.state.initialScroll).toMatchObject({
            contentOffset: undefined,
            index: 2,
            preserveForBottomPadding: true,
            preserveForFooterLayout: undefined,
            viewPosition: 1,
        });
        // Expiring footer preservation must not remove the footer from the end target.
        expect(ctx.state.initialScroll?.viewOffset).toBe(-40);
        expect(ctx.state.initialScrollSession).toMatchObject({
            kind: "bootstrap",
        });
    });

    it.each([
        { ids: [0, 1, 2, 3, 4], maintain: undefined, name: "without maintenance" },
        { ids: [0, 1, 2, 3, 4], maintain: { on: { layout: true } }, name: "layout-only maintenance" },
        {
            ids: [0, 1, 9, 3, 4],
            maintain: { on: { dataAppend: true } },
            name: "append-only maintenance with a replaced tail",
        },
        {
            ids: [0, 1],
            maintain: { on: { dataAppend: true } },
            name: "append-only maintenance with shrinking data",
        },
    ])("retargets a finished initial end target ($name)", ({ maintain, ids }) => {
        const data = ids.map((id) => ({ id: `item-${id}` }));
        const ctx = createMockContext(
            {
                totalSize: 250,
            },
            {
                didFinishInitialScroll: true,
                idCache: data.map((item) => item.id),
                indexByKey: new Map(
                    data.map((item, index) => {
                        return [item.id, index];
                    }),
                ),
                initialScroll: {
                    contentOffset: undefined,
                    index: 2,
                    preserveForBottomPadding: true,
                    viewOffset: 0,
                    viewPosition: 1,
                } as StateContext["state"]["initialScroll"],
                positions: [0, 50, 100, 150, 200],
                previousData: [0, 1, 2].map((id) => ({ id: `item-${id}` })),
                props: {
                    data,
                    estimatedItemSize: 50,
                    keyExtractor: (item: { id: string }) => item.id,
                    maintainScrollAtEnd: maintain,
                    stylePaddingBottom: 0,
                },
                refScroller: {
                    current: {
                        getCurrentScrollOffset: () => 50,
                    },
                } as StateContext["state"]["refScroller"],
                scroll: 50,
                scrollLength: 100,
                scrollPending: 50,
                sizes: new Map(
                    data.map((item) => {
                        return [item.id, 50];
                    }),
                ),
                sizesKnown: new Map(
                    data.map((item) => {
                        return [item.id, 50];
                    }),
                ),
                totalSize: 250,
            },
        );

        handleBootstrapInitialScrollDataChange(ctx, {
            dataLength: data.length,
            didDataChange: true,
            initialScrollAtEnd: true,
            previousDataLength: 3,
            stylePaddingEnd: 0,
        });

        expect(ctx.state.initialScroll).toMatchObject({
            index: data.length - 1,
            preserveForBottomPadding: true,
            viewPosition: 1,
        });
        expect(ctx.state.initialScrollSession).toMatchObject({
            bootstrap: {
                targetIndexSeed: data.length - 1,
            },
            kind: "bootstrap",
        });
    });

    it("hands rapid appends to end following after initial scrolling has finished", async () => {
        Platform.OS = "android";
        const frames: FrameRequestCallback[] = [];
        globalThis.requestAnimationFrame = (callback) => {
            frames.push(callback);
            return frames.length;
        };
        const initialData = Array.from({ length: 18 }, (_, index) => index);
        const ctx = createMockContext(
            { isFollowingEnd: true, totalSize: 1296 },
            {
                didContainersLayout: true,
                didFinishInitialScroll: true,
                initialScroll: { index: 17, preserveForBottomPadding: true, viewPosition: 1 },
                props: {
                    data: initialData,
                    getFixedItemSize: () => 72,
                    keyExtractor: (item: number) => String(item),
                    maintainScrollAtEnd: { animated: true },
                },
                scroll: 613,
                scrollLength: 683,
                scrollPending: 613,
            },
        );
        ctx.scrollToEnd = (options) => scrollToEnd(ctx, options);
        const flushFrame = () => {
            for (const callback of frames.splice(0)) callback(0);
        };
        const append = () => {
            const previousDataLength = ctx.state.props.data.length;
            const data = Array.from({ length: previousDataLength + 3 }, (_, index) => index);
            ctx.state.props.data = data;
            ctx.state.positions = data.map((index) => index * 72);
            ctx.state.indexByKey = new Map(data.map((index) => [String(index), index]));
            ctx.state.containerItemKeys = new Map(data.map((index) => [String(index), index]));
            ctx.state.sizesKnown = new Map(data.map((index) => [String(index), 72]));
            ctx.state.sizes = new Map(ctx.state.sizesKnown);
            ctx.state.startBuffered = 0;
            ctx.state.endBuffered = data.length - 1;
            set$(ctx, "totalSize", data.length * 72);
            handleBootstrapInitialScrollDataChange(ctx, {
                dataLength: data.length,
                didDataChange: true,
                initialScrollAtEnd: true,
                previousDataLength,
                stylePaddingEnd: 0,
            });
            doMaintainScrollAtEnd(ctx);
        };

        try {
            append();
            flushFrame();
            // Fabric measurement can run after the follow frame. A completed bootstrap
            // must not replace that request with an initial scroll to an earlier batch.
            evaluateBootstrapInitialScroll(ctx);
            evaluateBootstrapInitialScroll(ctx);
            expect(ctx.state.scrollingTo).toMatchObject({ index: 20, isScrollToEnd: true });
            expect(ctx.state.scrollingTo?.isInitialScroll).not.toBe(true);
            expect(ctx.state.initialScroll).toBeUndefined();

            for (let batch = 1; batch < 4; batch++) {
                append();
                evaluateBootstrapInitialScroll(ctx);
            }
            expect(ctx.state.props.data).toHaveLength(30);
            expect(ctx.state.pendingMaintainScrollAtEnd).toBe(true);

            finishScrollTo(ctx);
            await Promise.resolve();
            flushFrame();
            expect(ctx.state.scrollingTo).toMatchObject({ index: 29, isScrollToEnd: true, targetOffset: 1477 });
            expect(ctx.state.scrollingTo?.isInitialScroll).not.toBe(true);
            finishScrollTo(ctx);
            await Promise.resolve();
            expect(ctx.state.pendingMaintainScrollAtEnd).toBe(false);
        } finally {
            ctx.state.scheduledWork.dispose();
        }
    });

    it("still clears a finished bottom-aligned initialScrollIndex target when data changes", () => {
        const data = Array.from({ length: 5 }, (_, index) => ({ id: `item-${index}` }));
        const ctx = createMockContext(
            {
                totalSize: 250,
            },
            {
                didFinishInitialScroll: true,
                idCache: data.map((item) => item.id),
                indexByKey: new Map(
                    data.map((item, index) => {
                        return [item.id, index];
                    }),
                ),
                initialScroll: {
                    contentOffset: undefined,
                    index: 2,
                    preserveForBottomPadding: true,
                    viewOffset: 0,
                    viewPosition: 1,
                } as StateContext["state"]["initialScroll"],
                positions: [0, 50, 100, 150, 200],
                props: {
                    data,
                    estimatedItemSize: 50,
                    keyExtractor: (item: { id: string }) => item.id,
                    stylePaddingBottom: 0,
                },
                scrollLength: 100,
                sizes: new Map(
                    data.map((item) => {
                        return [item.id, 50];
                    }),
                ),
                sizesKnown: new Map(
                    data.map((item) => {
                        return [item.id, 50];
                    }),
                ),
                totalSize: 250,
            },
        );

        handleBootstrapInitialScrollDataChange(ctx, {
            dataLength: data.length,
            didDataChange: true,
            initialScrollAtEnd: false,
            previousDataLength: 3,
            stylePaddingEnd: 0,
        });

        expect(ctx.state.initialScroll).toBeUndefined();
        expect(ctx.state.initialScrollSession).toBeUndefined();
    });

    it("keeps a finished bottom target alive while the scroller is still at the end", () => {
        const data = Array.from({ length: 5 }, (_, index) => ({ id: `item-${index}` }));
        const ctx = createMockContext(
            {
                isAtEnd: true,
                isWithinMaintainScrollAtEndThreshold: true,
                totalSize: 500,
            },
            {
                didFinishInitialScroll: true,
                idCache: data.map((item) => item.id),
                indexByKey: new Map(
                    data.map((item, index) => {
                        return [item.id, index];
                    }),
                ),
                initialScroll: {
                    contentOffset: undefined,
                    index: 4,
                    preserveForBottomPadding: true,
                    viewOffset: 0,
                    viewPosition: 1,
                } as StateContext["state"]["initialScroll"],
                positions: [0, 100, 200, 300, 400],
                props: {
                    data,
                    estimatedItemSize: 100,
                    keyExtractor: (item: { id: string }) => item.id,
                },
                refScroller: {
                    current: {
                        getCurrentScrollOffset: () => 500,
                    },
                } as StateContext["state"]["refScroller"],
                scroll: 500,
                scrollLength: 100,
                scrollPending: 500,
                sizes: new Map(
                    data.map((item) => {
                        return [item.id, 100];
                    }),
                ),
                sizesKnown: new Map(
                    data.map((item) => {
                        return [item.id, 100];
                    }),
                ),
                totalSize: 500,
            },
        );

        clearFinishedBootstrapInitialScrollTargetIfMovedAway(ctx);

        expect(ctx.state.initialScroll).toMatchObject({
            index: 4,
            preserveForBottomPadding: true,
            viewPosition: 1,
        });
    });

    it("clears a finished bottom target after the user scrolls near but away from the end", () => {
        const data = Array.from({ length: 5 }, (_, index) => ({ id: `item-${index}` }));
        const ctx = createMockContext(
            {
                isAtEnd: false,
                isWithinMaintainScrollAtEndThreshold: true,
                totalSize: 500,
            },
            {
                didFinishInitialScroll: true,
                idCache: data.map((item) => item.id),
                indexByKey: new Map(
                    data.map((item, index) => {
                        return [item.id, index];
                    }),
                ),
                initialScroll: {
                    contentOffset: undefined,
                    index: 4,
                    preserveForBottomPadding: true,
                    viewOffset: 0,
                    viewPosition: 1,
                } as StateContext["state"]["initialScroll"],
                positions: [0, 100, 200, 300, 400],
                props: {
                    data,
                    estimatedItemSize: 100,
                    keyExtractor: (item: { id: string }) => item.id,
                },
                refScroller: {
                    current: {
                        getCurrentScrollOffset: () => 500,
                    },
                } as StateContext["state"]["refScroller"],
                scroll: 500,
                scrollLength: 100,
                scrollPending: 500,
                sizes: new Map(
                    data.map((item) => {
                        return [item.id, 100];
                    }),
                ),
                sizesKnown: new Map(
                    data.map((item) => {
                        return [item.id, 100];
                    }),
                ),
                totalSize: 500,
            },
        );

        clearFinishedBootstrapInitialScrollTargetIfMovedAway(ctx);

        expect(ctx.state.initialScroll).toBeUndefined();
        expect(ctx.state.initialScrollSession).toBeUndefined();
    });

    it("clears a finished bottom target after the scroller moves away from the end", () => {
        const data = Array.from({ length: 5 }, (_, index) => ({ id: `item-${index}` }));
        const ctx = createMockContext(
            {
                isWithinMaintainScrollAtEndThreshold: false,
                totalSize: 500,
            },
            {
                didFinishInitialScroll: true,
                idCache: data.map((item) => item.id),
                indexByKey: new Map(
                    data.map((item, index) => {
                        return [item.id, index];
                    }),
                ),
                initialScroll: {
                    contentOffset: undefined,
                    index: 4,
                    preserveForBottomPadding: true,
                    viewOffset: 0,
                    viewPosition: 1,
                } as StateContext["state"]["initialScroll"],
                positions: [0, 100, 200, 300, 400],
                props: {
                    data,
                    estimatedItemSize: 100,
                    keyExtractor: (item: { id: string }) => item.id,
                },
                refScroller: {
                    current: {
                        getCurrentScrollOffset: () => 500,
                    },
                } as StateContext["state"]["refScroller"],
                scroll: 500,
                scrollLength: 100,
                scrollPending: 500,
                sizes: new Map(
                    data.map((item) => {
                        return [item.id, 100];
                    }),
                ),
                sizesKnown: new Map(
                    data.map((item) => {
                        return [item.id, 100];
                    }),
                ),
                totalSize: 500,
            },
        );

        clearFinishedBootstrapInitialScrollTargetIfMovedAway(ctx);

        expect(ctx.state.initialScroll).toBeUndefined();
        expect(ctx.state.initialScrollSession).toBeUndefined();
    });

    it("finishes once the visible bootstrap slice stabilizes even if unrelated mounted extras are missing sizes", () => {
        const data = Array.from({ length: 8 }, (_, index) => ({ id: `item-${index}` }));
        const ctx = createMockContext(
            {
                totalSize: 800,
            },
            {
                containerItemKeys: new Map([
                    ["item-1", 0],
                    ["item-5", 1],
                    ["item-6", 2],
                ]),
                didFinishInitialScroll: false,
                endBuffered: 6,
                indexByKey: new Map(
                    data.map((item, index) => {
                        return [item.id, index];
                    }),
                ),
                initialScroll: {
                    contentOffset: 500,
                    index: 5,
                    viewOffset: 0,
                } as StateContext["state"]["initialScroll"],
                initialScrollSession: {
                    bootstrap: {
                        frameHandle: undefined,
                        mountFrameCount: 0,
                        passCount: 0,
                        scroll: 500,
                        seedContentOffset: 500,
                        targetIndexSeed: 5,
                    },
                    kind: "bootstrap",
                    previousDataLength: data.length,
                } as StateContext["state"]["initialScrollSession"],
                positions: [0, 100, 200, 300, 400, 500, 600, 700],
                props: {
                    data,
                    estimatedItemSize: 100,
                    keyExtractor: (item: { id: string }) => item.id,
                },
                refScroller: {
                    current: {
                        getCurrentScrollOffset: () => 500,
                    },
                } as StateContext["state"]["refScroller"],
                scrollLength: 200,
                sizesKnown: new Map([
                    ["item-5", 100],
                    ["item-6", 100],
                ]),
                startBuffered: 5,
                triggerCalculateItemsInView: () => {},
            },
        );

        evaluateBootstrapInitialScroll(ctx);

        expect(ctx.state.didFinishInitialScroll).toBe(false);
        expect(ctx.state.initialScrollSession).toMatchObject({
            bootstrap: {
                passCount: 1,
                previousResolvedOffset: 500,
                scroll: 500,
            },
            kind: "bootstrap",
        });

        evaluateBootstrapInitialScroll(ctx);

        expect(ctx.state.didFinishInitialScroll).toBe(true);
        expect(ctx.state.initialScroll).toBeUndefined();
        expect(ctx.state.initialScrollSession).toBeUndefined();
    });

    it("only waits for rows in the viewport when a header sits above the list", () => {
        const data = Array.from({ length: 8 }, (_, index) => ({ id: `item-${index}` }));
        const ctx = createMockContext(
            {
                headerSize: 100,
                totalSize: 800,
            },
            {
                containerItemKeys: new Map([
                    ["item-5", 0],
                    ["item-6", 1],
                ]),
                didFinishInitialScroll: false,
                endBuffered: 6,
                indexByKey: new Map(data.map((item, index) => [item.id, index])),
                initialScroll: {
                    contentOffset: 600,
                    index: 5,
                    viewOffset: 0,
                } as StateContext["state"]["initialScroll"],
                initialScrollSession: {
                    bootstrap: {
                        frameHandle: undefined,
                        mountFrameCount: 0,
                        passCount: 0,
                        scroll: 600,
                        seedContentOffset: 600,
                        targetIndexSeed: 5,
                    },
                    kind: "bootstrap",
                    previousDataLength: data.length,
                } as StateContext["state"]["initialScrollSession"],
                positions: [0, 100, 200, 300, 400, 500, 600, 700],
                props: {
                    data,
                    estimatedItemSize: 100,
                    keyExtractor: (item: { id: string }) => item.id,
                },
                refScroller: {
                    current: {
                        getCurrentScrollOffset: () => 600,
                    },
                } as StateContext["state"]["refScroller"],
                scrollLength: 200,
                // Row 5 and 6 fill the viewport. Row 7 starts below it, in the band the header adds
                // to the scroll offset, and is not mounted yet.
                sizesKnown: new Map([
                    ["item-5", 100],
                    ["item-6", 100],
                ]),
                startBuffered: 5,
                triggerCalculateItemsInView: () => {},
            },
        );

        evaluateBootstrapInitialScroll(ctx);
        evaluateBootstrapInitialScroll(ctx);

        expect(ctx.state.didFinishInitialScroll).toBe(true);
        expect(ctx.state.initialScrollSession).toBeUndefined();
    });

    it("does not finish while a mounted buffered item is still unmeasured", () => {
        const data = Array.from({ length: 8 }, (_, index) => ({ id: `item-${index}` }));
        const ctx = createMockContext(
            {
                totalSize: 800,
            },
            {
                containerItemKeys: new Map([
                    ["item-5", 1],
                    ["item-6", 2],
                ]),
                didFinishInitialScroll: false,
                endBuffered: 6,
                indexByKey: new Map(
                    data.map((item, index) => {
                        return [item.id, index];
                    }),
                ),
                initialScroll: {
                    contentOffset: 500,
                    index: 5,
                    viewOffset: 0,
                } as StateContext["state"]["initialScroll"],
                initialScrollSession: {
                    bootstrap: {
                        frameHandle: undefined,
                        mountFrameCount: 0,
                        passCount: 0,
                        scroll: 500,
                        seedContentOffset: 500,
                        targetIndexSeed: 5,
                    },
                    kind: "bootstrap",
                    previousDataLength: data.length,
                } as StateContext["state"]["initialScrollSession"],
                positions: [0, 100, 200, 300, 400, 500, 600, 700],
                props: {
                    data,
                    estimatedItemSize: 100,
                    keyExtractor: (item: { id: string }) => item.id,
                },
                scrollLength: 200,
                sizesKnown: new Map([["item-5", 100]]),
                startBuffered: 5,
                triggerCalculateItemsInView: () => {},
            },
        );

        evaluateBootstrapInitialScroll(ctx);

        expect(ctx.state.didFinishInitialScroll).not.toBe(true);
        expect(ctx.state.initialScrollSession).toMatchObject({
            bootstrap: {
                passCount: 1,
                scroll: 500,
            },
            kind: "bootstrap",
        });
    });

    it("waits for one matching follow-up pass after the resolved offset changes", () => {
        const data = Array.from({ length: 8 }, (_, index) => ({ id: `item-${index}` }));
        const ctx = createMockContext(
            {
                totalSize: 800,
            },
            {
                containerItemKeys: new Map([
                    ["item-5", 1],
                    ["item-6", 2],
                ]),
                didFinishInitialScroll: false,
                endBuffered: 6,
                indexByKey: new Map(
                    data.map((item, index) => {
                        return [item.id, index];
                    }),
                ),
                initialScroll: {
                    contentOffset: 500,
                    index: 5,
                    viewOffset: 0,
                } as StateContext["state"]["initialScroll"],
                initialScrollSession: {
                    bootstrap: {
                        frameHandle: undefined,
                        mountFrameCount: 0,
                        passCount: 0,
                        scroll: 450,
                        seedContentOffset: 500,
                        targetIndexSeed: 5,
                    },
                    kind: "bootstrap",
                    previousDataLength: data.length,
                } as StateContext["state"]["initialScrollSession"],
                positions: [0, 100, 200, 300, 400, 500, 600, 700],
                props: {
                    data,
                    estimatedItemSize: 100,
                    keyExtractor: (item: { id: string }) => item.id,
                },
                refScroller: {
                    current: {
                        getCurrentScrollOffset: () => 500,
                    },
                } as StateContext["state"]["refScroller"],
                scrollLength: 200,
                sizesKnown: new Map([
                    ["item-5", 100],
                    ["item-6", 100],
                ]),
                startBuffered: 5,
                triggerCalculateItemsInView: () => {},
            },
        );

        evaluateBootstrapInitialScroll(ctx);

        expect(ctx.state.didFinishInitialScroll).toBe(false);
        expect(ctx.state.initialScrollSession).toMatchObject({
            bootstrap: {
                passCount: 1,
                previousResolvedOffset: 500,
                scroll: 500,
            },
            kind: "bootstrap",
        });

        evaluateBootstrapInitialScroll(ctx);

        expect(ctx.state.didFinishInitialScroll).toBe(true);
        expect(ctx.state.initialScrollSession).toBeUndefined();
        expect(ctx.state.scroll).toBe(500);
    });

    it("dispatches a final Android scroll even when the bootstrap seed already matches the resolved offset", () => {
        Platform.OS = "android";

        const data = Array.from({ length: 8 }, (_, index) => ({ id: `item-${index}` }));
        const scrollToCalls: Array<{ animated: boolean; x: number; y: number }> = [];
        const ctx = createMockContext(
            {
                totalSize: 800,
            },
            {
                containerItemKeys: new Map([
                    ["item-5", 1],
                    ["item-6", 2],
                ]),
                didFinishInitialScroll: false,
                endBuffered: 6,
                indexByKey: new Map(
                    data.map((item, index) => {
                        return [item.id, index];
                    }),
                ),
                initialScroll: {
                    contentOffset: 500,
                    index: 5,
                    viewOffset: 0,
                } as StateContext["state"]["initialScroll"],
                initialScrollSession: {
                    bootstrap: {
                        frameHandle: undefined,
                        mountFrameCount: 0,
                        passCount: 0,
                        scroll: 500,
                        seedContentOffset: 500,
                        targetIndexSeed: 5,
                    },
                    kind: "bootstrap",
                    previousDataLength: data.length,
                } as StateContext["state"]["initialScrollSession"],
                positions: [0, 100, 200, 300, 400, 500, 600, 700],
                props: {
                    data,
                    estimatedItemSize: 100,
                    keyExtractor: (item: { id: string }) => item.id,
                },
                refScroller: {
                    current: {
                        getScrollableNode: () => ({}),
                        scrollTo: (params: { animated: boolean; x: number; y: number }) => scrollToCalls.push(params),
                    },
                } as StateContext["state"]["refScroller"],
                scrollLength: 200,
                sizesKnown: new Map([
                    ["item-5", 100],
                    ["item-6", 100],
                ]),
                startBuffered: 5,
                triggerCalculateItemsInView: () => {},
            },
        );

        evaluateBootstrapInitialScroll(ctx);
        evaluateBootstrapInitialScroll(ctx);

        expect(scrollToCalls).toEqual([{ animated: false, x: 0, y: 500 }]);
        expect(ctx.state.didFinishInitialScroll).toBe(false);
        expect(ctx.state.initialScroll).toMatchObject({
            contentOffset: 500,
            index: 5,
            viewOffset: 0,
        });
        expect(ctx.state.initialScrollSession).toMatchObject({
            bootstrap: undefined,
            completion: {
                watchdog: {
                    startScroll: 0,
                    targetOffset: 500,
                },
            },
            kind: "bootstrap",
            previousDataLength: data.length,
        });
        expect(ctx.state.scrollingTo).toMatchObject({
            animated: false,
            index: 5,
            isInitialScroll: true,
            offset: 500,
            targetOffset: 500,
        });
    });

    it("dispatches a final iOS scroll when the bootstrap seed matches but the observed offset does not", () => {
        Platform.OS = "ios";

        const data = Array.from({ length: 8 }, (_, index) => ({ id: `item-${index}` }));
        const scrollToCalls: Array<{ animated: boolean; x: number; y: number }> = [];
        const ctx = createMockContext(
            {
                totalSize: 800,
            },
            {
                containerItemKeys: new Map([
                    ["item-5", 1],
                    ["item-6", 2],
                ]),
                didFinishInitialScroll: false,
                endBuffered: 6,
                indexByKey: new Map(
                    data.map((item, index) => {
                        return [item.id, index];
                    }),
                ),
                initialScroll: {
                    contentOffset: 500,
                    index: 5,
                    viewOffset: 0,
                } as StateContext["state"]["initialScroll"],
                initialScrollSession: {
                    bootstrap: {
                        frameHandle: undefined,
                        mountFrameCount: 0,
                        passCount: 0,
                        scroll: 500,
                        seedContentOffset: 500,
                        targetIndexSeed: 5,
                    },
                    kind: "bootstrap",
                    previousDataLength: data.length,
                } as StateContext["state"]["initialScrollSession"],
                positions: [0, 100, 200, 300, 400, 500, 600, 700],
                props: {
                    data,
                    estimatedItemSize: 100,
                    keyExtractor: (item: { id: string }) => item.id,
                },
                refScroller: {
                    current: {
                        getCurrentScrollOffset: () => 0,
                        getScrollableNode: () => ({}),
                        scrollTo: (params: { animated: boolean; x: number; y: number }) => scrollToCalls.push(params),
                    },
                } as StateContext["state"]["refScroller"],
                scrollLength: 200,
                sizesKnown: new Map([
                    ["item-5", 100],
                    ["item-6", 100],
                ]),
                startBuffered: 5,
                triggerCalculateItemsInView: () => {},
            },
        );

        evaluateBootstrapInitialScroll(ctx);
        evaluateBootstrapInitialScroll(ctx);

        expect(scrollToCalls).toEqual([{ animated: false, x: 0, y: 500 }]);
        expect(ctx.state.didFinishInitialScroll).toBe(false);
        expect(ctx.state.initialScrollSession).toMatchObject({
            bootstrap: undefined,
            completion: {
                watchdog: {
                    startScroll: 0,
                    targetOffset: 500,
                },
            },
            kind: "bootstrap",
            previousDataLength: data.length,
        });
    });

    it("preserves and corrects a finished bottom-aligned end anchor when the viewport size changes", () => {
        const rafCallbacks: FrameRequestCallback[] = [];
        globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
            rafCallbacks.push(cb);
            return rafCallbacks.length;
        }) as typeof requestAnimationFrame;
        const data = Array.from({ length: 8 }, (_, index) => ({ id: `item-${index}` }));
        const ctx = createMockContext(
            {
                readyToRender: true,
                totalSize: 800,
            },
            {
                containerItemKeys: new Map([
                    ["item-5", 1],
                    ["item-6", 2],
                ]),
                didFinishInitialScroll: false,
                endBuffered: 6,
                idCache: data.map((item) => item.id),
                indexByKey: new Map(
                    data.map((item, index) => {
                        return [item.id, index];
                    }),
                ),
                initialScroll: {
                    contentOffset: 500,
                    index: 5,
                    viewOffset: 0,
                    viewPosition: 1,
                } as StateContext["state"]["initialScroll"],
                initialScrollSession: {
                    bootstrap: {
                        frameHandle: undefined,
                        mountFrameCount: 0,
                        passCount: 0,
                        scroll: 500,
                        seedContentOffset: 500,
                        targetIndexSeed: 5,
                    },
                    kind: "bootstrap",
                    previousDataLength: data.length,
                } as StateContext["state"]["initialScrollSession"],
                positions: [0, 100, 200, 300, 400, 500, 600, 700],
                props: {
                    data,
                    estimatedItemSize: 100,
                    keyExtractor: (item: { id: string }) => item.id,
                },
                refScroller: {
                    current: {
                        getScrollableNode: () => ({}),
                        scrollTo: () => {},
                    },
                } as StateContext["state"]["refScroller"],
                scroll: 500,
                scrollLength: 200,
                scrollPending: 500,
                sizes: new Map(
                    data.map((item) => {
                        return [item.id, 100];
                    }),
                ),
                sizesKnown: new Map(
                    data.map((item) => {
                        return [item.id, 100];
                    }),
                ),
                startBuffered: 5,
            },
        );

        ctx.state.didFinishInitialScroll = true;
        ctx.state.initialScrollSession = undefined;
        ctx.state.scrollLength = 150;

        handleBootstrapInitialScrollLayoutChange(ctx);

        expect(ctx.state.didFinishInitialScroll).toBe(true);
        expect(ctx.state.initialScroll).toMatchObject({
            contentOffset: 500,
            index: 5,
            viewOffset: 0,
            viewPosition: 1,
        });
        expect(ctx.state.initialScrollSession).toBeUndefined();
        expect(ctx.state.scroll).toBe(500);
        expect(ctx.state.preservedEndAnchorCorrection).toBeDefined();
        expect(rafCallbacks.length).toBe(1);

        rafCallbacks.shift()?.(0);
        ctx.state.scheduledWork.cancel("ignoreScrollFromMVCP");

        expect(ctx.state.scroll).toBe(450);
        expect(ctx.state.initialScroll).toMatchObject({
            contentOffset: 500,
            index: 5,
            viewOffset: 0,
            viewPosition: 1,
        });
        ctx.state.scheduledWork.dispose();
    });

    it.each(["android", "ios"] as const)(
        "does not apply a preserved end correction twice after a native viewport clamp (%s)",
        (platform) => {
            Platform.OS = platform;
            const frames: FrameRequestCallback[] = [];
            globalThis.requestAnimationFrame = (callback) => frames.push(callback);
            const data = Array.from({ length: 20 }, (_, index) => ({ id: `item-${index}` }));
            const sizes = new Map(data.map((item, index) => [item.id, index === 19 ? 89 : 100]));
            // The viewport grew from 280 to 420. Native already clamped to the new end,
            // but its scroll event has not updated the cached 1709px offset yet.
            let nativeOffset = 1569;
            const ctx = createMockContext(
                { readyToRender: true, totalSize: 1989 },
                {
                    didFinishInitialScroll: true,
                    idCache: data.map((item) => item.id),
                    initialScroll: { index: 19, viewPosition: 1 },
                    initialScrollSession: undefined,
                    lastNativeScroll: 1709,
                    positions: data.map((_, index) => index * 100),
                    props: { data, estimatedItemSize: 100, keyExtractor: (item) => item.id },
                    refScroller: {
                        current: {
                            getScrollableNode: () => ({}),
                            scrollTo: ({ y }: { y: number }) => {
                                nativeOffset = y;
                            },
                        },
                    } as StateContext["state"]["refScroller"],
                    scroll: 1709,
                    scrollLength: 420,
                    scrollPending: 1709,
                    sizes,
                    sizesKnown: sizes,
                },
            );
            // Native MVCP applies ScrollAdjust relative to the already-clamped position.
            ctx.state.scrollAdjustHandler.requestAdjust = (delta) => {
                nativeOffset += delta;
            };

            try {
                handleBootstrapInitialScrollLayoutChange(ctx);
                frames.shift()?.(0);

                expect(nativeOffset).toBe(1569);
                expect(ctx.state.scroll).toBe(1569);
                ctx.state.lastNativeScroll = nativeOffset;
                ctx.state.scrollPending = nativeOffset;
                for (let frame = 0; frame < 4 && frames.length > 0; frame++) frames.shift()?.(0);
                expect(ctx.state.preservedEndAnchorCorrection).toBeUndefined();
                expect(nativeOffset).toBe(1569);
                expect(ctx.state.scroll).toBe(1569);
            } finally {
                ctx.state.scheduledWork.dispose();
            }
        },
    );

    it("retargets an active initial scroll natively when a late viewport layout changes its offset", () => {
        const requestedAdjusts: number[] = [];
        const scrollToCalls: Array<{ animated: boolean; x: number; y: number }> = [];
        const data = Array.from({ length: 8 }, (_, index) => ({ id: `item-${index}` }));
        const ctx = createMockContext(
            {
                totalSize: 800,
            },
            {
                hasScrolled: true,
                idCache: data.map((item) => item.id),
                indexByKey: new Map(
                    data.map((item, index) => {
                        return [item.id, index];
                    }),
                ),
                initialScroll: {
                    contentOffset: 500,
                    index: 5,
                    viewOffset: 0,
                    viewPosition: 1,
                } as StateContext["state"]["initialScroll"],
                initialScrollSession: {
                    bootstrap: undefined,
                    completion: {
                        watchdog: {
                            startScroll: 500,
                            targetOffset: 500,
                        },
                    },
                    kind: "bootstrap",
                    previousDataLength: data.length,
                } as StateContext["state"]["initialScrollSession"],
                positions: [0, 100, 200, 300, 400, 500, 600, 700],
                props: {
                    data,
                    estimatedItemSize: 100,
                    keyExtractor: (item: { id: string }) => item.id,
                },
                refScroller: {
                    current: {
                        getScrollableNode: () => ({}),
                        scrollTo: (params: { animated: boolean; x: number; y: number }) => scrollToCalls.push(params),
                    },
                } as StateContext["state"]["refScroller"],
                scroll: 500,
                scrollAdjustHandler: {
                    getAdjust: () => 0,
                    requestAdjust: (offset: number) => requestedAdjusts.push(offset),
                    setMounted: () => {},
                },
                scrollingTo: {
                    animated: false,
                    isInitialScroll: true,
                    offset: 500,
                    targetOffset: 500,
                } as StateContext["state"]["scrollingTo"],
                scrollLength: 150,
                scrollPending: 500,
                sizes: new Map(
                    data.map((item) => {
                        return [item.id, 100];
                    }),
                ),
                sizesKnown: new Map(
                    data.map((item) => {
                        return [item.id, 100];
                    }),
                ),
                totalSize: 800,
            },
        );

        handleBootstrapInitialScrollLayoutChange(ctx);

        expect(ctx.state.initialScrollSession?.kind).toBe("bootstrap");
        expect(ctx.state.initialScrollSession?.bootstrap).toBeUndefined();
        expect(ctx.state.scrollingTo).toMatchObject({
            offset: 450,
            targetOffset: 450,
        });
        expect(ctx.state.initialScroll).toMatchObject({
            contentOffset: 450,
        });
        expect(ctx.state.hasScrolled).toBe(false);
        expect(ctx.state.initialScrollSession?.completion?.watchdog).toEqual({
            startScroll: 500,
            targetOffset: 450,
        });
        expect(ctx.state.scroll).toBe(450);
        expect(ctx.state.scrollPending).toBe(450);
        expect(requestedAdjusts).toEqual([]);
        expect(scrollToCalls).toEqual([{ animated: false, x: 0, y: 450 }]);
    });
});
