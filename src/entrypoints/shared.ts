import { LegendList as LegendListImpl } from "@/components/LegendList";
import { POSITION_OUT_OF_VIEW } from "@/constants";
import { useCombinedRef } from "@/hooks/useCombinedRef";
import { peek$, useArr$, useStateContext } from "@/state/state";
import { typedForwardRef, typedMemo } from "@/types.internal";

export const LegendListRuntime = LegendListImpl;

// Internal bridge exports used by integration entrypoints to avoid duplicating local modules.
/** @internal */
export const internal = {
    POSITION_OUT_OF_VIEW,
    peek$,
    typedForwardRef,
    typedMemo,
    useArr$,
    useCombinedRef,
    useStateContext,
} as const;

export {
    useAdaptiveRender,
    useAdaptiveRenderChange,
    useIsLastItem,
    useListScrollSize,
    useRecyclingEffect,
    useRecyclingState,
    useSyncLayout,
    useViewability,
    useViewabilityAmount,
} from "@/state/ContextContainer";
