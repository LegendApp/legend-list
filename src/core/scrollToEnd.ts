import { getDataLength } from "@/core/IndexedData";
import { scrollToIndex } from "@/core/scrollToIndex";
import type { StateContext } from "@/state/state";
import type { ScrollToEndOptions } from "@/types.base";

export function scrollToEnd(ctx: StateContext, options?: ScrollToEndOptions) {
    const index = getDataLength(ctx.state) - 1;
    if (index < 0) return false;

    scrollToIndex(ctx, {
        ...options,
        clampToContentContainerMinSize: true,
        index,
        isScrollToEnd: true,
        viewPosition: 1,
    });
    return true;
}
