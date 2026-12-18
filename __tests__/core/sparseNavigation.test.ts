import { WorkKey } from "@/core/ScheduledWork";
import { Signal } from "@/state/Signal";
import * as slotSignal from "@/state/slotSignals";
import { afterEach, expect, it, mock, spyOn } from "bun:test";
import { calculateItemsInView } from "../../src/core/calculateItemsInView";
import { interruptUserScroll } from "../../src/core/cancelScroll";
import { reissueClampedNativeEndScroll } from "../../src/core/checkFinishedScroll";
import { checkResetContainers } from "../../src/core/checkResetContainers";
import { getScrollRangeEnd } from "../../src/core/clampScrollOffset";
import { applyDataSourceMutationBatches } from "../../src/core/DataSourceMutationCoordinator";
import { doMaintainScrollAtEnd } from "../../src/core/doMaintainScrollAtEnd";
import * as platformScroll from "../../src/core/doScrollTo";
import * as nativeScroll from "../../src/core/doScrollTo.native";
import { finishScrollTo } from "../../src/core/finishScrollTo";
import { getCurrentTargetOffset } from "../../src/core/getCurrentTargetOffset";
import { resolveInitialScrollOffset } from "../../src/core/initialScroll";
import {
    materializeLayoutStoreRange,
    syncLayoutStoreState,
    syncLayoutStoreStructure,
} from "../../src/core/layoutStoreLifecycle";
import { measureContainersInLayoutEffect } from "../../src/core/measureContainersInLayoutEffect.native";
import { onScroll } from "../../src/core/onScroll";
import { ScrollAdjustHandler } from "../../src/core/ScrollAdjustHandler";
import { getContainerLayoutEffectScope } from "../../src/core/scheduleContainerLayout";
import { scrollToEnd } from "../../src/core/scrollToEnd";
import { updateItemSizes, updateItemSizesBatch } from "../../src/core/updateItemSizes";
import { updateScroll } from "../../src/core/updateScroll";
import { PixelRatio } from "../../src/platform/PixelRatio.native";
import { Platform } from "../../src/platform/Platform";
import type { StateContext } from "../../src/state/state";
import type { DataSourceMutationBatch } from "../../src/types.base";
import type { InternalState } from "../../src/types.internal";
import { createImperativeHandle } from "../../src/utils/createImperativeHandle";
import { scheduleFullDrawDistancePrewarm } from "../../src/utils/getEffectiveDrawDistance";
import { normalizeMaintainScrollAtEnd } from "../../src/utils/normalizeMaintainScrollAtEnd";
import { createMockContext } from "../__mocks__/createMockContext";
import { installFakeClock } from "../helpers/webScrollHarness";

let ctx: StateContext;
const os = Platform.OS;
let restoreClock: (() => void) | undefined;
let restoreDriver: (() => void) | undefined;
function useNativeScroll(platform: "ios" | "android" = "ios") {
    Platform.OS = platform;
    const driver = spyOn(platformScroll, "doScrollTo").mockImplementation(nativeScroll.doScrollTo);
    const prepare = spyOn(platformScroll, "prepareScroll").mockImplementation(nativeScroll.prepareScroll);
    const start = spyOn(platformScroll, "getScrollStart").mockImplementation(nativeScroll.getScrollStart);
    restoreDriver = () => {
        start.mockRestore();
        prepare.mockRestore();
        driver.mockRestore();
    };
}

afterEach(() => {
    ctx.state.scheduledWork.dispose();
    restoreClock?.();
    restoreClock = undefined;
    restoreDriver?.();
    restoreDriver = undefined;
    Platform.OS = os;
});

function setup(props: Partial<InternalState["props"]>) {
    ctx = createMockContext(
        {
            footerSize: 0,
            headerSize: 0,
            [Signal.numColumns]: props.numColumns ?? 1,
            numContainers: 24,
            readyToRender: true,
            [Signal.stylePaddingTop]: 0,
        },
        {
            didContainersLayout: true,
            didFinishInitialScroll: true,
            isFirst: false,
            lastLayout: { height: 300, width: 300, x: 0, y: 0 },
            otherAxisSize: 300,
            props: { estimatedItemSize: 100, keyExtractor: String, recycleItems: true, ...props },
            scrollLength: 300,
        },
    );
    const scrollTo = mock();
    ctx.state.refScroller.current = {
        getCurrentScrollOffset: () => 0,
        getScrollableNode: () => ({}),
        getScrollEventTarget: () => new EventTarget(),
        scrollTo,
    } as NonNullable<InternalState["refScroller"]["current"]>;
    ctx.scrollToEnd = (options) => scrollToEnd(ctx, options);
    const store = syncLayoutStoreStructure(ctx)!;
    syncLayoutStoreState(ctx);
    ctx.state.triggerCalculateItemsInView = (params) => calculateItemsInView(ctx, params);
    return { ref: createImperativeHandle(ctx), scrollTo, store };
}

function source(length: number) {
    return {
        getItem: (index: number) => index,
        getKey: (index: number) => String(index),
        getLength: () => length,
        getRevision: () => 0,
        subscribe: () => () => {},
    };
}

function jump(offset: number) {
    updateScroll(ctx, offset, true, { fromNativeScrollEvent: true, previousNativeScroll: ctx.state.scroll });
}

function sendScroll(y: number) {
    onScroll(ctx, {
        nativeEvent: {
            contentOffset: { x: 0, y },
            contentSize: { height: getScrollRangeEnd(ctx) + 300, width: 300 },
            layoutMeasurement: { height: 300, width: 300 },
        },
    } as Parameters<typeof onScroll>[1]);
}

function expectAssigned(sizes: number[], keys: number[], scroll: number) {
    let top = 0;
    const visible = [];
    for (const [index, size] of sizes.entries()) {
        if (size && top < scroll + 300 && top + size > scroll) {
            visible.push(index);
            const container = ctx.state.containerItemKeys.get(String(keys[index]));
            expect(ctx.values.get(slotSignal.index(container))).toBe(index);
            expect(ctx.values.get(`containerPosition${container}`)).toBe(top);
        }
        top += size;
    }
    return visible;
}

function expectCoverage(sizes: number[], keys: number[], scroll: number) {
    const visible = expectAssigned(sizes, keys, scroll);
    expect(ctx.state.startNoBuffer).toBe(visible[0]);
    expect(ctx.state.endNoBuffer).toBeGreaterThanOrEqual(visible.at(-1)!);
}

for (const height of [500, 20, 0, 2400]) {
    it(`covers a jump on the first and subsequent passes with a ${height}px sticky predecessor`, () => {
        const data = Array.from({ length: 200 }, (_, i) => i);
        const sizes = data.map((i) => (i === 50 ? height : i === 80 ? 40 : 100));
        const stickyHeaderIndicesArr = [0, 50, 80, 150];
        const onStickyHeaderChange = mock();
        setup({
            data,
            getFixedItemSize: (_, i) => sizes[i],
            onStickyHeaderChange,
            stickyHeaderIndicesArr,
            stickyHeaderIndicesSet: new Set(stickyHeaderIndicesArr),
        });
        calculateItemsInView(ctx);
        onStickyHeaderChange.mockClear();
        jump(10000);
        expectCoverage(sizes, data, 10000);
        const index = height === 2400 ? 50 : 80;
        expect(ctx.values.get("activeStickyIndex")).toBe(index);
        expect(onStickyHeaderChange.mock.calls).toEqual([[{ index, item: index }]]);
        calculateItemsInView(ctx);
        expectCoverage(sizes, data, 10000);
    });
}

it("assigns incoming source rows from the same read used to size the window", () => {
    const seen = new Map<number, object>();
    const reads: number[] = [];
    const getItem = (index: number) => {
        reads.push(index);
        return index === 31 ? undefined : { index };
    };
    const getFixedItemSize = mock((item: object, index: number) => {
        seen.set(index, item);
        return index === 32 ? undefined : 100;
    });
    setup({
        dataSource: { ...source(200), getItem },
        drawDistance: 0,
        getFixedItemSize,
        getItemType: (item) => (item.index % 2 ? "odd" : "even"),
        hideItemsUntilMeasured: true,
    });
    calculateItemsInView(ctx);
    reads.length = 0;
    getFixedItemSize.mockClear();
    jump(3000);
    for (const index of [30, 31, 32]) {
        const slot = ctx.state.containerItemKeys.get(String(index))!;
        const item = ctx.state.containerSlots[slot]!.item!;
        expect(item.itemData).toBe(seen.get(index));
        expect(reads.filter((i) => i === index)).toEqual([index]);
        expect(getFixedItemSize.mock.calls.filter(([, i]) => i === index)).toHaveLength(index === 31 ? 0 : 1);
    }
    expect(ctx.state.sizesKnown.has("32")).toBe(false);
});

it("selects the visible window after a distant always-rendered predecessor grows", () => {
    const data = Array.from({ length: 200 }, (_, i) => i);
    const sizes = data.map((i) => (i === 50 ? 500 : 100));
    setup({
        alwaysRenderIndicesSet: new Set([50]),
        data,
        getFixedItemSize: (_, i) => sizes[i],
    });
    jump(10000);
    expectCoverage(sizes, data, 10000);
    expect(ctx.state.containerItemKeys.has("50")).toBe(true);
});

function commitApproach(clock: ReturnType<typeof installFakeClock>) {
    measureContainersInLayoutEffect(ctx, getContainerLayoutEffectScope(ctx));
    clock.tick();
}

// Scale the recorded easing curve to the last three screens of the trip.
function approachFrames(frames: number[], reverse = false) {
    const end = frames.at(-1)!;
    return frames.map((y) => (reverse ? 900 - (y * 900) / end : end - 900 + (y * 900) / end));
}

