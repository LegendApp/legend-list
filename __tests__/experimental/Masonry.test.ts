import { Geometry } from "@/experimental/Geometry";
import { isNative } from "@/experimental/host";
import { masonryGeometry } from "@/experimental/MasonryLayout";
import { type ListInputs, Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";
import { useWebHost } from "../helpers/useWebHost";

const inputs: ListInputs<number> = {
    data: [500, 50, 80, 120, 90, 100, 90, 110, 50, 80, 100, 120],
    drawDistance: 0,
    estimatedItemSize: 100,
    getFixedItemSize: (item) => item,
    layoutInternal: masonryGeometry,
    numColumns: 2,
};

test("visits a tall card and noncontiguous neighbors across scroll and reset", () => {
    const view = new Viewport<number>();
    view.update({ height: 100, inputs });
    expect(view.geometry.offset(3)).toBe(130);
    const frame = view.update({ observed: 250 });
    expect(frame.rows.map((r) => r.index)).toEqual([0, 4, 5]);
    expect(view.start).toBe(0);
    expect(view.end).toBe(5);
    expect(view.geometry.column(7)).toBe(0);
    expect(view.geometry.offset(7)).toBe(500);
    view.reset();
    expect(view.geometry.offset(7)).toBe(500);
    view.update({ target: { index: 6, viewPosition: 0 } });
    expect(view.scroll).toBe(440);
});

test("resizing a mounted cell only moves mounted siblings in its own column", () => {
    const view = new Viewport<number>();
    const frame = view.update({ height: 200, inputs: { ...inputs, getFixedItemSize: undefined } });
    const measured = view.update({ frame, measurements: frame.rows.map((r) => [r, 100]) });
    const next = view.update({ frame: measured, measurements: [[measured.rows[0], 300]] });
    expect(view.geometry.offset(2)).toBe(300);
    expect(view.geometry.offset(3)).toBe(100);
    expect(view.geometry.column(4)).toBe(1);
    expect(next.rows.map((r) => r.index)).toEqual([0, 1, 3]);
    expect(view.update({ observed: 200 }).rows.map((r) => r.index)).toEqual([0, 2, 4, 5]);
});

test("spacings, edits and column count changes use the tallest column for the extent", () => {
    const view = new Viewport<number>();
    const options = { ...inputs, columnWrapperStyle: { rowGap: 10 }, data: [100, 50, 30, 60] };
    expect(view.update({ height: 300, inputs: options }).total).toBe(160);
    expect(view.geometry.offset(3)).toBe(100);
    expect(view.update({ height: 300, inputs: { ...options, numColumns: 3 } }).total).toBe(100);
    expect(view.geometry.column(3)).toBe(2);
    expect(view.update({ height: 300, inputs: { ...options, data: [] } }).total).toBe(0);
});

test("overlapping native windows mount a tall card once", () => {
    const view = new Viewport<number>();
    view.update({ height: 100, inputs });
    const mounted: { index: number }[] = [];
    const append = (index: number) => mounted.push({ index });
    view.geometry.visit(0, 100, append, 0, mounted);
    view.geometry.visit(3, 350, append, 250, mounted);
    expect(mounted.map((row) => row.index)).toEqual([0, 1, 2, 4, 5]);
});

test("appending preserves measured positions and the assignments of displayed cards", () => {
    const view = new Viewport<number>();
    const options = { ...inputs, getFixedItemSize: undefined };
    const frame = view.update({ height: 200, inputs: options });
    const measured = view.update({ frame, measurements: frame.rows.map((r) => [r, 100]) });
    view.update({ frame: measured, measurements: [[measured.rows[0], 300]] });
    view.update({ height: 200, inputs: { ...options, data: [...inputs.data!, 100] } });
    expect(view.geometry.column(2)).toBe(0);
    expect(view.geometry.offset(2)).toBe(300);
    expect(view.geometry.column(4)).toBe(1);
});

test("a million-card jump resolves only the sample, target and visible window", () => {
    const data = new Array<number>(1_000_000);
    let reads = 0;
    const view = new Viewport<number>();
    view.update({
        height: 300,
        inputs: {
            ...inputs,
            data,
            getFixedItemSize: (_, i) => {
                reads++;
                return 60 + (i % 5) * 20;
            },
        },
    });
    const frame = view.update({ target: { index: 900_000, viewPosition: 0 } });
    expect(frame.rows.some((row) => row.index === 900_000)).toBe(true);
    expect(reads).toBeLessThan(80);
    expect(view.geometry.knownSizes.size).toBeLessThan(80);
});

test("sparse runs match shortest-column packing across uneven gaps", () => {
    for (const columns of [2, 3, 5]) {
        const view = new Viewport<number>();
        view.update({
            height: 100,
            inputs: {
                ...inputs,
                columnWrapperStyle: { rowGap: 4 },
                data: Array.from({ length: 500 }, (_, i) => i),
                getFixedItemSize: undefined,
                numColumns: columns,
            },
        });
        const g = view.geometry;
        const heights = new Array(columns).fill(0);
        for (let i = columns; i < 500; i += 37) g.measure(i, (i % 9) * 104 + 100);
        for (let i = 0; i < 500; i++) {
            const c = heights.indexOf(Math.min(...heights));
            expect([i, g.column(i), g.offset(i)]).toEqual([i, c, heights[c]]);
            heights[c] += g.size(i) + 4;
        }
        expect(g.total).toBe(Math.max(...heights) - 4);
    }
});

test("incremental sparse packing matches a full scan before and after an early resize", () => {
    const view = new Viewport<number>();
    view.update({
        height: 80,
        inputs: { ...inputs, data: new Array(1200), getFixedItemSize: undefined, numColumns: 4 },
    });
    const g = view.geometry;
    for (const index of [20, 21, 55, 79, 120, 800, 44, 1140]) {
        g.measure(index, (index * 53) % 410);
        const heights = [0, 0, 0, 0];
        for (let i = 0; i < g.length; i++) {
            const col = i < 4 ? i : heights.indexOf(Math.min(...heights));
            if (g.column(i) !== col || g.offset(i) !== heights[col])
                throw new Error(`Mismatch at ${i} after measuring ${index}`);
            heights[col] += g.size(i);
        }
        expect(g.total).toBe(Math.max(...heights));
    }
});

test("a finished column does not extend the visible range of a taller neighbor", () => {
    const view = new Viewport<number>();
    view.update({ height: 100, inputs: { ...inputs, data: [1000, 100, 100] } });
    expect(view.update({ observed: 160 }).rows.map((r) => r.index)).toEqual([0, 2]);
    expect(view.end).toBe(2);
    expect(view.update({ observed: 500 }).rows.map((r) => r.index)).toEqual([0]);
    expect([view.start, view.end, view.endBuffered]).toEqual([0, 0, 0]);
});

test("changing column count repacks displayed cards at the new width", () => {
    const view = new Viewport<number>();
    const options = { ...inputs, getFixedItemSize: undefined };
    view.update({ height: 400, inputs: options });
    const frame = view.update({ height: 400, inputs: { ...options, numColumns: 3 } });
    expect(frame.rows.slice(0, 3).map((row) => row.top)).toEqual([0, 0, 0]);
});

test("repeated corrections above a locked window update its column and rebalance the estimated tail", () => {
    const view = new Viewport<number>();
    const frame = view.update({ height: 300, inputs: { ...inputs, getFixedItemSize: undefined } });
    view.update({ frame, measurements: frame.rows.map((r) => [r, 120]) });
    for (const size of [360, 20, 200, 120]) {
        const g = view.geometry;
        g.measure(0, size);
        expect(g.offset(4)).toBe(size + 120);
        expect(g.offset(5)).toBe(240);
        expect(g.offset(6)).toBe(Math.min(size + 240, 360));
        expect(g.column(6)).toBe(size > 120 ? 1 : 0);
    }
});

test("an empty fixed sample still discovers later nonzero cards", () => {
    const view = new Viewport<number>();
    const data = Array.from({ length: 100 }, (_, i) => (i < 20 ? 0 : 50));
    const frame = view.update({
        height: 100,
        inputs: { ...inputs, data, estimatedItemSize: 0, estimateFromRows: "visible" },
    });
    // Native prepares fixed rows touching the bottom edge even at zero draw distance.
    expect(frame.rows.map((r) => r.index)).toEqual(isNative ? [20, 21, 22, 23, 24, 25] : [20, 21, 22, 23]);
});

test("first measurements balance alternating heights and update retained and pinned columns", () => {
    const view = new Viewport<number>();
    const data = Array.from({ length: 32 }, (_, i) => i);
    const initial = view.update({
        height: 800,
        inputs: { ...inputs, alwaysRender: { indices: [19, 22] }, data, getFixedItemSize: undefined },
    });
    const next = view.update({
        frame: initial,
        measurements: initial.rows.map((row) => [row, row.index % 2 ? 60 : 300]),
    });
    for (const row of next.rows) {
        expect(row.left).toBe(view.geometry.column(row.index) === 0 ? "0%" : "50%");
        expect(row.top).toBe(view.geometry.offset(row.index));
    }
    const ends = [0, 0];
    for (let i = 0; i < 16; i++) ends[view.geometry.column(i)] = view.geometry.offset(i) + view.geometry.size(i);
    expect(ends).toEqual([1440, 1440]);
});

test("measured columns follow keys on immutable replacement and prepend, and full reset forgets them", () => {
    const view = new Viewport<{ id: number }>();
    const data = Array.from({ length: 30 }, (_, id) => ({ id }));
    const options = {
        data,
        estimatedItemSize: 100,
        keyExtractor: (item: { id: number }) => String(item.id),
        layoutInternal: masonryGeometry,
        numColumns: 2,
    };
    const initial = view.update({ height: 600, inputs: options });
    view.update({ frame: initial, measurements: initial.rows.map((r) => [r, r.index === 0 ? 300 : 60]) });
    const column = view.geometry.column(2);
    expect(column).toBe(1);
    for (const prepend of [false, true]) {
        const next = data.map((item) => ({ ...item }));
        if (prepend) next.unshift({ id: -1 });
        view.update({ height: 600, inputs: { ...options, data: next } });
        expect(view.geometry.column(prepend ? 3 : 2)).toBe(column);
    }
    view.reset("full");
    expect(view.geometry.column(1)).toBe(1);
});

test("scrolling within the same set of cards reuses the published frame", () => {
    const view = new Viewport<number>();
    view.drawLimit = Infinity;
    view.update({ height: 600, inputs: { ...inputs, data: Array(1000).fill(100), drawDistance: 250 } });
    view.update({ observed: 505 });
    let frames = 0;
    for (let y = 506; y < 540; y++) {
        const previous = view.frame;
        if (view.update({ observed: y }) !== previous) frames++;
    }
    expect(frames).toBeLessThan(4);
});

test("a fixed-size append after a distant jump preserves visible assignments", () => {
    const view = new Viewport<number>();
    const data = Array.from({ length: 400 }, (_, i) => i);
    const options = { ...inputs, data, drawDistance: 150, getFixedItemSize: (i: number) => 40 + ((i * 79) % 270) };
    view.update({ height: 600, inputs: options });
    view.update({ target: { index: 200, viewPosition: 0 } });
    for (let i = 0; i < 6; i++) view.update({ observed: view.scroll - 150 });
    const before = view.frame.rows.map((r) => [r.index, view.geometry.column(r.index)]);
    view.update({ height: 600, inputs: { ...options, data: [...data, 400] } });
    for (const [i, c] of before) expect(view.geometry.column(i)).toBe(c);
});

test("a correction within measured cards does not reread the entire prefix", () => {
    let reads = 0;
    class CountingGeometry extends Geometry<number> {
        override size(index: number) {
            reads++;
            return super.size(index);
        }
    }
    const store = masonryGeometry<number>(CountingGeometry, {
        data: new Array(1_000_000),
        estimatedItemSize: 100,
        numColumns: 2,
    });
    for (let i = 0; i < 2000; i++) store.measure(i, 120);
    store.visit(0, 120000, () => {});
    reads = 0;
    store.measure(0, 240);
    expect(store.offset(1998)).toBe(120000);
    expect(store.offset(1999)).toBe(119880);
    expect(reads).toBeLessThan(10);
});

test("live masonry column changes keep the leading visible card through remeasurement", () => {
    const view = new Viewport<number>();
    const props = {
        ...inputs,
        data: Array.from({ length: 10000 }, (_, i) => i),
        getFixedItemSize: undefined,
        keyExtractor: String,
    };
    view.update({ height: 400, inputs: props });
    view.update({ observed: 6025 });
    const row = view.frame.rows.find((r) => view.geometry.offset(r.index) >= view.scroll)!;
    const y = view.geometry.offset(row.index) - view.scroll;
    for (const numColumns of [3, 4, 5, 2]) {
        // A rounded scroll write during resize can be mistaken for browser motion.
        view.browserMotion = numColumns === 4;
        view.update({ height: 400, inputs: { ...props, numColumns } });
        const data = numColumns === 4 ? [...props.data, 10000] : props.data.slice();
        const frame = view.update({ height: 400, inputs: { ...props, data, numColumns } });
        expect(view.geometry.offset(row.index) - view.scroll).toBe(y);
        view.update({ frame, measurements: frame.rows.map((r) => [r, 80 + (r.index % 5) * 22]) });
        expect(view.geometry.offset(row.index) - view.scroll).toBe(y);
    }
});

test.each([false, true])("masonry respects opting out of size anchoring on column changes (data: %s)", (data) => {
    const view = new Viewport<number>();
    const props = { ...inputs, data: Array(1000).fill(100), maintainVisibleContentPosition: { data, size: false } };
    view.update({ height: 400, inputs: props });
    view.update({ observed: 6025 });
    view.update({ height: 400, inputs: { ...props, numColumns: 4 } });
    expect(view.scroll).toBe(6025);
});

test("resizing between masonry breakpoints preserves the visible card", () => {
    const view = new Viewport<number>();
    const props = { ...inputs, cross: 400, data: Array(1000).fill(120), getFixedItemSize: undefined };
    const first = view.update({ height: 400, inputs: props });
    view.update({ frame: first, measurements: first.rows.map((r) => [r, 120]) });
    view.update({ observed: 6000 });
    const index = view.start;
    const y = view.geometry.offset(index) - view.scroll;
    view.update({ height: 400, inputs: { ...props, cross: 450 } });
    expect(view.geometry.offset(index) - view.scroll).toBe(y);
});

test("a continuing scroll between resizes releases the old masonry anchor", () => {
    const view = new Viewport<number>();
    const props = { ...inputs, data: Array(1000).fill(100) };
    view.update({ height: 400, inputs: props });
    view.update({ observed: 3000 });
    view.update({ height: 400, inputs: { ...props, numColumns: 3 } });
    view.update({ observed: 4000 });
    view.update({ height: 400, inputs: props });
    expect(view.scroll).toBe(6000);
});

test("clearing a versioned array after the key cache turns over is safe", () => {
    const view = new Viewport<number>();
    const data = Array.from({ length: 1100 }, (_, i) => i);
    const props = { ...inputs, data, getFixedItemSize: () => 100, keyExtractor: (item: number) => item.toString() };
    view.update({ height: 56000, inputs: props });
    data.length = 0;
    view.update({ height: 400, inputs: { ...props, dataVersion: 1 } });
    expect(view.geometry.length).toBe(0);
});

test("equivalent inline gaps preserve measured masonry positions", () => {
    const view = new Viewport<number>();
    const props = {
        ...inputs,
        columnWrapperStyle: { gap: 8 },
        data: Array(100).fill(200),
        getFixedItemSize: undefined,
    };
    const frame = view.update({ height: 2400, inputs: props });
    view.update({ frame, measurements: frame.rows.map((row) => [row, 200]) });
    view.update({ observed: 2080 });
    view.update({ height: 2400, inputs: { ...props, columnWrapperStyle: { gap: 8 } } });
    expect(view.geometry.offset(20)).toBe(2080);
});

test("a new dataKey starts with fresh masonry columns", () => {
    const view = new Viewport<number>();
    view.update({ height: 600, inputs: { ...inputs, data: [500, 50, 50, 50] } });
    view.update({ height: 600, inputs: { ...inputs, data: [100, 100, 100, 100], dataKey: "new" } });
    expect(view.geometry.total).toBe(200);
});

test.each([true, false])("resize respects data opt-out (simultaneous prepend: %s)", (simultaneous) => {
    const view = new Viewport<number>();
    const props = {
        ...inputs,
        cross: 400,
        data: Array.from({ length: 200 }, (_, i) => i),
        getFixedItemSize: () => 100,
        keyExtractor: String,
        maintainVisibleContentPosition: { data: false, size: true },
    };
    view.update({ height: 400, inputs: props });
    view.update({ observed: 3000 });
    const resized = simultaneous ? { ...props, cross: 450 } : { ...props, numColumns: 3 };
    if (!simultaneous) view.update({ height: 400, inputs: resized });
    const offset = view.scroll;
    view.update({ height: 400, inputs: { ...resized, data: [-2, -1, ...props.data] } });
    expect(view.scroll).toBe(offset);
});

test("an empty masonry list with a zero estimate only resolves real items", () => {
    const view = new Viewport<number>();
    const props = {
        ...inputs,
        estimatedItemSize: 0,
        estimateFromRows: "visible" as const,
        getFixedItemSize: (item: number) => item.valueOf(),
    };
    expect(view.update({ height: 400, inputs: { ...props, data: [] } }).rows).toHaveLength(0);
    const frame = view.update({ height: 400, inputs: { ...props, data: [100, 200] } });
    expect(frame.rows.map((row) => row.index)).toEqual([0, 1]);
});

test("disabling size anchoring releases an automatic resize anchor", () => {
    const view = new Viewport<number>();
    const props = { ...inputs, data: Array.from({ length: 200 }, (_, i) => i), getFixedItemSize: () => 100 };
    view.update({ height: 400, inputs: props });
    view.update({ observed: 3000 });
    view.update({ height: 400, inputs: { ...props, numColumns: 3 } });
    expect(view.scroll).toBe(2000);
    view.update({ height: 400, inputs: { ...props, maintainVisibleContentPosition: false, numColumns: 4 } });
    expect(view.scroll).toBe(2000);
});

test.each([false, true])(
    "data anchoring falls back when a resized card is removed or excluded (excluded: %s)",
    (excluded) => {
        const view = new Viewport<number>();
        const props = {
            ...inputs,
            data: Array.from({ length: 200 }, (_, i) => i),
            getFixedItemSize: () => 100,
            keyExtractor: String,
            maintainVisibleContentPosition: { data: true, size: true },
        };
        view.update({ height: 400, inputs: props });
        view.update({ observed: 3000 });
        const resized = { ...props, numColumns: 3 };
        view.update({ height: 400, inputs: resized });
        const data = excluded ? [-1, ...props.data] : props.data.filter((i) => i < 58 || i > 60);
        const key = excluded ? 62 : 61;
        const y = view.geometry.offset(key) - view.scroll;
        const keep = {
            ...props.maintainVisibleContentPosition,
            shouldRestorePosition: (item: number) => !excluded || item >= key,
        };
        view.update({ height: 400, inputs: { ...resized, data, maintainVisibleContentPosition: keep } });
        expect(view.geometry.offset(data.indexOf(key)) - view.scroll).toBe(y);
        view.update({ height: 400, inputs: { ...resized, data, maintainVisibleContentPosition: keep, numColumns: 4 } });
        expect(view.geometry.offset(data.indexOf(key)) - view.scroll).toBe(y);
    },
);

test("data and size anchoring preserves the visible card on a masonry gap change", () => {
    const view = new Viewport<number>();
    const props = { ...inputs, data: Array(200).fill(100), maintainVisibleContentPosition: true };
    view.update({ height: 400, inputs: props });
    view.update({ observed: 3000 });
    view.update({ height: 400, inputs: { ...props, columnWrapperStyle: { rowGap: 10 } } });
    expect(view.scroll).toBe(3300);
});

test("a temporarily empty array hides retained masonry measurements until refill", () => {
    const view = new Viewport<number>();
    const props = { ...inputs, data: [1, 2, 3, 4], getFixedItemSize: undefined, keyExtractor: String };
    const frame = view.update({ height: 400, inputs: props });
    view.update({ frame, measurements: frame.rows.map((row) => [row, 150]) });
    const empty = view.update({ height: 400, inputs: { ...props, data: [] } });
    expect(empty.total).toBe(0);
    expect(empty.rows).toHaveLength(0);
    expect(view.update({ height: 400, inputs: props }).total).toBe(300);
});

test.each(["native", "web"])("a %s masonry offset jump holds until its cards measure", (host) => {
    if (host === "web") useWebHost();
    const view = new Viewport<number>();
    const props = {
        ...inputs,
        data: Array.from({ length: 1000 }, (_, i) => i),
        drawDistance: 250,
        getFixedItemSize: undefined,
        keyExtractor: String,
    };
    // Cards above the screen measure first.
    const measure = () => {
        const card = view.frame.rows.find((r) => view.geometry.needsSize(r));
        if (card) view.update({ frame: view.frame, measurements: [[card, 120 + (card.index % 5) * 22]] });
        return !!card;
    };
    view.update({ height: 400, inputs: props });
    while (measure());
    for (const offset of [6025, 0, 3010]) {
        view.update({ target: { offset } });
        while (view.needsRows()) {
            measure();
            expect(view.scroll).toBe(offset);
        }
    }
    while (measure());
    // The jump is over. A column change keeps the leading card in place, even after browser motion.
    const row = view.frame.rows.find((r) => view.geometry.offset(r.index) >= view.scroll)!;
    const y = view.geometry.offset(row.index) - view.scroll;
    const wider = { ...props, numColumns: 3 };
    view.browserMotion = host === "web";
    view.update({ height: 400, inputs: wider });
    expect(view.geometry.offset(row.index) - view.scroll).toBe(y);
    for (const card of view.frame.rows) {
        const current = view.frame.rows.find((r) => r.index === card.index);
        if (current) view.update({ frame: view.frame, measurements: [[current, 260 - (card.index % 3) * 40]] });
        expect(view.geometry.offset(row.index) - view.scroll).toBe(y);
    }
});
