import { WorkKey } from "@/core/ScheduledWork";
import { Signal } from "@/state/Signal";
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import "../setup";

import { interruptUserScroll } from "../../src/core/cancelScroll";
import { checkFinishedScroll, checkFinishedScrollFallback } from "../../src/core/checkFinishedScroll";
import { doScrollTo } from "../../src/core/doScrollTo.native";
import { finishScrollTo } from "../../src/core/finishScrollTo";
import { onScroll } from "../../src/core/onScroll";
import { runScrollIfIdle, startScrollRequest } from "../../src/core/scrollRequestTracker";
import { PixelRatio } from "../../src/platform/PixelRatio.native";
import { Platform } from "../../src/platform/Platform";
import { requestAdjust } from "../../src/utils/requestAdjust";
import { createMockContext } from "../__mocks__/createMockContext";
import { setLayoutValue } from "../helpers/layoutStore";

describe("checkFinishedScrollFallback", () => {
    let originalPlatform: typeof Platform.OS;
    let originalSetTimeout: typeof globalThis.setTimeout;
    let originalClearTimeout: typeof globalThis.clearTimeout;
    let originalRequestAnimationFrame: typeof globalThis.requestAnimationFrame;
    let queue: Array<() => void>;

    const flushTimers = (count: number) => {
        for (let i = 0; i < count; i++) {
            const cb = queue.shift();
            if (!cb) {
                return;
            }
            cb();
        }
    };

    beforeEach(() => {
        originalPlatform = Platform.OS;
        originalSetTimeout = globalThis.setTimeout;
        originalClearTimeout = globalThis.clearTimeout;
        originalRequestAnimationFrame = globalThis.requestAnimationFrame;
        queue = [];

        globalThis.setTimeout = ((callback: TimerHandler) => {
            queue.push(callback as () => void);
            return queue.length as unknown as ReturnType<typeof setTimeout>;
        }) as typeof globalThis.setTimeout;
        globalThis.clearTimeout = (() => undefined) as typeof globalThis.clearTimeout;
        globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => {
            callback(0);
            return 1;
        }) as typeof globalThis.requestAnimationFrame;
    });

    afterEach(() => {
        Platform.OS = originalPlatform;
        globalThis.setTimeout = originalSetTimeout;
        globalThis.clearTimeout = originalClearTimeout;
        globalThis.requestAnimationFrame = originalRequestAnimationFrame;
    });

    // Android converts a point to a float, rounds the command to a physical pixel, then
    // reports the position in points as a float. Half-pixel ties can round either way in JS.
    it.each([
        [48300, 126788, false, true],
        [100, 262, false, false],
        [40099.9995, 105263, false, true],
        [40099.9995, 105262, false, false],
        [48300, 126788, true, true],
        [48300, 126787, true, false],
    ] as const)("checks Android landing %p at pixel %p (RTL %p)", (command, pixel, rtl, landed) => {
        Platform.OS = "android";
        const density = spyOn(PixelRatio, "get").mockReturnValue(2.625);
        try {
            const native = Math.fround(pixel / 2.625);
            const scroll = rtl ? 60000 - native : native;
            const offset = rtl ? 60000 - command : command;
            const ctx = createMockContext(
                { totalSize: 60300 },
                {
                    didContainersLayout: true,
                    didFinishInitialScroll: true,
                    hasScrolled: true,
                    lastNativeScrollTime: Date.now(),
                    nativeScrollGeometry: { content: 60300, length: 300 },
                    props: { data: ["row"], horizontal: rtl, rtl },
                    scroll,
                    scrollingTo: { animated: true, offset, targetOffset: offset },
                    scrollLength: 300,
                    scrollPending: scroll,
                },
            );
            checkFinishedScroll(ctx);
            expect(!ctx.state.scrollingTo).toBe(landed);
            expect(queue).toHaveLength(landed ? 0 : 1);
        } finally {
            density.mockRestore();
        }
    });

    it.each(["ios", "android"] as const)("keeps %s RTL end retries in native coordinates", (platform) => {
        Platform.OS = platform;
        const scrollTo = mock(() => {});
        const ctx = createMockContext(
            { totalSize: 1000 },
            {
                didContainersLayout: true,
                didFinishInitialScroll: true,
                hasScrolled: true,
                lastNativeScrollTime: 0,
                positions: [0],
                props: { data: ["row"], horizontal: true, rtl: true },
                refScroller: { current: { scrollTo } } as any,
                scroll: 400,
                scrollingTo: {
                    animated: true,
                    index: 0,
                    isScrollToEnd: true,
                    offset: 0,
                    targetOffset: 700,
                    viewPosition: 1,
                },
                scrollLength: 300,
                scrollPending: 400,
                sizesKnown: new Map([["item_0", 1000]]),
            },
        );
        ctx.state.horizontalRTLScrollType = "inverted";
        doScrollTo(ctx, { animated: true, horizontal: true, offset: 700 });
        flushTimers(1);
        expect(scrollTo.mock.calls).toEqual([[{ animated: true, x: 0, y: 0 }], [{ animated: true, x: 0, y: 0 }]]);
        ctx.state.scheduledWork.dispose();
    });

    for (const hasRecentProgress of [false, true]) {
        it(`keeps an animated native end request smooth (recent progress: ${hasRecentProgress})`, () => {
            Platform.OS = "ios";
            const scrollTo = mock(() => {});
            const ctx = createMockContext(
                { totalSize: 1000 },
                {
                    didContainersLayout: true,
                    didFinishInitialScroll: true,
                    hasScrolled: true,
                    idCache: ["item_0"],
                    lastNativeScrollTime: hasRecentProgress ? Date.now() : 0,
                    positions: [0],
                    props: { data: ["row"], getFixedItemSize: () => 1000 },
                    refScroller: { current: { scrollTo } } as any,
                    scroll: 400,
                    scrollingTo: { animated: true, index: 0, offset: 0, targetOffset: 800, viewPosition: 1 },
                    scrollLength: 200,
                    scrollPending: 400,
                    sizesKnown: new Map([["item_0", 1000]]),
                },
            );
            checkFinishedScrollFallback(ctx);
            flushTimers(1);
            if (hasRecentProgress) expect(scrollTo).not.toHaveBeenCalled();
            else expect(scrollTo).toHaveBeenCalledWith({ animated: true, x: 0, y: 800 });
            expect(ctx.state.scrollingTo).toBeDefined();
        });
    }

    it("keeps a moving explicit end request pending until the delayed native top event", () => {
        Platform.OS = "ios";
        const resolve = mock(() => {});
        const scrollTo = mock(() => {});
        const ctx = createMockContext(
            { totalSize: 1000 },
            {
                didContainersLayout: true,
                didFinishInitialScroll: true,
                hasScrolled: true,
                positions: [0],
                props: { data: ["row"], getFixedItemSize: () => 1000 },
                refScroller: { current: { scrollTo } } as any,
                scroll: 400,
                scrollingTo: {
                    animated: true,
                    index: 0,
                    isScrollToEnd: true,
                    offset: 0,
                    targetOffset: 800,
                    viewPosition: 1,
                },
                scrollLength: 200,
                scrollPending: 400,
                scrollRequest: { resolve: resolve },
            },
        );
        let now = 1000;
        const date = spyOn(Date, "now").mockImplementation(() => now);
        try {
            checkFinishedScrollFallback(ctx);
            // A status-bar animation reverses the request without an early JS interruption event.
            for (const offset of [500, 600, 650, 600, 500, 400, 300, 200, 100]) {
                now += 100;
                ctx.state.lastNativeScrollTime = now;
                ctx.state.scroll = ctx.state.scrollPending = offset;
                flushTimers(1);
                expect(resolve).not.toHaveBeenCalled();
            }
            // UIKit's deceleration has sparse final frames before onScrollToTop.
            // Retrying here restarts the end animation just before that callback cancels ownership.
            now += 100;
            flushTimers(1);
            expect(scrollTo).not.toHaveBeenCalled();
            expect(resolve).not.toHaveBeenCalled();
            interruptUserScroll(ctx);
            expect(resolve).toHaveBeenCalledWith();
        } finally {
            date.mockRestore();
        }
    });

    it("waits longer on native initial non-zero scroll when no native scroll event is observed on Android", () => {
        Platform.OS = "android";
        const ctx = createMockContext(
            {},
            {
                hasScrolled: false,
                initialScroll: {
                    completion: {
                        pendingOffset: 220,
                    },
                    kind: "offset",
                },
                scrollingTo: {
                    animated: false,
                    index: 99,
                    isInitialScroll: true,
                    offset: 220,
                    viewOffset: 0,
                } as any,
                scrollPending: 220,
            },
        );

        checkFinishedScrollFallback(ctx);

        flushTimers(8);
        expect(ctx.state.scrollingTo).not.toBeUndefined();

        flushTimers(20);
        expect(ctx.state.scrollingTo).toBeUndefined();
    });

    it("waits longer on native initial non-zero scroll when no native scroll event is observed on iOS", () => {
        Platform.OS = "ios";
        const ctx = createMockContext(
            {},
            {
                hasScrolled: false,
                initialScroll: {
                    completion: {
                        pendingOffset: 220,
                    },
                    kind: "offset",
                },
                scrollingTo: {
                    animated: false,
                    index: 99,
                    isInitialScroll: true,
                    offset: 220,
                    viewOffset: 0,
                } as any,
                scrollPending: 220,
            },
        );

        checkFinishedScrollFallback(ctx);

        flushTimers(8);
        expect(ctx.state.scrollingTo).not.toBeUndefined();

        flushTimers(20);
        expect(ctx.state.scrollingTo).toBeUndefined();
    });

    it("keeps default fallback timing for non-initial scrolls", () => {
        Platform.OS = "android";
        const ctx = createMockContext(
            {},
            {
                hasScrolled: false,
                scrollingTo: {
                    animated: false,
                    index: 99,
                    isInitialScroll: false,
                    offset: 220,
                    viewOffset: 0,
                } as any,
                scrollPending: 220,
            },
        );

        checkFinishedScrollFallback(ctx);

        flushTimers(8);
        expect(ctx.state.scrollingTo).toBeUndefined();
    });

    for (const platform of ["ios", "android"] as const) {
        it(`settles a stalled ${platform} end request after bounded retries`, () => {
            Platform.OS = platform;
            const resolve = mock(() => {});
            const scrollTo = mock(() => {});
            const ctx = createMockContext(
                { totalSize: 1000 },
                {
                    didContainersLayout: true,
                    didFinishInitialScroll: true,
                    hasScrolled: true,
                    positions: [0],
                    props: { data: ["row"], getFixedItemSize: () => 1000 },
                    refScroller: { current: { scrollTo } } as any,
                    scroll: 300,
                    scrollingTo: {
                        animated: true,
                        index: 0,
                        isScrollToEnd: true,
                        offset: 0,
                        targetOffset: 800,
                        viewPosition: 1,
                    },
                    scrollLength: 200,
                    scrollPending: 300,
                    scrollRequest: { resolve: resolve },
                },
            );
            checkFinishedScrollFallback(ctx);
            flushTimers(6);
            expect(scrollTo).toHaveBeenCalledTimes(5);
            expect(resolve).toHaveBeenCalledWith();
            expect(ctx.state.scrollingTo).toBeUndefined();
        });
    }

    for (const platform of ["ios", "android"] as const) {
        it(`keeps internal ${platform} end-follow intent through continuously growing fallback targets`, async () => {
            Platform.OS = platform;
            const scrollTo = mock();
            const ctx = createMockContext(
                { isFollowingEnd: true, totalSize: 1000 },
                {
                    didContainersLayout: true,
                    didFinishInitialScroll: true,
                    hasScrolled: true,
                    maintainingScrollAtEnd: "instant",
                    pendingMaintainScrollAtEnd: true,
                    positions: [0],
                    props: { data: ["row"], maintainScrollAtEnd: true },
                    refScroller: { current: { scrollTo } } as any,
                    scroll: 300,
                    scrollingTo: {
                        animated: false,
                        index: 0,
                        isScrollToEnd: true,
                        offset: 0,
                        targetOffset: 800,
                        viewPosition: 1,
                    },
                    scrollLength: 200,
                    scrollPending: 300,
                    sizesKnown: new Map([["item_0", 1000]]),
                },
            );
            ctx.scrollToEnd = mock(() => false);
            const target = ctx.state.scrollingTo;
            ctx.state.scrollingTo = undefined;
            const completion = runScrollIfIdle(ctx, () => {
                ctx.state.scrollingTo = target;
                return true;
            });
            checkFinishedScrollFallback(ctx);
            for (let tick = 1; tick <= 6; tick++) {
                ctx.values.set("totalSize", 1000 + tick * 50);
                ctx.state.sizesKnown.set("item_0", 1000 + tick * 50);
                flushTimers(1);
            }
            expect(scrollTo).toHaveBeenCalledTimes(5);
            expect(scrollTo).toHaveBeenLastCalledWith({ animated: false, x: 0, y: 1050 });
            expect(ctx.values.get("isFollowingEnd")).toBe(true);
            expect(ctx.state.endFollowInterrupted).toBeFalsy();
            expect(ctx.scrollToEnd).toHaveBeenCalledWith({ animated: false });
            expect(await completion).toBeUndefined();
            ctx.state.scheduledWork.dispose();
        });
    }

    it("settles an unaligned native request after movement stops", () => {
        Platform.OS = "ios";
        const resolveScroll = mock(() => {});
        const commit = mock(() => {});
        const ctx = createMockContext(
            { totalSize: 1000 },
            {
                hasScrolled: true,
                pendingMaintainScrollAtEnd: true,
                scroll: 300,
                scrollAdjustHandler: {
                    commitPendingAdjust: commit,
                    getAdjust: () => 0,
                    requestAdjust: () => {},
                    setMounted: () => {},
                },
                scrollingTo: {
                    animated: true,
                    index: 5,
                    offset: 500,
                    targetOffset: 500,
                    viewPosition: 0,
                } as any,
                scrollLength: 200,
                scrollPending: 300,
                scrollRequest: { resolve: resolveScroll },
            },
        );

        checkFinishedScrollFallback(ctx);
        flushTimers(1);

        expect(commit).toHaveBeenCalledWith();
        expect(ctx.state.pendingMaintainScrollAtEnd).toBe(false);
        expect(ctx.state.scroll).toBe(300);
        expect(resolveScroll).toHaveBeenCalledWith();
        expect(ctx.state.scrollRequest).toBeUndefined();
        expect(ctx.state.scrollingTo).toBeUndefined();
    });

    for (const queuedReplacement of [false, true]) {
        it(`preserves native fallback ownership (queued replacement: ${queuedReplacement})`, () => {
            Platform.OS = "ios";
            const resolve = mock(() => {});
            const ctx = createMockContext(
                { isFollowingEnd: true, totalSize: 1000 },
                {
                    didContainersLayout: true,
                    hasScrolled: true,
                    scroll: 300,
                    scrollingTo: {
                        animated: true,
                        index: 5,
                        isScrollToEnd: !queuedReplacement,
                        offset: 500,
                        targetOffset: 500,
                        viewPosition: 0,
                    },
                    scrollLength: 200,
                    scrollPending: 300,
                    scrollRequest: { resolve: resolve },
                },
            );
            const request = queuedReplacement ? startScrollRequest(ctx, resolve) : undefined;
            resolve.mockClear();
            checkFinishedScrollFallback(ctx);
            flushTimers(1);

            expect(ctx.state.scrollingTo).toBeUndefined();
            if (queuedReplacement) {
                expect(resolve).not.toHaveBeenCalled();
                expect(ctx.state.scrollRequest?.resolve).toBe(resolve);
                expect(ctx.state.scrollRequest).toBe(request);
                expect(!!ctx.state.scrollRequest?.waiting).toBe(true);
            } else {
                expect(resolve).toHaveBeenCalledWith();
                expect(ctx.values.get("isFollowingEnd")).toBe(false);
            }
        });
    }

    it("keeps a coalesced animated end follow owned while native is moving and animates a stalled retarget", () => {
        Platform.OS = "ios";
        const scrollTo = mock(() => {});
        const resolve = mock(() => {});
        const ctx = createMockContext(
            { [Signal.alignItemsAtEndPadding]: 250, totalSize: 250 },
            {
                didContainersLayout: true,
                hasScrolled: true,
                maintainingScrollAtEnd: "animated",
                positions: [0, 150, 200],
                props: {
                    alignItemsAtEndPaddingEnabled: true,
                    data: [1, 2, 3],
                    maintainScrollAtEnd: { animated: true },
                },
                refScroller: { current: { scrollTo } } as any,
                scroll: 50,
                scrollingTo: {
                    animated: true,
                    index: 2,
                    isScrollToEnd: true,
                    offset: 200,
                    targetOffset: 100,
                    viewPosition: 1,
                },
                scrollLength: 400,
                scrollPending: 50,
                scrollRequest: { resolve: resolve },
                sizesKnown: new Map([["item_2", 50]]),
            },
        );

        // The previous animation's momentum end arrives after the next follow starts.
        checkFinishedScrollFallback(ctx);
        for (const offset of [70, 80, 85, 90, 92, 95]) {
            ctx.state.scroll = offset;
            ctx.state.scrollPending = offset;
            flushTimers(1);
            expect(scrollTo).not.toHaveBeenCalled();
            expect(resolve).not.toHaveBeenCalled();
            expect(ctx.values.get(Signal.alignItemsAtEndPadding)).toBe(250);
        }

        // A measurement moves the end after native stops at the old target.
        flushTimers(1);
        expect(scrollTo).toHaveBeenCalledWith({ animated: true, x: 0, y: 100 });
        expect(resolve).not.toHaveBeenCalled();

        ctx.state.scroll = 100;
        ctx.state.scrollPending = 100;
        flushTimers(1);
        expect(resolve).toHaveBeenCalledTimes(1);
        expect(ctx.state.scrollingTo).toBeUndefined();
    });

    it.each([false, true])("retries a measured iOS instant index target (horizontal=%s)", (horizontal) => {
        Platform.OS = "ios";
        const scrollTo = mock(() => {});
        const resolve = mock(() => {});
        const ctx = createMockContext(
            { totalSize: 3000 },
            {
                didContainersLayout: true,
                hasScrolled: true,
                positions: [0, 1586, 2000],
                props: { data: [{ id: 0 }, { id: 1 }, { id: 2 }], estimatedItemSize: 72, horizontal } as any,
                refScroller: { current: { scrollTo } } as any,
                scroll: 1534,
                scrollingTo: { animated: false, index: 1, offset: 1534, targetOffset: 1534, viewPosition: 0 },
                scrollLength: 414,
                scrollPending: 1534,
                scrollRequest: { resolve: resolve },
            },
        );
        checkFinishedScrollFallback(ctx);
        flushTimers(1);
        expect(resolve).not.toHaveBeenCalled();
        expect(scrollTo).toHaveBeenCalledWith({ animated: false, x: horizontal ? 1586 : 0, y: horizontal ? 0 : 1586 });
        ctx.state.scrollPending = 1586;
        ctx.state.scroll = 1586;
        flushTimers(1);
        expect(resolve).toHaveBeenCalledTimes(1);
    });

    it.each([true, false])(
        "handles native MVCP adjustment before/after a queued instant command (adjustFirst=%s)",
        (adjustFirst) => {
            Platform.OS = "ios";
            const estimatedTarget = 1534;
            const measuredTarget = 1586.6666666666667;
            const delta = measuredTarget - estimatedTarget;
            let nativeOffset = 69053.66666666667;
            const nativeCommands = [estimatedTarget];
            const resolve = mock(() => {});
            const scrollTo = mock(({ y }: { y: number }) => nativeCommands.push(y));
            const ctx = createMockContext(
                { totalSize: 100000 },
                {
                    didContainersLayout: true,
                    hasScrolled: true,
                    positions: [0, measuredTarget, 2000],
                    props: { data: [{ id: 0 }, { id: 1 }, { id: 2 }], estimatedItemSize: 72 } as any,
                    refScroller: { current: { scrollTo } } as any,
                    scroll: measuredTarget,
                    scrollAdjustHandler: { getAdjust: () => delta * 2 } as any,
                    scrollingTo: {
                        animated: false,
                        index: 1,
                        offset: estimatedTarget,
                        targetOffset: estimatedTarget,
                        viewPosition: 0,
                    },
                    scrollLength: 414,
                    scrollPending: estimatedTarget,
                    scrollRequest: { resolve: resolve },
                },
            );
            checkFinishedScrollFallback(ctx);

            // Measurements have changed the target, but the absolute command is
            // still queued. Optimistic scrollPending must not resolve the request.
            checkFinishedScroll(ctx);
            expect(resolve).not.toHaveBeenCalled();
            expect(ctx.state.scheduledWork.has(WorkKey.checkFinishedScrollFallback)).toBe(true);

            if (adjustFirst) nativeOffset += delta;
            nativeOffset = nativeCommands.shift()!;
            if (!adjustFirst) nativeOffset += delta;
            ctx.state.scroll = ctx.state.scrollPending = nativeOffset;
            checkFinishedScroll(ctx);

            if (adjustFirst) {
                // Native applied MVCP to the previous position; the late absolute
                // command overwrote it. Keep ownership and correct the actual gap.
                expect(measuredTarget - nativeOffset).toBeCloseTo(delta);
                expect(resolve).not.toHaveBeenCalled();
                flushTimers(1);
                expect(scrollTo).toHaveBeenCalledTimes(1);
                expect(nativeCommands).toEqual([measuredTarget]);
                expect(resolve).not.toHaveBeenCalled();
                nativeOffset = nativeCommands.shift()!;
                ctx.state.scroll = ctx.state.scrollPending = nativeOffset;
                checkFinishedScroll(ctx);
            }

            expect(nativeOffset).toBeCloseTo(measuredTarget);
            expect(resolve).toHaveBeenCalledTimes(1);
            expect(ctx.state.scrollingTo).toBeUndefined();
            expect(ctx.state.scheduledWork.has(WorkKey.checkFinishedScrollFallback)).toBe(false);
            flushTimers(2);
            expect(resolve).toHaveBeenCalledTimes(1);
            expect(scrollTo).toHaveBeenCalledTimes(adjustFirst ? 1 : 0);
        },
    );

    it("uses native RTL coordinates when retrying an instant indexed scroll", () => {
        Platform.OS = "ios";
        const scrollTo = mock(() => {});
        const ctx = createMockContext(
            { totalSize: 3000 },
            {
                didContainersLayout: true,
                hasScrolled: true,
                positions: [0, 1586, 2000],
                props: { data: [{ id: 0 }, { id: 1 }, { id: 2 }], horizontal: true, rtl: true } as any,
                refScroller: { current: { scrollTo } } as any,
                scrollingTo: { animated: false, index: 1, offset: 1534, targetOffset: 1534, viewPosition: 0 },
                scrollLength: 414,
                scrollPending: 1534,
            },
        );
        checkFinishedScrollFallback(ctx);
        flushTimers(1);
        expect(scrollTo).toHaveBeenCalledWith({ animated: false, x: 1000, y: 0 });
    });

    it("bounds retries when native cannot reach an instant index target", () => {
        Platform.OS = "ios";
        const scrollTo = mock(() => {});
        const resolve = mock(() => {});
        const ctx = createMockContext(
            { totalSize: 3000 },
            {
                didContainersLayout: true,
                hasScrolled: true,
                positions: [0, 1586, 2000],
                props: { data: [{ id: 0 }, { id: 1 }, { id: 2 }] } as any,
                refScroller: { current: { scrollTo } } as any,
                scrollingTo: { animated: false, index: 1, offset: 1534, targetOffset: 1534, viewPosition: 0 },
                scrollLength: 414,
                scrollPending: 1534,
                scrollRequest: { resolve: resolve },
            },
        );
        checkFinishedScrollFallback(ctx);
        flushTimers(5);
        expect(scrollTo).toHaveBeenCalledTimes(5);
        expect(resolve).not.toHaveBeenCalled();
        flushTimers(1);
        expect(resolve).toHaveBeenCalledTimes(1);
        expect(ctx.state.scrollingTo).toBeUndefined();
    });

    it("preserves the retry budget when momentum completion re-enters the fallback", () => {
        Platform.OS = "ios";
        const scrollToCalls: Array<{ animated: boolean; x: number; y: number }> = [];
        const ctx = createMockContext(
            { totalSize: 500 },
            {
                didContainersLayout: true,
                hasScrolled: true,
                positions: [400],
                props: {
                    data: [{ id: 0 }],
                    estimatedItemSize: 100,
                } as any,
                refScroller: {
                    current: {
                        scrollTo: (params: { animated: boolean; x: number; y: number }) => scrollToCalls.push(params),
                    },
                } as any,
                scroll: 268,
                scrollingTo: {
                    animated: false,
                    index: 0,
                    offset: 332,
                    targetOffset: 332,
                    viewOffset: -32,
                    viewPosition: 1,
                } as any,
                scrollLength: 200,
                scrollPending: 268,
                sizesKnown: new Map([["item_0", 100]]),
            },
        );

        checkFinishedScrollFallback(ctx);

        for (let i = 0; i < 8 && ctx.state.scrollingTo; i++) {
            flushTimers(1);
            if (ctx.state.scrollingTo) {
                checkFinishedScrollFallback(ctx);
            }
        }

        expect(scrollToCalls).toHaveLength(5);
        expect(ctx.state.scrollingTo).toBeUndefined();
    });

    it.each(["ios", "android"] as const)(
        "retries an unresolved %s scroll to end at the current measured end target",
        (platform) => {
            Platform.OS = platform;
            const scrollToCalls: Array<{ animated: boolean; x: number; y: number }> = [];
            const data = Array.from({ length: 1000 }, (_, index) => ({ id: index }));
            const positions = Array.from({ length: 1000 }, (_, index) => index * 401);
            positions[999] = 394259;

            const ctx = createMockContext(
                { totalSize: 394700 },
                {
                    didContainersLayout: true,
                    hasScrolled: true,
                    positions,
                    props: {
                        data,
                        estimatedItemSize: 401,
                    } as any,
                    refScroller: {
                        current: {
                            scrollTo: (params: { animated: boolean; x: number; y: number }) =>
                                scrollToCalls.push(params),
                        },
                    } as any,
                    scroll: 393753.3333333333,
                    scrollingTo: {
                        animated: true,
                        index: 999,
                        offset: 397479,
                        targetOffset: 397179,
                        viewOffset: 0,
                        viewPosition: 1,
                    } as any,
                    scrollLength: 701,
                    scrollPending: 393753.3333333333,
                    sizesKnown: new Map([["item_999", 441]]),
                },
            );

            checkFinishedScrollFallback(ctx);

            flushTimers(1);
            expect(scrollToCalls).toEqual([{ animated: true, x: 0, y: 393999 }]);
            expect(ctx.state.scrollingTo).toBeDefined();

            ctx.state.scroll = 393999;
            ctx.state.scrollPending = 393999;
            flushTimers(1);
            expect(ctx.state.scrollingTo).toBeUndefined();
        },
    );

    it("keeps an Android end request active when an earlier momentum callback fires during its animation", () => {
        Platform.OS = "android";
        const scrollToNative = mock(() => {});
        const resolveScroll = mock(() => {});
        const ctx = createMockContext(
            { totalSize: 1551100 },
            {
                didContainersLayout: true,
                hasScrolled: true,
                positions: [0, 1550100],
                props: { data: [{ id: "0" }, { id: "1" }], estimatedItemSize: 1000 } as any,
                refScroller: { current: { scrollTo: scrollToNative } } as any,
                scroll: 535184,
                scrollingTo: { animated: true, index: 1, offset: 1548100, targetOffset: 1548500, viewPosition: 1 },
                scrollLength: 600,
                scrollPending: 535184,
                scrollRequest: { resolve: resolveScroll },
                sizesKnown: new Map([["item_1", 1000]]),
            },
        );

        checkFinishedScrollFallback(ctx);
        flushTimers(1);
        expect(scrollToNative).toHaveBeenLastCalledWith({ animated: true, x: 0, y: 1550500 });
        expect(resolveScroll).not.toHaveBeenCalled();

        // More rows measure after that correction, moving the actual end again.
        ctx.values.set("totalSize", 1551208);
        setLayoutValue(ctx.state, "positions", 1, 1550208);
        ctx.state.scroll = 1550500;
        ctx.state.scrollPending = 1550500;
        flushTimers(1);
        expect(scrollToNative).toHaveBeenLastCalledWith({ animated: true, x: 0, y: 1550608 });
        expect(resolveScroll).not.toHaveBeenCalled();

        ctx.state.scroll = 1550608;
        ctx.state.scrollPending = 1550608;
        flushTimers(1);
        expect(resolveScroll).toHaveBeenCalledTimes(1);
        expect(ctx.state.scrollingTo).toBeUndefined();
    });

    it("reissues native scrollTo while an initial non-zero target is still pending", () => {
        Platform.OS = "android";
        const scrollToCalls: Array<{ animated: boolean; x: number; y: number }> = [];
        const ctx = createMockContext(
            {},
            {
                hasScrolled: false,
                initialScroll: {
                    completion: {
                        pendingOffset: 220,
                    },
                    kind: "offset",
                } as any,
                refScroller: {
                    current: {
                        scrollTo: (params: { animated: boolean; x: number; y: number }) => scrollToCalls.push(params),
                    },
                } as any,
                scrollingTo: {
                    animated: false,
                    index: 99,
                    isInitialScroll: true,
                    offset: 220,
                    viewOffset: 0,
                } as any,
                scrollPending: 220,
            },
        );

        checkFinishedScrollFallback(ctx);

        flushTimers(1);
        expect(scrollToCalls).toEqual([{ animated: false, x: 0, y: 220 }]);

        flushTimers(1);
        expect(scrollToCalls).toEqual([
            { animated: false, x: 0, y: 220 },
            { animated: false, x: 0, y: 220 },
        ]);
    });

    it("keeps a replacement's position when native dispatch starts another scroll synchronously", () => {
        Platform.OS = "ios";
        const ctx = createMockContext(
            { totalSize: 2000 },
            {
                didContainersLayout: true,
                scrollingTo: { offset: 200 },
                scrollLength: 400,
            },
        );
        ctx.state.refScroller.current = {
            scrollTo: ({ y }: { y: number }) => {
                if (y === 200) {
                    ctx.state.scrollingTo = { offset: 600 };
                    doScrollTo(ctx, { offset: 600 });
                }
            },
        } as any;

        doScrollTo(ctx, { offset: 200 });
        expect(ctx.state.scroll).toBe(600);
        ctx.state.scheduledWork.dispose();
    });

    it("stops a silent Android retry when the nudge synchronously interrupts the request", () => {
        Platform.OS = "android";
        const writes: number[] = [];
        const ctx = createMockContext(
            {},
            {
                didContainersLayout: true,
                hasScrolled: false,
                initialScroll: {
                    completion: { nativeDispatch: "sent", pendingOffset: 220 },
                    kind: "offset",
                    offset: 220,
                },
                scroll: 220,
                scrollingTo: { isInitialScroll: true, offset: 220 },
                scrollPending: 220,
            },
        );
        ctx.state.refScroller.current = {
            scrollTo: ({ y }: { y: number }) => {
                writes.push(y);
                interruptUserScroll(ctx);
            },
        } as any;

        checkFinishedScrollFallback(ctx);
        flushTimers(1);
        expect(writes).toEqual([219]);
        expect(ctx.state.scrollingTo).toBeUndefined();
        expect(ctx.state.scheduledWork.has(WorkKey.checkFinishedScrollFallback)).toBe(false);
    });

    it("jiggles silent Android initial dispatches before finishing", () => {
        Platform.OS = "android";
        const scrollToCalls: Array<{ animated: boolean; x: number; y: number }> = [];
        const ctx = createMockContext(
            {},
            {
                didContainersLayout: true,
                hasScrolled: false,
                initialScroll: {
                    completion: {
                        nativeDispatch: "sent",
                        pendingOffset: 220,
                    },
                    kind: "offset",
                } as any,
                refScroller: {
                    current: {
                        scrollTo: (params: { animated: boolean; x: number; y: number }) => scrollToCalls.push(params),
                    },
                } as any,
                scroll: 220,
                scrollingTo: {
                    animated: false,
                    index: 99,
                    isInitialScroll: true,
                    offset: 220,
                    targetOffset: 220,
                    viewOffset: 0,
                } as any,
                scrollPending: 220,
            },
        );

        checkFinishedScrollFallback(ctx);

        flushTimers(1);
        expect(scrollToCalls).toEqual([
            { animated: false, x: 0, y: 219 },
            { animated: false, x: 0, y: 220 },
        ]);
        expect(ctx.state.initialScroll?.completion).toMatchObject({
            nativeDispatch: "retried",
            pendingOffset: 220,
        });
        expect(ctx.state.scrollingTo).toBeDefined();

        flushTimers(1);
        expect(ctx.state.scrollingTo).toBeUndefined();
        expect(ctx.state.didFinishInitialScroll).toBe(true);
    });

    it("returns a silent Android retry to its target when the scroll finishes before the retry frame", () => {
        Platform.OS = "android";
        const frames: FrameRequestCallback[] = [];
        globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => {
            frames.push(callback);
            return frames.length;
        }) as typeof globalThis.requestAnimationFrame;
        const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;
        globalThis.cancelAnimationFrame = ((handle: number) => {
            frames[handle - 1] = () => {};
        }) as typeof globalThis.cancelAnimationFrame;
        const scrollToCalls: Array<{ animated: boolean; x: number; y: number }> = [];
        const ctx = createMockContext(
            {},
            {
                didContainersLayout: true,
                hasScrolled: false,
                initialScroll: {
                    completion: {
                        nativeDispatch: "sent",
                        pendingOffset: 220,
                    },
                    kind: "offset",
                } as any,
                refScroller: {
                    current: {
                        scrollTo: (params: { animated: boolean; x: number; y: number }) => scrollToCalls.push(params),
                    },
                } as any,
                scroll: 220,
                scrollingTo: {
                    animated: false,
                    index: 99,
                    isInitialScroll: true,
                    offset: 220,
                    targetOffset: 220,
                    viewOffset: 0,
                } as any,
                scrollPending: 220,
            },
        );

        try {
            checkFinishedScrollFallback(ctx);
            flushTimers(1);
            expect(scrollToCalls).toEqual([{ animated: false, x: 0, y: 219 }]);

            // Another completion check finishes the scroll while the retry frame is still pending.
            finishScrollTo(ctx);
            for (const frame of frames.splice(0)) {
                frame(0);
            }

            // The list returns to its target once, instead of staying one point away from it.
            expect(scrollToCalls).toEqual([
                { animated: false, x: 0, y: 219 },
                { animated: false, x: 0, y: 220 },
            ]);
            expect(ctx.state.scrollingTo).toBeUndefined();
        } finally {
            globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
        }
    });

    it("returns a silent Android retry to the target an adjustment moved while the nudge was pending", () => {
        Platform.OS = "android";
        const frames: FrameRequestCallback[] = [];
        globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => {
            frames.push(callback);
            return frames.length;
        }) as typeof globalThis.requestAnimationFrame;
        const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;
        globalThis.cancelAnimationFrame = ((handle: number) => {
            frames[handle - 1] = () => {};
        }) as typeof globalThis.cancelAnimationFrame;
        const scrollToCalls: Array<{ animated: boolean; x: number; y: number }> = [];
        const ctx = createMockContext(
            {},
            {
                didContainersLayout: true,
                hasScrolled: false,
                initialScroll: {
                    completion: {
                        nativeDispatch: "sent",
                        pendingOffset: 220,
                    },
                    kind: "index",
                } as any,
                positions: Object.assign([], { 99: 220 }),
                props: { data: Array.from({ length: 100 }, (_, id) => ({ id })) } as any,
                refScroller: {
                    current: {
                        scrollTo: (params: { animated: boolean; x: number; y: number }) => scrollToCalls.push(params),
                    },
                } as any,
                scroll: 220,
                scrollingTo: {
                    animated: false,
                    index: 99,
                    isInitialScroll: true,
                    offset: 220,
                    targetOffset: 220,
                    viewOffset: 0,
                } as any,
                scrollPending: 220,
            },
        );

        try {
            checkFinishedScrollFallback(ctx);
            flushTimers(1);
            expect(scrollToCalls).toEqual([{ animated: false, x: 0, y: 219 }]);

            // Rows above the target measure smaller while the nudge is pending, which moves the target up.
            setLayoutValue(ctx.state, "positions", 99, 184);
            requestAdjust(ctx, -36, "item-size");
            for (const frame of frames.splice(0)) {
                frame(0);
            }

            // The retry returns to the moved target instead of the offset recorded before the adjustment.
            expect(scrollToCalls).toEqual([
                { animated: false, x: 0, y: 219 },
                { animated: false, x: 0, y: 184 },
            ]);
        } finally {
            globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
        }
    });

    it("retries a native initial index scroll at the index's current offset", () => {
        // initialScrollIndex { index: 37, viewOffset: 40 }: item 37 was at 1618 when the scroll was issued
        Platform.OS = "ios";
        const scrollToCalls: Array<{ animated: boolean; x: number; y: number }> = [];
        const ctx = createMockContext(
            { totalSize: 10000 },
            {
                didContainersLayout: true,
                hasScrolled: true,
                initialScroll: {
                    completion: { pendingOffset: 1578 },
                    kind: "index",
                } as any,
                positions: Object.assign([], { 37: 1618 }),
                props: { data: Array.from({ length: 100 }, (_, id) => ({ id })) } as any,
                refScroller: {
                    current: {
                        scrollTo: (params: { animated: boolean; x: number; y: number }) => scrollToCalls.push(params),
                    },
                } as any,
                scroll: 1578,
                scrollingTo: {
                    animated: false,
                    index: 37,
                    isInitialScroll: true,
                    offset: 1578,
                    targetOffset: 1578,
                    viewOffset: 40,
                } as any,
                scrollPending: 1578,
            },
        );

        // Rows above item 37 measure 36 points smaller after native landed on the first target
        setLayoutValue(ctx.state, "positions", 37, 1582);
        requestAdjust(ctx, -36, "item-size");
        checkFinishedScrollFallback(ctx);
        flushTimers(1);

        expect(scrollToCalls).toEqual([{ animated: false, x: 0, y: 1542 }]);
        // The retry already lands on the adjusted target, so the queued adjustment must not shift it again
        expect(ctx.state.initialMountAdjusts).toBeUndefined();
        expect(ctx.state.initialScroll?.completion?.pendingOffset).toBe(1542);
        expect(ctx.state.scrollingTo).toBeDefined();
    });

    it("does not finish a silent iOS bootstrap dispatch before native scroll is observed", () => {
        Platform.OS = "ios";
        const scrollToCalls: Array<{ animated: boolean; x: number; y: number }> = [];
        const ctx = createMockContext(
            { footerSize: 34 },
            {
                didContainersLayout: true,
                hasScrolled: false,
                initialScroll: {
                    completion: {
                        nativeDispatch: "sent",
                        pendingOffset: 39715,
                    },
                    kind: "index",
                } as any,
                refScroller: {
                    current: {
                        getCurrentScrollOffset: () => 39681,
                        scrollTo: (params: { animated: boolean; x: number; y: number }) => scrollToCalls.push(params),
                    },
                } as any,
                scroll: 39715,
                scrollingTo: {
                    animated: false,
                    index: 99,
                    isInitialScroll: true,
                    offset: 39715,
                    targetOffset: 39715,
                    viewOffset: -34,
                    viewPosition: 1,
                } as any,
                scrollLength: 758,
                scrollPending: 39715,
                totalSize: 40439,
            },
        );

        checkFinishedScrollFallback(ctx);

        flushTimers(1);
        expect(ctx.state.scrollingTo).toBeDefined();
        expect(ctx.state.didFinishInitialScroll).not.toBe(true);
        expect(scrollToCalls).toEqual([{ animated: false, x: 0, y: 39715 }]);
    });

    it("retries an initial scroll that has observed native movement but is still short of the target", () => {
        Platform.OS = "android";
        const scrollToCalls: Array<{ animated: boolean; x: number; y: number }> = [];
        const ctx = createMockContext(
            { totalSize: 1453.3333740234375 },
            {
                didContainersLayout: true,
                hasScrolled: true,
                initialScroll: {
                    completion: {
                        nativeDispatch: "sent",
                    },
                    kind: "index",
                } as any,
                refScroller: {
                    current: {
                        scrollTo: (params: { animated: boolean; x: number; y: number }) => scrollToCalls.push(params),
                    },
                } as any,
                scroll: 840.6666870117188,
                scrollingTo: {
                    animated: false,
                    index: 1,
                    isInitialScroll: true,
                    offset: 871.2499389648438,
                    targetOffset: 871.2499389648438,
                    viewOffset: 0,
                    viewPosition: 1,
                } as any,
                scrollLength: 657.3333740234375,
                scrollPending: 840.6666870117188,
            },
        );

        checkFinishedScrollFallback(ctx);

        flushTimers(1);
        expect(ctx.state.scrollingTo).toBeDefined();
        expect(ctx.state.didFinishInitialScroll).not.toBe(true);
        expect(scrollToCalls).toEqual([{ animated: false, x: 0, y: 871.2499389648438 }]);
    });

    it("finishes immediately when the active initial target is zero and content fits the viewport", () => {
        Platform.OS = "android";
        const scrollToCalls: Array<{ animated: boolean; x: number; y: number }> = [];
        const ctx = createMockContext(
            { totalSize: 100 },
            {
                hasScrolled: false,
                initialScroll: {
                    completion: {
                        pendingOffset: 36,
                    },
                    kind: "offset",
                } as any,
                props: {
                    data: [{ id: "item-1" }],
                } as any,
                refScroller: {
                    current: {
                        scrollTo: (params: { animated: boolean; x: number; y: number }) => scrollToCalls.push(params),
                    },
                } as any,
                scrollingTo: {
                    animated: false,
                    index: 1,
                    isInitialScroll: true,
                    offset: 0,
                    targetOffset: 0,
                    viewOffset: 0,
                } as any,
                scrollLength: 614.67,
                scrollPending: 0,
            },
        );

        checkFinishedScrollFallback(ctx);

        flushTimers(1);
        expect(scrollToCalls).toEqual([]);
        expect(ctx.state.scrollingTo).toBeUndefined();
        expect(ctx.state.didFinishInitialScroll).toBe(true);
    });

    it.each(["stable", "moved", "pending", "unmeasured", "short", "stale", "adjusting"] as const)(
        "checks the measured iOS end before the next frame (%s)",
        async (scenario) => {
            Platform.OS = "ios";
            globalThis.requestAnimationFrame = () => 1;
            const ctx = createMockContext(
                { totalSize: 1000 },
                {
                    didContainersLayout: true,
                    didFinishInitialScroll: false,
                    initialMountAdjusts: scenario === "adjusting" ? [() => {}] : undefined,
                    initialScroll: { completion: { pendingOffset: 700 }, kind: "end", viewPosition: 1 },
                    pendingEndMeasurements: scenario === "pending" ? new Set(["last"]) : undefined,
                    scroll: 700,
                    scrollingTo: {
                        animated: false,
                        isInitialScroll: true,
                        kind: "end",
                        measuredInitialEnd: scenario !== "unmeasured",
                        offset: 700,
                        viewPosition: 1,
                    },
                    scrollLength: 300,
                    scrollPending: 700,
                },
            );
            onScroll(ctx, {
                nativeEvent: {
                    contentOffset: { x: 0, y: scenario === "short" ? 600 : 700 },
                    contentSize: { height: scenario === "stale" ? 1200 : 1000, width: 400 },
                    layoutMeasurement: { height: 300, width: 400 },
                },
            } as Parameters<typeof onScroll>[1]);
            expect(ctx.state.didFinishInitialScroll).toBe(false);
            // A measurement can still move the end in the scroll callback.
            if (scenario === "moved") ctx.state.totalSize = 1100;
            await Promise.resolve();
            expect(ctx.state.didFinishInitialScroll).toBe(scenario === "stable");
        },
    );

    it.each([
        [19524500, 19524501.00002, true],
        [19524510, 19524501.00002, false],
        [19524500, 19524504, false],
        [24500, 24501.00002, false],
    ] as const)("checks a rounded iOS end at native height %p against %p", (content, totalSize, landed) => {
        Platform.OS = "ios";
        const length = 661 + 1 / 3;
        const scroll = (content < 100000 ? 24500 : 19524500) - length;
        const ctx = createMockContext(
            { totalSize },
            {
                didContainersLayout: true,
                initialScroll: {
                    completion: { pendingOffset: totalSize - length },
                    kind: "end",
                    viewPosition: 1,
                },
                scroll: totalSize - length,
                scrollingTo: {
                    animated: false,
                    isInitialScroll: true,
                    kind: "end",
                    offset: totalSize - length,
                    viewPosition: 1,
                },
                scrollLength: length,
                scrollPending: totalSize - length,
            },
        );
        onScroll(ctx, {
            nativeEvent: {
                contentOffset: { x: 0, y: scroll },
                contentSize: { height: content, width: 400 },
                layoutMeasurement: { height: length, width: 400 },
            },
        } as Parameters<typeof onScroll>[1]);
        expect(ctx.state.scrollingTo === undefined).toBe(landed);
    });

    it("finishes immediately when a non-animated initial target is already aligned after layout", () => {
        Platform.OS = "android";
        const scrollToCalls: Array<{ animated: boolean; x: number; y: number }> = [];
        const ctx = createMockContext(
            {},
            {
                didContainersLayout: true,
                hasScrolled: false,
                initialScroll: {
                    completion: {
                        pendingOffset: 220,
                    },
                    kind: "offset",
                } as any,
                refScroller: {
                    current: {
                        scrollTo: (params: { animated: boolean; x: number; y: number }) => scrollToCalls.push(params),
                    },
                } as any,
                scroll: 220,
                scrollingTo: {
                    animated: false,
                    index: 99,
                    isInitialScroll: true,
                    offset: 220,
                    targetOffset: 220,
                    viewOffset: 0,
                } as any,
                scrollPending: 220,
            },
        );

        checkFinishedScrollFallback(ctx);

        flushTimers(1);
        expect(scrollToCalls).toEqual([]);
        expect(ctx.state.scrollingTo).toBeUndefined();
        expect(ctx.state.didFinishInitialScroll).toBe(true);
    });

    it("keeps zero-target initial scroll pending when data has not arrived yet", () => {
        Platform.OS = "android";
        const scrollToCalls: Array<{ animated: boolean; x: number; y: number }> = [];
        const ctx = createMockContext(
            { totalSize: 0 },
            {
                hasScrolled: false,
                initialScroll: {
                    completion: {
                        pendingOffset: 36,
                    },
                    kind: "offset",
                } as any,
                props: {
                    data: [],
                } as any,
                refScroller: {
                    current: {
                        scrollTo: (params: { animated: boolean; x: number; y: number }) => scrollToCalls.push(params),
                    },
                } as any,
                scrollingTo: {
                    animated: false,
                    index: 1,
                    isInitialScroll: true,
                    offset: 0,
                    targetOffset: 0,
                    viewOffset: 0,
                } as any,
                scrollLength: 614.67,
                scrollPending: 0,
            },
        );

        checkFinishedScrollFallback(ctx);

        flushTimers(1);
        expect(scrollToCalls).toEqual([{ animated: false, x: 0, y: 36 }]);
        expect(ctx.state.scrollingTo).toBeDefined();
        expect(ctx.state.didFinishInitialScroll).toBeUndefined();
    });
});

