import { MAX_ANIMATED_SCROLL_VIEWPORTS } from "@/constants";
import { getIssuedOffset } from "@/core/getCurrentTargetOffset";
import { getItemSpaceOffset, getStartOffsetAdjustment } from "@/core/getStartOffsetAdjustment";
import type { LayoutIndexRange, LayoutStore } from "@/core/LayoutStore";
import {
    getBufferedRenderEnd,
    getRenderBufferMultiplier,
    getRenderScrollOffset,
    getRenderViewportEnd,
} from "@/core/renderScrollRange";
import { getViewabilityStartOffset } from "@/core/viewability";
import { Platform } from "@/platform/Platform";
import { getContentSize } from "@/state/getContentSize";
import { Signal } from "@/state/Signal";
import { peek$, type StateContext } from "@/state/state";
import { getId } from "@/utils/getId";
import { getKnownOrFixedItemSize } from "@/utils/getItemSize";
import { hasActiveInitialScroll } from "@/utils/hasActiveInitialScroll";
import { isHorizontalRTL } from "@/utils/rtl";

// One plan per layout pass. Motion determines the draw budget once. A resize,
// anchor correction or clamped target can then move the same window repeatedly.
export class Viewport {
    readonly inset: number;
    readonly extra?: number;
    readonly projection: number;
    private readonly includeMinimum: boolean;
    private readonly before: number;
    private readonly after: number;
    pending = 0;
    scroll = 0;
    end = 0;
    top = 0;
    bottom = 0;
    total: number;

    constructor(
        private ctx: StateContext,
        public offset: number,
        distance: number,
        speed: number,
        project: boolean,
    ) {
        const { state } = ctx;
        const { scrollLength: length, scrollingTo: target } = state;
        this.includeMinimum = Platform.isWeb || !isHorizontalRTL(state);
        this.total = this.contentSize();
        this.inset = getStartOffsetAdjustment(ctx);
        this.read(offset);
        if (speed) state.scrollBufferDirection = speed > 0 ? 1 : -1;
        const bias = getRenderBufferMultiplier(state, this.scroll, distance);
        let before = distance * (2 - bias);
        let after = distance * bias;
        if (!Platform.isWeb && target?.animated) {
            const delta = getIssuedOffset(target) - offset;
            const travel = Math.abs(delta);
            const step = state.lastScrollDelta;
            const limit = length * MAX_ANIMATED_SCROLL_VIEWPORTS;
            const lead = target.androidMotion
                ? Math.max(distance * 1.5, Math.min(target.androidMotion.lead, travel))
                : distance * 1.5 + Math.min(step, travel, limit);
            if (delta > 0) after = lead;
            if (delta < 0) before = lead;
            if (Platform.OS === "ios" && travel > lead) {
                // Fabric can display this commit two events later. Cover the next
                // two steps separately so a long jump never fills the intervening gap.
                const acceleration = target.previousScrollDelta ? step - target.previousScrollDelta : length;
                const ahead = step ? Math.min(2 * step + 3 * acceleration, travel, 2 * limit) : travel / 32;
                if (ahead > lead && ahead <= 2 * limit) {
                    if (delta > 0) before = distance / 2;
                    else after = distance / 2;
                    this.extra = this.scroll + (delta > 0 ? ahead - length : -ahead);
                }
            }
        }
        const shift = project ? Math.max(-1, Math.min(1, speed / 4)) * Math.max(0, Math.min(before, after)) : 0;
        if (!Platform.isWeb && state.synchronousScrollActive && shift && !state.scrollPreparation) {
            const lead = Math.min(Math.abs(speed) * 80, length * 1.5);
            if (speed > 0) after = Math.max(after, lead - shift);
            else before = Math.max(before, lead + shift);
        }
        this.before = before;
        this.after = after;
        this.projection = shift;
        this.bounds();
    }

    contentSize() {
        return getContentSize(this.ctx, this.includeMinimum);
    }

    itemOffset(offset: number) {
        return getItemSpaceOffset(this.ctx, offset, this.pending, this.inset);
    }

    clamp(scroll: number) {
        return getRenderScrollOffset(this.ctx, scroll, this.total, this.inset);
    }

    private read(offset: number) {
        this.offset = offset;
        this.pending = peek$(this.ctx, Signal.scrollAdjustPending) ?? 0;
        this.scroll = this.clamp(this.itemOffset(offset));
    }

    private bounds() {
        const { state } = this.ctx;
        const start = state.props.hasExternalScroll ? this.scroll : Math.max(0, this.scroll);
        this.end = getRenderViewportEnd(state, this.scroll, start, this.offset);
        this.top = start - this.before + this.projection;
        this.bottom = getBufferedRenderEnd(state, this.end, start, this.before, this.after, this.projection);
    }

    move(offset: number, total = this.total) {
        this.total = total;
        this.read(offset);
        this.bounds();
    }

    // Keep any native coverage added by cover() until the model actually moves.
    settle(offset: number) {
        const previous = this.scroll;
        this.read(offset);
        if (previous === this.scroll) return false;
        this.bounds();
        return true;
    }

