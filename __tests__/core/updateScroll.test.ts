import { calculateItemsInView } from "@/core/calculateItemsInView";
import { WorkKey } from "@/core/ScheduledWork";
import { Signal } from "@/state/Signal";
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import "../setup"; // Import global test setup

import * as doMaintainScrollAtEndModule from "@/core/doMaintainScrollAtEnd";
import { onScroll } from "@/core/onScroll";
import { updateScroll } from "@/core/updateScroll";
import * as flushSyncModule from "@/platform/flushSync";
import { Platform } from "@/platform/Platform";
import type { StateContext } from "@/state/state";
import { peek$ } from "@/state/state";
import { checkAtBottom } from "@/utils/checkAtBottom";
import { createImperativeHandle } from "@/utils/createImperativeHandle";
import * as getScrollVelocityModule from "@/utils/getScrollVelocity";
import * as requestAdjustModule from "@/utils/requestAdjust";
import { createMockContext } from "../__mocks__/createMockContext";
import { installFakeClock } from "../helpers/webScrollHarness";

describe("updateScroll end state after content growth", () => {
    for (const os of ["ios", "android", "web"] as const) {
        it(`refreshes isAtEnd for fractional settling offsets on ${os}`, () => {
            const originalPlatform = Platform.OS;
            Platform.OS = os;
            const calculateItems = mock(() => {});
            const ctx = createMockContext(
                { totalSize: 1000 },
                {
                    props: { data: ["a"], maintainScrollAtEnd: true, maintainScrollAtEndThreshold: 0 },
                    queuedInitialLayout: true,
                    scroll: 700,
                    scrollLength: 300,
                    triggerCalculateItemsInView: calculateItems,
                },
            );
            const handle = createImperativeHandle(ctx);
            const sendScroll = (offset: number) =>
                onScroll(ctx, {
                    nativeEvent: {
                        contentOffset: { x: 0, y: offset },
                        contentSize: { height: 1065.625, width: 300 },
                        layoutMeasurement: { height: 300, width: 300 },
                    },
                } as any);
            try {
                checkAtBottom(ctx);
                expect(handle.getState().isAtEnd).toBe(true);
                ctx.state.props.data = ["a", "b"];
                ctx.values.set("totalSize", 1065.625);
                // The follow approaches the new end, then settles by less than two pixels.
                sendScroll(764.125);
                expect(handle.getState().distanceFromEnd).toBe(1.5);
                expect(handle.getState().isAtEnd).toBe(false);
                calculateItems.mockClear();
                const onAtEnd = mock(() => {});
                handle.getState().listen("isAtEnd", onAtEnd);
                for (const gap of [0, 1]) {
                    sendScroll(765.625 - gap);
                    expect(handle.getState().distanceFromEnd).toBe(gap);
                    expect(handle.getState().isAtEnd).toBe(true);
                }
                expect(calculateItems).toHaveBeenCalledTimes(2);
                sendScroll(765.625 - 1.25);
                expect(handle.getState().isAtEnd).toBe(false);
                expect(onAtEnd.mock.calls).toEqual([[true], [false]]);
            } finally {
                ctx.state.scheduledWork.dispose();
                Platform.OS = originalPlatform;
            }
        });
    }
});

