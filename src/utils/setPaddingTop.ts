import { Signal } from "@/state/Signal";
import { peek$, type StateContext, set$ } from "@/state/state";

export function setPaddingTop(ctx: StateContext, { stylePaddingTop }: { stylePaddingTop?: number }) {
    const state = ctx.state;
    if (stylePaddingTop !== undefined) {
        const prevStylePaddingTop = peek$(ctx, Signal.stylePaddingTop) || 0;
        if (stylePaddingTop < prevStylePaddingTop) {
            // If reducing top padding then we need to make sure the ScrollView doesn't
            // scroll itself because the height reduced.
            // First add the padding to the total size so that the total height in the ScrollView
            // doesn't change
            let prevTotalSize = peek$(ctx, "totalSize") || 0;
            set$(ctx, "totalSize", prevTotalSize + prevStylePaddingTop);
            state.timeoutSetPaddingTop = setTimeout(() => {
                prevTotalSize = peek$(ctx, "totalSize") || 0;
                set$(ctx, "totalSize", prevTotalSize - prevStylePaddingTop);
            }, 16);
        }

        // Now set the padding
        set$(ctx, Signal.stylePaddingTop, stylePaddingTop);
    }
}
