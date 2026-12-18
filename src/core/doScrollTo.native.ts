import { ANDROID_MOTION_LEAD_VIEWPORTS, USER_MOMENTUM_STALL_TIMEOUT_MS } from "@/constants";
import { checkFinishedScroll, checkFinishedScrollFallback } from "@/core/checkFinishedScroll";
import {
    type DoScrollToParams,
    getNativeScrollPoint,
    needsAndroidExtent,
    schedulePreparedScroll,
} from "@/core/doScrollParams";
import { getCurrentTargetOffset } from "@/core/getCurrentTargetOffset";
import { WorkKey } from "@/core/ScheduledWork";
import { notifyStickyHeaderChange } from "@/core/stickyHeaders";
import { Platform } from "@/platform/Platform";
import { Signal } from "@/state/Signal";
import { peek$, type StateContext, set$ } from "@/state/state";
import type { InternalScrollTarget } from "@/types.internal";

// Android's native fling has a fixed duration. For long trips allow two
// frames at peak cosine speed in the moving render window. Keep the bounded
// final approach when traversal would require more than 1.5 s at 60 Hz.
const MAX_MOTION_FRAMES = 90;
const ANDROID_PACING_THRESHOLD = 6;
const MIN_MOTION_FRAMES = 15;

function motionFrames(distance: number, length: number) {
    return Math.max(MIN_MOTION_FRAMES, Math.ceil((Math.PI * distance) / (ANDROID_MOTION_LEAD_VIEWPORTS * length)));
}

// Only the starting viewport is mounted for the jump. The remaining
// distance gives the native animation room to move in the requested direction.
const APPROACH_VIEWPORTS = 3;

export function getScrollStart(ctx: StateContext, offset: number) {
    const { scrollLength, scroll, scrollRequest } = ctx.state;
    const delta = offset - (scrollRequest?.motionOrigin ?? scroll);
    if (scrollLength <= 0 || Math.abs(delta) <= (APPROACH_VIEWPORTS + 1) * scrollLength) return;
    if (
        Platform.OS !== "ios" &&
        (Platform.OS !== "android" || motionFrames(Math.abs(delta), scrollLength) <= MAX_MOTION_FRAMES)
    )
        return;
    return offset - Math.sign(delta) * APPROACH_VIEWPORTS * scrollLength;
}

function captureSource(
    ctx: StateContext,
    start: number,
    end: number,
): NonNullable<InternalScrollTarget["sourceViewport"]> {
    const { idCache, scroll } = ctx.state;
    const keys = new Set<string>();
    for (let i = start; i <= end; i++) keys.add(idCache[i]);
    const stickyIndex = peek$(ctx, "activeStickyIndex");
    if (stickyIndex >= 0) keys.add(idCache[stickyIndex]);
    return { keys, offset: scroll, stickyIndex };
}

