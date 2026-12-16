import { calculateItemsInView } from "@/core/calculateItemsInView";
import { checkFinishedScroll } from "@/core/checkFinishedScroll";
import { clampScrollOffset } from "@/core/clampScrollOffset";
import { getCurrentTargetOffset } from "@/core/getCurrentTargetOffset";
import { Platform, PlatformAdjustBreaksScroll } from "@/platform/Platform";
import { Signal } from "@/state/Signal";
import { type StateContext, set$ } from "@/state/state";
import type { InternalScrollTarget } from "@/types.internal";

function doesPlatformAdjustBreakScroll() {
    return PlatformAdjustBreaksScroll || Platform.OS === "macos";
}

export class ScrollAdjustHandler {
    private appliedAdjust = 0;
    private pendingAdjust = 0;
    private supersededAdjust = 0;
    private ctx: StateContext;
    private webAdjustKind?: "relative" | "prepend";
    private webAdjustment?: { expected: number; observed: number };

    constructor(ctx: StateContext) {
        this.ctx = ctx;
    }
    getWebAdjustKind(signal: number) {
        return signal === this.appliedAdjust ? this.webAdjustKind : undefined;
    }
    getWebAdjustRemainder(observed: number) {
        return this.webAdjustment?.observed === observed ? this.webAdjustment.expected - observed : 0;
    }
    recordWebAdjust(expected: number, observed: number) {
        // A browser clamp consumes rejected distance; only subpixel rounding
        // remains credit for the next relative correction.
        this.webAdjustment = { expected: Math.abs(expected - observed) < 1 ? expected : observed, observed };
    }
    requestAdjust(add: number, prepend = false) {
        const scrollingTo = this.ctx.state.scrollingTo;
        const shouldDeferAdjust =
            doesPlatformAdjustBreakScroll() &&
            !!scrollingTo &&
            !scrollingTo.isInitialScroll &&
            (scrollingTo.animated || Platform.OS === "macos");

        if (shouldDeferAdjust) {
            this.pendingAdjust += add;
            set$(this.ctx, Signal.scrollAdjustPending, this.pendingAdjust);
        } else {
            this.appliedAdjust += add;
            if (Platform.isWeb) this.webAdjustSignal = this.appliedAdjust;
            set$(this.ctx, "scrollAdjust", this.appliedAdjust);
        }

        if (this.ctx.state.scrollingTo) {
            checkFinishedScroll(this.ctx);
        }
    }
    getAdjust() {
        return this.appliedAdjust;
    }
    /** Pending adjust the active animation's destination did not already account for. */
    getUnsupersededPendingAdjust() {
        return this.pendingAdjust - this.supersededAdjust;
    }
    /** Keeps the pending adjust of a superseded animation out of its replacement's offset target. */
    supersedePendingAdjust() {
        this.supersededAdjust = this.pendingAdjust;
    }
    commitPendingAdjust(scrollTarget?: InternalScrollTarget) {
        if (doesPlatformAdjustBreakScroll()) {
            // Defer adjustments on platforms where they interrupt an active scroll.
            const state = this.ctx.state;
            const pending = this.pendingAdjust;
            // Only a replacement's own offset target excludes what a superseded animation deferred
            const superseded = scrollTarget ? this.supersededAdjust : 0;

            // Clear pending state
            this.pendingAdjust = 0;
            this.supersededAdjust = 0;

            if (pending !== 0) {
                // Indexed destinations already include any deferred layout changes.
                const targetScroll =
                    scrollTarget?.index !== undefined
                        ? getCurrentTargetOffset(this.ctx, scrollTarget)
                        : clampScrollOffset(this.ctx, state.scroll + pending - superseded, {
                              clampToContentContainerMinSize:
                                  !scrollTarget || scrollTarget.clampToContentContainerMinSize,
                          });

                const adjustment = targetScroll - state.scrollPending;

                if (Math.abs(adjustment) > 0.1 || Math.abs(pending) > 0.1) {
                    this.appliedAdjust += adjustment;
                    state.scroll = targetScroll;

                    state.scrollForNextCalculateItemsInView = undefined;

                    this.webAdjustKind = undefined;
                    set$(this.ctx, "scrollAdjust", this.appliedAdjust);
                }

                set$(this.ctx, Signal.scrollAdjustPending, 0);
                calculateItemsInView(this.ctx);
            }
        }
    }
}
