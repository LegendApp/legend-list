import { interruptUserScroll } from "@/core/cancelScroll";
import { checkFinishedScroll, getCurrentTargetOffset, isRoundedInitialEnd } from "@/core/checkFinishedScroll";
import { clampScrollOffset } from "@/core/clampScrollOffset";
import { armAppScrollRearm } from "@/core/finishMaintainScrollAtEnd";
import { clearFinishedBootstrapInitialScrollTargetIfMovedAway } from "@/core/initialScrollAnchor";
import { WorkKey } from "@/core/ScheduledWork";
import { scrollTo } from "@/core/scrollTo";
import { maybeUpdateAnchoredEndSpace } from "@/core/updateAnchoredEndSpace";
import { areInsetsEqual } from "@/core/updateContentMetrics";
import { updateScroll } from "@/core/updateScroll";
import { recordViewabilityInteraction } from "@/core/viewability";
import { Platform } from "@/platform/Platform";
import type { NativeScrollEvent, NativeSyntheticEvent } from "@/platform/platform-types";
import { isScreenReaderEnabled } from "@/platform/screenReader";
import { Signal } from "@/state/Signal";
import { peek$, type StateContext } from "@/state/state";
import { hasActiveInitialScroll } from "@/utils/hasActiveInitialScroll";
import { toLogicalHorizontalOffset } from "@/utils/rtl";

function trackInitialScrollNativeProgress(state: StateContext["state"], newScroll: number) {
    const completion = state.initialScroll?.completion;
    if (completion?.pendingOffset === undefined) return;
    if (
        Math.abs(newScroll - completion.pendingOffset) <= 1 ||
        isRoundedInitialEnd(state, state.scrollingTo, newScroll, completion.pendingOffset)
    )
        completion.pendingOffset = undefined;
    else state.hasScrolled = false;
}

function shouldDeferPublicOnScroll(state: StateContext["state"]) {
    return (
        Platform.isWeb &&
        !!state.initialScroll &&
        state.initialScroll.kind !== "offset" &&
        !state.didFinishInitialScroll
    );
}

function cloneScrollEvent(event: NativeSyntheticEvent<NativeScrollEvent>): NativeSyntheticEvent<NativeScrollEvent> {
    return {
        ...event,
        nativeEvent: {
            ...event.nativeEvent,
        },
    };
}

function isSupersededScroll(
    ctx: StateContext,
    target: NonNullable<StateContext["state"]["scrollingTo"]>,
    offset: number,
) {
    const prior = ctx.state.scrollRequest?.supersededOffsets;
    const min = prior?.min ?? target.sourceViewport?.offset;
    if (min === undefined || offset < min - 1 || offset > (prior?.max ?? min) + 1) return false;

    // A formerly requested position can also be the current reachable landing.
    const { nativeScrollGeometry: geometry, scrollPending } = ctx.state;
    const end = geometry ? Math.max(0, geometry.content - geometry.length) : Infinity;
    return (
        Math.abs(offset - scrollPending) > 1 &&
        Math.abs(offset - Math.min(getCurrentTargetOffset(ctx, target), end)) > 1
    );
}

function mayBeNativeContentJump(
    offsetDelta: number,
    contentDelta: number,
    newScroll: number,
    maxScroll: number,
    nativeAnchoring: boolean,
) {
    // Resizing rows on both sides of the anchor can move it by only part of the size change.
    if (nativeAnchoring && offsetDelta !== 0) return true;
    if (Math.abs(offsetDelta) <= 1) return false;
    return Math.abs(offsetDelta - contentDelta) <= 1 || (contentDelta < 0 && newScroll >= maxScroll - 1);
}

