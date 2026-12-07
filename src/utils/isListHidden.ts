import type { LooseView } from "@/platform/scrollview-types";
import type { StateContext } from "@/state/state";

// Fabric measures every view under a display: none ancestor, such as a hidden tab, as 0×0
// and sends it no onLayout events until it is shown. Returns undefined when the scroller
// cannot be measured synchronously, as before its ref attaches or on web.
export function isListHidden(ctx: StateContext) {
    let isHidden: boolean | undefined;
    (ctx.state.refScroller.current as LooseView | null)?.measure?.((_x, _y, width, height) => {
        isHidden = width === 0 && height === 0;
    });
    return isHidden;
}