// iOS offsets sampled at successive scroll events. Each viewport must already
// have containers before JS processes that frame's event.
const indexFrames = [
    38.67, 221.67, 550, 1013.67, 1598.33, 2286.33, 3056.67, 3886, 4749.33, 5620.33, 6472.67, 7280, 8018, 8664.33,
    9199.33, 9607, 9874.33, 9993.67, 10000,
];
const endFrames = [
    67, 419.67, 1065, 1983.33, 3146.67, 4520, 6061, 7723.33, 9456.67, 11207.67, 12923.67, 14552.33, 16044, 17354,
    18441.67, 19274.33, 19827, 20082.33, 20100,
];

function advanceFrame(sizes: number[], rows: number[], offset: number) {
    const visible = expectAssigned(sizes, rows, offset);
    expect(ctx.state.startBuffered).toBeLessThanOrEqual(visible[0]);
    expect(ctx.state.endBuffered).toBeGreaterThanOrEqual(visible.at(-1)!);
    sendScroll(offset);
    expect(ctx.state.containerItemKeys.size).toBeLessThan(40);
}

for (const reverse of [false, true]) {
    it(`covers incoming native animation frames ${reverse ? "from" : "to"} a tall tail`, () => {
        useNativeScroll();
        const clock = installFakeClock();
        restoreClock = clock.restore;
        const data = Array.from({ length: 200 }, (_, i) => i);
        const sizes = data.map((i) => (i === 196 ? 500 : 100));
        const { ref, scrollTo } = setup({ data, drawDistance: 250, getFixedItemSize: (_, i) => sizes[i] });
        ctx.state.scrollAdjustHandler = new ScrollAdjustHandler(ctx);
        calculateItemsInView(ctx);
        if (reverse) {
            void ref.scrollToEnd({ animated: false });
            // Native can only report the instant move after the row layer has committed.
            expect(scrollTo).not.toHaveBeenCalled();
            ctx.state.scrollingTo?.sourceViewport?.jump?.dispatch?.();
            expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ animated: false, y: 20100 }));
            sendScroll(20100);
            scrollTo.mockClear();
            void ref.scrollToOffset({ animated: true, offset: 0 });
        } else {
            void ref.scrollToEnd({ animated: true });
        }
        const start = reverse ? 900 : 19200;
        expect(scrollTo).not.toHaveBeenCalled();
        expectAssigned(sizes, data, start);
        expect(ctx.state.containerItemKeys.has(reverse ? "0" : "199")).toBe(false);
        commitApproach(clock);
        expect(scrollTo.mock.calls.map(([p]) => [p.animated, p.y])).toEqual([
            [false, start],
            [true, reverse ? 0 : 20100],
        ]);
        sendScroll(start);
        expect(ctx.state.scrollBufferDirection).toBe(reverse ? -1 : 1);
        for (const offset of approachFrames(endFrames, reverse)) {
            advanceFrame(sizes, data, offset);
            // An intervening layout must keep the next frame covered.
            if (reverse) calculateItemsInView(ctx, { forceFullItemPositions: true });
        }
        expect(scrollTo).toHaveBeenCalledTimes(2);
    });
}

// Recorded iOS 60 Hz offsets. Fabric may still display the last committed
// assignments when the next JS update misses its presentation deadline.
const tallMotion = [
    152.67, 606, 1346.33, 2351.33, 3590, 5025, 6612.67, 8305, 10050, 11795, 13487.33, 15075, 16510, 17748.67, 18753.67,
    19494, 19947.33, 20100,
];
const shiftedMotion = [
    152.33, 604.67, 1343, 2345.33, 3581, 5012.67, 6596.33, 8284.33, 10025, 11765.67, 13453.67, 15037.67, 16469,
    17704.67, 18707, 19445.33, 19897.67, 20050,
];

for (const [frames, tallIndex, reverse] of [
    [tallMotion, 196, false],
    [shiftedMotion, 192, false],
    [tallMotion, 196, true],
] as const) {
    it(`covers one late iOS commit during ${reverse ? "reverse" : "forward"} travel past row ${tallIndex}`, () => {
        useNativeScroll();
        const clock = installFakeClock();
        restoreClock = clock.restore;
        const data = Array.from({ length: 200 }, (_, i) => i);
        const sizes = data.map((i) => (i === tallIndex ? 500 : 100));
        const { ref, scrollTo } = setup({ data, drawDistance: 250, getFixedItemSize: (_, i) => sizes[i] });
        ctx.state.scrollAdjustHandler = new ScrollAdjustHandler(ctx);
        calculateItemsInView(ctx);
        const end = frames.at(-1)!;
        if (reverse) {
            sendScroll(end);
            void ref.scrollToOffset({ animated: true, offset: 0 });
        } else {
            void ref.scrollToEnd({ animated: true, viewOffset: 20100 - end });
        }
        const start = reverse ? 900 : end - 900;
        commitApproach(clock);
        sendScroll(start);
        const offsets = approachFrames(frames, reverse);
        for (const [i, y] of offsets.entries()) {
            // Check both possible painted viewports BEFORE applying this event.
            const next = i + 1 < offsets.length ? expectAssigned(sizes, data, offsets[i + 1]) : [];
            const containers = next.map((index) => ctx.state.containerItemKeys.get(String(index)));
            advanceFrame(sizes, data, y);
            expect(next.map((index) => ctx.state.containerItemKeys.get(String(index)))).toEqual(containers);
        }
        expect(scrollTo.mock.calls.map(([p]) => [p.animated, p.y])).toEqual([
            [false, start],
            [true, reverse ? 0 : end],
        ]);
        expectCoverage(sizes, data, reverse ? 0 : end);
    });
}

it("keeps only the source and the jump viewport while waiting for the iOS animation", () => {
    useNativeScroll();
    const clock = installFakeClock();
    restoreClock = clock.restore;
    const data = Array.from({ length: 200 }, (_, i) => i);
    const sizes = data.map((i) => (i === 196 ? 500 : 100));
    const { ref, scrollTo } = setup({ data, drawDistance: 250, getFixedItemSize: (_, i) => sizes[i] });
    ctx.state.scrollAdjustHandler = new ScrollAdjustHandler(ctx);
    calculateItemsInView(ctx);
    scheduleFullDrawDistancePrewarm(ctx);
    clock.advance(500);
    void ref.scrollToEnd({ animated: true });

    expectAssigned(sizes, data, 0);
    expectAssigned(sizes, data, 19200);
    expect(ctx.state.scrollTargetPinnedRange).toEqual({ end: 194, start: 192 });
    expect(ctx.state.containerItemKeys.has("195")).toBe(false);
    expect(ctx.state.containerItemKeys.has("13")).toBe(false);
    ref.cancelScroll();
    const count = scrollTo.mock.calls.length;
    clock.advance(1000);
    expect(scrollTo.mock.calls.length).toBe(count);
});

it("waits for the row exposed when the jump viewport measures shorter than estimated", () => {
    useNativeScroll();
    const clock = installFakeClock();
    restoreClock = clock.restore;
    const data = Array.from({ length: 200 }, (_, i) => i);
    const { ref, scrollTo } = setup({ data, drawDistance: 250 });
    ctx.state.scrollAdjustHandler = new ScrollAdjustHandler(ctx);
    calculateItemsInView(ctx);
    void ref.scrollToOffset({ animated: true, offset: 10000 });
    expect(ctx.state.scrollTargetPinnedRange).toEqual({ end: 93, start: 91 });
    measureContainersInLayoutEffect(ctx, getContainerLayoutEffectScope(ctx));
    updateItemSizesBatch(
        ctx,
        ["91", "92", "93"].map((itemKey) => ({ itemKey, size: { height: 60, width: 300 } })),
    );
    clock.tick();
    expect(scrollTo).not.toHaveBeenCalled();
    expect(ctx.state.scrollTargetPinnedRange).toEqual({ end: 95, start: 91 });
    commitApproach(clock);
    expect(scrollTo.mock.calls.map(([p]) => [p.animated, p.y])).toEqual([
        [false, 9100],
        [true, 10000],
    ]);
});

it("releases the iOS approach on cancellation and keeps short reverse travel local", () => {
    useNativeScroll();
    const data = Array.from({ length: 200 }, (_, i) => i);
    const sizes = data.map((i) => (i === 196 ? 500 : 100));
    const { ref, scrollTo } = setup({ data, drawDistance: 250, getFixedItemSize: (_, i) => sizes[i] });
    ctx.state.refScroller.current!.getCurrentScrollOffset = () => ctx.state.lastNativeScroll ?? 0;
    calculateItemsInView(ctx);
    const clock = installFakeClock();
    restoreClock = clock.restore;
    void ref.scrollToEnd({ animated: true });
    commitApproach(clock);
    sendScroll(19200);
    sendScroll(19305);
    ref.cancelScroll();
    expectCoverage(sizes, data, 19305);
    expect(ctx.state.scrollTargetPinnedRange).toBeUndefined();
    scrollTo.mockClear();
    void ref.scrollToOffset({ animated: true, offset: 19205 });
    expect(scrollTo.mock.calls.map(([p]) => [p.animated, p.y])).toEqual([[true, 19205]]);
    expect(ctx.state.startBuffered).toBeGreaterThan(185);
    expect(ctx.state.endBuffered).toBeLessThan(200);
    sendScroll(19205);
    expectCoverage(sizes, data, 19205);
});

