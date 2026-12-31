import * as React from "react";
import type { View, ViewProps } from "react-native";

import {
    createContext,
    createElement,
    memo,
    useCallback,
    useContext,
    useLayoutEffect,
    useRef,
} from "@/hooks/reactHooks";
import type { TypedForwardRef, TypedMemo } from "@/viewportTypes";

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
    component,
    value,
    refView,
    ...props
}: Omit<React.ComponentProps<PositionComponent>, "refView"> & {
    component: PositionComponent;
    refView: ((node: React.ComponentRef<typeof View> | null) => void) | null;
    value: PositionState;
}) {
    // Reanimated never calls a ref callback that replaces the first one, so a row that moved to
    // another index would keep its old one.
    const node = useRef<React.ComponentRef<typeof View>>(null);
    useLayoutEffect(() => {
        refView?.(node.current);
        return () => refView?.(null);
    }, [refView, component]);
    return createElement(PositionContext.Provider, { value }, createElement(component, { ...props, refView: node }));
}
