import { expect, it, mock, spyOn } from "bun:test";
import "../setup";

import * as React from "react";
import { Animated } from "react-native";

import { MutationDataSource } from "../../example/screens/fixtures/MutationDataSource";
import { LegendList } from "../../src/components/LegendList";
import * as platformScroll from "../../src/core/doScrollTo";
import { doScrollTo as doNativeScrollTo } from "../../src/core/doScrollTo.native";
import { updateItemSizesBatch } from "../../src/core/updateItemSizes";
import { Platform } from "../../src/platform/Platform";
import { getContentSize } from "../../src/state/getContentSize";
import { peek$, type StateContext, useStateContext } from "../../src/state/state";
import type { LegendListRef } from "../../src/types.base";
import { act, render } from "../helpers/testingLibrary";
import { installFakeClock } from "../helpers/webScrollHarness";

it.each(["prepend", "prepend with growth", "mixed prepend with growth", "prepend at end", "drag away", "public seek"])(
    "keeps a native start landing through measurements until %s takes ownership",
    async (handoff) => {
        const viewport = 642;
        const listRef = React.createRef<LegendListRef>();
        const source = new MutationDataSource<{ fixed?: number; type: string }>({
            generatedItemFactory: (index) => ({
                fixed: index === 0 ? 36 + 1 / 3 : undefined,
                type: index > 0 && index <= 7 ? "unmeasured" : "ordinary",
            }),
            generatedKeyPrefix: "row-",
            length: 116,
        });
        const onStartReached = mock();
        const onScrollBeginDrag = mock();
        const onScrollEndDrag = mock();
        const onScroll = mock();
        const onFirstVisibleItemChanged = mock();
        const onItemSizeChanged = mock();
        let ctx!: StateContext;
        let scrollProps: any;
        let nativeOffset = 0;
        const event = (y: number) => ({
            nativeEvent: {
                contentOffset: { x: 0, y },
                contentSize: { height: getContentSize(ctx), width: 300 },
                layoutMeasurement: { height: viewport, width: 300 },
            },
            timeStamp: Date.now(),
        });
        const observe = (y: number) => {
            nativeOffset = y;
            scrollProps.onScroll(event(y));
        };
        const scrollTo = mock(({ y }: { y: number }) => requestAnimationFrame(() => observe(y)));
        let pendingGrowth: string | undefined;
        function Surface({ children, ref, ...props }: any) {
            ctx = useStateContext();
            scrollProps = props;
            React.useLayoutEffect(() => {
                if (pendingGrowth === undefined) return;
                const itemKey = pendingGrowth;
                pendingGrowth = undefined;
                expect(ctx.state.layoutDataChangeEpoch).not.toBe(ctx.state.dataChangeEpoch);
                const containerId = ctx.state.containerItemKeys.get(itemKey);
                expect(containerId).toBeDefined();
                updateItemSizesBatch(ctx, [{ containerId, itemKey, size: { height: 104, width: 300 } }]);
            });
            React.useImperativeHandle(ref, () => ({
                getCurrentScrollOffset: () => nativeOffset,
                getScrollableNode: () => null,
                measure: () => {},
                scrollTo,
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
        const advance = () => act(async () => clock.advance(500));
        const state = () => listRef.current!.getState();
        const adjust = () => ctx.state.scrollAdjustHandler.getAdjust();
        const measure = (start: number, heights: number[]) =>
            act(() =>
                updateItemSizesBatch(
                    ctx,
                    heights.map((height, n) => {
                        const itemKey = `row-${start + n}`;
                        const containerId = ctx.state.containerItemKeys.get(itemKey);
                        expect(containerId).toBeDefined();
                        return { containerId, itemKey, size: { height, width: 300 } };
                    }),
                ),
            );

        try {
            mounted = render(
                <LegendList
                    alignItemsAtEnd
                    dataSource={source}
                    drawDistance={350}
                    estimatedItemSize={100}
                    getFixedItemSize={(item) => item.fixed}
                    getItemType={(item) => item.type}
                    maintainScrollAtEnd={handoff === "prepend at end" ? true : { animated: true }}
                    maintainVisibleContentPosition
                    onFirstVisibleItemChanged={onFirstVisibleItemChanged}
                    onItemSizeChanged={onItemSizeChanged}
                    onScroll={onScroll}
                    onScrollBeginDrag={onScrollBeginDrag}
                    onScrollEndDrag={onScrollEndDrag}
                    onStartReached={onStartReached}
                    recycleItems
                    ref={listRef}
                    renderItem={() => null}
                    renderScrollComponent={(props: any) => <Surface {...props} />}
                    stickyHeaderIndices={[0]}
                />,
            );
            act(() => scrollProps.onLayout({ nativeEvent: { layout: { height: viewport, width: 300, x: 0, y: 0 } } }));
            await advance();
            act(() => observe(9160));
            act(() =>
                updateItemSizesBatch(
                    ctx,
                    [...ctx.state.containerItemKeys.keys()]
                        .filter((key) => Number(key.slice(4)) > 7)
                        .map((itemKey) => ({ itemKey, size: { height: 100, width: 300 } })),
                ),
            );
            await advance();
            expect(ctx.state.didFinishInitialScroll).toBe(true);
            expect(ctx.state.didContainersLayout).toBe(true);
            if (handoff === "prepend at end") {
                const endOffset = () => getContentSize(ctx) - viewport;
                act(() => observe(endOffset()));
                expect(peek$(ctx, "isFollowingEnd")).toBe(true);
                const leadingKey = ctx.state.idsInView[0];
                const leadingIndex = ctx.state.indexByKey.get(leadingKey)!;
                expect(leadingKey).not.toBe("row-115");
                expect(state().scroll).toBe(endOffset());
                const oldEnd = endOffset();
                pendingGrowth = leadingKey;
                act(() => {
                    source.splice(0, 0, [{ item: { fixed: 100, type: "ordinary" }, key: "older" }]);
                    source.update(leadingIndex + 1, { type: "ordinary" }, "invalidate");
                });
                expect(ctx.state.sizesKnown.get(leadingKey)).toBe(104);
                expect(endOffset() - oldEnd).toBeCloseTo(104);
                expect(state().scroll).toBeCloseTo(endOffset());
                act(() => observe(endOffset()));
                await advance();
                expect(peek$(ctx, "isFollowingEnd")).toBe(true);
                expect(state().scroll).toBeCloseTo(endOffset());
                expect(source.getKey(state().end)).toBe("row-115");
                return;
            }

            onStartReached.mockClear();
            onFirstVisibleItemChanged.mockClear();
            onItemSizeChanged.mockClear();
            onScroll.mockClear();
            const before = adjust();
            const commandCount = scrollTo.mock.calls.length;
            act(() => {
                scrollProps.onScrollBeginDrag(event(nativeOffset));
                observe(0);
            });
            expect([state().start, state().end]).toEqual([0, 7]);
            expect(state().activeStickyIndex).toBe(0);
            act(() => observe(0));
            expect(onScrollBeginDrag).toHaveBeenCalledTimes(1);
            expect(onStartReached).toHaveBeenCalledTimes(1);
            expect(onScroll.mock.calls.map(([sample]) => sample.nativeEvent.contentOffset.y)).toEqual([0, 0]);
            expect(onFirstVisibleItemChanged.mock.calls.at(-1)?.[0].key).toBe("row-0");
            measure(1, [1349.625, ...Array(6).fill(1325.625)]);
            expect(adjust() - before).toBe(0);
            expect(state().scroll).toBe(0);
            expect([state().start, state().end, state().activeStickyIndex]).toEqual([0, 1, 0]);
            expect(onItemSizeChanged).toHaveBeenCalledTimes(7);
            expect(scrollTo).toHaveBeenCalledTimes(commandCount);

            const rowY = (key: string) => state().positionByKey(key)! - state().scroll;
            const firstMessageY = rowY("row-1");
            expect(firstMessageY).toBeCloseTo(36 + 1 / 3);
            if (handoff === "prepend with growth" || handoff === "mixed prepend with growth") {
                measure(1, [100]);
                act(() => source.splice(0, 0, [{ item: { type: "loader" }, key: "loader" }]));
                act(() => observe(adjust() - before));
                act(() => scrollProps.onScrollEndDrag(event(nativeOffset)));
                expect(ctx.state.idsInView).toContain("row-2");
                expect(onScrollEndDrag).toHaveBeenCalledTimes(1);
                const beforeY = rowY("row-1");
                const scrollCalls = onScroll.mock.calls.length;
                expect(beforeY).toBeCloseTo(firstMessageY);
                const mixed = handoff === "mixed prepend with growth";
                pendingGrowth = "row-1";
                act(() => {
                    source.splice(
                        1,
                        0,
                        [0, 1, 2].map((index) => ({
                            item: { fixed: 100, type: "ordinary" },
                            key: `older-${index}`,
                        })),
                    );
                    source.splice(4, 1, []);
                    source.update(4, { type: "unmeasured" }, "invalidate");
                    source.splice(0, 1, []);
                    if (mixed) source.splice(source.getLength() - 1, 1, []);
                });
                expect(ctx.state.sizesKnown.get("row-1")).toBe(104);
                expect(onItemSizeChanged.mock.calls.at(-1)?.[0]).toMatchObject({ itemKey: "row-1", size: 104 });
                expect(onScroll).toHaveBeenCalledTimes(scrollCalls);
                expect(rowY("row-1")).toBeCloseTo(beforeY - (mixed ? 4 : 0));
                expect(source.getKey(state().activeStickyIndex)).toBe("older-0");
                expect(onFirstVisibleItemChanged.mock.calls.at(-1)?.[0].key).toBe("older-2");
                act(() => observe(state().scroll));
                await advance();
                expect(rowY("row-1")).toBeCloseTo(beforeY - (mixed ? 4 : 0));
                expect(scrollTo).toHaveBeenCalledTimes(commandCount);
            } else if (handoff === "prepend") {
                act(() => source.splice(0, 0, [{ item: { type: "loader" }, key: "loader" }]));
                expect(adjust() - before).toBeGreaterThan(0);
                expect(rowY("row-1")).toBeCloseTo(firstMessageY);
                const loaderContainer = ctx.state.containerItemKeys.get("loader");
                expect(loaderContainer).toBeDefined();
                act(() =>
                    updateItemSizesBatch(ctx, [
                        { containerId: loaderContainer, itemKey: "loader", size: { height: 112, width: 300 } },
                    ]),
                );
                expect(adjust() - before).toBe(112);
                act(() => observe(112));
                act(() => scrollProps.onScrollEndDrag(event(112)));
                expect(onScrollEndDrag).toHaveBeenCalledTimes(1);
                expect([state().start, state().end, state().activeStickyIndex]).toEqual([1, 2, 0]);
                expect(source.getKey(state().activeStickyIndex)).toBe("loader");
                expect(rowY("row-1")).toBeCloseTo(firstMessageY);

                act(() =>
                    source.splice(0, 1, [
                        { item: { fixed: 200, type: "ordinary" }, key: "older-0" },
                        { item: { fixed: 150, type: "ordinary" }, key: "older-1" },
                    ]),
                );
                expect(adjust() - before).toBe(350);
                act(() => observe(350));
                await advance();
                expect([state().start, state().end]).toEqual([2, 3]);
                expect(source.getKey(state().activeStickyIndex)).toBe("older-0");
                expect(rowY("row-1")).toBeCloseTo(firstMessageY);
            } else {
                const away = 1500;
                if (handoff === "public seek") {
                    act(() => {
                        void listRef.current!.scrollToOffset({ animated: false, offset: away });
                    });
                    await advance();
                    expect(scrollTo).toHaveBeenCalledTimes(commandCount + 1);
                } else {
                    act(() => observe(away));
                }
                expect(state().scroll).toBe(away);
                expect(state().start).toBe(2);
                const beforeY = rowY("row-2");
                measure(1, [1449.625]);
                expect(adjust() - before).toBe(100);
                expect(state().scroll).toBe(away + 100);
                expect(rowY("row-2")).toBeCloseTo(beforeY);
            }
        } finally {
            mounted?.unmount();
            scroll.mockRestore();
            performanceNow.mockRestore();
            date.mockRestore();
            if (!interpolate) Reflect.deleteProperty(animatedValue, "interpolate");
            clock.restore();
            Platform.OS = originalOS;
        }
    },
);
