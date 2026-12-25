import { type ListInputs, Viewport } from "@/experimental/Viewport";
import { describe, expect, spyOn, test } from "bun:test";

const inputs = {
    data: Array.from({ length: 200 }, (_, i) => i),
    drawDistance: 250,
    estimatedItemSize: 50,
    keyExtractor: String,
    maintainVisibleContentPosition: true,
    native: true,
};

function setup(extra: ListInputs<number> = {}, height = 400) {
    const v = new Viewport<number>();
    v.update({ height, inputs: { ...inputs, ...extra } });
    return v;
}
const indices = (v: Viewport<number>) => v.frame.rows.map((row) => row.index);
const covers = (v: Viewport<number>, index: number) => indices(v).includes(index);

describe("native window samples", () => {
    function sampled() {
        const v = setup();
        v.update({
            confirm: true,
            generation: v.generation,
            window: { after: 0, before: 0, generation: v.generation, offset: 0, viewport: 400 },
        });
        return v;
    }
    test("a programmatic target replaces the last native window", () => {
        const v = sampled();
        v.update({ target: { offset: 5000 } });
        expect(covers(v, 100)).toBe(true);
        expect(covers(v, 0)).toBe(false);
    });
    test("a new scroll offset replaces the last native window", () => {
        const v = sampled();
        v.update({ observed: 5000 });
        expect(covers(v, 100)).toBe(true);
        expect(covers(v, 0)).toBe(false);
    });
});

describe("following the end", () => {
    const atEnd = (extra: ListInputs<number> = {}) => {
        const v = setup({ initialScrollAtEnd: true, maintainScrollAtEnd: true, ...extra });
        expect(v.scroll).toBe(v.frame.total - 400);
        return v;
    };
    const grow = (v: Viewport<number>) => {
        const frame = v.frame;
        const last = frame.rows.find((row) => row.index === 199)!;
        v.update({ frame, measurements: [[last, 150]] });
    };
    test("the scroll stays put during a fling or jump preparation when the last row grows", () => {
        for (const fling of [true, false]) {
            const v = atEnd();
            const before = v.scroll;
            if (fling) v.fling = true;
            else v.update({ approach: { bottom: before + 400, start: before, top: before } });
            grow(v);
            expect(v.scroll).toBe(before);
        }
    });
    test("an observed fling step drops an approach so the end follows again", () => {
        const v = atEnd();
        const end = v.scroll;
        v.update({ approach: { bottom: end + 400, start: end, top: end } });
        v.fling = true;
        v.update({ observed: end });
        v.fling = false;
        grow(v);
        expect(v.scroll).toBe(v.frame.total - 400);
    });
    test("an end write keeps following item layout even when the configured triggers exclude it", () => {
        const v = atEnd({ maintainScrollAtEnd: { on: { dataChange: true } } });
        v.endWrite = true;
        grow(v);
        expect(v.scroll).toBe(v.frame.total - 400);
    });
    test("without an end write, item layout outside the configured triggers does not follow", () => {
        const v = atEnd({ maintainScrollAtEnd: { on: { dataChange: true } } });
        const before = v.scroll;
        grow(v);
        expect(v.scroll).toBe(before);
    });
    test("an end target with fixed sizes lands on the true end", () => {
        const v = setup({
            getFixedItemSize: (_: number, index: number) => (index >= 190 ? 120 : 50),
            maintainScrollAtEnd: true,
        });
        v.update({ target: { end: true } });
        expect(v.scroll).toBe(190 * 50 + 10 * 120 - 400);
        expect(covers(v, 199)).toBe(true);
    });
});

describe("measurement during a fling", () => {
    test("a row above the reader measuring larger does not move the native offset mid-fling", () => {
        const v = setup();
        v.update({ observed: 3000 });
        const frame = v.frame;
        const above = frame.rows.find((row) => row.index < 60)!;
        v.fling = true;
        v.update({ frame, measurements: [[above, 200]] });
        expect(v.scroll).toBe(3000);
    });
});

