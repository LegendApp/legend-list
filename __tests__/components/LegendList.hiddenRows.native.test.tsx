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
// and sends no onLayout events there. Showing the list sends onLayout to views whose frame changed.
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
    const list = (extraData: number, overrides: Record<string, unknown> = {}) => (
        <LegendList
            estimatedItemSize={120}
            extraData={extraData}
            keyExtractor={(item: { id: string }) => item.id}
            onLoad={onLoad}
            recycleItems
            renderItem={() => null}
            renderScrollComponent={(surfaceProps: any) => <Surface {...surfaceProps} />}
            {...props}
            {...overrides}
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
    // The rows layer (id -1) is as long as the total.
    const layer = () => renderer.root.find((node) => node.type === "AnimatedView" && !!node.props.onLayout);
    const frames = () => {
        const result = new Map<number, string>([[-1, `${ctx.state.totalSize}`]]);
        for (const id of rowLayouts.keys()) {
            if (peek$(ctx, `containerItemKey${id}`) !== undefined) {
                result.set(id, `${peek$(ctx, `containerPosition${id}`)}:${rowSize}`);
            }
        }
        return result;
    };

    return {
        ctx: () => ctx,
        frames,
        mountedRows: () => ctx.state.containerItemKeys.size,
        onLoad,
        rerender: (extraData: number, overrides?: Record<string, unknown>) =>
            act(() => renderer.update(list(extraData, overrides))),
        setHidden: (value: boolean) => {
            isHidden = value;
        },
        setRowSize: (value: number) => {
            rowSize = value;
        },
        // Fires onLayout for views whose frame differs from `before`: every view when it is omitted.
        show: (before = new Map<number, string>()) => {
            isHidden = false;
            act(() => {
                for (const [id, frame] of frames()) {
                    if (before.get(id) !== frame) {
                        const onLayout = id === -1 ? layer().props.onLayout : rowLayouts.get(id)!;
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

it("measures a row reassigned while hidden to a slot whose frame does not change", async () => {
    const list = await mountList({ data: rows });
    try {
        const before = list.frames();
        list.setHidden(true);
        list.rerender(1, { data: rows.map(({ id }) => ({ id: `new-${id}` })) });

        list.show(before);

        expect(list.ctx().state.sizesKnown.get("new-row-0")).toBe(40);
        const ctx = list.ctx();
        expect(peek$(ctx, `containerPosition${ctx.state.containerItemKeys.get("new-row-1")}`)).toBe(40);
    } finally {
        list.unmount();
    }
});

// The total lands back on 120, so only the moved row lays out again.
it("measures a row reassigned while hidden when only another row moves on show", async () => {
    const list = await mountList({ data: rows.slice(0, 3) });
    try {
        const before = list.frames();
        list.setHidden(true);
        list.rerender(1, { data: [{ id: "new-row-0" }, { id: "row-1" }], estimatedItemSize: 80 });
        expect(list.ctx().state.totalSize).toBe(120);

        list.show(before);

        expect(list.ctx().state.sizesKnown.get("new-row-0")).toBe(40);
        expect(list.ctx().state.totalSize).toBe(80);
    } finally {
        list.unmount();
    }
});

// An unmeasured trailing row with no frame change still moves the end, which the rows layer follows even
// when the content size is pinned.
it.each([
    ["", {}],
    [" with alignItemsAtEnd", { alignItemsAtEnd: true }],
    [" with a minHeight content container", { contentContainerStyle: { minHeight: viewport } }],
])("measures the only row reassigned while hidden once shown%s", async (_name, props) => {
    const list = await mountList({ data: rows.slice(0, 1), ...props });
    try {
        const before = list.frames();
        list.setHidden(true);
        list.rerender(1, { data: [{ id: "new-row-0" }] });

        list.show(before);

        expect(list.ctx().state.sizesKnown.get("new-row-0")).toBe(40);
        expect(list.ctx().state.totalSize).toBe(40);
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