// Drive only physical observations. Before each write the current and incoming
// viewports must both have assigned rows, even if Android coalesces two events.
function driveAndroidMotion(
    clock: ReturnType<typeof installFakeClock>,
    writes: number[],
    sizes: number[],
    rows: number[],
    end: number,
) {
    let previous = ctx.state.scroll;
    const direction = Math.sign(end - previous);
    let count = 0;
    for (let i = 0; i < 90 && previous !== end; i++) {
        if (writes.length === count) clock.tick();
        if (writes.length === count) continue;
        expect(writes.length).toBe(count + 1);
        const y = writes[count++];
        expect((y - previous) * direction).toBeGreaterThan(0);
        expect(Math.abs(y - previous)).toBeLessThanOrEqual(451);
        expectAssigned(sizes, rows, previous);
        expectAssigned(sizes, rows, y);
        expect(ctx.state.containerItemKeys.size).toBeLessThan(40);
        if (count % 2 === 0 || y === end) sendScroll(y);
        previous = y;
    }
    expect(count).toBeGreaterThan(6);
    expect(previous).toBe(end);
    clock.advance(64);
    expect(writes).toHaveLength(count);
    expectCoverage(sizes, rows, end);
}

for (const offset of [1799, 1800, 1801, 10000]) {
    it(`preserves the Android path through ${offset} points around the six-viewport boundary`, () => {
        useNativeScroll("android");
        const clock = installFakeClock();
        const data = Array.from({ length: 200 }, (_, i) => i);
        const sizes = data.map(() => 100);
        const { ref, scrollTo } = setup({ data, drawDistance: 250, getFixedItemSize: () => 100 });
        const writes: number[] = [];
        scrollTo.mockImplementation(({ y }) => writes.push(y));
        try {
            calculateItemsInView(ctx);
            reissueClampedNativeEndScroll(ctx, 20000);
            void ref.scrollToOffset({ animated: true, offset });
            measureContainersInLayoutEffect(ctx, getContainerLayoutEffectScope(ctx));
            clock.tick();
            if (offset <= 1800) {
                expect(scrollTo.mock.calls.map(([p]) => [p.animated, p.y])).toEqual([[true, offset]]);
                expectAssigned(sizes, data, 0);
                expectAssigned(sizes, data, offset);
                expect(ctx.state.containerItemKeys.has("12")).toBe(false);
            } else {
                driveAndroidMotion(clock, writes, sizes, data, offset);
                writes.length = 0;
                void ref.scrollToOffset({ animated: true, offset: 0 });
                measureContainersInLayoutEffect(ctx, getContainerLayoutEffectScope(ctx));
                driveAndroidMotion(clock, writes, sizes, data, 0);
            }
        } finally {
            clock.restore();
        }
    });
}

it("stays within the lead until timeout then sends the pinned Android destination once", async () => {
    useNativeScroll("android");
    const clock = installFakeClock();
    const now = spyOn(Date, "now").mockImplementation(() => clock.now);
    const { ref, scrollTo } = setup({ dataSource: source(200), drawDistance: 250, getFixedItemSize: () => 100 });
    try {
        calculateItemsInView(ctx);
        reissueClampedNativeEndScroll(ctx, 20000);
        const pending = ref.scrollToOffset({ animated: true, offset: 10000 });
        measureContainersInLayoutEffect(ctx, getContainerLayoutEffectScope(ctx));
        clock.advance(3000);
        expect(ctx.state.scrollingTo).toBeUndefined();
        expect(ctx.state.scheduledWork.has(WorkKey.platformScrollCompletion)).toBe(false);
        expect(scrollTo.mock.calls.length).toBeGreaterThan(0);
        expect(scrollTo.mock.calls.slice(0, -1).every(([p]) => p.y <= 901)).toBe(true);
        expect(scrollTo.mock.calls.at(-1)![0]).toEqual({ animated: false, x: 0, y: 10000 });
        await pending;
    } finally {
        now.mockRestore();
        clock.restore();
    }
});

it("lands a short sticky Android motion once with pixel-rounded reports", async () => {
    useNativeScroll("android");
    const clock = installFakeClock();
    const { ref, scrollTo } = setup({
        dataSource: source(200),
        drawDistance: 250,
        getFixedItemSize: () => 100,
        stickyHeaderIndicesArr: [0],
        stickyHeaderIndicesSet: new Set([0]),
    });
    ctx.syncStickyOffset = mock();
    try {
        calculateItemsInView(ctx);
        reissueClampedNativeEndScroll(ctx, 20000);
        const pixels: number[] = [];
        scrollTo.mockImplementation(({ y }) => {
            pixels.push(Math.round(y * 2.625));
            sendScroll(pixels.at(-1)! / 2.625);
        });
        const pending = ref.scrollToOffset({ animated: true, offset: 7.25 });
        clock.advance(500);
        await pending;
        expect(pixels.length).toBeGreaterThan(1);
        expect(pixels.at(-1)).toBe(19);
        expect(pixels.every((pixel, i) => pixel > (pixels[i - 1] ?? 0))).toBe(true);
        expect(ctx.state.scheduledWork.has(WorkKey.platformScrollCompletion)).toBe(false);
    } finally {
        clock.restore();
    }
});

for (const [animated, tallIndex, viewOffset] of [
    [true, 196, 0],
    [true, 192, 50],
    [false, 192, 50],
] as const) {
    it(`waits for Android to mount the changed extent before end travel (animated=${animated}, offset=${viewOffset})`, async () => {
        useNativeScroll("android");
        const clock = installFakeClock();
        const data = Array.from({ length: 200 }, (_, i) => i);
        const sizes = data.map((i) => (i === tallIndex ? 500 : 100));
        const seen: number[] = [];
        const { ref, scrollTo } = setup({
            data,
            drawDistance: 250,
            getFixedItemSize: (_, i) => sizes[i],
            onFirstVisibleItemChanged: ({ index }) => seen.push(index),
        });
        try {
            ctx.state.scrollAdjustHandler = new ScrollAdjustHandler(ctx);
            calculateItemsInView(ctx);
            reissueClampedNativeEndScroll(ctx, 20000.76);
            seen.length = 0;
            let done = false;
            void ref.scrollToEnd({ animated, viewOffset }).then(() => {
                done = true;
            });
            clock.advance(32);
            expect(scrollTo).not.toHaveBeenCalled();
            expectCoverage(sizes, data, 0);
            expect(seen).toEqual([]);
            // The extent commit can emit a scroll event before the pending command is sent.
            sendScroll(0);
            const end = 20100 - viewOffset;
            reissueClampedNativeEndScroll(ctx, 20400);
            const writes: number[] = [];
            scrollTo.mockImplementation(({ y }) => writes.push(y));
            clock.tick();
            if (animated) {
                driveAndroidMotion(clock, writes, sizes, data, end);
                expect(seen.some((index) => index > 70 && index < 130)).toBe(true);
            } else {
                expect(scrollTo.mock.calls.map(([p]) => [p.animated, p.y])).toEqual([[false, end]]);
                expectAssigned(sizes, data, 0);
                expectAssigned(sizes, data, end);
                sendScroll(end);
            }
            clock.advance(32);
            await Promise.resolve();
            expect(done).toBe(true);
            expectCoverage(sizes, data, end);
            expect(seen.at(-1)).toBe(viewOffset ? 196 : 197);
            if (!animated) expect(seen).toEqual([196]);
            expect(ctx.state.containerItemKeys.size).toBeLessThan(25);
        } finally {
            clock.restore();
        }
    });
}

it("keeps both Android windows and their sticky headers assigned between an instant command and its event", async () => {
    useNativeScroll("android");
    const clock = installFakeClock();
    const data = Array.from({ length: 200 }, (_, i) => i);
    const sizes = data.map((i) => (i === 50 ? 500 : i === 80 ? 40 : 100));
    const stickyHeaderIndicesArr = [0, 50, 80, 150];
    const { ref, scrollTo, store } = setup({
        data,
        drawDistance: 250,
        getFixedItemSize: (_, i) => sizes[i],
        stickyHeaderIndicesArr,
        stickyHeaderIndicesSet: new Set(stickyHeaderIndicesArr),
    });
    const check = (y: number, sticky: number) => {
        expectAssigned(sizes, data, y);
        const id = ctx.state.containerItemKeys.get(String(sticky));
        expect(ctx.state.stickyContainerPool.has(id!)).toBe(true);
        expect(ctx.values.get(`containerPosition${id}`)).toBe(store.getOffset(sticky));
    };
    try {
        ctx.state.scrollAdjustHandler = new ScrollAdjustHandler(ctx);
        calculateItemsInView(ctx);
        reissueClampedNativeEndScroll(ctx, 20340);
        sendScroll(10000);
        let origin = 10000;
        let header = 80;
        for (const [offset, sticky] of [
            [16000, 150],
            [10000, 80],
            [0, 0],
            [16000, 150],
        ] as const) {
            scrollTo.mockClear();
            const done = ref.scrollToOffset({ animated: false, offset });
            measureContainersInLayoutEffect(ctx, getContainerLayoutEffectScope(ctx));
            clock.advance(32);
            expect(scrollTo.mock.calls.map(([point]) => [point.animated, point.y])).toEqual([[false, offset]]);
            check(origin, header);
            check(offset, sticky);
            // A layout adjustment can run completion checks before the native scroll event.
            ctx.state.scrollAdjustHandler.requestAdjust(0);
            clock.advance(16);
            expect(ctx.state.scrollingTo).toBeDefined();
            calculateItemsInView(ctx, { forceFullItemPositions: true });
            check(origin, header);
            check(offset, sticky);
            expect(ctx.state.containerItemKeys.size).toBeLessThan(26);
            sendScroll(offset);
            clock.advance(32);
            await done;
            expect(ctx.state.scrollingTo).toBeUndefined();
            expectCoverage(sizes, data, offset);
            origin = offset;
            header = sticky;
        }
    } finally {
        clock.restore();
    }
});

