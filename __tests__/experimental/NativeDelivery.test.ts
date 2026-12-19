import { type ListInputs, Viewport } from "@/experimental/Viewport";
import { describe, expect, test } from "bun:test";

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
