import { WorkKey } from "@/core/ScheduledWork";
import { Platform } from "@/platform/Platform";
import { Signal } from "@/state/Signal";
import * as slotSignal from "@/state/slotSignals";
import { afterEach, beforeEach, describe, expect, it, jest, mock, spyOn } from "bun:test";
import { calculateItemsInView } from "../../src/core/calculateItemsInView";
import { interruptUserScroll } from "../../src/core/cancelScroll";
import { checkResetContainers } from "../../src/core/checkResetContainers";
import { finishScrollTo } from "../../src/core/finishScrollTo";
import { setLayoutStoreMeasuredSize, syncLayoutStoreStructure } from "../../src/core/layoutStoreLifecycle";
import * as mvcpModule from "../../src/core/mvcp";
import { scrollTo } from "../../src/core/scrollTo";
import { updateScroll } from "../../src/core/updateScroll";
import * as viewabilityModule from "../../src/core/viewability";
import type { StateContext } from "../../src/state/state";
import type { InternalState } from "../../src/types.internal";
import { getExpandedContainerPoolSize } from "../../src/utils/containerPool";
import { getAlwaysRenderIndices } from "../../src/utils/getAlwaysRenderIndices";
import { scheduleFullDrawDistancePrewarm } from "../../src/utils/getEffectiveDrawDistance";
import { getScrollVelocity } from "../../src/utils/getScrollVelocity";
import { normalizeMaintainVisibleContentPosition } from "../../src/utils/normalizeMaintainVisibleContentPosition";
import * as setDidLayoutModule from "../../src/utils/setDidLayout";
import { resetInitialRenderState } from "../../src/utils/setInitialRenderState";
import { createMockContext } from "../__mocks__/createMockContext";
import {
    clearLayoutValues,
    countLayoutValues,
    getLayoutOffsets,
    getLayoutValue,
    setLayoutValue,
} from "../helpers/layoutStore";
import { installFakeClock } from "../helpers/webScrollHarness";

