import { Signal } from "@/state/Signal";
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
import { peek$, type StateContext, useStateContext } from "../../src/state/state";
import { act, render } from "../helpers/testingLibrary";
import { installFakeClock } from "../helpers/webScrollHarness";

type Row = { fixed?: number; id: string; size: number };

const viewport = 600;
const rowCount = 2000;

// Chat-like rows: measured messages, with fixed-size photos and day separators that differ from the estimate.
function makeRow(index: number, prefix = "row"): Row {
    const id = `${prefix}-${index}`;
    if (index % 25 === 0) return { fixed: 40, id, size: 40 };
    if (index % 7 === 0) return { fixed: 270, id, size: 270 };
    return { id, size: 50 + (index % 4) * 20 };
}

function mountChat(start: { initialScrollAtEnd: true } | { initialScrollIndex: number }) {
    let rows = Array.from({ length: rowCount }, (_, index) => makeRow(index));
    let inset = 0;
    let fixedCalls = 0;
    let ctx!: StateContext;
    let scrollProps: any;
    let nativeOffset = 0;
    let appliedAdjust = 0;
    const event = (y: number) => ({
        nativeEvent: {
            contentOffset: { x: 0, y },
            contentSize: { height: getContentSize(ctx), width: 300 },
            layoutMeasurement: { height: viewport, width: 300 },
        },
        timeStamp: Date.now(),
    });
    const scrollTo = ({ y }: { y: number }) =>
        requestAnimationFrame(() => {
            nativeOffset = y;
            scrollProps.onScroll(event(y));
        });
    function Surface({ children, ref, ...props }: any) {
        ctx = useStateContext();
        if (!scrollProps) nativeOffset = props.contentOffset?.y ?? 0;
        scrollProps = props;
        React.useImperativeHandle(ref, () => ({ getScrollableNode: () => null, measure: () => {}, scrollTo }));
        return <>{children}</>;
    }
    const getFixedItemSize = (row: Row) => {
        fixedCalls++;
        return row.fixed;
    };
    const getItemType = (row: Row) => (row.fixed ? "fixed" : "message");
    const keyExtractor = (row: Row) => row.id;
    const renderItem = () => null;
    const renderScrollComponent = (props: any) => <Surface {...props} />;
    const list = () => (
        <LegendList
            alignItemsAtEnd={"initialScrollAtEnd" in start}
            contentInset={{ bottom: inset, left: 0, right: 0, top: 0 }}
            data={rows}
            estimatedItemSize={80}
            getFixedItemSize={getFixedItemSize}
            getItemType={getItemType}
            keyExtractor={keyExtractor}
            maintainScrollAtEnd
            maintainVisibleContentPosition
            recycleItems
            renderItem={renderItem}
            renderScrollComponent={renderScrollComponent}
            {...start}
        />
    );

    const originalOS = Platform.OS;
    Platform.OS = "ios";
    const animatedValue = Animated.Value.prototype;
    const interpolate = Object.getOwnPropertyDescriptor(animatedValue, "interpolate");
    if (!interpolate) Object.defineProperty(animatedValue, "interpolate", { configurable: true, value: () => 0 });
    const clock = installFakeClock();
    const scroll = spyOn(platformScroll, "doScrollTo").mockImplementation(doNativeScrollTo);
    const mounted = render(list());

    const sizeOf = (key: string) => rows.find((row) => row.id === key)!.size;
    // Native MVCP anchors on ScrollAdjust, so each adjustment moves the native offset by the same amount.
    const syncNativeAdjust = () => {
        const adjust = peek$(ctx, Signal.scrollAdjust) ?? 0;
        if (adjust !== appliedAdjust) {
            nativeOffset += adjust - appliedAdjust;
            appliedAdjust = adjust;
            act(() => scrollProps.onScroll(event(nativeOffset)));
        }
    };
    const frame = (ms = 16) => {
        act(() => clock.advance(ms));
        syncNativeAdjust();
        const unmeasured = [...ctx.state.containerItemKeys.keys()].filter((key) => !ctx.state.sizesKnown.has(key));
        if (unmeasured.length) {
            act(() =>
                updateItemSizesBatch(
                    ctx,
                    unmeasured.map((itemKey) => ({ itemKey, size: { height: sizeOf(itemKey), width: 300 } })),
                ),
            );
            syncNativeAdjust();
        }
    };
    const settle = () => {
        for (let pass = 0; pass < 12; pass++) frame(32);
    };
    /** On-screen tops of the rendered rows inside the viewport. */
    const screen = () => {
        const tops = new Map<string, number>();
        for (let i = 0; i < peek$(ctx, "numContainers"); i++) {
            const key = peek$(ctx, `containerItemKey${i}`);
            const top = peek$(ctx, `containerPosition${i}`) - nativeOffset;
            if (key !== undefined && top + sizeOf(key) > 0 && top < viewport) tops.set(key, top);
        }
        return tops;
    };

    act(() => scrollProps.onLayout({ nativeEvent: { layout: { height: viewport, width: 300, x: 0, y: 0 } } }));
    settle();

    return {
        append() {
            rows = [...rows, makeRow(rows.length, "new")];
            act(() => mounted.rerender(list()));
            settle();
        },
        get ctx() {
            return ctx;
        },
        endGap() {
            const last = rows[rows.length - 1];
            const top = screen().get(last.id);
            return top === undefined ? undefined : top + last.size - viewport;
        },
        get fixedCalls() {
            return fixedCalls;
        },
        /** Prepends rows above the data, as an older page arrives, and returns how far visible rows moved. */
        prepend(count: number) {
            const before = screen();
            rows = [...Array.from({ length: count }, (_, index) => makeRow(index, `old${rows.length}`)), ...rows];
            act(() => mounted.rerender(list()));
            settle();
            let jump = 0;
            for (const [key, top] of screen()) {
                const previous = before.get(key);
                if (previous !== undefined) jump = Math.max(jump, Math.abs(top - previous));
            }
            return jump;
        },
        screen,
        /** Opens or closes a keyboard: the inset changes and the native offset moves with it. */
        setInset(bottom: number) {
            nativeOffset = Math.max(0, nativeOffset + bottom - inset);
            inset = bottom;
            act(() => mounted.rerender(list()));
            act(() => scrollProps.onScroll(event(nativeOffset)));
            settle();
        },
        settle,
        unmount() {
            act(() => mounted.unmount());
            scroll.mockRestore();
            clock.restore();
            Platform.OS = originalOS;
            if (!interpolate) Reflect.deleteProperty(animatedValue, "interpolate");
        },
        /** Drags by dy and returns the largest on-screen move of rows that stayed visible, beyond dy. */
        userScroll(dy: number) {
            const before = screen();
            const from = nativeOffset;
            nativeOffset = Math.max(0, Math.min(getContentSize(ctx) - viewport, nativeOffset + dy));
            const moved = nativeOffset - from;
            act(() => scrollProps.onScroll(event(nativeOffset)));
            frame();
            let jump = 0;
            for (const [key, top] of screen()) {
                const previous = before.get(key);
                if (previous !== undefined) jump = Math.max(jump, Math.abs(top - (previous - moved)));
            }
            return { jump, moved };
        },
    };
}

