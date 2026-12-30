import { Signal } from "@/state/Signal";
import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
import "../setup";

import { calculateItemsInView } from "@/core/calculateItemsInView";
import { onScroll } from "@/core/onScroll";
import { ScrollAdjustHandler } from "@/core/ScrollAdjustHandler";
import { updateItemSizesBatch } from "@/core/updateItemSizes";
import { updateScroll } from "@/core/updateScroll";
import { Platform } from "@/platform/Platform";
import type { StateContext } from "@/state/state";
import { getScrollVelocity } from "@/utils/getScrollVelocity";
import { normalizeMaintainVisibleContentPosition } from "@/utils/normalizeMaintainVisibleContentPosition";
import { requestAdjust } from "@/utils/requestAdjust";
import { createMockContext } from "../__mocks__/createMockContext";

describe("native geometry velocity", () => {
    let ctx: StateContext;
    let time: ReturnType<typeof spyOn>;
    let now: number;

    beforeEach(() => {
        Platform.OS = "ios";
        now = 1000;
        time = spyOn(Date, "now").mockImplementation(() => now);
        ctx = createMockContext(
            {},
            {
                lastScrollAdjustForHistory: 0,
                scroll: 4010,
                scrollHistory: [{ scroll: 4010, time: now }],
                scrollLength: 700,
                triggerCalculateItemsInView: () => {},
            },
        );
    });

    afterEach(() => {
        ctx.state.scheduledWork.dispose();
        time.mockRestore();
    });

    function sample(offset: number, content = 10000, timestamp?: number, length = 700, inset = 0) {
        const horizontal = ctx.state.props.horizontal;
        onScroll(ctx, {
            nativeEvent: {
                contentInset: { bottom: 0, left: 0, right: 0, top: inset },
                contentOffset: horizontal ? { x: offset, y: 0 } : { x: 0, y: offset },
                contentSize: horizontal ? { height: 320, width: content } : { height: content, width: 320 },
                layoutMeasurement: horizontal ? { height: 320, width: length } : { height: length, width: 320 },
                timestamp,
                zoomScale: 1,
            },
        });
        return getScrollVelocity(ctx.state);
    }

    function startMotion(anchoring: Parameters<typeof normalizeMaintainVisibleContentPosition>[0] = false) {
        ctx.state.props.maintainVisibleContentPosition = normalizeMaintainVisibleContentPosition(anchoring);
        sample(4010);
        now += 16;
        sample(4026);
        now += 16;
        expect(sample(4042)).toBeCloseTo(1);
        now += 16;
    }

    function startAnchoredFling() {
        ctx.values.set("readyToRender", true);
        ctx.state.scrollAdjustHandler = new ScrollAdjustHandler(ctx);
        ctx.state.isMomentumScrolling = true;
        startMotion(true);
    }

    it("keeps only the fling component when a native event also applies measured row sizes", () => {
        startAnchoredFling();
        for (let i = 1; i <= 6; i++) {
            requestAdjust(ctx, 10, "item-size");
            requestAdjust(ctx, 30, "item-size");
            expect(sample(4042 + i * 56, 10000 + i * 37)).toBeCloseTo(1);
            expect(ctx.state.scroll).toBe(4042 + i * 56);
            now += 16;
        }
    });

    it("ignores a rounded adjustment echo for velocity without ignoring the scroll", () => {
        startAnchoredFling();
        const samples = ctx.state.scrollHistory.length;
        requestAdjust(ctx, -60.25, "item-size");
        expect(sample(3982, 9940)).toBeCloseTo(1);
        expect(ctx.state.scroll).toBe(3982);
        expect(ctx.state.scrollHistory).toHaveLength(samples);
        now += 16;
        expect(sample(4014, 9940)).toBeCloseTo(1);
    });

    it("preserves an upward drag when a size correction and movement arrive together", () => {
        startAnchoredFling();
        ctx.state.isDragging = true;
        ctx.state.isMomentumScrolling = false;
        requestAdjust(ctx, 40, "item-size");
        expect(sample(4002, 10040)).toBeCloseTo(-5);
    });

    it.each([
        [4042, 10040, 700, 0],
        [4052, 10040, 700, 0],
        [4098, 10040, 600, 0],
        [4098, 10040, 700, 10],
        [4000, 4700, 700, 0],
    ])("rejects stale, ambiguous, resized or clamped events at %i (%i, %i, %i)", (offset, content, length, inset) => {
        startAnchoredFling();
        requestAdjust(ctx, 40, "item-size");
        expect(sample(offset, content, undefined, length, inset)).toBe(0);
    });

    it("does not attribute a mixed data and size correction to momentum", () => {
        startAnchoredFling();
        requestAdjust(ctx, 10, "data");
        requestAdjust(ctx, 30, "item-size");
        expect(sample(4098, 10040)).toBe(0);
    });

    it("combines near-simultaneous native layout and motion reports into one velocity sample", () => {
        ctx.state.scrollHistory = [];
        sample(4026, 10000, 25000);
        now += 16;
        sample(4026, 10020, 25016);
        expect(sample(4346, 10020, 25016.1)).toBeCloseTo(320 / 16.1);
        expect(ctx.state.scroll).toBe(4346);
    });

    it("keeps measuring real motion through content-only resizes and refreshes the range", () => {
        startMotion();
        const calculate = spyOn(ctx.state, "triggerCalculateItemsInView");
        ctx.state.scrollForNextCalculateItemsInView = { bottom: 5000, top: 3000 };
        for (let i = 1; i <= 6; i++) {
            sample(4042 + i * 128, 10000 + i * 37);
            now += 16;
        }
        expect(calculate.mock.calls.at(-1)?.[0]?.scrollVelocity).toBeCloseTo(8);
        expect(ctx.state.scrollForNextCalculateItemsInView).toBeUndefined();
    });

    it("retains velocity for stationary anchored resizes", () => {
        startMotion(true);
        expect(sample(4042, 10023)).toBeCloseTo(1);
    });

    it.each([
        { anchoring: { size: true }, delta: -8, horizontal: false },
        { anchoring: { data: true, size: false }, delta: 0.75, horizontal: true },
        { anchoring: true, delta: 8, horizontal: false },
    ])(
        "drops ambiguous anchored motion of $delta and resumes from fresh samples",
        ({ anchoring, delta, horizontal }) => {
            ctx.state.props.horizontal = horizontal;
            startMotion(anchoring);
            const offset = 4042 + delta;
            expect(sample(offset, 10040)).toBe(0);
            expect(ctx.state.scrollBufferDirection).toBe(1);
            now += 16;
            expect(sample(offset - 8, 10040)).toBe(0);
            now += 16;
            expect(sample(offset - 16, 10040)).toBeCloseTo(-0.5);
            expect(ctx.state.scrollBufferDirection).toBe(-1);
        },
    );

    it.each([
        [4082, 10040, 700, 0],
        [4000, 4700, 700, 0],
        [4058, 10040, 600, 0],
        [4058, 10040, 700, 10],
    ])(
        "resets for native translations, clamps, viewport or inset changes (%i, %i, %i, %i)",
        (offset, content, length, inset) => {
            startMotion();
            expect(sample(offset, content, undefined, length, inset)).toBe(0);
        },
    );

    it("uses native timestamps when events arrive together after a JS stall", () => {
        sample(4010, 10000, 100000);
        now += 96;
        for (let i = 1; i <= 5; i++) sample(4010 + 100 * i, 10000, 100000 + i * 16.7);
        expect(getScrollVelocity(ctx.state)).toBeCloseTo(100 / 16.7);
        now += 16;
        sample(4606, 10000, 500);
        expect(ctx.state.scrollHistory.at(-1)?.time).toBe(now);
        now += 32;
        sample(4702, 10000, 516);
        expect(ctx.state.scrollHistory.at(-1)?.time).toBe(now - 16);
    });

    it.each([4010, 4020])("does not project native anchor correction after geometry changes at %ipx", (scroll) => {
        const calculate = spyOn(ctx.state, "triggerCalculateItemsInView");
        ctx.state.scrollLastCalculate = 4010;
        ctx.state.scrollForNextCalculateItemsInView = { bottom: 5000, top: 3000 };
        updateScroll(ctx, scroll, false, { fromNativeScrollEvent: true, nativeGeometryChanged: true });
        expect(ctx.state.scrollHistory).toEqual([]);
        expect(ctx.state.scrollForNextCalculateItemsInView).toBeUndefined();
        expect(calculate.mock.calls.at(-1)?.[0]?.scrollVelocity).toBe(0);
        now++;
        updateScroll(ctx, 4048, true, { fromNativeScrollEvent: true, nativeGeometryChanged: false });
        expect(calculate.mock.calls.at(-1)?.[0]?.scrollVelocity).toBe(0);
        expect(ctx.state.scroll).toBe(4048);
    });

    it.each([-1, 1] as const)(
        "keeps recycled ownership stable through native geometry corrections in direction %i",
        (direction) => {
            const data = Array.from({ length: 100 }, (_, index) => ({ id: String(index) }));
            ctx.state.props = {
                ...ctx.state.props,
                data,
                drawDistance: 200,
                estimatedItemSize: 100,
                getFixedItemSize: () => 100,
                keyExtractor: (item: { id: string }) => item.id,
                recycleItems: true,
            };
            ctx.state.didContainersLayout = true;
            ctx.state.isFirst = false;
            ctx.state.scrollBufferDirection = direction;
            ctx.values.set("numContainers", 12);
            ctx.values.set(Signal.numColumns, 1);
            ctx.values.set("readyToRender", true);
            ctx.values.set("totalSize", data.length * 100);
            ctx.state.triggerCalculateItemsInView = (params) => calculateItemsInView(ctx, params);
            calculateItemsInView(ctx, { dataChanged: true });
            const ownership = () => Array.from(ctx.state.containerItemKeys!);
            const before = ownership();
            expect(before.length).toBeGreaterThan(0);
            const range = [ctx.state.startBuffered, ctx.state.endBuffered];

            for (const scroll of [4011, 4010]) {
                now++;
                updateScroll(ctx, scroll, false, { fromNativeScrollEvent: true, nativeGeometryChanged: true });
                expect(ctx.state.scroll).toBe(scroll);
                expect(ownership()).toEqual(before);
                expect([ctx.state.startBuffered, ctx.state.endBuffered]).toEqual(range);
                expect(ctx.state.scrollBufferDirection).toBe(direction);
            }

            // Content can also resize during a drag. Keep the conservative buffer direction,
            // while following every actual offset and allocating the entire visible range.
            ctx.state.isDragging = true;
            for (const scroll of [4510, 4110, 3810]) {
                now++;
                updateScroll(ctx, scroll, false, { fromNativeScrollEvent: true, nativeGeometryChanged: true });
                expect(ctx.state.scroll).toBe(scroll);
                expect(ctx.state.scrollBufferDirection).toBe(direction);
                expect(ctx.state.idsInView.length).toBeGreaterThan(0);
                for (const key of ctx.state.idsInView) {
                    expect(ctx.state.containerItemKeys!.has(key)).toBe(true);
                }
            }
            ctx.state.isDragging = false;

            // Stable-geometry user motion still changes direction on its first sample.
            now++;
            updateScroll(ctx, 3810 - direction * 2, true, {
                fromNativeScrollEvent: true,
                nativeGeometryChanged: false,
            });
            expect(ctx.state.scrollBufferDirection).toBe(-direction);
        },
    );

    it("keeps the last iOS viewport mounted while shorter measurements move the anchor", () => {
        const { state } = ctx;
        state.props = {
            ...state.props,
            data: Array.from({ length: 100 }, (_, index) => ({ id: String(index) })),
            drawDistance: 200,
            estimatedItemSize: 100,
            keyExtractor: (item: { id: string }) => item.id,
            maintainVisibleContentPosition: normalizeMaintainVisibleContentPosition(true),
            recycleItems: true,
        };
        state.didContainersLayout = state.didFinishInitialScroll = true;
        state.isFirst = false;
        state.lastNativeScroll = state.scroll;
        ctx.values.set("numContainers", 12);
        ctx.values.set(Signal.numColumns, 1);
        ctx.values.set("readyToRender", true);
        calculateItemsInView(ctx, { dataChanged: true });
        state.scrollHistory.unshift({ scroll: 4210, time: now - 16 });
        updateItemSizesBatch(
            ctx,
            [38, 39].map((index) => ({ itemKey: String(index), size: { height: 30, width: 400 } })),
        );
        expect(state.scroll).toBe(3870);
        expect(state.lastNativeScroll).toBe(4010);
        // Row 48 now starts at 4660. It covers the last 50 points until iOS applies the correction.
        expect(state.layout?.getOffset(48)).toBe(4660);
        expect(state.containerItemKeys.has("48")).toBe(true);
    });

    it("keeps real velocity when geometry is unchanged", () => {
        const calculate = spyOn(ctx.state, "triggerCalculateItemsInView");
        now++;
        updateScroll(ctx, 4048, true, { fromNativeScrollEvent: true, nativeGeometryChanged: false });
        expect(calculate.mock.calls.at(-1)?.[0]?.scrollVelocity).toBeGreaterThan(0);
    });
});
