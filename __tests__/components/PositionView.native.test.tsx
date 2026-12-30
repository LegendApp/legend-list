import { WorkKey } from "@/core/ScheduledWork";
import { Signal } from "@/state/Signal";
import * as slotSignal from "@/state/slotSignals";
import "../setup";

import * as React from "react";
import { Platform, View } from "react-native";

import { describe, expect, it, mock } from "bun:test";
import { PositionView, PositionViewSticky } from "../../src/components/PositionView.native";
import { syncLayoutStoreStructure } from "../../src/core/layoutStoreLifecycle";
import { updateItemSizes } from "../../src/core/updateItemSizes";
import { ContainerStyleContext, type StateContext, StateProvider, set$, useStateContext } from "../../src/state/state";
import { createMockState } from "../__mocks__/createMockState";
import { setLayoutValue } from "../helpers/layoutStore";
import { act, render } from "../helpers/testingLibrary";

let currentCtx: StateContext | undefined;

function flattenStyle(style: any) {
    return Array.isArray(style) ? Object.assign({}, ...style.filter(Boolean)) : style;
}

function StickyHarness({
    animatedScrollY,
    children,
    currentSize,
    horizontal = false,
    index,
    itemIndex,
    itemKey,
    nextStickyPosition,
    position,
    stickyHeaderIndices,
}: {
    animatedScrollY: { interpolate: (config: any) => any };
    children?: React.ReactNode;
    currentSize: number;
    horizontal?: boolean;
    index: number;
    itemIndex?: number;
    itemKey: string;
    nextStickyPosition: number;
    position: number;
    stickyHeaderIndices: number[];
}) {
    const ctx = useStateContext();
    currentCtx = ctx;

    if (!ctx.state) {
        const dataLength = Math.max(...stickyHeaderIndices, index) + 1;
        ctx.state = createMockState({
            idCache: Array.from({ length: dataLength }, (_, dataIndex) =>
                dataIndex === index ? itemKey : `item-${dataIndex}`,
            ),
            positions: [],
            props: {
                data: Array.from({ length: dataLength }, (_, dataIndex) => ({ id: `item-${dataIndex}` })),
                stickyHeaderIndicesArr: stickyHeaderIndices,
            },
        }) as any;
    }

    const resolvedIndex = itemIndex ?? index;
    setLayoutValue(ctx.state, "positions", resolvedIndex, position);
    ctx.state.layout!.setMeasuredSize(resolvedIndex, currentSize);
    setLayoutValue(
        ctx.state,
        "positions",
        stickyHeaderIndices[stickyHeaderIndices.indexOf(resolvedIndex) + 1],
        nextStickyPosition,
    );
    ctx.state.props.stickyHeaderIndicesArr = stickyHeaderIndices;
    ctx.state.sizes.set(itemKey, currentSize);

    ctx.values.set(`containerPosition7`, position);
    ctx.values.set(`containerItemKey7`, itemKey);
    ctx.values.set(slotSignal.index(7), resolvedIndex);
    ctx.values.set("headerSize", 0);
    ctx.values.set(Signal.stylePaddingTop, 0);
    ctx.values.set("totalSize", nextStickyPosition + currentSize);

    return (
        <PositionViewSticky
            animatedScrollY={animatedScrollY as any}
            horizontal={horizontal}
            id={7}
            nativeID={`legend-list-sync-row:${resolvedIndex}`}
            onLayout={() => {}}
            refView={{ current: null }}
            style={{}}
        >
            {children}
        </PositionViewSticky>
    );
}

