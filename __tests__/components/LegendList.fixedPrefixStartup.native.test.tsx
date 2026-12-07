import { expect, it, spyOn } from "bun:test";
import "../setup";

import * as React from "react";
import { Animated } from "react-native";

import { LegendList } from "../../src/components/LegendList";
import * as platformScroll from "../../src/core/doScrollTo";
import { doScrollTo as doNativeScrollTo } from "../../src/core/doScrollTo.native";
import { updateItemSizesBatch } from "../../src/core/updateItemSizes";
import { Platform } from "../../src/platform/Platform";
import { getContentSize } from "../../src/state/getContentSize";
import { type StateContext, useStateContext } from "../../src/state/state";
import { act, render } from "../helpers/testingLibrary";
import { installFakeClock } from "../helpers/webScrollHarness";

type Row = { fixed?: number; id: string; size: number };

it("resolves an array end-start prefix once per row while landing at the exact end", () => {
    const viewport = 600;
    const rows: Row[] = Array.from({ length: 2000 }, (_, index) =>
        index % 4 === 0
            ? { fixed: 40, id: `row-${index}`, size: 40 }
            : { id: `row-${index}`, size: 60 + (index % 3) * 20 },
    );
    let fixedCalls = 0;
    let ctx!: StateContext;
    let scrollProps: any;
    let nativeOffset = 0;
    const scrollTo = ({ y }: { y: number }) =>
        requestAnimationFrame(() => {
            nativeOffset = y;
            scrollProps.onScroll({
                nativeEvent: {
                    contentOffset: { x: 0, y },
                    contentSize: { height: getContentSize(ctx), width: 300 },
                    layoutMeasurement: { height: viewport, width: 300 },
                },
                timeStamp: Date.now(),
            });
        });
    function Surface({ children, ref, ...props }: any) {
        ctx = useStateContext();
        if (!scrollProps) nativeOffset = props.contentOffset?.y ?? 0;
        scrollProps = props;
        React.useImperativeHandle(ref, () => ({ getScrollableNode: () => null, measure: () => {}, scrollTo }));
        return <>{children}</>;
    }

    const originalOS = Platform.OS;
    Platform.OS = "ios";
    const animatedValue = Animated.Value.prototype;
    const interpolate = Object.getOwnPropertyDescriptor(animatedValue, "interpolate");
    if (!interpolate) Object.defineProperty(animatedValue, "interpolate", { configurable: true, value: () => 0 });
    const clock = installFakeClock();
    const scroll = spyOn(platformScroll, "doScrollTo").mockImplementation(doNativeScrollTo);
    let mounted: ReturnType<typeof render> | undefined;
    try {
        mounted = render(
            <LegendList
                alignItemsAtEnd
                data={rows}
                estimatedItemSize={70}
                getFixedItemSize={(row) => {
                    fixedCalls++;
                    return row.fixed;
                }}
                getItemType={(row) => (row.fixed ? "separator" : "message")}
                initialScrollAtEnd
                keyExtractor={(row) => row.id}
                maintainScrollAtEnd
                maintainVisibleContentPosition
                recycleItems
                renderItem={() => null}
                renderScrollComponent={(props: any) => <Surface {...props} />}
            />,
        );
        act(() => scrollProps.onLayout({ nativeEvent: { layout: { height: viewport, width: 300, x: 0, y: 0 } } }));
        for (let pass = 0; pass < 4 && !ctx.state.didFinishInitialScroll; pass++) {
            act(() => clock.advance(32));
            const unmeasured = [...ctx.state.containerItemKeys.keys()].filter((key) => !ctx.state.sizesKnown.has(key));
            act(() =>
                updateItemSizesBatch(
                    ctx,
                    unmeasured.map((itemKey) => ({
                        itemKey,
                        size: { height: rows[ctx.state.indexByKey.get(itemKey)!].size, width: 300 },
                    })),
                ),
            );
        }
        act(() => clock.advance(500));

        expect(ctx.state.didFinishInitialScroll).toBe(true);
        expect(ctx.state.scroll).toBe(getContentSize(ctx) - viewport);
        expect(nativeOffset).toBe(ctx.state.scroll);
        expect(ctx.state.containerItemKeys.has("row-1999")).toBe(true);
        expect(ctx.state.containerItemKeys.size).toBeLessThan(30);
        // Each startup resolution reuses the resolved prefix instead of re-asking every unsized row.
        expect(fixedCalls).toBeLessThan(rows.length * 2);
    } finally {
        act(() => mounted?.unmount());
        scroll.mockRestore();
        clock.restore();
        Platform.OS = originalOS;
        if (!interpolate) Reflect.deleteProperty(animatedValue, "interpolate");
    }
});
