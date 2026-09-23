import { MVCP_POSITION_EPSILON } from "@/constants";
import { getAdjustAfterShrinkClamp, getContentInsetTop, getScrollRangeEnd } from "@/core/clampScrollOffset";
import { Platform } from "@/platform/Platform";
import { peek$, type StateContext, set$ } from "@/state/state";
import type { Insets } from "@/types.base";
import { checkThresholds } from "@/utils/checkThresholds";
import { requestAdjust } from "@/utils/requestAdjust";
import { maybeUpdateAnchoredEndSpace } from "./updateAnchoredEndSpace";
import { getAlignItemsAtEndPadding, updateContentMetricsState } from "./updateContentMetricsState";

/*
 * onLayout sizes are snapped to physical pixels, so a size that is not a whole
 * number of pixels alternates between two values from one layout to the next.
 */
const SUBPIXEL_SIZE_EPSILON = 1;

function setContentLengthSignal(ctx: StateContext, signalName: "footerSize" | "headerSize", size: number) {
    const didChange = Math.abs((peek$(ctx, signalName) ?? 0) - size) >= SUBPIXEL_SIZE_EPSILON;

    if (didChange) {
        set$(ctx, signalName, size);
        updateContentMetricsState(ctx);
    }

    return didChange;
}

function shouldAdjustForHeaderSizeChange(ctx: StateContext, previousHeaderSize: number, diff: number, padding: number) {
    const { didContainersLayout, didFinishInitialScroll, props, scroll, scrollingTo } = ctx.state;
    const leadingPadding = props.horizontal ? props.stylePaddingLeft : props.stylePaddingTop;
    let previousHeaderEnd = (leadingPadding || 0) + previousHeaderSize;
    if (Platform.OS !== "web") {
        // Flex-end positions the header itself. Only compensate layouts with a known header position.
        if (props.alignItemsAtEnd && !props.alignItemsAtEndPaddingEnabled) return false;
        const start = -getContentInsetTop(ctx);
        if (previousHeaderSize === 0 && padding > 0) previousHeaderEnd = start;
        else if (scroll <= start + MVCP_POSITION_EPSILON) return false;
    }

    return (
        props.maintainVisibleContentPosition.size &&
        didContainersLayout &&
        didFinishInitialScroll &&
        !scrollingTo &&
        scroll >= previousHeaderEnd - MVCP_POSITION_EPSILON &&
        Math.abs(diff) > MVCP_POSITION_EPSILON
    );
}

export function setHeaderSize(ctx: StateContext, size: number) {
    const { state } = ctx;
    const previousHeaderSize = peek$(ctx, "headerSize") || 0;
    const didChange = previousHeaderSize !== size;
    const hasBaseline = state.didMeasureHeader || previousHeaderSize > MVCP_POSITION_EPSILON;

    if (didChange) {
        const previousPadding = Platform.OS === "web" ? 0 : getAlignItemsAtEndPadding(ctx);
        set$(ctx, "headerSize", size);
        updateContentMetricsState(ctx);

        // Native MVCP anchors to an absolute view that doesn't move with the header.
        const diff = size - previousHeaderSize;
        if (hasBaseline && shouldAdjustForHeaderSizeChange(ctx, previousHeaderSize, diff, previousPadding)) {
            if (Platform.OS === "web") {
                requestAdjust(ctx, diff);
            } else {
                // Animated end-follow can defer applying the new padding.
                const shift = diff + getAlignItemsAtEndPadding(ctx) - previousPadding;
                const adjustment =
                    shift < 0
                        ? getAdjustAfterShrinkClamp(ctx, shift)
                        : Math.min(shift, Math.max(0, getScrollRangeEnd(ctx) - state.scroll));
                requestAdjust(ctx, adjustment, "item-size");
            }
        }
    }

    state.didMeasureHeader = true;
    if (didChange) checkThresholds(ctx);
}

export function setFooterSize(ctx: StateContext, size: number) {
    const didChange = setContentLengthSignal(ctx, "footerSize", size);
    if (didChange) {
        maybeUpdateAnchoredEndSpace(ctx);
        checkThresholds(ctx);
    }
    return didChange;
}

function areInsetsEqual(left: Partial<Insets> | null | undefined, right: Partial<Insets> | null | undefined) {
    return (
        (left?.top ?? 0) === (right?.top ?? 0) &&
        (left?.bottom ?? 0) === (right?.bottom ?? 0) &&
        (left?.left ?? 0) === (right?.left ?? 0) &&
        (left?.right ?? 0) === (right?.right ?? 0)
    );
}

export function setContentInsetOverride(ctx: StateContext, inset: Partial<Insets> | null | undefined) {
    const { state } = ctx;
    const previousInset = state.contentInsetOverride;
    const nextInset = inset ?? undefined;
    const didChange = !areInsetsEqual(previousInset, nextInset);
    state.contentInsetOverride = nextInset;

    if (didChange) {
        if (Platform.OS !== "web" && state.props.anchoredEndSpaceOwner === "list") {
            maybeUpdateAnchoredEndSpace(ctx);
        }
        updateContentMetricsState(ctx);
    }

    return didChange;
}
