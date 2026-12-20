import { measureContainersInLayoutEffect } from "@/core/measureContainersInLayoutEffect.native";
import { WorkKey } from "@/core/ScheduledWork";
import { getContainerLayoutEffectScope } from "@/core/scheduleContainerLayout";
import { Platform } from "@/platform/Platform";
import { Signal } from "@/state/Signal";
import * as slotSignal from "@/state/slotSignals";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import { calculateItemsInView } from "../../src/core/calculateItemsInView";
import { syncLayoutStoreStructure } from "../../src/core/layoutStoreLifecycle";
import type { StateContext } from "../../src/state/state";
import { createMockContext } from "../__mocks__/createMockContext";
import { installFakeClock } from "../helpers/webScrollHarness";

describe("calculateItemsInView far scroll jumps", () => {
    let ctx: StateContext;

    afterEach(() => {
        ctx?.state.scheduledWork.dispose();
    });

    function setup(count: number, pinned = false) {
        ctx = createMockContext(
            {
                headerSize: 0,
                [Signal.numColumns]: 1,
                numContainers: 40,
                [Signal.stylePaddingTop]: 0,
                totalSize: count * 23,
            },
            {
                otherAxisSize: 900,
                props: {
                    alwaysRenderIndicesSet: new Set(pinned ? [200000] : []),
                    dataSource: {
                        getItem: (index) => ({ id: String(index + 1) }),
                        getKey: (index) => String(index + 1),
                        getLength: () => count,
                        getRevision: () => 0,
                        subscribe: () => () => {},
                    },
                    drawDistance: 250,
                    estimatedItemSize: 23,
                    recycleItems: true,
                    stickyHeaderIndicesArr: pinned ? [0, 150000] : [],
                    stickyHeaderIndicesSet: new Set(pinned ? [0, 150000] : []),
                },
                scrollLength: 800,
                scrollTargetPinnedRange: pinned ? { end: 230002, start: 230000 } : undefined,
            },
        );
        return syncLayoutStoreStructure(ctx)!;
    }

    function expectAssigned(index: number) {
        const key = String(index + 1);
        const container = ctx.state.containerItemKeys.get(key);
        expect(container).toBeDefined();
        expect(ctx.values.get(slotSignal.index(container))).toBe(index);
        expect(ctx.values.get(slotSignal.data(container))).toEqual({ id: key });
    }

    function jump(index: number, offset = index * 23) {
        const store = ctx.state.layout!;
        const reads = spyOn(store, "getOffset");
        const previous = ctx.state.scroll;
        ctx.state.scroll = offset;
        ctx.state.scrollForNextCalculateItemsInView = undefined;
        try {
            calculateItemsInView(ctx, {
                drawDistanceMode: "visible-first",
                scrollVelocity: offset < previous ? -1000 : 1000,
            });
            // Count operations, not elapsed time: skipped distance must not matter,
            // including when an old container is still mounted far below the viewport.
            expect(reads.mock.calls.length).toBeLessThan(300);
            expect(ctx.state.startNoBuffer).toBe(index);
            for (let i = ctx.state.startBuffered!; i <= ctx.state.endBuffered!; i++) {
                expectAssigned(i);
            }
        } finally {
            reads.mockRestore();
        }
    }

    it.each([1, -1])("prioritizes visible rows during a native fling in direction %i", (direction) => {
        const previous = Platform.OS;
        Platform.OS = "ios";
        const clock = installFakeClock();
        try {
            setup(1000);
            const state = ctx.state;
            state.didFullDrawDistancePrewarm = true;
            state.didContainersLayout = true;
            state.isMomentumScrolling = true;
            state.scroll = 2300;
            state.triggerCalculateItemsInView = () => calculateItemsInView(ctx);
            const calculate = () => calculateItemsInView(ctx, { scrollVelocity: direction * 5 });
            calculate();
            for (let i = 100; i <= 134; i++) expectAssigned(i);
            expect(state.containerItemKeys.size).toBe(35);
            expect(state.scheduledWork.has(WorkKey.fillBuffer)).toBe(false);
            clock.advance(32);
            expect(state.containerItemKeys.size).toBe(35);

            // Follow a new viewport even if measurements request another pass before the frame.
            state.scroll += direction * 23;
            calculate();
            const edge = direction > 0 ? 135 : 99;
            expectAssigned(edge);
            expect(state.containerItemKeys.has(String(edge + direction + 1))).toBe(false);
            measureContainersInLayoutEffect(ctx, getContainerLayoutEffectScope(ctx));
            expect(state.scheduledWork.has(WorkKey.fillBuffer)).toBe(true);
            clock.advance(16);
            expectAssigned(edge + direction);
            expectAssigned(edge + direction * 2);
            expect(state.containerItemKeys.has(String(edge + direction * 3 + 1))).toBe(false);

            state.isMomentumScrolling = false;
            measureContainersInLayoutEffect(ctx, getContainerLayoutEffectScope(ctx));
            clock.advance(16);
            expect(state.scheduledWork.has(WorkKey.fillBuffer)).toBe(false);
            for (let i = state.startBuffered!; i <= state.endBuffered!; i++) expectAssigned(i);
        } finally {
            ctx.state.scheduledWork.dispose();
            clock.restore();
            Platform.OS = previous;
        }
    });

    it.each([-3, 0, 3])(
        "protects the native viewport %i rows from the measured one while deferring the buffer",
        (shift) => {
            const previous = Platform.OS;
            Platform.OS = "ios";
            try {
                setup(1000);
                const state = ctx.state;
                state.didFullDrawDistancePrewarm = true;
                state.didContainersLayout = true;
                state.isMomentumScrolling = true;
                state.scroll = 2300;
                state.lastNativeScroll = state.scroll + shift * 23;
                const measure = () =>
                    calculateItemsInView(ctx, {
                        forceFullItemPositions: true,
                        mvcpAdjustmentSource: "item-size",
                    });
                measure();
                expect([state.startNoBuffer, state.endNoBuffer]).toEqual([100, 134]);
                const first = Math.min(100, 100 + shift);
                const last = Math.max(134, 134 + shift);
                for (let i = first; i <= last; i++) expectAssigned(i);
                expect(ctx.pendingBufferFill).toBe(true);
                expect(state.containerItemKeys.size).toBe(last - first + 1);

                // A second measurement may need more native rows before the scheduled refill.
                state.lastNativeScroll += shift * 23;
                measure();
                const nextFirst = Math.min(100, 100 + 2 * shift);
                const nextLast = Math.max(134, 134 + 2 * shift);
                for (let i = nextFirst; i <= nextLast; i++) expectAssigned(i);
                expect([state.startBuffered, state.endBuffered]).toEqual([nextFirst, nextLast]);
            } finally {
                Platform.OS = previous;
            }
        },
    );

    it("keeps the full range when native requests a preparation during momentum", () => {
        const previous = Platform.OS;
        Platform.OS = "ios";
        try {
            setup(1000);
            const state = ctx.state;
            state.didFullDrawDistancePrewarm = true;
            state.didContainersLayout = true;
            state.isMomentumScrolling = true;
            state.startNoBuffer = 0;
            state.endNoBuffer = 34;
            calculateItemsInView(ctx, { nativeWindow: { after: 92, before: 92, offset: 2300, speed: 5 } });
            expectAssigned(96);
            expectAssigned(138);
            expect(ctx.pendingBufferFill).toBeFalsy();
        } finally {
            Platform.OS = previous;
        }
    });

    it.each([true, false])("prepares the iOS end buffer before landing with native windows %s", (native) => {
        const previous = Platform.OS;
        Platform.OS = "ios";
        try {
            setup(1000);
            const state = ctx.state;
            state.observeNativeWindow = native;
            state.scroll = 23000 - state.scrollLength;
            state.scrollingTo = {
                index: 999,
                isScrollToEnd: true,
                offset: state.scroll,
                sourceViewport: { awaitingCommit: true, keys: new Set(), offset: 0, stickyIndex: -1 },
                targetOffset: state.scroll,
                viewPosition: 1,
            };
            calculateItemsInView(ctx);
            expectAssigned(999);
            expect(state.startBuffered! < state.startNoBuffer!).toBe(native);
        } finally {
            Platform.OS = previous;
        }
    });

    for (const count of [30000, 273504, 1000000]) {
        it(`bounds repeated upward and downward jumps with ${count} rows`, () => {
            setup(count);
            for (let repeat = 0; repeat < 3; repeat++) {
                for (const index of [1000, count - 100, 1000, Math.floor(count / 2), 0]) {
                    jump(index);
                    expect(ctx.state.endNoBuffer).toBe(index + 34);
                }
            }
        });
    }

    it("preserves variable measured heights and later remeasurement", () => {
        const store = setup(273504);
        const measure = (index: number, size: number) => {
            store.setMeasuredSize(index, size);
            const key = String(index + 1);
            ctx.state.sizes.set(key, size);
            ctx.state.sizesKnown.set(key, size);
            ctx.values.set("totalSize", store.getTotalSize());
        };
        for (const [index, size] of [
            [50, 230],
            [1000, 92],
            [1001, 69],
            [250000, 138],
            [250001, 46],
        ]) {
            measure(index, size);
        }
        for (const index of [250000, 1000, 250000, 0, 1000]) {
            const offset = store.getOffset(index);
            const expectedEnd = store.findIndexRangeAtOffsets(offset, offset + 799).end;
            jump(index, offset);
            expect(ctx.state.endNoBuffer).toBe(expectedEnd);
        }
        measure(1000, 230);
        jump(250000, store.getOffset(250000));
        jump(1000, store.getOffset(1000));
    });

    it("keeps sticky, always-rendered and pinned rows assigned without scanning their gaps", () => {
        setup(273504, true);
        for (const index of [1000, 250000, 1000, 250000, 0]) {
            jump(index);
            const sticky = index >= 150000 ? 150000 : 0;
            expect(ctx.values.get("activeStickyIndex")).toBe(sticky);
            for (const pinned of [sticky, 200000, 230000, 230001, 230002]) {
                expectAssigned(pinned);
            }
        }
    });

    for (const typed of [false, true]) {
        it(`reads a source item once per new assignment (typed: ${typed})`, () => {
            setup(100000);
            const { state } = ctx;
            state.didContainersLayout = true;
            state.didFinishInitialScroll = true;
            if (typed) state.props.getItemType = (item) => String(Number(item.id) % 2);
            const reads = spyOn(state.props.dataSource!, "getItem");
            try {
                jump(5000);
                expect(reads.mock.calls.length).toBe(state.containerItemKeys.size);
                for (const [key, slot] of state.containerItemKeys) {
                    const item = ctx.values.get(slotSignal.data(slot));
                    expect(state.containerSlots[slot]?.item?.itemData).toBe(item);
                    expect(item).toEqual({ id: key });
                }
            } finally {
                reads.mockRestore();
            }
        });
    }
});