it("lets the ordinary buffer follow a short Android animation", () => {
    useNativeScroll("android");
    const clock = installFakeClock();
    const data = Array.from({ length: 200 }, (_, i) => i);
    const sizes = data.map(() => 100);
    const { ref, scrollTo } = setup({ data, drawDistance: 250, getFixedItemSize: () => 100 });
    try {
        calculateItemsInView(ctx);
        reissueClampedNativeEndScroll(ctx, 20000);
        void ref.scrollToOffset({ animated: true, offset: 900 });
        measureContainersInLayoutEffect(ctx, getContainerLayoutEffectScope(ctx));
        clock.advance(32);
        expect(scrollTo.mock.calls.map(([point]) => [point.animated, point.y])).toEqual([[true, 900]]);
        expect(ctx.state.containerItemKeys.has("8")).toBe(false);
        for (let y = 0; y <= 900; y += 25) advanceFrame(sizes, data, y);
    } finally {
        clock.restore();
    }
});

it("releases Android source protection on cancellation, interruption, replacement and silent completion", async () => {
    useNativeScroll("android");
    const clock = installFakeClock();
    const data = Array.from({ length: 200 }, (_, i) => i);
    const sizes = data.map(() => 100);
    const { ref, scrollTo } = setup({ data, drawDistance: 250, getFixedItemSize: () => 100 });
    const request = (offset: number) => {
        const done = ref.scrollToOffset({ animated: false, offset });
        measureContainersInLayoutEffect(ctx, getContainerLayoutEffectScope(ctx));
        clock.advance(32);
        expectAssigned(sizes, data, 0);
        expectAssigned(sizes, data, offset);
        return done;
    };
    try {
        ctx.state.scrollAdjustHandler = new ScrollAdjustHandler(ctx);
        calculateItemsInView(ctx);
        reissueClampedNativeEndScroll(ctx, 20000);
        const first = request(10000);
        ref.cancelScroll();
        await first;
        expectCoverage(sizes, data, 0);
        const second = request(14000);
        interruptUserScroll(ctx);
        await second;
        expectCoverage(sizes, data, 0);
        const third = request(16000);
        const last = request(18000);
        await third;
        clock.advance(1000);
        await last;
        expect(ctx.state.scrollingTo).toBeUndefined();
        expect(ctx.state.scrollTargetPinnedRange).toBeUndefined();
        expect(scrollTo.mock.calls.map(([point]) => point.y)).toEqual([10000, 14000, 16000, 18000]);
        expectCoverage(sizes, data, 18000);
        expect(ctx.state.containerItemKeys.size).toBeLessThan(26);
        // A new request can arrive between the native event and the completion frame.
        void ref.scrollToOffset({ animated: false, offset: 12000 });
        sendScroll(12000);
        void ref.scrollToOffset({ animated: false, offset: 4000 });
        expectAssigned(sizes, data, 12000);
        expectAssigned(sizes, data, 4000);
    } finally {
        clock.restore();
    }
});

it("drops pending Android travel on replacement or cancellation and keeps short requests animated", () => {
    useNativeScroll("android");
    const clock = installFakeClock();
    const { ref, scrollTo } = setup({
        dataSource: source(200),
        drawDistance: 250,
        getFixedItemSize: (_, i) => (i === 192 ? 500 : 100),
    });
    try {
        calculateItemsInView(ctx);
        reissueClampedNativeEndScroll(ctx, 20000);
        void ref.scrollToEnd({ animated: false, viewOffset: 50 });
        void ref.scrollToIndex({ animated: true, index: 100 });
        ref.cancelScroll();
        scrollTo.mockClear();
        reissueClampedNativeEndScroll(ctx, 20400);
        clock.advance(1000);
        expect(scrollTo).not.toHaveBeenCalled();
        void ref.scrollToOffset({ animated: true, offset: 180 });
        expect(scrollTo.mock.calls.map(([point]) => [point.animated, point.y])).toEqual([[true, 180]]);
    } finally {
        clock.restore();
    }
});

it("prepares a bounded reverse Android animation far from the original viewport", () => {
    useNativeScroll("android");
    const clock = installFakeClock();
    const getFixedItemSize = mock(() => 100);
    const { ref, scrollTo } = setup({ dataSource: source(100000), drawDistance: 250, getFixedItemSize });
    try {
        calculateItemsInView(ctx);
        reissueClampedNativeEndScroll(ctx, 10000000);
        sendScroll(9000000);
        getFixedItemSize.mockClear();
        void ref.scrollToIndex({ animated: true, index: 100 });
        expect(scrollTo).not.toHaveBeenCalled();
        measureContainersInLayoutEffect(ctx, getContainerLayoutEffectScope(ctx));
        clock.advance(32);
        expect(scrollTo.mock.calls.map(([point]) => [point.animated, point.y])).toEqual([
            [false, 10900],
            [true, 10000],
        ]);
        expect(ctx.state.containerItemKeys.has("100")).toBe(false);
        for (let i = 109; i < 112; i++) expect(ctx.state.containerItemKeys.has(String(i))).toBe(true);
        expect(getFixedItemSize.mock.calls.length).toBeLessThan(60);
        expect(ctx.state.containerItemKeys.size).toBeLessThan(25);
    } finally {
        clock.restore();
    }
});

it("keeps adjacent Android rows on the measured pixel grid", () => {
    useNativeScroll("android");
    const scale = 2.625;
    const density = spyOn(PixelRatio, "get").mockReturnValue(scale);
    try {
        const data = Array.from({ length: 20 }, (_, i) => String(i));
        const { ref, store } = setup({ data, drawDistance: 2500 });
        calculateItemsInView(ctx);
        // A 100pt row takes either 262 or 263 physical pixels at this density.
        const heights = data.map((_, i) => (i % 2 === 0 || i === 3 || i === 13 ? 263 : 262));
        const rows = data.map((itemKey, i) => ({
            itemKey,
            size: { height: Math.fround(heights[i] / scale), width: 300 },
        }));
        updateItemSizesBatch(ctx, rows);
        let top = 0;
        for (const [i, height] of heights.entries()) {
            expect(store.getOffset(i) * scale).toBeCloseTo(top);
            top += height;
        }
        expect(store.getTotalSize() * scale).toBeCloseTo(top);
        // Fabric can report the other rounded height after moving a mounted slot.
        updateItemSizes(ctx, { itemKey: "13", size: { height: 262 / scale, width: 300 } });
        expect(store.getSize(13) * scale).toBeCloseTo(263);
        ref.setItemSize("13", { height: 150.125, width: 300 });
        expect(store.getSize(13)).toBe(150.125);
    } finally {
        density.mockRestore();
    }
});

it("keeps Android fixed sizes when Fabric first measures a pixel-rounded slot", () => {
    useNativeScroll("android");
    const { store } = setup({ dataSource: source(200), getFixedItemSize: (_, index) => (index === 1 ? 100.04 : 100) });
    calculateItemsInView(ctx);
    const containerId = ctx.state.containerItemKeys.get("1")!;
    updateItemSizes(ctx, { containerId, itemKey: "1", size: { height: 99.80952, width: 300 } });
    expect(store.getSize(1)).toBe(100.04);
    expect(store.getTotalSize()).toBeCloseTo(20000.04);
});

it("retains the explicit Android offset through growth and pixel-rounded measurements after settlement", async () => {
    useNativeScroll("android");
    const clock = installFakeClock();
    const now = spyOn(Date, "now").mockImplementation(() => 10000 + clock.now);
    const { ref, store, scrollTo } = setup({
        dataSource: source(10),
        drawDistance: 250,
        maintainScrollAtEnd: normalizeMaintainScrollAtEnd(true),
        numColumns: 2,
        stylePaddingBottom: 12,
    });
    ctx.state.scrollAdjustHandler = new ScrollAdjustHandler(ctx);
    ctx.values.set("footerSize", 18);
    store.setMeasuredSize(9, 40);
    syncLayoutStoreState(ctx);
    const measure = (height: number) => updateItemSizes(ctx, { itemKey: "0", size: { height, width: 150 } });
    try {
        calculateItemsInView(ctx);
        reissueClampedNativeEndScroll(ctx, 530);
        let done = false;
        void ref.scrollToEnd({ animated: true, viewOffset: 5 }).then(() => {
            done = true;
        });
        expect(scrollTo.mock.calls[0][0].y).toBe(225);
        sendScroll(2);
        measure(150 + 2 / 3);
        const grown = store.getTotalSize();
        const end = getScrollRangeEnd(ctx) - 5;
        reissueClampedNativeEndScroll(ctx, 580 + 2 / 3);
        sendScroll(225);
        clock.advance(600);
        expect(scrollTo.mock.calls.at(-1)![0].y).toBe(end);
        sendScroll(end);
        clock.tick();
        await Promise.resolve();
        expect(done).toBe(true);
        // At 3x, 452 physical pixels cache as 150.625. The next pixel measures 151.
        measure(151);
        clock.advance(600);
        expect(store.getTotalSize()).toBe(grown);
        expect(ctx.state.scroll).toBe(end);
        for (const [point] of scrollTo.mock.calls.slice(1)) expect(point.y).toBe(end);
        measure(152);
        expect(store.getTotalSize()).toBeGreaterThan(grown + 1);
    } finally {
        now.mockRestore();
        clock.restore();
    }
});

it("bounds native animation work even when events skip thousands of rows", () => {
    useNativeScroll();
    const getFixedItemSize = mock(() => 100);
    const { ref } = setup({ dataSource: source(100000), drawDistance: 250, getFixedItemSize });
    calculateItemsInView(ctx);
    void ref.scrollToEnd({ animated: true });
    getFixedItemSize.mockClear();
    sendScroll(3000000);
    expect(ctx.state.startNoBuffer).toBe(30000);
    expect(ctx.state.containerItemKeys.size).toBeLessThan(40);
    expect(getFixedItemSize.mock.calls.length).toBeLessThan(60);
});

