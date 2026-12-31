import { maybeUpdateAnchoredEndSpace } from "@/core/updateAnchoredEndSpace";
import { describe, expect, it } from "bun:test";

function createTestContext({
    anchorIndex,
    anchorMaxSize,
    anchorSize,
    dataLength,
    scrollAxisGap,
    scrollLength,
}: {
    anchorIndex: number;
    anchorMaxSize?: number;
    anchorSize: number;
    dataLength: number;
    scrollAxisGap: number;
    scrollLength: number;
}) {
    const data = Array.from({ length: dataLength }, (_, i) => ({ id: `item-${i}` }));
    const sizesKnown = new Map<string, number>();
    sizesKnown.set(`item-${anchorIndex}`, anchorSize);
    for (let i = anchorIndex + 1; i < dataLength; i++) {
        sizesKnown.set(`item-${i}`, 60 + scrollAxisGap);
    }
    const state: any = {
        idCache: data.map((d) => d.id),
        indexedData: {
            array: data,
            getItem: (i: number) => data[i],
            getKey: (i: number) => data[i]?.id,
            getLength: () => data.length,
        },
        props: {
            anchoredEndSpace: { anchorIndex, anchorMaxSize },
            data,
            horizontal: false,
            keyExtractor: (item: any) => item.id,
            stylePaddingBottom: 0,
            stylePaddingTop: 0,
        },
        scheduledWork: { cancel: () => {}, frame: () => {}, has: () => false, microtask: () => {}, timeout: () => {} },
        scroll: 0,
        scrollAdjustHandler: { commitPendingAdjust: () => {}, getAdjust: () => 0, setAdjust: () => {} },
        scrollHistory: [],
        scrollLength,
        sizesKnown,
    };
    return {
        listeners: new Map(),
        scrollAxisGap,
        state,
        values: new Map<any, any>([["footerSize", 0]]),
    } as any;
}

describe("maybeUpdateAnchoredEndSpace with scrollAxisGap and anchorMaxSize", () => {
    it("does not double-subtract scrollAxisGap when the anchor is the last row and capped by anchorMaxSize", () => {
        // Last row is 104px + 16px trailing gap = 120px, capped at anchorMaxSize = 40px.
        // Expected space in a 300px viewport: 300 - 40 = 260 (not 300 - (40 - 16) = 276).
        const ctx = createTestContext({
            anchorIndex: 0,
            anchorMaxSize: 40,
            anchorSize: 120,
            dataLength: 1,
            scrollAxisGap: 16,
            scrollLength: 300,
        });

        expect(maybeUpdateAnchoredEndSpace(ctx)).toBe(260);
    });

    it("still removes the trailing scrollAxisGap when the anchor is the last row without anchorMaxSize", () => {
        // Last row is 104px + 16px trailing gap = 120px.
        // Expected space in a 300px viewport: 300 - 104 = 196.
        const ctx = createTestContext({
            anchorIndex: 0,
            anchorSize: 120,
            dataLength: 1,
            scrollAxisGap: 16,
            scrollLength: 300,
        });

        expect(maybeUpdateAnchoredEndSpace(ctx)).toBe(196);
    });

    it("still removes the trailing scrollAxisGap when rows follow the anchor", () => {
        // Anchor is capped at 40px, followed by one row (60px + 16px trailing gap = 76px).
        // Total below anchor after removing trailing gap: 40 + 76 - 16 = 100.
        // Expected space in a 300px viewport: 300 - 100 = 200.
        const ctx = createTestContext({
            anchorIndex: 0,
            anchorMaxSize: 40,
            anchorSize: 120,
            dataLength: 2,
            scrollAxisGap: 16,
            scrollLength: 300,
        });

        expect(maybeUpdateAnchoredEndSpace(ctx)).toBe(200);
    });
});