function ReplacementMeasurementHarness() {
    const ctx = useStateContext();
    const didSetupRef = React.useRef(false);
    currentCtx = ctx;

    if (!didSetupRef.current) {
        const data = Array.from({ length: 5 }, (_, index) => ({ id: index }));
        const state = createMockState({
            didContainersLayout: true,
            endBuffered: 4,
            endNoBuffer: 4,
            lastLayout: { height: 300, width: 400, x: 0, y: 0 },
            props: {
                data,
                drawDistance: 0,
                estimatedItemSize: 100,
            },
            queuedInitialLayout: true,
            scrollLength: 300,
            startBuffered: 0,
            startNoBuffer: 0,
            totalSize: 500,
            userScrollAnchorReset: {
                keys: new Set(["item_0", "item_1", "item_2", "item_3", "item_4"]),
            },
        });

        for (let index = 0; index < data.length; index++) {
            const itemKey = `item_${index}`;
            state.idCache[index] = itemKey;
            state.indexByKey.set(itemKey, index);
            state.sizes.set(itemKey, 100);
            state.sizesKnown.set(itemKey, 100);
            state.containerItemKeys.set(itemKey, index);
            ctx.values.set(`containerItemKey${index}`, itemKey);
            ctx.values.set(`containerPosition${index}`, index * 100);
        }

        ctx.state = state;
        syncLayoutStoreStructure(ctx);
        ctx.values.set("numContainers", data.length);
        ctx.values.set("numContainersPooled", data.length);
        ctx.values.set("otherAxisSize", 400);
        ctx.values.set("totalSize", 500);
        didSetupRef.current = true;
    }

    return (
        <PositionView horizontal={false} id={1} onLayout={() => {}} refView={{ current: null }} style={{}}>
            {null}
        </PositionView>
    );
}

function LayoutReadyHarness() {
    const ctx = useStateContext();
    const didSetupRef = React.useRef(false);
    currentCtx = ctx;

    if (!didSetupRef.current) {
        ctx.values.set("containerItemKey7", "dynamic-item");
        ctx.values.set("containerLayoutReady7", false);
        ctx.values.set("containerPosition7", 100);
        didSetupRef.current = true;
    }

    return (
        <PositionView horizontal={false} id={7} onLayout={() => {}} refView={{ current: null }} style={{}}>
            {null}
        </PositionView>
    );
}

