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

function macChat(overrides: Partial<ListInputs<number>> = {}, height = 569) {
    const v = new Viewport<number>();
    v.drawLimit = 50;
    const inputs: ListInputs<number> = {
        data,
        drawDistance: 400,
        estimatedItemSize: 40,
        estimateFromRows: "visible",
        initialScrollAtEnd: true,
        keyExtractor: String,
        maintainScrollAtEnd: true,
        native: true,
        recycleItems: true,
        showImmediately: true,
        synchronous: "macos",
        ...overrides,
    };
    v.update({ height, inputs });
    return v;
}

test.each([1, 6])("a synchronous macOS chat opening with %i messages per row keeps the first end offset", (count) => {
    const v = macChat({ estimatedItemSize: 40 * count });
    const end = v.scroll;
    const height = (i: number) => count * (35 + (i % 4));
    function measure() {
        const { frame } = v;
        const rows = frame.rows.filter((row) => v.geometry.needsSize(row));
        expect(rows.length).toBeGreaterThan(0);
        v.update({ frame, measurements: rows.map((row) => [row, height(row.index)]) });
        expect(v.queuedEnd).toBeFalsy();
        expect(v.scroll).toBeCloseTo(end, 5);
        expect(v.endOffset).toBeCloseTo(end, 5);
        expect(v.geometry.offset(data.length - 1)).toBeCloseTo(end + v.height - height(data.length - 1), 5);
    }
    measure();
    v.drawLimit = Infinity;
    v.relayout({ suppressFollow: true });
    measure();
    const last = v.frame.rows.find((r) => r.index === data.length - 1)!;
    v.update({ frame: v.frame, measurements: [[last, height(last.index) + 20]] });
    expect(v.endOffset).toBeCloseTo(end + 20, 5);
});

test("a growing row and new overscan measurements contribute only the real growth to the opening end", () => {
    const v = macChat({ data: data.slice(0, 20) }, 120);
    const end = v.endOffset;
    const last = v.frame.rows.find((r) => r.last)!;
    v.update({ frame: v.frame, measurements: [[last, 30]] });
    expect(v.endOffset).toBeCloseTo(end, 6);
    const { frame } = v;
    v.update({ frame, measurements: frame.rows.map((r) => [r, r.last ? 60 : 35]) });
    expect(v.endOffset).toBeCloseTo(end + 30, 6);
    expect(v.geometry.offset(19)).toBeCloseTo(end + 30 + 120 - 60, 6);
});

test("a fully measured chat and a very inaccurate hint use the measured extent", () => {
    const short = macChat({ data: data.slice(0, 8) });
    short.update({ frame: short.frame, measurements: short.frame.rows.map((r) => [r, 30]) });
    expect(short.geometry.total).toBe(240);
    expect(short.scroll).toBe(0);
    for (const estimate of [6, 240]) {
        const v = macChat({ estimatedItemSize: estimate });
        v.update({ frame: v.frame, measurements: v.frame.rows.map((r) => [r, 40]) });
        expect(v.geometry.total).toBe(400000);
    }
});

test("a tall last row can keep its opening offset without a sample of multiple items", () => {
    const v = macChat({ estimatedItemSize: 640 });
    const last = v.frame.rows.find((r) => r.last)!;
    const end = v.scroll;
    v.update({ frame: v.frame, measurements: [[last, 800]] });
    expect(v.endOffset).toBeCloseTo(end, 5);
    expect(v.geometry.offset(last.index)).toBeCloseTo(end + v.height - 800, 5);
});

test("later appends use real size corrections even before the first gesture", () => {
    const v = macChat();
    v.update({ frame: v.frame, measurements: v.frame.rows.map((r) => [r, 40]) });
    v.update({ height: v.height, inputs: { ...v.inputs, data: [...data, data.length] } });
    v.update({ target: { end: true } });
    const last = v.frame.rows.find((r) => r.last)!;
    const end = v.endOffset;
    v.update({ frame: v.frame, measurements: [[last, 70]] });
    expect(v.endOffset).toBeCloseTo(end + 30, 5);
});

test("other opening and following policies still correct the scroll extent", () => {
    for (const opt of [
        { showImmediately: false },
        { synchronous: true },
        { maintainScrollAtEnd: { on: { itemLayout: false } } },
    ]) {
        const v = macChat(opt);
        v.update({ frame: v.frame, measurements: v.frame.rows.map((r) => [r, 35]) });
        expect(v.geometry.total).toBeCloseTo(350000, 5);
    }
});
