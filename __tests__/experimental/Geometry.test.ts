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