for (const [from, platform] of [
    [103, "macos"],
    [100, "macos"],
    [103, "ios"],
    [103, "android"],
] as const) {
    it(`repins the target viewport when row ${from} moves during animation on ${platform}`, async () => {
        if (platform !== "macos") useNativeScroll(platform);
        else Platform.OS = "macos";
        const rows = Array.from({ length: 2000 }, (_, i) => i);
        let revision = 0;
        const dataSource = {
            ...source(rows.length),
            getItem: (i: number) => rows[i],
            getKey: (i: number) => String(rows[i]),
            getRevision: () => revision,
        };
        const { ref, scrollTo } = setup({
            dataSource,
            drawDistance: 250,
            maintainVisibleContentPosition: { data: true, size: true },
        });
        ctx.state.scrollAdjustHandler = new ScrollAdjustHandler(ctx);
        calculateItemsInView(ctx);
        const android = platform === "android";
        const clock = android || platform === "ios" ? installFakeClock() : undefined;
        restoreClock = clock?.restore;
        const writes: number[] = [];
        if (android) {
            reissueClampedNativeEndScroll(ctx, rows.length * 100);
            scrollTo.mockImplementation(({ y }) => writes.push(y));
        }
        void ref.scrollToIndex({ animated: true, index: 100 });
        const sizes = rows.map(() => 100);
        if (clock && android) {
            measureContainersInLayoutEffect(ctx, getContainerLayoutEffectScope(ctx));
            clock.advance(32);
            expect(writes).toHaveLength(1);
            expect(writes[0]).toBeGreaterThan(0);
            expect(writes[0]).toBeLessThan(300);
            expectAssigned(sizes, rows, writes[0]);
            sendScroll(writes.shift()!);
        } else if (clock) {
            commitApproach(clock);
            sendScroll(9100);
            advanceFrame(sizes, rows, approachFrames(indexFrames)[0]);
        }
        expect(ctx.state.scrollTargetPinnedRange).toEqual({ end: 103, start: 100 });
        revision++;
        rows.splice(1900, 0, ...rows.splice(from, 1));
        const batches: DataSourceMutationBatch[] = [
            {
                length: rows.length,
                operations: [{ count: 1, from, to: 1900, type: "move" }],
                previousLength: rows.length,
                previousRevision: 0,
                revision,
            },
        ];
        const result = applyDataSourceMutationBatches(ctx, dataSource, batches);
        expect(result).toBeUndefined();
        ctx.state.dataChangeEpoch++;
        ctx.state.dataSourceChange = ctx.state.pendingDataSourceChange;
        ctx.state.pendingDataSourceChange = undefined;
        ctx.state.didDataChange = true;
        syncLayoutStoreState(ctx);
        checkResetContainers(ctx, []);
        await Promise.resolve();
        expect(ctx.values.get(Signal.scrollAdjustPending) ?? 0).toBe(from === 100 ? 180000 : 0);
        const start = from === 100 ? 1900 : 100;
        expect(ctx.state.scrollingTo?.index).toBe(start);
        expect(ctx.state.scrollTargetPinnedRange).toEqual({ end: start + 3, start });
        expect(ctx.state.containerItemKeys.size).toBeLessThan(20);
        for (let i = start; i < start + 3; i++) expect(ctx.state.containerItemKeys.has(String(rows[i]))).toBe(true);
        if (platform === "ios") {
            for (const offset of approachFrames(indexFrames).slice(1)) advanceFrame(sizes, rows, offset);
        } else if (clock) {
            driveAndroidMotion(clock, writes, sizes, rows, 10000);
        } else {
            ctx.state.scroll = ctx.state.scrollPending = 10000;
        }
        finishScrollTo(ctx);
        expect(ctx.state.scroll).toBe(start * 100);
        expect(ctx.values.get(Signal.scrollAdjustPending) ?? 0).toBe(0);
    });
}

it("targets the tallest final grid cell for end but preserves explicit last-item alignment", () => {
    const { store, ref, scrollTo } = setup({
        data: Array.from({ length: 10 }, (_, i) => i),
        maintainScrollAtEnd: normalizeMaintainScrollAtEnd(true),
        numColumns: 2,
        stylePaddingBottom: 12,
    });
    ctx.values.set("footerSize", 18);
    for (let i = 0; i < 10; i++) store.setMeasuredSize(i, i === 9 ? 40 : 100);
    syncLayoutStoreState(ctx);
    expect(resolveInitialScrollOffset(ctx, { index: 9, kind: "end", viewPosition: 1 })).toBe(230);
    void ref.scrollToEnd({ animated: false, viewOffset: 5 });
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ y: 225 }));
    ctx.values.set("footerSize", 28);
    expect(getCurrentTargetOffset(ctx, ctx.state.scrollingTo!)).toBe(235);
    expect(doMaintainScrollAtEnd(ctx, { immediate: true })).toBe(true);
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ y: 235 }));
    void ref.scrollToIndex({ animated: false, index: 9, viewPosition: 1 });
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ y: 140 }));
});

it("keeps unresolved end navigation sparse while array index navigation resolves the exact prefix", () => {
    let reads = 0;
    const { ref, scrollTo } = setup({
        data: Array.from({ length: 50000 }, (_, i) => i),
        getFixedItemSize: (_, i) => {
            reads++;
            return i === 300 ? 175 : 100;
        },
    });
    void ref.scrollToEnd({ animated: false });
    expect(reads).toBeLessThan(50);
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ y: 4999700 }));
    void ref.scrollToIndex({ animated: false, index: 49000 });
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ y: 4900075 }));
});

it("resolves a cold key with a validated source index without visiting the prefix", () => {
    const getKey = mock(String);
    const { ref, scrollTo } = setup({ dataSource: { ...source(10000), getIndex: Number, getKey } });
    void ref.scrollToKey({ animated: false, key: "9000" });
    expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ y: 900000 }));
    expect(ctx.state.scrollingTo?.key).toBe("9000");
    expect(getKey.mock.calls.length).toBeLessThan(40);
    expect(ref.getState().sizeAtIndex(8000)).toBeUndefined();
});

it("rechecks a queued source key when the row is prepared without a revision", () => {
    const clock = installFakeClock();
    const { ref, scrollTo } = setup({ dataSource: source(10000) });
    try {
        void ref.scrollToKey({ animated: false, key: "9000" });
        clock.advance(32);
        expect(scrollTo).not.toHaveBeenCalled();
        materializeLayoutStoreRange(ctx, 9000, 9000);
        clock.advance(48);
        expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ y: 900000 }));
    } finally {
        clock.restore();
    }
});

it("rejects invalid and stale source indices and never scans a source without a resolver", async () => {
    const clock = installFakeClock();
    const now = spyOn(Date, "now").mockImplementation(() => 10000 + clock.now);
    const getKey = mock(String);
    const { ref, scrollTo } = setup({ dataSource: { ...source(10000), getKey } });
    try {
        for (const index of [undefined, -1, 0.5, 10000, 7]) {
            ctx.state.props.dataSource = {
                ...source(10000),
                getIndex: index === undefined ? undefined : () => index,
                getKey,
            };
            const pending = ref.scrollToKey({ animated: false, key: "9000" });
            clock.advance(820);
            await pending;
        }
        expect(scrollTo).not.toHaveBeenCalled();
        expect(getKey.mock.calls.every(([i]) => Number.isInteger(i) && i >= 0 && i < 10)).toBe(true);
        expect(getKey.mock.calls.length).toBeLessThan(20);
    } finally {
        now.mockRestore();
        clock.restore();
    }
});

for (const key of ["9000", "absent"]) {
    it(`scans an unchanged array at most once for key ${key}`, async () => {
        const clock = installFakeClock();
        const now = spyOn(Date, "now").mockImplementation(() => 10000 + clock.now);
        let reads = 0;
        const data = Array.from({ length: 10000 }, (_, i) => i);
        const { ref, scrollTo } = setup({
            data,
            keyExtractor: (item) => {
                reads++;
                return String(item);
            },
        });
        try {
            const pending = ref.scrollToKey({ animated: false, key });
            if (key === "absent") {
                clock.advance(820);
                await pending;
                expect(scrollTo).not.toHaveBeenCalled();
            } else {
                expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ y: 900000 }));
            }
            expect(reads).toBeLessThan(10050);
        } finally {
            now.mockRestore();
            clock.restore();
        }
    });
}

it("finds a missing queued key after an in-place array revision", () => {
    const clock = installFakeClock();
    const data = Array.from({ length: 100 }, (_, i) => i);
    const { ref, scrollTo } = setup({ data });
    try {
        void ref.scrollToKey({ animated: false, key: "999" });
        clock.advance(32);
        data[80] = 999;
        ctx.state.props.dataVersion = 1;
        clock.advance(48);
        expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ y: 8000 }));
    } finally {
        clock.restore();
    }
});

for (const mode of ["sticky", "snap"]) {
    it(`bounds ${mode} lookups on ordinary scroll with 10,000 indices`, () => {
        const indices = Array.from({ length: 10000 }, (_, i) => i * 10);
        const getKey = mock(String);
        const { store } = setup({
            dataSource: { ...source(100000), getKey },
            ...(mode === "sticky"
                ? { stickyHeaderIndicesArr: indices, stickyHeaderIndicesSet: new Set(indices) }
                : { snapToIndices: indices }),
        });
        calculateItemsInView(ctx);
        const offsets = spyOn(store, "getOffset");
        const snap = ctx.values.get("snapToOffsets");
        getKey.mockClear();
        try {
            jump(250);
            expect(offsets.mock.calls.length).toBeLessThan(60);
            expect(getKey.mock.calls.length).toBeLessThan(20);
            if (mode === "snap") expect(ctx.values.get("snapToOffsets")).toBe(snap);
        } finally {
            offsets.mockRestore();
        }
    });
}

