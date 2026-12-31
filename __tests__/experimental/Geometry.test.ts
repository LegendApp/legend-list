import { createDataSource } from "@/data-source";
import { Geometry } from "@/experimental/Geometry";
import { isNative } from "@/experimental/host";
import { Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";
import { PrefixLayoutStore } from "../reference/PrefixLayoutStore";
import { RowLayoutStore } from "../reference/RowLayoutStore";

for (const [columns, packed] of [
    [1, false],
    [4, false],
    [4, true],
] as const) {
    test(`sparse geometry matches the reference with ${columns} columns, spans=${packed}`, () => {
        const length = 137;
        const data = Array.from({ length }, (_, i) => i);
        const spans = packed ? data.map((i) => ((i * 13) % 11) / 2) : undefined;
        const reference =
            columns === 1
                ? new PrefixLayoutStore(length, 45.5)
                : new RowLayoutStore({ estimatedSize: 45.5, length, numColumns: columns, spans });
        const geometry = new Geometry({
            data,
            drawDistance: 100,
            estimatedItemSize: 45.5,
            keyExtractor: String,
            numColumns: columns,
            overrideItemLayout:
                spans &&
                ((layout, i) => {
                    layout.span = spans[i];
                }),
        });
        for (let i = 0; i < 500; i++) {
            const measured = (i * 37) % length;
            const size = ((i * 131) % 417) / 4;
            reference.setMeasuredSize(measured, size);
            geometry.measure(measured, size);
            expect(geometry.total).toBe(reference.getTotalSize());
            const query = (i * 11) % length;
            const top = reference.getOffset(query);
            expect(geometry.offset(query)).toBe(top);
            const start = Math.max(0, top - (i % 2) / 4);
            const range = reference.findIndexRangeAtOffsets(start, start + 150)!;
            expect(geometry.at(start)).toBe(range.start);
            const expected: number[][] = [];
            const rows: number[][] = [];
            reference.forEachLayout(range.start, range.end, (index, y) => {
                if (y < start + 150)
                    expected.push(
                        reference instanceof RowLayoutStore
                            ? [index, y, reference.getColumn(index) - 1, reference.getSpan(index)]
                            : [index, y, 0, 1],
                    );
            });
            geometry.visit(geometry.at(start), start + 150, (index, y) =>
                rows.push([index, y, geometry.column(index), geometry.span(index)]),
            );
            expect(rows).toEqual(expected);
        }
    });
}

test("overlapping windows skip a partially covered grid row and include the short last row", () => {
    const grid = new Geometry({ data: [0, 1, 2, 3, 4], estimatedItemSize: 40, numColumns: 2 });
    const rows: number[][] = [];
    grid.visit(1, 120, (index, top) => rows.push([index, top]));
    expect(rows).toEqual([
        [2, 40],
        [3, 40],
        [4, 80],
    ]);
    expect(grid.lastAt(40)).toBe(3);
    expect(grid.lastAt(120)).toBe(4);
});

test("a sparse list can seek beyond the signed 32-bit boundary without allocating the intervening rows", () => {
    const data = new Array<number>(2 ** 31 + 100);
    const geometry = new Geometry({ data, drawDistance: 0, estimatedItemSize: 40, keyExtractor: String });
    geometry.measure(2 ** 31 - 1, 100);
    expect(geometry.at(2 ** 31 * 40 + 59)).toBe(2 ** 31 - 1);
    expect(geometry.offset(2 ** 31)).toBe(2 ** 31 * 40 + 60);
});

test("sparse totals include both halves of a tree beyond 31 bits", () => {
    const data = new Array<number>(2 ** 31 + 100);
    const g = new Geometry({ data, estimatedItemSize: 40, estimateFromRows: true });
    g.measure(0, 100);
    g.measure(data.length - 1, 20);
    g.measure(2 ** 31, 0);
    expect(g.total).toBe(data.length * 40);
    expect(g.learn()).toBe(true);
    expect(g.estimate).toBe(60);
    expect(g.total).toBe((data.length - 1) * 60);
    g.measure(0, 70);
    expect(g.total).toBe(g.offset(data.length - 1) + 20);
});

test("a short opening sample with a tall row keeps the supplied estimate for unseen rows", () => {
    const geometry = new Geometry({
        data: new Array<number>(100_000),
        estimatedItemSize: 200,
        estimateFromRows: "visible",
    });
    const start = geometry.length - 4;
    for (const [index, size] of [80, 300, 80, 70].entries()) geometry.measure(start + index, size);
    expect(geometry.learn(start, start + 3, 660)).toBe(false);
    expect(geometry.size(0)).toBe(200);
    expect(geometry.total).toBe(start * 200 + 530);

    // Scrolling to a different sample must not move the rest of the list later.
    geometry.measure(0, 70);
    geometry.measure(1, 80);
    expect(geometry.learn(0, 1, 660)).toBe(false);
    expect(geometry.size(2)).toBe(200);
});

test("consistently short visible rows can still lower an overestimate", () => {
    const geometry = new Geometry({
        data: new Array<number>(100),
        estimatedItemSize: 200,
        estimateFromRows: "visible",
    });
    for (const [index, size] of [80, 60, 70, 300].entries()) geometry.measure(index, size);
    expect(geometry.learn(0, 2, 660)).toBe(true);
    expect(geometry.size(4)).toBe(70);
});

test("learning once rebases earlier measurements and keeps later updates sparse", () => {
    const data = new Array<number>(1_000_000);
    const geometry = new Geometry({ data, estimatedItemSize: 30, estimateFromRows: "visible" });
    geometry.measure(900000, 60);
    geometry.measure(1, 0);
    geometry.measure(2, 30);
    geometry.measure(3, 50);
    expect(geometry.learn(2, 3)).toBe(true);
    expect(geometry.estimate).toBe(40);
    expect(geometry.offset(3)).toBe(70);
    expect(geometry.offset(900001)).toBe(900001 * 40 - 20);
    expect(geometry.total).toBe(data.length * 40 - 20);
    geometry.measure(900000, 40);
    geometry.measure(5, 20);
    expect(geometry.learn(3, 5)).toBe(false);
    expect(geometry.offset(900001)).toBe(900001 * 40 - 60);
    expect(geometry.total).toBe(data.length * 40 - 60);
    expect(geometry.at(900001 * 40 - 61)).toBe(900000);
});

test("resolving a long fixed prefix whose deviations cancel stays fast and exact", () => {
    const length = 100_000;
    const data = Array.from({ length }, (_, i) => i);
    const create = (sizeOf: (i: number) => number | undefined) =>
        new Geometry({
            data,
            drawDistance: 0,
            estimatedItemSize: 50,
            getFixedItemSize: (_item, index) => sizeOf(index),
            keyExtractor: String,
        });
    // Alternating deviations sum to zero in most tree nodes after every second row.
    const alternating = create((i) => (i & 1 ? 60 : 40));
    const started = performance.now();
    alternating.resolveRows(80_000);
    alternating.resolveRows(95_600);
    // About 5 ms. Deleting cancelled sums made it take over 2 seconds.
    expect(performance.now() - started).toBeLessThan(1000);
    expect(alternating.offset(95_601)).toBe(95_601 * 50 - 10);

    // Outliers, collapsed and variable rows keep exact offsets.
    const declared = (i: number) =>
        i % 1009 === 7 ? undefined : i % 997 === 3 ? 0 : i % 499 === 5 ? 333 : i & 1 ? 60 : 40;
    const geometry = create(declared);
    geometry.resolveRows(80_000);
    geometry.resolveRows(95_600);
    geometry.measure(7, 70);
    const tops = [0];
    for (let i = 0; i < length; i++) tops.push(tops[i]! + (i === 7 ? 70 : i > 95_600 ? 50 : (declared(i) ?? 50)));
    for (const index of [0, 1, 3, 4, 7, 8, 1016, 1017, 40_000, 79_999, 80_000, 80_001, 95_600, 95_601, 99_999]) {
        expect(geometry.offset(index)).toBe(tops[index]!);
        if (tops[index + 1]! > tops[index]!) expect(geometry.at(tops[index]!)).toBe(index);
    }
    expect(geometry.total).toBe(tops[length]!);
});

test("a row owns its start offset when a fractional estimate rounds the search differently", () => {
    const length = 10000;
    const geometry = new Geometry({
        data: Array.from({ length }, (_, i) => i),
        estimatedItemSize: 224.889,
        keyExtractor: String,
    });
    for (let i = 0; i < length; i += 97) geometry.measure(i, 54.666666 + (i % 5) * 40);
    for (let i = 0; i < length; i++) {
        expect(geometry.at(geometry.offset(i))).toBe(i);
        expect(geometry.at(37.5 + geometry.offset(i) - 37.5)).toBe(i);
    }
});

test("refresh resolves sparse fixed positions with the current callback without reading a distant prefix", () => {
    const data = new Array<number>(1_000_000);
    const fixed = { data, estimatedItemSize: 50, getFixedItemSize: () => 25 };
    const old = new Geometry(fixed);
    old.resolve(300);
    old.resolve(800_000);
    const reads: number[] = [];
    const next = new Geometry({
        ...fixed,
        getFixedItemSize: (_item, i) => {
            reads.push(i);
            return i === 300 ? 40 : 60;
        },
    });
    next.reconcile(old, [], 0, true);
    expect(next.offset(800_000)).toBe(800_000 * 50 - 10);
    expect(next.total).toBe(50_000_000);
    expect(reads).toEqual([300, 800_000]);
});

test("resized array hints follow their keys but still require fresh measurements", () => {
    const inputs = { cross: 400, data: [1, 2, 3], estimatedItemSize: 50, keyExtractor: String };
    const old = new Geometry(inputs);
    old.measure(1, 80, "2");
    old.reflow({ ...inputs, cross: 300 });
    const next = new Geometry({ ...inputs, cross: 300, data: [2, 3, 1] });
    next.reconcile(old, [], 0, true);
    expect(next.offset(1)).toBe(80);
    expect(next.known(0)).toBeUndefined();
    expect(next.knownSizes.size).toBe(0);
    next.measure(0, 60, "2");
    expect(next.offset(1)).toBe(60);
    expect(next.known(0)).toBe(60);
});

type Row = { id: number; extra: number };
type Sizer = (item: Row, index: number, type: string) => number | undefined;
const byIndex: Sizer = (item, i, type) => 40 + (i % 3) * 10 + item.extra + (type === "tall" ? 7 : 0);
const byId: Sizer = ({ id, extra }) => (id & 1 ? 60 : 40) + extra;

// Sum the current callback over every row, as a fresh list would place them.
function exact(data: Row[], size: Sizer, columns: number, type?: (item: Row, i: number) => string) {
    const offsets = [0];
    let row = 0;
    for (let i = 0; i < data.length; i++) {
        row = Math.max(row, size(data[i], i, type?.(data[i], i) ?? "")!);
        if ((i + 1) % columns && i < data.length - 1) continue;
        for (let k = 0; k < columns; k++) offsets.push(offsets[offsets.length - 1]! + (k ? 0 : row));
        row = 0;
    }
    return (i: number) => (i >= data.length ? offsets.at(-1)! : offsets[Math.floor(i / columns) * columns]!);
}

const edits: Record<string, (data: Row[]) => Row[]> = {
    append: (data) => [...data, { extra: 0, id: data.length }],
    "append and update before the anchor": (data) => {
        const next = [...data, { extra: 0, id: data.length }];
        next[7] = { ...next[7]!, extra: 30 };
        return next;
    },
    // An odd count moves every grid row and changes each id parity.
    prepend: (data) => [{ extra: 12, id: -3 }, { extra: 0, id: -2 }, { extra: 0, id: -1 }, ...data],
    "remove from the head": (data) => data.slice(3),
    "replace every row": (data) => data.map((row) => ({ ...row, extra: 5 })),
    "swap two rows before the anchor": (data) => {
        const next = data.slice();
        [next[5], next[6]] = [next[6]!, next[5]!];
        return next;
    },
    "update near and far rows": (data) => {
        const next = data.slice();
        for (const i of [3, 240, 241, 5240]) next[i] = { ...next[i]!, extra: 25 };
        return next;
    },
};
const changes: Record<string, (inputs: Record<string, unknown>) => Record<string, unknown>> = {
    "a new size callback": (inputs) => ({
        ...inputs,
        getFixedItemSize: (item: Row, i: number) => 30 + (i % 2) * 20 + item.extra,
    }),
    "a new type callback": (inputs) => ({ ...inputs, getItemType: (_: Row, i: number) => (i % 5 ? "" : "tall") }),
    "new keys": (inputs) => ({ ...inputs, keyExtractor: (item: Row) => `k${item.id}` }),
    "same callbacks": (inputs) => inputs,
};

for (const columns of [1, 2]) {
    for (const [sizer, size] of Object.entries({ byId, byIndex })) {
        for (const [label, edit] of Object.entries(edits)) {
            for (const [change, adjust] of Object.entries(changes)) {
                test(`fixed ${sizer} offsets after a far seek and ${label} with ${change} in ${columns} column(s)`, () => {
                    const data = Array.from({ length: 10000 }, (_, id) => ({ extra: 0, id }));
                    const inputs = {
                        data,
                        estimatedItemSize: 50,
                        getFixedItemSize: size,
                        getItemType: (_: Row, i: number) => (i % 7 ? "" : "tall"),
                        keyExtractor: (item: Row) => String(item.id),
                        maintainVisibleContentPosition: true,
                        numColumns: columns,
                    };
                    const view = new Viewport<Row>();
                    view.update({ height: 500, inputs });
                    view.update({ target: { index: 9500 } });
                    view.update({ target: { index: 240 } });
                    const next = adjust({ ...inputs, data: edit(data) }) as typeof inputs;
                    view.update({ height: 500, inputs: next });
                    const offset = exact(next.data, next.getFixedItemSize, columns, next.getItemType);
                    const g = view.geometry;
                    // Rows below a prepend keep provisional sizes until a seek checks them.
                    if (label === "prepend") view.update({ target: { index: 9499 } });
                    for (const i of [0, 1, 2, 5, 6, 8, 239, 240, 241, 242, 243, 5241, 9000, 9499]) {
                        expect(g.offset(i)).toBe(offset(i));
                    }
                    expect(g.offset(view.start)).toBe(offset(view.start));
                    view.update({ target: { index: next.data.length - 1 } });
                    expect(g.total).toBe(offset(next.data.length));
                });
            }
        }
    }
}

for (const numColumns of [1, 2]) {
    test(`edits after a prepend only revisit confirmed fixed sizes (numColumns=${numColumns})`, () => {
        const data = Array.from({ length: 10_000 }, (_, id) => ({ extra: 0, id }));
        const inputs = {
            data,
            estimatedItemSize: 50,
            getFixedItemSize: byId,
            keyExtractor: (item: Row) => String(item.id),
            maintainVisibleContentPosition: true,
            numColumns,
        };
        const view = new Viewport<Row>();
        view.update({ height: 500, inputs });
        view.update({ target: { index: 9500 } });
        view.update({ target: { index: 240 } });
        const shifted = [{ extra: 0, id: -1 }, ...data];
        view.update({ height: 500, inputs: { ...inputs, data: shifted } });
        const appended = shifted.concat({ extra: 0, id: data.length });
        const edited = appended.slice();
        edited[242] = { extra: 30, id: 241 };
        edited[8000] = { extra: 90, id: 7999 };
        for (const items of [appended, edited]) {
            let reads = 0;
            const tracked = new Proxy(items, {
                get(array, key, receiver) {
                    if (typeof key === "string" && /^\d+$/.test(key)) reads++;
                    return Reflect.get(array, key, receiver);
                },
            });
            view.update({ height: 500, inputs: { ...inputs, data: tracked } });
            expect(reads).toBeLessThan(500);
        }
        expect(view.geometry.known(242)).toBe(90);
        view.update({ target: { index: 9200 } });
        const fresh = new Viewport<Row>();
        fresh.update({ height: 500, inputs: { ...inputs, data: edited } });
        fresh.update({ target: { index: 9200 } });
        expect(view.scroll).toBe(fresh.scroll);
        expect(view.geometry.known(8000)).toBe(150);
    });

    test(`appending after a fixed seek preserves visible keys (numColumns=${numColumns})`, () => {
        const data = Array.from({ length: 10_000 }, (_, id) => ({ id }));
        const calls: number[] = [];
        const inputs = {
            data,
            estimatedItemSize: 50,
            getFixedItemSize: () => 50,
            keyExtractor: (item: { id: number }, index: number) => {
                calls.push(index);
                return `${index}-${item.id}`;
            },
            numColumns,
        };
        const view = new Viewport<{ id: number }>();
        view.update({ height: 500, inputs });
        view.update({ target: { index: 9500 } });
        const original = view.frame.rows.map((row) => row.key);
        calls.length = 0;
        const next = [...data, { id: data.length }];
        view.update({ height: 500, inputs: { ...inputs, data: next } });
        expect(view.frame.rows.map((row) => row.key)).toEqual(original);
        expect(calls.length).toBeLessThanOrEqual(numColumns);

        const updated = next.slice();
        updated[9501] = { id: -1 };
        view.update({ height: 500, inputs: { ...inputs, data: updated } });
        expect(view.frame.rows.find((row) => row.index === 9501)?.key).toBe("9501--1");
        view.update({ height: 500, inputs: { ...inputs, data: [{ id: -2 }, ...updated] } });
        expect(view.frame.rows.find((row) => row.index === 9502)?.key).toBe("9502--1");
    });
}

test("a warm key cache keeps unchanged indices and drops replaced rows outside the measured window", () => {
    let calls = 0;
    const data = Array.from({ length: 10_000 }, (_, id) => ({ id }));
    const inputs = {
        data,
        estimatedItemSize: 50,
        getFixedItemSize: () => 50,
        keyExtractor: (item: { id: number }, index: number) => {
            calls++;
            return `${index}-${item.id}`;
        },
    };
    const geometry = new Geometry(inputs);
    for (let i = 0; i < 1000; i++) geometry.key(i, data[i], true);
    const next = [...data, { id: data.length }];
    next[500] = { id: -1 };
    calls = 0;
    expect(geometry.reuse({ ...inputs, data: next })).toBe(true);
    for (let i = 0; i < 1000; i++) expect(geometry.key(i)).toBe(`${i}-${next[i].id}`);
    expect(calls).toBe(1);
});

test("an unchanged fixed row keeps its size without calling the callback after an append", () => {
    const data = Array.from({ length: 100_000 }, (_, id) => ({ extra: 0, id }));
    let calls = 0;
    const inputs = {
        data,
        estimatedItemSize: 50,
        getFixedItemSize: (item: Row, i: number) => {
            calls++;
            return byIndex(item, i, "");
        },
        keyExtractor: (item: Row) => String(item.id),
    };
    const view = new Viewport<Row>();
    view.update({ height: 500, inputs });
    view.update({ target: { index: 95_000 } });
    const next = [...data, { extra: 0, id: -1 }];
    next[94_990] = { extra: 9, id: 94_990 };
    calls = 0;
    view.update({ height: 500, inputs: { ...inputs, data: next } });
    expect(calls).toBeLessThan(200);
    const offset = exact(next, byIndex, 1);
    expect(view.geometry.offset(95_000)).toBe(offset(95_000));
    expect(view.geometry.offset(94_990)).toBe(offset(94_990));
});

test("an in-place payload change with a new data version recomputes every fixed row", () => {
    const data = Array.from({ length: 1000 }, (_, id) => ({ extra: 0, id }));
    const inputs = { data, dataVersion: 1, estimatedItemSize: 50, getFixedItemSize: byId };
    const view = new Viewport<Row>();
    view.update({ height: 500, inputs });
    view.update({ target: { index: 900 } });
    const next = data.slice();
    next[10]!.extra = 40;
    next.push({ extra: 0, id: 1000 });
    view.update({ height: 500, inputs: { ...inputs, data: next, dataVersion: 2 } });
    expect(view.geometry.offset(900)).toBe(exact(next, byId, 1)(900));
});

test("an extraData change recomputes fixed rows whose callback reads it", () => {
    const data = Array.from({ length: 1000 }, (_, id) => ({ extra: 0, id }));
    const theme = { pad: 0 };
    const inputs = {
        data,
        estimatedItemSize: 50,
        extraData: 1,
        getFixedItemSize: (item: Row, i: number) => byIndex(item, i, "")! + theme.pad,
    };
    const view = new Viewport<Row>();
    view.update({ height: 500, inputs });
    view.update({ target: { index: 900 } });
    theme.pad = 3;
    const next = [...data, { extra: 0, id: 1000 }];
    view.update({ height: 500, inputs: { ...inputs, data: next, extraData: 2 } });
    expect(view.geometry.offset(900)).toBe(exact(next, (item, i) => byIndex(item, i, "")! + 3, 1)(900));
});

for (const columns of [1, 2]) {
    test(`growing a full fixed tree updates the new root and the last grid row in ${columns} column(s)`, () => {
        let calls = 0;
        const g = new Viewport<number>();
        const data = Array.from({ length: 8192 * columns - (columns - 1) }, (_, i) => i);
        const inputs = {
            data,
            estimatedItemSize: 50,
            getFixedItemSize: (n: number) => {
                calls++;
                return n % 2 === 0 ? 30 : 70;
            },
            numColumns: columns,
        };
        g.update({ height: 300, inputs });
        g.update({ target: { index: data.length - 1 } });
        calls = 0;
        g.update({ height: 300, inputs: { ...inputs, data: data.concat(data.length, data.length + 1) } });
        g.update({ target: { index: data.length + 1 } });
        expect(calls).toBeLessThan(100);
        expect(g.geometry.offset(8192 * columns)).toBe(8192 * (columns === 2 ? 70 : 50));
        expect(g.geometry.total).toBe(columns === 2 ? 8192 * 70 + 30 : 8192 * 50 + 100);
    });
    for (const count of [1, 301])
        test(`fixed seeks stay exact after prepending ${count} items to ${columns} column(s)`, () => {
            let calls = 0;
            const g = new Viewport<number>();
            const data = Array.from({ length: 5000 }, (_, i) => i);
            const inputs = {
                data,
                estimatedItemSize: 50,
                getFixedItemSize: (n: number, i: number) => {
                    calls++;
                    return n % 31 === 2 ? 0 : (n % 4) * 10 + (i % 3) * 7 + 30;
                },
                keyExtractor: String,
                maintainVisibleContentPosition: true,
                numColumns: columns,
            };
            g.update({ height: 300, inputs });
            g.update({ target: { index: 4444 } });
            g.update({ target: { index: 342 } });
            const next = { ...inputs, data: [...Array.from({ length: count }, (_, i) => 5004 + i), ...data] };
            const anchor = g.frame.rows.find((row) => row.index === 342)!;
            const before = anchor.top - g.scroll;
            calls = 0;
            g.update({ height: 300, inputs: next });
            expect(calls).toBeLessThanOrEqual(g.frame.rows.length * 4);
            expect(g.frame.rows.find((row) => row.key === anchor.key)!.top - g.scroll).toBe(before);
            for (const { index } of g.frame.rows)
                expect(g.geometry.known(index)).toBe(next.getFixedItemSize(next.data[index]!, index));
            expect(g.start).toBe(342 + count - ((342 + count) % columns));
            const fresh = new Viewport<number>();
            fresh.update({ height: 300, inputs: next });
            fresh.update({ target: { index: 4250 } });
            g.update({ target: { index: 4250 } });
            expect(g.scroll).toBe(fresh.scroll);
            expect(g.start).toBe(fresh.start);
            expect(g.geometry.known(20)).toBe(next.getFixedItemSize(next.data[20]!, 20));
        });
}

test("a visited row starts at its offset on both sides of the estimate for rows above the reader", () => {
    const data = Array.from({ length: 200 }, (_, i) => i);
    const geometry = new Geometry({ data, estimatedItemSize: 100, estimateFromRows: "visible", keyExtractor: String });
    for (let i = 60; i < 65; i++) geometry.measure(i, 50, String(i));
    expect(geometry.learn(60, 64)).toBe(true);
    // Rows before 60 keep the size that holds it in place. The others use the new average.
    geometry.hold(60, 6000);
    expect([geometry.size(59), geometry.size(65)]).toEqual([100, 50]);
    const visited: [number, number][] = [];
    geometry.visit(50, geometry.offset(90), (index, top) => visited.push([index, top]));
    expect(visited.length).toBeGreaterThan(35);
    for (const [index, top] of visited) expect(top).toBe(geometry.offset(index));
});

test("offsets stay exact as measurements and lookups move between distant rows", () => {
    const sizes = Array.from({ length: 1000 }, () => 40);
    const data = sizes.map((_, i) => i);
    const geometry = new Geometry({ data, estimatedItemSize: 40, keyExtractor: String });
    for (let step = 0; step < 400; step++) {
        const row = (step * 389) % 1000;
        sizes[row] = 20 + ((step * 7) % 90);
        geometry.measure(row, sizes[row], String(row));
        const index = (step * 617) % 1000;
        const top = sizes.slice(0, index).reduce((sum, size) => sum + size, 0);
        expect(geometry.offset(index)).toBe(top);
        expect(geometry.at(top)).toBe(index);
    }
});

test("offsets match a plain sum through measurements and edits that span many blocks", () => {
    let seed = 7;
    const int = (n: number) => {
        seed = (seed * 48271) % 2147483647;
        return seed % n;
    };
    let id = 0;
    const row = () => ({ key: `row-${id++}`, size: undefined as number | undefined });
    let rows = Array.from({ length: 4000 }, row);
    const dataSource = createDataSource({
        getItem: (index) => rows[index],
        getKey: (index) => rows[index].key,
        getLength: () => rows.length,
    });
    const geometry = new Geometry({ dataSource, estimatedItemSize: 40 });
    dataSource.subscribe(({ operations }) => geometry.edit(operations as Parameters<typeof geometry.edit>[0]));
    const measure = (index: number) => {
        rows[index].size = 20 + int(90);
        geometry.measure(index, rows[index].size!, rows[index].key);
    };
    // Leave gaps so some blocks start late and others are missing.
    for (let index = 0; index < rows.length; index += index % 500 < 420 ? 1 : 45) measure(index);
    for (let step = 0; step < 300; step++) {
        const index = int(rows.length);
        if (step % 3 === 0) {
            const deleteCount = Math.min(int(90), rows.length - index);
            const insertCount = int(90);
            rows = [
                ...rows.slice(0, index),
                ...Array.from({ length: insertCount }, row),
                ...rows.slice(index + deleteCount),
            ];
            dataSource.batch(() => {
                if (deleteCount) dataSource.remove(index, deleteCount);
                if (insertCount) dataSource.insert(index, insertCount);
            });
        } else measure(index);
        const target = int(rows.length);
        let top = 0;
        for (let i = 0; i < target; i++) top += rows[i].size ?? 40;
        expect(geometry.offset(target)).toBe(top);
        expect(geometry.at(top)).toBe(target);
    }
});

test("a tall final message does not inflate an otherwise accurate opening hint", () => {
    const g = new Geometry({
        data: new Array<number>(10000),
        estimatedItemSize: 60,
        estimateFromRows: "visible",
        initialScrollAtEnd: true,
    });
    for (let i = 9990; i < 9999; i++) g.measure(i, 60);
    g.measure(9999, 600);
    g.learn(9990, 9999, 600);
    expect(g.total).toBe(600540);
});

test("only nearby buffered browser rows inform an end opening", () => {
    const g = new Geometry({
        data: new Array<number>(100),
        estimatedItemSize: 40,
        estimateFromRows: "visible",
        initialScrollAtEnd: true,
    });
    g.measure(1, 900);
    for (let i = 96; i < 100; i++) g.measure(i, i < 98 ? 60 : 100);
    g.learn(98, 99, 600);
    expect(g.estimate).toBe(isNative ? 100 : 80);
});

test("a viewport-sized message and one regular row are not a representative sample", () => {
    const g = new Geometry({
        data: new Array<number>(119),
        estimatedItemSize: 60,
        estimateFromRows: "visible",
        initialScrollAtEnd: true,
    });
    g.measure(117, 60);
    g.measure(118, 600);
    g.learn(117, 118, 600);
    expect(g.total).toBe(7680);
});

if (isNative) {
    function learnEnd(hint: number, sizes: number[], visible: number) {
        const geometry = new Geometry({
            data: new Array<number>(100),
            estimatedItemSize: hint,
            estimateFromRows: "visible",
            initialScrollAtEnd: true,
        });
        geometry.measure(1, 900);
        sizes.forEach((size, index) => geometry.measure(100 - sizes.length + index, size));
        geometry.learn(100 - visible, 99, 600, true);
        return geometry.estimate;
    }

    test("native mixed openings include adjacent measurements without crossing gaps", () => {
        expect(learnEnd(60, [50, 90, 70, 110], 3)).toBe(80);
        expect(learnEnd(60, [250, 80, 80, 80], 3)).toBe(80);
    });

    test("a high hint needs more than one tall row of evidence to come down", () => {
        expect(learnEnd(120, [60, 60, 180, 60], 4)).toBe(120);
        expect(learnEnd(120, [60, 60, 60, 60, 60, 60, 180], 7)).toBeCloseTo(660 / 8);
    });
}
