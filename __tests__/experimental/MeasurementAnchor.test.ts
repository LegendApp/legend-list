import { type ListInputs, Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";

const data = Array.from({ length: 10000 }, (_, i) => i);
const sizes = [36, 88, 64, 40, 100, 72, 68, 44];
const size = (i: number) => (i % 7 === 0 ? 420 : sizes[i % 8]!);

function settle(v: Viewport<number>) {
    for (let i = 0; i < 20; i++) {
        const { frame } = v;
        const rows = frame.rows.filter((row) => v.geometry.needsSize(row));
        if (!rows.length) return;
        v.update({ frame, measurements: rows.map((row) => [row, size(row.index)]) });
    }
    throw new Error("the list did not settle");
}

function open(initialScrollIndex = 5000) {
    const v = new Viewport<number>();
    const inputs: ListInputs<number> = {
        data,
        drawDistance: 250,
        estimatedItemSize: 100,
        estimateFromRows: true,
        initialScrollIndex: { index: initialScrollIndex, viewPosition: 0.5 },
        ios: true,
        keyExtractor: String,
        maintainVisibleContentPosition: true,
        native: true,
        recycleItems: true,
    };
    v.update({ height: 600, inputs });
    v.drawLimit = Infinity;
    settle(v);
    return v;
}

test.each([196, -196])("new measurements keep the reading position during a %i pt scroll deep in a list", (step) => {
    const v = open();
    // The exact sizes give us a second way of locating the visible content.
    const prefix = [0];
    for (let i = 0; i < data.length; i++) prefix.push(prefix[i]! + size(i));
    const shown = () => prefix[v.start]! + v.scroll - v.geometry.offset(v.start);
    const start = shown();
    for (let i = 1; i <= 20; i++) {
        const to = v.scroll + step;
        v.update({ observed: to });
        settle(v);
        expect(shown()).toBeCloseTo(start + step * i, 4);
        expect(v.scroll).toBeCloseTo(to, 4);
    }
    expect(v.geometry.known(0)).toBeUndefined();
});

test("a resized row above the reader still shifts the live offset by the actual change", () => {
    const v = open();
    v.update({ observed: v.scroll - 196 });
    settle(v);
    const row = v.frame.rows.find((r) => r.index === v.start - 1)!;
    const before = v.scroll;
    const measured = v.geometry.size(row.index);
    v.update({ frame: v.frame, measurements: [[row, measured + 40]] });
    expect(v.scroll).toBeCloseTo(before + 40, 4);
});

test("the estimated total still learns when the rows above the reader are all measured", () => {
    const v = open(0);
    for (let i = 0; i < 10; i++) {
        v.update({ observed: v.scroll + 110 });
        settle(v);
    }
    let sum = 0;
    let count = 0;
    for (let i = 0; i < data.length; i++) {
        const height = v.geometry.known(i);
        if (height !== undefined) {
            sum += height;
            count++;
        }
    }
    expect(v.geometry.estimate).toBeCloseTo(sum / count, 4);
});

test("synchronous macOS can read older messages without correcting each wheel step", () => {
    const v = new Viewport<number>();
    v.update({
        height: 569,
        inputs: {
            data,
            drawDistance: 400,
            estimatedItemSize: 100,
            estimateFromRows: "visible",
            initialScrollAtEnd: true,
            keyExtractor: String,
            maintainScrollAtEnd: true,
            native: true,
            recycleItems: true,
            synchronous: "macos",
        },
    });
    v.drawLimit = Infinity;
    settle(v);
    // AppKit follows the new end after the initial measurement commit.
    v.update({ target: { end: true } });
    settle(v);
    const end = v.scroll;
    const bottom = v.geometry.total;
    // Use actual heights below the reader to catch an anchor moving inside an unchanged extent.
    const fromEnd = (index: number) => {
        let total = 0;
        for (let i = index; i < data.length; i++) total += size(i);
        return total;
    };
    for (const step of [-40, -200, 200, 40]) {
        for (let i = 0; i < 12; i++) {
            const next = v.scroll + step;
            v.update({ observed: next });
            settle(v);
            expect(v.scroll).toBeCloseTo(next, 4);
            expect(v.geometry.total).toBeCloseTo(bottom, 4);
            expect(v.geometry.offset(v.start) - v.scroll).toBeCloseTo(bottom - next - fromEnd(v.start), 4);
        }
    }
    expect(v.scroll).toBeCloseTo(end, 4);
    const row = v.frame.rows.find((r) => r.index === v.start - 1)!;
    v.update({ frame: v.frame, measurements: [[row, size(row.index) + 40]] });
    expect(v.scroll).toBeCloseTo(end + 40, 4);
});
