import { Signal } from "@/state/Signal";
import { peek$ } from "@/state/state";
import { expect } from "bun:test";
import { mountList } from "./LegendList.showImmediately.cases";

// A seek from 5,000 to 3,000 leaves no row of the previous view on screen, so resolving the
// 1,000-point fixed row at the destination must not anchor on the rows left behind.
export async function seekPastFixedRow(platform: "ios" | "web", numColumns = 1, stickyHeaderIndices?: number[]) {
    const list = await mountList(platform, {
        data: Array.from({ length: 200 }, (_, index) => String(index)),
        drawDistance: 0,
        estimatedItemSize: 100,
        estimatedListSize: { height: 400, width: 250 },
        getFixedItemSize: (item: string) => (Number(item) === 31 * numColumns ? 1000 : 100),
        maintainVisibleContentPosition: true,
        numColumns,
        showImmediately: false,
        stickyHeaderIndices,
    });
    try {
        list.mount();
        list.layout(400);
        if (platform === "ios") list.measureRows(() => 100);
        for (let frame = 0; frame < 8; frame++) list.tick();
        list.emitScroll(5000);
        for (let frame = 0; frame < 4; frame++) list.tick();
        expect(list.state().startNoBuffer).toBe(50 * numColumns);
        if (stickyHeaderIndices) expect(peek$(list.context(), "activeStickyIndex")).toBe(40);
        const viewport =
            platform === "web" ? (list.state().refScroller.current?.getScrollableNode?.() as HTMLElement) : undefined;
        if (viewport) {
            Object.assign(viewport, {
                querySelector: () => null,
                scrollBy: ({ top }: ScrollToOptions) => {
                    viewport.scrollTop += top ?? 0;
                },
                scrollTop: 3000,
            });
        }
        list.emitScroll(3000);
        expect(list.state().scroll).toBe(3000);
        expect(list.state().startNoBuffer).toBe(30 * numColumns);
        expect(peek$(list.context(), Signal.scrollAdjust) ?? 0).toBe(0);
        if (viewport) expect(viewport.scrollTop).toBe(3000);
        if (stickyHeaderIndices) expect(peek$(list.context(), "activeStickyIndex")).toBe(0);
    } finally {
        list.unmount();
    }
}
