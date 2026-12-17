import { Slots } from "@/experimental/slots";
import { type Row, Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";

function setup(hideItemsUntilMeasured = false) {
    const view = new Viewport<number>();
    view.drawLimit = Infinity;
    view.nativeSticky = true;
    const slots = new Slots<number>(view);
    slots.assign(
        view.update({
            height: 200,
            inputs: {
                data: Array.from({ length: 100 }, (_, i) => i),
                drawDistance: 50,
                estimatedItemSize: 50,
                experimental_hideItemsUntilMeasured: hideItemsUntilMeasured,
                keyExtractor: String,
                native: true,
                recycleItems: true,
                stickyHeaderIndices: [0, 3],
            },
        }),
    );
    const notified: number[] = [];
    for (const signal of slots.signals)
        signal.notify = (row?: Row<number>) => notified.push(row?.index ?? signal.row?.index ?? -1);
    const measure = (index: number, size: number) => {
        const frame = view.frame;
        notified.length = 0;
        slots.assign(view.update({ frame, measurements: [[frame.rows.find((row) => row.index === index)!, size]] }));
        return notified.filter((i) => i === 0 || i === 3);
    };
    return { measure, view };
}

test("sticky header slots ignore geometry changes outside their push boundary", () => {
    const { measure, view } = setup();
    expect(view.frame.rows.some((row) => row.index === 5)).toBe(true);
    const revision = view.geometry.revision;
    // Row 5 follows the last header, so neither header's position or travel changes.
    expect(measure(5, 80)).toEqual([]);
    expect(view.geometry.revision).toBeGreaterThan(revision);
});

test("sticky header slots publish when the next header moves", () => {
    const { measure } = setup();
    // Header 0 stays at the top while row 1 moves header 3, and with it header 0's push boundary.
    expect(measure(1, 80)).toEqual([0, 3]);
    // Resizing header 0 moves header 3 by the same amount, so only header 3 changes.
    expect(measure(0, 40)).toEqual([3]);
    expect(measure(0, 40)).toEqual([]);
});

test("sticky header slots publish measurement readiness when items are hidden until measured", () => {
    const { measure } = setup(true);
    // An exact estimate keeps the position and travel but reveals the header.
    expect(measure(3, 50)).toEqual([3]);
    expect(measure(0, 50)).toEqual([0]);
});
