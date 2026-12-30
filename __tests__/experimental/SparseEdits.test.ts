import { createDataSource } from "@/data-source";
import { Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";

test("mixed measured and missing heights follow their keys through sequential edits", () => {
    const ids = Array.from({ length: 331 }, (_, i) => String(i));
    const source = createDataSource({
        getIndex: (key) => ids.indexOf(key),
        getItem: (i) => ids[i],
        getKey: (i) => ids[i],
        getLength: () => ids.length,
    });
    const view = new Viewport<string>();
    const estimate = 41.375;
    view.update({
        height: 80,
        inputs: { dataSource: source, estimatedItemSize: estimate, maintainVisibleContentPosition: true },
    });
    const off = source.subscribe((batch) => view.mutate(source, batch));
    const measured = new Map<string, number>();
    function measure(index: number, size: number) {
        view.geometry.measure(index, size, ids[index]);
        measured.set(ids[index], size);
    }
    function check() {
        let top = 0;
        const g = view.geometry;
        for (const [i, key] of ids.entries()) {
            const size = measured.get(key);
            expect(g.known(i)).toBe(size);
            expect(g.offset(i)).toBe(top);
            if (size !== 0) expect(g.at(top)).toBe(i);
            top += size ?? estimate;
        }
        expect(g.total).toBe(top);
    }
    for (let i = 0; i < ids.length; i += 10) measure(i, i % 30 ? i / 4 : 0);
    for (const i of [1, 31, 32, 63, 64, 65, 127, 128, 255, 256]) measure(i, i / 8);
    check();
    for (let n = 0; n < 32; n++) {
        const i = (n * 17) % 264;
        source.batch(() => {
            ids.splice(i, 0, `a${n}`, `b${n}`);
            source.insert(i, 2);
            ids.splice(180, 0, ...ids.splice(i, 38));
            source.move(i, 180, 38);
            for (const id of ids.slice(60, 67)) measured.delete(id);
            source.update(60, 7, "invalidate");
            ids.splice(128, 2);
            source.remove(128, 2);
        });
        check();
        measure(64, n / 4);
    }
    ids.reverse();
    source.reset();
    check();
    off();
});

test.each([1, 2])("an empty array hides its saved measurements until it refills (%i columns)", (numColumns) => {
    const view = new Viewport<{ id: string }>();
    const data = [{ id: "a" }, { id: "b" }, { id: "c" }];
    const inputs = { data, estimatedItemSize: 30, keyExtractor: (item: { id: string }) => item.id, numColumns };
    const frame = view.update({ height: 120, inputs });
    view.update({
        frame,
        measurements: [
            [frame.rows[0], 50],
            [frame.rows[1], 0],
        ],
    });
    view.update({ height: 120, inputs: { ...inputs, data: [] } });
    expect(view.geometry.known(0)).toBeUndefined();
    expect(view.geometry.knownSizes.size).toBe(0);
    expect(Object.keys(view.geometry.averages())).toHaveLength(0);
    view.update({ height: 120, inputs });
    expect(view.geometry.known(0)).toBe(50);
    expect(view.geometry.known(1)).toBe(0);
});

test("updating a fixed row cannot invalidate another row of the same height", () => {
    const view = new Viewport<number>();
    const data = Array.from({ length: 40 }, (_, i) => i);
    const inputs = {
        data,
        estimatedItemSize: 30,
        getFixedItemSize: (i: number) => (i < 0 ? undefined : i % 2 ? 35 : 40),
    };
    view.update({ height: 120, inputs });
    view.update({ target: { index: 30 } });
    const next = data.slice();
    next[4] = -1;
    view.update({ height: 120, inputs: { ...inputs, data: next } });
    expect(view.geometry.known(4)).toBeUndefined();
    expect(view.geometry.known(2)).toBe(40);
    expect(view.geometry.known(6)).toBe(40);
    expect(view.geometry.offset(8)).toBe(300);
});

test("a long series of near-start inserts keeps blocks packed and distant offsets exact", () => {
    const ids = Array.from({ length: 96 }, (_, i) => String(i));
    const source = createDataSource({ getItem: (i) => ids[i], getKey: (i) => ids[i], getLength: () => ids.length });
    const view = new Viewport<string>();
    view.update({ height: 200, inputs: { dataSource: source, estimatedItemSize: 50 } });
    const stop = source.subscribe((batch) => view.mutate(source, batch));
    for (let i = 0; i < ids.length; i++) view.geometry.measure(i, 50, ids[i]);
    for (let i = 0; i < 2_048; i++) {
        ids.splice(1, 0, `a${i}`);
        source.insert(1, 1);
        view.geometry.measure(1, i % 2 ? 0 : 75, ids[1]);
    }
    const g = view.geometry;
    expect(g.offset(2_049)).toBe(50 + 1_024 * 75);
    expect(g.at(g.offset(2_049))).toBe(2_049);
    expect(g.known(1)).toBe(0);
    expect(g.known(2)).toBe(75);
    // Capacity must follow the current measurements, including repeated inserts at a split.
    const { blocks } = g as unknown as { blocks: unknown[] };
    expect(blocks.length).toBeLessThan(ids.length / 8);
    stop();
});

test("retains a bounded history of scattered measurements without promoting remeasures or hints", () => {
    const data = Array.from({ length: 2_400 }, (_, i) => i);
    const inputs = { cross: 300, data, estimatedItemSize: 50, keyExtractor: (i: number) => String(i) };
    const first = new Viewport<number>();
    first.update({ height: 120, inputs });
    for (let i = 0; i < 1_200; i++) {
        const key = (i * 301) % 2_400;
        first.geometry.measure(key, 100 + i, String(key));
    }
    first.geometry.measure(0, 999, "0");
    const latest = (1_199 * 301) % 2_400;
    first.geometry.measure(latest, 0, String(latest));
    first.remember();
    const second = new Viewport<number>();
    second.update({ height: 120, inputs });
    // The first 200 rows have expired. The rest are only estimates.
    let wrong = 0;
    for (let i = 0; i < 1_200; i++) {
        const key = (i * 301) % 2_400;
        const height = i < 200 ? 50 : i === 1199 ? 0 : i + 100;
        if (second.geometry.size(key) !== height) wrong++;
    }
    expect(wrong).toBe(0);
    expect(second.geometry.knownSizes.size).toBe(0);
    second.update({ height: 120, inputs: { ...inputs, cross: 420 } });
    second.geometry.measure(4, 20, "4");
    second.remember();
    const third = new Viewport<number>();
    third.update({ height: 120, inputs: { ...inputs, cross: 420 } });
    expect(third.geometry.size(4)).toBe(20);
    expect(third.geometry.size(latest)).toBe(50);
    expect(third.geometry.known(4)).toBeUndefined();
});

test.each([1, 2, 5])(
    "a fixed prefix stays known when a prepend is followed by a rebuild (%i columns)",
    (numColumns) => {
        const data = Array.from({ length: 80 }, (_, i) => i);
        const view = new Viewport<number>();
        const inputs = {
            data,
            estimatedItemSize: 40,
            estimateFromRows: true as const,
            getFixedItemSize: (_item: number, index: number) => [0, 24, 33.5, 45][index % 4],
            keyExtractor: String,
            numColumns,
        };
        view.update({ height: 200, inputs });
        view.update({ target: { index: 52 } });
        const after = [-1, ...data];
        view.update({ height: 200, inputs: { ...inputs, data: after } });
        view.update({ height: 200, inputs: { ...inputs, data: after.slice(0, -1) } });
        for (let i = 0; i < 20; i++) {
            expect(view.geometry.known(i)).toBe(inputs.getFixedItemSize(after[i], i));
        }
    },
);

test.each([2, 3, 7])("a grid seek resolves a partial or spanning row exactly once (%i columns)", (numColumns) => {
    const calls = new Map<number, number>();
    const data = Array.from({ length: 4_096 }, (_, i) => i);
    const view = new Viewport<number>();
    const inputs = {
        data,
        estimatedItemSize: 60,
        getFixedItemSize: (i: number) => {
            calls.set(i, (calls.get(i) ?? 0) + 1);
            return i % 11 === 0 ? undefined : i % 5 === 0 ? 0 : i % 3 === 1 ? 85.75 : 20;
        },
        keyExtractor: String,
        numColumns,
        overrideItemLayout: (layout: { span?: number }, i: number) => {
            if (i % 19 === 8) layout.span = numColumns;
        },
    };
    view.update({ height: 200, inputs });
    for (const index of [2024, 2025, 2027, 3083, 4095]) {
        view.update({ target: { index } });
        const g = view.geometry;
        let top = 0;
        let rowHeight = 0;
        let num = 0;
        let wrong = 0;
        for (const item of data) {
            const width = item % 19 === 8 ? numColumns : 1;
            if (num + width > numColumns) {
                top += rowHeight;
                num = 0;
                rowHeight = 0;
            }
            if (g.offset(item) !== top) wrong++;
            rowHeight = Math.max(rowHeight, g.size(item));
            num += width;
        }
        expect(wrong).toBe(0);
        expect(g.total).toBe(top + rowHeight);
    }
    expect(calls.size).toBe(data.length);
    expect(Math.max(...calls.values())).toBe(1);
});

test("appending after fixed rows change the learned estimate preserves the reader's place", () => {
    const view = new Viewport<number>();
    const inputs = {
        data: Array.from({ length: 40 }, (_, i) => i),
        drawDistance: 0,
        estimatedItemSize: 40,
        estimateFromRows: true as const,
        getFixedItemSize: (item: number) => (item < 10 ? 40 : 20),
        keyExtractor: String,
        maintainVisibleContentPosition: true,
    };
    view.update({ height: 160, inputs });
    view.update({ observed: 1200 });
    const index = view.start;
    const before = view.geometry.offset(index) - view.scroll;
    view.update({ height: 160, inputs: { ...inputs, data: [...inputs.data, 40] } });
    expect(view.geometry.offset(index) - view.scroll).toBeCloseTo(before, 5);
    expect(view.start).toBe(index);
});

test.each([false, true])(
    "remounts keep the last thousand heights in rebuild order after a resize (emptied: %p)",
    (emptied) => {
        const data = Array.from({ length: 2_400 }, (_, i) => i);
        const inputs = { cross: 300, data, estimatedItemSize: 50, keyExtractor: (i: number) => String(i) };
        const first = new Viewport<number>();
        first.update({ height: 120, inputs });
        const rows = Array.from({ length: 1_200 }, (_, i) => (i * 301) % 2_400);
        for (const id of rows) first.geometry.measure(id, 60, String(id));
        first.update({ height: 120, inputs: { ...inputs, cross: 420 } });
        for (const id of rows.toReversed()) first.geometry.measure(id, 70, String(id));
        if (emptied) first.update({ height: 120, inputs: { ...inputs, cross: 420, data: [] } });
        // The last rows trade places, so finding them needs a scan.
        const next = [-1, ...data.slice(0, -2), 2_399, 2_398];
        const last = { ...inputs, cross: 420, data: next };
        first.update({ height: 120, inputs: last });
        first.geometry.measure(0, 80, "-1");
        first.remember();
        const second = new Viewport<number>();
        second.update({ height: 120, inputs: last });
        // A prepend relocates measurements in their original order. After an empty list the old
        // length is gone, so lookup finds the moved keys in the new array's order, as on main.
        const measured = new Set(rows);
        const order = emptied ? next.filter((id) => measured.has(id)) : rows;
        const saved = order.filter((id) => second.geometry.size(next.indexOf(id)) === 70);
        expect(saved).toEqual(order.slice(-999));
        expect(second.geometry.size(0)).toBe(80);
    },
);

test("a remount keeps the latest thousand surviving heights after a deletion", () => {
    const data = Array.from({ length: 2_100 }, (_, i) => i);
    const inputs = { cross: 300, data, estimatedItemSize: 50, keyExtractor: (i: number) => String(i) };
    const first = new Viewport<number>();
    first.update({ height: 120, inputs });
    for (const i of data) first.geometry.measure(i, 60, String(i));
    const next = { ...inputs, data: data.slice(0, 1_500) };
    first.update({ height: 120, inputs: next });
    first.remember();
    const second = new Viewport<number>();
    second.update({ height: 120, inputs: next });
    expect(second.geometry.size(499)).toBe(50);
    expect(second.geometry.size(500)).toBe(60);
    expect(second.geometry.size(1499)).toBe(60);
    expect(second.geometry.known(500)).toBeUndefined();
});

test("after a resize a provisional height follows its key across successive array edits", () => {
    const view = new Viewport<string>();
    const initial = {
        cross: 300,
        data: ["a", "b", "c", "d"],
        estimatedItemSize: 50,
        keyExtractor: (item: string) => item,
    };
    view.update({ height: 120, inputs: initial });
    view.geometry.measure(1, 150, "b");
    const next = { ...initial, cross: 280 };
    view.update({ height: 120, inputs: next });
    view.update({ height: 120, inputs: { ...next, data: ["b", "a", "c", "d"] } });
    expect(view.geometry.size(0)).toBe(150);
    expect(view.geometry.known(0)).toBeUndefined();
    view.update({ height: 120, inputs: { ...next, data: ["new", "b", "a", "c", "d"] } });
    expect(view.geometry.size(0)).toBe(50);
    expect(view.geometry.size(1)).toBe(150);
    expect(view.geometry.known(1)).toBeUndefined();
});

test.each([
    [10, -10],
    [10.01, 12.74],
])("an edit anchors the right row with %f points clipped at a fractional offset", (clipped, top) => {
    const ids = Array.from({ length: 80 }, (_, i) => String(i));
    const source = createDataSource({
        getItem: (i) => ids[i],
        getKey: (i) => ids[i],
        getLength: () => ids.length,
    });
    const view = new Viewport<string>();
    view.update({
        height: 160,
        inputs: { dataSource: source, estimatedItemSize: 37.3, maintainVisibleContentPosition: true },
    });
    const off = source.subscribe((batch) => view.mutate(source, batch));
    view.geometry.measure(0, 40, "0");
    view.geometry.measure(28, 47.5, "28");
    // Row 28 follows a 40-point row and 27 estimated rows of 37.3 points.
    view.update({ observed: 1047.1 + clipped });
    expect(view.start).toBe(28);
    ids.push("extra");
    source.insert(80, 1);
    const first = view.frame.rows.find((row) => row.index === 28)!;
    view.update({ frame: view.frame, measurements: [[first, 24.75]] });
    // The first row shrank by 22.75. It either holds its place or moves down to keep row 29 still.
    expect(view.geometry.offset(28) - view.scroll).toBeCloseTo(top, 6);
    off();
});

test("a mixed list still remembers its latest measurements after its data changes", () => {
    const data = Array.from({ length: 3_000 }, (_, i) => i);
    let reads = 0;
    const inputs = {
        cross: 300,
        estimatedItemSize: 50,
        getFixedItemSize: (i: number) => (i === 2_999 ? 40 : undefined),
        keyExtractor: (i: number) => {
            reads++;
            return String(i);
        },
    };
    const first = new Viewport<number>();
    first.update({ height: 120, inputs: { ...inputs, data } });
    first.geometry.resolve(2_999);
    // Read a page near the end, then the start of the list.
    for (let i = 1_500; i < 2_500; i++) if (!first.geometry.resolve(i)) first.geometry.measure(i, 80, String(i));
    for (let i = 0; i < 1_000; i++) if (!first.geometry.resolve(i)) first.geometry.measure(i, 70, String(i));
    const next = [...data, 3_000];
    reads = 0;
    first.update({ height: 120, inputs: { ...inputs, data: next } });
    expect(first.geometry.known(2_999)).toBe(40);
    first.remember();
    const second = new Viewport<number>();
    second.update({ height: 120, inputs: { ...inputs, data: next } });
    // One key lookup per measured item and restored height, plus the small visible window.
    expect(reads).toBeLessThan(3100);
    expect(second.geometry.size(0)).toBe(70);
    expect(second.geometry.size(999)).toBe(70);
    expect(second.geometry.size(2_000)).toBe(50);
});

test("remembered heights follow their keys after returning to an earlier width", () => {
    const data = Array.from({ length: 60 }, (_, i) => i);
    const inputs = { cross: 300, data, estimatedItemSize: 50, keyExtractor: (i: number) => String(i) };
    const first = new Viewport<number>();
    first.update({ height: 120, inputs });
    for (let i = 0; i < 20; i++) first.geometry.measure(i, 90, String(i));
    first.remember();
    const view = new Viewport<number>();
    view.update({ height: 120, inputs: { ...inputs, cross: 600 } });
    for (let i = 0; i < 20; i++) view.geometry.measure(i, 60, String(i));
    view.update({ height: 120, inputs });
    view.update({ height: 120, inputs: { ...inputs, data: [...data, 60] } });
    expect(view.geometry.size(19)).toBe(90);
    view.update({ height: 120, inputs: { ...inputs, data: [100, 101, ...data, 60] } });
    expect(view.geometry.size(2)).toBe(90);
    expect(view.geometry.size(21)).toBe(90);
    expect(view.geometry.known(21)).toBeUndefined();
});

test("unmounting a temporarily empty list does not erase its last nonempty measurements", () => {
    const inputs = { cross: 300, data: ["a", "b", "c"], estimatedItemSize: 50, keyExtractor: (id: string) => id };
    const mount = () => {
        const view = new Viewport<string>();
        view.update({ height: 120, inputs });
        return view;
    };
    const first = mount();
    inputs.data.forEach((key, i) => first.geometry.measure(i, 100, key));
    first.remember();

    const second = mount();
    expect(second.geometry.total).toBe(300);
    inputs.data.forEach((key, i) => second.geometry.measure(i, 120, key));
    second.update({ height: 120, inputs: { ...inputs, data: [] } });
    expect(second.geometry.total).toBe(0);
    second.remember();

    const restored = mount();
    expect(restored.geometry.total).toBe(300);
    expect(restored.geometry.size(1)).toBe(100);
    expect(restored.geometry.known(1)).toBeUndefined();

    // Explicitly clearing measurements while empty must still take effect.
    second.reset();
    expect(mount().geometry.total).toBe(150);
});

test("source remounts reuse heights only for the same layout and published revision", () => {
    const ids = ["a", "b", "c"];
    const storage = { getItem: (i: number) => ids[i], getKey: (i: number) => ids[i], getLength: () => ids.length };
    const source = createDataSource(storage);
    const mount = (cross = 320, dataSource = source) => {
        const view = new Viewport<string>();
        view.update({ height: 120, inputs: { cross, dataSource, estimatedItemSize: 50 } });
        return view;
    };
    const first = mount();
    const stop = source.subscribe((edit) => first.mutate(source, edit));
    first.geometry.measure(0, 180, "a");
    ids.unshift("x");
    source.insert(0);
    stop();
    first.remember();
    expect(mount(420).geometry.size(1)).toBe(50);
    expect(mount(320, createDataSource(storage)).geometry.size(1)).toBe(50);
    const second = mount();
    expect(second.geometry.size(1)).toBe(180);
    expect(second.geometry.known(1)).toBeUndefined();
    second.geometry.measure(1, 90, "a");
    second.remember();
    expect(mount().geometry.size(1)).toBe(90);
    source.update(1);
    // Cleanup can run after this viewport stopped receiving edits.
    second.remember();
    expect(mount().geometry.size(1)).toBe(50);
});

test("restoring source estimates does not load offscreen keys or items", () => {
    const reads: number[] = [];
    const source = createDataSource({
        getItem: (i) => {
            reads.push(i);
            return i;
        },
        getKey: (i) => {
            reads.push(i);
            return String(i);
        },
        getLength: () => 1_000_000,
    });
    const mount = () => {
        const view = new Viewport<number>();
        view.update({
            height: 100,
            inputs: { cross: 320, dataSource: source, drawDistance: 0, estimatedItemSize: 50 },
        });
        return view;
    };
    const first = mount();
    for (let i = 500_000; i < 501_200; i++) first.geometry.measure(i, 60, String(i));
    reads.length = 0;
    first.remember();
    const next = mount();
    expect(next.geometry.total).toBe(50_010_000);
    expect(next.geometry.knownSizes.size).toBe(0);
    expect(reads.every((i) => i < 10)).toBe(true);
    next.reset();
    expect(mount().geometry.total).toBe(50_000_000);
});