describe("PositionView.native", () => {
    it("keeps an unknown-size Fabric assignment measurable but hidden until its layout is ready", () => {
        currentCtx = undefined;
        const { toJSON, unmount } = render(
            <StateProvider>
                <LayoutReadyHarness />
            </StateProvider>,
        );

        expect(flattenStyle((toJSON() as any)?.props?.style)).toMatchObject({ opacity: 0, top: 100 });
        expect((toJSON() as any)?.props?.pointerEvents).toBe("none");

        act(() => {
            set$(currentCtx!, "containerLayoutReady7", true);
        });

        expect(flattenStyle((toJSON() as any)?.props?.style)).toMatchObject({ top: 100 });
        expect(flattenStyle((toJSON() as any)?.props?.style)?.opacity).toBeUndefined();
        expect((toJSON() as any)?.props?.pointerEvents).toBeUndefined();

        unmount();
    });

    it.each(["android", "ios"] as const)("reports the natural position of a synchronous sticky row on %s", (os) => {
        const previous = Platform.OS;
        Platform.OS = os;
        const { toJSON, unmount } = render(
            <StateProvider>
                <StickyHarness
                    animatedScrollY={{ interpolate: (config) => config }}
                    currentSize={50}
                    index={1}
                    itemKey="header-1"
                    nextStickyPosition={300}
                    position={100.5}
                    stickyHeaderIndices={[1, 5]}
                />
            </StateProvider>,
        );
        try {
            expect(toJSON().props.nativeID).toBe("legend-list-sync-row:1:100.5");
            act(() => set$(currentCtx!, "containerPosition7", 125));
            expect(toJSON().props.nativeID).toBe("legend-list-sync-row:1:125");
        } finally {
            unmount();
            Platform.OS = previous;
        }
    });

    it("keeps a native sticky header inline and updates its pin range without an Animated transform", () => {
        const interpolate = mock();
        const { toJSON, unmount } = render(
            <StateProvider>
                <ContainerStyleContext.Provider value={{ StickyHeader: View } as any}>
                    <StickyHarness
                        animatedScrollY={{ interpolate }}
                        currentSize={50}
                        index={1}
                        itemKey="header-1"
                        nextStickyPosition={300}
                        position={100.5}
                        stickyHeaderIndices={[1, 5]}
                    />
                </ContainerStyleContext.Provider>
            </StateProvider>,
        );
        try {
            expect(toJSON().props).toMatchObject({
                nativeID: "legend-list-sync-row:1:100.5",
                pointerEvents: "box-none",
                stickyLimit: 149.5,
                stickyStart: 100.5,
            });
            expect(flattenStyle(toJSON().props.style).top).toBe(100.5);
            act(() => {
                set$(currentCtx!, "containerPosition7", 125);
                set$(currentCtx!, Signal.alignItemsAtEndPadding, 20);
                set$(currentCtx!, Signal.stylePaddingTop, 5);
                set$(currentCtx!, "headerSize", 10);
            });
            expect(toJSON().props).toMatchObject({ stickyLimit: 125, stickyStart: 160 });
            expect(flattenStyle(toJSON().props.style).top).toBe(125);
            expect(flattenStyle(toJSON().props.style).transform).toBeUndefined();
            expect(interpolate).not.toHaveBeenCalled();
        } finally {
            unmount();
        }
    });

    it.each(["release", "momentum"])("keeps a remeasured header aligned during %s", (phase) => {
        const { toJSON, unmount } = render(
            <StateProvider>
                <StickyHarness
                    animatedScrollY={{ interpolate: mock((config: any) => config) }}
                    currentSize={40}
                    index={1}
                    itemKey="date"
                    nextStickyPosition={14000}
                    position={12116}
                    stickyHeaderIndices={[1, 5]}
                />
            </StateProvider>,
        );
        try {
            const style = () => flattenStyle(toJSON().props.style);
            const old = style();
            act(() => {
                const state = currentCtx!.state;
                if (phase === "release") {
                    state.userScrollContentSize = 15000;
                    state.scheduledWork.timeout(() => {}, 1000, WorkKey.stickySettle);
                } else state.isMomentumScrolling = true;
                currentCtx!.state.lastNativeScroll = 12420;
                set$(currentCtx!, "containerPosition7", 12412);
            });
            const updated = style();
            // The next native event arrives before the new interpolation connects.
            const pinnedAt = (curve: any) =>
                updated.top +
                12716 -
                curve.transform[0].translateY.inputRange[0] +
                (curve.transform[1]?.translateY ?? 0);
            expect(pinnedAt(old)).toBe(12716);
            expect(pinnedAt(updated)).toBe(12716);
            expect(updated.top + updated.transform[1].translateY).toBe(12412);
            act(() => {
                set$(currentCtx!, "containerPosition7", 13000);
            });
            expect(style().top).toBe(13000);
            expect(style().transform).toHaveLength(1);
            if (phase === "release") {
                expect(toJSON().props.passthroughAnimatedPropExplicitValues.style.transform).toEqual([]);
                act(() => {
                    currentCtx!.state.scheduledWork.cancel(WorkKey.stickySettle);
                    set$(currentCtx!, Signal.stickySettle, 1);
                });
                expect(toJSON().props.passthroughAnimatedPropExplicitValues).toBeUndefined();
            }
        } finally {
            unmount();
        }
    });

    it("pushes a tall sticky header out when the next sticky header arrives", () => {
        const interpolate = mock((config: any) => config);
        const animatedScrollY = { interpolate };
        const { toJSON, unmount } = render(
            <StateProvider>
                <StickyHarness
                    animatedScrollY={animatedScrollY}
                    currentSize={120}
                    index={1}
                    itemKey="header-1"
                    nextStickyPosition={300}
                    position={100}
                    stickyHeaderIndices={[1, 5]}
                />
            </StateProvider>,
        );

        const expectedInterpolation = {
            extrapolate: "clamp",
            inputRange: [100, 180, 300, 301],
            outputRange: [0, 80, 80, 0],
        };

        expect(interpolate).toHaveBeenCalledTimes(1);
        expect(interpolate).toHaveBeenCalledWith(expectedInterpolation);

        const flattenedStyle = flattenStyle((toJSON() as any)?.props?.style);
        expect(flattenedStyle?.top).toBe(100);
        expect(flattenedStyle?.transform).toEqual([{ translateY: expectedInterpolation }]);

        unmount();
    });

    it.each([false, true])("accounts for end padding at sticky crossings (horizontal: %s)", (horizontal) => {
        const animatedScrollY = { interpolate: (config: unknown) => config };
        const onTouchEnd = mock();
        const { toJSON, unmount } = render(
            <StateProvider>
                <StickyHarness
                    animatedScrollY={animatedScrollY}
                    currentSize={120}
                    horizontal={horizontal}
                    index={0}
                    itemKey="header"
                    nextStickyPosition={170}
                    position={30}
                    stickyHeaderIndices={[0, 1]}
                >
                    <View onTouchEnd={onTouchEnd} />
                </StickyHarness>
            </StateProvider>,
        );
        const ctx = currentCtx!;
        const translation = () =>
            flattenStyle(toJSON().props.style).transform[0][horizontal ? "translateX" : "translateY"];
        act(() => {
            set$(ctx, "headerSize", 10);
            set$(ctx, Signal.stylePaddingTop, 5);
            set$(ctx, Signal.alignItemsAtEndPadding, 150);
        });
        expect(translation().inputRange).toEqual([195, 215, 335, 336]);
        expect(flattenStyle(toJSON().props.style)[horizontal ? "left" : "top"]).toBe(30);
        expect(translation().outputRange).toEqual([0, 20, 20, 0]);
        act(() => set$(ctx, Signal.alignItemsAtEndPadding, 50));
        expect(translation().inputRange).toEqual([95, 115, 235, 236]);
        act(() => set$(ctx, Signal.alignItemsAtEndPadding, 0));
        expect(translation().inputRange).toEqual([45, 65, 185, 186]);
        expect(toJSON().props.pointerEvents).toBe("box-none");
        expect(toJSON().children[0].props.onTouchEnd).toBe(onTouchEnd);
        unmount();
    });

    it("uses the current container index signal when a sticky item moves", () => {
        const interpolate = mock((config: any) => config);
        const animatedScrollY = { interpolate };
        const { toJSON, unmount } = render(
            <StateProvider>
                <StickyHarness
                    animatedScrollY={animatedScrollY}
                    currentSize={120}
                    index={3}
                    itemIndex={2}
                    itemKey="header-2"
                    nextStickyPosition={300}
                    position={100}
                    stickyHeaderIndices={[0, 2, 5]}
                />
            </StateProvider>,
        );

        const expectedInterpolation = {
            extrapolate: "clamp",
            inputRange: [100, 180, 300, 301],
            outputRange: [0, 80, 80, 0],
        };

        expect(interpolate).toHaveBeenCalledWith(expectedInterpolation);

        const flattenedStyle = flattenStyle((toJSON() as any)?.props?.style);
        expect(flattenedStyle?.zIndex).toBe(1002);
        expect(flattenedStyle?.top).toBe(100);
        expect(flattenedStyle?.transform).toEqual([{ translateY: expectedInterpolation }]);

        unmount();
    });

    it("rerenders with recalculated positions before the next animation frame", () => {
        const rafCallbacks: FrameRequestCallback[] = [];
        const originalRaf = globalThis.requestAnimationFrame;
        globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => {
            rafCallbacks.push(callback);
            return rafCallbacks.length;
        }) as typeof requestAnimationFrame;
        currentCtx = undefined;

        try {
            const { toJSON, unmount } = render(
                <StateProvider>
                    <ReplacementMeasurementHarness />
                </StateProvider>,
            );

            expect(flattenStyle((toJSON() as any)?.props?.style)?.top).toBe(100);

            act(() => {
                updateItemSizes(currentCtx!, { itemKey: "item_0", size: { height: 150, width: 400 } });
            });

            expect(rafCallbacks).toHaveLength(0);
            expect(currentCtx!.values.get("containerPosition1")).toBe(150);
            expect(flattenStyle((toJSON() as any)?.props?.style)?.top).toBe(150);

            unmount();
        } finally {
            globalThis.requestAnimationFrame = originalRaf;
        }
    });
});