describe("updateScroll large user jumps", () => {
    let mockCtx: StateContext;
    let flushSyncSpy: ReturnType<typeof spyOn>;
    let originalRequestAnimationFrame: typeof globalThis.requestAnimationFrame;
    let rafCallbacks: Array<(time: number) => void>;

    beforeEach(() => {
        Platform.OS = "ios";
        mockCtx = createMockContext({}, { scroll: 0, scrollLength: 100, triggerCalculateItemsInView: () => {} });
        flushSyncSpy = spyOn(flushSyncModule, "flushSync").mockImplementation((fn: () => void) => {
            fn();
        });
        originalRequestAnimationFrame = globalThis.requestAnimationFrame;
        rafCallbacks = [];
        globalThis.requestAnimationFrame = (callback: (time: number) => void) => {
            rafCallbacks.push(callback);
            return rafCallbacks.length;
        };
    });

    afterEach(() => {
        mockCtx.state.scheduledWork.dispose();
        globalThis.requestAnimationFrame = originalRequestAnimationFrame;
        flushSyncSpy.mockRestore();
    });

    it("uses flushSync for large user scroll jumps", () => {
        Platform.OS = "web";

        updateScroll(mockCtx, 150);

        expect(flushSyncSpy).toHaveBeenCalledTimes(1);
    });

    it("keeps the forward buffer and velocity through a two-viewport native fling", () => {
        const state = mockCtx.state;
        state.synchronousScrollActive = true;
        state.scrollHistory = [{ scroll: 0, time: Date.now() - 16 }];
        const calculate = spyOn(state, "triggerCalculateItemsInView");

        updateScroll(mockCtx, 200);

        expect(flushSyncSpy).not.toHaveBeenCalled();
        expect(calculate.mock.calls[0]?.[0]?.drawDistanceMode).toBeUndefined();
        expect(state.scrollHistory.length).toBeGreaterThan(0);
        expect(state.userScrollAnchorReset).toBeUndefined();
        calculate.mockRestore();
    });

    it("resets MVCP anchoring state for large user scroll jumps on every platform", () => {
        Platform.OS = "ios";
        const cancelCalls: number[] = [];
        const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;
        globalThis.cancelAnimationFrame = (id: number) => {
            cancelCalls.push(id);
        };
        try {
            mockCtx.state.mvcpAnchorLock = {
                expiresAt: Date.now() + 500,
                id: "item_0",
                position: 0,
                quietPasses: 0,
            };
            mockCtx.state.scheduledWork.frame(() => {}, WorkKey.mvcpRecalculate);
            mockCtx.state.pendingNativeMVCPAdjust = {
                amount: -500,
                furthestProgressTowardAmount: 0,
                manualApplied: 0,
                startScroll: 0,
            };

            updateScroll(mockCtx, 250);

            expect(mockCtx.state.mvcpAnchorLock).toBeUndefined();
            expect(mockCtx.state.pendingNativeMVCPAdjust).toBeUndefined();
            expect(mockCtx.state.userScrollAnchorReset?.keys).toEqual(new Set());
            expect(mockCtx.state.scheduledWork.has(WorkKey.mvcpRecalculate)).toBe(false);
            expect(cancelCalls).toEqual([1]);
        } finally {
            globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
        }
    });

    it("does not reset MVCP anchoring state for large programmatic scroll jumps", () => {
        Platform.OS = "ios";
        const triggerCalculateItemsInViewSpy = spyOn(mockCtx.state, "triggerCalculateItemsInView").mockImplementation(
            () => undefined,
        );
        const anchorLock = {
            expiresAt: Date.now() + 500,
            id: "item_0",
            position: 0,
            quietPasses: 0,
        };
        mockCtx.state.mvcpAnchorLock = anchorLock;
        mockCtx.state.scheduledWork.frame(() => {}, WorkKey.mvcpRecalculate);
        mockCtx.state.pendingNativeMVCPAdjust = {
            amount: 500,
            furthestProgressTowardAmount: 0,
            manualApplied: 0,
            startScroll: 0,
        };
        mockCtx.state.scrollingTo = { offset: 250 } as any;

        updateScroll(mockCtx, 250);

        expect(flushSyncSpy).not.toHaveBeenCalled();
        expect(triggerCalculateItemsInViewSpy).toHaveBeenCalledWith({ doMVCP: true, scrollVelocity: 0 });
        expect(mockCtx.state.mvcpAnchorLock).toBe(anchorLock);
        expect(mockCtx.state.pendingNativeMVCPAdjust).toBeDefined();
        expect(mockCtx.state.userScrollAnchorReset).toBeUndefined();
        expect(mockCtx.state.scheduledWork.has(WorkKey.mvcpRecalculate)).toBe(true);
        triggerCalculateItemsInViewSpy.mockRestore();
    });

    it("skips flushSync for small web deltas", () => {
        Platform.OS = "web";

        updateScroll(mockCtx, 50);

        expect(flushSyncSpy).not.toHaveBeenCalled();
    });

    it("cancels end maintenance when observed web scrolling moves away from the end", () => {
        Platform.OS = "web";
        mockCtx = createMockContext(
            { [Signal.alignItemsAtEndPadding]: 400, readyToRender: true, totalSize: 700 },
            {
                isWithinMaintainScrollAtEndThreshold: true,
                maintainingScrollAtEnd: "animated",
                pendingMaintainScrollAtEnd: true,
                props: { alignItemsAtEndPaddingEnabled: true, data: [{}] },
                queuedInitialLayout: true,
                scroll: 100,
                scrollLastCalculate: 100,
                scrollLength: 840,
                triggerCalculateItemsInView: () => {},
            },
        );
        const animationRequestAdjust = spyOn(mockCtx.state.scrollAdjustHandler, "requestAdjust");

        updateScroll(mockCtx, 120, undefined, { fromNativeScrollEvent: true });

        expect(mockCtx.state.maintainingScrollAtEnd).toBe("animated");
        expect(mockCtx.state.pendingMaintainScrollAtEnd).toBe(true);

        updateScroll(mockCtx, 100, undefined, { fromNativeScrollEvent: true });

        expect(mockCtx.state.maintainingScrollAtEnd).toBeUndefined();
        expect(mockCtx.state.pendingMaintainScrollAtEnd).toBe(false);
        expect(peek$(mockCtx, Signal.alignItemsAtEndPadding)).toBe(140);
        expect(mockCtx.state.scroll).toBe(0);
        expect(animationRequestAdjust).toHaveBeenCalledWith(-100);
    });

    it("updates adaptive render from the current scroll sample", () => {
        const originalDateNow = Date.now;
        const changes: Array<[string, string]> = [];
        const now = 1000;
        Date.now = () => now;

        try {
            mockCtx = createMockContext(
                {
                    adaptiveRender: "normal",
                    readyToRender: true,
                },
                {
                    props: {
                        adaptiveRender: {
                            enterVelocity: 1,
                            onChange: (mode, reason) => changes.push([mode, reason]),
                        },
                    },
                    scroll: 0,
                    scrollHistory: [{ scroll: 0, time: 900 }],
                    scrollLength: 1000,
                    triggerCalculateItemsInView: () => {},
                },
            );

            updateScroll(mockCtx, 200);

            expect(peek$(mockCtx, "adaptiveRender")).toBe("light");
            expect(changes).toEqual([["light", "scroll"]]);
        } finally {
            mockCtx.state.scheduledWork.dispose();
            Date.now = originalDateNow;
        }
    });

    it("enters adaptive light mode for large user scroll jumps even without velocity", () => {
        const changes: Array<[string, string]> = [];
        const triggerCalculateItemsInViewSpy = spyOn(mockCtx.state, "triggerCalculateItemsInView").mockImplementation(
            () => undefined,
        );
        mockCtx.values.set("adaptiveRender", "normal");
        mockCtx.values.set("readyToRender", true);
        mockCtx.state.props.adaptiveRender = {
            enterVelocity: 10_000,
            onChange: (mode, reason) => changes.push([mode, reason]),
        };
        mockCtx.state.scrollHistory = [];

        updateScroll(mockCtx, 250);

        expect(peek$(mockCtx, "adaptiveRender")).toBe("light");
        expect(changes).toEqual([["light", "scroll"]]);
        expect(flushSyncSpy).toHaveBeenCalledTimes(1);
        expect(triggerCalculateItemsInViewSpy).toHaveBeenCalledWith({
            doMVCP: false,
            drawDistanceMode: "visible-first",
            scrollVelocity: 0,
        });
        triggerCalculateItemsInViewSpy.mockRestore();
    });

    it("uses visible-first drawDistance for large user scroll jumps and prewarms the full range", () => {
        const clock = installFakeClock();
        const triggerCalculateItemsInViewSpy = spyOn(mockCtx.state, "triggerCalculateItemsInView").mockImplementation(
            () => undefined,
        );
        mockCtx.values.set("readyToRender", true);
        mockCtx.state.props.drawDistance = 1_000;

        updateScroll(mockCtx, 250);

        expect(triggerCalculateItemsInViewSpy.mock.calls[0]).toEqual([
            {
                doMVCP: false,
                drawDistanceMode: "visible-first",
                scrollVelocity: 0,
            },
        ]);
        expect(mockCtx.state.scheduledWork.has(WorkKey.fullDrawDistancePrewarm)).toBe(true);

        clock.advance(100);
        clock.restore();

        expect(triggerCalculateItemsInViewSpy.mock.calls[1]).toEqual([]);
        expect(mockCtx.state.scheduledWork.has(WorkKey.fullDrawDistancePrewarm)).toBe(false);
        triggerCalculateItemsInViewSpy.mockRestore();
    });

    it("excludes distant synchronous jumps from the next velocity projection", () => {
        const state = mockCtx.state;
        state.synchronousScrollActive = true;
        state.scrollHistory = [{ scroll: 0, time: Date.now() - 16 }];
        updateScroll(mockCtx, 250);
        expect(state.scrollHistory).toHaveLength(0);
        updateScroll(mockCtx, 260);
        expect(state.scrollHistory.map(({ scroll }) => scroll)).toEqual([260]);
    });

    it("dedupes full drawDistance prewarm passes across repeated large user scroll jumps", () => {
        const clock = installFakeClock();
        const triggerCalculateItemsInViewSpy = spyOn(mockCtx.state, "triggerCalculateItemsInView").mockImplementation(
            () => undefined,
        );
        mockCtx.values.set("readyToRender", true);
        mockCtx.state.props.drawDistance = 1_000;

        updateScroll(mockCtx, 250);
        updateScroll(mockCtx, 500);

        expect(triggerCalculateItemsInViewSpy).toHaveBeenCalledTimes(2);
        expect(triggerCalculateItemsInViewSpy.mock.calls).toEqual([
            [
                expect.objectContaining({
                    doMVCP: false,
                    drawDistanceMode: "visible-first",
                }),
            ],
            [
                expect.objectContaining({
                    doMVCP: false,
                    drawDistanceMode: "visible-first",
                }),
            ],
        ]);
        expect(mockCtx.state.scheduledWork.has(WorkKey.fullDrawDistancePrewarm)).toBe(true);
        clock.advance(100);
        clock.restore();

        expect(triggerCalculateItemsInViewSpy).toHaveBeenCalledTimes(3);
        triggerCalculateItemsInViewSpy.mockRestore();
    });

    it("does not force adaptive light mode for large programmatic scroll jumps", () => {
        const changes: string[] = [];
        const triggerCalculateItemsInViewSpy = spyOn(mockCtx.state, "triggerCalculateItemsInView").mockImplementation(
            () => undefined,
        );
        mockCtx.values.set("adaptiveRender", "normal");
        mockCtx.values.set("readyToRender", true);
        mockCtx.state.props.adaptiveRender = {
            enterVelocity: 10_000,
            onChange: (mode) => changes.push(mode),
        };
        mockCtx.state.scrollingTo = { offset: 250 } as any;
        mockCtx.state.scrollHistory = [];

        updateScroll(mockCtx, 250);

        expect(peek$(mockCtx, "adaptiveRender")).toBe("normal");
        expect(changes).toEqual([]);
        expect(flushSyncSpy).not.toHaveBeenCalled();
        expect(triggerCalculateItemsInViewSpy).toHaveBeenCalledWith({ doMVCP: true, scrollVelocity: 0 });
        triggerCalculateItemsInViewSpy.mockRestore();
    });

    it("uses flushSync for large non-web user scroll jumps", () => {
        Platform.OS = "ios";

        updateScroll(mockCtx, 250);

        expect(flushSyncSpy).toHaveBeenCalledTimes(1);
    });
});

