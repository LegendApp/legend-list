import { describe, expect, it } from "bun:test";
import { Signal } from "@/state/Signal";
import { createImperativeHandle } from "@/utils/createImperativeHandle";

function createTestContext({ layoutSize, offset, scrollAxisGap }: { layoutSize?: number; offset: number; scrollAxisGap: number }) {
    const data = Array.from({ length: 10 }, (_, i) => ({ id: `${i}` }));
    const scrollCalls: any[] = [];
    const values = new Map<any, any>([
        ["headerSize", 0],
        ["footerSize", 0],
        ["totalSize", 1000],
        [Signal.alignItemsAtEndPadding, 0],
        [Signal.stylePaddingTop, 0],
        [Signal.stylePaddingBottom, 0],
    ]);
    const state: any = {
        didContainersLayout: true,
        didFinishInitialScroll: true,
        idCache: data.map((d) => d.id),
        indexedData: {
            array: data,
            getItem: (i: number) => data[i],
            getKey: (i: number) => data[i]?.id,
            getLength: () => data.length,
        },
        isMounted: true,
        layout: {
            findIndexRangeAtOffsets: () => undefined,
            getOffset: () => offset,
            getSize: () => layoutSize,
            hasIndex: () => true,
        },
        props: {
            data,
            estimatedItemSize: 101,
            horizontal: false,
            keyExtractor: (item: any) => item.id,
            maintainVisibleContentPosition: {},
            stylePaddingBottom: 0,
            stylePaddingTop: 0,
        },
        refScroller: {
            current: {
                getCurrentScrollOffset: () => 0,
                getScrollableNode: () => ({ scrollTo: (params: any) => scrollCalls.push(params) }),
                scrollTo: (params: any) => {
                    scrollCalls.push(params);
                },
            },
        },
        scheduledWork: {
            cancel: () => {},
            frame: () => {},
            has: () => false,
            timeout: () => {},
        },
        scroll: 0,
        scrollAdjustHandler: { commitPendingAdjust: () => {}, getAdjust: () => 0, getUnsupersededPendingAdjust: () => 0, setAdjust: () => {} },
        scrollHistory: [],
        scrollLength: 500,
        scrollProcessingEnabled: true,
        sizes: new Map(),
        sizesKnown: new Map(),
        totalSize: 1000,
    };
    const ctx: any = {
        listeners: new Map(),
        scrollAxisGap,
        state,
        values,
    };
    return { ctx, scrollCalls };
}

describe("scrollIndexIntoView with scrollAxisGap on unmeasured item", () => {
    it("scrolls an unmeasured item whose start is below the viewport instead of computing a negative size", async () => {
        const { ctx, scrollCalls } = createTestContext({
            layoutSize: undefined,
            offset: 505, // 5px past viewportEnd (500)
            scrollAxisGap: 16, // previously produced size = (undefined ?? 0) - 16 = -16, so 505 - 16 = 489 <= 500
        });

        const handle = createImperativeHandle(ctx);
        void handle.scrollIndexIntoView({ animated: false, index: 5 });

        expect(scrollCalls.length > 0 || ctx.state.scrollingTo !== undefined).toBe(true);
    });
});