describe("iOS fling preparation without the adapter", () => {
    // Measure the actual rows after a 1100pt step forces a refill in either direction.
    function lead(mode: string, direction = 1, distance = 250) {
        const props = { drawDistance: distance, ios: mode !== "android", synchronous: mode === "adapter" };
        const v = setup(props, 800);
        v.drawLimit = mode === "warming" ? 50 : Infinity;
        let now = 1000;
        const clock = spyOn(performance, "now").mockImplementation(() => now);
        try {
            v.update({ observed: 4000 - direction * 400 });
            v.update({ nativeSize: 10000, observed: 4000 - direction * 200 });
            const speed = mode === "slow" ? 3 : mode === "unowned" ? undefined : 12;
            v.update({ nativeSize: mode === "resize" ? 10020 : 10000, observed: 4000, speed });
            v.drawLimit = Infinity;
            now += mode === "early" ? 100 : mode === "expired" ? 1000 : 160;
            if (mode === "data") v.update({ height: 800, inputs: { ...inputs, ...props, data: inputs.data.slice() } });
            if (mode === "command") v.update({ target: { offset: 4100 } });
            if (mode === "jump") v.update({ observed: 6000, speed: 12 });
            if (mode === "reverse") direction *= -1;
            const observed = v.scroll + 1100 * direction;
            const frame = v.update({ observed, speed: mode === "fast" ? 10 : 3 });
            return direction > 0 ? frame.rows.at(-1)!.top + 50 - observed - 800 : observed - frame.rows[0].top;
        } finally {
            clock.mockRestore();
        }
    }
    test.each([-1, 1])("caps the extra lead in direction %i", (direction) => {
        for (const [distance, expected] of [
            [0, 0],
            [100, 300],
            [250, 750],
            [500, 1000],
            [1000, 1500],
        ]) {
            const actual = lead("slowing", direction, distance);
            expect(actual).toBeGreaterThanOrEqual(expected);
            expect(actual).toBeLessThanOrEqual(expected + 50);
        }
    });
    test.each([
        "adapter",
        "android",
        "warming",
        "slow",
        "unowned",
        "resize",
        "early",
        "expired",
        "fast",
        "jump",
        "command",
        "reverse",
        "data",
    ])("keeps the regular draw distance for %s", (mode) => {
        expect(lead(mode)).toBeLessThanOrEqual(425);
    });
});

describe("regular iOS recycled rows", () => {
    const list = { ...inputs, estimatedItemSize: 200, ios: true, recycleItems: true };
    const layout = { height: 600, inputs: { ...list, initialScrollAtEnd: true } };

    test("builds coverage after paint and refills before the next fast swipe in either direction", () => {
        const v = new Viewport<number>();
        v.drawLimit = 50;
        expect(v.update(layout).rows).toHaveLength(4);
        v.drawLimit = 350;
        expect(v.update(layout).rows).toHaveLength(6);
        v.drawLimit = Infinity;
        const frame = v.update(layout);
        const end = v.scroll;
        expect(end - frame.rows[0].top).toBe(1200);
        for (let step = 160; step <= 2400; step += 160) {
            const next = v.update({ observed: end - step, speed: 12 });
            const lead = v.scroll - next.rows[0].top;
            expect(lead).toBeGreaterThanOrEqual(1200);
            expect(lead).toBeLessThan(1400);
        }
        const reversed = v.update({ observed: end - 2240, speed: 12 });
        expect(reversed.rows.at(-1)!.top + 200 - v.scroll - layout.height).toBeGreaterThanOrEqual(1200);
    });

    test("a slower coast and the next swipe share the same lead through measurement", () => {
        const v = new Viewport<number>();
        v.drawLimit = Infinity;
        v.update(layout);
        const clock = spyOn(performance, "now").mockReturnValue(1000);
        try {
            v.update({ observed: 8000 });
            v.update({ observed: 7600, speed: 12 });
            clock.mockReturnValue(1200);
            const frame = v.update({ observed: 7200, speed: 3 });
            expect(frame.rows[0].top).toBe(6000);
            const measured = v.update({ frame, measurements: [[frame.rows.at(-1)!, 250]] });
            expect(measured.rows[0].top).toBe(6000);
            expect(v.update({ observed: 6800, speed: 12 }).rows[0].top).toBe(5600);
        } finally {
            clock.mockRestore();
        }
    });

    test("a dense run adds at most four rows even when the estimate is too tall", () => {
        for (const size of [40, 44.1, 80 / 3]) {
            const v = new Viewport<number>();
            v.drawLimit = Infinity;
            v.update(layout);
            for (let i = 0; i < list.data.length; i++) v.geometry.measure(i, size);
            for (const offset of [2000, 2400, 2800, 2400, 2000]) {
                const forward = offset > v.scroll;
                const frame = v.update({ observed: offset });
                const first = v.geometry.at(offset - (forward ? 125 : 375));
                const end = Math.ceil((offset + layout.height + (forward ? 375 : 125)) / size);
                if (forward) expect(frame.rows.at(-1)!.index).toBe(end + 3);
                else expect(frame.rows[0].index).toBe(first - 4);
            }
        }
    });

    test("uses the ordinary buffer when it already covers three estimated rows ahead", () => {
        const v = new Viewport<number>();
        v.drawLimit = Infinity;
        v.update({ height: 600, inputs: { ...list, estimatedItemSize: 125, estimateFromRows: "visible" } });
        const frame = v.update({ observed: 2000 });
        expect(frame.rows.at(-1)!.index).toBe(Math.ceil((2000 + 600 + 375) / 125) - 1);

        // A taller first sample must not expand the window each time the app updates visible items.
        for (const row of frame.rows) v.geometry.measure(row.index, 160);
        expect(v.geometry.learn(16, 19, 600)).toBe(true);
        const next = v.update({ observed: 4000 });
        expect(next.rows.at(-1)!.index).toBe(Math.ceil((4000 + 600 + 375) / 160) - 1);
    });

    test("keeps the existing window for positioned starts and other preparation paths", () => {
        for (const extra of [
            { drawDistance: 0 },
            { drawDistance: 50 },
            { synchronous: true },
            { ios: false },
            { horizontal: true },
            { initialScrollIndex: { index: 80, viewPosition: 0.5 } },
            { getFixedItemSize: () => 200 },
            { numColumns: 2 },
            { stickyHeaderIndices: [0, 5] },
            { alwaysRender: { indices: [1] } },
        ]) {
            function mount(recycleItems: boolean) {
                const v = new Viewport<number>();
                v.drawLimit = Infinity;
                v.update({ height: 600, inputs: { ...list, ...extra, recycleItems } });
                return indices(v);
            }
            expect(mount(true)).toEqual(mount(false));
        }
    });
});

