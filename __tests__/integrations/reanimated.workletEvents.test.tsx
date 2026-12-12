import { beforeEach, describe, expect, it, mock } from "bun:test";
import "../setup";

import * as React from "react";

import { getStickyPushLimit } from "../../src/components/stickyPositionUtils";
import { POSITION_OUT_OF_VIEW } from "../../src/constants";
import { IsNewArchitecture } from "../../src/constants-platform";
import { useCombinedRef } from "../../src/hooks/useCombinedRef";
import { useStableRenderComponent } from "../../src/hooks/useStableRenderComponent";
import { peek$, useArr$, useStateContext } from "../../src/state/state";
import { typedMemo } from "../../src/types.internal";
import { getComponent } from "../../src/utils/getComponent";
import { Platform } from "../__mocks__/react-native";
import { registerReanimatedModuleMock } from "../__mocks__/reanimated";
import TestRenderer, { act } from "../helpers/testRenderer";

let lastLegendListProps: any;
let legendListRenders = 0;

const LegendListMock = React.forwardRef(function LegendListStub(props: any, ref: React.Ref<any>) {
    lastLegendListProps = props;
    legendListRenders++;
    // Attaching the ref triggers AnimatedLegendList's mount-time setLegendList, like the real list.
    React.useImperativeHandle(ref, () => ({ getState: () => ({ scroll: 21.714 }) }), []);
    return null;
});

function dummyListener() {}

// Mirrors Reanimated's PropsFilter: native worklet handlers become an empty listener per event name.
const createAnimatedComponentMock = (Component: React.ComponentType<any>) =>
    React.forwardRef(function AnimatedComponentStub(props: any, ref) {
        const filtered: Record<string, unknown> = {};
        for (const key in props) {
            const handler = props[key]?.workletEventHandler;
            if (handler) {
                for (const name of handler.eventNames.length > 0 ? handler.eventNames : [key]) {
                    filtered[name] = "listeners" in handler ? handler.listeners[name] : dummyListener;
                }
            } else {
                filtered[key] = props[key];
            }
        }
        return <Component {...filtered} ref={ref} />;
    });

const registerLegendListModuleMock = () =>
    mock.module("@legendapp/list/react-native", () => ({
        internal: {
            getComponent,
            getStickyPushLimit,
            IsNewArchitecture,
            POSITION_OUT_OF_VIEW,
            peek$,
            typedMemo,
            useArr$,
            useCombinedRef,
            useStableRenderComponent,
            useStateContext,
        },
        LegendList: LegendListMock,
    }));

function deferUIWorklets() {
    const deliveries: (() => void)[] = [];
    registerReanimatedModuleMock({
        createAnimatedComponent: createAnimatedComponentMock,
        runOnUI:
            (worklet: (...args: any[]) => void) =>
            (...args: any[]) =>
                deliveries.push(() => worklet(...args)),
    });
    return deliveries;
}

beforeEach(() => {
    lastLegendListProps = undefined;
    legendListRenders = 0;
    registerLegendListModuleMock();
    registerReanimatedModuleMock({ createAnimatedComponent: createAnimatedComponentMock });
});