it("follows an appended fixed row once when native MVCP also moves the end", () => {
    const list = mountChat({ initialScrollAtEnd: true });
    try {
        expect(list.endGap()).toBe(0);
        list.append();
        expect(list.endGap()).toBeCloseTo(0, 6);
    } finally {
        list.unmount();
    }
});

it("starts an array at the exact end without resolving its prefix, and scrolls through unresolved rows in place", () => {
    const list = mountChat({ initialScrollAtEnd: true });
    try {
        expect(list.ctx.state.didFinishInitialScroll).toBe(true);
        expect(list.endGap()).toBe(0);
        expect(list.ctx.state.containerItemKeys.size).toBeLessThan(30);
        // Startup work follows the visible window, not the 2,000 rows before it.
        expect(list.fixedCalls).toBeLessThan(400);

        // Photos and separators above resolve as they approach; visible rows must not move.
        for (let step = 0; step < 40; step++) {
            expect(list.userScroll(-150).jump).toBe(0);
        }
        let moved = 1;
        while (moved !== 0) {
            const result = list.userScroll(150);
            expect(result.jump).toBe(0);
            moved = result.moved;
        }
        list.settle();
        expect(list.endGap()).toBe(0);

        list.append();
        expect(list.endGap()).toBeCloseTo(0, 6);
    } finally {
        list.unmount();
    }
});

