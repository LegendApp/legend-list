import { beforeEach, describe, expect, it, mock } from "bun:test";
import "../setup";

import * as React from "react";
import { Animated, Platform } from "react-native";

import { getStickyPushLimit } from "../../src/components/stickyPositionUtils";
import { POSITION_OUT_OF_VIEW } from "../../src/constants";
import { IsNewArchitecture } from "../../src/constants-platform";
import { useCombinedRef } from "../../src/hooks/useCombinedRef";
import { useLatestRef } from "../../src/hooks/useLatestRef";
import { useStableRenderComponent } from "../../src/hooks/useStableRenderComponent";
import { peek$, useArr$, useStateContext } from "../../src/state/state";
import { typedForwardRef, typedMemo } from "../../src/types.internal";
import { getComponent } from "../../src/utils/getComponent";
import { registerReanimatedModuleMock } from "../__mocks__/reanimated";
import TestRenderer, { act } from "../helpers/testRenderer";

type SharedValueMock<T> = {
    get: () => T;
    set: (value: T) => void;
    value: T;
};

let currentLegendListState: {
    activeStickyIndex: number;
    isAtEnd: boolean;
    isAtStart: boolean;
    isNearEnd: boolean;
    isNearStart: boolean;
    isWithinMaintainScrollAtEndThreshold: boolean;
    scroll: number;
};
let lastLegendListProps: any;
let listeners: Map<string, Set<(value: any) => void>>;
let scrollOffsetTrackerCalls: unknown[];

const createSharedValueMock = <T,>(initial: T): SharedValueMock<T> => {
    let current = initial;

    return {
        get: () => current,
        set: (value: T) => {
            current = value;
        },
        get value() {
            return current;
        },
        set value(value: T) {
            current = value;
        },
    };
};

const emitLegendListListener = (name: string, value: any) => {
    if (name in currentLegendListState) {
        (currentLegendListState as Record<string, any>)[name] = value;
    }
    for (const listener of listeners.get(name) ?? []) {
        listener(value);
    }
};

const getLegendListState = () => ({
    ...currentLegendListState,
    listen: (name: string, callback: (value: any) => void) => {
        let listenersForName = listeners.get(name);
        if (!listenersForName) {
            listenersForName = new Set();
            listeners.set(name, listenersForName);
        }

        listenersForName.add(callback);
        return () => listenersForName?.delete(callback);
    },
});

const LegendListMock = React.forwardRef(function LegendListStub(props: any, ref: React.Ref<any>) {
    lastLegendListProps = props;
    React.useImperativeHandle(
        ref,
        () => ({
            getState: getLegendListState,
        }),
        [],
    );
    return null;
});

const ReanimatedScrollViewMock = React.forwardRef(function ReanimatedScrollViewStub(props: any, ref: React.Ref<any>) {
    return React.createElement("reanimated-scroll-view", { ...props, ref });
});

const createAnimatedComponentMock = <T extends React.ComponentType<any>>(Component: T): T => Component;
const createReanimatedOverrides = () => {
    const shared = {
        createAnimatedComponent: createAnimatedComponentMock,
        isWorkletFunction: () => false,
        runOnJS:
            (fn: (...args: any[]) => void) =>
            (...args: any[]) =>
                fn(...args),
        ScrollView: ReanimatedScrollViewMock,
        useAnimatedProps: (updater: () => unknown) => updater,
        useAnimatedRef: () => React.useRef(null),
        useAnimatedScrollHandler: (handler: any) => {
            if (typeof handler === "function") {
                return handler;
            }

            return {
                __invoke: (event: unknown) => handler?.onScroll?.(event),
                workletEventHandler: {},
            };
        },
        useAnimatedStyle: (updater: () => unknown) => updater(),
        useComposedEventHandler: (handlers: any[]) => (event: unknown) => {
            for (const handler of handlers) {
                if (!handler) {
                    continue;
                }

                if (typeof handler === "function") {
                    handler(event);
                    continue;
                }

                if (typeof handler.__invoke === "function") {
                    handler.__invoke(event);
                }
            }
        },
        useScrollViewOffset: (_ref: unknown, scrollOffset: unknown) => {
            // Reanimated binds the supplied offset for the lifetime of this hook.
            scrollOffsetTrackerCalls.push(React.useRef(scrollOffset).current);
        },
        useSharedValue: createSharedValueMock,
        View: (props: any) => React.createElement("reanimated-view", props),
    };

    return shared;
};

