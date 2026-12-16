import { IsNewArchitecture } from "@/constants-platform";
import { Platform } from "@/platform/Platform";
import { peek$, type StateContext, set$ } from "@/state/state";

/**
 * Native scroll corrections land in the same mount as the commit that requests them. With item layout
 * animations, the containers move by the same amount in that commit, so rows the correction holds in place
 * keep their frames and only rows it moves on screen run a layout transition.
 */
export function moveContainersWithScroll(ctx: StateContext, delta: number) {
    if (Platform.OS !== "web" && IsNewArchitecture && ctx.state.props.hasItemLayoutAnimationInternal && delta) {
        set$(ctx, "containersOffset", (peek$(ctx, "containersOffset") || 0) + delta);
    }
}
