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
import type { LegendListRef } from "../../src/types.react-native";
import { act, render } from "../helpers/testingLibrary";
import { installFakeClock } from "../helpers/webScrollHarness";

type Row = { fixed?: number; id: string; size: number };

const viewport = 700;
const rowCount = 190;

// A chat thread: oversized opening rows, fixed activity rows and measured messages, all estimated at 180.
function makeRow(index: number): Row {
    const id = `row-${index}`;
    if (index < 6) return { id, size: 1400 };
    if (index % 5 === 0) return { fixed: 60, id, size: 60 };
    return { id, size: 250 + (index % 4) * 90 };
}

it("renders only the end while a lost initial end scroll is retried, even when native reports the top", () => {
    const rows = Array.from({ length: rowCount }, (_, index) => makeRow(index));
    const sizeOf = (key: string) => rows.find((row) => row.id === key)!.size;
    let ctx!: StateContext;
    let scrollProps: any;
    let nativeOffset = 0;
    let topInset = 0;
    // Native drops scroll commands while the screen mounts.
    let dropScrolls = true;
    const requests: number[] = [];
    const event = (y: number) => ({
        nativeEvent: {
            contentInset: { bottom: 0, left: 0, right: 0, top: topInset },
            contentOffset: { x: 0, y },
            contentSize: { height: getContentSize(ctx), width: 300 },
            layoutMeasurement: { height: viewport, width: 300 },
        },
        timeStamp: Date.now(),
    });
    const scrollTo = ({ y }: { y: number }) => {
        requests.push(y);
        if (dropScrolls) return;
        requestAnimationFrame(() => {
            nativeOffset = y;
            scrollProps.onScroll(event(y));
        });
    };
    function Surface({ children, ref, ...props }: any) {
        ctx = useStateContext();
        scrollProps = props;
        React.useImperativeHandle(ref, () => ({
            getCurrentScrollOffset: () => nativeOffset,
            getScrollableNode: () => null,
            measure: () => {},
            scrollTo,
        }));
        return <>{children}</>;
    }
    const listRef = React.createRef<LegendListRef>();

    const originalOS = Platform.OS;
    Platform.OS = "ios";
    const animatedValue = Animated.Value.prototype;
    const interpolate = Object.getOwnPropertyDescriptor(animatedValue, "interpolate");
    if (!interpolate) Object.defineProperty(animatedValue, "interpolate", { configurable: true, value: () => 0 });
    const clock = installFakeClock();
    const scroll = spyOn(platformScroll, "doScrollTo").mockImplementation(doNativeScrollTo);
    const mountedKeys = new Set<string>();
    const frame = () => {
        act(() => clock.advance(16));
        const keys = [...ctx.state.containerItemKeys.keys()];
        for (const key of keys) mountedKeys.add(key);
        const unmeasured = keys.filter((key) => !ctx.state.sizesKnown.has(key));
        if (unmeasured.length) {
            act(() =>
                updateItemSizesBatch(
                    ctx,
                    unmeasured.map((itemKey) => ({ itemKey, size: { height: sizeOf(itemKey), width: 300 } })),
                ),
            );
        }
    };

    const mounted = render(
        <LegendList
            alignItemsAtEnd
            data={rows}
            estimatedItemSize={180}
            estimatedListSize={{ height: viewport, width: 300 }}
            getFixedItemSize={(row: Row) => row.fixed}
            getItemType={(row: Row) => (row.fixed ? "fixed" : "message")}
            initialScrollAtEnd
            keyExtractor={(row: Row) => row.id}
            maintainScrollAtEnd
            maintainVisibleContentPosition
            ref={listRef}
            renderItem={() => null}
            renderScrollComponent={(props: any) => <Surface {...props} />}
        />,
    );
    try {
        act(() => scrollProps.onLayout({ nativeEvent: { layout: { height: viewport, width: 300, x: 0, y: 0 } } }));
        for (let pass = 0; pass < 6; pass++) frame();
        expect(requests.length).toBeGreaterThan(0);
        const preparedTotal = ctx.state.totalSize;

        // A keyboard inset report retries the scroll. Native, still at the top, applies a top
        // inset and reports the opening rows.
        act(() => listRef.current!.reportContentInset({ bottom: 106 }));
        topInset = 106;
        act(() => scrollProps.onScroll(event(106)));
        // The end is measured and the layout is ready, but the initial scroll has not landed.
        expect(ctx.state.queuedInitialLayout).toBe(true);
        expect(ctx.state.scrollingTo?.isInitialScroll).toBe(true);
        for (let pass = 0; pass < 4; pass++) frame();

        // The next retry lands.
        dropScrolls = false;
        act(() => listRef.current!.reportContentInset({ bottom: 147 }));
        for (let pass = 0; pass < 12; pass++) frame();

        expect(ctx.state.didFinishInitialScroll).toBe(true);
        // Nothing above the end window mounted or measured, so the prepared end never moved.
        const mountedIndices = [...mountedKeys].map((key) => ctx.state.indexByKey.get(key)!);
        expect(Math.min(...mountedIndices)).toBeGreaterThan(rowCount - 12);
        expect(ctx.state.totalSize).toBe(preparedTotal);
        expect(nativeOffset).toBe(preparedTotal - viewport + 147);
    } finally {
        act(() => mounted.unmount());
        scroll.mockRestore();
        clock.restore();
        Platform.OS = originalOS;
        if (!interpolate) Reflect.deleteProperty(animatedValue, "interpolate");
    }
});
