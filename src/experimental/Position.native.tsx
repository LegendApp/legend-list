import * as React from "react";
import type { View, ViewProps } from "react-native";

type PositionState = {
    state: { layoutAdjustmentEpoch: number; scrollingTo: boolean };
    values: Record<string, string | number | boolean>;
};
const PositionContext = React.createContext<PositionState | null>(null);
const useStateContext = () => React.useContext(PositionContext)!;
const peek$ = (ctx: PositionState, key: string) => ctx.values[key];

function useCombinedRef<T>(first?: React.Ref<T>, second?: React.Ref<T>) {
    return React.useCallback(
        (node: T | null) => {
            for (const ref of [first, second]) {
                if (typeof ref === "function") ref(node);
                else if (ref) ref.current = node;
            }
        },
        [first, second],
    );
}

// Keep the existing wrapper contract local to animated rows. The viewport owns all row positions.
export const internal = {
    POSITION_OUT_OF_VIEW: -1e6,
    peek$,
    typedForwardRef: React.forwardRef,
    typedMemo: React.memo,
    useArr$(keys: string[]) {
        const ctx = useStateContext();
        return keys.map((key) => peek$(ctx, key));
    },
    useCombinedRef,
    useStateContext,
};
export type PositionComponent = React.ComponentType<
    Omit<ViewProps, "id"> & {
        id: number;
        horizontal: boolean;
        refView: React.Ref<View>;
    }
>;
export function Position({
    component: Component,
    id,
    position,
    identity,
    horizontal,
    ready,
    active,
    epoch,
    moving,
    refView,
    ...props
}: Omit<ViewProps, "id"> & {
    component: PositionComponent;
    id: number;
    position: number;
    identity: string;
    horizontal: boolean;
    ready: boolean;
    active: boolean;
    epoch: number;
    moving: boolean;
    refView: React.Ref<View>;
}) {
    const value = {
        state: { layoutAdjustmentEpoch: epoch, scrollingTo: moving },
        values: {
            [`containerItemKey${id}`]: identity,
            [`containerLayoutReady${id}`]: ready,
            [`containerPosition${id}`]: position,
            isScrollActive: active,
        },
    };
    return (
        <PositionContext.Provider value={value}>
            <Component {...props} horizontal={horizontal} id={id} refView={refView} />
        </PositionContext.Provider>
    );
}
