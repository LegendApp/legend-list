import { Signal } from "@/state/Signal";
import { afterEach, describe, expect, it } from "bun:test";
import "../setup";

import { startBootstrapInitialScrollOnMount } from "../../src/core/bootstrapInitialScroll";
import { calculateItemsInView } from "../../src/core/calculateItemsInView";
import {
    reconcileLayoutStoreDataChange,
    syncLayoutStoreState,
    syncLayoutStoreStructure,
} from "../../src/core/layoutStoreLifecycle";
import { updateItemSizesBatch } from "../../src/core/updateItemSizes";
import { Platform } from "../../src/platform/Platform";
import { createMockContext } from "../__mocks__/createMockContext";

const keys = Array.from({ length: 100 }, (_, i) => `k${i}`);
const data = keys.map((id) => ({ id }));
const measure = (itemKey: string) => ({ itemKey, size: { height: 75, width: 100 } });

describe("bootstrap initial scroll across the initial estimate flush", () => {
    const prevPlatform = Platform.OS;
    afterEach(() => {
        Platform.OS = prevPlatform;
    });

    it("renders the moved end and waits a pass before dispatching it", () => {
        Platform.OS = "web";
        const ctx = createMockContext(
            {
                [Signal.numColumns]: 1,
                numContainers: 4,
                numContainersPooled: 4,
                readyToRender: false,
                [Signal.stylePaddingTop]: 0,
            },
            {
                didContainersLayout: false,
                didFinishInitialScroll: false,
                idCache: [...keys],
                indexByKey: new Map(keys.map((key, i) => [key, i])),
                initialScroll: { index: 99, kind: "end", viewOffset: 0, viewPosition: 1 },
                props: {
                    data,
                    drawDistance: 0,
                    estimatedItemSize: 50,
                    keyExtractor: (item: { id: string }) => item.id,
                },
                scrollLength: 100,
            },
        );
        let observed = 0;
        let physicalMax = 4900;
        const requests: number[] = [];
        ctx.state.refScroller.current = {
            getCurrentScrollOffset: () => observed,
            getMaxScrollOffset: () => physicalMax,
            getScrollableNode: () => ({}),
            scrollTo: ({ y = 0 }) => {
                requests.push(y);
                observed = Math.min(y, physicalMax);
            },
        } as any;
        try {
            syncLayoutStoreStructure(ctx);
            syncLayoutStoreState(ctx);
            startBootstrapInitialScrollOnMount(ctx);
            calculateItemsInView(ctx);
            expect([ctx.state.startBuffered, ctx.state.endBuffered]).toEqual([98, 99]);

            // The flush relearns 75 for every row, moving the end from 4900 to 7400.
            updateItemSizesBatch(ctx, keys.slice(98).map(measure));
            expect(ctx.state.totalSize).toBe(7500);
            expect([ctx.state.startBuffered, ctx.state.endBuffered]).toEqual([98, 99]);
            expect(requests).toEqual([]);
            expect(ctx.state.initialScroll?.bootstrap?.scroll).toBe(7400);

            physicalMax = 7400;
            calculateItemsInView(ctx);
            expect(requests).toEqual([7400]);
            expect(observed).toBe(7400);
        } finally {
            ctx.state.scheduledWork.dispose();
        }
    });

    it("does not resolve fixed sizes against stale keys during pending data reconciliation", () => {
        Platform.OS = "web";
        const prev = data.map((item) => ({ ...item, fixed: undefined as number | undefined }));
        const next = [...prev];
        next[2] = { fixed: 125, id: "new-key" };
        next[10] = prev[2];
        const ctx = createMockContext(
            { readyToRender: false, [Signal.stylePaddingTop]: 0 },
            {
                dataChangeEpoch: 1,
                didContainersLayout: false,
                didDataChange: true,
                didFinishInitialScroll: false,
                endNoBuffer: 99,
                idCache: [...keys],
                indexByKey: new Map(keys.map((key, i) => [key, i])),
                initialScroll: {
                    bootstrap: { mountFrameCount: 0, passCount: 1, scroll: 4900, seedContentOffset: 0 },
                    index: 99,
                    kind: "end",
                    viewOffset: 0,
                    viewPosition: 1,
                },
                isFirst: false,
                layoutDataChangeEpoch: 0,
                previousData: prev,
                props: {
                    data: next,
                    estimatedItemSize: 50,
                    getFixedItemSize: (item: (typeof prev)[number]) => item.fixed,
                    hasReliableKeyExtractor: true,
                    keyExtractor: (item: (typeof prev)[number]) => item.id,
                },
                scrollLength: 100,
                startNoBuffer: 98,
            },
        );
        try {
            syncLayoutStoreStructure(ctx);
            syncLayoutStoreState(ctx);
            updateItemSizesBatch(ctx, keys.slice(98).map(measure));
            expect(ctx.state.layout!.didFlushInitialEstimate).toBe(true);
            expect(ctx.state.sizesKnown.get("k2")).toBeUndefined();
            expect(reconcileLayoutStoreDataChange(ctx)).toBe(true);
            expect(ctx.state.indexByKey.get("k2")).toBe(10);
            expect(ctx.state.layout!.getSize(10)).toBe(75);
        } finally {
            ctx.state.scheduledWork.dispose();
        }
    });
});