it("invalidates ordered snap offsets after equal-total edits and index changes", () => {
    const { store } = setup({ dataSource: source(20), snapToIndices: [10, 1, 10, 0] });
    expect(ctx.values.get("snapToOffsets")).toEqual([1000, 100, 1000, 0]);
    store.setMeasuredSize(0, 150);
    store.setMeasuredSize(1, 50);
    syncLayoutStoreState(ctx);
    expect(ctx.values.get("snapToOffsets")).toEqual([1000, 150, 1000, 0]);
    ctx.state.props.snapToIndices = [1, 0];
    syncLayoutStoreState(ctx);
    expect(ctx.values.get("snapToOffsets")).toEqual([150, 0]);
});

it("keeps grid snaps until the row height changes and invalidates equal-total moves", () => {
    const { store } = setup({ dataSource: source(20), numColumns: 2, snapToIndices: [4, 2, 0] });
    const offsets = ctx.values.get("snapToOffsets");
    store.setMeasuredSize(0, 40);
    syncLayoutStoreState(ctx);
    expect(ctx.values.get("snapToOffsets")).toBe(offsets);
    store.setMeasuredSize(1, 150);
    syncLayoutStoreState(ctx);
    expect(ctx.values.get("snapToOffsets")).toEqual([250, 150, 0]);
    store.move(0, 2, 2);
    syncLayoutStoreState(ctx);
    expect(ctx.values.get("snapToOffsets")).toEqual([250, 100, 0]);
});

for (const mode of ["initial", "follow"]) {
    it(`uses the tallest final sibling on a cold source grid for ${mode}`, () => {
        let reads = 0;
        const { scrollTo } = setup({
            dataSource: source(10000),
            getFixedItemSize: (_, index) => {
                reads++;
                return index === 9998 ? 180 : index === 9999 ? 40 : 100;
            },
            numColumns: 2,
        });
        if (mode === "initial") {
            expect(resolveInitialScrollOffset(ctx, { index: 9999, kind: "end", viewPosition: 1 })).toBe(499780);
        } else {
            ctx.state.maintainingScrollAtEnd = "instant";
            scrollToEnd(ctx, { animated: false });
            expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ y: 499780 }));
        }
        expect(reads).toBeLessThan(50);
    });
}

it("prepares only the destination window when following an array append", () => {
    const clock = installFakeClock();
    const data = Array.from({ length: 10000 }, (_, i) => i);
    let reads = 0;
    const { scrollTo } = setup({
        data,
        getFixedItemSize: () => {
            reads++;
            return 100;
        },
    });
    ctx.state.props.maintainScrollAtEnd = normalizeMaintainScrollAtEnd(true);
    try {
        calculateItemsInView(ctx);
        ctx.values.set("isFollowingEnd", true);
        ctx.state.previousData = data;
        ctx.state.props.data = [...data, 10000];
        ctx.state.didDataChange = true;
        ctx.state.dataChangeEpoch++;
        calculateItemsInView(ctx, { dataChanged: true });
        ctx.state.didDataChange = false;
        expect(doMaintainScrollAtEnd(ctx)).toBe(true);
        clock.advance(16);
        expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ y: 999800 }));
        expect(reads).toBeLessThan(60);
    } finally {
        clock.restore();
    }
});

it("matches dense viewports and item alignment through seeded moves and replacements", () => {
    let seed = 1341;
    const random = (n: number) => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed % n;
    };
    const keys = Array.from({ length: 100 }, (_, i) => i);
    const sizes = keys.map(() => random(180) + 20);
    let revision = 0;
    const dataSource = {
        ...source(keys.length),
        getItem: (index: number) => keys[index],
        getKey: (index: number) => String(keys[index]),
        getRevision: () => revision,
    };
    const { ref, store, scrollTo } = setup({ dataSource });
    sizes.forEach((size, index) => store.setMeasuredSize(index, size));
    syncLayoutStoreState(ctx);
    calculateItemsInView(ctx);
    const sum = (a: number[]) => a.reduce((v, n) => v + n, 0);
    for (let step = 0; step < 12; step++) {
        const from = random(keys.length);
        const to = step % 2 ? from : random(keys.length);
        const [old] = keys.splice(from, 1);
        if (step % 2) sizes.push(random(180) + 20);
        keys.splice(to, 0, step % 2 ? sizes.length - 1 : old);
        revision++;
        const result = applyDataSourceMutationBatches(ctx, dataSource, [
            {
                length: keys.length,
                operations: [
                    step % 2
                        ? { deleteCount: 1, index: from, insertCount: 1, type: "splice" }
                        : { count: 1, from, to, type: "move" },
                ],
                previousLength: keys.length,
                previousRevision: revision - 1,
                revision,
            },
        ]);
        expect(result).toBeUndefined();
        if (step % 2) store.setMeasuredSize(to, sizes.at(-1)!);
        ctx.state.dataChangeEpoch++;
        ctx.state.didDataChange = true;
        ctx.state.dataSourceChange = ctx.state.pendingDataSourceChange;
        ctx.state.pendingDataSourceChange = undefined;
        calculateItemsInView(ctx, { dataChanged: true });
        ctx.state.didDataChange = false;
        ctx.state.dataSourceChange = undefined;
        const dense = keys.map((key) => sizes[key]);
        expect(store.getTotalSize()).toBe(sum(dense));
        expectCoverage(dense, keys, ctx.state.scroll);
        const offset = random(sum(dense) - 300);
        jump(offset);
        expectCoverage(dense, keys, offset);
        const index = random(keys.length);
        const viewPosition = (step % 3) / 2;
        const expected = Math.max(
            0,
            Math.min(sum(dense) - 300, sum(dense.slice(0, index)) - (300 - dense[index]) * viewPosition - 5),
        );
        void ref.scrollToIndex({ animated: false, index, viewOffset: 5, viewPosition });
        expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ y: expected }));
        expectCoverage(dense, keys, expected);
        ref.cancelScroll();
    }
});

for (const animated of [false, true]) {
    it(`settles the destination sticky pair before an end command (animated=${animated})`, () => {
        const data = Array.from({ length: 200 }, (_, i) => i);
        const sizes = data.map((i) => (i === 50 ? 2400 : 100));
        const stickyHeaderIndicesArr = [0, 50, 80];
        const onFirstVisibleItemChanged = mock();
        const { ref, scrollTo } = setup({
            data,
            drawDistance: 250,
            getFixedItemSize: (_, i) => sizes[i],
            onFirstVisibleItemChanged,
            stickyHeaderIndicesArr,
            stickyHeaderIndicesSet: new Set(stickyHeaderIndicesArr),
        });
        calculateItemsInView(ctx);
        onFirstVisibleItemChanged.mockClear();
        void ref.scrollToEnd({ animated });
        if (animated) {
            expectCoverage(sizes, data, 0);
            expect(onFirstVisibleItemChanged).not.toHaveBeenCalled();
            expect(ctx.values.get("activeStickyIndex")).toBe(0);
            jump(scrollTo.mock.calls.at(-1)![0].y);
        }
        expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ y: 22000 }));
        expect(onFirstVisibleItemChanged.mock.calls.map(([event]) => event.index)).toEqual([197]);
        expectCoverage(sizes, data, 22000);
    });

    it(`uses newly reachable near-tail alignment (animated=${animated})`, () => {
        const { ref, scrollTo } = setup({
            data: Array.from({ length: 200 }, (_, i) => i),
            drawDistance: 250,
            getFixedItemSize: (_, i) => (i === 199 ? 500 : 100),
        });
        calculateItemsInView(ctx);
        void ref.scrollToIndex({ animated, index: 198, viewPosition: 0 });
        expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ y: 19800 }));
        expect(ctx.state.scrollTargetPinnedRange).toEqual({ end: 199, start: 198 });
        expect(ctx.state.startNoBuffer).toBe(animated ? 0 : 198);
    });
}

it("publishes the corrected sticky header and range together for an instant source index", () => {
    const stickyHeaderIndicesArr = [0, 50, 80, 150];
    const onStickyHeaderChange = mock();
    const { ref, scrollTo } = setup({
        dataSource: source(200),
        drawDistance: 250,
        getFixedItemSize: (_, i) => (i === 50 ? 2400 : 100),
        onStickyHeaderChange,
        stickyHeaderIndicesArr,
        stickyHeaderIndicesSet: new Set(stickyHeaderIndicesArr),
    });
    calculateItemsInView(ctx);
    onStickyHeaderChange.mockClear();
    void ref.scrollToIndex({ animated: false, index: 100 });
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ y: 12300 }));
    expect(onStickyHeaderChange.mock.calls.map(([event]) => event.index)).toEqual([80]);
    expect(ctx.state.startNoBuffer).toBe(100);
});

for (const [height, header, padding] of [
    [0, 0, 0],
    [20, 0, 0],
    [50, 0, 0],
    [20, 180, 0],
    [20, 60, 120],
]) {
    it(`covers the first clamped frame for a ${height}px tail, ${header}px header and ${padding}px padding`, () => {
        const data = Array.from({ length: 200 }, (_, i) => i);
        const seen: number[] = [];
        const { store } = setup({
            data,
            drawDistance: 250,
            getFixedItemSize: (_, i) => (i > 160 ? height : 100),
            onFirstVisibleItemChanged: ({ index }) => seen.push(index),
        });
        ctx.values.set("headerSize", header);
        ctx.values.set(Signal.stylePaddingTop, padding);
        calculateItemsInView(ctx);
        seen.length = 0;
        sendScroll(getScrollRangeEnd(ctx));
        expectCoverage(
            data.map((i) => store.getSize(i)),
            data,
            getScrollRangeEnd(ctx) - header - padding,
        );
        expect(seen).toEqual([height ? 200 - 300 / height : 158]);
    });
}

