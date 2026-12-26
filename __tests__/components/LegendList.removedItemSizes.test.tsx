import { expect, it, mock } from "bun:test";
import { handleLayout } from "../../src/core/handleLayout";
import { updateOneItemSize } from "../../src/core/updateItemSizes";
import type { StateContext } from "../../src/state/state";
import { act, render } from "../helpers/testingLibrary";

type Row = { id: string };
const rowHeight = ({ id }: Row) => 60 + (Number(id) % 7);
const rows = (start: number, count: number): Row[] => Array.from({ length: count }, (_, i) => ({ id: `${start + i}` }));

async function mountMeasuredList() {
    let ctx: StateContext;
    mock.module("@/components/ListComponent", () => ({
        ListComponent: (props: any) => {
            ctx = props.scrollAdjustHandler.ctx;
            return null;
        },
    }));
    const { LegendList } = await import("../../src/components/LegendList?removed-item-sizes");
    const list = (data: Row[]) => (
        <LegendList
            data={data}
            drawDistance={0}
            estimatedItemSize={50}
            estimatedListSize={{ height: 5000, width: 320 }}
            keyExtractor={(item: Row) => item.id}
            recycleItems
            renderItem={({ item }: { item: Row }) => <span>{item.id}</span>}
        />
    );
    const mounted = render(list([]));
    act(() => handleLayout(ctx!, { height: 5000, width: 320, x: 0, y: 0 }, () => {}));
    return {
        measure: (data: Row[]) =>
            act(() => {
                // Only rows the list has mounted record a size.
                for (const row of data) updateOneItemSize(ctx!, row.id, { height: rowHeight(row), width: 320 });
            }),
        setData: (data: Row[]) => mounted.rerender(list(data)),
        sizes: () => ctx!.state.sizesKnown,
        unmount: () => mounted.unmount(),
    };
}

it("bounds the sizes kept for rows that left a sliding data window", async () => {
    const list = await mountMeasuredList();
    let data = rows(0, 400);
    let largest = 0;
    // Each window mounts and measures rows that the next one removes.
    for (let start = 0; start < 10_000; start += 100) {
        data = rows(start, 400);
        list.setData(data);
        list.measure(data);
        largest = Math.max(largest, list.sizes().size);
    }

    expect(largest).toBeGreaterThan(1000);
    expect(largest).toBeLessThan(1600);
    expect(list.sizes().get(data[0].id)).toBe(rowHeight(data[0]));
    list.unmount();
});

it("keeps measured sizes for rows that return after a filter or an empty array", async () => {
    const list = await mountMeasuredList();
    const data = rows(0, 400);
    list.setData(data);
    list.measure(data);
    const measured = new Map(list.sizes());
    expect(measured.size).toBeGreaterThan(50);

    for (const temporary of [data.slice(0, 3), []]) {
        list.setData(temporary);
        list.setData(data);
        expect(new Map(list.sizes())).toEqual(measured);
    }
    list.unmount();
});