    cover(observed: number | undefined, adjusted: boolean) {
        const start = observed === undefined ? this.scroll : this.itemOffset(observed);
        const end = start + this.ctx.state.scrollLength;
        if (!adjusted && (observed === undefined || (start >= this.top && end <= this.bottom))) return false;
        this.top = Math.min(this.top, start);
        this.bottom = Math.max(this.bottom, end);
        return true;
    }

    fits() {
        const bounds = this.ctx.state.scrollForNextCalculateItemsInView;
        return (
            bounds &&
            (bounds.top !== null || bounds.bottom !== null) &&
            (bounds.top === null || this.top > bounds.top) &&
            (bounds.bottom === null || this.bottom < bounds.bottom)
        );
    }
    // Visibility, the anchor, and the mounted window have different edge rules.
    // Compute all three in one ordered pass. A scroll within an existing buffer
    // can stop after the last visible row, including all cells sharing its top.
    sample(layout: LayoutStore | undefined, range?: LayoutIndexRange, cached = false) {
        const { ctx, scroll, end, top, bottom } = this;
        const { state } = ctx;
        const { props, didContainersLayout: ready, scrollForNextCalculateItemsInView: bounds } = state;
        const offset = getViewabilityStartOffset(props.viewabilityConfig);
        const threshold = offset >= state.scrollLength ? Infinity : offset > 0 ? scroll + offset : undefined;
        let start = range?.start ?? 0;
        let last = range?.end ?? -1;
        if (cached) {
            if (threshold === undefined && bounds?.containsVisibleRange?.(scroll, end)) return state.startNoBuffer;
            start = state.startBuffered ?? -1;
            last = state.endBuffered ?? -1;
            if (start < 0 || last < start) return;
            if (bounds) bounds.containsVisibleRange = undefined;
        }
        let visible: number | null = null;
        let through: number | null = null;
        let first: number | null = null;
        let anchor: number | undefined;
        let mount: number | null = null;
        let tail: number | null = null;
        let low: number | null = null;
        let high: number | null = null;
        let previousEnd = -Infinity,
            firstEnd = Infinity,
            previousRow = -Infinity,
            anchorTop = Infinity,
            lastTop = -Infinity;
        const contentEnd = this.total - this.inset;
        const fixed = !ready && props.getFixedItemSize;
        const resolve = fixed || (!cached && hasActiveInitialScroll(state));
        const sample = (index: number, y: number, estimate: number) => {
            if (!cached && y > bottom) return;
            const size = resolve ? (getKnownOrFixedItemSize(ctx, index, state.idCache[index]) ?? estimate) : estimate;
            const edge = y + size;
            if (!cached) {
                if (mount === null && edge > top) {
                    mount = index;
                    if (top >= 0) low = y;
                }
                if (mount !== null) {
                    tail = index;
                    if (bottom <= contentEnd) high = edge;
                }
            }
            if (threshold !== undefined && first === null && edge > threshold) first = index;
            if (y > end) return;
            if (visible === null) {
                if (edge > scroll) {
                    visible = index;
                    firstEnd = edge;
                } else previousEnd = Math.max(previousEnd, edge);
            }
            if (visible !== null) through = index;
            lastTop = y;
            if (anchor === undefined) {
                if (y >= scroll - 10) {
                    anchor = index;
                    anchorTop = y;
                } else previousRow = y;
            }
        };
        if (layout && start <= last) {
            if (cached && fixed) {
                // A fixed-size lookup can move the next row during bootstrap.
                for (let i = start; i <= last && layout.hasIndex(i); i++) {
                    const y = layout.getOffset(i);
                    if (y > end) break;
                    sample(i, y, layout.getSize(i));
                }
            } else {
                if (!cached && resolve && props.getFixedItemSize && last + 1 < layout.length)
                    getKnownOrFixedItemSize(ctx, last + 1);
                const after = layout.forEachLayout(start, last, sample, cached ? end : undefined);
                if (cached && ready && bounds && threshold === undefined && through !== null && after !== undefined) {
                    bounds.containsVisibleRange = (a, b) =>
                        a >= previousEnd &&
                        a < firstEnd &&
                        a - 10 > previousRow &&
                        a - 10 <= anchorTop &&
                        b >= lastTop &&
                        b < after;
                }
            }
        }
        if (!cached) {
            Object.assign(state, { endBuffered: tail, startBuffered: mount });
            // An external scroll owner can leave the entire list outside the viewport.
            if (mount === null && props.hasExternalScroll) {
                if (bottom < 0) high = 0;
                else if (top > contentEnd) low = contentEnd;
            }
            state.scrollForNextCalculateItemsInView =
                low === null && high === null ? undefined : { bottom: high, top: low };
        }
        const from = anchor ?? visible ?? 0;
        const to = through ?? -1;
        if (!cached || through !== state.endNoBuffer || state.idsInView.length !== to - from + 1) {
            const ids: string[] = [];
            for (let i = from; i <= to; i++) ids.push(state.idCache[i] ?? getId(state, i));
            state.idsInView = ids;
        }
        state.startNoBuffer = visible;
        state.endNoBuffer = through;
        state.firstFullyOnScreenIndex = anchor;
        return threshold === undefined ? visible : first;
    }
}
