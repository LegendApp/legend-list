import { peek$, type StateContext } from "@/state/state";

/** Android content stays tall until the measured end, its height and its offset can arrive in one commit. */
export function isReservingInitialEnd(ctx: StateContext) {
    return peek$(ctx, "initialEndOffset") === null;
}
