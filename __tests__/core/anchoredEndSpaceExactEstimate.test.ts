import { beforeEach, describe, expect, it, mock } from "bun:test";
import { maybeUpdateAnchoredEndSpace } from "../../src/core/updateAnchoredEndSpace";
import { updateItemSizesBatch } from "../../src/core/updateItemSizes";
import { peek$, type StateContext, set$ } from "../../src/state/state";
import type { InternalState } from "../../src/types";
import { createMockContext } from "../__mocks__/createMockContext";

describe("anchoredEndSpace with exact estimatedItemSize tail measurement", () => {
    let mockCtx: StateContext;
    let mockState: InternalState;

    beforeEach(() => {
        mockCtx = createMockContext(
            {},
            {
                indexByKey: new Map([
                    ["item_0", 0],
                    ["item_1", 1],
                    ["item_2", 2],
                ]),
                props: {
                    data: [{ id: "item_0" }, { id: "item_1" }, { id: "item_2" }],
                    estimatedItemSize: 80,
                    keyExtractor: (item: { id: string }) => item.id,
                },
                scrollLength: 300,
            },
        );
        mockState = mockCtx.state;
        mockState.sizesKnown.set("item_0", 100);
        mockState.sizesKnown.set("item_1", 120);
        mockState.positions = [0, 100, 220];
        mockState.totalSize = 300;
        set$(mockCtx, "totalSize", 300);
    });

    it("becomes ready when the unmeasured tail row measures exactly at estimatedItemSize", () => {
        const onReady = mock();
        const onSizeChanged = mock();
        mockState.props.anchoredEndSpace = { anchorIndex: 1, onReady, onSizeChanged };

        maybeUpdateAnchoredEndSpace(mockCtx);
        expect(mockState.anchoredEndSpacePendingReady).toBe(true);
        expect(onReady).not.toHaveBeenCalled();

        updateItemSizesBatch(mockCtx, [{ itemKey: "item_2", size: { height: 80, width: 100 } }]);

        expect(mockState.anchoredEndSpacePendingReady).toBe(false);
        expect(peek$(mockCtx, "anchoredEndSpaceSize")).toBe(100);
        expect(onReady).toHaveBeenCalledTimes(1);
        expect(onReady).toHaveBeenCalledWith({
            anchorIndex: 1,
            anchorKey: "item_1",
            size: 100,
        });
    });
});