export function prepareScroll(
    ctx: StateContext,
    target: InternalScrollTarget & { targetOffset: number },
    dispatch: (prepared: boolean) => void,
) {
    const state = ctx.state;
    const android = state.androidContentSize !== undefined;
    if (
        !android &&
        target.approachOffset === undefined &&
        (target.animated || Math.abs(target.targetOffset - state.scroll) < state.scrollLength)
    ) {
        return dispatch(false);
    }

    const issued = ctx.state.scrollRequest?.motionOrigin;
    // Keep the old render window until Android reports movement. It may still
    // paint a coalesced step while the new motion starts from the last write.
    if (target.animated && issued !== undefined && Math.abs(issued - state.scroll) > 1) {
        target.sourceViewport = captureSource(ctx, state.startBuffered, state.endBuffered);
        state.scroll = issued;
    }
    const { scroll, scrollLength } = state;
    const startOffset = target.targetOffset;
    const planMotion = () => {
        const distance = Math.abs(state.scroll - target.targetOffset);
        const length = state.scrollLength;
        const long = length > 0 && distance > ANDROID_PACING_THRESHOLD * length;
        target.androidMotion = undefined;
        if (android && length > 0 && distance > 2 && (long || ctx.syncStickyOffset)) {
            const frames = motionFrames(distance, length);
            // Leave a point for pixel rounding on the return event.
            if (frames <= MAX_MOTION_FRAMES)
                target.androidMotion = {
                    frames,
                    issued,
                    lead: (issued === undefined ? 1 : ANDROID_MOTION_LEAD_VIEWPORTS) * length + 1,
                };
        }
        return long;
    };
    const long = target.approachOffset !== undefined || (target.animated && planMotion());

    // A native command can outrun the destination commit, or the source can
    // paint again before the command arrives. Keep both windows through dispatch.
    const send = (prepared = true) => {
        if (state.scrollingTo !== target || state.scrollRequest?.waiting) return;
        if (prepared) {
            // Materializing a sparse tail can temporarily lower its estimate.
            // Keep an absolute trip's requested landing while the path resolves.
            if (!target.androidMotion || target.index !== undefined || target.isScrollToEnd)
                target.targetOffset = getCurrentTargetOffset(ctx, target);
            if (
                target.animated &&
                (target.targetOffset !== startOffset || scroll !== state.scroll || scrollLength !== state.scrollLength)
            ) {
                planMotion();
                state.scrollForNextCalculateItemsInView = undefined;
                state.triggerCalculateItemsInView?.();
                if (state.scrollingTo !== target) return;
            }
        }
        const { startNoBuffer, endNoBuffer } = state;
        if (target.sourceViewport?.awaitingCommit) return dispatch(prepared);
        const distance = Math.abs(state.scroll - target.targetOffset);
        if (!target.animated && startNoBuffer !== null && endNoBuffer !== null && distance > 1) {
            // Native can echo a superseded write while a newer projection is pending.
            // Keep that observed viewport alongside the last write until Android moves.
            const prior = ctx.state.scrollRequest?.supersededOffsets;
            const source = captureSource(ctx, startNoBuffer, endNoBuffer);
            if (prior) source.origin = { offset: state.lastNativeScroll ?? prior.origin, stickyIndex: -1 };
            source.awaitingCommit = (!android || !!ctx.syncStickyOffset) && distance >= state.scrollLength;
            target.sourceViewport = source;
        }
        dispatch(prepared);
    };
    const waitForExtent = needsAndroidExtent(ctx, target.targetOffset);
    if (!waitForExtent && !long) return send(false);
    state.triggerCalculateItemsInView?.();
    if (state.scrollingTo !== target) return;
    // A custom scroller may omit the size event. Bound the wait like other native commands.
    state.scheduledWork.timeout(send, USER_MOMENTUM_STALL_TIMEOUT_MS, WorkKey.preparedScroll);
    if (!waitForExtent && ctx.pendingContainerIds === undefined) schedulePreparedScroll(ctx);
}