it("clamps short content below a header only when the list owns the scroll", () => {
    const data = [0, 1];
    setup({ data, getFixedItemSize: () => 100 });
    ctx.values.set("headerSize", 60);
    ctx.state.scroll = 400;
    calculateItemsInView(ctx);
    expectCoverage([100, 100], data, -60);
    ctx.state.props.hasExternalScroll = true;
    calculateItemsInView(ctx, { forceFullItemPositions: true });
    expect(ctx.state.idsInView).toEqual([]);
});

const shiftedTail = [500, 100, 100, 100, 100, 100, 100, 100];
for (const { tail, viewOffset = 0, animated = true, first = 197 } of [
    { tail: [500, 100, 100, 100] },
    { tail: [2400, 100, 100, 100] },
    { tail: [450, 60, 40, 180, 80] },
    { first: 196, tail: shiftedTail, viewOffset: 50 },
    { animated: false, first: 196, tail: shiftedTail, viewOffset: 50 },
    { first: 196, tail: shiftedTail, viewOffset: 26 },
]) {
    it(`prepares the buffered end for tail ${tail}, offset ${viewOffset}, animated=${animated}`, async () => {
        Platform.OS = "web";
        const data = Array.from({ length: 200 }, (_, i) => i);
        const sizes = data.map((i) => tail[i - (data.length - tail.length)] ?? 100);
        const seen: number[] = [];
        const getFixedItemSize = mock((_: unknown, i: number) => sizes[i]);
        const { ref, scrollTo } = setup({
            data,
            drawDistance: 250,
            getFixedItemSize,
            maintainVisibleContentPosition: { data: false, size: false },
            onFirstVisibleItemChanged: ({ index }) => seen.push(index),
        });
        const events = Object.assign(new EventTarget(), { onscrollend: null });
        let observed = 0;
        Object.assign(ctx.state.refScroller.current!, {
            getCurrentScrollOffset: () => observed,
            getMaxScrollOffset: () => getScrollRangeEnd(ctx),
            getScrollEventTarget: () => events,
        });
        ctx.state.scrollAdjustHandler = new ScrollAdjustHandler(ctx);
        const clock = installFakeClock();
        try {
            calculateItemsInView(ctx);
            seen.length = 0;
            let done = false;
            void ref.scrollToEnd({ animated, viewOffset }).then(() => {
                done = true;
            });
            if (animated) {
                expectCoverage(sizes, data, 0);
                expect(seen).toEqual([]);
            }
            const end = sizes.reduce((sum, size) => sum + size, 0) - 300 - viewOffset;
            observed = scrollTo.mock.calls[0][0].y;
            expect(observed).toBe(end);
            sendScroll(observed);
            events.dispatchEvent(new Event("scroll"));
            events.dispatchEvent(new Event("scrollend"));
            clock.tick();
            await Promise.resolve();
            expect(done).toBe(true);
            expect(scrollTo).toHaveBeenCalledTimes(1);
            expect(ctx.state.scroll).toBe(end);
            expect(seen).toEqual([first]);
            expectCoverage(sizes, data, end);
            expect(getFixedItemSize.mock.calls.length).toBeLessThan(50);
        } finally {
            clock.restore();
        }
    });
}

for (const [viewOffset, expected] of [
    [4000050, 1000050],
    [6000000, 0],
    [-50, 4999750],
    [24, 4999676],
]) {
    it(`prepares only the reachable end window for viewOffset ${viewOffset}`, () => {
        useNativeScroll();
        const getFixedItemSize = mock((_: unknown, i: number) => (i === 9992 || i === 49992 ? 500 : 100));
        const { ref, scrollTo } = setup({ dataSource: source(50000), drawDistance: 250, getFixedItemSize });
        calculateItemsInView(ctx);
        const clock = installFakeClock();
        restoreClock = clock.restore;
        void ref.scrollToEnd({ animated: true, viewOffset });
        commitApproach(clock);
        expect(scrollTo.mock.calls.map(([point]) => point.y)).toEqual(
            expected ? [expected - 900, expected] : [expected],
        );
        expect(getFixedItemSize.mock.calls.length).toBeLessThan(50);
    });
}

for (const numColumns of [1, 2]) {
    it(`keeps the content end across deferred measurement in ${numColumns} column(s)`, () => {
        Platform.OS = "macos";
        const { ref, store, scrollTo } = setup({
            data: Array.from({ length: 10 }, (_, i) => i),
            drawDistance: 250,
            numColumns,
            stylePaddingBottom: 12,
        });
        ctx.state.scrollAdjustHandler = new ScrollAdjustHandler(ctx);
        ctx.values.set("footerSize", 18);
        if (numColumns === 2) store.setMeasuredSize(9, 40);
        syncLayoutStoreState(ctx);
        calculateItemsInView(ctx);
        void ref.scrollToEnd({ animated: true, viewOffset: 5 });
        const issued = scrollTo.mock.calls.at(-1)![0].y;
        updateItemSizes(ctx, { itemKey: "0", size: { height: 150, width: 300 } });
        expect(ctx.values.get(Signal.scrollAdjustPending)).toBe(50);
        ctx.state.scroll = ctx.state.scrollPending = issued;
        finishScrollTo(ctx);
        expect(ctx.state.scroll).toBe(numColumns === 2 ? 275 : 775);
    });
}

it("preserves an explicit end offset when replaying after an animated footer change", () => {
    const clock = installFakeClock();
    try {
        const { ref, scrollTo } = setup({
            data: Array.from({ length: 10 }, (_, i) => i),
            maintainScrollAtEnd: normalizeMaintainScrollAtEnd(true),
            stylePaddingBottom: 12,
        });
        ctx.values.set("footerSize", 18);
        calculateItemsInView(ctx);
        void ref.scrollToEnd({ animated: true, viewOffset: 25 });
        ctx.values.set("footerSize", 38);
        doMaintainScrollAtEnd(ctx, { immediate: true });
        ctx.state.scroll = ctx.state.scrollPending = getCurrentTargetOffset(ctx, ctx.state.scrollingTo!);
        finishScrollTo(ctx);
        clock.advance(16);
        expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ y: 725 }));
    } finally {
        clock.restore();
    }
});

it("retains the measured key through an in-place array reorder", () => {
    const data = Array.from({ length: 200 }, (_, i) => i);
    const { ref, store, scrollTo } = setup({ data, drawDistance: 250 });
    calculateItemsInView(ctx);
    updateItemSizes(ctx, { itemKey: "1", size: { height: 140, width: 300 } });
    expect(store.getSize(1)).toBe(140);
    ctx.state.previousData = data;
    [data[1], data[150]] = [data[150], data[1]];
    ctx.state.props.dataVersion = 1;
    ctx.state.dataChangeEpoch++;
    ctx.state.didDataChange = true;
    checkResetContainers(ctx, data);
    ctx.state.didDataChange = false;
    expect(ctx.state.indexByKey.get("1")).toBe(150);
    expect(ctx.state.indexByKey.get("150")).toBe(1);
    expect(store.getSize(1)).toBe(100);
    expect(store.getSize(150)).toBe(140);
    void ref.scrollToKey({ animated: false, key: "1" });
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ y: 15000 }));
    expect(ctx.state.scrollingTo?.key).toBe("1");
});

it("refreshes the destination even when the old clamp equals the current scroll", () => {
    const { ref, scrollTo } = setup({
        data: Array.from({ length: 200 }, (_, i) => i),
        drawDistance: 250,
        getFixedItemSize: (_, i) => (i === 199 ? 500 : 100),
    });
    ctx.state.scroll = ctx.state.scrollPending = 19700;
    void ref.scrollToIndex({ animated: false, index: 198, viewPosition: 0 });
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ y: 19800 }));
    expect(ctx.state.startNoBuffer).toBe(198);
    expect(ctx.state.scrollTargetPinnedRange).toEqual({ end: 199, start: 198 });
});

for (const request of ["jump", "end", "animated"]) {
    it(`keeps fixed-size work linear while resolving a collapsed source tail on ${request}`, () => {
        let calls = 0;
        const { ref } = setup({
            dataSource: source(10000),
            drawDistance: 250,
            getFixedItemSize: (_, index) => {
                calls++;
                return index >= 9500 ? 0 : 100;
            },
        });
        calculateItemsInView(ctx);
        if (request === "jump") jump(999700);
        else void ref.scrollToEnd({ animated: request === "animated" });
        expect(ctx.state.startNoBuffer).toBe(request === "animated" ? 0 : 9497);
        expect(calls).toBeLessThan(1100);
    });
}