it("starts an array at an exact index without resolving its prefix, and scrolls up in place", () => {
    const list = mountChat({ initialScrollIndex: 1000 });
    try {
        expect(list.screen().get("row-1000")).toBe(0);
        expect(list.fixedCalls).toBeLessThan(400);
        for (let step = 0; step < 40; step++) {
            expect(list.userScroll(-150).jump).toBe(0);
        }
    } finally {
        list.unmount();
    }
});

it("keeps the end through a keyboard inset change and scrolls through unresolved rows above it in place", () => {
    const list = mountChat({ initialScrollAtEnd: true });
    try {
        list.setInset(300);
        expect(list.endGap()).toBe(-300);
        for (let step = 0; step < 20; step++) {
            expect(list.userScroll(-150).jump).toBe(0);
        }
        let moved = 1;
        while (moved !== 0) moved = list.userScroll(150).moved;
        list.setInset(0);
        expect(list.endGap()).toBe(0);
    } finally {
        list.unmount();
    }
});

it("keeps visible rows in place through a prepended older page and while scrolling up into it", () => {
    const list = mountChat({ initialScrollIndex: 30 });
    try {
        for (let step = 0; step < 12; step++) {
            expect(list.userScroll(-150).jump).toBe(0);
        }
        expect(list.prepend(40)).toBe(0);
        for (let step = 0; step < 20; step++) {
            expect(list.userScroll(-150).jump).toBe(0);
        }
    } finally {
        list.unmount();
    }
});

for (const change of ["extraData", "getFixedItemSize", "getItemType"]) {
    it(`resolves the initial window with the sizing callbacks current at first layout (${change})`, () => {
        const clock = installFakeClock();
        let ctx!: StateContext;
        let scrollProps: any;
        let isFixed = false;
        const rows = Array.from({ length: 101 }, (_, index) => ({ id: String(index) }));
        const fixedA = (_item: unknown, index: number) => (index === 60 && isFixed ? 300 : undefined);
        const fixedB = (_item: unknown, index: number) => fixedA(_item, index);
        const typeA = () => "row";
        const typeB = () => "row";
        const keyExtractor = (item: { id: string }) => item.id;
        function Scroll(props: any) {
            ctx = useStateContext();
            scrollProps = props;
            return props.children;
        }
        const list = (changed: boolean) => (
            <LegendList
                data={rows}
                estimatedItemSize={100}
                extraData={change === "extraData" && changed}
                getFixedItemSize={change === "getFixedItemSize" && changed ? fixedB : fixedA}
                getItemType={change === "getItemType" && changed ? typeB : typeA}
                initialScrollIndex={60}
                keyExtractor={keyExtractor}
                recycleItems={false}
                renderItem={() => null}
                renderScrollComponent={(props) => <Scroll {...props} />}
            />
        );
        let mounted: ReturnType<typeof render> | undefined;
        try {
            mounted = render(list(false));
            expect(ctx.state.scrollLength).toBe(0);
            isFixed = true;
            mounted.rerender(list(true));
            act(() => scrollProps.onLayout({ nativeEvent: { layout: { height: 500, width: 320, x: 0, y: 0 } } }));
            act(() => clock.advance(16));
            expect(ctx.state.scrollLength).toBe(500);
            expect(ctx.state.layout!.getSize(60)).toBe(300);
        } finally {
            act(() => mounted?.unmount());
            clock.restore();
        }
    });
}
