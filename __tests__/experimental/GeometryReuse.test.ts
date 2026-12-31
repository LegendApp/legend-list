import { type ListInputs, Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";

const data = Array.from({ length: 10000 }, (_, i) => i);
const base = { data, estimatedItemSize: 50, keyExtractor: String };
function setup(inputs: ListInputs<number> = base) {
    const v = new Viewport<number>();
    const update = (props: ListInputs<number>) => v.update({ height: 300, inputs: props });
    update(inputs);
    return { original: v.geometry, update, v };
}

test("a new key callback validates distant measurements and refreshes unmeasured keys", () => {
    const { v, update, original } = setup();
    original.measure(8300, 123, "8300");
    original.key(9500, undefined, true);
    update({ ...base, data: data.slice(), keyExtractor: (n) => (n === 9500 ? "fresh" : String(n)) });
    expect(v.geometry).toBe(original);
    expect(v.geometry.key(9500)).toBe("fresh");
    expect(v.geometry.known(8300)).toBe(123);
    update({ ...base, keyExtractor: (n) => String(n === 8300 ? 8310 : n === 8310 ? 8300 : n) });
    expect(v.geometry.known(8310)).toBe(123);
    expect(v.geometry.known(8300)).toBeUndefined();
});

test("equivalent fixed sizes keep the cache but later lookups use the new type and size callbacks", () => {
    const props = { ...base, getFixedItemSize: () => 50, getItemType: () => "small" };
    const { v, update, original } = setup(props);
    original.resolve(8500);
    update({
        ...props,
        getFixedItemSize: (_, i, type) => (type === "large" ? 90 : i === 8001 ? 75 : 50),
        getItemType: (n) => (n === 8000 ? "large" : "small"),
    });
    expect(v.geometry).toBe(original);
    original.resolve(8000);
    original.resolve(8001);
    expect(original.known(8000)).toBe(90);
    expect(original.known(8001)).toBe(75);
    update({ ...props, getFixedItemSize: (_, i) => (i === 8500 ? 85 : 50) });
    v.geometry.resolve(8500);
    expect(v.geometry.known(8500)).toBe(85);
});

test("changing only keys skips grid packing, while replacement data still validates spans", () => {
    let calls = 0;
    const grid = {
        ...base,
        numColumns: 3,
        overrideItemLayout(layout: { span?: number }, n: number) {
            calls++;
            layout.span = n < 0 ? 2 : 1;
        },
    };
    const { v, update, original } = setup(grid);
    calls = 0;
    update({ ...grid, keyExtractor: (n) => String(n) });
    expect(v.geometry).toBe(original);
    expect(calls).toBe(0);
    const edited = data.slice();
    edited[9000] = -1;
    update({ ...grid, data: edited });
    expect(v.geometry.span(9000)).toBe(2);
});

test("inline spans preserve identical packing but recheck the entire grid", () => {
    const grid = { ...base, numColumns: 3, overrideItemLayout: () => {} };
    const { v, update, original } = setup(grid);
    original.measure(0, 90, "0");
    update({
        ...grid,
        overrideItemLayout: (layout) => {
            layout.span = 1;
        },
    });
    expect(v.geometry).toBe(original);
    expect(v.geometry.known(0)).toBe(90);
    update({
        ...grid,
        overrideItemLayout: (layout, _, i) => {
            if (i === 9000) layout.span = 2;
        },
    });
    expect(v.geometry.span(9000)).toBe(2);
});

test("a copied array updates sparse fixed sizes without visiting the gap between blocks", () => {
    const props = { ...base, getFixedItemSize: (n: number) => (n === -1 ? 80 : 50) };
    const { v, update, original } = setup(props);
    original.resolveRows(2600);
    original.resolve(9800);
    const edited = data.slice();
    edited[25] = edited[9800] = -1;
    let reads = 0;
    update({
        ...props,
        data: new Proxy(edited, {
            get(rows, k) {
                if (typeof k === "string" && +k >= 0) reads++;
                return Reflect.get(rows, k);
            },
        }),
    });
    expect(v.geometry).toBe(original);
    expect(original.known(25)).toBe(80);
    expect(original.known(9800)).toBe(80);
    expect(reads).toBeLessThan(3000);
});

test.each([1, 2])("cloned objects only resize the changed fixed row in %i columns", (numColumns) => {
    const rows = data.slice(0, 1000).map((id) => ({ height: 50, id }));
    const v = new Viewport<(typeof rows)[number]>();
    const props = {
        data: rows,
        estimatedItemSize: 50,
        getFixedItemSize: (row: (typeof rows)[number]) => row.height,
        keyExtractor: (row: (typeof rows)[number]) => String(row.id),
        numColumns,
    };
    v.update({ height: 300, inputs: props });
    const original = v.geometry;
    original.resolveRows(799);
    const total = original.total;
    const cloned = rows.map((row) => ({ ...row }));
    v.update({ height: 300, inputs: { ...props, data: cloned } });
    expect(v.geometry).toBe(original);
    expect(v.frame.rows[0].item).toBe(cloned[0]);
    const changed = cloned.map((row) => ({ ...row, height: row.id === 612 ? 95 : 50 }));
    v.update({ height: 300, inputs: { ...props, data: changed } });
    expect(v.geometry).toBe(original);
    expect(original.total).toBe(total + 45);
    v.update({ height: 300, inputs: props });
    expect(original.total).toBe(total);
});

test("a formerly fixed row becomes provisional until its new content measures", () => {
    const props = {
        ...base,
        getFixedItemSize: (n: number) => (n < 0 ? undefined : 50),
        keyExtractor: (_: number, i: number) => String(i),
    };
    const { v, update } = setup(props);
    const edited = data.slice();
    edited[2] = -1;
    const frame = update({ ...props, data: edited });
    expect(v.geometry.known(2)).toBeUndefined();
    const row = frame.rows.find((r) => r.index === 2)!;
    expect(row.fixed).toBe(false);
    v.update({ frame, measurements: [[row, 91]] });
    expect(v.geometry.known(2)).toBe(91);
});

test("large batches of real resizes leave the previous layout intact during reconciliation", () => {
    const props = {
        ...base,
        getFixedItemSize: (n: number) => (n < 0 ? 80 : 50),
        keyExtractor: (_: number, i: number) => String(i),
    };
    const { v, update, original } = setup(props);
    original.resolveRows(999);
    const edited = data.slice();
    edited.fill(-1, 300, 500);
    update({ ...props, data: edited });
    expect(original.known(300)).toBe(50);
    expect(v.geometry.known(300)).toBe(80);
    expect(v.geometry.known(499)).toBe(80);
    expect(v.positionAtIndex(500)).toBe(300 * 50 + 200 * 80);
});