describe("updateScroll mvcp active mode", () => {
    let mockCtx: StateContext;
    let doMaintainScrollAtEndSpy: ReturnType<typeof spyOn>;

    beforeEach(() => {
        Platform.OS = "ios";
        mockCtx = createMockContext({}, { scroll: 100, scrollLastCalculate: 100, scrollLength: 100 });
        doMaintainScrollAtEndSpy = spyOn(doMaintainScrollAtEndModule, "doMaintainScrollAtEnd").mockImplementation(
            () => false,
        );
    });

    afterEach(() => {
        doMaintainScrollAtEndSpy.mockRestore();
    });

    it("forces recalculation while an mvcp anchor lock is active", () => {
        const triggerCalculateItemsInViewSpy = spyOn(mockCtx.state, "triggerCalculateItemsInView").mockImplementation(
            () => undefined,
        );
        mockCtx.state.mvcpAnchorLock = {
            expiresAt: Date.now() + 500,
            id: "item-1",
            position: 100,
            quietPasses: 0,
        };

        updateScroll(mockCtx, 101);

        expect(triggerCalculateItemsInViewSpy).toHaveBeenCalledTimes(1);
        expect(triggerCalculateItemsInViewSpy).toHaveBeenCalledWith({ doMVCP: false, scrollVelocity: 0 });
        expect(doMaintainScrollAtEndSpy).not.toHaveBeenCalled();
        triggerCalculateItemsInViewSpy.mockRestore();
    });

    it("expires stale mvcp anchor locks before deciding active mode", () => {
        const triggerCalculateItemsInViewSpy = spyOn(mockCtx.state, "triggerCalculateItemsInView").mockImplementation(
            () => undefined,
        );
        mockCtx.state.mvcpAnchorLock = {
            expiresAt: Date.now() - 1,
            id: "item-1",
            position: 100,
            quietPasses: 0,
        };

        updateScroll(mockCtx, 100);

        expect(mockCtx.state.mvcpAnchorLock).toBeUndefined();
        expect(triggerCalculateItemsInViewSpy).not.toHaveBeenCalled();
        expect(doMaintainScrollAtEndSpy).not.toHaveBeenCalled();
        triggerCalculateItemsInViewSpy.mockRestore();
    });

    it("applies only the remaining native mvcp remainder after partial end shrink scroll", () => {
        const requestAdjustSpy = spyOn(requestAdjustModule, "requestAdjust");
        mockCtx.state.dataChangeNeedsScrollUpdate = true;
        mockCtx.state.pendingNativeMVCPAdjust = {
            amount: -300,
            furthestProgressTowardAmount: 0,
            manualApplied: 0,
            startScroll: 420,
        };
        mockCtx.values.set("totalSize", 300);

        updateScroll(mockCtx, 200);

        expect(requestAdjustSpy).toHaveBeenCalledWith(mockCtx, -80, "data");
        expect(mockCtx.state.pendingNativeMVCPAdjust).toBeUndefined();
        expect(doMaintainScrollAtEndSpy).not.toHaveBeenCalled();
        requestAdjustSpy.mockRestore();
    });

    it("abandons a queued native mvcp remainder when scroll events move in the wrong direction", () => {
        const requestAdjustSpy = spyOn(requestAdjustModule, "requestAdjust");
        mockCtx.state.dataChangeNeedsScrollUpdate = true;
        mockCtx.state.pendingNativeMVCPAdjust = {
            amount: -300,
            furthestProgressTowardAmount: 0,
            manualApplied: 0,
            startScroll: 420,
        };
        mockCtx.values.set("totalSize", 300);

        updateScroll(mockCtx, 430);

        expect(requestAdjustSpy).not.toHaveBeenCalled();
        expect(mockCtx.state.pendingNativeMVCPAdjust).toBeUndefined();
        expect(doMaintainScrollAtEndSpy).not.toHaveBeenCalled();
        requestAdjustSpy.mockRestore();
    });

    it("keeps the queued native mvcp remainder across intermediate clamp frames", () => {
        const requestAdjustSpy = spyOn(requestAdjustModule, "requestAdjust");
        mockCtx.state.dataChangeNeedsScrollUpdate = true;
        mockCtx.state.pendingNativeMVCPAdjust = {
            amount: -300,
            furthestProgressTowardAmount: 0,
            manualApplied: 0,
            startScroll: 420,
        };
        mockCtx.values.set("totalSize", 220);

        updateScroll(mockCtx, 300);

        expect(requestAdjustSpy).not.toHaveBeenCalled();
        expect(mockCtx.state.pendingNativeMVCPAdjust).toEqual(
            expect.objectContaining({
                amount: -300,
                furthestProgressTowardAmount: 120,
                manualApplied: 0,
                startScroll: 420,
            }),
        );
        expect(doMaintainScrollAtEndSpy).not.toHaveBeenCalled();
        requestAdjustSpy.mockRestore();
    });

    it("drops the queued native mvcp remainder when native already consumed the full delta", () => {
        const requestAdjustSpy = spyOn(requestAdjustModule, "requestAdjust");
        mockCtx.state.dataChangeNeedsScrollUpdate = true;
        mockCtx.state.pendingNativeMVCPAdjust = {
            amount: -300,
            furthestProgressTowardAmount: 0,
            manualApplied: 0,
            startScroll: 420,
        };
        mockCtx.values.set("totalSize", 220);

        updateScroll(mockCtx, 120);

        expect(requestAdjustSpy).not.toHaveBeenCalled();
        expect(mockCtx.state.pendingNativeMVCPAdjust).toBeUndefined();
        expect(doMaintainScrollAtEndSpy).not.toHaveBeenCalled();
        requestAdjustSpy.mockRestore();
    });

    it("waits at the predicted target until native moves beyond the manual pre-adjust", () => {
        const requestAdjustSpy = spyOn(requestAdjustModule, "requestAdjust");
        mockCtx.state.dataChangeNeedsScrollUpdate = true;
        mockCtx.state.pendingNativeMVCPAdjust = {
            amount: -300,
            furthestProgressTowardAmount: 0,
            manualApplied: -80,
            startScroll: 420,
        };
        mockCtx.values.set("totalSize", 220);

        updateScroll(mockCtx, 340);

        expect(requestAdjustSpy).not.toHaveBeenCalled();
        expect(mockCtx.state.pendingNativeMVCPAdjust).toEqual(
            expect.objectContaining({
                amount: -300,
                furthestProgressTowardAmount: 0,
                manualApplied: -80,
                startScroll: 420,
            }),
        );
        expect(doMaintainScrollAtEndSpy).not.toHaveBeenCalled();
        requestAdjustSpy.mockRestore();
    });

    it("applies only the remaining remainder after a predicted pre-adjust and partial native clamp", () => {
        const requestAdjustSpy = spyOn(requestAdjustModule, "requestAdjust");
        mockCtx.state.dataChangeNeedsScrollUpdate = true;
        mockCtx.state.pendingNativeMVCPAdjust = {
            amount: -300,
            furthestProgressTowardAmount: 0,
            manualApplied: -80,
            startScroll: 420,
        };
        mockCtx.values.set("totalSize", 300);

        updateScroll(mockCtx, 200);

        expect(requestAdjustSpy).toHaveBeenCalledWith(mockCtx, -80, "data");
        expect(mockCtx.state.pendingNativeMVCPAdjust).toBeUndefined();
        expect(doMaintainScrollAtEndSpy).not.toHaveBeenCalled();
        requestAdjustSpy.mockRestore();
    });

    it("requests a positive correction when native over-consumes after a predicted pre-adjust", () => {
        const requestAdjustSpy = spyOn(requestAdjustModule, "requestAdjust");
        mockCtx.state.dataChangeNeedsScrollUpdate = true;
        mockCtx.state.pendingNativeMVCPAdjust = {
            amount: -300,
            furthestProgressTowardAmount: 0,
            manualApplied: -80,
            startScroll: 420,
        };
        mockCtx.values.set("totalSize", 200);

        updateScroll(mockCtx, 100);

        expect(requestAdjustSpy).toHaveBeenCalledWith(mockCtx, 20, "data");
        expect(mockCtx.state.pendingNativeMVCPAdjust).toBeUndefined();
        expect(doMaintainScrollAtEndSpy).not.toHaveBeenCalled();
        requestAdjustSpy.mockRestore();
    });

    it("drops the queued native mvcp remainder when native reverses away after approaching the clamp", () => {
        const requestAdjustSpy = spyOn(requestAdjustModule, "requestAdjust");
        mockCtx.state.dataChangeNeedsScrollUpdate = true;
        mockCtx.state.pendingNativeMVCPAdjust = {
            amount: -300,
            furthestProgressTowardAmount: 120,
            manualApplied: 0,
            startScroll: 420,
        };
        mockCtx.values.set("totalSize", 220);

        updateScroll(mockCtx, 340);

        expect(requestAdjustSpy).not.toHaveBeenCalled();
        expect(mockCtx.state.pendingNativeMVCPAdjust).toBeUndefined();
        expect(doMaintainScrollAtEndSpy).not.toHaveBeenCalled();
        requestAdjustSpy.mockRestore();
    });

    it("hands off to maintainScrollAtEnd after a pending native mvcp settle on data change", () => {
        mockCtx = createMockContext(
            { totalSize: 180 },
            {
                didContainersLayout: true,
                isWithinMaintainScrollAtEndThreshold: true,
                pendingNativeMVCPAdjust: {
                    amount: -20,
                    furthestProgressTowardAmount: 0,
                    manualApplied: 0,
                    startScroll: 100,
                },
                props: {
                    maintainScrollAtEnd: { animated: true, on: { dataChange: true } },
                },
                queuedInitialLayout: true,
                refScroller: {
                    current: {
                        scrollToEnd: () => undefined,
                    } as any,
                },
                scroll: 100,
                scrollLastCalculate: 100,
                scrollLength: 100,
            },
        );
        doMaintainScrollAtEndSpy.mockRestore();
        doMaintainScrollAtEndSpy = spyOn(doMaintainScrollAtEndModule, "doMaintainScrollAtEnd").mockImplementation(
            () => true,
        );

        updateScroll(mockCtx, 80);

        expect(mockCtx.state.pendingNativeMVCPAdjust).toBeUndefined();
        expect(doMaintainScrollAtEndSpy).toHaveBeenCalledWith(mockCtx);
    });

    it("settles once native consumes the queued remainder even before reaching the computed clamp", () => {
        const requestAdjustSpy = spyOn(requestAdjustModule, "requestAdjust");
        mockCtx = createMockContext(
            { totalSize: 1589 },
            {
                didContainersLayout: true,
                isWithinMaintainScrollAtEndThreshold: true,
                pendingMaintainScrollAtEnd: true,
                pendingNativeMVCPAdjust: {
                    amount: -92.25,
                    furthestProgressTowardAmount: 0,
                    manualApplied: -37.91664632161462,
                    startScroll: 984.6666666666666,
                },
                props: {
                    maintainScrollAtEnd: { animated: true, on: { dataChange: true } },
                },
                queuedInitialLayout: true,
                refScroller: {
                    current: {
                        scrollToEnd: () => undefined,
                    } as any,
                },
                scroll: 946.750020345052,
                scrollLastCalculate: 946.750020345052,
                scrollLength: 658.6666870117188,
            },
        );
        doMaintainScrollAtEndSpy.mockRestore();
        doMaintainScrollAtEndSpy = spyOn(doMaintainScrollAtEndModule, "doMaintainScrollAtEnd").mockImplementation(
            () => true,
        );

        updateScroll(mockCtx, 892.3333333333334);

        expect(requestAdjustSpy).not.toHaveBeenCalled();
        expect(mockCtx.state.pendingNativeMVCPAdjust).toBeUndefined();
        expect(mockCtx.state.pendingMaintainScrollAtEnd).toBe(false);
        expect(doMaintainScrollAtEndSpy).toHaveBeenCalledWith(mockCtx);
        requestAdjustSpy.mockRestore();
    });

    it("hands off to maintainScrollAtEnd when native stops short but remains inside the end threshold", () => {
        const requestAdjustSpy = spyOn(requestAdjustModule, "requestAdjust");
        mockCtx = createMockContext(
            { totalSize: 2410.5 },
            {
                didContainersLayout: true,
                isWithinMaintainScrollAtEndThreshold: true,
                pendingMaintainScrollAtEnd: true,
                pendingNativeMVCPAdjust: {
                    amount: -100,
                    furthestProgressTowardAmount: 0,
                    manualApplied: -38.16664632161451,
                    startScroll: 1813.6666666666667,
                },
                props: {
                    maintainScrollAtEnd: { animated: true, on: { dataChange: true } },
                },
                queuedInitialLayout: true,
                refScroller: {
                    current: {
                        scrollToEnd: () => undefined,
                    } as any,
                },
                scroll: 1775.5000203450522,
                scrollLastCalculate: 1775.5000203450522,
                scrollLength: 658.6666870117188,
            },
        );
        doMaintainScrollAtEndSpy.mockRestore();
        doMaintainScrollAtEndSpy = spyOn(doMaintainScrollAtEndModule, "doMaintainScrollAtEnd").mockImplementation(
            () => true,
        );

        updateScroll(mockCtx, 1714);

        expect(requestAdjustSpy).toHaveBeenCalledWith(mockCtx, -0.33333333333325754, "data");
        expect(mockCtx.state.pendingNativeMVCPAdjust).toBeUndefined();
        expect(mockCtx.state.pendingMaintainScrollAtEnd).toBe(false);
        expect(doMaintainScrollAtEndSpy).toHaveBeenCalledWith(mockCtx);
        requestAdjustSpy.mockRestore();
    });

    it("hands off to maintainScrollAtEnd after a pending native mvcp settle that was originally queued by layout/item triggers", () => {
        mockCtx = createMockContext(
            { totalSize: 180 },
            {
                didContainersLayout: true,
                isWithinMaintainScrollAtEndThreshold: true,
                pendingMaintainScrollAtEnd: true,
                pendingNativeMVCPAdjust: {
                    amount: -20,
                    furthestProgressTowardAmount: 0,
                    manualApplied: 0,
                    startScroll: 100,
                },
                props: {
                    maintainScrollAtEnd: { animated: true, on: { layout: true } },
                },
                queuedInitialLayout: true,
                refScroller: {
                    current: {
                        scrollToEnd: () => undefined,
                    } as any,
                },
                scroll: 100,
                scrollLastCalculate: 100,
                scrollLength: 100,
            },
        );
        doMaintainScrollAtEndSpy.mockRestore();
        doMaintainScrollAtEndSpy = spyOn(doMaintainScrollAtEndModule, "doMaintainScrollAtEnd").mockImplementation(
            () => true,
        );

        updateScroll(mockCtx, 80);

        expect(mockCtx.state.pendingNativeMVCPAdjust).toBeUndefined();
        expect(mockCtx.state.pendingMaintainScrollAtEnd).toBe(false);
        expect(doMaintainScrollAtEndSpy).toHaveBeenCalledWith(mockCtx);
    });
});