describe("draw limit", () => {
    test("a drag lifts the post-paint draw limit for the next observed step", () => {
        const make = (drag: boolean) => {
            const v = setup();
            v.drawLimit = 50;
            v.update({ observed: 2000 });
            if (drag) v.update({ dragging: true, generation: v.generation });
            v.update({ observed: 2400 });
            return Math.max(...indices(v));
        };
        expect(make(true)).toBeGreaterThan(make(false));
    });
});

describe("buffer direction", () => {
    test("a non-scroll update drops the last native stride from the leading buffer", () => {
        const make = (stepped: boolean) => {
            const v = setup({ synchronous: true });
            if (stepped) for (const y of [1800, 1900, 2000, 2100, 2200]) v.update({ observed: y });
            else for (const y of [1800, 2200]) v.update({ observed: y });
            v.update({ height: 400, inputs: v.inputs });
            return Math.max(...indices(v));
        };
        expect(make(true)).toBe(make(false));
    });
    test("a confirmed window's speed sets the buffer direction while end growth is deferred", () => {
        const make = (speed: number) => {
            const v = setup();
            v.drawLimit = Infinity;
            v.update({ observed: 2000 });
            v.update({ observed: 2100 });
            v.deferred = { growth: 0 };
            const generation = v.generation;
            v.update({
                confirm: true,
                generation,
                window: { after: 0, before: 0, generation, offset: 2050, speed, viewport: 400 },
            });
            v.update({ observed: 2050 });
            return Math.min(...indices(v));
        };
        expect(make(-5)).toBeLessThan(make(5));
    });
});

describe("replacing the data", () => {
    test("a replaced list does not carry a native end anchor into its first growth", () => {
        const make = (replace: boolean) => {
            const props = { initialScrollAtEnd: true, maintainScrollAtEnd: true, nativeAnchor: true };
            const v = setup({ ...props, dataKey: "a" });
            v.nativeEnd = true;
            if (replace) v.update({ height: 400, inputs: { ...v.inputs, data: inputs.data.slice(), dataKey: "b" } });
            v.update({ observed: v.scroll });
            const shift = v.shift;
            const frame = v.frame;
            v.update({ frame, measurements: [[frame.rows.find((row) => row.index === 199)!, 150]] });
            return v.shift - shift;
        };
        expect(make(false)).not.toBe(0);
        expect(make(true)).toBe(0);
    });
});
