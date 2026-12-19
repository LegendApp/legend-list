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

test.each([true, false])("reserves empty slots before widening only on iOS (ios=%p)", (ios) => {
    const view = new Viewport<string>();
    view.drawLimit = 50;
    const slots = new Slots(view);
    const growth: number[] = [];
    slots.grow = (size) => growth.push(size);
    const render = (prefix: string, estimatedItemSize: number) => {
        slots.assign(
            view.update({
                height: 852,
                inputs: {
                    data: Array.from({ length: 60 }, (_, i) => prefix + i),
                    estimatedItemSize,
                    ios,
                    keyExtractor: String,
                    native: true,
                    recycleItems: true,
                },
            }),
        );
        return slots.signals.filter((s) => s.row).length;
    };
    // Same initial viewport, replacement data and draw distance as the synchronous spare pool case.
    expect(render("a", 64)).toBe(15);
    expect(growth).toEqual([ios ? 45 : 15]);
    const used = render("b", 32);
    expect(used).toBeGreaterThan(15);
    view.drawLimit = Infinity;
    const widened = render("b", 32);
    expect(widened).toBeGreaterThan(used);
    expect(growth).toEqual(ios ? [45] : [15, used, widened]);
});

for (const native of [false, true]) {
    for (const horizontal of [false, true]) {
        test(`a slot cannot switch item types in consecutive windows (native ${native}, horizontal ${horizontal})`, () => {
            const view = new Viewport<number>();
            view.update({
                height: 200,
                inputs: {
                    data: Array.from({ length: 400 }, (_, i) => i),
                    drawDistance: 50,
                    estimatedItemSize: 50,
                    getItemType: (item) => (Math.floor(item / 12) % 2 ? "b" : "a"),
                    horizontal,
                    keyExtractor: String,
                    native,
                    recycleItems: true,
                },
            });
            const types = new Set();
            for (let y = 0; y < 15000; y += 170) {
                const before = new Map(view.frame.rows.map((row) => [row.slot, row.type]));
                view.update({ observed: y });
                for (const row of view.frame.rows) {
                    types.add(row.type);
                    if (before.has(row.slot)) expect(row.type).toBe(before.get(row.slot));
                }
            }
            expect(types).toEqual(new Set(["a", "b"]));
        });
    }
}