describe("updateScroll user scroll ownership", () => {
    const originalPlatform = Platform.OS;

    afterEach(() => {
        Platform.OS = originalPlatform;
    });

    function createUserScrollContext(isFollowingEnd = false) {
        const onUserScroll = mock(() => {});
        const ctx = createMockContext(
            { isFollowingEnd },
            { props: { onUserScroll }, scroll: 500, scrollLength: 100, triggerCalculateItemsInView: () => {} },
        );
        return { ctx, onUserScroll };
    }

    it.each(["ios", "android"] as const)("releases native following after an unowned scroll away on %s", (platform) => {
        Platform.OS = platform;
        const ctx = createMockContext(
            { isFollowingEnd: true, totalSize: 1000 },
            {
                didContainersLayout: true,
                didFinishInitialScroll: true,
                props: { data: [{}], maintainScrollAtEnd: true },
                queuedInitialLayout: true,
                scroll: 800,
                scrollLength: 200,
                triggerCalculateItemsInView: () => {},
            },
        );

        updateScroll(ctx, 0, true, { fromNativeScrollEvent: true });

        expect(peek$(ctx, "isFollowingEnd")).toBe(false);
        expect(peek$(ctx, "isWithinMaintainScrollAtEndThreshold")).toBe(false);
        expect(doMaintainScrollAtEndModule.doMaintainScrollAtEnd(ctx)).toBe(false);
        ctx.state.scheduledWork.dispose();
    });

    it.each(["isDragging", "isMomentumScrolling", "endFollowRearm"] as const)(
        "leaves native gesture ownership with %s",
        (owner) => {
            Platform.OS = "ios";
            const ctx = createMockContext(
                { isFollowingEnd: true, totalSize: 1000 },
                {
                    isDragging: owner === "isDragging",
                    isMomentumScrolling: owner === "isMomentumScrolling",
                    scroll: 800,
                    scrollLength: 200,
                    triggerCalculateItemsInView: () => {},
                    userScrollContentSize: owner === "isDragging" ? undefined : 1000,
                },
            );
            if (owner === "endFollowRearm") {
                ctx.state.scheduledWork.timeout(() => {}, 1000, WorkKey.endFollowRearm);
            }
            updateScroll(ctx, 600, true, { fromNativeScrollEvent: true });
            expect(peek$(ctx, "isFollowingEnd")).toBe(true);
            ctx.state.scheduledWork.dispose();
        },
    );

    it.each(["ios", "android"] as const)("releases following during baseline-free momentum on %s", (platform) => {
        Platform.OS = platform;
        const ctx = createMockContext(
            { isFollowingEnd: true, totalSize: 1000 },
            {
                isMomentumScrolling: true,
                scroll: 690,
                scrollLength: 300,
                triggerCalculateItemsInView: () => {},
            },
        );
        try {
            updateScroll(ctx, 400, true, { fromNativeScrollEvent: true });

            expect(peek$(ctx, "isFollowingEnd")).toBe(false);
            expect(peek$(ctx, "isWithinMaintainScrollAtEndThreshold")).toBe(false);
            expect(ctx.state.endFollowInterrupted).toBe(true);
            expect(ctx.state.isMomentumScrolling).toBe(true);
        } finally {
            ctx.state.scheduledWork.dispose();
        }
    });

    it.each(["geometry", "adjustment", "mvcp", "request", "active maintenance", "pending maintenance"] as const)(
        "preserves following during baseline-free momentum with %s ownership",
        (owner) => {
            Platform.OS = "ios";
            const ctx = createMockContext(
                { isFollowingEnd: true, totalSize: 1000 },
                {
                    isMomentumScrolling: true,
                    scroll: 690,
                    scrollLength: 300,
                    triggerCalculateItemsInView: () => {},
                },
            );
            if (owner === "adjustment") ctx.state.lastScrollAdjustForHistory = 10;
            if (owner === "mvcp") {
                ctx.state.pendingNativeMVCPAdjust = {
                    amount: -300,
                    furthestProgressTowardAmount: 0,
                    manualApplied: 0,
                    startScroll: 690,
                };
            }
            if (owner === "request") {
                ctx.state.scrollingTo = { offset: 400 } as any;
                ctx.state.scrollRequest = { resolve: mock(() => {}) };
            }
            if (owner === "active maintenance") ctx.state.maintainingScrollAtEnd = "animated";
            if (owner === "pending maintenance") ctx.state.pendingMaintainScrollAtEnd = true;
            const request = ctx.state.scrollingTo;
            const resolve = ctx.state.scrollRequest?.resolve;
            try {
                updateScroll(ctx, 400, true, {
                    fromNativeScrollEvent: true,
                    nativeGeometryChanged: owner === "geometry",
                });

                expect(peek$(ctx, "isFollowingEnd")).toBe(true);
                expect(ctx.state.endFollowInterrupted).not.toBe(true);
                expect(ctx.state.scrollingTo).toBe(request);
                expect(ctx.state.scrollRequest?.resolve).toBe(resolve);
                if (resolve) expect(resolve).not.toHaveBeenCalled();
            } finally {
                ctx.state.scheduledWork.dispose();
            }
        },
    );

    function createMomentumGeometryContext() {
        const ctx = createMockContext(
            { isFollowingEnd: false, totalSize: 1000 },
            {
                didContainersLayout: true,
                didFinishInitialScroll: true,
                endFollowInterrupted: true,
                isMomentumScrolling: true,
                props: { data: [{}], maintainScrollAtEnd: true, maintainScrollAtEndThreshold: 0.25 },
                queuedInitialLayout: true,
                scroll: 400,
                scrollLength: 300,
                triggerCalculateItemsInView: () => {},
            },
        );
        ctx.state.scheduledWork.timeout(() => {}, 1000, WorkKey.endFollowRearm);
        return ctx;
    }

    it.each([
        { follows: true, path: [690], start: 400 },
        { follows: true, path: [700], start: 400 },
        { follows: true, path: [690], start: 700 },
        { follows: false, path: [690, 400], start: 400 },
        { follows: true, path: [400, 690], start: 690 },
    ])("recomputes baseline-free momentum geometry: %j", ({ start, path, follows }) => {
        Platform.OS = "ios";
        const ctx = createMomentumGeometryContext();
        ctx.state.scroll = start;
        try {
            for (const offset of path) updateScroll(ctx, offset, true, { fromNativeScrollEvent: true });
            expect(peek$(ctx, "isWithinMaintainScrollAtEndThreshold")).toBe(follows);
            expect(peek$(ctx, "isFollowingEnd")).toBe(follows);
            expect(ctx.state.endFollowInterrupted).toBe(!follows);
            expect(ctx.state.scroll).toBe(path.at(-1)!);
            expect(ctx.state.isMomentumScrolling).toBe(true);
            expect(ctx.state.scheduledWork.has(WorkKey.endFollowRearm)).toBe(true);
        } finally {
            ctx.state.scheduledWork.dispose();
        }
    });

    it.each(["active request", "pending request", "reader anchor", "app timer", "dragging", "release baseline"])(
        "preserves %s ownership when near-end geometry is recomputed",
        (owner) => {
            Platform.OS = "ios";
            const ctx = createMomentumGeometryContext();
            if (owner === "active request") ctx.state.scrollingTo = { offset: 690 } as any;
            if (owner === "pending request") ctx.state.scrollRequest = { resolve: mock(() => {}) };
            if (owner === "reader anchor") ctx.state.visibleContentAnchor = { key: "reader", offset: 20 };
            if (owner === "app timer") ctx.state.scheduledWork.timeout(() => {}, 1000, WorkKey.appScrollRearm);
            if (owner === "dragging") ctx.state.isDragging = true;
            if (owner === "release baseline") ctx.state.userScrollContentSize = 1000;
            const request = ctx.state.scrollingTo;
            const resolve = ctx.state.scrollRequest?.resolve;
            const anchor = ctx.state.visibleContentAnchor;
            try {
                updateScroll(ctx, 690, true);
                expect(peek$(ctx, "isWithinMaintainScrollAtEndThreshold")).toBe(true);
                expect(peek$(ctx, "isFollowingEnd")).toBe(false);
                expect(ctx.state.endFollowInterrupted).toBe(true);
                expect(ctx.state.scrollingTo).toBe(request);
                expect(ctx.state.scrollRequest?.resolve).toBe(resolve);
                expect(ctx.state.visibleContentAnchor).toBe(anchor);
                if (resolve) expect(resolve).not.toHaveBeenCalled();
            } finally {
                ctx.state.scheduledWork.dispose();
            }
        },
    );

    it("reads the web maximum only when an observed offset moves backward", () => {
        Platform.OS = "web";
        const getMaxScrollOffset = mock(() => 700);
        const ctx = createMockContext(
            { isFollowingEnd: true, totalSize: 1000 },
            {
                didFinishInitialScroll: true,
                props: { data: [{}], maintainScrollAtEnd: true },
                queuedInitialLayout: true,
                refScroller: { current: { getMaxScrollOffset } } as any,
                scroll: 800,
                scrollLength: 200,
            },
        );
        try {
            updateScroll(ctx, 800, true, { fromNativeScrollEvent: true });
            expect(getMaxScrollOffset).not.toHaveBeenCalled();
            updateScroll(ctx, 900, true, { fromNativeScrollEvent: true });
            expect(getMaxScrollOffset).not.toHaveBeenCalled();
            updateScroll(ctx, 700, true, { fromNativeScrollEvent: true });
            expect(getMaxScrollOffset).toHaveBeenCalledTimes(1);
            expect(peek$(ctx, "isFollowingEnd")).toBe(true);
            updateScroll(ctx, 600, true, { fromNativeScrollEvent: true });
            expect(getMaxScrollOffset).toHaveBeenCalledTimes(2);
            expect(peek$(ctx, "isFollowingEnd")).toBe(false);
        } finally {
            ctx.state.scheduledWork.dispose();
        }
    });

    it("never reports user input from unowned web or native offset events", () => {
        for (const platform of ["web", "ios"] as const) {
            Platform.OS = platform;
            for (const following of [false, true]) {
                const { ctx, onUserScroll } = createUserScrollContext(following);
                updateScroll(ctx, 400, true, { fromNativeScrollEvent: true });
                updateScroll(ctx, 350, true, { fromNativeScrollEvent: true });
                expect(onUserScroll).not.toHaveBeenCalled();
            }
        }
    });

    it("releases the reader anchor only for user scroll events", () => {
        const { ctx } = createUserScrollContext();
        const anchor = { key: "reader", offset: 20 };
        ctx.state.visibleContentAnchor = anchor;

        updateScroll(ctx, 550, true);
        expect(ctx.state.visibleContentAnchor).toBe(anchor);

        updateScroll(ctx, 600, true, { fromNativeScrollEvent: true });
        expect(ctx.state.visibleContentAnchor).toBeUndefined();
    });
});

