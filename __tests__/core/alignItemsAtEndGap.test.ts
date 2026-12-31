import { getAlignItemsAtEndPadding, updateContentMetricsState } from "@/core/updateContentMetricsState";
import { getContentSize } from "@/state/getContentSize";
import { peek$ } from "@/state/state";
import { describe, expect, it } from "bun:test";

function createTestContext(overrides: {
    dataLength: number;
    headerSize?: number;
    footerSize?: number;
    scrollAxisGap: number;
    scrollLength: number;
    stylePaddingBottom?: number;
    stylePaddingTop?: number;
    totalSize: number;
}) {
    const data = Array.from({ length: overrides.dataLength }, (_, i) => ({ id: `${i}` }));
    const values = new Map<any, any>([
        ["headerSize", overrides.headerSize ?? 0],
        ["footerSize", overrides.footerSize ?? 0],
        ["totalSize", overrides.totalSize],
        ["alignItemsAtEndPadding", 0],
        ["stylePaddingTop", overrides.stylePaddingTop ?? 0],
        ["stylePaddingBottom", overrides.stylePaddingBottom ?? 0],
    ]);
    const state: any = {
        didContainersLayout: true,
        indexedData: { array: data, getLength: () => data.length },
        props: {
            alignItemsAtEndPaddingEnabled: true,
            data,
            horizontal: false,
            stylePaddingBottom: overrides.stylePaddingBottom ?? 0,
            stylePaddingTop: overrides.stylePaddingTop ?? 0,
        },
        scheduledWork: { microtask: () => {} },
        scrollLength: overrides.scrollLength,
        totalSize: overrides.totalSize,
    };
    return {
        listeners: new Map(),
        scrollAxisGap: overrides.scrollAxisGap,
        state,
        values,
    } as any;
}

describe("getAlignItemsAtEndPadding with scrollAxisGap", () => {
    it("excludes the trailing scrollAxisGap so content aligns flush with the bottom", () => {
        // Two 100px items with a 16px row gap: totalSize includes the trailing 16px gap (232px),
        // while Containers cancels it with marginBottom: -16 (rendered layout size = 216px).
        const ctx = createTestContext({
            dataLength: 2,
            scrollAxisGap: 16,
            scrollLength: 500,
            totalSize: 232,
        });

        expect(getAlignItemsAtEndPadding(ctx)).toBe(284);

        updateContentMetricsState(ctx);
        expect(peek$(ctx, "alignItemsAtEndPadding")).toBe(284);
        // Total rendered content size should match the viewport height exactly.
        expect(getContentSize(ctx)).toBe(500);
    });

    it("does not subtract scrollAxisGap when data is empty", () => {
        const ctx = createTestContext({
            dataLength: 0,
            scrollAxisGap: 16,
            scrollLength: 500,
            totalSize: 0,
        });

        expect(getAlignItemsAtEndPadding(ctx)).toBe(0);
    });

    it("clamps layoutSize at 0 when totalSize is smaller than scrollAxisGap", () => {
        const ctx = createTestContext({
            dataLength: 1,
            scrollAxisGap: 16,
            scrollLength: 500,
            totalSize: 10,
        });

        expect(getAlignItemsAtEndPadding(ctx)).toBe(500);
    });
});
