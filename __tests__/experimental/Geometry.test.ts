import { PrefixLayoutStore } from "@/core/PrefixLayoutStore";
import { RowLayoutStore } from "@/core/RowLayoutStore";
import { Geometry } from "@/experimental/Geometry";
import { expect, test } from "bun:test";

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
            geometry.visit(geometry.at(start), start + 150, (...values) => rows.push(values));
            expect(rows).toEqual(expected);
        }
    });
}

test("a sparse list can seek beyond the signed 32-bit boundary without allocating the intervening rows", () => {
    const data = new Array<number>(2 ** 31 + 100);
    const geometry = new Geometry({ data, drawDistance: 0, estimatedItemSize: 40, keyExtractor: String });
    geometry.measure(2 ** 31 - 1, 100);
    expect(geometry.at(2 ** 31 * 40 + 59)).toBe(2 ** 31 - 1);
    expect(geometry.offset(2 ** 31)).toBe(2 ** 31 * 40 + 60);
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
    alternating.resolveTarget(80_000);
    alternating.resolveTarget(95_600);
    expect(performance.now() - started).toBeLessThan(250);
    expect(alternating.offset(95_601)).toBe(95_601 * 50 - 10);

    // Outliers, collapsed and variable rows keep exact offsets.
    const declared = (i: number) =>
        i % 1009 === 7 ? undefined : i % 997 === 3 ? 0 : i % 499 === 5 ? 333 : i & 1 ? 60 : 40;
    const geometry = create(declared);
    geometry.resolveTarget(80_000);
    geometry.resolveTarget(95_600);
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
    expect(next.snapshot().sizes.size).toBe(0);
    next.measure(0, 60, "2");
    expect(next.offset(1)).toBe(60);
    expect(next.known(0)).toBe(60);
});
