import { createDataSource } from "@/data-source";
import { Geometry } from "@/experimental/Geometry";
import { type ListInputs, Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";

const height = 600;
const base = [36, 88, 64, 40, 100, 72, 68, 44];
const plain = (id: number) => base[Math.abs(id) % 8]!;
const shapes: Record<string, (id: number) => number> = {
    even: plain,
    giants: (id) => (id % 40 === 20 ? 3000 : plain(id)),
    heavy: (id) => Math.min(6000, 30 / Math.sqrt(((Math.imul(id ^ (id >>> 7), 2654435761) >>> 0) + 1) / 2 ** 32)),
    ramp: (id) => 20 + id * 0.03,
    step: (id) => (id < 5000 ? 40 : 200),
    tall: (id) => (id % 7 ? plain(id) : 420),
};

function open(size: (id: number) => number, index: number, inputs: Partial<ListInputs<number>> = {}) {
    const v = new Viewport<number>();
    const current: ListInputs<number> = {
        data: Array.from({ length: 10_000 }, (_, i) => i),
        drawDistance: 250,
        estimatedItemSize: 100,
        estimateFromRows: true,
        initialScrollIndex: { index, viewPosition: 0.5 },
        keyExtractor: String,
        maintainVisibleContentPosition: true,
        ...inputs,
    };
    const grown = new Map<number, number>();
    const measured = (id: number) => grown.get(id) ?? size(id);
    function settle() {
        for (let pass = 0; pass < 60; pass++) {
            const { frame } = v;
            const rows = frame.rows.filter((row) => v.geometry.needsSize(row));
            if (!rows.length) return;
            v.update({ frame, measurements: rows.map((row) => [row, measured(row.item!)]) });
        }
        throw new Error("the list did not settle");
    }
    // Where each visible row is on screen.
    function shown() {
        const rows = v.frame.rows.filter(
            (row) => row.top + measured(row.item!) > v.scroll + 0.01 && row.top < v.scroll + height - 0.01,
        );
        return new Map(rows.map((row) => [row.item!, row.top - v.scroll]));
    }
    // One finger step. Returns how far the list moved the native offset by itself.
    function drag(by: number) {
        const before = shown();
        const from = v.scroll;
        const to = Math.max(0, Math.min(v.endOffset, from + by));
        v.update({ observed: to });
        settle();
        const now = shown();
        for (const [id, top] of before) if (now.has(id)) expect(now.get(id)! - top).toBeCloseTo(from - to, 3);
        return Math.abs(v.scroll - to);
    }
    function edit(data: number[]) {
        current.data = data;
        v.update({ height, inputs: { ...current } });
        settle();
    }
    v.update({ height, inputs: current });
    v.drawLimit = Infinity;
    settle();
    v.landing = undefined;
    const actual = () => current.data!.reduce((sum, id) => sum + measured(id), 0);
    return { actual, drag, edit, grown, inputs: current, settle, shown, v };
}

for (const estimateFromRows of [true, "visible"] as const) {
    // An app that supplies an estimate gets one visible sample instead of a running average.
    const inputs = { estimatedItemSize: estimateFromRows === true ? 100 : 60, estimateFromRows };
    test.each(Object.keys(shapes))(
        `%s rows never correct the offset mid-list with estimateFromRows ${estimateFromRows}`,
        (name) => {
            const { drag, v } = open(shapes[name]!, 5000, inputs);
            for (let step = 0; step < 240; step++) expect(drag(step % 60 < 45 ? -190 : 170)).toBeLessThan(0.01);
            expect(v.geometry.known(0)).toBeUndefined();
        },
    );
}

test.each(Object.keys(shapes))("%s rows keep a bounded length all the way to the start", (name) => {
    const { actual, drag, v } = open(shapes[name]!, 1500);
    const real = actual();
    for (let step = 0; step < 3000 && v.scroll > 0; step++) {
        // One correction can be a row's own error, never the whole prefix.
        expect(drag(-230)).toBeLessThan(6000);
        expect(v.frame.total).toBeLessThan(real * 3);
    }
    expect(v.scroll).toBe(0);
    expect(v.geometry.offset(0)).toBe(0);
    expect(v.frame.rows[0]!.index).toBe(0);
});

test.each(["even", "tall", "giants", "step"])(
    "edits above %s rows keep the rows on screen and owe no more than before",
    (name) => {
        const { drag, edit, inputs, shown, v } = open(shapes[name]!, 5000);
        for (let step = 0; step < 60; step++) drag(-190);
        for (const [index, removed, added] of [
            [100, 0, 5],
            [100, 5, 0],
            [0, 0, 1],
            [0, 1, 0],
        ] as const) {
            const before = shown();
            const from = v.scroll;
            const data = [...inputs.data!];
            data.splice(index, removed, ...Array.from({ length: added }, (_, i) => 20_000 + i));
            edit(data);
            const now = shown();
            for (const [id, top] of before) expect(now.get(id)!).toBeCloseTo(top, 3);
            // A new row has the average size, whatever the rows around it owe.
            expect(v.scroll - from).toBeCloseTo((added - removed) * v.geometry.estimate, 2);
        }
    },
);

test("an append after a prepend extends the measured index in place", () => {
    const { drag, edit, inputs, v } = open(shapes.tall!, 5000, {
        estimatedItemSize: 60,
        estimateFromRows: "visible",
        initialScrollIndex: 0,
    });
    for (let step = 0; step < 5; step++) drag(190);
    edit([-2, -1, ...inputs.data!]);
    const { geometry } = v;
    const known = geometry.known(v.start)!;
    expect(known).toBeGreaterThan(0);
    for (let id = 20_000; id < 20_003; id++) {
        edit([...inputs.data!, id]);
        expect(v.geometry).toBe(geometry);
        expect(geometry.known(v.start)).toBe(known);
    }
});

test.each([
    ["removed", 0],
    ["replaced", 1500],
] as const)("rows %s above the reader leave the average size below", (_name, inserted) => {
    let rows = Array.from({ length: 4000 }, (_, i) => i);
    const source = createDataSource<number>({
        getItem: (index) => rows[index]!,
        getKey: (index) => String(rows[index]),
        getLength: () => rows.length,
    });
    const { drag, shown, v } = open((id) => (id < 2000 ? 40 : 200), 2010, { data: undefined, dataSource: source });
    for (let step = 0; step < 40; step++) drag(-150);
    const { estimate } = v.geometry;
    // The rows above owe the difference from the average.
    expect(v.geometry.size(0)).not.toBeCloseTo(estimate, 1);
    const before = shown();
    const stop = source.subscribe((edit) => v.mutate(source, edit));
    rows = [...Array.from({ length: inserted }, (_, i) => 10_000 + i), ...rows.slice(1500)];
    source.batch(() => {
        source.remove(0, 1500);
        if (inserted) source.insert(0, inserted);
    });
    stop();
    for (const [id, top] of before) expect(shown().get(id)!).toBeCloseTo(top, 3);
    expect(v.geometry.length).toBe(rows.length);
    const below = rows.indexOf(2200);
    expect(v.geometry.known(below)).toBeUndefined();
    expect(v.geometry.size(below)).toBe(v.geometry.estimate);
});

test("a new data version keeps the length and the rows on screen", () => {
    const { drag, inputs, settle, shown, v } = open(shapes.step!, 5010, {
        estimatedItemSize: 60,
        estimateFromRows: "visible",
    });
    for (let step = 0; step < 40; step++) drag(-150);
    const before = shown();
    const { total } = v.frame;
    for (let dataVersion = 1; dataVersion < 4; dataVersion++) {
        v.update({ height, inputs: { ...inputs, dataVersion } });
        settle();
        expect(v.frame.total).toBeCloseTo(total, 3);
        for (const [id, top] of before) expect(shown().get(id)!).toBeCloseTo(top, 3);
    }
});

test("rows above the reader use the average when measurements may move them", () => {
    const { edit, inputs, v } = open(shapes.tall!, 5000, {
        maintainVisibleContentPosition: { data: true, size: false },
    });
    v.update({ observed: v.scroll - 40 });
    edit([-1, ...inputs.data!]);
    expect(v.geometry.size(100)).toBe(v.geometry.estimate);
});

test("an edit after a jump doesn't use the size that the previous position needed", () => {
    const { drag, edit, inputs, settle, shown, v } = open(shapes.step!, 5010);
    for (let step = 0; step < 80; step++) drag(-150);
    v.update({ target: { index: 9000 } });
    settle();
    expect(v.geometry.offset(9000)).toBeCloseTo(v.scroll, 3);
    drag(-20);
    const before = shown();
    edit(inputs.data!.slice(1));
    for (const [id, top] of before) expect(shown().get(id)!).toBeCloseTo(top, 3);
});

test("a resize above the reader shifts the offset by exactly that change", () => {
    const { drag, grown, v } = open(shapes.tall!, 5000);
    for (let step = 0; step < 20; step++) drag(-190);
    const above = v.frame.rows.findLast((row) => row.top + v.geometry.size(row.index) <= v.scroll)!;
    const from = v.scroll;
    const next = v.geometry.size(above.index) + 40;
    grown.set(above.item!, next);
    v.update({ frame: v.frame, measurements: [[above, next]] });
    expect(v.scroll).toBeCloseTo(from + 40, 4);
});

test("a width change keeps the reader's row in place", () => {
    let wide = 1;
    const { drag, inputs, settle, v } = open((id) => shapes.tall!(id) * wide, 5000, { cross: 320 });
    for (let step = 0; step < 40; step++) drag(-190);
    const visible = v.frame.rows.find((row) => row.top >= v.scroll)!.item!;
    wide = 1.5;
    v.update({ height, inputs: { ...inputs, cross: 200 } });
    settle();
    expect(v.frame.rows.some((row) => row.item === visible)).toBe(true);
    inputs.cross = 200;
    for (let step = 0; step < 40; step++) expect(drag(-190)).toBeLessThan(0.01);
});

test("fixed rows found above the reader don't move measured rows", () => {
    const { drag } = open(shapes.tall!, 5000, {
        getFixedItemSize: (id: number) => (id % 5 === 0 ? shapes.tall!(id) : undefined),
    });
    for (let step = 0; step < 100; step++) expect(drag(-190)).toBeLessThan(0.01);
});

test.each([0, 8])("offsets, sizes and lookups agree with a plain sum for a gap of %i", (gap) => {
    let seed = 7;
    const random = () => {
        seed = Math.imul(seed ^ (seed >>> 15), 2246822519) + 1;
        return (seed >>> 0) / 2 ** 32;
    };
    for (let round = 0; round < 60; round++) {
        const length = 1 + Math.floor(random() * 90);
        const geometry = new Geometry<number>({
            columnWrapperStyle: { gap },
            data: Array.from({ length }, (_, i) => i),
            estimatedItemSize: 50,
            estimateFromRows: true,
            keyExtractor: String,
        });
        for (let step = 0; step < 40; step++) {
            const anchor = Math.floor(random() * length);
            const top = geometry.offset(anchor);
            geometry.measure(Math.floor(random() * length), random() < 0.1 ? 0 : 20 + Math.floor(random() * 300));
            geometry.learn();
            geometry.hold(anchor, top);
            let y = 0;
            for (let index = 0; index < length; index++) {
                expect(geometry.offset(index)).toBeCloseTo(y, 5);
                const size = geometry.size(index);
                expect(size).toBeGreaterThanOrEqual(0);
                if (size) expect(geometry.at(y + size / 2)).toBe(index);
                y += size + gap;
            }
            expect(geometry.total).toBeCloseTo(y - gap, 5);
        }
    }
});

test("a far offset jump into much taller rows isn't moved by the new average", () => {
    const { drag } = open((id) => (id < 200 ? 20 : 580), 0);
    drag(20);
    // A scrollbar can move the list anywhere without a destination row. Each new row then pays its own error,
    // at most a mounted batch at a time, instead of moving by thousands of rows.
    const batch = 20 * 580;
    expect(drag(100_000)).toBeLessThan(batch);
    for (let step = 0; step < 20; step++) expect(drag(-190)).toBeLessThan(batch);
});

test("small average changes don't publish a new length while scrolling back", () => {
    const { drag, v } = open(shapes.even!, 5000);
    const lengths = new Set<number>();
    for (let step = 0; step < 60; step++) {
        drag(-190);
        lengths.add(Math.round(v.frame.total));
    }
    expect(lengths.size).toBeLessThan(5);
});

test("an edited grid uses its new estimate above the reader", () => {
    const inputs = {
        data: Array.from({ length: 100 }, (_, i) => i),
        estimatedItemSize: 50,
        keyExtractor: String,
        numColumns: 2,
    };
    const previous = new Geometry<number>(inputs);
    const next = new Geometry<number>({ ...inputs, estimatedItemSize: 80 });
    next.keep(previous, 40);
    expect(next.offset(40)).toBe(20 * 80);
    expect(next.size(10)).toBe(80);
});

test("a list that becomes a grid keeps one estimate for its rows", () => {
    const { drag, inputs, v } = open(shapes.step!, 5010, { estimatedItemSize: 60, estimateFromRows: "visible" });
    for (let step = 0; step < 40; step++) drag(-150);
    const { estimate } = v.geometry;
    expect(v.geometry.size(0)).not.toBeCloseTo(estimate, 1);
    const grid = new Geometry<number>({ ...inputs, numColumns: 2 }, v.geometry);
    expect(grid.size(0)).toBe(estimate);
    expect(grid.offset(100)).toBeCloseTo(50 * estimate, 3);
});
for (const estimateFromRows of [true, "visible"] as const) {
    for (const keep of [false, { size: false }] as const) {
        test(`a first measurement respects maintainVisibleContentPosition=${JSON.stringify(keep)} with estimateFromRows=${estimateFromRows}`, () => {
            const { v } = open(() => 100, 5000, { estimateFromRows, maintainVisibleContentPosition: keep });
            const offset = v.scroll - 210;
            v.update({ observed: offset });
            const { frame, geometry } = v;
            const first = frame.rows.find((row) => row.index < v.start && row.top < offset && geometry.needsSize(row));
            expect(first).toBeDefined();
            const start = v.start;
            const above = geometry.offset(start);
            v.update({ frame, measurements: [[first!, 150]] });
            expect(v.scroll).toBeCloseTo(offset, 5);
            expect(geometry.offset(start) - above).toBeGreaterThanOrEqual(49.99);
            expect(geometry.size(1)).toBeCloseTo(geometry.estimate, 5);
        });
    }
}

test("pages loaded above the reader don't add to the error", () => {
    const { drag, edit, inputs, shown, v } = open(shapes.tall!, 60);
    let next = 20_000;
    let largest = 0;
    for (let page = 0; page < 60; page++) {
        for (let step = 0; step < 12; step++) largest = Math.max(largest, drag(-190));
        if (v.scroll > 2000) continue;
        const before = shown();
        edit([...Array.from({ length: 40 }, () => next++), ...inputs.data!]);
        for (const [id, top] of before) expect(shown().get(id)!).toBeCloseTo(top, 3);
    }
    expect(next).toBeGreaterThan(20_400);
    // One payment is the draw distance and at most the rows one step revealed.
    expect(largest).toBeLessThan(1000);
});

test("a far jump that changes the average doesn't pull in a size that was right before", () => {
    const { drag, settle, v } = open((id) => Math.max(20, 320 - id * 0.03), 5000);
    for (let step = 0; step < 20; step++) drag(-190);
    v.update({ target: { index: 9950 } });
    settle();
    v.landing = undefined;
    // The rows skipped by the jump are five times as tall. Pulling them to the new bound would cost 100,000 pixels.
    for (let step = 0; step < 30; step++) expect(drag(-190)).toBeLessThan(3000);
});

test("a sampled list that becomes a grid keeps its rows contiguous", () => {
    const { drag, inputs, settle, v } = open((id) => 100 + (id % 7) * 30, 2000, {
        estimatedItemSize: 60,
        estimateFromRows: "visible",
    });
    for (let step = 0; step < 10; step++) drag(-150);
    expect(v.geometry.sampled).toBe(true);
    v.update({ height, inputs: { ...inputs, numColumns: 2 } });
    settle();
    for (let step = 0; step < 30; step++) {
        v.update({ observed: v.scroll - 150 });
        settle();
    }
    // The measured rows are now far above the reader.
    v.update({ observed: v.scroll + 60_000 });
    settle();
    const { geometry } = v;
    for (let index = 0; index < 2000; index += 2)
        expect(geometry.offset(index + 2) - geometry.offset(index)).toBeCloseTo(
            Math.max(geometry.size(index), geometry.size(index + 1)),
            4,
        );
});

test.each([
    ["an isolated image in a group of short rows", 180, (i: number) => (i % 17 === 9 ? 1320 : 44)],
    ["a distant section with tall rows", 4000, (i: number) => 310 - (i % 11)],
    ["the transition to shorter rows", 85, (i: number) => (i < 83 ? 42 : 225)],
    ["the transition to taller rows", 22, (i: number) => (i < 20 ? 195 : 40)],
] as const)("scrolling back through %s leaves native deceleration in control", (_, index, size) => {
    const { drag, v } = open(size, index, { ios: true, native: true, recycleItems: true, synchronous: true });
    const top = (at: number) => {
        let y = 0;
        for (let i = 0; i < at; i++) y += size(i);
        return y;
    };
    const start = top(index) + (size(index) - height) / 2;
    const position = () => top(v.start) + v.scroll - v.geometry.offset(v.start);
    expect(position()).toBeCloseTo(start, 2);
    // An offset correction while UIKit is decelerating ends the fling even if it leaves the right row in view.
    const steps = Math.min(110, Math.floor((start - height) / 42));
    for (let i = 1; i <= steps; i++) {
        expect(drag(-42)).toBeLessThan(0.001);
        expect(position()).toBeCloseTo(start - i * 42, 2);
    }
});

for (const estimateFromRows of [true, "visible"] as const) {
    test(`clearing measurements near the end of a million lines retains both estimates with ${estimateFromRows}`, () => {
        const v = new Viewport<number>();
        const dataSource = createDataSource({
            getItem: (index) => index,
            getKey: String,
            getLength: () => 1_000_000,
        });
        v.update({
            height: 864,
            inputs: {
                dataSource,
                estimatedItemSize: 21,
                estimateFromRows,
                getFixedItemSize: () => undefined,
                maintainVisibleContentPosition: true,
            },
        });
        v.update({ target: { index: 999_950, viewPosition: 0 } });
        v.update({ observed: v.scroll + 1 });
        const { frame } = v;
        v.update({ frame, measurements: frame.rows.map((row) => [row, 27]) });
        const { scroll, start } = v;
        expect(v.geometry.known(start)).toBe(27);
        expect(v.geometry.estimate).toBe(27);
        expect(v.geometry.size(0)).toBeCloseTo(21, 3);

        // A native resize can report the old offset after clearCaches moves the window.
        v.reset("sizes");
        expect(v.geometry.known(start)).toBeUndefined();
        expect(v.geometry.estimate).toBe(27);
        expect(v.scroll).toBeCloseTo(scroll, 3);
        v.update({ observed: scroll });
        expect(v.start).toBe(start);

        v.reset("full");
        expect(v.geometry.estimate).toBe(21);
        expect(v.geometry.size(0)).toBe(21);
    });
}