function registerLegendListModuleMock(isNewArchitecture = IsNewArchitecture) {
    mock.module("@legendapp/list/react-native", () => ({
        internal: {
            getComponent,
            getStickyPushLimit,
            IsNewArchitecture: isNewArchitecture,
            POSITION_OUT_OF_VIEW,
            peek$,
            typedForwardRef,
            typedMemo,
            useArr$,
            useCombinedRef,
            useLatestRef,
            useStableRenderComponent,
            useStateContext,
        },
        LegendList: LegendListMock,
    }));
}

registerLegendListModuleMock();

beforeEach(() => registerReanimatedModuleMock(createReanimatedOverrides()));

describe("AnimatedLegendList sharedValues integration", () => {
    beforeEach(() => {
        currentLegendListState = {
            activeStickyIndex: -1,
            isAtEnd: false,
            isAtStart: false,
            isNearEnd: false,
            isNearStart: false,
            isWithinMaintainScrollAtEndThreshold: false,
            scroll: 144,
        };
        lastLegendListProps = undefined;
        listeners = new Map();
        scrollOffsetTrackerCalls = [];
        registerLegendListModuleMock();
    });

    it("hydrates semantic shared values, seeds scrollOffset, and forwards it to the bridge", async () => {
        const { AnimatedLegendList } = await import("../../src/integrations/reanimated?shared-values-initial");
        const sharedValues = {
            activeStickyIndex: createSharedValueMock(99),
            isAtEnd: createSharedValueMock(true),
            isAtStart: createSharedValueMock(true),
            isNearEnd: createSharedValueMock(true),
            isNearStart: createSharedValueMock(true),
            isWithinMaintainScrollAtEndThreshold: createSharedValueMock(true),
            scrollOffset: createSharedValueMock(0),
        };

        act(() => {
            TestRenderer.create(
                <AnimatedLegendList
                    data={[{ id: "a" }]}
                    estimatedItemSize={10}
                    renderItem={() => null}
                    sharedValues={sharedValues as any}
                />,
            );
        });

        expect(sharedValues.activeStickyIndex.get()).toBe(-1);
        expect(sharedValues.isAtEnd.get()).toBe(false);
        expect(sharedValues.isAtStart.get()).toBe(false);
        expect(sharedValues.isNearEnd.get()).toBe(false);
        expect(sharedValues.isNearStart.get()).toBe(false);
        expect(sharedValues.isWithinMaintainScrollAtEndThreshold.get()).toBe(false);
        expect(sharedValues.scrollOffset.get()).toBe(144);

        const renderedBridge = lastLegendListProps.renderScrollComponent({
            onScroll: undefined,
            ref: null,
        });
        expect(renderedBridge.props.scrollOffset).toBe(sharedValues.scrollOffset);

        act(() => {
            TestRenderer.create(renderedBridge);
        });
        expect(scrollOffsetTrackerCalls).toEqual([sharedValues.scrollOffset]);
    });

    it("preserves the caller’s tracked native offset when sharedValues is recreated after a layout correction", async () => {
        const { AnimatedLegendList } = await import("../../src/integrations/reanimated?sticky-native-offset-rerender");
        const scrollOffset = createSharedValueMock(0);
        const props = {
            data: [{ id: "header" }],
            estimatedItemSize: 36,
            renderItem: () => null,
            stickyHeaderIndices: [0],
        };
        let renderer: any;
        act(() => {
            renderer = TestRenderer.create(<AnimatedLegendList {...props} sharedValues={{ scrollOffset } as any} />);
        });
        let bridge: any;
        act(() => {
            bridge = TestRenderer.create(lastLegendListProps.renderScrollComponent({ ref: null }));
        });
        const scroller = bridge.root.findByType(ReanimatedScrollViewMock);

        // Native tracking owns the visual offset. JS can already include an MVCP correction.
        const nativeScroll = 600;
        scrollOffset.set(nativeScroll);
        currentLegendListState.scroll = nativeScroll + 12;
        act(() => {
            renderer.update(<AnimatedLegendList {...props} sharedValues={{ scrollOffset } as any} />);
        });

        expect(lastLegendListProps.renderScrollComponent({ ref: null }).props.scrollOffset).toBe(scrollOffset);
        expect(scrollOffset.get()).toBe(nativeScroll);

        const replacementScrollOffset = createSharedValueMock(0);
        act(() => {
            renderer.update(
                <AnimatedLegendList {...props} sharedValues={{ scrollOffset: replacementScrollOffset } as any} />,
            );
        });
        expect(replacementScrollOffset.get()).toBe(currentLegendListState.scroll);
        act(() => {
            bridge.update(lastLegendListProps.renderScrollComponent({ ref: null }));
        });
        expect(scrollOffsetTrackerCalls.at(-1)).toBe(replacementScrollOffset);
        expect(bridge.root.findByType(ReanimatedScrollViewMock)).toBe(scroller);
    });

    it("does not track the scroll offset for semantic shared values", async () => {
        const { AnimatedLegendList } = await import("../../src/integrations/reanimated?shared-values-no-scroll-offset");
        const isNearEnd = createSharedValueMock(false);

        act(() => {
            TestRenderer.create(
                <AnimatedLegendList
                    data={[{ id: "a" }]}
                    estimatedItemSize={10}
                    renderItem={() => null}
                    sharedValues={{ isNearEnd } as any}
                />,
            );
        });

        const renderedBridge = lastLegendListProps.renderScrollComponent({ ref: null });
        expect(renderedBridge.props.scrollOffset).toBeUndefined();

        act(() => {
            TestRenderer.create(renderedBridge);
        });
        expect(scrollOffsetTrackerCalls).toEqual([]);
    });

    it("redraws the built-in Android scroll view on the sticky event and respects caller overrides", async () => {
        const initialPlatform = Platform.OS;
        const proto = Animated.Value.prototype as any;
        const interpolate = proto.interpolate;
        proto.interpolate = function (config: object) {
            return { ...config, value: this };
        };
        Platform.OS = "android";
        const { LegendList } = await import("../../src/components/LegendList");
        const { AnimatedLegendList } = await import("../../src/integrations/reanimated?sticky-surface");
        const props = {
            data: ["header"],
            estimatedItemSize: 100,
            recycleItems: true,
            renderItem: () => null,
            stickyHeaderIndices: [0],
        };
        let wrapper!: TestRenderer.ReactTestRenderer;
        let list!: TestRenderer.ReactTestRenderer;
        const surface = () => list.root.findByType(Animated.ScrollView).props;
        try {
            act(() => {
                wrapper = TestRenderer.create(<AnimatedLegendList {...props} />);
            });
            act(() => {
                list = TestRenderer.create(<LegendList {...lastLegendListProps} />);
            });
            const redraw = surface().fadingEdgeLength;
            expect(redraw?.value).toBeInstanceOf(Animated.Value);
            expect(redraw.outputRange).toEqual([0, 0]);
            act(() => list.update(<LegendList {...lastLegendListProps} fadingEdgeLength={14} />));
            expect(surface().fadingEdgeLength).toBe(14);
            act(() =>
                wrapper.update(
                    <AnimatedLegendList
                        {...props}
                        renderScrollComponent={(p) => <ReanimatedScrollViewMock {...p} />}
                    />,
                ),
            );
            act(() => list.update(<LegendList {...lastLegendListProps} />));
            expect(list.root.findByType("reanimated-scroll-view" as any).props.fadingEdgeLength).toBeUndefined();
        } finally {
            Platform.OS = initialPlatform;
            if (interpolate) proto.interpolate = interpolate;
            else delete proto.interpolate;
            act(() => {
                list?.unmount();
                wrapper?.unmount();
            });
        }
    });

    it("uses one native sticky driver without installing another scroll tracker", async () => {
        const { AnimatedLegendList } = await import("../../src/integrations/reanimated?sticky-scroll-offset");
        const props = { data: [{ id: "header" }], estimatedItemSize: 100, renderItem: () => null };
        let renderer!: TestRenderer.ReactTestRenderer;
        act(() => {
            renderer = TestRenderer.create(<AnimatedLegendList {...props} />);
        });
        currentLegendListState.scroll = 950;
        act(() => renderer.update(<AnimatedLegendList {...props} stickyHeaderIndices={[0]} />));
        expect(lastLegendListProps.stickyHeaderIndices).toEqual([0]);
        const bridge = lastLegendListProps.renderScrollComponent({ ref: null });
        expect(bridge.props.scrollOffset).toBeUndefined();
        act(() => {
            TestRenderer.create(bridge);
        });
        expect(scrollOffsetTrackerCalls).toEqual([]);
        act(() => renderer.unmount());
    });

    it("does not inject a public onScroll when scrollEventThrottle is set without onScroll", async () => {
        const { AnimatedLegendList } = await import(
            "../../src/integrations/reanimated?shared-values-throttle-without-onscroll"
        );

        act(() => {
            TestRenderer.create(
                <AnimatedLegendList
                    data={[{ id: "a" }]}
                    estimatedItemSize={10}
                    renderItem={() => null}
                    scrollEventThrottle={16}
                />,
            );
        });

        expect(lastLegendListProps.scrollEventThrottle).toBe(16);
        expect(lastLegendListProps.onScroll).toBeUndefined();
    });

    it("updates shared values when legend list listeners fire", async () => {
        const { AnimatedLegendList } = await import("../../src/integrations/reanimated?shared-values-listeners");
        const sharedValues = {
            activeStickyIndex: createSharedValueMock(-1),
            isAtEnd: createSharedValueMock(false),
            isAtStart: createSharedValueMock(false),
            isNearEnd: createSharedValueMock(false),
            isNearStart: createSharedValueMock(false),
            isWithinMaintainScrollAtEndThreshold: createSharedValueMock(false),
        };

        act(() => {
            TestRenderer.create(
                <AnimatedLegendList
                    data={[{ id: "a" }]}
                    estimatedItemSize={10}
                    renderItem={() => null}
                    sharedValues={sharedValues as any}
                />,
            );
        });

        act(() => {
            emitLegendListListener("activeStickyIndex", 4);
            emitLegendListListener("isAtEnd", true);
            emitLegendListListener("isAtStart", true);
            emitLegendListListener("isNearEnd", true);
            emitLegendListListener("isNearStart", true);
            emitLegendListListener("isWithinMaintainScrollAtEndThreshold", true);
        });

        expect(sharedValues.activeStickyIndex.get()).toBe(4);
        expect(sharedValues.isAtEnd.get()).toBe(true);
        expect(sharedValues.isAtStart.get()).toBe(true);
        expect(sharedValues.isNearEnd.get()).toBe(true);
        expect(sharedValues.isNearStart.get()).toBe(true);
        expect(sharedValues.isWithinMaintainScrollAtEndThreshold.get()).toBe(true);
    });

    it("writes shared values even when the JS-side current value already matches", async () => {
        const { AnimatedLegendList } = await import("../../src/integrations/reanimated?shared-values-repeat-write");
        currentLegendListState.isNearEnd = true;
        const calls: boolean[] = [];
        const isNearEnd = {
            get: () => true,
            set: (value: boolean) => {
                calls.push(value);
            },
            value: true,
        };

        act(() => {
            TestRenderer.create(
                <AnimatedLegendList
                    data={[{ id: "a" }]}
                    estimatedItemSize={10}
                    renderItem={() => null}
                    sharedValues={{ isNearEnd } as any}
                />,
            );
        });

        expect(calls).toEqual([true]);
    });
});
