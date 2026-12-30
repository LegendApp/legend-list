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
        for (const split of [false, true]) {
            const v = macChat({ estimatedItemSize: estimate });
            if (split) {
                const last = v.frame.rows.find((r) => r.last)!;
                v.update({ frame: v.frame, measurements: [[last, 40]] });
            }
            v.update({ frame: v.frame, measurements: v.frame.rows.map((r) => [r, 40]) });
            expect(v.geometry.total).toBe(400000);
        }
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

test.each(["opening", "expired", "appended", "newest measured"])(
    "the opening estimate belongs only to the original rows (%s)",
    (phase) => {
        const items = data.slice(0, 8);
        const v = macChat({ data: items }, 320);
        const measure = (index: number, height: number) => {
            const row = v.frame.rows.find((r) => r.index === index)!;
            v.update({ frame: v.frame, measurements: [[row, height]] });
        };
        const append = () => v.update({ height: v.height, inputs: { ...v.inputs, data: [...items, 8] } });
        v.update({ frame: v.frame, measurements: v.frame.rows.filter((r) => !r.last).map((r) => [r, 30]) });
        expect(v.geometry.size(7)).toBe(110);
        if (phase === "opening" || phase === "expired") {
            if (phase === "expired") v.opening = 0;
            measure(7, 110);
            expect(v.geometry.total).toBe(320);
            append();
        } else {
            append();
            expect(v.geometry.total).toBe(360);
            if (phase === "newest measured") {
                measure(8, 40);
                expect(v.geometry.size(7)).toBe(110);
            }
            measure(7, 110);
        }
        expect(v.geometry.total).toBe(360);
        expect(v.geometry.size(8)).toBe(40);
    },
);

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

function mobileChat(options: Partial<ListInputs<number>>) {
    const v = new Viewport<number>();
    const inputs: ListInputs<number> = {
        data,
        drawDistance: 500,
        estimatedItemSize: 100,
        estimateFromRows: "visible",
        initialScrollAtEnd: true,
        ios: true,
        keyExtractor: String,
        maintainScrollAtEnd: true,
        native: true,
        synchronous: true,
        ...options,
    };
    v.drawLimit = 0;
    v.update({ height: 600, inputs });
    const fill = (rowHeight: number) => {
        const { frame } = v;
        const rows = frame.rows.filter((r) => v.geometry.needsSize(r));
        expect(rows.length).toBeGreaterThan(0);
        v.update({ frame, measurements: rows.map((r) => [r, rowHeight]) });
    };
    fill(120);
    const widen = () => {
        v.drawLimit = Infinity;
        v.relayout({ suppressFollow: true });
        fill(200);
    };
    return { inputs, v, widen };
}

test.each([
    [true, true],
    [true, false],
    [false, true],
    [false, false],
])("preserve the measured end as the buffer fills (iOS %s, index target %s)", (ios, indexTarget) => {
    const { v, widen } = mobileChat({
        initialScrollAtEnd: !indexTarget,
        initialScrollIndex: indexTarget ? { index: data.length - 1, viewPosition: 1 } : undefined,
        ios,
    });
    const first = v.scroll;
    expect(first).toBe(120 * data.length - 600);
    widen();
    expect(v.endOffset).toBeCloseTo(first, 5);
    expect(v.scroll).toBeCloseTo(first, 5);
    const last = v.frame.rows.find((r) => r.last)!;
    v.update({ frame: v.frame, measurements: [[last, 160]] });
    expect(v.endOffset).toBeCloseTo(first + 40, 5);
});

test.each(["expired", "opted out", "async", "scrolled", "seek", "append"])("keep absolute offsets for %s", (state) => {
    const { v, inputs, widen } = mobileChat({
        maintainScrollAtEnd: state === "opted out" ? { on: { itemLayout: false } } : true,
        synchronous: state !== "async",
    });
    const start = v.scroll;
    if (state === "expired") v.opening = 0;
    if (state === "scrolled") v.update({ observed: start - 200 });
    if (state === "seek") v.update({ target: { index: 5000, viewPosition: 0 } });
    if (state === "append") v.update({ height: 600, inputs: { ...inputs, data: [...data, 10000] } });
    const prior = v.scroll;
    widen();
    if (state === "seek") expect(v.geometry.offset(5000) - v.scroll).toBeCloseTo(0, 4);
    else if (state === "scrolled") expect(v.scroll).toBeCloseTo(prior, 4);
    else expect(v.endOffset).toBeGreaterThan(start + 100);
});

test.each([
    [10, -50, 0],
    [11, 0, 0],
    [49, 0, 0],
    // A short scroll reuses the mounted rows.
    [10, -50, 5],
    [49, 0, 5],
])("a row cut off by %i pt that collapses moves the rows below by %i pt (after a %i pt scroll)", (cut, moved, step) => {
    const v = new Viewport<number>();
    v.update({
        height: 400,
        inputs: {
            data,
            drawDistance: 250,
            estimatedItemSize: 50,
            keyExtractor: String,
            maintainVisibleContentPosition: true,
            native: true,
        },
    });
    v.drawLimit = Infinity;
    v.update({ frame: v.frame, measurements: v.frame.rows.map((row) => [row, 50]) });
    v.update({ observed: 100 + cut - step });
    v.update({ frame: v.frame, measurements: v.frame.rows.map((row) => [row, 50]) });
    if (step) v.update({ observed: 100 + cut });
    const position = () => v.geometry.offset(8) - v.scroll;
    const before = position();
    v.update({ frame: v.frame, measurements: [[v.frame.rows.find((row) => row.index === 2)!, 0]] });
    expect(position() - before).toBe(moved);
});

test("a growing reply above a typing indicator leaves the screen to an animated follow", () => {
    const v = new Viewport<number>();
    const heights = [50, 50, 800, 30];
    v.update({
        height: 500,
        inputs: {
            data: [0, 1, 2, 3],
            drawDistance: 250,
            estimatedItemSize: 50,
            keyExtractor: String,
            maintainScrollAtEnd: { animated: true },
            maintainVisibleContentPosition: true,
        },
    });
    v.drawLimit = Infinity;
    v.update({ frame: v.frame, measurements: v.frame.rows.map((row) => [row, heights[row.index]!]) });
    v.update({ observed: 430 });
    v.opening = 0;
    v.animate = undefined;
    v.update({ frame: v.frame, measurements: [[v.frame.rows.find((row) => row.index === 2)!, 900]] });
    expect(v.scroll).toBe(430);
    expect(v.animate as unknown).toEqual({ end: true });
});

test("a cut-off row without a fixed size keeps the fixed rows below it still", () => {
    const v = new Viewport<number>();
    v.drawLimit = Infinity;
    v.update({
        height: 400,
        inputs: {
            data,
            drawDistance: 250,
            estimatedItemSize: 50,
            getFixedItemSize: (item) => (item === 5 ? undefined : 50),
            keyExtractor: String,
            maintainVisibleContentPosition: true,
        },
    });
    v.update({ frame: v.frame, measurements: v.frame.rows.map((row) => [row, 50]) });
    v.update({ observed: 280 });
    const before = v.geometry.offset(6) - v.scroll;
    v.update({ frame: v.frame, measurements: [[v.frame.rows.find((row) => row.index === 5)!, 0]] });
    expect(v.geometry.offset(6) - v.scroll).toBe(before);
});
