import { afterEach, describe, expect, it, mock } from "bun:test";
import "../setup";

import { cancelImperativeScroll } from "../../src/core/cancelImperativeScroll";
import { cancelScroll, interruptUserScroll } from "../../src/core/cancelScroll";
import { finishScrollTo } from "../../src/core/finishScrollTo";
import { getScrollRequestTracker } from "../../src/core/scrollRequestTracker";
import { Platform } from "../../src/platform/Platform";
import { createMockContext } from "../__mocks__/createMockContext";

const originalPlatform = Platform.OS;

afterEach(() => {
    Platform.OS = originalPlatform;
});

function createScrollingContext(scrollingTo: Record<string, unknown> | undefined, props = {}) {
    const scrollTo = mock(() => {});
    const ctx = createMockContext(
        { totalSize: 1000 },
        {
            props,
            refScroller: {
                current: { getCurrentScrollOffset: () => 100, getMaxScrollOffset: () => 700, scrollTo },
            } as any,
            scroll: 900,
            scrollingTo,
            scrollLength: 300,
        },
    );
    return { ctx, scrollTo };
}

describe("cancelScroll", () => {
    it("retires queued dispatch on teardown even without user input", () => {
        const { ctx } = createScrollingContext(undefined);
        const tracker = getScrollRequestTracker(ctx);
        const resolve = mock(() => {});
        const dispatch = mock(() => true);
        const request = tracker.start(resolve);
        cancelImperativeScroll(ctx.state);
        cancelImperativeScroll(ctx.state);
        tracker.runNow(request, dispatch);
        expect(dispatch).not.toHaveBeenCalled();
        expect(resolve).toHaveBeenCalledTimes(1);
    });

    it.each([false, "unreachable"] as const)("preserves a replacement started inside a %s request", (result) => {
        const { ctx } = createScrollingContext(undefined);
        const tracker = getScrollRequestTracker(ctx);
        const resolve = mock(() => {});
        const next = mock(() => {});
        const request = tracker.start(resolve);
        tracker.runNow(request, () => {
            const replacement = tracker.start(next);
            tracker.runNow(replacement, () => {
                ctx.state.scrollingTo = { offset: 500 };
                ctx.state.scrollTargetPinnedRange = { end: 7, start: 5 };
                return true;
            });
            return result;
        });
        expect(resolve).toHaveBeenCalledTimes(1);
        expect(next).not.toHaveBeenCalled();
        expect(ctx.state.scrollingTo?.offset).toBe(500);
        expect(ctx.state.scrollTargetPinnedRange).toEqual({ end: 7, start: 5 });
        finishScrollTo(ctx);
        expect(next).toHaveBeenCalledTimes(1);
        expect(ctx.state.scrollTargetPinnedRange).toBeUndefined();
    });

    it("ignores completion from a target replaced by a synchronous retry", () => {
        const { ctx } = createScrollingContext({ offset: 10 });
        const tracker = getScrollRequestTracker(ctx);
        const next = mock(() => {});
        ctx.state.scheduledWork.frame(() => {
            const replacement = tracker.start(next);
            tracker.runNow(replacement, () => {
                ctx.state.scrollingTo = { offset: 600 };
                return true;
            });
        }, "checkFinishedScrollRetryFrame");
        finishScrollTo(ctx);
        expect(next).not.toHaveBeenCalled();
        expect(ctx.state.scrollingTo?.offset).toBe(600);
        finishScrollTo(ctx);
        expect(next).toHaveBeenCalledTimes(1);
    });

    it("does not write an offset when no animation is active", () => {
        const { ctx, scrollTo } = createScrollingContext(undefined);
        cancelScroll(ctx);
        expect(scrollTo).not.toHaveBeenCalled();
        expect(ctx.state.scroll).toBe(100);
    });

    it("lets a native user interruption keep the platform's drag offset", () => {
        Platform.OS = "ios";
        const { ctx, scrollTo } = createScrollingContext({ animated: true, offset: 900 });
        interruptUserScroll(ctx);
        expect(ctx.state.scrollingTo).toBeUndefined();
        expect(scrollTo).not.toHaveBeenCalled();
    });

    it("stops a horizontal RTL animation at the native offset", () => {
        const { ctx, scrollTo } = createScrollingContext(
            { animated: true, offset: 900 },
            { horizontal: true, rtl: true },
        );
        ctx.state.horizontalRTLScrollType = "inverted";
        cancelScroll(ctx);
        // The raw inverted DOM offset 100 is logical 600; stopping keeps the native position.
        expect(ctx.state.scroll).toBe(600);
        expect(scrollTo).toHaveBeenCalledWith({ animated: false, x: 100, y: 0 });
    });

    it("stops a web wheel interruption at the offset the wheel reached", () => {
        Platform.OS = "web";
        const { ctx, scrollTo } = createScrollingContext(
            { animated: true, offset: 900 },
            { horizontal: true, rtl: true },
        );
        ctx.state.horizontalRTLScrollType = "inverted";
        interruptUserScroll(ctx, -100);
        // Logical 600 minus the wheel's 100 is logical 500, raw inverted 700 - 500.
        expect(scrollTo).toHaveBeenCalledWith({ animated: false, x: 200, y: 0 });
    });

    it("applies the wheel delta captured before an application cancels the animation", () => {
        Platform.OS = "web";
        const { ctx, scrollTo } = createScrollingContext(undefined);
        // The animation was active in capture, but an application listener already released it.
        expect(interruptUserScroll(ctx, -40, 100)).toBe(true);
        expect(scrollTo).toHaveBeenCalledTimes(1);
        expect(scrollTo).toHaveBeenCalledWith({ animated: false, x: 0, y: 60 });
        expect(ctx.state.scroll).toBe(60);
        expect(ctx.state.scrollPending).toBe(60);
    });

    it.each([
        ["inverted", 500, 900],
        [undefined, -350, 700],
    ] as const)("stops a %s RTL DOM animation at its raw offset", (convention, rawOffset, maxOffset) => {
        const { ctx, scrollTo } = createScrollingContext(
            { animated: true, offset: 900 },
            { horizontal: true, rtl: true },
        );
        ctx.state.horizontalRTLScrollType = convention;
        ctx.state.refScroller.current = {
            getCurrentScrollOffset: () => rawOffset,
            getMaxScrollOffset: () => maxOffset,
            scrollTo,
        } as any;
        cancelScroll(ctx);
        expect(scrollTo).toHaveBeenCalledWith({ animated: false, x: rawOffset, y: 0 });
    });

    it.each(["ios", "android"] as const)("uses the minWidth extent when cancelling %s RTL", (platform) => {
        Platform.OS = platform;
        const { ctx, scrollTo } = createScrollingContext(
            { animated: true, offset: 1600 },
            { contentContainerMinSize: 2000, data: [], horizontal: true, rtl: true },
        );
        ctx.values.set("totalSize", 300);
        ctx.state.refScroller.current = { scrollTo } as any;
        ctx.state.lastNativeScroll = ctx.state.scroll = ctx.state.scrollPending = 1400;
        ctx.state.horizontalRTLScrollType = "inverted";
        cancelScroll(ctx);
        expect(scrollTo).toHaveBeenCalledWith({ animated: false, x: 300, y: 0 });
        ctx.state.scheduledWork.dispose();
    });

    it("syncs the observed offset inside the MVCP ignore window before committing deferred adjustments", () => {
        const { ctx } = createScrollingContext({ animated: true, offset: 900 });
        ctx.state.refScroller.current = { scrollTo: mock(() => {}) } as any;
        ctx.state.lastNativeScroll = 600;
        // A +100 adjustment deferred during the animation raised the model scroll and opened an ignore window.
        ctx.state.scroll = 700;
        ctx.values.set("scrollAdjustPending", 100);
        const ignoreWindow = { lt: 650 };
        ctx.state.ignoreScrollFromMVCP = ignoreWindow;
        ctx.state.scrollAdjustHandler.commitPendingAdjust = mock(() => {
            // The deferred adjustment is not applied natively yet, so it must apply to the observed offset.
            expect(ctx.state.scroll).toBe(600);
        });

        cancelScroll(ctx);

        expect(ctx.state.scrollAdjustHandler.commitPendingAdjust).toHaveBeenCalledTimes(1);
        expect(ctx.state.ignoreScrollFromMVCP).toBe(ignoreWindow);
    });

    it.each([100, -100])(
        "uses the uncompensated fallback for a deferred %ipx adjustment without native observations",
        (pending) => {
            const { ctx } = createScrollingContext({ animated: true, index: 2, offset: 200 });
            ctx.state.refScroller.current = { scrollTo: mock(() => {}) } as any;
            ctx.state.scrollPending = 500;
            ctx.state.scroll = 500 + pending;
            ctx.values.set("scrollAdjustPending", pending);
            ctx.state.scrollAdjustHandler.commitPendingAdjust = mock(() => {
                expect(ctx.state.scroll).toBe(500);
            });
            cancelScroll(ctx);
            expect(ctx.state.scrollAdjustHandler.commitPendingAdjust).toHaveBeenCalledTimes(1);
        },
    );

    it.each([false, true])(
        "leaves isScrollActive matching the scroll owners after release (re-entrant: %p)",
        (reentrant) => {
            Platform.OS = "web";
            const onScroll = mock(() => {
                // A scroll started from the onScroll released by finishing the superseded initial scroll.
                if (reentrant) {
                    ctx.state.scrollingTo = { animated: true, offset: 500 } as any;
                    ctx.state.visibleContentAnchor = { key: "item-1", offset: 0 };
                }
            });
            const { ctx } = createScrollingContext(undefined, { onScroll });
            ctx.values.set("isScrollActive", true);
            ctx.state.initialScroll = { index: 0, kind: "index", previousDataLength: 0, viewOffset: 0 };
            ctx.state.deferredPublicOnScrollEvent = { nativeEvent: { contentOffset: { x: 0, y: 0 } } } as any;

            cancelScroll(ctx);

            expect(onScroll).toHaveBeenCalledTimes(1);
            expect(ctx.values.get("isScrollActive")).toBe(reentrant);
            expect(!!ctx.state.visibleContentAnchor).toBe(reentrant);
            ctx.state.scheduledWork.dispose();
        },
    );

    it.each([
        ["web", -80],
        ["web", 0],
        ["ios", 0],
        ["android", 0],
    ] as const)("releases a waiting replacement on %s user input %i", (platform, delta) => {
        Platform.OS = platform;
        const { ctx, scrollTo } = createScrollingContext({ animated: true, offset: 900 });
        const resolve = mock(() => {});
        const tracker = getScrollRequestTracker(ctx);
        const request = tracker.start(resolve);
        const commit = mock(() => {});
        ctx.state.scrollAdjustHandler.commitPendingAdjust = commit;
        expect(ctx.state.scrollingTo).toBeUndefined();
        expect(!!ctx.state.scrollRequest?.waiting).toBe(true);
        expect(scrollTo).not.toHaveBeenCalled();

        expect(interruptUserScroll(ctx, delta)).toBe(platform === "web" && delta !== 0);

        if (platform === "web") {
            expect(scrollTo).toHaveBeenCalledTimes(1);
            expect(scrollTo).toHaveBeenCalledWith({ animated: false, x: 0, y: 100 + delta });
        } else {
            expect(scrollTo).not.toHaveBeenCalled();
        }
        expect(ctx.state.scroll).toBe(100 + delta);
        expect(commit).toHaveBeenCalledTimes(1);
        expect(resolve).toHaveBeenCalledTimes(1);
        expect(!!ctx.state.scrollRequest?.waiting).toBe(false);
        expect(ctx.state.scrollRequest).not.toBe(request);
        tracker.runNow(request, () => {
            throw new Error("cancelled replacement must not dispatch");
        });
        ctx.state.scheduledWork.dispose();
    });

    it("commits adjustments deferred by the cancelled animation", () => {
        const { ctx } = createScrollingContext({ animated: true, offset: 900 });
        const commitPendingAdjust = mock((target?: unknown) => {
            // Runs after the cancelled target is released, so it cannot retarget it.
            expect(target).toBeUndefined();
            expect(ctx.state.scrollingTo).toBeUndefined();
            expect(ctx.state.scroll).toBe(100);
        });
        ctx.state.scrollAdjustHandler.commitPendingAdjust = commitPendingAdjust;

        cancelScroll(ctx);

        expect(commitPendingAdjust).toHaveBeenCalledTimes(1);
    });
});
