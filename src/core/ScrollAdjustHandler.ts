import { calculateItemsInView } from "@/core/calculateItemsInView";
import { calculateOffsetForIndex } from "@/core/calculateOffsetForIndex";
import { calculateOffsetWithOffsetPosition } from "@/core/calculateOffsetWithOffsetPosition";
import { checkFinishedScroll } from "@/core/checkFinishedScroll";
import { clampScrollOffset } from "@/core/clampScrollOffset";
import { getMaintainedWebEndOffset } from "@/core/getCurrentTargetOffset";
import { moveContainersWithScroll } from "@/core/moveContainersWithScroll";
import { Platform, PlatformAdjustBreaksScroll } from "@/platform/Platform";
import { type StateContext, set$ } from "@/state/state";
import type { ScrollTarget } from "@/types.internal";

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

        if (PlatformAdjustBreaksScroll && scrollingTo?.animated && !scrollingTo.isInitialScroll) {
            this.pendingAdjust += add;
            set$(this.ctx, "scrollAdjustPending", this.pendingAdjust);
        } else {
            this.appliedAdjust += add;
            if (Platform.OS === "web") this.webAdjustKind = prepend ? "prepend" : "relative";
            moveContainersWithScroll(this.ctx, add);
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
    commitPendingAdjust(scrollTarget?: ScrollTarget) {
        if (PlatformAdjustBreaksScroll) {
            // On web and Android, adjust during a scrollTo breaks the scrollTo,
            // so we need to set scrollAdjustPending while doing the scrollTo
            // and then do the normal scrollBy when it's finished.
            const state = this.ctx.state;
            const pending = this.pendingAdjust;
            // Only a replacement's own offset target excludes what a superseded animation deferred
            const superseded = scrollTarget ? this.supersededAdjust : 0;

            // Clear pending state
            this.pendingAdjust = 0;
            this.supersededAdjust = 0;

            if (pending !== 0) {
                let targetScroll: number;

                // If we have a scroll target with an index, recalculate the correct
                // position based on where the target item is NOW, not just add pendingAdjust
                const maintainedEnd = scrollTarget && getMaintainedWebEndOffset(this.ctx, scrollTarget);
                if (maintainedEnd !== undefined) {
                    targetScroll = maintainedEnd;
                } else if (scrollTarget?.index !== undefined) {
                    // Get the target item's current position
                    const currentOffset = calculateOffsetForIndex(this.ctx, scrollTarget.index);
                    // Apply viewOffset and viewPosition to get the final scroll position
                    targetScroll = calculateOffsetWithOffsetPosition(this.ctx, currentOffset, scrollTarget);
                    targetScroll = clampScrollOffset(this.ctx, targetScroll, scrollTarget);
                } else {
                    // Fallback: just add pending to current scroll
                    targetScroll = clampScrollOffset(this.ctx, state.scroll + pending - superseded, {
                        clampToContentContainerMinSize: !scrollTarget || scrollTarget.clampToContentContainerMinSize,
                    });
                }

                const adjustment = targetScroll - state.scroll;

                if (Math.abs(adjustment) > 0.1 || Math.abs(pending) > 0.1) {
                    this.appliedAdjust += adjustment;
                    state.scroll = targetScroll;
                    moveContainersWithScroll(this.ctx, adjustment);

                    state.scrollForNextCalculateItemsInView = undefined;

                    this.webAdjustKind = undefined;
                    set$(this.ctx, "scrollAdjust", this.appliedAdjust);
                }

                set$(this.ctx, "scrollAdjustPending", 0);
                calculateItemsInView(this.ctx);
            }
        }
    }
}
