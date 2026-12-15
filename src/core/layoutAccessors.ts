import type { LayoutStore } from "@/core/LayoutStore";
import type { StateContext } from "@/state/state";

export function getLayoutOffset(ctx: StateContext, index: number | undefined) {
    return getLayoutOffsetForStore(ctx.state.layoutStoreRuntime?.store, index);
}

export function getLayoutSize(ctx: StateContext, index: number | undefined) {
    return getLayoutSizeForStore(ctx.state.layoutStoreRuntime?.store, index);
}

export function getLayoutSizeForStore(store: LayoutStore | undefined, index: number | undefined) {
    return store?.hasIndex(index) ? store.getSize(index) : undefined;
}

export function getLayoutOffsetForStore(store: LayoutStore | undefined, index: number | undefined) {
    return store?.hasIndex(index) ? store.getOffset(index) : undefined;
}