it("reports the same visible identities and events across cached and full passes", () => {
    const run = (forceFullItemPositions: boolean) => {
        const events: string[] = [];
        const { store } = setup({
            data: Array.from({ length: 30 }, (_, i) => i),
            drawDistance: 150,
            onFirstVisibleItemChanged: ({ key }) => events.push(`first ${key}`),
            onStickyHeaderChange: ({ index }) => events.push(`header ${index}`),
            stickyHeaderIndicesArr: [0, 4, 15],
            stickyHeaderIndicesSet: new Set([0, 4, 15]),
            viewabilityConfig: { startOffset: 30 },
        });
        ctx.state.viewabilityPairs = [
            {
                onViewableItemsChanged: ({ viewableItems }) =>
                    events.push(`visible ${viewableItems.map((item) => item.key).join()}`),
                viewabilityConfig: { id: "visible", itemVisiblePercentThreshold: 1 },
            },
        ];
        const scan = spyOn(store, "findIndexRangeAtOffsets");
        try {
            const frames = [260, 278, 301, 315, 399, 400, 402, 415, 378].map((scroll) => {
                ctx.state.scroll = scroll;
                scan.mockClear();
                calculateItemsInView(ctx, { forceFullItemPositions, scrollVelocity: 0 });
                const { startNoBuffer, endNoBuffer, idsInView } = ctx.state;
                return {
                    cached: !scan.mock.calls.length,
                    endNoBuffer,
                    events: events.splice(0),
                    idsInView,
                    startNoBuffer,
                };
            });
            expect(frames.some((frame) => frame.cached)).toBe(!forceFullItemPositions);
            expect(frames.flatMap((frame) => frame.events)).toContain("header 4");
            expect(frames.flatMap((frame) => frame.events)).toContain("first 3");
            expect(frames.flatMap((frame) => frame.events).some((event) => event.startsWith("visible "))).toBe(true);
            return frames.map(({ cached, ...frame }) => frame);
        } finally {
            scan.mockRestore();
            ctx.state.scheduledWork.dispose();
        }
    };
    expect(run(false)).toEqual(run(true));
});

it("resolves a destination sticky pair before the first header becomes active", () => {
    const headers = [50, 80];
    const onStickyHeaderChange = mock();
    const { ref, scrollTo } = setup({
        data: Array.from({ length: 200 }, (_, i) => i),
        drawDistance: 250,
        getFixedItemSize: (_, i) => (i === 50 ? 2400 : 100),
        onStickyHeaderChange,
        stickyHeaderIndicesArr: headers,
        stickyHeaderIndicesSet: new Set(headers),
    });
    calculateItemsInView(ctx);
    void ref.scrollToEnd({ animated: true });
    expect(scrollTo).toHaveBeenLastCalledWith(expect.objectContaining({ y: 22000 }));
    expect(onStickyHeaderChange).not.toHaveBeenCalled();
    expect(ctx.state.startNoBuffer).toBe(0);
    expect(ctx.state.idsInView).not.toContain("80");
    expect(ctx.state.containerItemKeys.has("199")).toBe(true);
});

it("recycles a bounded set of header slots when crossing sections in either direction", () => {
    const headers = Array.from({ length: 60 }, (_, i) => i * 10);
    setup({
        data: Array.from({ length: 600 }, (_, i) => i),
        drawDistance: 0,
        stickyHeaderIndicesArr: headers,
        stickyHeaderIndicesSet: new Set(headers),
    });
    ctx.values.set("numContainers", 6);
    const { containerItemKeys } = ctx.state;
    const visit = (section: number) => {
        jump(section * 1000 + 100);
        expect(ctx.values.get("activeStickyIndex")).toBe(section * 10);
        expect(containerItemKeys.has(String(section * 10))).toBe(true);
        expect(containerItemKeys.has(String(section * 10 + 1))).toBe(true);
    };
    for (let i = 0; i < 50; i++) {
        visit(i);
        jump(i * 1000 + 700);
    }
    const forward = ctx.values.get("numContainers");
    for (let i = 49; i >= 0; i--) visit(i);
    expect(forward).toBeLessThan(16);
    expect(containerItemKeys.size).toBeLessThan(12);
    expect(ctx.values.get("numContainers")).toBeLessThan(16);
});

it("reuses the header slot when replacing all keys at the same indices", () => {
    const headers = [0, 10];
    const data = Array.from({ length: 20 }, (_, i) => i);
    setup({ data, drawDistance: 0, stickyHeaderIndicesArr: headers, stickyHeaderIndicesSet: new Set(headers) });
    calculateItemsInView(ctx);
    const slot = ctx.state.containerItemKeys.get("0")!;
    const next = data.map((id) => id + 20);
    ctx.state.previousData = data;
    ctx.state.props.data = next;
    ctx.state.dataChangeEpoch++;
    ctx.state.didDataChange = true;
    checkResetContainers(ctx, next);
    expect(ctx.state.containerItemKeys.get("20")).toBe(slot);
    expect(ctx.values.get(slotSignal.data(slot))).toBe(20);
    expect(ctx.state.containerItemKeys.has("0")).toBe(false);
});

it("skips retained rows when a header is released and an offscreen pin stays mounted", () => {
    const headers = [0, 10, 20, 30];
    const getItem = mock((index: number) => index);
    const { store } = setup({
        alwaysRenderIndicesSet: new Set([150]),
        dataSource: { ...source(200), getItem },
        drawDistance: 0,
        stickyHeaderIndicesArr: headers,
        stickyHeaderIndicesSet: new Set(headers),
    });
    jump(500);
    jump(1100);
    const pin = ctx.state.containerItemKeys.get("150")!;
    getItem.mockClear();
    jump(2100);
    expect(ctx.state.containerItemKeys.has("0")).toBe(false);
    expect(ctx.state.containerItemKeys.get("150")).toBe(pin);
    expect(ctx.values.get(`containerPosition${pin}`)).toBe(15000);
    expect(getItem).not.toHaveBeenCalledWith(150);

    store.setMeasuredSize(11, 140);
    syncLayoutStoreState(ctx);
    jump(2300);
    expect(ctx.values.get(`containerPosition${pin}`)).toBe(15040);
});

it("deduplicates overlapping pins and releases a row when its last pin goes away", () => {
    const headers = [10, 20, 25, 50];
    setup({
        alwaysRenderIndicesSet: new Set([10, 12, 20]),
        data: Array.from({ length: 200 }, (_, i) => i),
        drawDistance: 0,
        stickyHeaderIndicesArr: headers,
        stickyHeaderIndicesSet: new Set(headers),
    });
    ctx.state.scrollTargetPinnedRange = { end: 12, start: 10 };
    jump(2200);
    const { containerItemKeys, stickyContainerPool } = ctx.state;
    const slot = containerItemKeys.get("12")!;
    expect(slot).toBeDefined();
    expect(stickyContainerPool.has(slot)).toBe(false);
    const keys = Array.from({ length: ctx.values.get("numContainers")! }, (_, i) =>
        ctx.values.get(`containerItemKey${i}`),
    ).filter((k) => k !== undefined);
    expect(keys.length).toBe(containerItemKeys.size);
    expect(keys).toContain("10");
    expect(keys).toContain("11");
    expect(keys).toContain("20");
    expect(ctx.state.idsInView).not.toContain("12");
    ctx.state.props.alwaysRenderIndicesSet.clear();
    jump(6500);
    expect(containerItemKeys.get("12")).toBe(slot);
    ctx.state.scrollTargetPinnedRange = undefined;
    jump(7800);
    expect(containerItemKeys.has("12")).toBe(false);
});

it("reuses a released pin in the same pass, including the numeric key zero", () => {
    setup({ data: Array.from({ length: 100 }, (_, i) => i), drawDistance: 0, keyExtractor: undefined });
    ctx.values.set("numContainers", 5);
    ctx.state.scrollTargetPinnedRange = { end: 0, start: 0 };
    jump(3000);
    const { containerItemKeys } = ctx.state;
    const slot = containerItemKeys.get(0 as unknown as string);
    expect(slot).toBeDefined();
    const count = ctx.values.get("numContainers");
    ctx.state.scrollTargetPinnedRange = { end: 90, start: 90 };
    calculateItemsInView(ctx, { forceFullItemPositions: true });
    expect(ctx.values.get("numContainers")).toBe(count);
    expect(ctx.values.get(slotSignal.index(slot))).toBe(90);
    expect(containerItemKeys.has(0 as unknown as string)).toBe(false);
});

it("retains both windows across a prepend during a distant jump without visiting the gap", () => {
    let revision = 0;
    const length = 100000;
    let reads = 0;
    const dataSource = {
        ...source(length),
        getItem: (index: number) => index - revision,
        getKey: (index: number) => {
            reads++;
            return String(index - revision);
        },
        getLength: () => length + revision,
        getRevision: () => revision,
    };
    const { ref } = setup({
        dataSource,
        drawDistance: 100,
        maintainVisibleContentPosition: { data: true, size: true },
    });
    ctx.state.scrollAdjustHandler = new ScrollAdjustHandler(ctx);
    calculateItemsInView(ctx);
    void ref.scrollToIndex({ animated: true, index: 90000 });
    revision++;
    const batches: DataSourceMutationBatch[] = [
        {
            length: length + 1,
            operations: [{ deleteCount: 0, index: 0, insertCount: 1, type: "splice" }],
            previousLength: length,
            previousRevision: 0,
            revision,
        },
    ];
    expect(applyDataSourceMutationBatches(ctx, dataSource, batches)).toBeUndefined();
    ctx.state.dataChangeEpoch++;
    ctx.state.dataSourceChange = ctx.state.pendingDataSourceChange;
    ctx.state.pendingDataSourceChange = undefined;
    ctx.state.didDataChange = true;
    syncLayoutStoreState(ctx);
    checkResetContainers(ctx, []);
    expect(ctx.state.scrollingTo?.index).toBe(90001);
    for (const key of [0, 1, 2, 90000, 90001, 90002]) {
        const slot = ctx.state.containerItemKeys.get(String(key));
        expect(ctx.values.get(slotSignal.index(slot))).toBe(key + 1);
        expect(ctx.values.get(slotSignal.data(slot))).toBe(key);
    }
    expect(ctx.state.containerItemKeys.size).toBeLessThan(25);
    expect(reads).toBeLessThan(100);
});
