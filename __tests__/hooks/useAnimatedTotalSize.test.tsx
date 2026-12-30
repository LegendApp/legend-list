import { describe, expect, it, spyOn } from "bun:test";
import "../setup";

import * as React from "react";
import { Animated } from "react-native";

import { useAnimatedTotalSize } from "../../src/hooks/useAnimatedTotalSize";
import { type StateContext, StateProvider, set$, useStateContext } from "../../src/state/state";
import TestRenderer, { act } from "../helpers/testRenderer";

function mountProbe({
    duringLayout,
    strict = false,
}: {
    duringLayout?: (ctx: StateContext) => void;
    strict?: boolean;
} = {}) {
    let ctx: StateContext;
    const setValue = spyOn(Animated.Value.prototype, "setValue");

    function Child() {
        const childCtx = useStateContext();
        React.useLayoutEffect(() => duringLayout?.(childCtx), [childCtx]);
        return null;
    }

    function Probe({ enabled }: { enabled: boolean }) {
        ctx = useStateContext();
        useAnimatedTotalSize(enabled);
        return <Child />;
    }

    function tree(enabled: boolean) {
        const content = (
            <StateProvider>
                <Probe enabled={enabled} />
            </StateProvider>
        );
        return strict ? <React.StrictMode>{content}</React.StrictMode> : content;
    }

    let renderer: TestRenderer.ReactTestRenderer;
    act(() => {
        renderer = TestRenderer.create(tree(true));
    });
    return {
        ctx: ctx!,
        setValue,
        unmount() {
            act(() => renderer.unmount());
        },
        update(enabled: boolean) {
            act(() => renderer.update(tree(enabled)));
        },
    };
}

describe("useAnimatedTotalSize", () => {
    it.each([false, true])("does not rewrite an unchanged initial value (strict: %s)", (strict) => {
        const probe = mountProbe({ strict });
        try {
            expect(probe.setValue).not.toHaveBeenCalled();
            probe.update(true);
            expect(probe.setValue).not.toHaveBeenCalled();
            expect(probe.ctx.listeners.get("totalSize")?.size).toBe(1);
        } finally {
            probe.unmount();
        }
        expect(probe.ctx.listeners.get("totalSize")?.size).toBe(0);
    });

    it("resyncs changes between render and subscription", () => {
        const probe = mountProbe({ duringLayout: (ctx) => set$(ctx, "totalSize", 125) });
        try {
            expect(probe.setValue.mock.calls).toEqual([[125]]);
        } finally {
            probe.unmount();
        }
    });

    it("only tracks changes while anchored end space is enabled", () => {
        const probe = mountProbe();
        try {
            set$(probe.ctx, "totalSize", 50);
            set$(probe.ctx, "totalSize", 50);
            probe.update(false);
            expect(probe.ctx.listeners.get("totalSize")?.size).toBe(0);
            set$(probe.ctx, "totalSize", 150);
            probe.update(true);
            set$(probe.ctx, "totalSize", 250);
            expect(probe.setValue.mock.calls).toEqual([[50], [250]]);
        } finally {
            probe.unmount();
        }
    });
});
