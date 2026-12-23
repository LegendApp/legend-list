import * as React from "react";
import type { View, ViewProps } from "react-native";

import type { TypedForwardRef, TypedMemo } from "@/types.internal";
import { createContext, memo, useCallback, useContext } from "./reactHooks";

type PositionState = {
    state: { layoutAdjustmentEpoch: number; scrollingTo: boolean };
    identity: string;
    position: number;
    ready: boolean;
    active: boolean;
};
const PositionContext = createContext<PositionState | null>(null);
const useStateContext = () => useContext(PositionContext)!;
const peek$ = (ctx: PositionState, _key: `containerItemKey${number}`) => ctx.identity;

function useCombinedRef<T>(first?: React.Ref<T>, second?: React.Ref<T>) {
    return useCallback(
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
    nativeMomentum: true,
    POSITION_OUT_OF_VIEW: -1e6,
    peek$,
    typedForwardRef: React.forwardRef as TypedForwardRef,
    typedMemo: memo as TypedMemo,
    useArr$(
        keys: [
            `containerPosition${number}`,
            `containerLayoutReady${number}`,
            "isScrollActive" | `containerItemKey${number}`,
        ],
    ) {
        const { position, ready, active, identity } = useStateContext();
        return [position, ready, keys[2] === "isScrollActive" ? active : identity] as const;
    },
    useCombinedRef,
    useStateContext,
};
export type PositionComponent = React.ComponentType<
    Omit<ViewProps, "id"> & {
        id: number;
        horizontal: boolean;
        refView: React.Ref<React.ComponentRef<typeof View>>;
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
    refView: React.Ref<React.ComponentRef<typeof View>>;
}) {
    const value = { active, identity, position, ready, state: { layoutAdjustmentEpoch: epoch, scrollingTo: moving } };
    return (
        <PositionContext.Provider value={value}>
            <Component {...props} horizontal={horizontal} id={id} refView={refView} />
        </PositionContext.Provider>
    );
}
