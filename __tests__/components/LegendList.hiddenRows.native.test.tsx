import * as React from "react";

import { expect, it, mock } from "bun:test";
import "../setup";

import { MutationDataSource } from "../../example/screens/fixtures/MutationDataSource";
import { Platform } from "../../src/platform/Platform";
import { peek$, useStateContext } from "../../src/state/state";
import TestRenderer, { act, type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

type Measure = (x: number, y: number, width: number, height: number) => void;

const viewport = 600;

// Fabric measures every view under a display: none ancestor, such as a hidden tab, as 0×0,
// and sends no onLayout events there. Showing the list lays its rows out and sends onLayout.
async function mountList(props: Record<string, unknown>, { hidden = false, scrollerReportsLayout = true } = {}) {
    let isHidden = hidden;
    let rowSize = 40;
    const rowLayouts = new Map<number, (event: unknown) => void>();
    mock.module("@/components/PositionView", () => {
        const PositionView = ({ children, id, onLayout, refView }: any) => {
            rowLayouts.set(id, onLayout);
            refView.current = {
                measure: (callback: Measure) =>
                    isHidden
                        ? callback(0, 0, 0, 0)
                        : callback(0, 0, props.horizontal ? rowSize : 300, props.horizontal ? 0 : rowSize),
            };
            return <>{children}</>;
        };
        return { PositionView, PositionViewSticky: PositionView };
    });
    const { LegendList } = await import("../../src/components/LegendList?hidden-rows");

    const originalOS = Platform.OS;
    Platform.OS = "ios";
    const clock = installFakeClock();
    let ctx!: ReturnType<typeof useStateContext>;
    let scrollProps: any;
    function Surface({ children, ref, ...surfaceProps }: any) {
        ctx = useStateContext();
        scrollProps = surfaceProps;
        React.useImperativeHandle(ref, () => ({
            getScrollableNode: () => null,
            measure: (callback: Measure) => {
                if (scrollerReportsLayout) callback(0, 0, isHidden ? 0 : 300, isHidden ? 0 : viewport);
            },
            scrollTo: () => {},
        }));
        return <>{children}</>;
    }
    const onLoad = mock();
    const list = (extraData: number) => (
        <LegendList
            estimatedItemSize={120}
            extraData={extraData}
            keyExtractor={(item: { id: string }) => item.id}
            onLoad={onLoad}
            recycleItems
            renderItem={() => null}
            renderScrollComponent={(surfaceProps: any) => <Surface {...surfaceProps} />}
            {...props}
        />
    );
    let renderer!: ReactTestRenderer;
    act(() => {
        renderer = TestRenderer.create(list(0));
    });
    if (!scrollerReportsLayout) {
        act(() => scrollProps.onLayout({ nativeEvent: { layout: { height: viewport, width: 300, x: 0, y: 0 } } }));
    }
    const settle = () => {
        for (let frame = 0; frame < 12; frame++) act(() => clock.advance(32));
    };
    settle();

    return {
        ctx: () => ctx,
        mountedRows: () => ctx.state.containerItemKeys.size,
        onLoad,
        rerender: (extraData: number) => act(() => renderer.update(list(extraData))),
        setHidden: (value: boolean) => {
            isHidden = value;
        },
        setRowSize: (value: number) => {
            rowSize = value;
        },
        show: () => {
            isHidden = false;
            act(() => {
                for (const [id, onLayout] of rowLayouts) {
                    if (peek$(ctx, `containerItemKey${id}`) !== undefined) {
                        onLayout({ nativeEvent: { layout: { height: rowSize, width: 300, x: 0, y: 0 } } });
                    }
                }
            });
            settle();
        },
        unmount: () => {
            act(() => renderer.unmount());
            clock.restore();
            Platform.OS = originalOS;
        },
    };
}

const rows = Array.from({ length: 1000 }, (_, index) => ({ id: `row-${index}` }));
const rowSource = () =>
    new MutationDataSource({ generatedItemFactory: () => ({}), generatedKeyPrefix: "row-", length: 1000 });

// A scroller whose measure does not report back cannot show that the list has layout, so its 0×0 rows are skipped too.
it.each([
    ["data", true, () => ({ data: rows })],
    ["dataSource", true, () => ({ dataSource: rowSource() })],
    ["data", false, () => ({ data: rows })],
])(
    "keeps %s row sizes while the list is hidden (scroller measures: %p)",
    async (_name, scrollerReportsLayout, getProps) => {
        const list = await mountList(getProps(), { scrollerReportsLayout });
        try {
            const visibleRows = list.mountedRows();
            const totalSize = list.ctx().state.totalSize;
            expect(visibleRows).toBeGreaterThan(0);
            expect(list.ctx().state.sizesKnown.get("row-0")).toBe(40);

            list.setHidden(true);
            list.rerender(1);

            expect(list.mountedRows()).toBe(visibleRows);
            expect(list.ctx().state.totalSize).toBe(totalSize);
            expect(list.ctx().state.sizesKnown.get("row-0")).toBe(40);
        } finally {
            list.unmount();
        }
    },
);

it.each([
    ["data", () => ({ data: rows })],
    ["dataSource", () => ({ dataSource: rowSource() })],
])("loads %s that mounts hidden once shown", async (_name, getProps) => {
    const list = await mountList(
        { ...getProps(), estimatedListSize: { height: viewport, width: 300 } },
        { hidden: true },
    );
    try {
        expect(list.ctx().state.sizesKnown.size).toBe(0);
        expect(list.onLoad).not.toHaveBeenCalled();

        list.show();

        expect(list.ctx().state.sizesKnown.get("row-0")).toBe(40);
        expect(list.onLoad).toHaveBeenCalledTimes(1);
    } finally {
        list.unmount();
    }
});

it("records a row that becomes 0×0 in a visible horizontal list as empty", async () => {
    const list = await mountList({ data: rows.slice(0, 5), horizontal: true });
    try {
        expect(list.ctx().state.sizesKnown.get("row-0")).toBe(40);

        list.setRowSize(0);
        list.rerender(1);

        expect(list.ctx().state.sizesKnown.get("row-0")).toBe(0);
    } finally {
        list.unmount();
    }
});
