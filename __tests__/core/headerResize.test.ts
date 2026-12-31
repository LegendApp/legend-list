import { describe, expect, it, mock } from "bun:test";
import { calculateItemsInView } from "../../src/core/calculateItemsInView";
import { setHeaderSize } from "../../src/core/updateContentMetrics";
import { createMockContext } from "../__mocks__/createMockContext";
import { setLayoutValue } from "../helpers/layoutStore";

function createHeaderResizeFixture(count: number, itemSize: number, viewportSize: number) {
    const data = Array.from({ length: count }, (_, i) => ({ id: i }));
    const ctx = createMockContext(
        {
            footerSize: 0,
            headerSize: 0,
            numContainers: count,
            totalSize: count * itemSize,
        },
        {
            didContainersLayout: true,
            didMeasureHeader: true,
            lastLayout: { height: viewportSize, width: 375, x: 0, y: 0 },
            props: {
                data,
                drawDistance: 0,
                estimatedItemSize: itemSize,
                getFixedItemSize: () => itemSize,
                keyExtractor: (item: { id: number }) => `item_${item.id}`,
                scrollBuffer: 0,
            },
            scroll: 0,
            scrollLength: viewportSize,
            totalSize: count * itemSize,
        },
    );

    const { state } = ctx;
    for (let i = 0; i < count; i++) {
        const id = `item_${i}`;
        state.idCache[i] = id;
        state.indexByKey.set(id, i);
        setLayoutValue(state, "positions", id, i * itemSize);
        state.sizes.set(id, itemSize);
        state.sizesKnown.set(id, itemSize);
    }

    state.triggerCalculateItemsInView = mock((params?: Parameters<typeof calculateItemsInView>[1]) =>
        calculateItemsInView(ctx, params),
    );

    const getRenderedKeys = () => {
        const keys: string[] = [];
        const numContainers = (ctx.values.get("numContainers") as number) || 0;
        for (let i = 0; i < numContainers; i++) {
            const key = ctx.values.get(`containerItemKey${i}`) as string | undefined;
            if (key !== undefined) keys.push(key);
        }
        return keys;
    };

    return { ctx, state, getRenderedKeys };
}

describe("setHeaderSize viewport recalculation", () => {
    it("recalculates and renders rows uncovered when the header shrinks", () => {
        const { ctx, state, getRenderedKeys } = createHeaderResizeFixture(20, 100, 1000);
        ctx.values.set("headerSize", 800);

        calculateItemsInView(ctx);
        expect(getRenderedKeys()).toEqual(["item_0", "item_1", "item_2"]);

        setHeaderSize(ctx, 100);

        expect(state.triggerCalculateItemsInView).toHaveBeenCalledTimes(1);
        expect(getRenderedKeys()).toEqual(Array.from({ length: 10 }, (_, i) => `item_${i}`));
    });

    it("does not recalculate when header size changes within epsilon, before layout, or without viewport height", () => {
        const { ctx, state } = createHeaderResizeFixture(20, 100, 1000);
        ctx.values.set("headerSize", 200);

        setHeaderSize(ctx, 200.05);
        expect(state.triggerCalculateItemsInView).not.toHaveBeenCalled();

        state.didContainersLayout = false;
        setHeaderSize(ctx, 100);
        expect(state.triggerCalculateItemsInView).not.toHaveBeenCalled();

        state.didContainersLayout = true;
        state.scrollLength = 0;
        setHeaderSize(ctx, 50);
        expect(state.triggerCalculateItemsInView).not.toHaveBeenCalled();
    });
});
