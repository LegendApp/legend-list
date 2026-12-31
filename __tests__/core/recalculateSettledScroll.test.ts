import { describe, expect, it, mock } from "bun:test";
import { recalculateSettledScroll } from "@/core/recalculateSettledScroll";

function createTestContext(props: { data?: any[]; dataSource?: any }) {
    const triggerCalculateItemsInView = mock(() => {});
    const state: any = {
        indexedData: {
            array: props.data,
            getLength: () => props.data?.length ?? props.dataSource?.getLength() ?? 0,
        },
        props: {
            onEndReachedThreshold: 0.2,
            onStartReachedThreshold: 0.2,
            ...props,
        },
        scroll: 0,
        scrollLength: 500,
        triggerCalculateItemsInView,
    };
    return {
        ctx: { listeners: new Map(), state, values: new Map() } as any,
        triggerCalculateItemsInView,
    };
}

describe("recalculateSettledScroll", () => {
    it("recalculates visible items when settled in dataSource mode without props.data", () => {
        const dataSource = {
            getItem: (i: number) => ({ id: `${i}` }),
            getKey: (i: number) => `${i}`,
            getLength: () => 10,
            getRevision: () => 1,
            subscribe: () => () => {},
        };
        const { ctx, triggerCalculateItemsInView } = createTestContext({ dataSource });

        recalculateSettledScroll(ctx);

        expect(triggerCalculateItemsInView).toHaveBeenCalledWith({ forceFullItemPositions: true });
    });

    it("recalculates visible items when settled in array data mode", () => {
        const { ctx, triggerCalculateItemsInView } = createTestContext({ data: [{ id: "0" }] });

        recalculateSettledScroll(ctx);

        expect(triggerCalculateItemsInView).toHaveBeenCalledWith({ forceFullItemPositions: true });
    });

    it("does not recalculate when neither data nor dataSource is present", () => {
        const { ctx, triggerCalculateItemsInView } = createTestContext({});

        recalculateSettledScroll(ctx);

        expect(triggerCalculateItemsInView).not.toHaveBeenCalled();
    });
});