export function onScroll(ctx: StateContext, event: NativeSyntheticEvent<NativeScrollEvent>, notify = true) {
    const state = ctx.state;
    if (state.nativeMeasurement) state.nativeMeasurement = undefined;
    const { scrollProcessingEnabled } = state;

    if (scrollProcessingEnabled === false) {
        return;
    }

    if (event.nativeEvent?.contentSize?.height === 0 && event.nativeEvent.contentSize?.width === 0) {
        return;
    }

    const contentInset = event.nativeEvent?.contentInset;
    const insetChanged = !!contentInset && !areInsetsEqual(state.nativeContentInset, contentInset);
    if (insetChanged) {
        state.nativeContentInset = contentInset;
        if (!Platform.isWeb && state.props.anchoredEndSpaceOwner === "list") {
            maybeUpdateAnchoredEndSpace(ctx);
        }
    }

    const nativeOffset = event.nativeEvent.contentOffset[state.props.horizontal ? "x" : "y"];
    const newScroll = state.props.horizontal
        ? toLogicalHorizontalOffset(state, nativeOffset, event.nativeEvent.contentSize?.width)
        : nativeOffset;
    const isFinishedEndInitialScroll =
        state.didFinishInitialScroll &&
        state.initialScrollAnchor?.viewPosition === 1 &&
        state.scroll > state.scrollLength;
    const shouldIgnoreNegativeInsetChange =
        !Platform.isWeb && insetChanged && newScroll < 0 && isFinishedEndInitialScroll;
    if (shouldIgnoreNegativeInsetChange) {
        return;
    }

    let nativeGeometryChanged = insetChanged;
    let contentResizedOnly = false;
    let canRebaseVelocity = false;
    const nativeScreenReaderEnabled = !Platform.isWeb && isScreenReaderEnabled();
    if (!Platform.isWeb) {
        const axis = state.props.horizontal ? "width" : "height";
        const content = event.nativeEvent.contentSize?.[axis];
        const length = event.nativeEvent.layoutMeasurement?.[axis];
        if (content !== undefined && length !== undefined) {
            const previousGeometry = state.nativeScrollGeometry;
            canRebaseVelocity =
                !insetChanged &&
                previousGeometry?.length === length &&
                newScroll > 1 &&
                newScroll < content - length - 1;
            if (!previousGeometry || content !== previousGeometry.content || length !== previousGeometry.length) {
                nativeGeometryChanged ||= !!previousGeometry;
                const anchoring = state.props.maintainVisibleContentPosition;
                contentResizedOnly =
                    !!previousGeometry &&
                    !insetChanged &&
                    length === previousGeometry.length &&
                    !mayBeNativeContentJump(
                        newScroll - (state.lastNativeScroll ?? newScroll),
                        content - previousGeometry.content,
                        newScroll,
                        content - length,
                        anchoring.data || anchoring.size,
                    );
                state.nativeScrollGeometry = { content, length };
            }
            if (nativeScreenReaderEnabled) {
                const adjust = state.scrollAdjustHandler.getAdjust();
                const previous = state.accessibilityScrollEvent;
                // Native accessibility scrolls have no drag boundary. Infer only unowned motion
                // with stable geometry, skipping the first event after an ownership handoff.
                const time = Date.now();
                const blocked = !!(
                    state.scrollingTo ||
                    state.scrollRequest ||
                    state.maintainingScrollAtEnd ||
                    state.pendingMaintainScrollAtEnd ||
                    state.pendingEndMeasurements?.size ||
                    hasActiveInitialScroll(state) ||
                    state.scheduledWork.has(WorkKey.appScrollRearm) ||
                    state.isDragging ||
                    state.isMomentumScrolling ||
                    state.userScrollContentSize !== undefined ||
                    state.pendingNativeMVCPAdjust ||
                    peek$(ctx, Signal.scrollAdjustPending) ||
                    state.ignoreScrollFromMVCP ||
                    insetChanged
                );
                const direction = previous ? Math.sign(newScroll - previous.scroll) : 0;
                const accepted =
                    previous &&
                    !blocked &&
                    !previous.blocked &&
                    content === previous.content &&
                    length === previous.length &&
                    adjust === previous.adjust &&
                    Math.abs(newScroll - previous.scroll) > 1;
                if (accepted) {
                    if (direction < 0) interruptUserScroll(ctx);
                    // A 250ms idle gap or reversal starts a burst; no cleanup timer is needed.
                    if (previous.time === undefined || time - previous.time > 250 || direction !== previous.direction) {
                        state.props.onUserScroll?.();
                    }
                }
                state.accessibilityScrollEvent = {
                    adjust,
                    blocked,
                    content,
                    direction: accepted ? direction : (previous?.direction ?? 0),
                    length,
                    scroll: newScroll,
                    time: accepted ? time : previous?.time,
                };
            }
        }
    }
    if (!nativeScreenReaderEnabled && state.accessibilityScrollEvent) {
        state.accessibilityScrollEvent = undefined;
    }

    // A drag or momentum end can echo the offset that triggered an instant seek from a reached callback.
    if (
        !notify &&
        !nativeGeometryChanged &&
        state.scrollingTo &&
        !state.scrollingTo.animated &&
        newScroll === state.lastNativeScroll &&
        newScroll !== state.scroll
    )
        return;

    const target = !Platform.isWeb ? state.scrollingTo : undefined;
    const superseded =
        !Platform.isWeb &&
        target &&
        !target.animated &&
        (target.sourceViewport?.awaitingCommit ||
            (!nativeGeometryChanged &&
                !nativeScreenReaderEnabled &&
                !state.isDragging &&
                isSupersededScroll(ctx, target, newScroll)));

    const previousNativeScroll = state.lastNativeScroll;
    if (superseded && !target.sourceViewport) {
        // After landing, only the public callback should see a delayed echo.
        // A custom scroller can return that same raw value during cancellation.
        target.rejectedNativeOffset = nativeOffset;
    } else {
        if (target?.endRetry) target.endRetry = undefined;
        state.lastNativeScroll = newScroll;
        state.lastNativeScrollTime = Date.now();
        if (state.scheduledWork.has(WorkKey.appScrollRearm)) armAppScrollRearm(ctx);
        if (!Platform.isWeb && notify) ctx.onStickyScroll?.(nativeOffset);
    }

    if (superseded) {
        const source = target.sourceViewport;
        if (source?.origin && source.origin.offset !== newScroll) {
            // Re-pin a third viewport without replacing the in-flight read or moving the target.
            const previousHeader = source.origin.stickyIndex;
            source.origin.offset = newScroll;
            state.scrollForNextCalculateItemsInView = undefined;
            state.triggerCalculateItemsInView?.();
            // A header shared with the landing stays live. Committing the old
            // step from JS can overwrite its native transform after the jump.
            const jump = source.jump;
            if (jump && (previousHeader !== jump.index || source.origin.stickyIndex !== jump.index)) {
                ctx.syncStickyOffset?.(nativeOffset);
            }
        }
        if (notify) state.props.onScroll?.(event as any);
        return;
    }

    // An animated request corrects its range on completion; snapping here would cut its motion.
    if (
        !state.props.hasExternalScroll &&
        state.scrollingTo &&
        !state.scrollingTo.animated &&
        state.scrollingTo.offset >= newScroll
    ) {
        const maxOffset = clampScrollOffset(ctx, newScroll, state.scrollingTo);
        if (newScroll !== maxOffset && Math.abs(newScroll - maxOffset) > 1) {
            // When JS state is already at this end, the instant scroll is in flight and this event predates it,
            // so re-sending would only duplicate the native command. Initial scrolls may not have dispatched yet.
            if (state.scrollingTo.isInitialScroll || Math.abs(state.scroll - maxOffset) > 1) {
                // If the scroll is past the end for some reason, clamp it to the end
                scrollTo(ctx, {
                    forceScroll: true,
                    isInitialScroll: true,
                    noScrollingTo: true,
                    offset: maxOffset,
                });
            }

            return;
        }
    }

    const didInteract =
        newScroll !== state.scroll && state.didFinishInitialScroll && !state.scrollingTo && !state.ignoreScrollFromMVCP;
    state.scrollPending = newScroll;
    const preparation = !Platform.isWeb ? state.scrollPreparation : undefined;
    if (
        preparation?.landing !== undefined &&
        (newScroll - preparation.landing) * Math.sign(preparation.landing - preparation.source) >= -1
    ) {
        preparation.release(false);
        state.scrollForNextCalculateItemsInView = undefined;
    }
    if (
        target?.approachOffset !== undefined &&
        newScroll !== state.scroll &&
        !state.scheduledWork.has(WorkKey.preparedScroll)
    ) {
        target.approachOffset = undefined;
        state.scrollTargetPinnedRange = undefined;
        state.scrollForNextCalculateItemsInView = undefined;
    }
    if (target?.sourceViewport) {
        // Keep the same viewport through repeated native echoes. Each echo
        // can reschedule the frame that confirms completion.
        if (
            !Platform.isWeb &&
            Platform.OS === "ios" &&
            target.sourceViewport.jump &&
            !(state.observeNativeWindow && target.isScrollToEnd) &&
            !target.animated &&
            Math.abs(newScroll - state.scroll) <= 1
        ) {
            target.deferJumpBuffer = true;
        }
        target.sourceViewport = undefined;
        ctx.syncStickyOffset?.(nativeOffset);
    }

    // Every pass this event runs anchors on rows rendered before it, not on rows a nested pass just placed.
    state.scrollInputRange = { endBuffered: state.endBuffered, startBuffered: state.startBuffered };
    updateScroll(ctx, newScroll, insetChanged, {
        canRebaseVelocity,
        fromNativeScrollEvent: true,
        nativeGeometryChanged,
        nativeGeometryKeepsVelocity: contentResizedOnly,
        nativeTimestamp: Platform.isWeb ? undefined : event.nativeEvent.timestamp,
        previousNativeScroll,
    });
    if (didInteract) recordViewabilityInteraction(ctx);
    state.scrollInputRange = undefined;
    trackInitialScrollNativeProgress(state, newScroll);
    clearFinishedBootstrapInitialScrollTargetIfMovedAway(ctx, newScroll, nativeGeometryChanged);

    if (state.scrollingTo) {
        checkFinishedScroll(ctx);
    }

    if (notify && state.props.onScroll) {
        if (shouldDeferPublicOnScroll(state)) {
            state.deferredPublicOnScrollEvent = cloneScrollEvent(event);
        } else {
            state.props.onScroll(event as any);
        }
    }
}