export function doScrollTo(ctx: StateContext, params: DoScrollToParams) {
    const state = ctx.state;
    const { animated, horizontal = state.props.horizontal, isInitialScroll, offset } = params;
    const isAnimated = !!animated;
    const { refScroller, scrollingTo: target } = state;
    const scroller = refScroller.current;

    if (!scroller) {
        // Fabric can measure the last row before attaching the parent scroll
        // ref. Retry once after that commit, while the same request owns it.
        if (isInitialScroll && target) {
            state.scheduledWork.frame(() => {
                if (state.scrollingTo === target && refScroller.current) doScrollTo(ctx, params);
            }, WorkKey.platformScrollCompletion);
        }
        return;
    }

    const point = getNativeScrollPoint(ctx, offset, horizontal);
    const source = !isAnimated ? target?.sourceViewport : undefined;
    state.userScrollContentSize = undefined;
    // The offset comes from the current positions, which already include every queued adjustment.
    state.initialMountAdjusts = undefined;
    // A projected jump still needs the outgoing header at its current offset.
    if (!isAnimated && !source) ctx.syncStickyOffset?.(horizontal ? point.x : point.y);

    if (isAnimated) {
        const motion = target?.androidMotion;
        if (target && motion) {
            let frame = 0;
            let progress = 0;
            let budget = MAX_MOTION_FRAMES;
            let lastFrame = Date.now();
            const tick = () => {
                const issued = motion.issued ?? state.scroll;
                // Measurements along the path can move an index or the end.
                // Ease the remaining distance from the last command, keeping
                // absolute requests independent of transient size estimates.
                const end = target.index === undefined ? offset : getCurrentTargetOffset(ctx, target);
                const previousEnd = target.targetOffset ?? offset;
                if (Math.abs(end - previousEnd) > motion.lead / 2 || (end - issued) * (previousEnd - issued) < 0) {
                    // Reversing or relocating a key also changes the leading render window.
                    target.targetOffset = end;
                    motion.frames = motionFrames(Math.abs(end - issued), state.scrollLength);
                    frame = progress = 0;
                    state.scrollForNextCalculateItemsInView = undefined;
                    state.triggerCalculateItemsInView?.();
                    if (state.scrollingTo !== target) return;
                    state.scheduledWork.frame(tick, WorkKey.platformScrollCompletion);
                    return;
                }
                // Recover missed 60 Hz steps, limited below to the prepared window.
                const now = Date.now();
                const advance =
                    motion.frames > MIN_MOTION_FRAMES ? Math.max(1, Math.round(((now - lastFrame) * 60) / 1000)) : 1;
                lastFrame = now;
                const skip = motion.frames - frame > budget;
                for (let i = Math.min(frame + advance, motion.frames); i > frame; i--) {
                    const next = (1 - Math.cos((Math.PI * i) / motion.frames)) / 2;
                    const step = (end - issued) * ((next - progress) / (1 - progress));
                    const last = skip || Math.abs(end - issued - step) < 2 || i === motion.frames;
                    const position = last ? end : issued + step;
                    if (!skip && Math.abs(position - state.scroll) > motion.lead) continue;
                    budget--;
                    frame = i;
                    progress = next;
                    target.targetOffset = end;
                    if (last || Math.abs(position - issued) >= 1) {
                        motion.from ??= issued;
                        motion.issued = position;
                        scroller.scrollTo({ animated: false, ...getNativeScrollPoint(ctx, position, horizontal) });
                    }
                    if (last || state.scrollingTo?.androidMotion !== motion) return;
                    break;
                }
                state.scheduledWork.frame(tick, WorkKey.platformScrollCompletion);
            };
            state.scheduledWork.frame(tick, WorkKey.platformScrollCompletion);
            checkFinishedScrollFallback(ctx);
            return;
        }
        const start = target?.approachOffset;
        if (start !== undefined && start !== state.scroll) {
            scroller.scrollTo({ animated: false, ...getNativeScrollPoint(ctx, start, horizontal) });
            if (state.scrollingTo !== target) return;
        }
    }
    const sticky = source?.awaitingCommit ? (state.stickyScrollRange?.currentIndex ?? -1) : undefined;
    if (
        source &&
        sticky !== undefined &&
        (state.androidContentSize === undefined || sticky >= 0 || source.stickyIndex >= 0)
    ) {
        // Commit both windows before native movement, including a shared live header.
        const refresh = () => set$(ctx, Signal.stickySettle, (peek$(ctx, Signal.stickySettle) ?? 0) + 1);
        const project = (index: number) => {
            source.jump = {
                dispatch() {
                    this.dispatch = undefined;
                    // The parent can install new headers in the same commit as this projection.
                    if (
                        ctx.syncStickyOffset &&
                        state.stickyScrollRange?.indices !== state.props.stickyHeaderIndicesSet
                    ) {
                        state.triggerCalculateItemsInView?.();
                        if (state.scrollingTo?.sourceViewport?.jump !== this) return;
                    }
                    // Geometry can change while the native read is in flight. Reuse the
                    // same promise and source while preparing the new landing.
                    if (target?.isScrollToEnd && getCurrentTargetOffset(ctx, target) !== offset) {
                        ctx.scrollToEnd!({ animated: false, viewOffset: target.viewOffset });
                        return;
                    }
                    const current = state.stickyScrollRange?.currentIndex ?? -1;
                    if (current !== index && current >= 0) {
                        project(current);
                        return;
                    }
                    source.awaitingCommit = false;
                    scroller.scrollTo({ animated: false, ...point });
                    if (state.scrollingTo === target) checkFinishedScrollFallback(ctx);
                    if (state.scrollingTo?.sourceViewport === source && current !== source.stickyIndex) {
                        set$(ctx, "activeStickyIndex", current);
                        notifyStickyHeaderChange(state, current);
                    }
                },
                index,
                offset,
                restore: () => {
                    source.jump = undefined;
                    refresh();
                },
            };
            refresh();
        };
        project(sticky);
        return;
    }
    if (source) source.awaitingCommit = false;
    scroller.scrollTo({ animated: isAnimated, ...point });
    if (state.scrollingTo !== target) return;
    if (isInitialScroll && state.initialScroll) {
        state.initialScroll.completion ??= {};
        state.initialScroll.completion.nativeDispatch ??= "sent";
    }

    if (isAnimated && Math.abs(state.scroll - offset) <= 1) {
        checkFinishedScroll(ctx);
    }

    if (!isAnimated) {
        state.scroll = offset;
    }
    // Native can accept an animated request without emitting any completion events.
    checkFinishedScrollFallback(ctx);
}
