import { isNative } from "@/experimental/host";
import { type ListInputs, Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";

function open(packed: boolean, n = 1200, numColumns = 3, drawDistance = 1000) {
    const v = new Viewport<number>();
    const inputs: ListInputs<number> = {
        columnWrapperStyle: { rowGap: 7 },
        data: Array.from({ length: n }, (_, i) => i),
        drawDistance,
        estimatedItemSize: 100,
        estimateFromRows: "visible",
        initialScrollAtEnd: true,
        keyExtractor: String,
        maintainScrollAtEnd: true,
        maintainVisibleContentPosition: true,
        numColumns,
        overrideItemLayout: packed
            ? (layout, item) => {
                  layout.span = item % 7 === 0 ? 3 : item % 5 === 0 ? 2 : 1;
              }
            : undefined,
    };
    v.drawLimit = 50;
    v.update({ height: 600, inputs });
    const sizes = new Map<number, number>();
    const measure = (indices: number[], size: (i: number) => number) => {
        const frame = v.frame;
        const measurements = indices.map((i) => {
            const row = frame.rows.find((r) => r.index === i)!;
            const h = size(i);
            sizes.set(i, h);
            return [row, h] as [typeof row, number];
        });
        v.update({ frame, measurements });
    };
    function fill(step: number, reverse = false) {
        let moves = 0;
        for (let c = 0; c < 200; c++) {
            const rows = v.frame.rows.filter((r) => v.geometry.needsSize(r)).map((r) => r.index);
            if (!rows.length) return moves;
            if (reverse) rows.reverse();
            const old = v.scroll;
            measure(rows.slice(0, step), (i) => [50, 130, 200, 80, 155][i % 5]);
            if (Math.abs(v.scroll - old) > 0.01) moves++;
        }
        throw new Error("unstable");
    }
    fill(100);
    return { fill, inputs, measure, sizes, v };
}
for (const packed of [false, true])
    for (const reverse of [false, true])
        for (const step of [1, 3, 100]) {
            test(`absorb grid opening measurements ${[packed, reverse, step]}`, () => {
                const { v, fill, measure, sizes } = open(packed);
                v.drawLimit = Infinity;
                v.relayout({ suppressFollow: true });
                const moves = fill(step, reverse);
                const first = v.geometry.first(v.geometry.row(1199));
                const inRow = Array.from({ length: 1200 - first }, (_, i) => first + i);
                const max = () => Math.max(...inRow.map((i) => sizes.get(i)!));
                const oldHeight = max(),
                    oldOffset = v.endOffset;
                measure(inRow, (i) => (i === 1199 ? 220 : 215));
                expect(v.endOffset - oldOffset).toBeCloseTo(220 - oldHeight, 5);
                if (inRow.length > 1) {
                    const unchanged = v.endOffset;
                    measure([first], () => 120);
                    expect(v.endOffset).toBeCloseTo(unchanged, 5);
                }
                expect(v.scroll).toBeCloseTo(v.endOffset, 5);
                expect(moves).toBe(0);
            });
        }
for (const packed of [false, true])
    test(`absorb grid measurements while scrolling backward ${packed}`, () => {
        const { v, fill } = open(packed);
        v.drawLimit = Infinity;
        v.relayout({ suppressFollow: true });
        fill(100);
        let moves = 0;
        for (let j = 0; j < 60; j++) {
            const target = v.scroll - 166;
            v.update({ observed: target });
            moves += fill(1);
        }
        expect(moves).toBe(0);
    });
for (const packed of [true, false]) {
    test(`measured positions through reversals ${packed}`, () => {
        const { v, fill, sizes } = open(packed);
        const g = v.geometry;
        v.drawLimit = Infinity;
        v.relayout({ suppressFollow: true });
        fill(3);
        const height = (r: number) =>
            Math.max(...Array.from({ length: g.first(r + 1) - g.first(r) }, (_, i) => sizes.get(g.first(r) + i)!));
        const initial = v.scroll;
        let travel = 0;
        for (const step of [...Array(40).fill(-145), ...Array(20).fill(145), ...Array(30).fill(-190)]) {
            v.update({ observed: v.scroll + step });
            travel += step;
            fill(1, true);
            let fromBottom = g.total;
            for (let r = g.row(1199); r >= g.row(v.start); r--) {
                fromBottom -= height(r);
                expect(g.offset(g.first(r))).toBeCloseTo(fromBottom, 5);
                fromBottom -= 7;
            }
            expect(v.scroll).toBeCloseTo(initial + travel, 5);
        }
    });
    test(`no remaining unknown rows ${packed}`, () => {
        const { v, fill, sizes } = open(packed, 31, 3, 4000);
        v.drawLimit = Infinity;
        v.relayout({ suppressFollow: true });
        fill(1);
        const g = v.geometry;
        const rows = g.row(30) + 1;
        let total = 0;
        for (let r = 0; r < rows; r++)
            total += Math.max(
                ...Array.from({ length: g.first(r + 1) - g.first(r) }, (_, i) => sizes.get(g.first(r) + i)!),
            );
        expect(g.total).toBeCloseTo(total + 7 * (rows - 1), 5);
        expect(v.scroll).toBeCloseTo(v.endOffset, 5);
    });
    test(`partial append ${packed}`, () => {
        const { v, inputs, fill } = open(packed, 1199);
        v.drawLimit = Infinity;
        v.relayout({ suppressFollow: true });
        fill(1);
        const old = v.endOffset;
        const prior = v.geometry.row(1198);
        const height = v.geometry.total - v.geometry.offset(1198);
        const data = Array.from({ length: 1200 }, (_, i) => i);
        v.update({ height: 600, inputs: { ...inputs, data } });
        fill(1);
        expect(v.scroll).toBeCloseTo(v.endOffset, 5);
        const g = v.geometry;
        const change = g.row(1199) === prior ? Math.max(0, 155 - height) : 155 + 7;
        expect(v.endOffset - old).toBeCloseTo(change, 5);
        for (const row of v.frame.rows) expect(row.top).toBeCloseTo(g.offset(row.index), 4);
    });
}

test("only web absorbs the opening buffer without synchronous scrolling", () => {
    const { v, fill, measure, sizes } = open(false, 119, 1);
    expect(v.geometry.sampled).toBe(true);
    const end = v.endOffset;
    v.drawLimit = Infinity;
    v.relayout({ suppressFollow: true });
    expect(v.frame.rows.some((row) => v.geometry.needsSize(row))).toBe(true);
    const moves = fill(1);
    if (isNative) {
        expect(moves).toBeGreaterThan(0);
        expect(v.scroll).toBeCloseTo(v.endOffset, 5);
        return;
    }
    expect(moves).toBe(0);
    expect(v.scroll).toBeCloseTo(end, 5);
    measure([118], () => sizes.get(118)! + 40);
    expect(v.scroll).toBeCloseTo(end + 40, 5);
});

test("recreating a span callback preserves adjusted rows", () => {
    const { v, inputs, fill } = open(true);
    v.drawLimit = Infinity;
    v.relayout({ suppressFollow: true });
    fill(1);
    const end = v.endOffset;
    v.update({
        height: 600,
        inputs: {
            ...inputs,
            data: [...inputs.data!],
            overrideItemLayout: (...args) => inputs.overrideItemLayout!(...args),
        },
    });
    fill(1);
    expect(v.endOffset).toBeCloseTo(end, 5);
});

function estimateGrid(size: (i: number) => number) {
    const v = new Viewport<number>();
    v.drawLimit = 50;
    v.update({
        height: 600,
        inputs: {
            data: Array.from({ length: 120 }, (_, i) => i),
            drawDistance: 1000,
            estimatedItemSize: 100,
            estimateFromRows: "visible",
            initialScrollAtEnd: true,
            maintainScrollAtEnd: true,
            numColumns: 2,
        },
    });
    const frame = v.frame;
    v.update({
        frame,
        measurements: frame.rows.map((row) => [row, size(row.index)]),
    });
    return v.geometry.total;
}
test("estimate the opening grid from row maxima, not individual cells", () => {
    expect(estimateGrid((i) => (i % 2 ? 150 : 50))).toBe(60 * 150);
});
test("a lone tall cell cannot inflate the estimates above the screen", () => {
    expect(estimateGrid((i) => (i === 119 ? 650 : 100))).toBe(60 * 100 + 550);
});