describe("calculateItemsInView", () => {
    let mockCtx: StateContext;
    let mockState: InternalState;

    function setupFixedSizeItems(count: number, itemSize: number) {
        mockState.props.data = Array.from({ length: count }, (_, i) => ({ id: i }));
        mockState.props.getFixedItemSize = () => itemSize;
        mockState.props.drawDistance = 0;
        mockState.props.scrollBuffer = 0;
        mockState.scroll = 0;
        mockState.scrollLength = 1000;
        mockCtx.values.set("numContainers", count);
        mockCtx.values.set("totalSize", count * itemSize);
        mockState.totalSize = count * itemSize;

        for (let i = 0; i < count; i++) {
            const id = `item_${i}`;
            mockState.idCache[i] = id;
            mockState.indexByKey.set(id, i);
            setLayoutValue(mockState, "positions", id, i * itemSize);
            mockState.sizes.set(id, itemSize);
            mockState.sizesKnown.set(id, itemSize);
        }
    }

    function getRenderedContainerKeys() {
        const keys: string[] = [];
        const numContainers = mockCtx.values.get("numContainers") || 0;

        for (let i = 0; i < numContainers; i++) {
            const key = mockCtx.values.get(`containerItemKey${i}`);
            if (key !== undefined) {
                keys.push(key);
            }
        }

        return keys;
    }

    beforeEach(() => {
        mockCtx = createMockContext(
            {
                headerSize: 0,
                [Signal.numColumns]: 1,
                numContainers: 10,
                [Signal.stylePaddingTop]: 0,
                totalSize: 1000,
            },
            {},
        );

        mockState = mockCtx.state;
    });

    afterEach(() => {
        mockState.scheduledWork.dispose();
    });

    function measureSteadyStateDuration(run: () => void) {
        run();
        const start = performance.now();
        run();
        return performance.now() - start;
    }

    for (const platform of ["ios", "android", "web"] as const) {
        it(`preserves slot ownership until loading-row and prepend positions commit on ${platform}`, () => {
            const previousOS = Platform.OS;
            Platform.OS = platform;
            try {
                const rows = Array.from({ length: 100 }, (_, i) => ({ id: `row-${i}` }));
                mockState.props.data = rows;
                mockState.props.keyExtractor = (item: { id: string }) => item.id;
                mockState.props.estimatedItemSize = 50;
                mockState.props.getFixedItemSize = () => 50;
                mockState.props.drawDistance = 100;
                mockState.props.recycleItems = true;
                mockState.props.maintainVisibleContentPosition = normalizeMaintainVisibleContentPosition(true);
                mockState.scroll = 500;
                mockState.scrollLength = 200;
                mockState.didContainersLayout = true;
                mockState.isFirst = false;
                mockCtx.values.set("readyToRender", true);
                calculateItemsInView(mockCtx, { dataChanged: true, scrollVelocity: 0 });

                const slots = new Map(mockState.containerItemKeys);
                const commitData = (data: typeof rows, expectedScroll: number) => {
                    // The incoming array changes before the committed key index and geometry.
                    mockState.previousData = mockState.props.data;
                    mockState.dataChangeEpoch++;
                    mockState.props.data = data;
                    mockState.didDataChange = true;
                    const positions = [...getLayoutOffsets(mockState)];
                    const idsInView = [...mockState.idsInView];

                    // A child layout or queued scroll pass runs before the parent effect.
                    for (const doMVCP of [false, true]) {
                        calculateItemsInView(mockCtx, { doMVCP, scrollVelocity: 0 });
                        expect(mockState.containerItemKeys).toEqual(slots);
                        expect(getLayoutOffsets(mockState)).toEqual(positions);
                        expect(mockState.idsInView).toEqual(idsInView);
                    }

                    checkResetContainers(mockCtx, data);
                    mockState.didDataChange = false;
                    expect(mockState.scroll).toBe(expectedScroll);
                    for (const [key, slot] of slots) {
                        expect(mockState.containerItemKeys.get(key)).toBe(slot);
                        expect(mockCtx.values.get(slotSignal.index(slot))).toBe(
                            data.findIndex((item) => item.id === key),
                        );
                    }
                    calculateItemsInView(mockCtx, { doMVCP: true, scrollVelocity: 0 });
                    for (const [key, slot] of slots) {
                        expect(mockState.containerItemKeys.get(key)).toBe(slot);
                    }
                };

                commitData([{ id: "loading" }, ...rows], 550);
                commitData([...Array.from({ length: 50 }, (_, i) => ({ id: `older-${i}` })), ...rows], 3000);
            } finally {
                Platform.OS = previousOS;
            }
        });
    }

    it("resumes scrolling while Suspense keeps a prepend's layout effects pending", async () => {
        const rows = Array.from({ length: 100 }, (_, i) => ({ id: `row-${i}` }));
        mockState.props.data = rows;
        mockState.props.keyExtractor = (item: { id: string }) => item.id;
        mockState.props.estimatedItemSize = 50;
        mockState.props.getFixedItemSize = () => 50;
        mockState.props.drawDistance = 100;
        mockState.props.recycleItems = true;
        mockState.props.maintainVisibleContentPosition = normalizeMaintainVisibleContentPosition(true);
        mockState.scrollLength = 200;
        mockState.didContainersLayout = true;
        mockState.isFirst = false;
        mockCtx.values.set("readyToRender", true);
        calculateItemsInView(mockCtx, { dataChanged: true, scrollVelocity: 0 });

        mockState.previousData = rows;
        mockState.dataChangeEpoch++;
        mockState.props.data = [{ id: "older" }, ...rows];
        mockState.didDataChange = true;
        const positions = [...getLayoutOffsets(mockState)];
        mockState.scroll = 2500;
        calculateItemsInView(mockCtx, { scrollVelocity: 0 });
        expect(getLayoutOffsets(mockState)).toEqual(positions);

        // A suspended parent never runs its data-change effect in this turn.
        await Promise.resolve();
        expect(mockState.containerItemKeys.has("row-50")).toBe(true);
        expect(mockState.layoutDataChangeEpoch).toBe(mockState.dataChangeEpoch);
        const scroll = mockState.scroll;
        const slots = new Map(mockState.containerItemKeys);

        // Reconnecting that effect must not apply the prepend adjustment twice.
        checkResetContainers(mockCtx, mockState.props.data);
        expect(mockState.scroll).toBe(scroll);
        expect(mockState.containerItemKeys).toEqual(slots);
    });

    it("preserves newly appended slots if another pending render inserts before them", () => {
        const rows = Array.from({ length: 10 }, (_, i) => ({ id: `row-${i}` }));
        mockState.props.keyExtractor = (item: { id: string }) => item.id;
        mockState.props.estimatedItemSize = 50;
        mockState.props.getFixedItemSize = () => 50;
        mockState.props.drawDistance = 0;
        mockState.props.recycleItems = true;
        mockState.props.maintainVisibleContentPosition = normalizeMaintainVisibleContentPosition(true);
        mockState.scrollLength = 100;
        mockState.scroll = 400;
        mockState.didContainersLayout = true;
        mockState.isFirst = false;
        mockCtx.values.set("readyToRender", true);

        const publishData = (data: typeof rows) => {
            mockState.previousData = mockState.props.data;
            mockState.dataChangeEpoch++;
            mockState.props.data = data;
            mockState.didDataChange = true;
        };
        mockState.props.data = rows;
        calculateItemsInView(mockCtx, { dataChanged: true, scrollVelocity: 0 });

        const appended = [{ id: "appended-a" }, { id: "appended-b" }];
        publishData([...rows, ...appended]);
        // The append can refresh content size even if the parent effects are hidden.
        calculateItemsInView(mockCtx, { forceFullItemPositions: true, scrollVelocity: 0 });
        expect(mockState.totalSize).toBe(600);
        mockState.scroll = 500;
        calculateItemsInView(mockCtx, { scrollVelocity: 0 });
        expect(mockState.idsInView).toEqual(appended.map((item) => item.id));
        const slots = appended.map((item) => mockState.containerItemKeys.get(item.id));

        publishData([...rows, { id: "loading" }, ...appended]);
        calculateItemsInView(mockCtx, { scrollVelocity: 0 });
        expect(appended.map((item) => mockState.containerItemKeys.get(item.id))).toEqual(slots);
        checkResetContainers(mockCtx, mockState.props.data);
        expect(mockState.scroll).toBe(550);
        expect(mockState.idsInView).toEqual(appended.map((item) => item.id));
        expect(appended.map((item) => mockState.containerItemKeys.get(item.id))).toEqual(slots);
    });

    it.each([false, true])("uses horizontal start padding instead of top padding (rtl=%s)", (rtl) => {
        setupFixedSizeItems(30, 10);
        mockState.props.horizontal = true;
        mockState.props.rtl = rtl;
        mockState.props.stylePaddingLeft = 30;
        mockState.props.stylePaddingRight = 70;
        mockCtx.values.set(Signal.stylePaddingTop, 200);
        mockCtx.values.set("headerSize", 133);
        mockState.scrollLength = 10;
        mockState.scroll = 133 + (rtl ? 70 : 30) + 100;
        calculateItemsInView(mockCtx, { scrollVelocity: 0 });
        expect(mockState.startNoBuffer).toBe(10);
        expect(mockState.endNoBuffer).toBe(11);
    });

    it("keeps the visible range at a reachable offset inside minHeight", () => {
        setupFixedSizeItems(10, 35);
        mockState.props.contentContainerMinSize = 861.667;
        mockState.props.contentInset = { bottom: 86, left: 0, right: 0, top: 116 };
        mockState.scrollLength = 874;
        mockState.scroll = 73.667;
        calculateItemsInView(mockCtx, { scrollVelocity: 0 });
        expect(mockState.startNoBuffer).toBe(2);
        expect(mockState.idsInView[0]).toBe("item_2");
    });

    it.each(["ios", "android"])("keeps native RTL rows mounted inside a container minimum (%s)", (platform) => {
        const previousOS = Platform.OS;
        Platform.OS = platform as typeof Platform.OS;
        try {
            setupFixedSizeItems(100, 35);
            mockState.props.horizontal = true;
            mockState.props.rtl = true;
            mockState.props.contentContainerMinSize = 5000;
            mockState.props.contentInset = { bottom: 0, left: 86, right: 0, top: 0 };
            mockState.scrollLength = 600;
            mockState.scroll = 4400;
            mockCtx.values.set("numContainers", 28);

            calculateItemsInView(mockCtx, { scrollVelocity: 0 });

            const slot = mockState.containerItemKeys.get("item_90")!;
            expect(slot).toBeDefined();
            expect(mockCtx.values.get(`containerPosition${slot}`)).toBe(315);
            expect(mockState.idsInView).toContain("item_90");
            expect(mockState.scroll).toBe(4400);
        } finally {
            Platform.OS = previousOS;
        }
    });

    it("preserves grouped fractional rounding and the pending adjustment for mounted rows", () => {
        setupFixedSizeItems(30, 10);
        mockState.scroll = 100.1;
        mockState.scrollLength = 10;
        mockCtx.values.set(Signal.stylePaddingTop, 0.7);
        mockCtx.values.set(Signal.scrollAdjustPending, 0.1);

        calculateItemsInView(mockCtx, { scrollVelocity: 0 });

        // Grouped: round(100.1 + (0.1 - 0.7)) = 100; left-associated = 99.
        expect(mockState.startNoBuffer).toBe(10);
        const slot = mockState.containerItemKeys.get("item_10")!;
        expect(slot).toBeDefined();
        expect(mockCtx.values.get(`containerPosition${slot}`)).toBe(99.9);
    });

    it("retains the start-padding snapshot when layout changes padding before an MVCP update", () => {
        setupFixedSizeItems(30, 10);
        mockState.scrollLength = 10;
        mockCtx.values.set(Signal.alignItemsAtEndPadding, 20);
        // Updating the stale total size clears alignment padding during this pass.
        mockState.totalSize = 290;
        const prepareMVCPSpy = spyOn(mvcpModule, "prepareMVCP").mockImplementation(() => () => {
            mockState.scroll = 100;
            mockCtx.values.set(Signal.scrollAdjustPending, 10);
        });
        try {
            calculateItemsInView(mockCtx, { doMVCP: true, scrollVelocity: 0 });

            expect(mockCtx.values.get(Signal.alignItemsAtEndPadding)).toBe(0);
            expect(mockState.startNoBuffer).toBe(9);
            const slot = mockState.containerItemKeys.get("item_9")!;
            expect(slot).toBeDefined();
            expect(mockCtx.values.get(`containerPosition${slot}`)).toBe(80);
        } finally {
            prepareMVCPSpy.mockRestore();
        }
    });

    it("applies a deferred item-size MVCP correction in the next pass that repositions items", () => {
        setupFixedSizeItems(30, 10);
        const deferredPass = mock(() => {});
        mockState.scheduledWork.frame(deferredPass, WorkKey.mvcpRecalculate);
        const prepareMVCPSpy = spyOn(mvcpModule, "prepareMVCP").mockImplementation(() => undefined);
        try {
            // A scroll-driven pass runs before the deferred frame.
            calculateItemsInView(mockCtx, { scrollVelocity: 0 });

            expect(prepareMVCPSpy).toHaveBeenCalledWith(mockCtx, false, "item-size", 0);
            expect(mockState.scheduledWork.has(WorkKey.mvcpRecalculate)).toBe(false);
        } finally {
            prepareMVCPSpy.mockRestore();
        }
    });

    it("limits cold assignments to the current buffer and header-corrected animated target union", () => {
        setupFixedSizeItems(120, 64);
        mockState.props.estimatedItemSize = 64;
        mockState.props.recycleItems = true;
        mockState.props.drawDistance = 250;
        mockState.props.maintainVisibleContentPosition = false;
        mockState.didFinishInitialScroll = true;
        mockState.scrollLength = 812;
        mockCtx.values.set("headerSize", 133);
        mockCtx.values.set("numContainers", 15);
        mockCtx.values.set("numContainersPooled", 45);
        mockCtx.values.set("readyToRender", true);
        mockState.enableScrollForNextCalculateItemsInView = false;
        mockState.triggerCalculateItemsInView = () => calculateItemsInView(mockCtx, { scrollVelocity: 0 });

        const counts: number[] = [];
        const activated = new Set<number>();
        const record = () => {
            for (let slot = 0; slot < mockCtx.values.get("numContainers"); slot++) {
                if (mockCtx.values.get(`containerItemKey${slot}`) !== undefined) {
                    activated.add(slot);
                }
            }
            counts.push(activated.size);
        };

        calculateItemsInView(mockCtx, { scrollVelocity: 0 });
        record();
        expect([mockState.startBuffered, mockState.endBuffered]).toEqual([0, 16]);
        scrollTo(mockCtx, { animated: true, offset: 600 });
        record();
        expect([mockState.startBuffered, mockState.endBuffered]).toEqual([0, 16]);
        expect(mockState.scrollTargetPinnedRange).toEqual({ end: 19, start: 7 });
        // A deterministic frame during the first animation, before replacing its target.
        mockState.scroll = mockState.scrollPending = 350;
        calculateItemsInView(mockCtx, { scrollVelocity: 0 });
        record();
        expect([mockState.startBuffered, mockState.endBuffered]).toEqual([1, 21]);
        scrollTo(mockCtx, { animated: true, offset: 1200 });
        record();

        // At rest: item-space bottom 812 - 133 + 375 = 1054 => buffer 0..16 (17).
        // Target600: [467,1279] intersects 7..19; union 0..19 needs 20 rows, 3 cold.
        // Frame350: buffer [217-125,217+812+375] intersects 1..21 (21 rows).
        // Target1200: [1067,1879] intersects 16..29; union 1..29 needs 29 rows.
        // The latter union adds 9 cold slots since target600, including the intermediate frame.
        expect([mockState.startBuffered, mockState.endBuffered]).toEqual([1, 21]);
        expect(mockState.scrollTargetPinnedRange).toEqual({ end: 29, start: 16 });
        expect(counts).toEqual([17, 20, 21, 29]);
        for (let index = 1; index <= 29; index++) {
            expect(mockState.containerItemKeys.has(`item_${index}`)).toBe(true);
        }
    });

    for (const rtl of [false, true]) {
        it(`keeps visible horizontal rows assigned when reusing warm slots (rtl=${rtl})`, () => {
            setupFixedSizeItems(120, 64);
            mockState.props.horizontal = true;
            mockState.props.rtl = rtl;
            mockState.props.stylePaddingLeft = rtl ? 17 : 600;
            mockState.props.stylePaddingRight = rtl ? 600 : 17;
            mockState.props.recycleItems = true;
            mockState.props.drawDistance = 250;
            mockState.props.maintainVisibleContentPosition = false;
            mockState.didFinishInitialScroll = true;
            mockState.scrollLength = 812;
            mockCtx.values.set("headerSize", 133);
            mockCtx.values.set("numContainers", 40);
            mockCtx.values.set("numContainersPooled", 40);
            mockCtx.values.set("readyToRender", true);
            mockState.enableScrollForNextCalculateItemsInView = false;

            calculateItemsInView(mockCtx, { scrollVelocity: 0 });
            const visibleSlots = Array.from({ length: 4 }, (_, index) =>
                mockState.containerItemKeys.get(`item_${index + 4}`),
            );
            mockState.scroll = mockState.scrollPending = 1000;
            calculateItemsInView(mockCtx, { scrollVelocity: 0 });

            // Native 1000 - header 133 - start padding 600 = item offset 267.
            // Rows 4..16 are visible; already mounted rows 4..7 must keep their slots.
            expect([mockState.startNoBuffer, mockState.endNoBuffer]).toEqual([4, 16]);
            for (let index = 4; index <= 7; index++) {
                expect(visibleSlots[index - 4]).toBeDefined();
                expect(mockState.containerItemKeys.get(`item_${index}`)).toBe(visibleSlots[index - 4]);
            }
            for (let index = 4; index <= 16; index++) {
                expect(mockState.containerItemKeys.has(`item_${index}`)).toBe(true);
            }
        });
    }

    describe("external scroll viewport", () => {
        it("honors alwaysRender while the list is outside the viewport", () => {
            setupFixedSizeItems(100, 40);
            mockState.props.hasExternalScroll = true;
            mockState.props.alwaysRenderIndicesSet = new Set([5]);
            mockState.scrollLength = 640;
            mockState.scroll = -2000;
            calculateItemsInView(mockCtx, { scrollVelocity: 0 });
            expect(getRenderedContainerKeys()).toEqual(["item_5"]);
        });

        for (const offset of [-2000, 6000]) {
            it(`skips repeated layout work while the list stays outside the viewport at ${offset}`, () => {
                setupFixedSizeItems(100, 40);
                mockState.props.hasExternalScroll = true;
                mockState.enableScrollForNextCalculateItemsInView = true;
                mockState.scrollLength = 640;
                mockState.scroll = offset;
                calculateItemsInView(mockCtx, { scrollVelocity: 0 });
                const updatePositions = spyOn(mockState.layout!, "findIndexRangeAtOffsets");
                try {
                    mockState.scroll += 20;
                    calculateItemsInView(mockCtx, { scrollVelocity: 0 });
                    expect(updatePositions).not.toHaveBeenCalled();
                    mockState.scroll = 0;
                    calculateItemsInView(mockCtx, { scrollVelocity: 0 });
                    expect(updatePositions).toHaveBeenCalled();
                    expect(mockState.startNoBuffer).toBe(0);
                    expect(mockState.endNoBuffer).toBe(16);
                } finally {
                    updatePositions.mockRestore();
                }
            });
        }

        it("reports rows leaving view when the owner scrolls past the list", () => {
            setupFixedSizeItems(20, 40);
            mockState.props.hasExternalScroll = true;
            mockState.scrollLength = 640;
            const onViewableItemsChanged = mock();
            mockState.viewabilityPairs = [
                {
                    onViewableItemsChanged,
                    viewabilityConfig: { id: "external", itemVisiblePercentThreshold: 1 },
                },
            ];
            calculateItemsInView(mockCtx, { scrollVelocity: 0 });
            expect(onViewableItemsChanged.mock.calls.at(-1)?.[0].viewableItems.length).toBeGreaterThan(0);

            mockState.scroll = 1000;
            calculateItemsInView(mockCtx, { scrollVelocity: 0 });
            expect(onViewableItemsChanged.mock.calls.at(-1)?.[0].viewableItems).toEqual([]);
            expect(mockState.idsInView).toEqual([]);
        });

        it("renders only the viewport below preceding content plus the directional buffer", () => {
            setupFixedSizeItems(200, 40);
            mockState.props.hasExternalScroll = true;
            mockState.props.drawDistance = 320 / 1.5;
            mockState.scrollLength = 640;
            mockState.scroll = -216;
            mockCtx.values.set("readyToRender", true);

            calculateItemsInView(mockCtx, { scrollVelocity: 0 });

            expect(mockState.startNoBuffer).toBe(0);
            expect(mockState.endNoBuffer).toBe(10);
            expect(mockState.endBuffered).toBe(18);
            expect(getRenderedContainerKeys()).toHaveLength(19);
        });

        it("does not mount rows for an external list below the viewport and its buffer", () => {
            setupFixedSizeItems(200, 40);
            mockState.props.hasExternalScroll = true;
            mockState.scrollLength = 640;
            mockState.scroll = -1000;

            calculateItemsInView(mockCtx, { scrollVelocity: 0 });

            expect(mockState.endNoBuffer).toBeNull();
            expect(mockState.startNoBuffer).toBeNull();
            expect(getRenderedContainerKeys()).toHaveLength(0);
        });

        it("keeps the real viewport when the owner scrolls beyond the list's local maximum", () => {
            setupFixedSizeItems(20, 40);
            mockState.props.hasExternalScroll = true;
            mockState.scrollLength = 640;
            mockState.scroll = 600;

            calculateItemsInView(mockCtx, { scrollVelocity: 0 });

            expect(mockState.startNoBuffer).toBe(15);
            expect(mockState.endNoBuffer).toBe(19);
            expect(getRenderedContainerKeys()).toHaveLength(5);
        });
    });

    describe("container render priority", () => {
        for (const velocity of [12, -12, 0]) {
            it(`assigns new rows in physical slot order at velocity ${velocity}`, () => {
                setupFixedSizeItems(100, 100);
                mockState.didFinishInitialScroll = true;
                mockState.scroll = 4000;
                mockState.scrollLength = 300;
                calculateItemsInView(mockCtx, { scrollVelocity: velocity });
                const indices = getRenderedContainerKeys().map((key) => mockState.indexByKey.get(key)!);
                expect(indices.length).toBeGreaterThanOrEqual(3);
                expect(indices).toEqual([...indices].sort((a, b) => (velocity < 0 ? b - a : a - b)));
            });
        }
        for (const pinKind of ["alwaysRender", "scrollTarget"]) {
            for (const velocity of [12, -12]) {
                it(`keeps ${pinKind} pins behind buffered rows at velocity ${velocity}`, () => {
                    setupFixedSizeItems(100, 100);
                    mockState.didFinishInitialScroll = true;
                    mockState.scroll = 4000;
                    mockState.scrollLength = 300;
                    const pins = pinKind === "alwaysRender" ? [0, 90] : [0, 1];
                    if (pinKind === "alwaysRender") {
                        mockState.props.alwaysRenderIndicesSet = new Set(pins);
                    } else {
                        mockState.scrollTargetPinnedRange = { end: 1, start: 0 };
                    }
                    calculateItemsInView(mockCtx, { scrollVelocity: velocity });
                    const indices = getRenderedContainerKeys().map((key) => mockState.indexByKey.get(key)!);
                    const buffered = indices.filter((index) => !pins.includes(index));
                    expect(buffered.length).toBeGreaterThanOrEqual(3);
                    const direction = velocity < 0 ? -1 : 1;
                    expect(indices).toEqual([
                        ...buffered.sort((a, b) => direction * (a - b)),
                        ...[...pins].sort((a, b) => direction * (a - b)),
                    ]);
                    for (const index of pins) {
                        const slot = mockState.containerItemKeys.get(`item_${index}`)!;
                        expect(mockState.stickyContainerPool.has(slot)).toBe(false);
                    }
                });
            }
        }

        it("prioritizes the first upward movement after velocity history expires", () => {
            setupFixedSizeItems(100, 100);
            mockState.didFinishInitialScroll = true;
            mockState.scroll = 4500;
            updateScroll(mockCtx, 4000, false, { fromNativeScrollEvent: true });
            mockState.hasScrolled = true;
            mockState.scrollLength = 300;
            calculateItemsInView(mockCtx, { scrollVelocity: 0 });
            const indices = getRenderedContainerKeys().map((key) => mockState.indexByKey.get(key)!);
            expect(indices.length).toBeGreaterThanOrEqual(3);
            expect(indices).toEqual([...indices].sort((a, b) => b - a));
        });

        for (const viewPosition of [0, 1]) {
            it(`uses initial alignment ${viewPosition} rather than proximity to the end`, () => {
                setupFixedSizeItems(100, 100);
                mockState.didFinishInitialScroll = false;
                mockState.scrollLength = 300;
                mockState.initialScroll = {
                    bootstrap: {
                        mountFrameCount: 0,
                        passCount: 0,
                        scroll: 9500,
                        seedContentOffset: 9500,
                    },
                    index: 97,
                    kind: "index",
                    viewPosition,
                };
                calculateItemsInView(mockCtx, { scrollVelocity: 0 });
                const indices = getRenderedContainerKeys().map((key) => mockState.indexByKey.get(key)!);
                expect(indices.length).toBeGreaterThanOrEqual(3);
                expect(indices).toEqual([...indices].sort((a, b) => (viewPosition === 1 ? b - a : a - b)));
            });
        }
    });

    describe("basic viewport calculations", () => {
        it("should return early when data is empty", () => {
            mockState.props.data = [];

            const result = calculateItemsInView(mockCtx);

            expect(result).toBeUndefined();
        });

        it("should return early when scrollLength is 0", () => {
            mockState.scrollLength = 0;
            mockState.props.data = [1, 2, 3];

            const result = calculateItemsInView(mockCtx);

            expect(result).toBeUndefined();
        });

        it("should return early when no containers exist", () => {
            mockCtx.values.set("numContainers", 0);
            mockState.props.data = [1, 2, 3];

            const result = calculateItemsInView(mockCtx);

            expect(result).toBeUndefined();
        });

        it("should calculate visible items in basic scenario", () => {
            // Setup: 10 items, each 50px tall, scroll at position 100
            mockState.props.data = Array.from({ length: 10 }, (_, i) => ({ id: i }));
            mockState.props.hideItemsUntilMeasured = true;
            mockState.scroll = 100;

            // Setup positions and sizes
            for (let i = 0; i < 10; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, 50);
            }

            // Mock the required functions and state that calculateItemsInView depends on
            calculateItemsInView(mockCtx);

            // Verify state was updated (the real function modifies state)
            expect(mockState.startNoBuffer).toBeDefined();
            expect(mockState.endNoBuffer).toBeDefined();
            expect(mockState.idsInView).toBeDefined();
            for (let containerId = 0; containerId < 10; containerId++) {
                if (mockCtx.values.get(`containerItemKey${containerId}`) !== undefined) {
                    expect(mockCtx.values.get(`containerLayoutReady${containerId}`)).toBe(false);
                }
            }
        });

        it("never publishes layout readiness unless hideItemsUntilMeasured opts in", () => {
            setupFixedSizeItems(3, 100);
            mockState.sizesKnown.clear();
            mockState.props.getFixedItemSize = undefined;

            calculateItemsInView(mockCtx);

            // Left undefined rather than true, so an opted-out list writes nothing at all.
            for (let containerId = 0; containerId < 3; containerId++) {
                expect(mockCtx.values.get(`containerLayoutReady${containerId}`)).toBeUndefined();
            }
        });

        it("lets assignments with cached exact sizes render immediately", () => {
            setupFixedSizeItems(3, 100);
            mockState.props.hideItemsUntilMeasured = true;
            // Isolate the cached-size path from the fixed-size path.
            mockState.props.getFixedItemSize = undefined;

            calculateItemsInView(mockCtx);

            for (let containerId = 0; containerId < 3; containerId++) {
                expect(mockCtx.values.get(`containerLayoutReady${containerId}`)).toBe(true);
            }
        });

        it("lets never-measured fixed-size assignments render immediately", () => {
            setupFixedSizeItems(3, 100);
            mockState.props.hideItemsUntilMeasured = true;
            // A fixed size is exact without measuring, so a cold cache must not hide the row.
            mockState.sizesKnown.clear();

            calculateItemsInView(mockCtx);

            for (let containerId = 0; containerId < 3; containerId++) {
                expect(mockCtx.values.get(`containerLayoutReady${containerId}`)).toBe(true);
            }
        });

        it("still hides never-measured dynamic assignments", () => {
            setupFixedSizeItems(3, 100);
            mockState.props.hideItemsUntilMeasured = true;
            mockState.sizesKnown.clear();
            // getFixedItemSize may opt individual items out of a fixed size.
            mockState.props.getFixedItemSize = (_item: any, index: number) => (index === 1 ? undefined : 100);

            calculateItemsInView(mockCtx);

            expect(mockCtx.values.get("containerLayoutReady0")).toBe(true);
            expect(mockCtx.values.get("containerLayoutReady1")).toBe(false);
            expect(mockCtx.values.get("containerLayoutReady2")).toBe(true);
        });

        it("tracks an intersecting oversized item when no item starts inside the viewport", () => {
            mockState.props.data = Array.from({ length: 3 }, (_, i) => ({ id: i }));
            mockState.props.drawDistance = 0;
            mockState.scroll = 250;
            mockState.scrollLength = 300;

            const layout = [
                { id: "item_0", position: 0, size: 100 },
                { id: "item_1", position: 100, size: 800 },
                { id: "item_2", position: 900, size: 100 },
            ];

            for (const { id, position, size } of layout) {
                const index = Number(id.split("_")[1]);
                mockState.idCache[index] = id;
                mockState.indexByKey.set(id, index);
                setLayoutValue(mockState, "positions", id, position);
                mockState.sizes.set(id, size);
            }

            calculateItemsInView(mockCtx);

            expect(mockState.startNoBuffer).toBe(1);
            expect(mockState.endNoBuffer).toBe(1);
            expect(mockState.idsInView).toEqual(["item_1"]);
        });

        it("calls onFirstVisibleItemChanged only when the first visible item changes", () => {
            const calls: Array<{ index: number; item: { id: number }; key: string }> = [];
            mockState.props.onFirstVisibleItemChanged = (info) => {
                calls.push(info);
            };
            setupFixedSizeItems(10, 50);
            mockState.scrollLength = 100;

            calculateItemsInView(mockCtx);
            calculateItemsInView(mockCtx);

            mockState.scroll = 51;
            calculateItemsInView(mockCtx);

            expect(calls).toEqual([
                { index: 0, item: { id: 0 }, key: "item_0" },
                { index: 1, item: { id: 1 }, key: "item_1" },
            ]);
        });

        it("uses viewabilityConfig.startOffset for the first visible item callback", () => {
            const calls: Array<{ index: number; item: { id: number }; key: string }> = [];
            mockState.props.onFirstVisibleItemChanged = (info) => calls.push(info);
            mockState.props.viewabilityConfig = { startOffset: 50 };
            setupFixedSizeItems(10, 50);
            mockState.scroll = 50;
            mockState.scrollLength = 100;

            calculateItemsInView(mockCtx);

            expect(mockState.startNoBuffer).toBe(1);
            expect(calls).toEqual([{ index: 2, item: { id: 2 }, key: "item_2" }]);
        });

        it("does not treat contentInset as a viewability startOffset", () => {
            const calls: Array<{ index: number; item: { id: number }; key: string }> = [];
            mockState.props.onFirstVisibleItemChanged = (info) => calls.push(info);
            mockState.props.contentInset = { bottom: 0, left: 0, right: 0, top: 50 };
            setupFixedSizeItems(10, 50);
            mockState.scroll = 50;
            mockState.scrollLength = 100;

            calculateItemsInView(mockCtx);

            expect(calls).toEqual([{ index: 1, item: { id: 1 }, key: "item_1" }]);
        });

        it("tracks replacement container keys after a web user scroll anchor reset", () => {
            const prevPlatform = Platform.OS;
            Platform.OS = "web";
            try {
                mockState.props.data = Array.from({ length: 20 }, (_, i) => ({ id: i }));
                mockState.props.drawDistance = 0;
                mockState.scroll = 500;
                mockState.scrollLength = 100;
                mockState.userScrollAnchorReset = { keys: new Set() };

                for (let i = 0; i < 20; i++) {
                    const id = `item_${i}`;
                    mockState.idCache[i] = id;
                    mockState.indexByKey.set(id, i);
                    setLayoutValue(mockState, "positions", id, i * 50);
                    mockState.sizes.set(id, 50);
                }

                for (let i = 0; i < 10; i++) {
                    const id = `item_${i}`;
                    mockState.containerItemKeys.set(id, i);
                    mockCtx.values.set(`containerItemKey${i}`, id);
                }

                calculateItemsInView(mockCtx);

                expect(mockState.startNoBuffer).toBe(10);
                expect(mockState.endNoBuffer).toBe(12);
                expect(mockState.userScrollAnchorReset?.keys).toEqual(new Set(["item_10", "item_11", "item_12"]));
                expect(mockCtx.values.get(Signal.containerLayoutEpoch)).toBe(1);

                calculateItemsInView(mockCtx);
                expect(mockCtx.values.get(Signal.containerLayoutEpoch)).toBe(1);
            } finally {
                Platform.OS = prevPlatform;
            }
        });

        it("clears an empty web user scroll anchor reset when no replacement containers are needed", () => {
            const prevPlatform = Platform.OS;
            Platform.OS = "web";
            try {
                mockState.props.data = Array.from({ length: 20 }, (_, i) => ({ id: i }));
                mockState.props.drawDistance = 0;
                mockState.scroll = 500;
                mockState.scrollLength = 100;
                mockState.userScrollAnchorReset = { keys: new Set() };

                for (let i = 0; i < 20; i++) {
                    const id = `item_${i}`;
                    mockState.idCache[i] = id;
                    mockState.indexByKey.set(id, i);
                    setLayoutValue(mockState, "positions", id, i * 50);
                    mockState.sizes.set(id, 50);
                }

                for (let i = 10; i <= 12; i++) {
                    const id = `item_${i}`;
                    mockState.containerItemKeys.set(id, i - 10);
                    mockCtx.values.set(`containerItemKey${i - 10}`, id);
                }

                calculateItemsInView(mockCtx);

                expect(mockState.startNoBuffer).toBe(10);
                expect(mockState.endNoBuffer).toBe(12);
                expect(mockState.userScrollAnchorReset).toBeUndefined();
            } finally {
                Platform.OS = prevPlatform;
            }
        });

        it("tracks only newly assigned replacement keys after a web user scroll anchor reset", () => {
            const prevPlatform = Platform.OS;
            Platform.OS = "web";
            try {
                mockState.props.data = Array.from({ length: 20 }, (_, i) => ({ id: i }));
                mockState.props.drawDistance = 0;
                mockState.scroll = 500;
                mockState.scrollLength = 100;
                mockState.userScrollAnchorReset = { keys: new Set() };

                for (let i = 0; i < 20; i++) {
                    const id = `item_${i}`;
                    mockState.idCache[i] = id;
                    mockState.indexByKey.set(id, i);
                    setLayoutValue(mockState, "positions", id, i * 50);
                    mockState.sizes.set(id, 50);
                }

                for (let i = 10; i <= 11; i++) {
                    const id = `item_${i}`;
                    mockState.containerItemKeys.set(id, i - 10);
                    mockCtx.values.set(`containerItemKey${i - 10}`, id);
                }

                calculateItemsInView(mockCtx);

                expect(mockState.startNoBuffer).toBe(10);
                expect(mockState.endNoBuffer).toBe(12);
                expect(mockState.userScrollAnchorReset?.keys).toEqual(new Set(["item_12"]));
            } finally {
                Platform.OS = prevPlatform;
            }
        });

        it("expands the pooled container count without exceeding useful capacity", () => {
            const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
            const dataLength = 25;
            try {
                mockState.props.data = Array.from({ length: dataLength }, (_, i) => ({ id: i }));
                mockState.props.drawDistance = 0;
                mockState.scroll = 0;
                mockState.scrollLength = 1_000;
                mockCtx.values.set("numContainers", 2);
                mockCtx.values.set("numContainersPooled", 2);

                for (let i = 0; i < dataLength; i++) {
                    const id = `item_${i}`;
                    mockState.idCache[i] = id;
                    mockState.indexByKey.set(id, i);
                    setLayoutValue(mockState, "positions", id, i * 10);
                    mockState.sizes.set(id, 10);
                }

                calculateItemsInView(mockCtx);

                const numContainers = mockCtx.values.get("numContainers");
                expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("estimatedItemSize"), expect.anything());
                expect(numContainers).toBe(dataLength);
                expect(mockCtx.values.get("numContainersPooled")).toBe(
                    getExpandedContainerPoolSize(dataLength, numContainers),
                );
            } finally {
                warnSpy.mockRestore();
            }
        });

        it("uses bootstrap scroll while a hidden bootstrap session is active", () => {
            mockState.props.data = Array.from({ length: 10 }, (_, i) => ({ id: i }));
            mockState.scroll = 0;
            mockState.scrollLength = 200;
            mockState.initialScroll = {
                ...mockState.initialScroll,
                bootstrap: {
                    mountFrameCount: 0,
                    passCount: 0,
                    scroll: 250,
                },
                kind: "index",
            } as any;

            for (let i = 0; i < 10; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, 50);
            }

            calculateItemsInView(mockCtx);

            expect(mockState.startNoBuffer).toBe(5);
            expect(mockState.endNoBuffer).toBe(9);
        });

        it("ignores preserved finished initial-scroll targets and uses the current scroll", () => {
            mockState.props.data = Array.from({ length: 10 }, (_, i) => ({ id: i }));
            mockState.didFinishInitialScroll = true;
            mockState.scroll = 100;
            mockState.scrollLength = 200;
            mockState.initialScroll = {
                index: 7,
                viewOffset: 0,
                viewPosition: 0,
            };

            for (let i = 0; i < 10; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, 50);
            }

            calculateItemsInView(mockCtx);

            expect(mockState.startNoBuffer).toBe(2);
            expect(mockState.endNoBuffer).toBe(6);
        });

        it("should render a full viewport of items when there is no header size", () => {
            setupFixedSizeItems(20, 100);

            calculateItemsInView(mockCtx);

            expect(getRenderedContainerKeys()).toEqual([
                "item_0",
                "item_1",
                "item_2",
                "item_3",
                "item_4",
                "item_5",
                "item_6",
                "item_7",
                "item_8",
                "item_9",
                "item_10",
            ]);
        });

        it("should limit initial rendered items to the space below a known header size", () => {
            setupFixedSizeItems(20, 100);
            mockCtx.values.set("headerSize", 800);

            calculateItemsInView(mockCtx);

            expect(getRenderedContainerKeys()).toEqual(["item_0", "item_1", "item_2"]);
        });

        it("should preserve a full viewport of items during native overscroll", () => {
            setupFixedSizeItems(20, 100);
            mockState.scroll = -80;

            calculateItemsInView(mockCtx);

            expect(getRenderedContainerKeys()).toEqual([
                "item_0",
                "item_1",
                "item_2",
                "item_3",
                "item_4",
                "item_5",
                "item_6",
                "item_7",
                "item_8",
                "item_9",
                "item_10",
            ]);
        });

        it("does not treat the resting leading content inset as overscroll", () => {
            setupFixedSizeItems(20, 100);
            mockState.props.contentInset = { bottom: 0, left: 0, right: 0, top: 150 };
            mockState.scroll = -150;

            calculateItemsInView(mockCtx);

            expect(mockState.startNoBuffer).toBe(0);
            expect(mockState.endNoBuffer).toBe(10);
            expect(getRenderedContainerKeys()).toEqual([
                "item_0",
                "item_1",
                "item_2",
                "item_3",
                "item_4",
                "item_5",
                "item_6",
                "item_7",
                "item_8",
                "item_9",
                "item_10",
            ]);
        });
    });

    describe("scroll buffer handling", () => {
        for (const os of ["ios", "web"] as const) {
            it.each([
                [0, 0, 13, 10],
                [0, 600, 7, 4],
                [600, 0, 17, 16],
            ])(
                `keeps ${os} mounts within the directional buffer budget (scroll=%s, header=%s)`,
                (scroll, header, end, visibleEnd) => {
                    spyOn(Platform, "OS", "get").mockReturnValue(os);
                    setupFixedSizeItems(100, 100);
                    mockState.props.drawDistance = 250;
                    mockState.scroll = scroll;
                    mockCtx.values.set("headerSize", header);
                    mockCtx.values.set("readyToRender", true);

                    calculateItemsInView(mockCtx, { scrollVelocity: 0 });

                    expect(mockState.endNoBuffer).toBe(visibleEnd);
                    expect(mockState.endBuffered).toBe(end);
                    expect(getRenderedContainerKeys()).toHaveLength(end - mockState.startBuffered + 1);
                },
            );
        }

        for (const os of ["ios", "web"] as const) {
            it(`${os} widens the range near the top on the prewarm pass, not at first paint`, () => {
                spyOn(Platform, "OS", "get").mockReturnValue(os);
                setupFixedSizeItems(100, 100);
                mockState.props.drawDistance = 250;
                mockState.props.estimatedItemSize = 100;
                mockState.triggerCalculateItemsInView = () => calculateItemsInView(mockCtx, { scrollVelocity: 0 });
                const clock = installFakeClock();
                try {
                    mockCtx.values.set("readyToRender", true);
                    scheduleFullDrawDistancePrewarm(mockCtx);
                    calculateItemsInView(mockCtx, { scrollVelocity: 0 });
                    expect(mockState.endBuffered).toBe(13);

                    clock.advance(100);
                    expect(mockState.endBuffered).toBe(16);

                    mockState.scroll = 600;
                    calculateItemsInView(mockCtx, { scrollVelocity: 0 });
                    expect(mockState.endBuffered).toBe(17);

                    resetInitialRenderState(mockCtx, {});
                    mockCtx.values.set("readyToRender", true);
                    mockState.scroll = 0;
                    calculateItemsInView(mockCtx, { scrollVelocity: 0 });
                    expect(mockState.endBuffered).toBe(13);
                } finally {
                    clock.restore();
                }
            });
        }

        it("should include buffered items beyond visible area", () => {
            mockState.props.data = Array.from({ length: 20 }, (_, i) => ({ id: i }));
            mockState.scroll = 200; // Scroll to middle
            mockState.props.drawDistance = 100;

            // Setup positions
            for (let i = 0; i < 20; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, 50);
            }

            calculateItemsInView(mockCtx);

            expect(mockState.startBuffered).toBeLessThanOrEqual(mockState.startNoBuffer);
            expect(mockState.endBuffered).toBeGreaterThanOrEqual(mockState.endNoBuffer);
        });

        it("should handle zero scroll buffer", () => {
            mockState.props.data = Array.from({ length: 10 }, (_, i) => ({ id: i }));
            mockState.props.drawDistance = 0;
            mockState.scroll = 100;

            for (let i = 0; i < 10; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, 50);
            }

            calculateItemsInView(mockCtx);

            // With no buffer, buffered and non-buffered ranges should be the same
            expect(mockState.startBuffered).toBe(mockState.startNoBuffer);
            expect(mockState.endBuffered).toBe(mockState.endNoBuffer);
        });

        it("redistributes buffered range forward while keeping total buffer size stable when scrolling down", () => {
            const now = Date.now();
            setupFixedSizeItems(20, 100);
            mockCtx.values.set("readyToRender", true);
            mockState.props.drawDistance = 100;
            mockState.scroll = 300;
            mockState.scrollLength = 300;
            mockState.scrollHistory = [
                { scroll: 100, time: now - 16 },
                { scroll: 300, time: now },
            ];

            calculateItemsInView(mockCtx);

            expect(mockState.startNoBuffer).toBe(3);
            expect(mockState.endNoBuffer).toBe(6);
            expect(mockState.idsInView).toEqual(["item_3", "item_4", "item_5", "item_6"]);
            expect(mockState.startBuffered).toBe(3);
            expect(mockState.endBuffered).toBe(8);
            expect(mockState.scrollForNextCalculateItemsInView).toEqual({
                bottom: 900,
                top: 300,
            });
            expect(mockState.scheduledWork.has(WorkKey.renderRangeProjection)).toBe(true);
        });

        it("redistributes buffered range backward while keeping total buffer size stable when scrolling up", () => {
            const now = Date.now();
            setupFixedSizeItems(20, 100);
            mockCtx.values.set("readyToRender", true);
            mockState.props.drawDistance = 100;
            mockState.scroll = 300;
            mockState.scrollLength = 300;
            mockState.scrollHistory = [
                { scroll: 500, time: now - 16 },
                { scroll: 300, time: now },
            ];

            calculateItemsInView(mockCtx);

            expect(mockState.startNoBuffer).toBe(3);
            expect(mockState.endNoBuffer).toBe(6);
            expect(mockState.idsInView).toEqual(["item_3", "item_4", "item_5", "item_6"]);
            expect(mockState.startBuffered).toBe(1);
            expect(mockState.endBuffered).toBe(6);
        });

        it("limits synchronous lookahead to the direction of travel and settles back to the usual range", () => {
            setupFixedSizeItems(30, 100);
            mockCtx.values.set("readyToRender", true);
            mockState.props.drawDistance = 100;
            mockState.scroll = 1000;
            mockState.scrollLength = 300;
            mockState.synchronousScrollActive = true;

            calculateItemsInView(mockCtx, { scrollVelocity: 50 });
            expect(mockState.startBuffered).toBe(10);
            expect(mockState.endBuffered).toBe(17);
            calculateItemsInView(mockCtx, { scrollVelocity: -50 });
            expect(mockState.startBuffered).toBe(5);
            expect(mockState.endBuffered).toBe(13);
            // A cached range can retain spare rows until the next recalculation.
            mockState.scrollForNextCalculateItemsInView = undefined;
            calculateItemsInView(mockCtx, { scrollVelocity: 0 });
            expect(mockState.startBuffered).toBe(8);
            expect(mockState.endBuffered).toBe(13);
        });

        it("keeps one projection timer pending until scrolling settles", () => {
            setupFixedSizeItems(20, 100);
            mockCtx.values.set("readyToRender", true);
            mockState.props.drawDistance = 100;
            mockState.scroll = 300;
            mockState.scrollLength = 300;
            const recalculate = mock();
            mockState.triggerCalculateItemsInView = recalculate;
            mockState.scrollHistory = [{ scroll: 300, time: Date.now() }];

            jest.useFakeTimers();
            const setTimer = spyOn(globalThis, "setTimeout");
            const clearTimer = spyOn(globalThis, "clearTimeout");
            try {
                calculateItemsInView(mockCtx, { scrollVelocity: 4 });
                for (let i = 0; i < 5; i++) {
                    jest.advanceTimersByTime(16);
                    calculateItemsInView(mockCtx, { scrollVelocity: 4 });
                }

                expect(setTimer).toHaveBeenCalledTimes(1);
                expect(clearTimer).not.toHaveBeenCalled();
                jest.advanceTimersByTime(20);
                expect(setTimer).toHaveBeenCalledTimes(2);
                expect(recalculate).not.toHaveBeenCalled();

                jest.advanceTimersByTime(79);
                expect(recalculate).not.toHaveBeenCalled();
                jest.advanceTimersByTime(1);
                expect(recalculate).toHaveBeenCalledTimes(1);
                expect(mockState.scrollHistory).toHaveLength(0);
                expect(mockState.scheduledWork.has(WorkKey.renderRangeProjection)).toBe(false);
            } finally {
                mockState.scheduledWork.dispose();
                setTimer.mockRestore();
                clearTimer.mockRestore();
                jest.useRealTimers();
            }
        });

        for (const horizontal of [false, true]) {
            it(`follows the first reversal after a pause (horizontal=${horizontal})`, () => {
                setupFixedSizeItems(100, 50);
                mockCtx.values.set("readyToRender", true);
                mockState.props.horizontal = horizontal;
                mockState.props.drawDistance = 250;
                mockState.scroll = 1000;
                mockState.scrollLength = 300;
                mockState.didFinishInitialScroll = true;
                mockState.triggerCalculateItemsInView = (params) => calculateItemsInView(mockCtx, params);
                calculateItemsInView(mockCtx, { scrollVelocity: 4 });

                // Settled history needs two samples for velocity, but the first
                // real movement already tells us which way the buffer should face.
                mockState.scheduledWork.cancel(WorkKey.renderRangeProjection);
                mockState.scrollHistory.length = 0;
                updateScroll(mockCtx, 990, false, { fromNativeScrollEvent: true });
                expect(getScrollVelocity(mockState)).toBe(0);
                expect([mockState.startBuffered, mockState.endBuffered]).toEqual([12, 28]);

                mockState.scrollHistory.length = 0;
                updateScroll(mockCtx, 1000, false, { fromNativeScrollEvent: true });
                expect(getScrollVelocity(mockState)).toBe(0);
                expect([mockState.startBuffered, mockState.endBuffered]).toEqual([17, 33]);

                // Idle calculations and a duplicate offset must keep that direction.
                mockState.scrollHistory.length = 0;
                updateScroll(mockCtx, 1000, true, { fromNativeScrollEvent: true });
                calculateItemsInView(mockCtx);
                expect([mockState.startBuffered, mockState.endBuffered]).toEqual([17, 33]);

                // A layout correction is not a user reversal.
                mockState.lastScrollAdjustForHistory = mockState.scrollAdjustHandler.getAdjust() - 50;
                updateScroll(mockCtx, 990, false, { fromNativeScrollEvent: true });
                expect([mockState.startBuffered, mockState.endBuffered]).toEqual([17, 33]);
            });

            it(`keeps buffer direction when projection settles (horizontal=${horizontal})`, () => {
                setupFixedSizeItems(100, 50);
                mockCtx.values.set("readyToRender", true);
                mockState.props.horizontal = horizontal;
                mockState.props.drawDistance = 250;
                mockState.scroll = 1000;
                mockState.scrollLength = 300;
                mockState.triggerCalculateItemsInView = () => calculateItemsInView(mockCtx);
                jest.useFakeTimers();
                try {
                    calculateItemsInView(mockCtx, { scrollVelocity: 4 });
                    expect([mockState.startBuffered, mockState.endBuffered]).toEqual([20, 36]);
                    jest.advanceTimersByTime(100);
                    expect([mockState.startBuffered, mockState.endBuffered]).toEqual([17, 33]);
                    // A second idle calculation must not shift the buffer again.
                    calculateItemsInView(mockCtx);
                    expect([mockState.startBuffered, mockState.endBuffered]).toEqual([17, 33]);

                    calculateItemsInView(mockCtx, { scrollVelocity: -4 });
                    jest.advanceTimersByTime(100);
                    expect([mockState.startBuffered, mockState.endBuffered]).toEqual([12, 28]);

                    calculateItemsInView(mockCtx, { scrollVelocity: 4 });
                    mockState.scrollHistory = [
                        { scroll: 900, time: Date.now() - 16 },
                        { scroll: 1000, time: Date.now() },
                    ];
                    resetInitialRenderState(mockCtx, { resetLayout: true });
                    mockCtx.values.set("readyToRender", true);
                    expect(mockState.scheduledWork.has(WorkKey.renderRangeProjection)).toBe(false);
                    calculateItemsInView(mockCtx);
                    // A new dataset has no remembered direction: use initial placement.
                    expect([mockState.startBuffered, mockState.endBuffered]).toEqual([12, 28]);
                } finally {
                    mockState.scheduledWork.dispose();
                    jest.useRealTimers();
                }
            });
        }

        it("does not project buffered range before the list is ready to render", () => {
            const now = Date.now();
            setupFixedSizeItems(20, 100);
            mockState.props.drawDistance = 100;
            mockState.scroll = 300;
            mockState.scrollLength = 300;
            mockState.scrollHistory = [
                { scroll: 100, time: now - 16 },
                { scroll: 300, time: now },
            ];

            calculateItemsInView(mockCtx);

            expect(mockState.startNoBuffer).toBe(3);
            expect(mockState.endNoBuffer).toBe(6);
            expect(mockState.startBuffered).toBe(2);
            expect(mockState.endBuffered).toBe(6);
            expect(mockState.scheduledWork.has(WorkKey.renderRangeProjection)).toBe(false);
        });
    });

    describe("column layout support", () => {
        it("should adjust loop start for multi-column layouts", () => {
            mockCtx.values.set(Signal.numColumns, 3);
            mockState.props.data = Array.from({ length: 15 }, (_, i) => ({ id: i }));

            // Setup items in 3 columns
            for (let i = 0; i < 15; i++) {
                const id = `item_${i}`;
                const row = Math.floor(i / 3);
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, row * 50);
                mockState.sizes.set(id, 50);
                setLayoutValue(mockState, "columns", id, (i % 3) + 1);
            }

            calculateItemsInView(mockCtx);

            // Should complete without errors and find items accounting for column layout
            expect(mockState.idsInView).toBeDefined();
        });
    });

    describe("scroll optimization", () => {
        it("should skip calculation when within precomputed range", () => {
            mockState.props.data = [1, 2, 3];
            mockState.scrollForNextCalculateItemsInView = {
                bottom: 1000,
                top: -500, // Much wider range to ensure optimization triggers
            };
            mockState.scroll = 100;
            mockState.props.drawDistance = 50;

            const result = calculateItemsInView(mockCtx);

            // Should return early due to optimization
            expect(result).toBeUndefined();
        });

        it("uses cached range while projecting when the projected bounds stay cached", () => {
            try {
                const now = Date.now();
                setupFixedSizeItems(20, 100);
                mockCtx.values.set("readyToRender", true);
                mockState.props.drawDistance = 100;
                mockState.scroll = 300;
                mockState.scrollLength = 300;
                mockState.scrollHistory = [
                    { scroll: 100, time: now - 16 },
                    { scroll: 300, time: now },
                ];
                mockState.scrollForNextCalculateItemsInView = {
                    bottom: 1000,
                    top: -500,
                };

                calculateItemsInView(mockCtx);

                expect(mockState.scrollForNextCalculateItemsInView).toEqual({
                    bottom: 1000,
                    top: -500,
                });
            } finally {
            }
        });

        it("reuses visible rows until a leading, trailing or anchor edge changes in either direction", () => {
            setupFixedSizeItems(16, 100);
            mockState.layout = undefined;
            syncLayoutStoreStructure(mockCtx);
            mockState.scrollLength = 175;
            mockState.didContainersLayout = true;
            mockState.props.drawDistance = 200;
            mockState.scroll = 301;
            calculateItemsInView(mockCtx);
            mockState.scrollForNextCalculateItemsInView = { bottom: 1200, top: -100 };
            const scan = spyOn(mockState.layout!, "forEachLayout");
            const scroll = (offset: number) => {
                mockState.scroll = offset;
                calculateItemsInView(mockCtx, { scrollVelocity: 0 });
                expect(mockState.startNoBuffer).toBe(Math.floor(offset / 100));
                expect(mockState.firstFullyOnScreenIndex).toBe(Math.ceil((offset - 10) / 100));
                expect(mockState.endNoBuffer).toBe(Math.floor((offset + 175) / 100));
            };
            try {
                for (const y of [301, 303, 310]) scroll(y);
                expect(scan).toHaveBeenCalledTimes(1);
                for (const y of [311, 324, 325, 399, 400, 411, 410, 400, 399, 325, 324, 311, 310, 300, 299]) scroll(y);
                mockState.props.viewabilityConfig = { startOffset: 50 };
                const first = mock(() => {});
                mockState.props.onFirstVisibleItemChanged = first;
                scroll(298);
                expect(first).toHaveBeenCalledWith(expect.objectContaining({ index: 3 }));
            } finally {
                scan.mockRestore();
            }
        });

        it("rechecks a shorter grid cell after a resize even when the row height stays fixed", () => {
            mockState.props.numColumns = 2;
            mockCtx.values.set(Signal.numColumns, 2);
            setupFixedSizeItems(20, 100);
            mockState.layout = undefined;
            syncLayoutStoreStructure(mockCtx);
            mockState.props.getFixedItemSize = undefined;
            mockState.scrollLength = 200;
            mockState.scroll = 55;
            mockState.didContainersLayout = true;
            mockState.props.drawDistance = 200;
            calculateItemsInView(mockCtx);
            setLayoutStoreMeasuredSize(mockCtx, 0, 40);
            mockState.scrollForNextCalculateItemsInView = { bottom: 900, top: -500 };
            calculateItemsInView(mockCtx, { scrollVelocity: 0 });
            expect(mockState.startNoBuffer).toBe(1);
            setLayoutStoreMeasuredSize(mockCtx, 0, 80);
            mockState.scroll = 57;
            calculateItemsInView(mockCtx, { scrollVelocity: 0 });
            expect(mockState.startNoBuffer).toBe(0);
            expect(mockState.endNoBuffer).toBe(5);
        });

        it("keeps the reader anchor current inside a cached range while a streamed row grows", () => {
            const prevPlatform = Platform.OS;
            Platform.OS = "web";
            try {
                setupFixedSizeItems(3, 100);
                mockState.props.getFixedItemSize = undefined;
                mockState.props.maintainVisibleContentPosition = normalizeMaintainVisibleContentPosition(true);
                mockState.didContainersLayout = true;
                mockState.didFinishInitialScroll = true;
                mockState.scrollLength = 500;
                mockState.sizes.set("item_1", 3000);
                mockState.sizesKnown.set("item_1", 3000);
                setLayoutValue(mockState, "positions", "item_2", 3100);
                mockState.totalSize = 3200;
                mockCtx.values.set("totalSize", 3200);
                mockState.scroll = 2700;
                calculateItemsInView(mockCtx, { scrollVelocity: 0 });
                expect(mockState.idsInView).toEqual(["item_2"]);

                interruptUserScroll(mockCtx, -950);
                mockState.scroll = 1750;
                mockState.scrollForNextCalculateItemsInView = { bottom: 4000, top: -1000 };
                calculateItemsInView(mockCtx, { scrollVelocity: 0 });
                for (let i = 0; i < 3; i++) {
                    const maintain = mvcpModule.prepareMVCP(mockCtx, false, "item-size")!;
                    setLayoutValue(mockState, "positions", 2, getLayoutValue(mockState, "positions", 2)! + 125);
                    mockState.totalSize += 125;
                    mockCtx.values.set("totalSize", mockState.totalSize);
                    maintain();
                    expect(mockState.scroll).toBe(1750);
                }
            } finally {
                Platform.OS = prevPlatform;
            }
        });

        it("updates viewability without recalculating layout when within precomputed range", () => {
            const itemSize = 100;
            const viewabilityCalls: any[] = [];

            try {
                setupFixedSizeItems(10, itemSize);
                mockState.props.drawDistance = 100;
                mockState.scroll = 250;
                mockState.scrollLength = 200;
                mockState.startBuffered = 0;
                mockState.endBuffered = 5;
                mockState.startNoBuffer = 0;
                mockState.endNoBuffer = 1;
                mockState.idsInView = ["item_0", "item_1"];
                mockState.scrollForNextCalculateItemsInView = {
                    bottom: 700,
                    top: 0,
                };
                mockState.viewabilityPairs = [
                    {
                        onViewableItemsChanged: (info) => viewabilityCalls.push(info),
                        viewabilityConfig: { id: "default", viewAreaCoveragePercentThreshold: 0 },
                    },
                ];

                for (let i = 0; i <= 5; i++) {
                    const id = `item_${i}`;
                    mockState.containerItemKeys.set(id, i);
                    mockCtx.values.set(`containerItemKey${i}`, id);
                    mockCtx.values.set(slotSignal.data(i), mockState.props.data[i]);
                }

                calculateItemsInView(mockCtx);

                expect(mockState.startNoBuffer).toBe(2);
                expect(mockState.endNoBuffer).toBe(4);
                expect(mockState.idsInView).toEqual(["item_3", "item_4"]);
                expect(viewabilityCalls).toHaveLength(1);
                expect(viewabilityCalls[0].viewableItems.map((token: any) => token.index)).toEqual([2, 3, 4]);
                expect(mockState.startBuffered).toBe(0);
                expect(mockState.endBuffered).toBe(5);
            } finally {
            }
        });

        it("updates the first visible item callback from the cached range without viewability", () => {
            const firstVisibleCalls: Array<{ index: number; item: { id: number }; key: string }> = [];
            const updateViewableItemsSpy = spyOn(viewabilityModule, "updateViewableItems");

            try {
                mockState.props.data = Array.from({ length: 3 }, (_, i) => ({ id: i }));
                mockState.props.drawDistance = 0;
                mockState.props.getFixedItemSize = undefined;
                mockState.props.onFirstVisibleItemChanged = (info) => {
                    firstVisibleCalls.push(info);
                };
                mockState.scroll = 0;
                mockState.scrollLength = 100;
                mockCtx.values.set("numContainers", 3);
                mockCtx.values.set("totalSize", 1_120);
                mockState.totalSize = 1_120;

                const layout = [
                    { id: "item_0", position: 0, size: 20 },
                    { id: "item_1", position: 20, size: 1_000 },
                    { id: "item_2", position: 1_020, size: 100 },
                ];
                for (const { id, position, size } of layout) {
                    const index = Number(id.split("_")[1]);
                    mockState.idCache[index] = id;
                    mockState.indexByKey.set(id, index);
                    setLayoutValue(mockState, "positions", id, position);
                    mockState.sizes.set(id, size);
                    mockState.sizesKnown.set(id, size);
                }

                calculateItemsInView(mockCtx);
                updateViewableItemsSpy.mockClear();

                mockState.scroll = 21;
                calculateItemsInView(mockCtx);

                expect(updateViewableItemsSpy).not.toHaveBeenCalled();
                expect(firstVisibleCalls).toEqual([
                    { index: 0, item: { id: 0 }, key: "item_0" },
                    { index: 1, item: { id: 1 }, key: "item_1" },
                ]);
            } finally {
                updateViewableItemsSpy.mockRestore();
            }
        });

        it("updates viewability amount values when the cached range keeps the same visible items", () => {
            const itemSize = 100;
            const amountCalls: any[] = [];

            setupFixedSizeItems(10, itemSize);
            mockState.props.drawDistance = 100;
            mockState.scroll = 260;
            mockState.scrollLength = 200;
            mockState.startBuffered = 0;
            mockState.endBuffered = 5;
            mockState.startNoBuffer = 2;
            mockState.endNoBuffer = 4;
            mockState.scrollForNextCalculateItemsInView = {
                bottom: 700,
                top: 0,
            };
            mockState.viewabilityPairs = [
                {
                    onViewableItemsChanged: mock(() => {}),
                    viewabilityConfig: { id: "default", viewAreaCoveragePercentThreshold: 0 },
                },
            ];
            mockCtx.mapViewabilityConfigStates.set("default", {
                byContainer: [],
                end: 4,
                endBuffered: 5,
                start: 2,
                startBuffered: 0,
                viewableItems: [2, 3, 4].map((index) => ({
                    containerId: index,
                    index,
                    isViewable: true,
                    item: mockState.props.data[index],
                    key: `item_${index}`,
                })),
            });

            for (let i = 0; i <= 5; i++) {
                const id = `item_${i}`;
                mockState.containerItemKeys.set(id, i);
                mockCtx.values.set(`containerItemKey${i}`, id);
                mockCtx.values.set(slotSignal.data(i), mockState.props.data[i]);
            }

            mockCtx.mapViewabilityAmountValues.set(2, {
                containerId: 2,
                index: 2,
                isViewable: true,
                item: mockState.props.data[2],
                key: "item_2",
                percentOfScroller: 25,
                percentVisible: 50,
                scrollSize: 200,
                size: itemSize,
                sizeVisible: 50,
            });
            mockCtx.mapViewabilityAmountCallbacks.set(2, new Set([(value) => amountCalls.push(value)]));

            calculateItemsInView(mockCtx);

            expect(mockState.viewabilityPairs[0].onViewableItemsChanged).not.toHaveBeenCalled();
            expect(amountCalls).toHaveLength(1);
            expect(amountCalls[0]).toMatchObject({
                index: 2,
                key: "item_2",
                percentVisible: 40,
                sizeVisible: 40,
            });
        });

        it("keeps viewability amount values when the layout store supplies the cached range", () => {
            setupFixedSizeItems(5, 100);
            mockState.props.drawDistance = 100;
            mockState.scroll = 0;
            mockState.scrollLength = 300;
            mockState.startBuffered = 0;
            mockState.endBuffered = 2;
            mockState.startNoBuffer = 0;
            mockState.endNoBuffer = 2;
            mockState.scrollForNextCalculateItemsInView = {
                bottom: 1000,
                top: -100,
            };
            mockState.viewabilityPairs = [
                {
                    onViewableItemsChanged: mock(() => {}),
                    viewabilityConfig: { id: "default", viewAreaCoveragePercentThreshold: 0 },
                },
            ];

            for (let i = 0; i <= 2; i++) {
                const id = `item_${i}`;
                mockState.containerItemKeys.set(id, i);
                mockCtx.values.set(`containerItemKey${i}`, id);
                mockCtx.values.set(slotSignal.data(i), mockState.props.data[i]);
            }

            clearLayoutValues(mockState, "positions");
            setLayoutValue(mockState, "positions", "item_0", 0);
            setLayoutValue(mockState, "positions", "item_2", 200);
            mockCtx.mapViewabilityAmountValues.set(1, {
                containerId: 1,
                index: 1,
                isViewable: true,
                item: mockState.props.data[1],
                key: "item_1",
                percentOfScroller: 33.33333333333333,
                percentVisible: 100,
                scrollSize: 300,
                size: 100,
                sizeVisible: 100,
            });

            calculateItemsInView(mockCtx);

            expect(mockCtx.mapViewabilityAmountValues.has(1)).toBe(true);
            expect(mockState.idsInView).toEqual(["item_0", "item_1", "item_2"]);
            const ids = mockState.idsInView;
            mockState.scroll = 1;
            calculateItemsInView(mockCtx, { scrollVelocity: 0 });
            expect(mockState.idsInView).toBe(ids);
        });

        it("clears visible ids on a cached range hit when no buffered item intersects the viewport", () => {
            setupFixedSizeItems(10, 100);
            mockState.props.drawDistance = 100;
            mockState.scroll = 900;
            mockState.scrollLength = 100;
            mockState.startBuffered = 0;
            mockState.endBuffered = 5;
            mockState.startNoBuffer = 2;
            mockState.endNoBuffer = 4;
            mockState.idsInView = ["item_2", "item_3", "item_4"];
            mockState.scrollForNextCalculateItemsInView = {
                bottom: 2000,
                top: 0,
            };
            mockState.viewabilityPairs = [
                {
                    onViewableItemsChanged: mock(() => {}),
                    viewabilityConfig: { id: "default", viewAreaCoveragePercentThreshold: 0 },
                },
            ];

            calculateItemsInView(mockCtx);

            expect(mockState.startNoBuffer).toBeNull();
            expect(mockState.endNoBuffer).toBeNull();
            expect(mockState.idsInView).toEqual([]);
            expect(mockState.viewabilityPairs[0].onViewableItemsChanged).not.toHaveBeenCalled();
        });

        it("should calculate when outside precomputed range", () => {
            mockState.props.data = Array.from({ length: 5 }, (_, i) => ({ id: i }));
            mockState.scrollForNextCalculateItemsInView = {
                bottom: 200,
                top: 50,
            };
            mockState.scroll = 300; // Outside range

            for (let i = 0; i < 5; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, 50);
            }

            calculateItemsInView(mockCtx);

            expect(mockState.idsInView).toBeDefined();
        });

        it("should bypass precomputed-range early return when mvcp mode is active", () => {
            const prevPlatform = Platform.OS;
            Platform.OS = "web";
            try {
                const prepareMVCPSpy = spyOn(mvcpModule, "prepareMVCP").mockImplementation(() => undefined);
                try {
                    mockState.props.data = [1, 2, 3];
                    mockState.scrollForNextCalculateItemsInView = {
                        bottom: 1000,
                        top: -500,
                    };
                    mockState.scroll = 100;
                    mockState.props.drawDistance = 50;
                    mockState.mvcpAnchorLock = {
                        expiresAt: Date.now() + 1000,
                        id: "item_0",
                        position: 0,
                        quietPasses: 0,
                    };

                    calculateItemsInView(mockCtx, { doMVCP: true });

                    expect(prepareMVCPSpy).toHaveBeenCalledTimes(1);
                } finally {
                    prepareMVCPSpy.mockRestore();
                }
            } finally {
                Platform.OS = prevPlatform;
            }
        });

        it("uses the adjusted MVCP scroll for the visible range after a prepend", () => {
            const itemSize = 60;
            mockState.props.estimatedItemSize = itemSize;
            const prependCount = 42;
            const previousItems = Array.from({ length: 12 }, (_, i) => ({ id: `old-${i}` }));
            const prependedItems = Array.from({ length: prependCount }, (_, i) => ({ id: `new-${i}` }));
            const nextItems = [...prependedItems, ...previousItems];

            mockCtx.values.set("numContainers", 12);
            mockCtx.values.set("readyToRender", true);
            mockCtx.values.set("totalSize", previousItems.length * itemSize);
            mockState.didContainersLayout = true;
            mockState.props.data = previousItems;
            mockState.previousData = previousItems;
            mockState.props.drawDistance = 0;
            mockState.props.keyExtractor = (item: { id: string }) => item.id;
            mockState.props.maintainVisibleContentPosition = normalizeMaintainVisibleContentPosition(true);
            mockState.scroll = -4;
            mockState.scrollLength = 600;
            mockState.idsInView = previousItems.slice(0, 11).map((item) => item.id);
            mockState.scrollAdjustHandler.requestAdjust = mock(() => {});

            for (let i = 0; i < previousItems.length; i++) {
                const id = previousItems[i].id;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                mockState.sizes.set(id, itemSize);
                mockState.sizesKnown.set(id, itemSize);
                if (i < 11) {
                    mockState.containerItemKeys.set(id, i);
                    mockCtx.values.set(`containerItemKey${i}`, id);
                    mockCtx.values.set(slotSignal.data(i), previousItems[i]);
                }
            }
            for (const item of prependedItems) {
                mockState.sizes.set(item.id, itemSize);
                mockState.sizesKnown.set(item.id, itemSize);
            }
            syncLayoutStoreStructure(mockCtx);
            mockState.props.data = nextItems;

            calculateItemsInView(mockCtx, { dataChanged: true, doMVCP: true });

            expect(mockState.scroll).toBe(-4 + prependCount * itemSize);
            expect(mockState.startNoBuffer).toBe(41);
            expect(mockState.endNoBuffer).toBe(51);
            expect(mockState.idsInView).toEqual([
                "old-0",
                "old-1",
                "old-2",
                "old-3",
                "old-4",
                "old-5",
                "old-6",
                "old-7",
                "old-8",
                "old-9",
            ]);
            expect(mockState.containerItemKeys.get("old-0")).toBe(0);
            expect(mockState.containerItemKeys.get("old-10")).toBe(10);
            expect(mockState.containerItemKeys.has("new-41")).toBe(true);
        });

        it("recomputes the visible range after MVCP adjusts a preserved initial-scroll target", () => {
            const itemSize = 100;
            const prependCount = 37;
            const previousItems = Array.from({ length: 13 }, (_, i) => ({ id: `old-${i}` }));
            const prependedItems = Array.from({ length: prependCount }, (_, i) => ({ id: `new-${i}` }));
            const nextItems = [...prependedItems, ...previousItems];

            mockCtx.values.set("numContainers", 10);
            mockCtx.values.set("readyToRender", true);
            mockCtx.values.set("totalSize", previousItems.length * itemSize);
            mockState.didContainersLayout = true;
            mockState.didFinishInitialScroll = true;
            mockState.previousData = previousItems;
            mockState.initialScroll = {
                index: nextItems.length - 1,
                viewOffset: 0,
                viewPosition: 1,
            };
            mockState.props.data = nextItems;
            mockState.props.drawDistance = 0;
            mockState.props.keyExtractor = (item: { id: string }) => item.id;
            mockState.props.maintainVisibleContentPosition = normalizeMaintainVisibleContentPosition(true);
            mockState.scroll = previousItems.length * itemSize - 300;
            mockState.scrollLength = 300;
            mockState.idsInView = previousItems.slice(10).map((item) => item.id);
            mockState.scrollAdjustHandler.requestAdjust = mock(() => {});

            for (let i = 0; i < previousItems.length; i++) {
                const id = previousItems[i].id;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * itemSize);
                mockState.sizes.set(id, itemSize);
            }
            for (let i = 10; i < previousItems.length; i++) {
                const id = previousItems[i].id;
                mockState.containerItemKeys.set(id, i - 10);
                mockCtx.values.set(`containerItemKey${i - 10}`, id);
                mockCtx.values.set(slotSignal.data(i - 10), previousItems[i]);
            }
            for (const item of prependedItems) {
                mockState.sizes.set(item.id, itemSize);
            }

            calculateItemsInView(mockCtx, { dataChanged: true, doMVCP: true });

            expect(mockState.scroll).toBe(nextItems.length * itemSize - mockState.scrollLength);
            expect(mockState.startNoBuffer).toBe(47);
            expect(mockState.endNoBuffer).toBe(49);
            expect(mockState.idsInView).toEqual(["old-10", "old-11", "old-12"]);
        });

        it("does not preserve MVCP containers rejected by shouldRestorePosition", () => {
            const itemSize = 60;
            mockState.props.estimatedItemSize = itemSize;
            const prependCount = 42;
            const previousItems = Array.from({ length: 12 }, (_, i) => ({ id: `old-${i}` }));
            const prependedItems = Array.from({ length: prependCount }, (_, i) => ({ id: `new-${i}` }));
            const nextItems = [...prependedItems, ...previousItems];

            mockCtx.values.set("numContainers", 12);
            mockCtx.values.set("readyToRender", true);
            mockCtx.values.set("totalSize", previousItems.length * itemSize);
            mockState.didContainersLayout = true;
            mockState.previousData = previousItems;
            mockState.props.data = nextItems;
            mockState.props.drawDistance = 0;
            mockState.props.keyExtractor = (item: { id: string }) => item.id;
            mockState.props.maintainVisibleContentPosition = normalizeMaintainVisibleContentPosition({
                data: true,
                shouldRestorePosition: (item: { id: string }) => item.id !== "old-0",
            });
            mockState.scroll = itemSize;
            mockState.scrollLength = 600;
            mockState.idsInView = previousItems.slice(0, 11).map((item) => item.id);
            mockState.scrollAdjustHandler.requestAdjust = mock(() => {});

            for (let i = 0; i < previousItems.length; i++) {
                const id = previousItems[i].id;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * itemSize);
                mockState.sizes.set(id, itemSize);
                if (i < 11) {
                    mockState.containerItemKeys.set(id, i);
                    mockCtx.values.set(`containerItemKey${i}`, id);
                    mockCtx.values.set(slotSignal.data(i), previousItems[i]);
                }
            }
            for (const item of prependedItems) {
                mockState.sizes.set(item.id, itemSize);
            }

            calculateItemsInView(mockCtx, { dataChanged: true, doMVCP: true });

            expect(mockState.scroll).toBe(itemSize + prependCount * itemSize);
            expect(mockState.idsInView[0]).toBe("old-1");
            expect(mockState.idsInView).not.toContain("old-0");
        });

        it("publishes viewability from the adjusted range when MVCP adjusts a prepend", () => {
            const itemSize = 60;
            mockState.props.estimatedItemSize = itemSize;
            const prependCount = 42;
            const previousItems = Array.from({ length: 12 }, (_, i) => ({ id: `old-${i}` }));
            const prependedItems = Array.from({ length: prependCount }, (_, i) => ({ id: `new-${i}` }));
            const nextItems = [...prependedItems, ...previousItems];
            const updateViewableItemsSpy = spyOn(viewabilityModule, "updateViewableItems");
            const viewabilityCalls: any[] = [];

            try {
                mockCtx.values.set("numContainers", 12);
                mockCtx.values.set("readyToRender", true);
                mockCtx.values.set("totalSize", previousItems.length * itemSize);
                mockState.didContainersLayout = true;
                mockState.previousData = previousItems;
                mockState.props.data = nextItems;
                mockState.props.drawDistance = 0;
                mockState.props.keyExtractor = (item: { id: string }) => item.id;
                mockState.props.maintainVisibleContentPosition = normalizeMaintainVisibleContentPosition(true);
                mockState.scroll = -4;
                mockState.scrollLength = 600;
                mockState.idsInView = previousItems.slice(0, 11).map((item) => item.id);
                mockState.scrollAdjustHandler.requestAdjust = mock(() => {});
                mockState.viewabilityPairs = [
                    {
                        onViewableItemsChanged: (info) => viewabilityCalls.push(info),
                        viewabilityConfig: { id: "default", viewAreaCoveragePercentThreshold: 0 },
                    },
                ];

                for (let i = 0; i < previousItems.length; i++) {
                    const id = previousItems[i].id;
                    mockState.idCache[i] = id;
                    mockState.indexByKey.set(id, i);
                    setLayoutValue(mockState, "positions", id, i * itemSize);
                    mockState.sizes.set(id, itemSize);
                    if (i < 11) {
                        mockState.containerItemKeys.set(id, i);
                        mockCtx.values.set(`containerItemKey${i}`, id);
                        mockCtx.values.set(slotSignal.data(i), previousItems[i]);
                    }
                }
                for (const item of prependedItems) {
                    mockState.sizes.set(item.id, itemSize);
                }

                calculateItemsInView(mockCtx, { dataChanged: true, doMVCP: true });

                expect(updateViewableItemsSpy).toHaveBeenCalledTimes(1);
                expect(updateViewableItemsSpy.mock.calls[0].slice(2, 7)).toEqual([600, 41, 51, 41, 51]);
                expect(viewabilityCalls).toHaveLength(1);
                expect(viewabilityCalls[0]).toMatchObject({
                    end: 51,
                    endBuffered: 51,
                    start: 41,
                    startBuffered: 41,
                });
                expect(viewabilityCalls[0].viewableItems.map((token: any) => token.key)).toEqual([
                    "new-41",
                    "old-0",
                    "old-1",
                    "old-2",
                    "old-3",
                    "old-4",
                    "old-5",
                    "old-6",
                    "old-7",
                    "old-8",
                    "old-9",
                ]);
                expect(viewabilityCalls[0].viewableItems.map((token: any) => token.key)).not.toContain("new-0");
            } finally {
                updateViewableItemsSpy.mockRestore();
            }
        });

        it("does not report stale prepend viewability after preserving existing visible items", () => {
            const itemSize = 60;
            mockState.props.estimatedItemSize = itemSize;
            const prependCount = 42;
            const previousItems = Array.from({ length: 12 }, (_, i) => ({ id: `old-${i}` }));
            const prependedItems = Array.from({ length: prependCount }, (_, i) => ({ id: `new-${i}` }));
            const nextItems = [...prependedItems, ...previousItems];
            const viewabilityCalls: any[] = [];

            mockCtx.values.set("numContainers", 12);
            mockCtx.values.set("readyToRender", true);
            mockCtx.values.set("totalSize", previousItems.length * itemSize);
            mockState.didContainersLayout = true;
            mockState.props.data = previousItems;
            mockState.props.drawDistance = 0;
            mockState.props.keyExtractor = (item: { id: string }) => item.id;
            mockState.props.maintainVisibleContentPosition = normalizeMaintainVisibleContentPosition(true);
            mockState.scroll = -4;
            mockState.scrollLength = 600;
            mockState.scrollAdjustHandler.requestAdjust = mock(() => {});
            mockState.viewabilityPairs = [
                {
                    onViewableItemsChanged: (info) => viewabilityCalls.push(info),
                    viewabilityConfig: { id: "default", viewAreaCoveragePercentThreshold: 0 },
                },
            ];

            for (let i = 0; i < previousItems.length; i++) {
                const id = previousItems[i].id;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * itemSize);
                mockState.sizes.set(id, itemSize);
                if (i < 11) {
                    mockState.containerItemKeys.set(id, i);
                    mockCtx.values.set(`containerItemKey${i}`, id);
                    mockCtx.values.set(slotSignal.data(i), previousItems[i]);
                }
            }

            calculateItemsInView(mockCtx);
            expect(viewabilityCalls.at(-1).viewableItems.map((token: any) => token.key)).toEqual([
                "old-0",
                "old-1",
                "old-2",
                "old-3",
                "old-4",
                "old-5",
                "old-6",
                "old-7",
                "old-8",
                "old-9",
            ]);

            viewabilityCalls.length = 0;
            mockState.previousData = previousItems;
            mockState.props.data = nextItems;
            mockState.idsInView = previousItems.slice(0, 11).map((item) => item.id);
            for (const item of prependedItems) {
                mockState.sizes.set(item.id, itemSize);
            }

            calculateItemsInView(mockCtx, { dataChanged: true, doMVCP: true });

            expect(viewabilityCalls).toHaveLength(1);
            expect(viewabilityCalls[0]).toMatchObject({
                end: 51,
                endBuffered: 51,
                start: 41,
                startBuffered: 41,
            });
            expect(viewabilityCalls[0].viewableItems.map((token: any) => token.key)).toEqual([
                "new-41",
                "old-0",
                "old-1",
                "old-2",
                "old-3",
                "old-4",
                "old-5",
                "old-6",
                "old-7",
                "old-8",
                "old-9",
            ]);
            expect(viewabilityCalls[0].changed.map((token: any) => [token.key, token.isViewable])).toEqual([
                ["new-41", true],
            ]);
            expect(viewabilityCalls[0].changed).not.toContainEqual(
                expect.objectContaining({ isViewable: false, key: "old-0" }),
            );
            expect(viewabilityCalls[0].viewableItems.map((token: any) => token.key)).not.toContain("new-0");
        });

        it("should not cache null bounds when buffered viewport covers content", () => {
            mockCtx.values.set("totalSize", 100);
            mockState.props.data = Array.from({ length: 2 }, (_, i) => ({ id: i }));
            mockState.scroll = 0;
            mockState.props.drawDistance = 100;
            mockState.scrollLength = 300;

            for (let i = 0; i < 2; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, 50);
            }

            calculateItemsInView(mockCtx);

            expect(mockState.scrollForNextCalculateItemsInView).toBeUndefined();
            expect(mockState.idsInView.length).toBeGreaterThan(0);
        });

        it("uses the updated content size when caching bounds after appending at the end", () => {
            mockCtx.values.set("totalSize", 1000);
            mockState.totalSize = 1000;
            mockState.props.data = Array.from({ length: 20 }, (_, i) => ({ id: i }));
            mockState.scroll = 700;
            mockState.scrollLength = 300;
            mockState.props.drawDistance = 100;

            for (let i = 0; i < 24; i++) {
                const id = `item_${i}`;
                if (i < 20) {
                    mockState.idCache[i] = id;
                    mockState.indexByKey.set(id, i);
                    setLayoutValue(mockState, "positions", id, i * 50);
                }
                mockState.sizes.set(id, 50);
                mockState.sizesKnown.set(id, 50);
            }

            mockState.props.data = Array.from({ length: 24 }, (_, i) => ({ id: i }));

            calculateItemsInView(mockCtx, { dataChanged: true });

            expect(mockCtx.values.get("totalSize")).toBe(1200);
            expect(mockState.scrollForNextCalculateItemsInView).toEqual({
                bottom: 1050,
                top: 600,
            });
        });

        it("should ignore cached bounds when both are null", () => {
            mockState.props.data = Array.from({ length: 5 }, (_, i) => ({ id: i }));
            mockState.scrollForNextCalculateItemsInView = { bottom: null, top: null };
            mockState.scroll = 0;

            for (let i = 0; i < 5; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, 50);
            }

            calculateItemsInView(mockCtx);

            expect(mockState.idsInView.length).toBeGreaterThan(0);
            const cached = mockState.scrollForNextCalculateItemsInView;
            if (cached) {
                expect(cached.top === null && cached.bottom === null).toBe(false);
            }
        });

        it("uses the clamped MVCP scroll for the visible range when an end target shrinks", () => {
            const itemCount = 20;
            mockState.props.data = Array.from({ length: itemCount }, (_, i) => ({ id: i }));
            mockState.props.drawDistance = 0;
            mockState.props.maintainVisibleContentPosition = normalizeMaintainVisibleContentPosition(true);
            mockState.scroll = 1700;
            mockState.scrollLength = 300;
            mockState.scrollPending = 1700;
            mockState.scrollingTo = {
                animated: false,
                index: itemCount - 1,
                itemSize: 100,
                offset: 1700,
                viewPosition: 1,
            };
            mockCtx.values.set("numContainers", itemCount);
            mockCtx.values.set("totalSize", 2000);
            mockState.totalSize = 2000;

            for (let i = 0; i < itemCount; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                mockState.sizes.set(id, 100);
                mockState.sizesKnown.set(id, 100);
            }
            syncLayoutStoreStructure(mockCtx);
            const adjust = mvcpModule.prepareMVCP(mockCtx);
            for (let i = 0; i < 10; i++) {
                setLayoutStoreMeasuredSize(mockCtx, i, 50);
            }
            adjust?.();

            calculateItemsInView(mockCtx, { doMVCP: true, forceFullItemPositions: true });

            expect(mockState.scroll).toBe(1200);
            expect(mockState.scrollPending).toBe(1200);
            expect(mockState.startNoBuffer).toBe(17);
            expect(mockState.endNoBuffer).toBe(19);
            expect(mockState.idsInView).toEqual(["item_17", "item_18", "item_19"]);
        });

        it("uses the adjusted MVCP scroll for the visible range while a non-end target shifts", () => {
            const itemCount = 20;
            mockState.props.data = Array.from({ length: itemCount }, (_, i) => ({ id: i }));
            mockState.props.drawDistance = 0;
            mockState.props.maintainVisibleContentPosition = normalizeMaintainVisibleContentPosition(true);
            mockState.scroll = 200;
            mockState.scrollLength = 300;
            mockState.scrollPending = 200;
            mockState.scrollingTo = {
                animated: false,
                index: 2,
                itemSize: 100,
                offset: 200,
                viewPosition: 0,
            };
            mockState.scrollAdjustHandler.requestAdjust = mock(() => {});
            mockCtx.values.set("numContainers", itemCount);
            mockCtx.values.set("readyToRender", true);
            mockCtx.values.set("totalSize", 2000);
            mockState.totalSize = 2000;

            for (let i = 0; i < itemCount; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                mockState.sizes.set(id, 100);
                mockState.sizesKnown.set(id, 100);
            }

            syncLayoutStoreStructure(mockCtx);
            const adjust = mvcpModule.prepareMVCP(mockCtx);
            setLayoutStoreMeasuredSize(mockCtx, 0, 150);
            setLayoutStoreMeasuredSize(mockCtx, 1, 150);
            adjust?.();

            calculateItemsInView(mockCtx, { doMVCP: true, forceFullItemPositions: true });

            expect(mockState.scroll).toBe(300);
            expect(mockState.startNoBuffer).toBe(2);
            expect(mockState.endNoBuffer).toBe(5);
            expect(mockState.idsInView).toEqual(["item_2", "item_3", "item_4", "item_5"]);
        });

        it("publishes container indexes after MVCP moves beyond the materialized range", () => {
            const itemCount = 100;
            mockState.props.data = Array.from({ length: itemCount }, (_, i) => ({ id: i }));
            mockState.props.drawDistance = 0;
            mockState.props.estimatedItemSize = 100;
            mockState.props.maintainVisibleContentPosition = normalizeMaintainVisibleContentPosition(true);
            mockState.scroll = 0;
            mockState.scrollLength = 300;
            mockState.scrollingTo = {
                animated: false,
                index: 50,
                itemSize: 100,
                offset: 5000,
                viewPosition: 0,
            };
            mockCtx.values.set("numContainers", 10);
            mockCtx.values.set("totalSize", itemCount * 100);
            mockState.totalSize = itemCount * 100;
            syncLayoutStoreStructure(mockCtx);

            const prepareMVCPSpy = spyOn(mvcpModule, "prepareMVCP").mockImplementation(() => () => {
                mockState.scroll = 5000;
            });
            let indexWhenContainerKeyPublished: number | undefined;
            for (let containerIndex = 0; containerIndex < 10; containerIndex++) {
                mockCtx.listeners.set(
                    `containerItemKey${containerIndex}`,
                    new Set([
                        (itemKey) => {
                            if (itemKey === "item_50") {
                                indexWhenContainerKeyPublished = mockState.indexByKey.get(itemKey);
                            }
                        },
                    ]),
                );
            }

            try {
                calculateItemsInView(mockCtx, { doMVCP: true });

                expect(indexWhenContainerKeyPublished).toBe(50);
            } finally {
                prepareMVCPSpy.mockRestore();
            }
        });

        it("reconciles only the buffered range on first mount when the prefix layout store is active", () => {
            const itemCount = 10000;
            mockState.isFirst = true;
            mockState.props.data = Array.from({ length: itemCount }, (_, index) => ({ value: index }));
            mockState.props.estimatedItemSize = 100;
            mockState.scroll = 0;
            mockState.scrollLength = 300;
            mockState.props.drawDistance = 100;
            mockCtx.values.set("numContainers", 10);
            syncLayoutStoreStructure(mockCtx);

            try {
                calculateItemsInView(mockCtx, { dataChanged: true });

                expect(countLayoutValues(mockState, "positions")).toBe(0);
                expect(mockState.layout?.getOffset(0)).toBe(0);
                expect(mockState.layout?.getOffset(3)).toBe(300);
                expect(mockState.containerItemKeys.has("item_20")).toBe(false);
                expect(mockState.totalSize).toBe(1000000);
            } finally {
            }
        });

        it("does not run a full position update on first mount when snap indices use the prefix layout store", () => {
            const itemCount = 10000;
            mockState.isFirst = true;
            mockState.props.data = Array.from({ length: itemCount }, (_, index) => ({ value: index }));
            mockState.props.estimatedItemSize = 100;
            mockState.props.snapToIndices = [0, 20];
            mockState.scroll = 0;
            mockState.scrollLength = 300;
            mockState.props.drawDistance = 100;
            mockCtx.values.set("numContainers", 10);
            syncLayoutStoreStructure(mockCtx);

            try {
                calculateItemsInView(mockCtx, { dataChanged: true });

                expect(countLayoutValues(mockState, "positions")).toBe(0);
                expect(mockState.containerItemKeys.has("item_20")).toBe(false);
                expect(mockCtx.values.get("snapToOffsets")).toEqual([0, 2000]);
            } finally {
            }
        });

        it("positions off-buffer always-render indices when the prefix layout store skips full positions", () => {
            const itemCount = 10000;
            mockState.isFirst = true;
            mockState.props.data = Array.from({ length: itemCount }, (_, index) => ({ value: index }));
            mockState.props.estimatedItemSize = 100;
            mockState.props.alwaysRenderIndicesSet = new Set([50]);
            mockState.scroll = 0;
            mockState.scrollLength = 300;
            mockState.props.drawDistance = 100;
            mockCtx.values.set("numContainers", 10);
            syncLayoutStoreStructure(mockCtx);

            try {
                calculateItemsInView(mockCtx, { dataChanged: true });

                const containerIndex = mockState.containerItemKeys.get("item_50");
                expect(countLayoutValues(mockState, "positions")).toBe(0);
                expect(mockState.indexByKey.get("item_50")).toBe(50);
                expect(containerIndex).toBeDefined();
                expect(mockCtx.values.get(`containerPosition${containerIndex}`)).toBe(5000);
            } finally {
            }
        });

        it("positions off-buffer scroll-target pinned ranges when the prefix layout store skips full positions", () => {
            const itemCount = 10000;
            mockState.isFirst = true;
            mockState.props.data = Array.from({ length: itemCount }, (_, index) => ({ value: index }));
            mockState.props.estimatedItemSize = 100;
            mockState.scrollTargetPinnedRange = { end: 52, start: 50 };
            mockState.scroll = 0;
            mockState.scrollLength = 300;
            mockState.props.drawDistance = 100;
            mockCtx.values.set("numContainers", 10);
            syncLayoutStoreStructure(mockCtx);

            try {
                calculateItemsInView(mockCtx, { dataChanged: true });

                expect(countLayoutValues(mockState, "positions")).toBe(0);
                for (let index = 50; index <= 52; index++) {
                    const itemKey = `item_${index}`;
                    const containerIndex = mockState.containerItemKeys.get(itemKey);
                    expect(mockState.indexByKey.get(itemKey)).toBe(index);
                    expect(containerIndex).toBeDefined();
                    expect(mockCtx.values.get(`containerPosition${containerIndex}`)).toBe(index * 100);
                }
            } finally {
            }
        });

        it("positions off-buffer active sticky items when the prefix layout store skips full positions", () => {
            const itemCount = 10000;
            mockState.isFirst = true;
            mockState.props.data = Array.from({ length: itemCount }, (_, index) => ({ value: index }));
            mockState.props.estimatedItemSize = 100;
            mockState.props.stickyHeaderIndicesArr = [0];
            mockState.props.stickyHeaderIndicesSet = new Set([0]);
            mockState.scroll = 500;
            mockState.scrollLength = 300;
            mockState.props.drawDistance = 100;
            mockCtx.values.set("numContainers", 10);
            syncLayoutStoreStructure(mockCtx);

            try {
                calculateItemsInView(mockCtx, { dataChanged: true });

                const containerIndex = mockState.containerItemKeys.get("item_0");
                expect(countLayoutValues(mockState, "positions")).toBe(0);
                expect(mockState.indexByKey.get("item_0")).toBe(0);
                expect(containerIndex).toBeDefined();
                expect(mockCtx.values.get(`containerPosition${containerIndex}`)).toBe(0);
            } finally {
            }
        });

        it("calculates the initial prefix window without data-change work or full item iteration", () => {
            const itemCount = 86000;
            const keyExtractor = mock((_item: { value: number }, index: number) => `item_${index}`);
            mockState.isFirst = true;
            mockState.props.data = Array.from({ length: itemCount }, (_, index) => ({ value: index }));
            mockState.props.estimatedItemSize = 100;
            mockState.props.keyExtractor = keyExtractor;
            mockState.scroll = 0;
            mockState.scrollLength = 300;
            mockState.props.drawDistance = 100;
            mockCtx.values.set("numContainers", 10);
            syncLayoutStoreStructure(mockCtx);

            const prepareMVCPSpy = spyOn(mvcpModule, "prepareMVCP");

            try {
                calculateItemsInView(mockCtx, { initialLayout: true });

                expect(prepareMVCPSpy).not.toHaveBeenCalled();
                expect(countLayoutValues(mockState, "positions")).toBe(0);
                expect(mockState.totalSize).toBe(8600000);
                expect(mockState.startNoBuffer).toBe(0);
                expect(mockState.endNoBuffer).toBe(3);
                expect(mockState.startBuffered).toBe(0);
                expect(mockState.endBuffered).toBe(3);
                expect(mockState.idsInView).toEqual(["item_0", "item_1", "item_2", "item_3"]);
                expect(mockState.containerItemKeys.size).toBe(4);
                expect(mockState.idCache[1000]).toBeUndefined();
                expect(keyExtractor.mock.calls.length).toBeLessThan(50);
            } finally {
                prepareMVCPSpy.mockRestore();
            }
        });

        it("does not run a full position update on first mount with internal position components and listeners", () => {
            const itemCount = 10000;
            const positionUpdates: number[] = [];
            mockState.isFirst = true;
            mockState.props.data = Array.from({ length: itemCount }, (_, index) => ({ value: index }));
            mockState.props.estimatedItemSize = 100;
            mockState.props.positionComponentInternal = () => null;
            mockState.scroll = 0;
            mockState.scrollLength = 300;
            mockState.props.drawDistance = 100;
            mockCtx.positionListeners.set(
                "item_3",
                new Set([
                    (position) => {
                        positionUpdates.push(position);
                    },
                ]),
            );
            mockCtx.values.set("numContainers", 10);
            syncLayoutStoreStructure(mockCtx);

            try {
                calculateItemsInView(mockCtx, { dataChanged: true });

                expect(countLayoutValues(mockState, "positions")).toBe(0);
                expect(mockState.layout?.getOffset(3)).toBe(300);
                expect(mockState.containerItemKeys.has("item_20")).toBe(false);
                expect(positionUpdates).toEqual([300]);
            } finally {
            }
        });

        it("reconciles only the buffered prefix range after an index 0 size change", () => {
            const itemCount = 10000;
            mockState.props.data = Array.from({ length: itemCount }, (_, index) => ({ value: index }));
            mockState.props.estimatedItemSize = 100;
            mockState.scroll = 0;
            mockState.scrollLength = 300;
            mockState.props.drawDistance = 100;
            mockCtx.values.set("numContainers", 10);
            const store = syncLayoutStoreStructure(mockCtx)!;
            setLayoutStoreMeasuredSize(mockCtx, 0, 150);
            mockState.minIndexSizeChanged = 0;

            try {
                calculateItemsInView(mockCtx);

                expect(countLayoutValues(mockState, "positions")).toBe(0);
                expect(store.getOffset(0)).toBe(0);
                expect(store.getOffset(1)).toBe(150);
                expect(mockState.containerItemKeys.has("item_20")).toBe(false);
                expect(store.getOffset(20)).toBe(2050);
            } finally {
            }
        });

        it("does not run a full position update after an index 0 size change when snap indices use the prefix layout store", () => {
            const itemCount = 10000;
            mockState.props.data = Array.from({ length: itemCount }, (_, index) => ({ value: index }));
            mockState.props.estimatedItemSize = 100;
            mockState.props.snapToIndices = [0, 1, 20];
            mockState.scroll = 0;
            mockState.scrollLength = 300;
            mockState.props.drawDistance = 100;
            mockCtx.values.set("numContainers", 10);
            const store = syncLayoutStoreStructure(mockCtx)!;
            setLayoutStoreMeasuredSize(mockCtx, 0, 150);
            mockState.minIndexSizeChanged = 0;

            try {
                calculateItemsInView(mockCtx);

                expect(countLayoutValues(mockState, "positions")).toBe(0);
                expect(mockState.containerItemKeys.has("item_20")).toBe(false);
                expect(store.getOffset(20)).toBe(2050);
                expect(mockCtx.values.get("snapToOffsets")).toEqual([0, 150, 2050]);
            } finally {
            }
        });

        it("keeps layout store offsets after optimized scrolling finishes", () => {
            const itemCount = 50;
            mockState.props.data = Array.from({ length: itemCount }, (_, index) => ({ value: index }));
            mockState.scrollLength = 600;
            mockState.scroll = 0;
            mockState.props.drawDistance = 100;
            mockState.scrollingTo = { animated: true, offset: 400 } as any;

            const now = Date.now();
            mockState.scrollHistory = [
                { scroll: 0, time: now - 16 },
                { scroll: 400, time: now },
            ];

            for (let i = 0; i < itemCount; i++) {
                const id = mockState.props.keyExtractor?.(mockState.props.data[i], i) ?? `item_${i}`;
                mockState.idCache[i] = id;
                mockState.sizesKnown.set(id, 120);
            }

            mockCtx.state = mockState;
            mockState.triggerCalculateItemsInView = (params) => calculateItemsInView(mockCtx, params);

            calculateItemsInView(mockCtx);

            const initialPositions = countLayoutValues(mockState, "positions");

            finishScrollTo(mockCtx);

            expect(countLayoutValues(mockState, "positions")).toBe(initialPositions);
            expect(mockState.layout?.length).toBe(itemCount);
            expect(mockState.layout?.getOffset(49)).toBe(5880);
        });

        it("does not take the cached-range early return while bootstrap scroll is active", () => {
            mockState.props.data = Array.from({ length: 10 }, (_, i) => ({ id: i }));
            mockState.scroll = 0;
            mockState.scrollLength = 200;
            mockState.scrollForNextCalculateItemsInView = {
                bottom: 1000,
                top: -500,
            };
            mockState.initialScroll = {
                ...mockState.initialScroll,
                bootstrap: {
                    mountFrameCount: 0,
                    passCount: 0,
                    scroll: 250,
                },
                kind: "index",
            } as any;

            for (let i = 0; i < 10; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, 50);
            }

            calculateItemsInView(mockCtx);

            expect(mockState.startNoBuffer).toBe(5);
        });
    });

    describe("bootstrap side-effect suppression", () => {
        it("suppresses mvcp, didLayout, viewability, and first-visible updates during bootstrap", () => {
            const prepareMVCPSpy = spyOn(mvcpModule, "prepareMVCP");
            const setDidLayoutSpy = spyOn(setDidLayoutModule, "setDidLayout");
            const updateViewableItemsSpy = spyOn(viewabilityModule, "updateViewableItems");
            const firstVisibleCalls: Array<{ index: number; item: { id: number }; key: string }> = [];

            mockState.props.data = Array.from({ length: 10 }, (_, i) => ({ id: i }));
            mockState.props.onFirstVisibleItemChanged = (info) => {
                firstVisibleCalls.push(info);
            };
            mockState.scrollLength = 200;
            mockState.queuedInitialLayout = false;
            mockState.initialScroll = {
                ...mockState.initialScroll,
                bootstrap: {
                    mountFrameCount: 0,
                    passCount: 0,
                    scroll: 250,
                },
                kind: "index",
            } as any;
            mockState.viewabilityPairs = [{ onViewableItemsChanged: () => {}, viewabilityConfig: {} }];

            for (let i = 0; i < 10; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, 50);
                mockState.sizesKnown.set(id, 50);
            }

            calculateItemsInView(mockCtx, { doMVCP: true });

            expect(prepareMVCPSpy).not.toHaveBeenCalled();
            expect(setDidLayoutSpy).not.toHaveBeenCalled();
            expect(updateViewableItemsSpy).not.toHaveBeenCalled();
            expect(firstVisibleCalls).toEqual([]);
        });
    });

    describe("initial layout readiness", () => {
        it("finishes layout once mounted no-buffer items are measured when there is no active initial scroll", () => {
            const setDidLayoutSpy = spyOn(setDidLayoutModule, "setDidLayout");

            mockState.props.data = Array.from({ length: 4 }, (_, i) => ({ id: i }));
            mockState.scrollLength = 60;
            mockState.queuedInitialLayout = false;

            for (let i = 0; i < 4; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                mockState.containerItemKeys.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, 50);
            }

            mockState.sizesKnown.set("item_0", 50);
            mockState.sizesKnown.set("item_1", 50);

            calculateItemsInView(mockCtx);

            expect(mockState.startNoBuffer).toBe(0);
            expect(mockState.endNoBuffer).toBe(1);
            expect(mockState.startBuffered).toBe(0);
            expect(mockState.endBuffered).toBe(2);
            expect(setDidLayoutSpy).toHaveBeenCalledTimes(1);
        });

        it("does not re-run readiness after container layout is settled", () => {
            const setDidLayoutSpy = spyOn(setDidLayoutModule, "setDidLayout");

            mockState.props.data = Array.from({ length: 4 }, (_, i) => ({ id: i }));
            mockState.scrollLength = 60;
            mockState.didContainersLayout = true;
            mockState.queuedInitialLayout = false;

            for (let i = 0; i < 4; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                mockState.containerItemKeys.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, 50);
                mockState.sizesKnown.set(id, 50);
            }

            calculateItemsInView(mockCtx);

            expect(mockState.startNoBuffer).toBe(0);
            expect(mockState.endNoBuffer).toBe(1);
            expect(setDidLayoutSpy).not.toHaveBeenCalled();
        });

        it("recovers layout readiness automatically after a fresh dataset layout reset", () => {
            const setDidLayoutSpy = spyOn(setDidLayoutModule, "setDidLayout");

            mockCtx.values.set("readyToRender", true);
            mockState.props.data = Array.from({ length: 4 }, (_, i) => ({ id: i }));
            mockState.scrollLength = 60;
            mockState.didContainersLayout = true;
            mockState.didFinishInitialScroll = true;
            mockState.queuedInitialLayout = true;

            for (let i = 0; i < 4; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                mockState.containerItemKeys.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, 50);
                mockState.sizesKnown.set(id, 50);
            }

            resetInitialRenderState(mockCtx, { resetLayout: true });

            expect(mockState.didContainersLayout).toBe(false);
            expect(mockState.queuedInitialLayout).toBe(false);
            expect(mockCtx.values.get("readyToRender")).toBe(false);

            calculateItemsInView(mockCtx);

            expect(setDidLayoutSpy).toHaveBeenCalledTimes(1);
            expect(mockState.didContainersLayout).toBe(true);
            expect(mockState.queuedInitialLayout).toBe(true);
            expect(mockCtx.values.get("readyToRender")).toBe(true);
        });

        it("still waits for mounted buffered items while initial scroll is active", () => {
            const setDidLayoutSpy = spyOn(setDidLayoutModule, "setDidLayout");

            mockState.props.data = Array.from({ length: 4 }, (_, i) => ({ id: i }));
            mockState.scrollLength = 60;
            mockState.initialScroll = {
                index: 0,
                viewOffset: 0,
                viewPosition: 0,
            } as any;
            mockState.queuedInitialLayout = false;

            for (let i = 0; i < 4; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                mockState.containerItemKeys.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, 50);
            }

            mockState.sizesKnown.set("item_0", 50);
            mockState.sizesKnown.set("item_1", 50);

            calculateItemsInView(mockCtx);

            expect(mockState.startNoBuffer).toBe(0);
            expect(mockState.endNoBuffer).toBe(1);
            expect(mockState.startBuffered).toBe(0);
            expect(mockState.endBuffered).toBe(2);
            expect(setDidLayoutSpy).not.toHaveBeenCalled();
        });
    });

    describe("sticky recycling", () => {
        it("reclassifies a pinned slot when the header indices change without a data change", () => {
            setupFixedSizeItems(60, 100);
            mockState.props.alwaysRenderIndicesSet = new Set([0]);
            mockState.props.stickyHeaderIndicesArr = [0];
            mockState.props.stickyHeaderIndicesSet = new Set([0]);
            calculateItemsInView(mockCtx);
            const slot = mockState.containerItemKeys.get("item_0")!;
            expect(mockState.stickyContainerPool.has(slot)).toBe(true);

            mockState.props.stickyHeaderIndicesArr = [1];
            mockState.props.stickyHeaderIndicesSet = new Set([1]);
            mockState.scroll = 3000;
            calculateItemsInView(mockCtx);
            expect(mockState.containerItemKeys.get("item_0")).toBe(slot);
            expect(mockState.stickyContainerPool.has(slot)).toBe(false);
            expect(mockState.stickyContainerPool.has(mockState.containerItemKeys.get("item_1")!)).toBe(true);
        });

        it("keeps current and adjacent sticky containers while recycling distant sticky containers", () => {
            setupFixedSizeItems(20, 100);
            mockCtx.values.set("numContainers", 4);
            mockState.props.drawDistance = 0;
            mockState.props.stickyHeaderIndicesArr = [0, 5, 10, 15];
            mockState.props.stickyHeaderIndicesSet = new Set<number>([0, 5, 10, 15]);
            mockState.scroll = 1200;
            mockState.scrollLength = 200;
            mockState.stickyContainerPool = new Set([0, 1, 2, 3]);

            for (const [containerIndex, itemIndex] of [
                [0, 0],
                [1, 5],
                [2, 10],
                [3, 15],
            ]) {
                const id = `item_${itemIndex}`;
                mockState.containerItemKeys.set(id, containerIndex);
                mockCtx.values.set(`containerItemKey${containerIndex}`, id);
                mockCtx.values.set(slotSignal.data(containerIndex), mockState.props.data[itemIndex]);
            }

            calculateItemsInView(mockCtx);

            expect(mockCtx.values.get("containerItemKey0")).toBeUndefined();
            expect(mockState.containerItemKeys.has("item_0")).toBe(false);
            expect(mockState.stickyContainerPool.has(1)).toBe(true);
            expect(mockState.stickyContainerPool.has(2)).toBe(true);
            expect(mockState.stickyContainerPool.has(3)).toBe(true);
            expect(mockState.containerItemKeys.get("item_5")).toBe(1);
            expect(mockState.containerItemKeys.get("item_10")).toBe(2);
            expect(mockState.containerItemKeys.get("item_15")).toBe(3);
        });
    });

    describe("always render", () => {
        const setupList = (count = 50, size = 20) => {
            mockState.props.data = Array.from({ length: count }, (_, i) => ({ id: i }));
            mockState.props.drawDistance = 0;
            mockState.scrollLength = 100;
            mockCtx.values.set("numContainers", 12);
            mockCtx.values.set("totalSize", count * size);

            mockState.idCache.length = 0;
            mockState.indexByKey.clear();
            clearLayoutValues(mockState, "positions");
            mockState.sizes.clear();

            for (let i = 0; i < count; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * size);
                mockState.sizes.set(id, size);
            }
        };

        it("keeps top and bottom ranges mounted across scroll", () => {
            setupList(60, 10);
            const alwaysRender = { bottom: 2, top: 2 };
            const indices = getAlwaysRenderIndices(alwaysRender, mockState.indexedData);
            mockState.props.alwaysRenderIndicesSet = new Set(indices);

            mockState.scroll = 0;
            calculateItemsInView(mockCtx);

            expect(mockState.containerItemKeys.has("item_58")).toBe(true);
            expect(mockState.containerItemKeys.has("item_59")).toBe(true);

            mockState.scroll = 500;
            calculateItemsInView(mockCtx);

            expect(mockState.containerItemKeys.has("item_0")).toBe(true);
            expect(mockState.containerItemKeys.has("item_1")).toBe(true);
        });

        it("renders configured indices and keys while ignoring out-of-range values", () => {
            setupList(40, 15);
            const alwaysRender = {
                indices: [5, 12, 39, 999],
                keys: ["item_7", "missing_key"],
            };
            const indices = getAlwaysRenderIndices(alwaysRender, mockState.indexedData);
            mockState.props.alwaysRenderIndicesSet = new Set(indices);

            mockState.scroll = 0;
            calculateItemsInView(mockCtx);

            expect(mockState.containerItemKeys.has("item_5")).toBe(true);
            expect(mockState.containerItemKeys.has("item_12")).toBe(true);
            expect(mockState.containerItemKeys.has("item_39")).toBe(true);
            expect(mockState.containerItemKeys.has("item_7")).toBe(true);
            expect(mockState.containerItemKeys.has("item_999")).toBe(false);
            expect(mockState.containerItemKeys.has("missing_key")).toBe(false);
        });

        it("keeps the anchored end space tail mounted through alwaysRender indices", () => {
            setupList(60, 10);
            mockState.props.anchoredEndSpace = { anchorIndex: 58 };
            const indices = getAlwaysRenderIndices(
                undefined,
                mockState.indexedData,
                mockState.props.anchoredEndSpace.anchorIndex,
            );
            mockState.props.alwaysRenderIndicesSet = new Set(indices);

            mockState.scroll = 0;
            calculateItemsInView(mockCtx);

            expect(mockState.containerItemKeys.has("item_58")).toBe(true);
            expect(mockState.containerItemKeys.has("item_59")).toBe(true);
        });

        it("mounts internal pinned ranges outside the buffered viewport", () => {
            setupList(60, 10);
            mockState.scrollTargetPinnedRange = { end: 32, start: 30 };

            mockState.scroll = 0;
            calculateItemsInView(mockCtx);

            expect(mockState.containerItemKeys.has("item_30")).toBe(true);
            expect(mockState.containerItemKeys.has("item_31")).toBe(true);
            expect(mockState.containerItemKeys.has("item_32")).toBe(true);
        });

        it("mounts pinned index 0 when using default numeric keys", () => {
            mockState.props.data = Array.from({ length: 60 }, (_, i) => ({ id: i }));
            mockState.props.drawDistance = 0;
            mockState.props.keyExtractor = undefined;
            mockState.scrollLength = 100;
            mockCtx.values.set("numContainers", 12);
            mockCtx.values.set("totalSize", 600);

            mockState.idCache.length = 0;
            mockState.indexByKey.clear();
            clearLayoutValues(mockState, "positions");
            mockState.sizes.clear();

            for (let i = 0; i < 60; i++) {
                setLayoutValue(mockState, "positions", i, i * 10);
                mockState.sizes.set(i as any, 10);
            }

            mockState.scroll = 300;
            mockState.scrollTargetPinnedRange = { end: 0, start: 0 };

            calculateItemsInView(mockCtx);

            expect(mockState.containerItemKeys.has(0 as any)).toBe(true);
        });

        it("keeps internal pinned containers protected while visible containers recycle", () => {
            setupList(60, 10);
            mockCtx.values.set("numContainers", 11);
            mockCtx.values.set("numContainersPooled", 14);
            mockState.scrollTargetPinnedRange = { end: 32, start: 30 };

            mockState.scroll = 0;
            calculateItemsInView(mockCtx);

            const pinnedContainerKeys = ["item_30", "item_31", "item_32"] as const;
            const pinnedContainers = pinnedContainerKeys.map((key) => mockState.containerItemKeys.get(key));

            expect(pinnedContainers.every((containerIndex) => containerIndex !== undefined)).toBe(true);
            expect(mockState.stickyContainerPool.size).toBe(0);

            mockState.scroll = 500;
            calculateItemsInView(mockCtx);

            for (const [index, key] of pinnedContainerKeys.entries()) {
                const containerIndex = pinnedContainers[index];
                expect(mockState.containerItemKeys.get(key)).toBe(containerIndex);
                expect(mockCtx.values.get(`containerItemKey${containerIndex}`)).toBe(key);
            }
            expect(mockState.containerItemKeys.has("item_50")).toBe(true);

            mockState.scrollTargetPinnedRange = undefined;
        });
    });

    describe("edge cases and error handling", () => {
        it("should handle scroll clamping when exceeding total size", () => {
            mockCtx.values.set("totalSize", 500);
            mockState.scrollLength = 300;
            mockState.scroll = 400; // Would exceed totalSize
            mockState.props.data = [1, 2, 3];

            for (let i = 0; i < 3; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, 50);
            }

            calculateItemsInView(mockCtx);

            // Should complete without errors even with clamped scroll
            expect(mockState.idsInView).toBeDefined();
        });

        it("should handle negative scroll positions", () => {
            mockState.scroll = -50;
            mockState.props.data = Array.from({ length: 5 }, (_, i) => ({ id: i }));

            for (let i = 0; i < 5; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, 50);
            }

            calculateItemsInView(mockCtx);

            expect(mockState.idsInView).toBeDefined();
            if (mockState.startNoBuffer !== null) {
                expect(mockState.startNoBuffer).toBeGreaterThanOrEqual(0);
            }
        });

        it("should handle missing position data gracefully", () => {
            mockState.props.data = Array.from({ length: 5 }, (_, i) => ({ id: i }));

            // Setup only some items with positions
            for (let i = 0; i < 3; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                // Missing sizes for some items
            }

            calculateItemsInView(mockCtx);

            expect(mockState.idsInView).toBeDefined();
        });

        it("should handle large datasets efficiently", () => {
            const largeDataset = Array.from({ length: 10000 }, (_, i) => ({ id: i }));
            mockState.props.data = largeDataset;
            mockState.scroll = 5000; // Scroll to middle

            // Setup a subset of positions (simulating partial loading)
            for (let i = 4900; i < 5100; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, 50);
            }

            const duration = measureSteadyStateDuration(() => calculateItemsInView(mockCtx));

            expect(duration).toBeLessThan(150); // Keep this resilient under combined-suite load
            expect(mockState.idsInView).toBeDefined();
        });

        it("should handle zero-sized items", () => {
            mockState.props.data = Array.from({ length: 5 }, (_, i) => ({ id: i }));

            for (let i = 0; i < 5; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, i === 2 ? 0 : 50); // One zero-sized item
            }

            calculateItemsInView(mockCtx);

            expect(mockState.idsInView).toBeDefined();
            expect(mockState.idsInView).toBeInstanceOf(Array);
        });

        it("should handle items with extreme positions", () => {
            mockState.props.data = Array.from({ length: 3 }, (_, i) => ({ id: i }));

            mockState.idCache[0] = "item_0";
            mockState.indexByKey.set("item_0", 0);
            setLayoutValue(mockState, "positions", "item_0", -1000000); // Extreme negative position
            mockState.sizes.set("item_0", 50);

            mockState.idCache[1] = "item_1";
            mockState.indexByKey.set("item_1", 1);
            setLayoutValue(mockState, "positions", "item_1", 100);
            mockState.sizes.set("item_1", 50);

            mockState.idCache[2] = "item_2";
            mockState.indexByKey.set("item_2", 2);
            setLayoutValue(mockState, "positions", "item_2", Number.MAX_SAFE_INTEGER); // Extreme positive
            mockState.sizes.set("item_2", 50);

            calculateItemsInView(mockCtx);

            // Should handle extreme positions without crashing
            expect(mockState.idsInView).toBeDefined();
        });
    });

    describe("sticky header callbacks", () => {
        const setupStickyScenario = () => {
            mockState.props.data = [
                { id: "item0", label: "A" },
                { id: "item1", label: "B" },
                { id: "item2", label: "C" },
            ];
            mockState.props.stickyHeaderIndicesArr = [0, 1];
            mockState.props.stickyHeaderIndicesSet = new Set([0, 1]);

            mockState.idCache.length = 0;
            mockState.indexByKey.clear();
            clearLayoutValues(mockState, "positions");
            mockState.sizes.clear();

            for (let i = 0; i < mockState.props.data.length; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 100);
                mockState.sizes.set(id, 100);
            }
        };

        it("should call onStickyHeaderChange when the active sticky index changes", () => {
            const onStickyHeaderChange = mock();
            setupStickyScenario();
            mockState.props.onStickyHeaderChange = onStickyHeaderChange;
            mockState.scrollLength = 150;
            mockCtx.values.set("activeStickyIndex", 0);
            mockState.scroll = 150; // Should activate sticky index 1

            calculateItemsInView(mockCtx);

            expect(onStickyHeaderChange).toHaveBeenCalledTimes(1);
            expect(onStickyHeaderChange).toHaveBeenCalledWith({
                index: 1,
                item: mockState.props.data[1],
            });
        });

        it("should call onStickyHeaderChange when the active sticky index changes inside the cached scroll range", () => {
            const onStickyHeaderChange = mock();
            setupStickyScenario();
            mockState.props.onStickyHeaderChange = onStickyHeaderChange;
            mockState.props.drawDistance = 50;
            mockState.scrollLength = 150;
            mockState.totalSize = 300;
            mockState.scrollForNextCalculateItemsInView = {
                bottom: 2000,
                top: -1000,
            };
            mockState.startBuffered = 0;
            mockState.endBuffered = 2;
            mockState.idsInView = ["cached"];
            mockCtx.values.set("activeStickyIndex", 0);
            mockState.scroll = 150; // Should activate sticky index 1

            calculateItemsInView(mockCtx);

            expect(onStickyHeaderChange).toHaveBeenCalledTimes(1);
            expect(onStickyHeaderChange).toHaveBeenCalledWith({
                index: 1,
                item: mockState.props.data[1],
            });
            expect(mockState.idsInView).toEqual(["item_2"]);
        });

        it("should not call onStickyHeaderChange when the sticky index remains the same", () => {
            const onStickyHeaderChange = mock();
            setupStickyScenario();
            mockState.props.onStickyHeaderChange = onStickyHeaderChange;
            mockCtx.values.set("activeStickyIndex", 0);
            mockState.scroll = 10; // Keeps sticky index at 0

            calculateItemsInView(mockCtx);

            expect(onStickyHeaderChange).not.toHaveBeenCalled();
        });

        it("finds the active sticky header among many configured sticky indices", () => {
            const onStickyHeaderChange = mock();
            setupFixedSizeItems(200, 20);

            const stickyHeaderIndices = Array.from({ length: 100 }, (_, index) => index * 2);
            mockState.props.stickyHeaderIndicesArr = stickyHeaderIndices;
            mockState.props.stickyHeaderIndicesSet = new Set(stickyHeaderIndices);
            mockState.props.onStickyHeaderChange = onStickyHeaderChange;
            mockCtx.values.set("activeStickyIndex", 148);
            mockState.scroll = 3010;

            calculateItemsInView(mockCtx);

            expect(onStickyHeaderChange).toHaveBeenCalledTimes(1);
            expect(onStickyHeaderChange).toHaveBeenCalledWith({
                index: 150,
                item: mockState.props.data[150],
            });
            expect(mockCtx.values.get("activeStickyIndex")).toBe(150);
        });

        it("uses recomputed positions when a data change shifts sticky header indices", () => {
            const onStickyHeaderChange = mock();
            mockState.props.data = [
                { id: "section-a:header" },
                { id: "section-a:item" },
                { id: "section-b:header" },
                { id: "section-b:item" },
            ];
            mockState.props.drawDistance = 0;
            mockState.props.estimatedItemSize = 50;
            mockState.props.keyExtractor = (item: { id: string }) => item.id;
            mockState.props.onStickyHeaderChange = onStickyHeaderChange;
            mockState.props.stickyHeaderIndicesArr = [0, 2];
            mockState.props.stickyHeaderIndicesSet = new Set([0, 2]);
            mockState.scroll = 120;
            mockState.scrollLength = 100;
            mockCtx.values.set("activeStickyIndex", 0);
            mockCtx.values.set("numContainers", 4);
            mockCtx.values.set("totalSize", 200);
            mockState.totalSize = 200;

            calculateItemsInView(mockCtx, { dataChanged: true });

            expect(mockCtx.values.get("activeStickyIndex")).toBe(2);
            expect(onStickyHeaderChange).toHaveBeenCalledWith({
                index: 2,
                item: mockState.props.data[2],
            });
        });
    });

    describe("measured sparse geometry", () => {
        it("recomputes the complete affected suffix when a size changes during scrolling", () => {
            setupFixedSizeItems(100, 50);
            mockState.props.getFixedItemSize = undefined;
            mockState.sizes.set("item_10", 1000);
            mockState.sizesKnown.set("item_10", 1000);
            mockState.layout = undefined;
            syncLayoutStoreStructure(mockCtx);
            mockState.layout!.setMeasuredSize(10, 1000);

            calculateItemsInView(mockCtx, { scrollVelocity: 2 });

            expect(mockState.layout!.getOffset(10)).toBe(500);
            expect(mockState.layout!.getOffset(11)).toBe(1500);
            expect(mockState.layout!.getOffset(99)).toBe(5900);
            for (let index = 1; index < mockState.props.data.length; index++) {
                const previousKey = mockState.idCache[index - 1];
                const previousEnd = mockState.layout!.getOffset(index - 1) + mockState.sizes.get(previousKey)!;
                expect(mockState.layout!.getOffset(index)).toBe(previousEnd);
            }
        });
    });

    describe("firstFullyOnScreenIndex calculation", () => {
        it("should identify first fully visible item correctly", () => {
            mockState.props.data = Array.from({ length: 10 }, (_, i) => ({ id: i }));
            mockState.scroll = 75; // Partially shows first item, fully shows second

            for (let i = 0; i < 10; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50); // Items at 0, 50, 100, 150...
                mockState.sizes.set(id, 50);
            }

            calculateItemsInView(mockCtx);

            // First fully visible item should be at or after scroll position
            if (mockState.firstFullyOnScreenIndex !== undefined) {
                expect(mockState.firstFullyOnScreenIndex).toBeGreaterThanOrEqual(1);
            }
        });
    });

    describe("performance benchmarks", () => {
        it("should handle memory pressure with huge datasets", () => {
            // Simulate memory pressure scenario
            const hugeDataset = Array.from({ length: 100000 }, (_, i) => ({ id: i }));
            mockState.props.data = hugeDataset;
            mockState.scroll = 50000; // Middle of huge dataset

            // Only setup positions for visible range to simulate streaming
            for (let i = 49950; i < 50050; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, 50);
            }

            const duration = measureSteadyStateDuration(() => calculateItemsInView(mockCtx));

            expect(duration).toBeLessThan(300); // Keep this as a local smoke budget, not a load-sensitive benchmark
            expect(mockState.idsInView).toBeDefined();
        });

        it("should handle rapid state changes efficiently", () => {
            mockState.props.data = Array.from({ length: 10 }, (_, i) => ({ id: i }));

            // Setup normal state first
            for (let i = 0; i < 10; i++) {
                const id = `item_${i}`;
                mockState.idCache[i] = id;
                mockState.indexByKey.set(id, i);
                setLayoutValue(mockState, "positions", id, i * 50);
                mockState.sizes.set(id, 50);
            }

            // Run multiple calculations in quick succession
            const results = [];
            for (let i = 0; i < 5; i++) {
                mockState.scroll = i * 50; // Change scroll between calculations
                calculateItemsInView(mockCtx);
                results.push(mockState.idsInView);
            }

            // All calculations should complete without errors
            expect(results.length).toBe(5);
            expect(results.every((ids) => Array.isArray(ids))).toBe(true);
        });
    });
});
