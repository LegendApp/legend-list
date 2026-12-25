import { resetLayoutIdentities } from "@/core/layoutStoreLifecycle";
import type { InternalState } from "@/types.internal";

export function resetLayoutCachesForDataChange(state: InternalState) {
    state.layout?.clearKnownSizes();
    resetLayoutIdentities(state);
}
