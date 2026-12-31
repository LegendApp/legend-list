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

test("released rows move after a rebuilt list repeats the previous number of size changes", () => {
    type Item = { id: number };
    const data = Array.from({ length: 200 }, (_, id): Item => ({ id }));
    const inputs = {
        data,
        drawDistance: 100,
        estimatedItemSize: 20,
        ios: true,
        keyExtractor: (item: Item) => String(item.id),
        maintainVisibleContentPosition: true,
        native: true,
        recycleItems: true,
    };
    const view = new Viewport<Item>();
    view.drawLimit = Infinity;
    view.update({ height: 400, inputs });
    const slots = new Slots(view);
    const commit = () => {
        slots.assign(view.frame);
        for (const signal of slots.signals) signal.move ??= () => {};
    };
    commit();
    // Taller rows leave some of the first slots without a visible row.
    for (let step = 0; step < 40 && view.released.size < 5; step++) {
        const { frame } = view;
        view.update({ frame, measurements: frame.rows.map((row) => [row, 100]) });
        view.update({ observed: view.scroll + 60 });
        commit();
    }
    expect(view.released.size).toBeGreaterThanOrEqual(5);
    view.geometry.measure(0, 90, "0");
    view.update({ height: 400, inputs });
    commit();
    view.update({ height: 400, inputs: { ...inputs, data: [{ id: -1 }, ...data] } });
    view.geometry.measure(0, 75, "-1");
    const shown = view.frame;
    expect(view.update({ observed: view.scroll + 150 })).not.toBe(shown);
    commit();
    expect(view.released.size).toBeGreaterThan(0);
    for (const row of view.released.values())
        expect(slots.signals[row.slot]!.top).toBe(view.geometry.offset(view.geometry.index(row.key)!));
});

test("a measurement only repositions retained slots that come after it", () => {
    const view = new Viewport<number>();
    view.drawLimit = Infinity;
    const inputs = {
        data: Array.from({ length: 200 }, (_, i) => i),
        drawDistance: 100,
        estimatedItemSize: 20,
        ios: true,
        keyExtractor: String,
        native: true,
        recycleItems: true,
    };
    const slots = new Slots(view);
    function commit() {
        slots.assign(view.frame);
        for (const signal of slots.signals) signal.move ??= () => {};
    }
    view.update({ height: 400, inputs });
    commit();
    // Grow the rows, then scroll down so some spare slots keep earlier keys.
    const frame = view.frame;
    view.update({ frame, measurements: frame.rows.map((entry) => [entry, 100]) });
    view.update({ observed: 800 });
    commit();

    const row = [...view.released.values()].find((item) => item.index > 0 && item.index < view.startBuffered);
    expect(row).toBeDefined();
    const signal = slots.signals[row!.slot];
    const geometry = view.geometry;
    const offset = geometry.offset.bind(geometry);
    const reads: number[] = [];
    geometry.offset = (i) => {
        reads.push(i);
        return offset(i);
    };

    function remeasure(index: number) {
        geometry.measure(index, 90, String(index));
        view.update({ height: view.height + 1 });
        reads.length = 0;
        commit();
        expect(signal.row?.key).toBe(row!.key);
        expect(signal.top).toBe(offset(row!.index));
    }
    remeasure(120);
    expect(reads).not.toContain(row!.index);
    remeasure(0);
    expect(signal.top).toBe(row!.top - 10);
});

test("holding the viewport after a tall measurement moves released rows above the anchor", () => {
    const view = new Viewport<number>();
    const slots = new Slots(view);
    const data = Array.from({ length: 200 }, (_, i) => i);
    view.update({
        height: 300,
        inputs: {
            data,
            estimatedItemSize: 100,
            estimateFromRows: true,
            keyExtractor: String,
            native: true,
            recycleItems: true,
        },
    });
    const g = view.geometry;
    g.measure(60, 100, "60");
    g.learn();
    const row = view.describe(60, g.offset(60), 60, "60", undefined);
    row.slot = 0;
    slots.assign({ ...view.frame, rows: [row] });
    const signal = slots.signals[0]!;
    signal.move = () => {};
    view.released.set(row.key, row);
    const anchor = g.offset(65);
    g.measure(61, 400, "61");
    g.hold(65, anchor);
    slots.assign({ ...view.frame, rows: [] });
    expect(g.offset(65)).toBeCloseTo(anchor);
    expect(signal.top).toBeCloseTo(g.offset(60));
});