describe("checkFinishedScroll", () => {
    let originalPlatform: typeof Platform.OS;
    let originalCancelAnimationFrame: typeof globalThis.cancelAnimationFrame;
    let originalRequestAnimationFrame: typeof globalThis.requestAnimationFrame;
    let cancelCalls: number[];
    let pendingFrame: FrameRequestCallback | undefined;

    beforeEach(() => {
        originalPlatform = Platform.OS;
        originalCancelAnimationFrame = globalThis.cancelAnimationFrame;
        originalRequestAnimationFrame = globalThis.requestAnimationFrame;
        cancelCalls = [];
        pendingFrame = undefined;
        globalThis.cancelAnimationFrame = ((id: number) => {
            cancelCalls.push(id);
        }) as typeof globalThis.cancelAnimationFrame;
        globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => {
            pendingFrame = callback;
            return 0;
        }) as typeof globalThis.requestAnimationFrame;
    });

    afterEach(() => {
        Platform.OS = originalPlatform;
        globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
        globalThis.requestAnimationFrame = originalRequestAnimationFrame;
    });

    it("keeps an iOS instant index request active until native reaches its measured position", () => {
        Platform.OS = "ios";
        const resolve = mock(() => {});
        const ctx = createMockContext(
            { totalSize: 3000 },
            {
                didContainersLayout: true,
                hasScrolled: true,
                positions: [0, 1586.6666666666667, 2000],
                props: { data: [{ id: 0 }, { id: 1 }, { id: 2 }], estimatedItemSize: 72 } as any,
                scroll: 1586.6666666666667,
                scrollAdjustHandler: { getAdjust: () => 105.3333333333 } as any,
                scrollingTo: { animated: false, index: 1, offset: 1534, targetOffset: 1534, viewPosition: 0 },
                scrollLength: 414,
                scrollPending: 1534,
                scrollRequest: { resolve: resolve },
            },
        );
        checkFinishedScroll(ctx);
        pendingFrame?.(0);
        expect(ctx.state.scrollingTo).toBeDefined();
        expect(resolve).not.toHaveBeenCalled();

        // The cumulative adjust from earlier requests must not count as arrival either.
        ctx.state.scrollPending = 1586.6666666666667 + 105.3333333333;
        checkFinishedScroll(ctx);
        pendingFrame?.(0);
        expect(resolve).not.toHaveBeenCalled();

        ctx.state.scrollPending = 1586.6666666666667;
        checkFinishedScroll(ctx);
        pendingFrame?.(0);
        expect(resolve).toHaveBeenCalledTimes(1);
    });

    it("replaces an existing completion frame even when its handle is zero", () => {
        const ctx = createMockContext({}, { scrollingTo: { animated: true, offset: 100 } as any });

        checkFinishedScroll(ctx);
        checkFinishedScroll(ctx);

        expect(cancelCalls).toEqual([0]);
        expect(ctx.state.scheduledWork.has(WorkKey.checkFinishedScrollFrame)).toBe(true);
    });

    it("finishes when the scroll reaches the resolved end clamp target", () => {
        const ctx = createMockContext(
            { totalSize: 40731.25 },
            {
                didContainersLayout: true,
                hasScrolled: true,
                scroll: 39879.333333333336,
                scrollingTo: {
                    animated: false,
                    index: 99,
                    isInitialScroll: true,
                    offset: 39856.25,
                    targetOffset: 39879.25,
                    viewOffset: 0,
                    viewPosition: 1,
                } as any,
                scrollLength: 852,
                scrollPending: 39879.333333333336,
            },
        );

        checkFinishedScroll(ctx);
        pendingFrame?.(0);

        expect(ctx.state.scrollingTo).toBeUndefined();
        expect(ctx.state.didFinishInitialScroll).toBe(true);
    });

    it("finishes an iOS animated scroll when measurement adjust resolves to the native end clamp", () => {
        Platform.OS = "ios";
        const ctx = createMockContext(
            { totalSize: 397600 },
            {
                didContainersLayout: true,
                hasScrolled: true,
                scroll: 396899,
                scrollAdjustHandler: {
                    getAdjust: () => -3400,
                    requestAdjust: () => {},
                    setMounted: () => {},
                },
                scrollingTo: {
                    animated: true,
                    index: 999,
                    offset: 400599,
                    targetOffset: 400299,
                    viewOffset: 0,
                    viewPosition: 1,
                } as any,
                scrollLength: 701,
                scrollPending: 396899,
            },
        );

        checkFinishedScroll(ctx);
        pendingFrame?.(0);

        expect(ctx.state.scrollingTo).toBeUndefined();
    });

    it("does not use measurement adjust to finish animated scrolls on platforms where adjust breaks scroll", () => {
        Platform.OS = "android";
        const ctx = createMockContext(
            { totalSize: 397600 },
            {
                didContainersLayout: true,
                hasScrolled: true,
                scroll: 396899,
                scrollAdjustHandler: {
                    getAdjust: () => -3400,
                    requestAdjust: () => {},
                    setMounted: () => {},
                },
                scrollingTo: {
                    animated: true,
                    index: 999,
                    offset: 400599,
                    targetOffset: 400299,
                    viewOffset: 0,
                    viewPosition: 1,
                } as any,
                scrollLength: 701,
                scrollPending: 396899,
            },
        );

        checkFinishedScroll(ctx);
        pendingFrame?.(0);

        expect(ctx.state.scrollingTo).toBeDefined();
    });

    it("does not finish a non-zero initial target without observed movement", () => {
        const ctx = createMockContext(
            { totalSize: 40731.25 },
            {
                didContainersLayout: true,
                hasScrolled: false,
                scroll: 39879.333333333336,
                scrollingTo: {
                    animated: false,
                    index: 99,
                    isInitialScroll: true,
                    offset: 39856.25,
                    targetOffset: 39879.25,
                    viewOffset: 0,
                    viewPosition: 1,
                } as any,
                scrollLength: 852,
                scrollPending: 39879.333333333336,
            },
        );

        checkFinishedScroll(ctx);
        pendingFrame?.(0);

        expect(ctx.state.scrollingTo).toBeDefined();
        expect(ctx.state.didFinishInitialScroll).not.toBe(true);
    });
});