describe("AnimatedLegendList worklet event handlers", () => {
    it.each([
        ["remove", "before"],
        ["replace", "before"],
        ["attach", "layout"],
        ["remove", "layout"],
        ["replace", "layout"],
        ["remove", "after"],
        ["replace", "after"],
    ])("preserves Android momentum when callers %s the offset (movement %s)", async (mode, phase) => {
        const originalPlatform = Platform.OS;
        Platform.OS = "android";
        let renderer: any;
        try {
            const deliveries = deferUIWorklets();
            const { AnimatedLegendList } = await import("../../src/integrations/reanimated?worklet-offset-handoff");
            const worklet = mock(() => {});
            const props = {
                data: ["a"],
                onScroll: { workletEventHandler: { eventNames: ["onScroll", "onMomentumScrollEnd"], worklet } } as any,
                renderItem: () => null,
            };
            const supplied = mode === "attach" ? undefined : { value: -1 };
            const next = mode === "remove" ? undefined : { value: -2 };
            let tracker: { value: number };
            function Parent({ changed }: { changed: boolean }) {
                const target = changed ? next : supplied;
                React.useLayoutEffect(() => {
                    // The old native subscription is still live until passive effects run.
                    if (changed && phase === "layout") tracker.value = 100;
                }, [changed]);
                return <AnimatedLegendList {...props} sharedValues={target && { scrollOffset: target as any }} />;
            }
            act(() => {
                renderer = TestRenderer.create(<Parent changed={false} />);
            });
            tracker = lastLegendListProps.renderScrollComponent({ ref: null }).props.scrollOffset;
            if (supplied) expect(supplied.value).toBe(21.714);
            // JS is behind the UI when the target changes.
            tracker.value = phase === "layout" ? 95 : 100;
            act(() => {
                renderer.update(<Parent changed />);
            });
            const active = lastLegendListProps.renderScrollComponent({ ref: null }).props.scrollOffset;
            // A native movement can beat the next queued batch of worklets.
            if (phase === "after") active.value = 0;
            lastLegendListProps.onProgrammaticMomentumInternal("onMomentumScrollEnd", {
                contentOffset: { x: 0, y: 21.714 },
            });
            for (const deliver of deliveries) deliver();
            const expected = phase === "after" ? 0 : 100;
            expect(worklet).toHaveBeenCalledWith({
                contentOffset: { x: 0, y: expected },
                eventName: "onMomentumScrollEnd",
            });
            if (next) expect(next.value).toBe(expected);
            if (supplied) expect(supplied.value).toBe(phase === "layout" ? 95 : 100);
        } finally {
            act(() => renderer?.unmount());
            Platform.OS = originalPlatform;
        }
    });

    it.each([false, true])(
        "uses the latest UI offset when Android momentum delivery lags (horizontal %s)",
        async (horizontal) => {
            const originalPlatform = Platform.OS;
            Platform.OS = "android";
            try {
                const deliveries = deferUIWorklets();
                const { AnimatedLegendList } = await import("../../src/integrations/reanimated?worklet-events-android");
                const onMomentumScrollEnd = mock(() => {});
                const handler = { eventNames: ["onScroll", "onMomentumScrollEnd"], worklet: mock(() => {}) };
                const shared = { value: 21.714 };
                act(() => {
                    TestRenderer.create(
                        <AnimatedLegendList
                            data={["a"]}
                            horizontal={horizontal}
                            onMomentumScrollEnd={onMomentumScrollEnd}
                            onScroll={{ workletEventHandler: handler } as any}
                            renderItem={() => null}
                            sharedValues={horizontal ? { scrollOffset: shared as any } : undefined}
                        />,
                    );
                });
                expect(legendListRenders).toBe(1);
                expect(lastLegendListProps.onMomentumScrollEnd).toBe(onMomentumScrollEnd);
                const dispatch = lastLegendListProps.onProgrammaticMomentumInternal;
                const contentOffset = (value: number) => (horizontal ? { x: value, y: 0 } : { x: 0, y: value });
                const event = { contentOffset: contentOffset(21.714), zoomScale: 1 };
                dispatch("onMomentumScrollBegin", event);
                expect(deliveries).toHaveLength(0);
                handler.worklet = mock(() => {});
                dispatch("onMomentumScrollEnd", event);
                const offset = lastLegendListProps.renderScrollComponent({ ref: null }).props.scrollOffset;
                expect(offset).toBeDefined();
                if (horizontal) expect(shared.value).toBe(offset.value);
                offset.value = 86.476;
                if (horizontal) expect(shared.value).toBe(86.476);
                expect(deliveries).toHaveLength(1);
                deliveries[0]();
                expect(handler.worklet).toHaveBeenCalledWith({
                    ...event,
                    contentOffset: contentOffset(86.476),
                    eventName: "onMomentumScrollEnd",
                });
                const interrupted = dispatch("onMomentumScrollEnd", event, true);
                expect(interrupted).toEqual({ ...event, contentOffset: contentOffset(86.476) });
                expect(dispatch("onMomentumScrollEnd", interrupted, true)).toBeUndefined();
                expect(event.contentOffset).toEqual(contentOffset(21.714));
                expect(onMomentumScrollEnd).not.toHaveBeenCalled();
            } finally {
                Platform.OS = originalPlatform;
            }
        },
    );

    it.each(["scroll", "begin", "none"])(
        "only tracks Android interruptions for JS when the UI observes motion (worklet %s)",
        async (mode) => {
            const originalPlatform = Platform.OS;
            Platform.OS = "android";
            try {
                const deliveries = deferUIWorklets();
                const { AnimatedLegendList } = await import("../../src/integrations/reanimated?worklet-events-android");
                const eventNames = mode === "begin" ? ["onScroll", "onMomentumScrollBegin"] : ["onScroll"];
                const handler = { eventNames, worklet: mock(() => {}) };
                act(() => {
                    TestRenderer.create(
                        <AnimatedLegendList
                            data={["a"]}
                            onMomentumScrollEnd={() => {}}
                            onScroll={mode === "none" ? () => {} : ({ workletEventHandler: handler } as any)}
                            renderItem={() => null}
                        />,
                    );
                });
                const offset = lastLegendListProps.renderScrollComponent({ ref: null }).props.scrollOffset;
                if (mode === "none") {
                    expect(offset).toBeUndefined();
                    expect(lastLegendListProps.onProgrammaticMomentumInternal).toBeUndefined();
                    return;
                }
                expect(offset).toBeDefined();
                offset.value = 86.476;
                const end = lastLegendListProps.onProgrammaticMomentumInternal(
                    "onMomentumScrollEnd",
                    { contentOffset: { x: 0, y: 21.714 } },
                    true,
                );
                expect(end?.contentOffset).toEqual({ x: 0, y: 86.476 });
                expect(deliveries).toHaveLength(0);
            } finally {
                Platform.OS = originalPlatform;
            }
        },
    );

    it("does not forward Reanimated's placeholder listeners for native worklet handlers to LegendList", async () => {
        const { AnimatedLegendList } = await import("../../src/integrations/reanimated?worklet-events-native");
        const onMomentumScrollEnd = () => {};

        act(() => {
            TestRenderer.create(
                <AnimatedLegendList
                    data={[{ id: "a" }]}
                    estimatedItemSize={10}
                    onMomentumScrollEnd={onMomentumScrollEnd}
                    onScroll={{ workletEventHandler: { eventNames: ["onScroll", "onScrollEndDrag"] } } as any}
                    renderItem={() => null}
                    scrollEventThrottle={16}
                />,
            );
        });

        expect(legendListRenders).toBe(1);
        expect(lastLegendListProps.onScroll).toBeUndefined();
        expect(lastLegendListProps.onScrollEndDrag).toBeUndefined();
        expect(lastLegendListProps.onMomentumScrollEnd).toBe(onMomentumScrollEnd);
        expect(lastLegendListProps.scrollEventThrottle).toBe(16);
    });

    it("keeps JS listeners from web worklet handlers", async () => {
        const { AnimatedLegendList } = await import("../../src/integrations/reanimated?worklet-events-web");
        const listener = () => {};

        act(() => {
            TestRenderer.create(
                <AnimatedLegendList
                    data={[{ id: "a" }]}
                    estimatedItemSize={10}
                    onScroll={
                        { workletEventHandler: { eventNames: ["onScroll"], listeners: { onScroll: listener } } } as any
                    }
                    renderItem={() => null}
                />,
            );
        });

        expect(lastLegendListProps.onScroll).toBe(listener);
        expect(lastLegendListProps.onProgrammaticMomentumInternal).toBeUndefined();
    });
});
