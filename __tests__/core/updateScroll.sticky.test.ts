import { calculateItemsInView } from "@/core/calculateItemsInView";
import { getLayoutOffset } from "@/core/layoutAccessors";
import { updateScroll } from "@/core/updateScroll";
import { Platform } from "@/platform/Platform";
import { getContentSize } from "@/state/getContentSize";
import { Signal } from "@/state/Signal";
import { peek$ } from "@/state/state";
import { expect, it, mock, spyOn } from "bun:test";
import { createMockContext } from "../__mocks__/createMockContext";

const boundary = 3260.7916666666665;

function setupStickyScroll(start: number, topPad = 0, pending = 0) {
    const rows = Array.from({ length: 400 }, (_, index) => (index === 47 ? boundary - 47 * 60 : 60));
    const stickyHeaderIndices = [4, 43, 48, ...Array.from({ length: 100 }, (_, index) => 52 + index * 3), 900];
    const onStickyHeaderChange = mock();
    const ctx = createMockContext(
        {
            [Signal.numColumns]: 1,
            numContainers: 20,
            readyToRender: true,
        },
        {
            didContainersLayout: true,
            didFinishInitialScroll: true,
            isFirst: false,
            props: {
                data: rows,
                drawDistance: 0,
                estimatedItemSize: 60,
                getFixedItemSize: (size: number) => size,
                onStickyHeaderChange,
                stickyHeaderIndicesArr: stickyHeaderIndices,
                stickyHeaderIndicesSet: new Set(stickyHeaderIndices),
            },
            scroll: start,
            scrollLastCalculate: start,
            scrollLength: 610,
        },
    );
    ctx.state.triggerCalculateItemsInView = (params) => calculateItemsInView(ctx, params);
    calculateItemsInView(ctx, { forceFullItemPositions: true, refreshFixedSizes: true, scrollVelocity: 0 });
    ctx.values.set(Signal.alignItemsAtEndPadding, topPad / 3);
    ctx.values.set("headerSize", topPad / 3);
    ctx.values.set(Signal.scrollAdjustPending, pending);
    ctx.values.set(Signal.stylePaddingTop, topPad / 3);
    calculateItemsInView(ctx, { scrollVelocity: 0 });
    onStickyHeaderChange.mockClear();
    const send = (offset: number) => updateScroll(ctx, offset, undefined, { fromNativeScrollEvent: true });
    return { ctx, onStickyHeaderChange, send };
}

it("selects and pins both sides of the recorded 3260 → 3261 sticky crossing", () => {
    const previousOS = Platform.OS;
    Platform.OS = "ios";
    const { ctx, onStickyHeaderChange, send } = setupStickyScroll(3260);
    try {
        expect(getLayoutOffset(ctx, 48)).toBe(boundary);
        expect(peek$(ctx, "activeStickyIndex")).toBe(43);
        const offsetReads = spyOn(ctx.state.layout!, "getOffset");
        try {
            send(3260.25);
            send(3260);
            expect(peek$(ctx, "activeStickyIndex")).toBe(43);
            expect(onStickyHeaderChange).not.toHaveBeenCalled();
            expect(offsetReads.mock.calls.length).toBeLessThanOrEqual(4);
        } finally {
            offsetReads.mockRestore();
        }

        send(3261);
        expect(ctx.state.scroll).toBe(3261);
        expect(peek$(ctx, "activeStickyIndex")).toBe(48);
        expect(ctx.state.containerItemKeys.has("item_4")).toBe(false);
        expect(onStickyHeaderChange).toHaveBeenCalledTimes(1);
        expect(onStickyHeaderChange).toHaveBeenNthCalledWith(1, { index: 48, item: 60 });

        ctx.state.scrollForNextCalculateItemsInView = { bottom: null, top: 0 };
        send(3260);
        expect(peek$(ctx, "activeStickyIndex")).toBe(43);
        expect(ctx.state.containerItemKeys.has("item_4")).toBe(true);
        expect(onStickyHeaderChange).toHaveBeenCalledTimes(2);
        expect(onStickyHeaderChange).toHaveBeenNthCalledWith(2, { index: 43, item: 60 });
    } finally {
        ctx.state.scheduledWork.dispose();
        Platform.OS = previousOS;
    }
});

it("rechecks the live layout boundary after a measurement changes a fixed estimate", () => {
    const { ctx, onStickyHeaderChange, send } = setupStickyScroll(3260);
    try {
        ctx.state.layout!.setMeasuredSize(47, boundary - 47 * 60 + 1);
        send(3261);
        expect(onStickyHeaderChange).not.toHaveBeenCalled();
        expect(peek$(ctx, "activeStickyIndex")).toBe(43);
        send(3262);
        expect(peek$(ctx, "activeStickyIndex")).toBe(48);
    } finally {
        ctx.state.scheduledWork.dispose();
    }
});

it("respects the render clamp and rechecks changed sticky indices at the same offset", () => {
    const { ctx, onStickyHeaderChange, send } = setupStickyScroll(3260);
    try {
        ctx.state.scrollLength = getContentSize(ctx) - 3260;
        send(3261);
        expect(onStickyHeaderChange).not.toHaveBeenCalled();
        expect(peek$(ctx, "activeStickyIndex")).toBe(43);

        ctx.state.scrollLength -= 1;
        send(3261);
        expect(peek$(ctx, "activeStickyIndex")).toBe(48);

        ctx.state.props.stickyHeaderIndicesArr = [];
        ctx.state.props.stickyHeaderIndicesSet = new Set();
        send(3261);
        expect(peek$(ctx, "activeStickyIndex")).toBe(-1);

        ctx.state.props.stickyHeaderIndicesArr = [48, 4, 43];
        ctx.state.props.stickyHeaderIndicesSet = new Set([48, 4, 43]);
        send(3261);
        expect(peek$(ctx, "activeStickyIndex")).toBe(43);
        onStickyHeaderChange.mockClear();
        send(3260);
        expect(onStickyHeaderChange).not.toHaveBeenCalled();
    } finally {
        ctx.state.scheduledWork.dispose();
    }
});

it("uses the rounded item-space boundary with padding and pending scroll adjustment", () => {
    const previousOS = Platform.OS;
    Platform.OS = "ios";
    const { ctx, onStickyHeaderChange, send } = setupStickyScroll(3278, 24, 6);
    try {
        expect(peek$(ctx, "activeStickyIndex")).toBe(43);
        send(3278.49);
        expect(onStickyHeaderChange).not.toHaveBeenCalled();
        send(3278.5);
        expect(peek$(ctx, "activeStickyIndex")).toBe(48);
        send(3278.49);
        expect(peek$(ctx, "activeStickyIndex")).toBe(43);
    } finally {
        ctx.state.scheduledWork.dispose();
        Platform.OS = previousOS;
    }
});