describe("updateScroll per-event work", () => {
    it("skips adaptive-render and velocity work when adaptive render is off and the range does not recalculate", () => {
        Platform.OS = "ios";
        const ctx = createMockContext(
            { readyToRender: true },
            { scroll: 100, scrollLastCalculate: 100, scrollLength: 100 },
        );
        const cancelSpy = spyOn(ctx.state.scheduledWork, "cancel");
        const velocitySpy = spyOn(getScrollVelocityModule, "getScrollVelocity");
        try {
            for (const offset of [100, 100]) {
                updateScroll(ctx, offset, false, { fromNativeScrollEvent: true });
            }
            expect(cancelSpy).not.toHaveBeenCalledWith("adaptiveRender");
            expect(velocitySpy).not.toHaveBeenCalled();
            expect(peek$(ctx, "adaptiveRender")).toBe("normal");
        } finally {
            cancelSpy.mockRestore();
            velocitySpy.mockRestore();
        }
    });
});

it("publishes one-pixel row and viewability crossings without a draw buffer", () => {
    const first = mock();
    const changed = mock();
    const ctx = createMockContext(
        { numContainers: 12, readyToRender: true },
        {
            didContainersLayout: true,
            didFinishInitialScroll: true,
            isFirst: false,
            props: {
                data: Array.from({ length: 50 }, (_, i) => i),
                drawDistance: 0,
                estimatedItemSize: 40,
                getFixedItemSize: () => 40,
                onFirstVisibleItemChanged: first,
            },
            scroll: 39,
            scrollLastCalculate: 39,
            scrollLength: 80,
            viewabilityPairs: [
                { onViewableItemsChanged: changed, viewabilityConfig: { id: "", itemVisiblePercentThreshold: 100 } },
            ],
        },
    );
    ctx.state.triggerCalculateItemsInView = (params) => calculateItemsInView(ctx, params);
    try {
        calculateItemsInView(ctx, { forceFullItemPositions: true, refreshFixedSizes: true, scrollVelocity: 0 });
        expect(ctx.state.startNoBuffer).toBe(0);
        expect(ctx.state.endNoBuffer).toBe(2);
        for (const offset of [40, 41, 40, 39]) {
            updateScroll(ctx, offset, undefined, { fromNativeScrollEvent: true });
            const index = offset < 40 ? 0 : 1;
            expect(ctx.state.startNoBuffer).toBe(index);
            expect(ctx.state.endNoBuffer).toBe(index + 2);
            expect(first.mock.calls.at(-1)?.[0].index).toBe(index);
            expect(changed.mock.calls.at(-1)?.[0].viewableItems.map((item: { index: number }) => item.index)).toEqual(
                offset === 39 ? [1] : offset === 40 ? [1, 2] : [2],
            );
        }
    } finally {
        ctx.state.scheduledWork.dispose();
    }
});
