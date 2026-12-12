import { getLayoutOffset } from "@/core/layoutAccessors";
import { getContentSize } from "@/state/getContentSize";
import { type StateContext, set$ } from "@/state/state";
import { getNativeHorizontalRTLScrollType, isHorizontalRTL, toNativeHorizontalOffset } from "@/utils/rtl";

export function updateSnapToOffsets(ctx: StateContext) {
    const state = ctx.state;
    const indices = state.props.snapToIndices!;
    const runtime = state.layoutStoreRuntime;
    const { scrollLength } = state;
    const rtlMode = isHorizontalRTL(state) ? getNativeHorizontalRTLScrollType(state) : undefined;
    const contentSize = rtlMode ? getContentSize(ctx, false) : undefined;
    if (runtime) {
        const { snap, store } = runtime;
        if (
            snap &&
            snap.indices === indices &&
            snap.version === store.offsetVersion &&
            snap.contentSize === contentSize &&
            snap.scrollLength === scrollLength &&
            snap.rtlMode === rtlMode
        )
            return;
        runtime.snap = { contentSize, indices, rtlMode, scrollLength, version: store.offsetVersion };
    }
    const snapToOffsets: number[] = Array<number>(indices.length);

    for (let i = 0; i < indices.length; i++) {
        const index = indices[i];
        const logicalOffset = getLayoutOffset(ctx, index);
        snapToOffsets[i] =
            logicalOffset === undefined
                ? (undefined as unknown as number)
                : toNativeHorizontalOffset(state, logicalOffset, contentSize);
    }

    set$(ctx, "snapToOffsets", snapToOffsets);
}
