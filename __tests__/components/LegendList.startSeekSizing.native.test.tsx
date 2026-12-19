import { Signal } from "@/state/Signal";
import { expect, it, spyOn } from "bun:test";
import "../setup";

import * as React from "react";
import { Animated } from "react-native";

import { MutationDataSource } from "../../example/screens/fixtures/MutationDataSource";
import * as platformScroll from "../../src/core/doScrollTo";
import { doScrollTo as doNativeScrollTo } from "../../src/core/doScrollTo.native";
import { Platform } from "../../src/platform/Platform";
import { peek$, useStateContext } from "../../src/state/state";
import type { LegendListRef } from "../../src/types.base";
import { act, render } from "../helpers/testingLibrary";
import { installFakeClock } from "../helpers/webScrollHarness";

it.each(["public", "native", "native inset", "prepend", "explicit hint"])("learns sizes for %s seeks", async (path) => {
    const native = path !== "public";
    const { LegendList } = await import("../../src/components/LegendList");
    const viewport = 300;
    const listRef = React.createRef<LegendListRef>();
    type Row = { type: "short" | "long" | "unseen" | "updated"; fixed?: number };
    const source = new MutationDataSource<Row>({
        generatedItemFactory: (index) => ({
            fixed: index >= 2 && index < 5 ? 100 : undefined,
            type: index === 1 ? "long" : "short",
        }),
        generatedKeyPrefix: "warm-",
        length: 120,
    });
    const requests: string[] = [];
    const callbacks: (string | number)[] = [];
    const nativeCommands: number[] = [];
    let ctx!: ReturnType<typeof useStateContext>;
    let scrollProps: any;
    let nativeOffset = 0;
    const event = (y: number, insetTop?: number) => ({
        nativeEvent: {
            contentOffset: { x: 0, y },
            ...(insetTop === undefined ? {} : { contentInset: { bottom: 0, left: 0, right: 0, top: insetTop } }),
            contentSize: { height: ctx.state.totalSize, width: 300 },
            layoutMeasurement: { height: viewport, width: 300 },
        },
        timeStamp: Date.now(),
    });
    const observe = (y: number, insetTop?: number) => {
        nativeOffset = y;
        scrollProps.onScroll(event(y, insetTop));
    };
    function Surface({ children, ref, ...props }: any) {
        ctx = useStateContext();
        scrollProps = props;
        React.useImperativeHandle(ref, () => ({
            getCurrentScrollOffset: () => nativeOffset,
            getScrollableNode: () => null,
            measure: () => {},
            scrollTo: ({ y }: { y: number }) => {
                nativeCommands.push(y);
                requestAnimationFrame(() => observe(y));
            },
        }));
        return <>{children}</>;
    }

    const originalOS = Platform.OS;
    Platform.OS = "ios";
    const animatedValue = Animated.Value.prototype;
    const interpolate = Object.getOwnPropertyDescriptor(animatedValue, "interpolate");
    if (!interpolate) Object.defineProperty(animatedValue, "interpolate", { configurable: true, value: () => 0 });
    const clock = installFakeClock();
    const date = spyOn(Date, "now").mockImplementation(() => 10000 + clock.now);
    const performanceNow = spyOn(performance, "now").mockImplementation(() => clock.now);
    const scroll = spyOn(platformScroll, "doScrollTo").mockImplementation(doNativeScrollTo);
    let mounted: ReturnType<typeof render> | undefined;
    const advance = async () => {
        await act(async () => {
            clock.advance(500);
        });
    };
    const seek = (offset: number) => {
        act(() => {
            void listRef.current!.scrollToOffset({ animated: false, offset });
        });
    };
    const store = () => ctx.state.layout!;
    const state = () => listRef.current!.getState();
    const expectGeometry = (visibleKeys: string[], stickyKey: string, anchorKey: string, anchorY: number) => {
        expect(ctx.state.idsInView).toEqual(visibleKeys);
        const layout = state();
        const { start, end, activeStickyIndex } = layout;
        expect(source.getKey(activeStickyIndex)).toBe(stickyKey);
        expect(layout.indexByKey(stickyKey)).toBe(activeStickyIndex);
        for (let index = start; index <= end; index++) {
            const key = visibleKeys[index - start]!;
            expect(source.getKey(index)).toBe(key);
            expect(layout.indexByKey(key)).toBe(index);
            expect(layout.positionByKey(key)).toBe(layout.positionAtIndex(index));
        }
        expect(layout.positionByKey(anchorKey)! - layout.scroll).toBe(anchorY);
        let offset = 0;
        for (let index = 0; index < store().length; index++) {
            expect(layout.positionAtIndex(index)).toBe(offset);
            offset += store().getSize(index);
        }
        expect(layout.contentLength).toBe(offset);
        expect(peek$(ctx, "totalSize")).toBe(offset);
    };

    try {
        mounted = render(
            <LegendList
                dataSource={source}
                drawDistance={150}
                estimatedItemSize={path === "explicit hint" ? 540 : undefined}
                getFixedItemSize={(item) => item.fixed}
                getItemType={(item, index) => (item.type === "updated" ? (index === 2 ? "short" : "long") : item.type)}
                maintainVisibleContentPosition
                onFirstVisibleItemChanged={({ key }) => callbacks.push(key)}
                onScroll={(sample) => callbacks.push(sample.nativeEvent.contentOffset.y)}
                onScrollBeginDrag={() => callbacks.push("drag")}
                onScrollEndDrag={() => callbacks.push("release")}
                onStartReached={() => {
                    callbacks.push("start");
                }}
                recycleItems
                ref={listRef}
                renderItem={({ index }) => {
                    requests.push(source.getKey(index));
                    return null;
                }}
                renderScrollComponent={(props: any) => <Surface {...props} />}
                stickyHeaderIndices={[0]}
            />,
        );
        act(() => scrollProps.onLayout({ nativeEvent: { layout: { height: viewport, width: 300, x: 0, y: 0 } } }));
        act(() => {
            listRef.current!.setItemSize("warm-0", { height: 60, width: 300 });
            listRef.current!.setItemSize("warm-1", { height: 800, width: 300 });
        });
        await advance();
        expect(ctx.state.averageSizes).toEqual({ long: { avg: 800, num: 1 }, short: { avg: 60, num: 1 } });
        expect(ctx.state.didFullDrawDistancePrewarm).toBe(true);
        if (path === "explicit hint") {
            // Keep the supplied hint for unseen rows while measuring both types exactly.
            expect(store().getEstimatedSize()).toBe(540);
            expect(store().getSize(0)).toBe(60);
            expect(store().getSize(1)).toBe(800);
            return;
        }
        expect(store().getEstimatedSize()).toBe(430);

        if (path === "prepend") {
            expect(ctx.state.idsInView[0]).toBe("warm-0");
            const before = ctx.state.scrollAdjustHandler.getAdjust();
            const anchorY = state().positionByKey("warm-0")! - state().scroll;
            act(() => source.splice(0, 0, [{ item: { type: "long" }, key: "older-0" }]));
            expect(store().getSize(0)).toBe(800);
            const adjustment = ctx.state.scrollAdjustHandler.getAdjust() - before;
            expect(adjustment).toBe(800);
            expect(state().positionByKey("warm-0")! - state().scroll).toBe(anchorY);
            act(() => observe(nativeOffset + adjustment));
            await advance();
            expect(state().positionByKey("warm-0")! - state().scroll).toBe(anchorY);
            return;
        }
        if (native) act(() => observe(3000));
        else seek(3000);
        await advance();

        const prefix: Row[] = [
            { fixed: 40, type: "short" },
            { type: "long" },
            { fixed: 65, type: "short" },
            { type: "short" },
            { type: "unseen" },
            ...Array.from({ length: 28 }, (): Row => ({ type: "short" })),
        ];
        const beforePrepend = ctx.state.scrollAdjustHandler.getAdjust();
        act(() =>
            source.splice(
                0,
                0,
                prefix.map((item, index) => ({ item, key: `older-${index}` })),
            ),
        );
        await advance();
        expect(store().getSize(1)).toBeLessThan(800);
        if (native) {
            act(() => observe(nativeOffset + ctx.state.scrollAdjustHandler.getAdjust() - beforePrepend));
            await advance();
            // Match the retained mounted witness before delivering its native zero sample.
            expect(nativeOffset).toBe(16800);
            expect(state().scroll).toBe(nativeOffset);
            expect(ctx.state.scrollAdjustHandler.getAdjust()).toBe(13800);
            expect(store().getSize(1)).toBe(430);
            expect(state().contentLength).toBe(64410);
            expect([state().start, state().end, state().startBuffered, state().endBuffered]).toEqual([42, 42, 42, 43]);
            expect(ctx.state.nativeScrollGeometry).toEqual({ content: 64410, length: viewport });
            expect(ctx.state.scrollHistory).toEqual([]);
            expect(ctx.state.pendingNativeMVCPAdjust).toBeUndefined();
            expect(ctx.state.ignoreScrollFromMVCP).toBeUndefined();
            expect(ctx.state.scrollingTo).toBeUndefined();
            expect(ctx.state.scrollTargetPinnedRange).toBeUndefined();

            const slots = [...ctx.state.containerItemKeys.entries()];
            expect(slots).toEqual([
                ["warm-0", 4],
                ["warm-1", 0],
                ["warm-9", 1],
                ["warm-10", 2],
                ["older-0", 5],
            ]);
            const commandCount = nativeCommands.length;
            const calculate = spyOn(ctx.state, "triggerCalculateItemsInView");
            const zero = event(0);
            const drag = event(nativeOffset);
            requests.length = 0;
            callbacks.length = 0;
            act(() => {
                scrollProps.onScrollBeginDrag(drag);
                nativeOffset = 0;
                scrollProps.onScroll(zero);
            });
            const scanCount = calculate.mock.calls.length;
            calculate.mockRestore();
            expect(scanCount).toBe(1);
            expect([state().start, state().end, state().startBuffered, state().endBuffered]).toEqual([0, 1, 0, 1]);
            expect(requests.filter((key) => key.startsWith("older-"))).toEqual(["older-1"]);
            expect(
                [...ctx.state.containerItemKeys.entries()].filter(
                    ([key, slot]) => !slots.some(([oldKey, oldSlot]) => oldKey === key && oldSlot === slot),
                ),
            ).toEqual([["older-1", 0]]);
            expect(callbacks).toEqual(["drag", "older-0", "start", 0]);
            expect(nativeCommands.length).toBe(commandCount);
            expect(ctx.state.scrollingTo).toBeUndefined();
            expect(ctx.state.scrollTargetPinnedRange).toBeUndefined();
            expect(store().getSize(1)).toBe(800);
            expect(store().getSize(2)).toBe(430);
            expectGeometry(["older-0", "older-1"], "older-0", "older-1", 40);

            act(() => scrollProps.onScrollEndDrag(zero));
            expect(callbacks.at(-1)).toBe("release");
            await advance();
            const beforeLoader = ctx.state.scrollAdjustHandler.getAdjust();
            act(() => source.splice(0, 0, [{ item: { fixed: 90, type: "short" }, key: "loader" }]));
            const adjustment = ctx.state.scrollAdjustHandler.getAdjust() - beforeLoader;
            expect(adjustment).toBe(90);
            act(() => observe(nativeOffset + adjustment));
            await advance();
            expectGeometry(["older-0", "older-1"], "loader", "older-1", 40);
            expect(state().indexByKey("older-1")).toBe(2);
            expect(ctx.state.pendingNativeMVCPAdjust).toBeUndefined();

            act(() => source.update(2, { type: "updated" }, "invalidate"));
            await advance();
            const scalar = store().getEstimatedSize();
            expect(store().getSize(2)).toBe(scalar);
            act(() => observe(nativeOffset));
            expect(store().getSize(2)).toBe(scalar);
            act(() => observe(0));
            expect(store().getSize(2)).toBe(scalar);

            act(() => observe(3000));
            await advance();
            // A jump coinciding with a native geometry change can be a correction.
            act(() => {
                const correction = event(0);
                correction.nativeEvent.contentSize.height += 1;
                nativeOffset = 0;
                scrollProps.onScroll(correction);
            });
            expect(store().getSize(2)).toBe(scalar);
            act(() => observe(0));
            expect(store().getSize(2)).toBe(scalar);

            const insetTop = path === "native inset" ? viewport : undefined;
            act(() => observe(3000, insetTop));
            await advance();
            expect(ctx.state.lastNativeScroll).toBe(3000);
            if (insetTop !== undefined) expect(ctx.state.nativeContentInset?.top).toBe(insetTop);
            const startOffset = insetTop === undefined ? 0 : -insetTop;
            const startCalculate = spyOn(ctx.state, "triggerCalculateItemsInView");
            act(() => observe(startOffset, insetTop));
            expect(startCalculate.mock.calls).toHaveLength(1);
            expect(startCalculate.mock.calls[0]?.[0]?.drawDistanceMode).toBe("visible-first");
            startCalculate.mockRestore();
            expect(state().scroll).toBe(startOffset);
            expect(state().endBuffered).toBeGreaterThanOrEqual(2);
            expect(store().getSize(2)).toBe(60);
            if (insetTop !== undefined) {
                expect(state().activeStickyIndex).toBe(-1);
                expect(state().positionByKey("older-1")! - state().scroll).toBe(430);
                expect(state().contentLength).toBe(store().getTotalSize());
            } else {
                expectGeometry(["loader", "older-0", "older-1", "older-2", "older-3"], "loader", "older-1", 130);
            }
            return;
        }

        const retained = new Set(ctx.state.containerItemKeys.keys());
        requests.length = 0;
        seek(0);
        expect([...new Set(requests.filter((key) => key.startsWith("older-") && !retained.has(key)))]).toEqual([
            "older-1",
        ]);
        expect(ctx.state.scrollTargetPinnedRange).toEqual({ end: 1, start: 0 });
        expect(state().endBuffered).toBe(1);
        expect(store().getSize(0)).toBe(40);
        expect(store().getSize(1)).toBe(800);
        expect(state().positionAtIndex(2)).toBe(840);
        expect(state().contentLength).toBe(store().getTotalSize());
        await advance();
        expectGeometry(["older-0", "older-1"], "older-0", "older-1", 40);

        act(() => source.update(1, { type: "short" }, "invalidate"));
        await advance();
        const scalar = store().getSize(1);
        expect(scalar).not.toBe(800);
        expect(scalar).not.toBe(60);
        seek(0);
        await advance();
        expect(store().getSize(1)).toBe(scalar);
        expect(state().indexByKey("older-3")).toBe(3);
        act(() => listRef.current!.setItemSize("older-3", { height: 87, width: 300 }));

        seek(3000);
        await advance();
        expect(store().getSize(1)).toBe(scalar);
        seek(0);
        expect(ctx.state.scrollTargetPinnedRange).toEqual({ end: 4, start: 0 });
        expect(ctx.state.averageSizes.unseen).toBeUndefined();
        expect(state().contentLength).toBe(store().getTotalSize());
        expect(peek$(ctx, "totalSize")).toBe(store().getTotalSize());
        expect(store().getSize(1)).toBe(73.5);
        expect(store().getSize(2)).toBe(65);
        expect(store().getSize(3)).toBe(87);
        expect(scalar).toBeGreaterThan(100);
        const unseenSize = store().getSize(4);
        const followingOffset = state().positionAtIndex(5);
        // A backward-biased scan still uses the post-paint floor at the start.
        const lastResolved = { offset: store().getOffset(5), size: store().getSize(5) };
        const firstUnresolved = { offset: store().getOffset(6), size: store().getSize(6) };
        await advance();
        expect(ctx.state.scrollTargetPinnedRange).toBeUndefined();
        const visibleKeys = Array.from({ length: 5 }, (_, index) => `older-${index}`);
        expectGeometry(visibleKeys, "older-0", "older-1", 40);
        expect(unseenSize).toBe(scalar);
        expect(followingOffset).toBe(265.5 + scalar);
        expect(lastResolved.offset).toBeLessThan(700);
        expect(lastResolved.size).toBe(73.5);
        expect(firstUnresolved.offset).toBeGreaterThan(700);
        expect(firstUnresolved.size).toBe(scalar);

        const beforeAdjust = peek$(ctx, Signal.scrollAdjust) ?? 0;
        act(() => source.splice(0, 0, [{ item: { fixed: 90, type: "short" }, key: "loader" }]));
        const adjustment = (peek$(ctx, Signal.scrollAdjust) ?? 0) - beforeAdjust;
        expect(adjustment).toBe(90);
        act(() => observe(adjustment));
        await advance();
        expectGeometry(visibleKeys, "loader", "older-1", 40);

        act(() => listRef.current!.setItemSize("warm-0", { height: 100, width: 300 }));
        expect(state().getAverageItemSizes().short?.average).toBe(93.5);
        seek(3000);
        await advance();
        seek(0);
        expect(store().getSize(6)).toBe(73.5);
    } finally {
        mounted?.unmount();
        scroll.mockRestore();
        performanceNow.mockRestore();
        date.mockRestore();
        if (!interpolate) Reflect.deleteProperty(animatedValue, "interpolate");
        clock.restore();
        Platform.OS = originalOS;
    }
});
