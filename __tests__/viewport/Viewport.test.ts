import { createDataSource } from "@/data-source";
import { Viewport } from "@/viewport/Viewport";
import { describe, expect, test } from "bun:test";
import { sourceFor } from "../helpers/sourceFor";
import { useWebHost } from "../helpers/useWebHost";

const inputs = {
    data: Array.from({ length: 100 }, (_, i) => i),
    drawDistance: 50,
    estimatedItemSize: 50,
    keyExtractor: String,
    maintainVisibleContentPosition: true,
};

function setup(options = inputs) {
    const viewport = new Viewport<number>();
    viewport.update({ height: 200, inputs: options });
    return viewport;
}

describe("experimental viewport", () => {
    describe.each(["native", "web"])("a %s jump to an offset", (host) => {
        const chat = { ...inputs, alignItemsAtEnd: true, maintainScrollAtEnd: true };
        const measure = (v: Viewport<number>, indexes: number[], size = 80) =>
            v.update({
                frame: v.frame,
                measurements: indexes.map((index) => [v.frame.rows.find((row) => row.index === index)!, size]),
            });
        test.each([
            ["a chat", chat],
            ["a feed", inputs],
        ])("keeps %s at the top while its rows measure in batches", (_, options) => {
            if (host === "web") useWebHost();
            const v = setup(options);
            v.update({ target: { offset: 2000 } });
            v.update({ observed: 1900 });
            v.update({ target: { offset: 0 } });
            // The last row on screen measures first.
            for (const batch of [[3], [1, 2], [0]]) {
                measure(v, batch);
                expect(v.scroll).toBe(0);
            }
            expect(v.positionAtIndex(3)).toBe(240);
        });

        test("stops holding the offset once the reader scrolls", () => {
            if (host === "web") useWebHost();
            const v = setup(chat);
            v.update({ target: { offset: 2000 } });
            v.update({ observed: 1900 });
            v.update({ target: { offset: 0 } });
            v.update({ observed: 20 });
            measure(v, [0, 1]);
            expect(v.scroll).toBe(80);
        });
    });

    test.each([72, 320])("a reverse fling retains the measured message below a newly visible %i pt row", (height) => {
        const v = new Viewport<number>();
        v.update({
            height: 661,
            inputs: { ...inputs, estimatedItemSize: 254, ios: true, native: true, nativeAnchor: "gesture" },
        });
        v.drawLimit = Infinity;
        const frame = v.update({ observed: 2540 });
        const known = frame.rows.find((r) => r.index === 10)!;
        v.update({ frame, measurements: [[known, 254]] });
        v.deferred = { growth: 0 };
        const next = v.update({ observed: 2227 });
        const visible = next.rows.find((r) => r.index === 10)!;
        const incoming = next.rows.filter((r) => r.index === 8 || r.index === 9);
        expect(incoming).toHaveLength(2);
        expect(visible.top - v.scroll).toBe(313);
        const changed = v.update({ frame: next, measurements: incoming.map((r) => [r, r.index === 8 ? 272 : height]) });
        expect(changed.rows.find((r) => r.index === 10)!.top - v.scroll).toBe(313);
        expect(v.shift).toBe(272 + height - 508);
    });

    test("a responsive feed header can collapse to zero and return without moving the reader", () => {
        const v = setup();
        const shown = { ...inputs, header: 29 };
        v.update({ height: 200, inputs: shown });
        expect(v.scroll).toBe(0);
        v.update({ observed: 3268 });
        for (const header of [0, 29]) {
            v.update({ height: 200, inputs: { ...inputs, header } });
            expect(v.scroll).toBe(3239 + header);
        }
    });

    test("ignores arithmetic noise in row positions without rounding real fractional movement", () => {
        const v = setup();
        const initial = v.frame.rows[1];
        function resize(size: number) {
            const frame = v.frame;
            return v.update({ frame, measurements: [[frame.rows[0], size]] }).rows[1];
        }
        expect(resize(50 - 2 ** -40)).toBe(initial);
        expect(v.positionAtIndex(1)).toBeLessThan(50);
        expect(resize(50.125).top).toBe(50.125);
    });

    test("reuses vacant slots after the window repeatedly shrinks and grows", () => {
        const viewport = setup();
        const peak = viewport.frame.rows.length;
        for (let i = 0; i < 20; i++) {
            viewport.update({ height: 50, inputs });
            const { rows } = viewport.update({ height: 200, inputs });
            expect(rows).toHaveLength(peak);
            expect(new Set(rows.map((row) => row.slot))).toEqual(
                new Set(Array.from({ length: peak }, (_, slot) => slot)),
            );
        }
    });

    test("replacing the key extractor cannot leave a second native row at the old index", () => {
        const viewport = new Viewport<number>();
        const props = { ...inputs, drawDistance: 0, native: true, recycleItems: true };
        viewport.update({ height: 300, inputs: props });
        viewport.update({ height: 100, inputs: props });
        expect(viewport.released.size).toBeGreaterThan(0);
        viewport.update({ height: 100, inputs: { ...props, keyExtractor: (item) => `new-${item}` } });
        expect(viewport.released.size).toBe(0);
        expect(viewport.frame.rows.map((row) => row.key)).toEqual(["new-0", "new-1"]);
    });

    test.each([true, false])("recycling waits one commit for outgoing layout animations (enabled %p)", (animated) => {
        const v = new Viewport<number>();
        const props = {
            ...inputs,
            drawDistance: 0,
            hasItemLayoutAnimationInternal: animated,
            native: true,
            positionComponentInternal: () => null,
            recycleItems: true,
        };
        v.update({ height: 200, inputs: props });
        const slots = () => v.frame.rows.map((row) => row.slot).sort((a, b) => a - b);
        const initial = slots();
        expect(initial).toHaveLength(4);
        for (const offset of [1500, 3000, 1500, 3000]) {
            const before = slots();
            v.update({ target: { offset } });
            const current = slots();
            expect(current).toHaveLength(4);
            if (animated) expect(current.some((id) => before.includes(id))).toBe(false);
            else expect(current).toEqual(initial);
            expect(Math.max(...current)).toBeLessThan(8);
        }
    });

    test("only recycled native rows that can move in place keep a released assignment", () => {
        for (const mode of [{ recycleItems: false }, { horizontal: true }, { positionComponentInternal: () => null }]) {
            const viewport = new Viewport<number>();
            const props = { ...inputs, drawDistance: 0, native: true, recycleItems: true };
            viewport.update({ height: 300, inputs: props });
            viewport.update({ height: 200, inputs: props });
            expect(viewport.released.size).toBeGreaterThan(0);
            viewport.update({ height: 100, inputs: { ...props, ...mode } });
            expect(viewport.released.size).toBe(0);
        }
    });

    test.each([false, true])(
        "web keeps adjacent rows through a chat edit without growing the window (recycle %p)",
        (recycleItems) => {
            useWebHost();
            const sourceRows = inputs.data.slice();
            const source = sourceFor(sourceRows);
            const v = new Viewport<number>();
            const detach = source.subscribe((edit) => v.mutate(source, edit));
            v.update({
                height: 200,
                inputs: {
                    dataSource: source,
                    drawDistance: 200,
                    estimatedItemSize: 50,
                    maintainScrollAtEnd: true,
                    recycleItems,
                },
            });
            const before = v.update({ target: { end: true } });
            const slots = () => v.frame.rows.map((row) => [row.index, row.slot]);
            const initial = slots();
            for (const size of [200, 50, 150, 50]) {
                source.update(98);
                expect(slots()).toEqual(initial);
                const frame = v.frame;
                v.update({ frame, measurements: [[frame.rows.find((row) => row.index === 98)!, size]] });
                expect(slots()).toEqual(initial);
                expect(v.scroll).toBe(v.frame.total - 200);
            }
            v.update({ observed: 500 });
            expect(v.frame.rows.every((row) => row.index < 30)).toBe(true);
            expect(v.frame.rows.length).toBeLessThanOrEqual(before.rows.length + 4);
            detach();
        },
    );

    test("keeps nearby recycled cells mounted when a tall row temporarily shrinks the window", () => {
        const viewport = new Viewport<number>();
        const props = { ...inputs, drawDistance: 100, native: true, recycleItems: true };
        viewport.update({ height: 200, inputs: props });
        viewport.geometry.measure(10, 150);
        const before = viewport.update({ observed: 200 });
        const peak = before.rows.length;
        const next = viewport.update({ observed: 400 });
        expect(next.rows.map((r) => r.index)).toEqual([4, 5, 6, 7, 8, 9, 10, 11]);
        expect(next.rows[0]).toBe(before.rows[2]);
        expect(next.rows.slice(-2).map((r) => r.slot)).toEqual(before.rows.slice(0, 2).map((r) => r.slot));
        const back = viewport.update({ observed: 200 });
        expect(back.rows.map((r) => r.slot)).toEqual(before.rows.map((r) => r.slot));
        const far = viewport.update({ observed: 4000 });
        expect(far.rows.every((r) => r.index > 70)).toBe(true);
        expect(new Set(far.rows.map((r) => r.slot)).size).toBe(peak);
    });

    test("keeps the buffer ahead of a drag when measurements move the anchor past a native event", () => {
        const v = new Viewport<number>();
        v.drawLimit = Infinity;
        v.update({
            height: 200,
            inputs: { ...inputs, drawDistance: 100, native: true, nativeAnchor: true, stickyHeaderIndices: [0, 20] },
        });
        v.update({ observed: 1300 });
        v.deferred = { growth: 0 };
        const frame = v.update({ observed: 1200 });
        const row = frame.rows.find((r) => r.index === 21)!;
        v.update({ frame, measurements: [[row, 10]] });
        expect(v.scroll).toBe(1160);
        // The native event is still moving up from 1200. It predates the 40-point correction.
        v.update({ observed: 1180 });
        expect(v.startBuffered).toBe(20);
        v.update({ observed: 1140 });
        expect(v.startBuffered).toBe(19);
        v.update({ observed: 1180 });
        expect(v.startBuffered).toBe(23);
    });

    test("an offset jump inside the mounted window preserves the last drag direction", () => {
        const v = new Viewport<number>();
        v.drawLimit = Infinity;
        v.update({ height: 200, inputs: { ...inputs, drawDistance: 100, native: true } });
        v.update({ observed: 1225 });
        expect(v.scrollWithin(1215)).toBe(true);
        v.update({ target: { index: 40 } });
        expect(v.startBuffered).toBe(39);
    });

    test("holds the buffer direction across a native content resize but follows genuine reversals", () => {
        // A shrinking row lowers the offset while the scrollbar fraction still advances.
        const cases = [
            { first: 23, name: "immediate resize", steps: [[1218, "new"]] },
            {
                first: 23,
                name: "delayed resize",
                steps: [
                    [1230, "old"],
                    [1221, "new"],
                ],
            },
            {
                first: 21,
                name: "reversal after resize",
                steps: [
                    [1230, "new"],
                    [1221, "new"],
                ],
            },
            { first: 21, name: "reversal before resize", steps: [[1221, "old"]] },
        ] as const;
        for (const { name, steps, first } of cases) {
            const v = new Viewport<number>();
            v.drawLimit = Infinity;
            v.update({
                height: 200,
                inputs: {
                    ...inputs,
                    alwaysRender: { keys: ["0"] },
                    drawDistance: 100,
                    native: true,
                    recycleItems: true,
                },
            });
            const old = v.frame.total;
            const frame = v.update({ nativeSize: old, observed: 1225 });
            const current = v.update({ frame, measurements: [[frame.rows.find((r) => r.index === 30)!, 10]] }).total;
            expect([old, current]).toEqual([5000, 4960]);
            expect(v.startBuffered).toBe(23);
            for (const [observed, size] of steps) v.update({ nativeSize: size === "old" ? old : current, observed });
            expect({ name, start: v.startBuffered }).toEqual({ name, start: first });
            v.update({ nativeSize: current, observed: 1216 });
            expect({ name, start: v.startBuffered }).toEqual({ name, start: 21 });
        }
    });

    test("keeps a covered window with pinned rows, but never counts the gap up to a pin", () => {
        const v = new Viewport<number>();
        v.drawLimit = Infinity;
        v.update({
            height: 200,
            inputs: {
                ...inputs,
                alwaysRender: { indices: [0, 99] },
                drawDistance: 100,
                native: true,
                recycleItems: true,
            },
        });
        const before = v.update({ observed: 1000 });
        expect(before.rows.map((r) => r.index)).toEqual([19, 20, 21, 22, 23, 24, 25, 26, 0, 99]);
        expect(v.update({ observed: 1050 })).toBe(before);
        expect(v.scroll).toBe(1050);
        const after = v.update({ observed: 1130 });
        expect(after).not.toBe(before);
        expect(after.rows.map((r) => r.index)).toEqual([21, 22, 23, 24, 25, 26, 27, 28, 29, 0, 99]);
        const reversed = v.update({ observed: 1090 });
        expect(reversed.rows[0].index).toBe(18);
        expect(reversed.rows.slice(-2).map((r) => r.index)).toEqual([0, 99]);
    });

    test("checks the contiguous end with pins even when the buffer is disabled", () => {
        const v = new Viewport<number>();
        v.update({
            height: 200,
            inputs: { ...inputs, alwaysRender: { indices: [99] }, drawDistance: 0, native: true },
        });
        const frame = v.update({ observed: 5 });
        expect(v.update({ observed: 6 })).toBe(frame);
        expect(v.update({ observed: 55 }).rows.map((r) => r.index)).toEqual([1, 2, 3, 4, 5, 99]);
    });

    test("reuses a web sticky window up to the section boundary in either direction", () => {
        useWebHost();
        const v = new Viewport<number>();
        v.drawLimit = Infinity;
        v.update({
            height: 600,
            inputs: { ...inputs, drawDistance: 400, recycleItems: true, stickyHeaderIndices: [0, 20, 40, 60] },
        });
        const before = v.update({ observed: 1900 });
        expect(v.update({ observed: 1999 })).toBe(before);
        expect(v.activeStickyIndex).toBe(20);
        const after = v.update({ observed: 2000 });
        expect(after.rows.find((row) => row.sticky)?.index).toBe(40);
        expect(v.update({ observed: 2010 })).toBe(after);
        expect(v.update({ observed: 1999 }).rows.find((row) => row.sticky)?.index).toBe(20);
    });

    test("a web resize keeps slots and moves the next sticky boundary with the measured rows", () => {
        useWebHost();
        const v = new Viewport<number>();
        v.drawLimit = Infinity;
        v.update({
            height: 600,
            inputs: { ...inputs, drawDistance: 400, recycleItems: true, stickyHeaderIndices: [0, 20, 40, 60] },
        });
        const frame = v.update({ observed: 1950 });
        const row = frame.rows.find((r) => r.index === 39)!;
        const resized = v.update({ frame, measurements: [[row, 70]] });
        expect(resized.rows.map((r) => r.slot)).toEqual(frame.rows.map((r) => r.slot));
        expect(resized.rows.find((r) => r.index === 40)?.top).toBe(2020);
        expect(frame.rows.find((r) => r.index === 40)?.top).toBe(2000);
        expect(v.update({ observed: 2019 }).rows.find((r) => r.sticky)?.index).toBe(20);
        expect(v.update({ observed: 2020 }).rows.find((r) => r.sticky)?.index).toBe(40);
    });

    test("reuses a native sticky frame until the header or buffered rows change", () => {
        const v = new Viewport<number>();
        v.drawLimit = Infinity;
        v.update({
            height: 200,
            inputs: { ...inputs, native: true, recycleItems: true, stickyHeaderIndices: [0, 10, 20] },
        });
        v.nativeSticky = true;
        const before = v.update({ observed: 495 });
        expect(v.update({ observed: 499 })).toBe(before);
        expect(v.scroll).toBe(499);
        expect(v.activeStickyIndex).toBe(0);
        const after = v.update({ observed: 500 });
        expect(after).not.toBe(before);
        expect(v.activeStickyIndex).toBe(10);
        expect(v.update({ observed: 510 })).toBe(after);
        const edge = v.update({ observed: 525 });
        expect(edge.rows.some((row) => row.index === 16)).toBe(false);
        expect(v.update({ observed: 526 }).rows.some((row) => row.index === 16)).toBe(true);
        v.nativeSticky = false;
        expect(v.update({ observed: 527 }).rows.find((row) => row.sticky)?.top).toBe(527);
    });

    test.each([true, false])("reuses native sticky rows across buffer changes in both directions (ios %s)", (ios) => {
        const v = new Viewport<number>();
        v.drawLimit = Infinity;
        v.nativeSticky = true;
        v.update({
            height: 600,
            inputs: {
                ...inputs,
                drawDistance: 400,
                ios,
                native: true,
                recycleItems: true,
                stickyHeaderIndices: [0, 20, 40, 60],
            },
        });
        const before = v.update({ observed: 1900 });
        expect(v.update({ observed: 1999 })).toBe(before);
        expect(v.activeStickyIndex).toBe(20);
        const after = v.update({ observed: 2000 });
        expect(v.activeStickyIndex).toBe(40);
        expect(after.rows.some((r) => r.index === 40)).toBe(true);
        expect(v.update({ observed: 2100 })).toBe(after);
        const reverse = v.update({ observed: 2050 });
        expect(v.update({ observed: 2001 })).toBe(reverse);
        v.update({ observed: 1999 });
        expect(v.activeStickyIndex).toBe(20);
        v.nativeSticky = false;
        expect(v.update({ observed: 1948 }).rows.find((r) => r.sticky)?.top).toBe(1948);
    });

    test("advances a sticky chat without publishing the same recycled slots again", () => {
        const v = new Viewport<number>();
        v.drawLimit = Infinity;
        v.nativeSticky = true;
        v.update({
            height: 200,
            inputs: {
                ...inputs,
                drawDistance: 100,
                initialScrollAtEnd: true,
                native: true,
                recycleItems: true,
                stickyHeaderIndices: [0, 41, 97],
            },
        });
        v.update({ observed: 4780 });
        const before = v.update({ observed: 4740 });
        // Row 99 leaves the draw window but stays in the same spare slot.
        expect(v.update({ observed: 4700 })).toBe(before);
        expect(v.scroll).toBe(4700);
        expect(v.start).toBe(94);
        expect(v.activeStickyIndex).toBe(41);
        expect(v.frame.rows.find((row) => row.index === 41)?.top).toBe(2050);
        const next = v.update({ observed: 4680 });
        expect(next).not.toBe(before);
        expect(next.rows.some((row) => row.index === 90)).toBe(true);
        expect(next.rows.some((row) => row.index === 99)).toBe(false);
    });

    test("keeps recycled messages across a sticky date when the keyboard moves the buffer", () => {
        const v = new Viewport<number>();
        v.drawLimit = Infinity;
        const chat = {
            ...inputs,
            drawDistance: 100,
            initialScrollAtEnd: true,
            maintainScrollAtEnd: true,
            native: true,
            recycleItems: true,
            stickyHeaderIndices: [0, 50, 94, 97],
        };
        v.update({ height: 200, inputs: chat });
        const before = v.update({ height: 200, inputs: { ...chat, outside: 100 }, suppressFollow: true });
        const focused = v.update({ observed: 4900 });
        expect(v.activeStickyIndex).toBe(97);
        expect(focused.rows.filter((row) => row.sticky).map((row) => row.index)).toEqual([97]);
        expect(before.rows.find((row) => row.index === 94)?.sticky).toBe(true);
        expect(focused.rows.find((row) => row.index === 94)?.top).toBe(4700);
        expect(focused.rows.length).toBeLessThanOrEqual(before.rows.length);
        const swipe = v.update({ observed: 4890 });
        const back = v.update({ observed: 4800 });
        expect(v.activeStickyIndex).toBe(94);
        for (const index of [93, 94, 95, 96, 97]) {
            const row = before.rows.find((r) => r.index === index)!;
            expect(focused.rows.find((r) => r.index === index)?.slot).toBe(row.slot);
            expect(swipe.rows.find((r) => r.index === index)?.slot).toBe(row.slot);
            expect(back.rows.find((r) => r.index === index)?.slot).toBe(row.slot);
        }
        const far = v.update({ observed: 1000 });
        expect(far.rows.every((row) => row.index < 30)).toBe(true);
        expect(new Set(far.rows.map((row) => row.slot)).size).toBe(far.rows.length);
    });

    test("reuses recently visited messages after animating back to the end", () => {
        const v = new Viewport<number>();
        v.drawLimit = Infinity;
        v.update({
            height: 400,
            inputs: {
                ...inputs,
                drawDistance: 200,
                initialScrollAtEnd: true,
                native: true,
                recycleItems: true,
                stickyHeaderIndices: [0, 10, 91],
            },
        });
        const end = v.scroll;
        const visit = (y: number) => v.update({ observed: y }).rows;
        for (let y = end - 50; y >= end - 450; y -= 50) visit(y);
        const messages = v.frame.rows.filter((r) => r.index >= v.startBuffered);
        v.fling = true;
        for (let y = end - 400; y <= end; y += 50) visit(y);
        v.fling = false;
        expect(v.startBuffered).toBe(90);
        const slots = new Map(v.frame.rows.map((r) => [r.index, r.slot]));
        for (const row of messages) expect(slots.get(row.index)).toBe(row.slot);
        for (let y = end - 50; y >= end - 450; y -= 50) {
            for (const row of visit(y)) {
                if (row.index >= v.startBuffered) expect(row.slot).toBe(slots.get(row.index));
            }
        }

        // Scrolling through the whole list must evict the old window.
        v.fling = true;
        for (let y = end - 500; y >= 0; y -= 50) {
            const rows = visit(y);
            expect(rows.length).toBeLessThanOrEqual(2 * (17 + 2));
            expect(new Set(rows.map((r) => r.slot)).size).toBe(rows.length);
        }
        expect(v.frame.rows.every((r) => r.index < 25)).toBe(true);
    });

    test("keeps only source and destination during a distant jump until the landing is observed", () => {
        const viewport = new Viewport<number>();
        let reads = 0;
        viewport.update({
            height: 200,
            inputs: {
                ...inputs,
                data: new Array(1000000),
                keyExtractor: (_, index) => {
                    reads++;
                    return String(index);
                },
            },
        });
        const { generation } = viewport;
        const indices = () => viewport.frame.rows.map((row) => row.index);
        viewport.update({ generation, prepare: 45000000 });
        expect(indices()).toEqual([0, 1, 2, 3, 4, 899999, 900000, 900001, 900002, 900003, 900004]);
        viewport.update({ currentOffset: 45000000, generation, prepare: null });
        expect(indices()).toContain(0);
        expect(indices()).toContain(900000);
        viewport.update({ observed: 45000000 });
        expect(indices()).toEqual([899999, 900000, 900001, 900002, 900003, 900004]);
        expect(reads).toBeLessThan(40);
    });

    test("reuses the frame between boundaries and includes the next row on the first visible pixel", () => {
        const viewport = setup();
        const frame = viewport.update({ observed: 1 });
        expect(viewport.update({ observed: 49 })).toBe(frame);
        expect(viewport.scroll).toBe(49);
        expect(viewport.update({ observed: 50 })).toBe(frame);
        expect(viewport.update({ observed: 51 }).rows.map((row) => row.index)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    });

    test("only resolves new rows when the scroll window overlaps a prepared range", () => {
        const sourceRows = inputs.data.slice();
        const source = sourceFor(sourceRows);
        const types: number[] = [];
        const viewport = new Viewport<number>();
        const props = {
            dataSource: source,
            drawDistance: 50,
            estimatedItemSize: 50,
            getFixedItemSize: () => 50,
            getItemType: (item: number) => {
                types.push(item);
                return "message";
            },
        };
        const first = viewport.update({ height: 200, inputs: props });
        expect(types).toEqual([0, 1, 2, 3, 4]);
        types.length = 0;
        viewport.update({ generation: viewport.generation, prepare: 150 });
        expect(types).toEqual([5, 6, 7]);
        expect(viewport.frame.rows[1]).toBe(first.rows[1]);
        types.length = 0;
        viewport.update({ observed: 150 });
        expect(types).toEqual([]);
        const next = viewport.update({ height: 200, inputs: { ...props, getItemType: () => "changed" } });
        expect(next.rows.every((row) => row.type === "changed")).toBe(true);
    });

    test("merges overlapping windows, replaces pending destinations and cancels", () => {
        const viewport = setup();
        const { generation } = viewport;
        viewport.update({ generation, prepare: 150 });
        expect(viewport.frame.rows.map((row) => row.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
        viewport.update({ generation, prepare: 250 });
        expect(viewport.frame.rows.map((row) => row.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
        viewport.update({ generation, prepare: null });
        expect(viewport.frame.rows.map((row) => row.index)).toEqual([0, 1, 2, 3, 4]);
    });

    test("ignores stale preparation and measurements even after a recycled slot gets the same key", () => {
        const viewport = setup();
        const { generation, frame } = viewport;
        viewport.update({ generation, prepare: 2000 });
        const next = viewport.update({ height: 200, inputs: { ...inputs, dataVersion: 2 } });
        expect(viewport.update({ generation, prepare: 1000 })).toBe(next);
        expect(viewport.update({ frame, measurements: [[frame.rows[0]!, 90]] })).toBe(next);
        expect(next.total).toBe(5000);
        expect(next.rows).toHaveLength(5);
    });

    test("holds the first visible block while a width change invalidates measured heights", () => {
        const dataSource = createDataSource({ getItem: Number, getKey: String, getLength: () => 2401 });
        const list = new Viewport<number>();
        const resize = (cross: number) =>
            list.update({ height: 916, inputs: { cross, dataSource, estimatedItemSize: 275, synchronous: "macos" } });
        const measure = (height: number) => {
            const frame = list.frame;
            list.update({ frame, measurements: [[frame.rows.find((row) => row.index === 1198)!, height]] });
        };
        resize(986);
        list.update({ observed: 1199 * 275 + 27 });
        measure(149);
        expect(list.geometry.offset(1199) - list.scroll).toBe(-27);
        for (const [width, height] of [
            [626, 174],
            [1486, 149],
            [986, 149],
        ]) {
            const scroll = list.scroll;
            resize(width);
            expect(list.scroll).toBe(scroll);
            expect(list.geometry.known(1198)).toBeUndefined();
            expect(list.geometry.offset(1199) - list.scroll).toBe(-27);
            measure(height);
            expect(list.geometry.known(1198)).toBe(height);
            expect(list.geometry.offset(1199) - list.scroll).toBe(-27);
        }
    });

    test("keeps a tall paragraph mounted deep inside it until remeasured", () => {
        for (const size of [true, false]) {
            const list = new Viewport<number>();
            const resize = (cross: number) =>
                list.update({
                    height: 180,
                    inputs: {
                        ...inputs,
                        cross,
                        drawDistance: 0,
                        maintainVisibleContentPosition: { data: !size, size },
                    },
                });
            resize(640);
            const frame = list.update({ observed: 500 });
            list.update({ frame, measurements: [[frame.rows[0], 800]] });
            list.update({ observed: 1100 });
            expect(list.start).toBe(10);
            const reflow = resize(320);
            expect(reflow.rows[0].index).toBe(10);
            expect(list.geometry.known(10)).toBeUndefined();
            list.update({ frame: reflow, measurements: [[reflow.rows[0], 1200]] });
            expect(list.start).toBe(10);
            expect(list.scroll).toBe(1100);
        }
    });

    test("preserves the pixel inside a key through resize, prepend and removal", () => {
        const viewport = setup();
        const frame = viewport.update({ observed: 507 });
        const anchor = frame.rows.find((row) => row.item === 10)!;
        viewport.update({
            frame,
            measurements: [
                [frame.rows[0]!, 125],
                [anchor, 75],
            ],
        });
        expect(viewport.scroll).toBe(582);
        const after = viewport.update({ height: 200, inputs: { ...inputs, data: [-2, -1, ...inputs.data] } });
        expect(after.total).toBe(5200);
        expect(viewport.scroll).toBe(682);
        expect(after.rows.find((row) => row.item === 10)?.slot).toBe(anchor.slot);
        viewport.update({ height: 200, inputs: { ...inputs, data: inputs.data.slice(10) } });
        expect(viewport.scroll).toBe(7);
        expect(viewport.frame.total).toBe(4525);
    });

    test("matches a dense model across mixed jumps, fractional heights, resizes and prepends", () => {
        let data = inputs.data.slice();
        const sizes = new Map<number, number>();
        const size = (item: number) => sizes.get(item) ?? 50;
        const viewport = setup();
        let seed = 7;
        function random(limit: number) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed % limit;
        }
        for (let step = 0; step < 250; step++) {
            const index = random(data.length - 12) + 1;
            const anchor = data[index]!;
            const frame = viewport.update({ target: { index } });
            const measured = frame.rows[random(frame.rows.length)]!;
            const height = random(360) / 4 + 10;
            sizes.set(measured.item, height);
            viewport.update({ frame, measurements: [[measured, height]] });
            if (step % 5 === 0) {
                data = [-step - 1, ...data];
                viewport.update({ height: 200, inputs: { ...inputs, data } });
            }
            const offset = data.slice(0, data.indexOf(anchor)).reduce((sum, item) => sum + size(item), 0);
            const expected = [];
            let top = 0;
            for (const item of data) {
                if (top + size(item) > offset - 50 && top < offset + 250) expected.push([item, top]);
                top += size(item);
            }
            expect(viewport.scroll).toBe(offset);
            expect(viewport.frame.total).toBe(top);
            const { rows } = viewport.frame;
            // Verify the exact draw window and the positions of any adjacent rows still mounted.
            const buffered = rows.filter((row) => row.top + size(row.item!) > offset - 50 && row.top < offset + 250);
            expect(buffered.map((row) => [row.item, row.top])).toEqual(expected);
            expect(new Set(rows.map((row) => row.slot)).size).toBe(rows.length);
            for (const [i, row] of rows.entries()) {
                expect(row.index).toBe(rows[0].index + i);
                expect(row.item).toBe(data[row.index]);
                expect(row.top).toBe(data.slice(0, row.index).reduce((sum, item) => sum + size(item), 0));
                if (!buffered.includes(row)) expect(frame.rows.some((prior) => prior.key === row.key)).toBe(true);
            }
        }
    });

    test("the latest request before the first native layout supersedes the initial index", () => {
        const viewport = new Viewport<number>();
        viewport.update({ target: { index: 10 } });
        viewport.update({ target: { offset: 1225 } });
        viewport.update({ height: 200, inputs: { ...inputs, initialScrollIndex: 1 } });
        expect(viewport.scroll).toBe(1225);
        expect(viewport.frame.rows.map((row) => row.index)).toContain(24);
    });

    test("packs spans, follows the tallest cell, and invalidates its height when column widths change", () => {
        const viewport = new Viewport<number>();
        let span = 3;
        const grid = {
            ...inputs,
            cross: 640,
            numColumns: 4,
            overrideItemLayout(layout: { span?: number }, item: number) {
                if (item === 0) layout.span = span;
            },
        };
        const frame = viewport.update({ height: 200, inputs: grid });
        expect(frame.rows[0]!.width).toBe("75%");
        expect(frame.rows[1]!.left).toBe("75%");
        expect(frame.rows[2]!.top).toBe(50);
        viewport.update({
            frame,
            measurements: [
                [frame.rows[0]!, 90],
                [frame.rows[1]!, 55],
            ],
        });
        expect(viewport.positionAtIndex(2)).toBe(90);
        span = 4;
        const narrow = viewport.update({ height: 200, inputs: { ...grid, cross: 320 } });
        expect(narrow.rows[0]!.width).toBe("100%");
        expect(viewport.positionAtIndex(1)).toBe(50);
        const changed = viewport.update({ height: 200, inputs: { ...inputs, numColumns: 2 } });
        expect(changed.rows[0]!.width).toBe("50%");
        expect(viewport.positionAtIndex(2)).toBe(50);
    });

    test("replays an initial target after an in-place refill", () => {
        const data = inputs.data.slice();
        const viewport = new Viewport<number>();
        for (const version of [0, 1, 2]) {
            if (version === 1) data.length = 0;
            if (version === 2) data.push(...inputs.data);
            viewport.update({ height: 200, inputs: { ...inputs, data, dataVersion: version, initialScrollIndex: 8 } });
            expect(viewport.scroll).toBe(version === 1 ? 0 : 400);
        }
    });

    test("keeps an end follower at the new end unless a jump away is being prepared", () => {
        const viewport = new Viewport<number>();
        const follow = { ...inputs, maintainScrollAtEnd: true };
        viewport.update({ height: 200, inputs: follow });
        viewport.update({ target: { end: true } });
        viewport.update({ height: 200, inputs: { ...follow, data: [...inputs.data, 100] } });
        expect(viewport.scroll).toBe(4850);
        viewport.update({ generation: viewport.generation, prepare: 0 });
        viewport.update({ frame: viewport.frame, measurements: [[viewport.frame.rows.at(-1)!, 150]] });
        expect(viewport.scroll).toBe(4850);
        viewport.update({ observed: 0 });
        viewport.update({ currentOffset: 0, generation: viewport.generation, prepare: null });
        expect(viewport.scroll).toBe(0);
        expect(viewport.frame.rows.length).toBe(5);
    });
});

test("seeks by fixed prefixes, ignores host measurements for fixed items and loads ordinary offsets lazily", () => {
    let calls = 0;
    const viewport = new Viewport<number>();
    const data = new Array<number>(1000000);
    const fixed = {
        ...inputs,
        data,
        getFixedItemSize: (_: number, i: number) => {
            calls++;
            return i % 2 ? 60 : 40;
        },
        keyExtractor: (_: number, i: number) => String(i),
    };
    viewport.update({ height: 200, inputs: fixed });
    viewport.update({ target: { offset: 40000000 } });
    expect(calls).toBeLessThan(25);
    const frame = viewport.update({ target: { index: 301, viewOffset: 15, viewPosition: 0.5 } });
    expect(viewport.scroll).toBe(15040 - 70 - 15);
    const row = frame.rows.find((r) => r.index === 301)!;
    expect(viewport.update({ frame, measurements: [[row, 400]] })).toBe(frame);
    const before = calls;
    viewport.update({ target: { index: 200 } });
    expect(calls).toBe(before);
});

test("does not duplicate an incomplete final grid row in overlapping prepared ranges", () => {
    const viewport = new Viewport<number>();
    viewport.update({ height: 300, inputs: { ...inputs, numColumns: 3 } });
    viewport.update({ target: { end: true } });
    const frame = viewport.update({ generation: viewport.generation, prepare: viewport.scroll - 30 });
    expect(frame.rows.filter((row) => row.index === 99)).toHaveLength(1);
});

test("mutations relocate source measurements and the anchor without loading a distant prefix", () => {
    const viewport = new Viewport<number>();
    let reads = 0;
    const sourceRows = Array.from({ length: 1000000 }, (_, i) => i);
    const source = sourceFor(sourceRows, (item) => {
        reads++;
        return String(item);
    });
    const detach = source.subscribe((edit) => viewport.mutate(source, edit));
    const frame = viewport.update({
        height: 200,
        inputs: {
            dataSource: source,
            drawDistance: 50,
            estimatedItemSize: 50,
            getFixedItemSize: () => undefined,
            initialScrollIndex: 900000,
            maintainVisibleContentPosition: true,
        },
    });
    viewport.update({ frame, measurements: [[frame.rows[0]!, 100]] });
    expect(viewport.scroll).toBe(45000050);
    sourceRows.unshift(-2, -1);
    source.insert(0, 2);
    expect(viewport.scroll).toBe(45000150);
    sourceRows.splice(900012, 0, ...sourceRows.splice(900002, 1));
    source.move(900002, 900012);
    expect(viewport.scroll).toBe(45000650);
    expect(viewport.frame.rows.find((row) => row.top === viewport.scroll)?.item).toBe(900000);
    sourceRows[900001] = 899999;
    source.update(900001);
    expect(viewport.scroll).toBe(45000600);
    expect(viewport.frame.total).toBe(50000100);
    expect(reads).toBeLessThan(60);
    detach();
});

test("checks the old and shifted indices before searching for relocated measurements and anchors", () => {
    const viewport = new Viewport<number>();
    let calls = 0;
    const data = Array.from({ length: 100_000 }, (_, i) => i);
    const update = (next: number[]) =>
        viewport.update({
            height: 200,
            inputs: {
                ...inputs,
                data: next,
                keyExtractor: (value) => {
                    calls++;
                    return String(value);
                },
            },
        });
    update(data);
    const frame = viewport.update({ target: { index: 40_000 } });
    viewport.update({ frame, measurements: frame.rows.map((row) => [row, row.index === 40000 ? 70 : 50]) });
    calls = 0;
    update([-2, -1, ...data]);
    expect(viewport.start).toBe(40002);
    expect(viewport.geometry.known(40002)).toBe(70);
    expect(calls).toBeLessThan(35);
    calls = 0;
    update(data);
    expect(viewport.start).toBe(40000);
    expect(viewport.geometry.known(40000)).toBe(70);
    expect(calls).toBeLessThan(35);
    const reordered = data.slice();
    [reordered[123], reordered[40000]] = [40000, 123];
    update(reordered);
    expect(viewport.start).toBe(123);
    expect(viewport.geometry.known(123)).toBe(70);
});

test("preserves a distant fixed anchor without remeasuring the prefix after edits", () => {
    const viewport = new Viewport<number>();
    const data = Array.from({ length: 100000 }, (_, i) => i);
    let calls = 0;
    const opts = {
        ...inputs,
        data,
        drawDistance: 250,
        getFixedItemSize: (id: number) => {
            calls++;
            return id % 2 ? 55 : 40;
        },
    };
    viewport.update({ height: 300, inputs: opts });
    viewport.update({ observed: 3000013 });
    const index = viewport.start;
    const top = viewport.positionAtIndex(index) - viewport.scroll;
    calls = 0;
    viewport.update({ height: 300, inputs: { ...opts, data: [-1, ...data] } });
    expect(viewport.start).toBe(index + 1);
    expect(viewport.positionAtIndex(index + 1) - viewport.scroll).toBe(top);
    expect(calls).toBeLessThan(35);
    viewport.update({ target: { index: 65000, viewPosition: 0 } });
    expect(viewport.scroll).toBe(32500 * 95);
});

test("realigns sparse targets after resolving different fixed sizes in the landing window", () => {
    const viewport = new Viewport<number>();
    const sourceRows = Array.from({ length: 100_000 }, (_, i) => i);
    const source = sourceFor(sourceRows);
    let calls = 0;
    viewport.update({
        height: 500,
        inputs: {
            dataSource: source,
            drawDistance: 250,
            estimatedItemSize: 50,
            getFixedItemSize: (id) => {
                calls++;
                return id % 2 ? 60 : 40;
            },
        },
    });
    for (const index of [80000, 401, 95600, 18001, 64000, 2000]) {
        const viewPosition = index % 2 ? 0.5 : 0;
        const frame = viewport.update({ target: { index, viewPosition } });
        const row = frame.rows.find((r) => r.index === index)!;
        expect(row.top - viewport.scroll).toBe(viewPosition * 440);
        if (!viewPosition) expect(viewport.start).toBe(index);
    }
    expect(calls).toBeLessThan(190);
});

test("retains a measured array prefix across immutable append and same-key edits without re-reading every key", () => {
    const viewport = new Viewport<{ id: number }>();
    let calls = 0;
    const keyExtractor = (row: { id: number }) => {
        calls++;
        return String(row.id);
    };
    let data = Array.from({ length: 1022 }, (_, id) => ({ id }));
    function update() {
        return viewport.update({
            height: 250,
            inputs: {
                data,
                drawDistance: 100,
                estimatedItemSize: 50,
                keyExtractor,
                maintainVisibleContentPosition: true,
            },
        });
    }
    update();
    for (let i = 0; i < 500; i += 5) {
        const frame = viewport.update({ target: { index: i } });
        viewport.update({ frame, measurements: frame.rows.map((r) => [r, r.index === 10 ? 70 : 50]) });
    }
    for (let id = 1022; id < 1027; id++) {
        calls = 0;
        data = [...data, { id }];
        const frame = update();
        if (id !== 1024) expect(calls).toBeLessThan(30);
        expect(frame.total).toBe(data.length * 50 + 20);
        expect(viewport.positionAtIndex(data.length - 1)).toBe((data.length - 1) * 50 + 20);
    }
    calls = 0;
    data = data.slice();
    data[495] = { id: 495 };
    expect(update().rows.find((r) => r.index === 495)?.item).toBe(data[495]);
    expect(calls).toBeLessThan(30);
    data = data.slice();
    [data[10], data[999]] = [data[999]!, data[10]!];
    update();
    expect(viewport.geometry.known(999)).toBe(70);
    expect(viewport.positionAtIndex(495)).toBe(495 * 50);
});

test.each([false, true])(
    "samples distant starts and resolves unknown heights on later array navigation (follow end %s)",
    (maintainScrollAtEnd) => {
        let calls = 0;
        const v = new Viewport<number>();
        const data = Array.from({ length: 100000 }, (_, i) => i);
        v.update({
            height: 500,
            inputs: {
                ...inputs,
                data,
                drawDistance: 0,
                estimateFromRows: "visible",
                getFixedItemSize: (id) => {
                    calls++;
                    return id === 50100 ? 400 : 100;
                },
                initialScrollIndex: { index: 10000, viewOffset: 500000 },
                maintainScrollAtEnd,
            },
        });
        expect(v.scroll).toBe(500000);
        expect(v.frame.total).toBe(10000000);
        expect(v.start).toBe(5000);
        expect(calls).toBeLessThan(100);
        v.update({ target: { index: 90000 } });
        expect(v.start).toBe(90000);
        expect(v.scroll).toBe(9000300);
        const afterSeek = calls;
        v.update({ target: { index: 70000 } });
        expect(v.scroll).toBe(7000300);
        expect(calls).toBe(afterSeek);
    },
);

test("a zero estimate can locate a sized tail after a run of collapsed rows", () => {
    const v = new Viewport<number>();
    const data = Array.from({ length: 2000 }, (_, i) => i);
    v.update({
        height: 500,
        inputs: {
            ...inputs,
            data,
            estimatedItemSize: 0,
            estimateFromRows: "visible",
            getFixedItemSize: (i) => (i === 1900 ? 400 : i === 1999 ? 100 : i === 0 ? undefined : 0),
            initialScrollAtEnd: true,
        },
    });
    expect(v.frame.total).toBe(500);
    expect(v.positionAtIndex(1999)).toBe(400);
    expect(v.frame.rows.filter((row) => v.geometry.size(row.index)).map((row) => row.index)).toEqual([1900, 1999]);
});

test("retains measured offsets through a transient empty array and invalidates them on dataKey changes", () => {
    const v = new Viewport<number>();
    let reads = 0;
    const props = {
        ...inputs,
        keyExtractor: (item: number) => {
            reads++;
            return String(item);
        },
        maintainVisibleContentPosition: false,
    };
    const frame = v.update({ height: 200, inputs: props });
    v.update({ frame, measurements: [[frame.rows[0], 80]] });
    v.update({ height: 200, inputs: { ...props, data: [] } });
    reads = 0;
    const data = Array.from({ length: 100000 }, (_, i) => i);
    v.update({ height: 200, inputs: { ...props, data, initialScrollIndex: 10 } });
    expect(v.positionAtIndex(1)).toBe(80);
    expect(v.scroll).toBe(530);
    expect(reads).toBeLessThan(100);
    v.update({ height: 200, inputs: { ...props, data: [] } });
    v.update({ height: 200, inputs: { ...props, data, dataKey: "fresh" } });
    expect(v.positionAtIndex(1)).toBe(50);
});

test.each([true, false])("refilling after a page break keeps the measured estimate, keyed %s", (keyed) => {
    const v = new Viewport<number>();
    const props = {
        ...inputs,
        data: [0, 1, 2, 3],
        drawDistance: 0,
        estimateFromRows: "visible" as const,
        keyExtractor: keyed ? (item: number) => String(item % 10) : undefined,
    };
    const frame = v.update({ height: 150, inputs: props });
    v.update({ frame, measurements: frame.rows.slice(0, 3).map((row) => [row, 80] as const) });
    v.update({ height: 150, inputs: { ...props, data: [] } });
    const refill = v.update({ height: 150, inputs: { ...props, data: [10, 11, 12, 13], dataKey: "new" } });
    expect(v.geometry.known(0)).toBe(keyed ? 80 : undefined);
    expect(v.positionAtIndex(1)).toBe(80);
    v.update({ frame: refill, measurements: [[refill.rows[0], 60]] });
    expect(v.positionAtIndex(1)).toBe(60);
});

test.each(["scroll", "scroll and window", "window", "both then window"])("holds rows scrolling up via %s", (mode) => {
    const v = new Viewport<number>();
    const sizes = [45, 75, 100, 53, 75, 43, 25];
    const size = (i: number) => sizes[i % sizes.length];
    const height = 360;
    const step = 270;
    v.update({
        height,
        inputs: {
            ...inputs,
            data: Array.from({ length: 600 }, (_, i) => i),
            drawDistance: 80,
            estimatedItemSize: 60,
            getFixedItemSize: (item) => (item % 3 === 0 ? undefined : size(item)),
            initialScrollAtEnd: true,
            ios: mode !== "scroll",
            maintainScrollAtEnd: true,
            native: true,
            nativeAnchor: true,
            synchronous: mode === "scroll" ? undefined : true,
        },
    });
    function measure() {
        const { frame } = v;
        v.update({
            frame,
            measurements: frame.rows
                .filter((r) => !r.fixed && v.geometry.known(r.index) === undefined)
                .map((row) => [row, size(row.index)]),
        });
    }
    for (let i = 0; i < 4; i++) measure();
    let matched = 0;
    for (let pass = 0; pass < 75; pass++) {
        const before = v.scroll;
        const adjusted = v.shift;
        const stayed = v.frame.rows.filter(
            (row) => row.top < before + height - step && row.top + size(row.index) > before,
        );
        const next = before - step;
        const confirm = mode === "window" || (mode === "both then window" && pass > 0);
        if (!confirm) v.update({ observed: next });
        if (mode !== "scroll") {
            const { generation } = v;
            v.update({
                confirm,
                generation,
                window: { after: 80, before: height, generation, offset: next, viewport: height },
            });
        }
        for (let phase = 0; phase < 2; phase++) {
            if (phase) measure();
            expect(v.scroll).toBe(next + v.shift - adjusted);
            for (const prior of stayed) {
                const row = v.frame.rows.find((r) => r.key === prior.key)!;
                expect(row.top - v.scroll).toBe(prior.top - before + step);
                matched++;
            }
        }
    }
    expect(matched).toBeGreaterThan(100);
    const shift = v.shift;
    v.update({ observed: v.scroll - height * 3 });
    expect(v.shift).toBe(shift);
});

test("a distant collection jump estimates by type only within the new window", () => {
    const v = new Viewport<number>();
    const sourceRows = Array.from({ length: 2000 }, (_, i) => i);
    const source = sourceFor(sourceRows);
    const detach = source.subscribe((edit) => v.mutate(source, edit));
    const frame = v.update({
        height: 300,
        inputs: {
            dataSource: source,
            drawDistance: 150,
            estimatedItemSize: 100,
            estimateFromRows: "visible",
            getFixedItemSize: (n) => (n === -2 ? 40 : n === 2 || n === 3 ? 100 : undefined),
            getItemType: (n) => (n === 1 || n === -1 ? "large" : "small"),
            maintainVisibleContentPosition: true,
            native: true,
            nativeAnchor: true,
        },
    });
    v.update({
        frame,
        measurements: [
            [frame.rows[0], 60],
            [frame.rows[1], 800],
        ],
    });
    expect(v.geometry.estimate).toBe(430);
    v.update({ observed: 3000 });
    const start = v.start;
    const row = v.positionAtIndex(start) - v.scroll;
    const added = [-2, -1, ...Array.from({ length: 40 }, (_, i) => -3 - i)];
    sourceRows.unshift(...added);
    source.insert(0, added.length);
    expect(v.positionAtIndex(start + 42) - v.scroll).toBe(row);
    expect(v.geometry.size(1)).toBe(430);
    v.update({ nativeSize: v.frame.total + 1, observed: 0 });
    expect(v.geometry.size(1)).toBe(430);
    v.update({ observed: 3000 });
    v.update({ nativeSize: v.frame.total, observed: 0 });
    expect(v.geometry.size(1)).toBe(800);
    expect(v.geometry.known(1)).toBeUndefined();
    expect(v.geometry.averages().large).toEqual({ average: 800, count: 1 });
    expect(v.positionAtIndex(2)).toBe(840);
    expect(v.geometry.size(2)).toBe(430);
    expect(v.frame.rows.map((r) => r.index)).toEqual([0, 1]);
    sourceRows.unshift(-99);
    source.insert(0, 1);
    expect(v.geometry.size(2)).toBe(800);
    source.update(2);
    expect(v.geometry.size(2)).toBe(430);
    v.update({ target: { offset: 3000 } });
    v.update({ target: { offset: 0 } });
    expect(v.geometry.size(2)).toBe(800);
    const message = v.frame.rows.find((r) => r.item === -1)!;
    v.update({ frame: v.frame, measurements: [[message, 810]] });
    expect(v.geometry.known(2)).toBe(810);
    expect(v.geometry.averages().large).toEqual({ average: 805, count: 2 });
    detach();
});

test("a collection prepend preserves fixed deviations without rereading the uniform rows", () => {
    const v = new Viewport<number>();
    const sourceRows = Array.from({ length: 100000 }, (_, i) => i);
    const source = sourceFor(sourceRows);
    const detach = source.subscribe((edit) => v.mutate(source, edit));
    let reads = 0;
    v.update({
        height: 200,
        inputs: {
            dataSource: source,
            drawDistance: 100,
            estimatedItemSize: 50,
            getFixedItemSize: (row) => {
                reads++;
                return row === 0 ? 30 : 50;
            },
            maintainVisibleContentPosition: true,
            native: true,
            nativeAnchor: true,
        },
    });
    for (let i = 10; i <= 10000; i += 10) v.update({ observed: 50 * i - 20 });
    expect(v.start).toBe(10000);
    reads = 0;
    sourceRows.unshift(-1);
    source.insert(0, 1);
    expect(v.scroll).toBe(500030);
    expect(v.shift).toBe(50);
    expect(v.start).toBe(10001);
    expect(reads).toBeLessThan(15);
    detach();
});

test("preserves the last surviving row as forward scrolling and prewarm discover a larger predecessor", () => {
    const v = new Viewport<number>();
    v.drawLimit = 0;
    v.update({
        height: 400,
        inputs: {
            ...inputs,
            data: Array.from({ length: 200 }, (_, i) => i),
            drawDistance: 1200,
            estimatedItemSize: 100,
            getFixedItemSize: (item) => (item === 49 ? 200 : 100),
            native: true,
            nativeAnchor: true,
        },
    });
    v.update({ observed: 5000 });
    expect(v.geometry.known(49)).toBeUndefined();
    expect(v.positionAtIndex(53)).toBe(5300);
    v.drawLimit = Infinity;
    v.update({ observed: 5350 });
    expect(v.geometry.known(49)).toBe(200);
    expect(v.positionAtIndex(53) - v.scroll).toBe(-50);
    expect(v.shift).toBe(100);
});

test.each([170, -170])("keeps the next native draw covered during steady %i point steps", (step) => {
    const v = new Viewport<number>();
    v.drawLimit = Infinity;
    const height = 600;
    v.update({
        height,
        inputs: {
            ...inputs,
            drawDistance: 250,
            estimatedItemSize: 150,
            getFixedItemSize: () => 150,
            initialScrollAtEnd: step < 0,
            native: true,
            recycleItems: true,
            synchronous: true,
        },
    });
    const start = v.scroll;
    for (let i = 1; i <= 40; i++) {
        // Native can move again before JS commits a new set of rows.
        const observed = start + step * i;
        const { rows } = v.frame;
        expect(rows[0].top).toBeLessThanOrEqual(observed);
        expect(rows[rows.length - 1].top + 150).toBeGreaterThanOrEqual(observed + height);
        v.update({ observed });
    }
});

test("keeps an index target on top when the row above it measures taller", () => {
    const v = new Viewport<number>();
    v.update({
        height: 600,
        inputs: {
            ...inputs,
            data: Array.from({ length: 10000 }, (_, i) => i),
            drawDistance: 250,
            estimatedItemSize: 224.889,
            native: true,
            recycleItems: true,
            synchronous: true,
        },
    });
    // The summed row offset lands on a floating-point boundary that the search used to give to the row above.
    const index = 1193;
    v.update({ target: { index, viewPosition: 0 } });
    expect(v.start).toBe(index);
    const frame = v.frame;
    const sizes = new Map([
        [index - 2, 110],
        [index - 1, 350],
        [index, 74.666664],
    ]);
    v.update({ frame, measurements: frame.rows.map((row) => [row, sizes.get(row.index) ?? 54.666668]) });
    expect(v.start).toBe(index);
    expect(v.scroll).toBeCloseTo(v.leading + v.positionAtIndex(index), 6);
});

test.each(["observed", "imperative"])(
    "keeps the screen anchor when an overscan row measures after a buffered %s scroll",
    (kind) => {
        const v = new Viewport<number>();
        v.drawLimit = Infinity;
        v.update({
            height: 250,
            inputs: { ...inputs, drawDistance: 300, native: true, nativeAnchor: true },
        });
        v.update({ observed: 1500 });
        const { frame } = v;
        const prior = frame.rows.find((row) => row.index === 29)!;
        const visible = frame.rows.find((row) => row.index === 31)!;
        if (kind === "observed") expect(v.update({ observed: 1550 })).toBe(frame);
        else expect(v.scrollWithin(1550)).toBe(true);
        expect(visible.top - v.scroll).toBe(0);
        const next = v.update({ frame, measurements: [[prior, 80]] });
        const after = next.rows.find((row) => row.key === visible.key)!;
        expect(after.top - v.scroll).toBe(0);
        expect(v.shift).toBe(30);
    },
);

test("a wider native window after a buffered scroll keeps the reader's row in place", () => {
    const v = new Viewport<number>();
    v.drawLimit = Infinity;
    v.update({
        height: 250,
        inputs: { ...inputs, drawDistance: 300, getFixedItemSize: () => 70, native: true, nativeAnchor: true },
    });
    v.update({ observed: 3000 });
    const { frame } = v;
    const offset = v.scroll + 40;
    expect(v.update({ observed: offset })).toBe(frame);
    const reader = frame.rows.find((row) => row.top + 70 > offset)!;
    const first = v.startBuffered;
    const next = v.update({
        generation: v.generation,
        window: { after: 300, before: 1200, generation: v.generation, offset, viewport: 250 },
    });
    expect(v.startBuffered).toBeLessThan(first);
    const after = next.rows.find((row) => row.key === reader.key)!;
    expect(after.top).not.toBe(reader.top);
    expect(after.top - v.scroll).toBe(reader.top - offset);
});

test("tail edits preserve sparse fixed and measured heights without revisiting earlier windows", () => {
    const sourceRows = Array.from({ length: 10000 }, (_, i) => i);
    const source = sourceFor(sourceRows);
    const v = new Viewport<number>();
    let calls = 0;
    const props = {
        dataSource: source,
        drawDistance: 200,
        estimatedItemSize: 50,
        getFixedItemSize: (n: number) => {
            calls++;
            return n === 2 ? undefined : n % 2 ? 60 : 40;
        },
        maintainVisibleContentPosition: true,
    };
    source.subscribe((edit) => v.mutate(source, edit));
    const first = v.update({ height: 300, inputs: props });
    v.update({ frame: first, measurements: [[first.rows[2], 76]] });
    for (let i = 1; i < 40; i++) v.update({ observed: i * 8500 });
    const before = v.frame.total;
    const start = v.start;
    calls = 0;
    for (let i = 0; i < 12; i++) {
        sourceRows.push(10000 + i);
        source.insert(sourceRows.length - 1);
    }
    expect(calls).toBe(0);
    expect(v.frame.total).toBe(before + 600);
    expect(v.start).toBe(start);
    expect(v.geometry.known(2)).toBe(76);
    source.batch(() => {
        sourceRows.push(10012);
        source.insert(sourceRows.length - 1);
        sourceRows.splice(1, 1, 12926);
        source.remove(1, 1);
        source.insert(1, 1);
    });
    v.update({ target: { offset: 0 } });
    expect(v.geometry.known(1)).toBe(40);
    expect(v.geometry.known(2)).toBe(76);
});

describe("row estimates across list remounts", () => {
    function savedList() {
        const data = Array.from({ length: 40 }, (_, id) => ({ id }));
        const options = {
            cross: 320,
            data,
            dataVersion: 1,
            drawDistance: 0,
            estimatedItemSize: 50,
            keyExtractor: (item: { id: number }) => String(item.id),
            renderItem: () => null,
        };
        const mount = (overrides = {}) => {
            const v = new Viewport<{ id: number }>();
            v.update({ height: 200, inputs: { ...options, ...overrides } });
            return v;
        };
        const first = mount();
        const frame = first.frame;
        first.update({ frame, measurements: frame.rows.map((r) => [r, 400]) });
        first.remember();
        return { data, mount, options };
    }

    test("uses cached heights for layout and measures mounted rows again", () => {
        const { data, mount, options } = savedList();
        for (const placeholder of [[], [{ id: -1 }]]) {
            const list = mount({ data: placeholder });
            const before = list.frame;
            if (before.rows.length) list.update({ frame: before, measurements: [[before.rows[0]!, 75]] });
            list.update({ height: 200, inputs: { ...options, data: [...data] } });
            expect(list.geometry.offset(1)).toBe(400);
            expect(list.geometry.known(0)).toBeUndefined();
            expect(list.endBuffered).toBeLessThan(3);
        }
        const list = mount({ data: [...data] });
        const { frame } = list;
        expect(list.geometry.offset(1)).toBe(400);
        expect(list.geometry.knownSizes.size).toBe(0);
        list.update({ frame, measurements: [[frame.rows[0]!, 300]] });
        expect(list.geometry.offset(1)).toBe(300);
        expect(list.geometry.known(0)).toBe(300);
        list.remember();
        const alias = mount({ keyExtractor: (item: { id: number }) => String(item.id) });
        expect(alias.geometry.offset(1)).toBe(300);
        alias.reset();
        expect(mount().geometry.offset(1)).toBe(50);
    });

    test.each(["insert", "replace", "move"])(
        "drops a cached height when a %s operation puts another item at its index",
        (edit) => {
            const { data, mount, options } = savedList();
            const list = mount();
            list.update({ frame: list.frame, measurements: [[list.frame.rows[0]!, 300]] });
            expect(list.geometry.size(2)).toBe(400);
            const next = data.slice();
            if (edit === "move") next.push(next.splice(2, 1)[0]!);
            else next.splice(2, edit === "insert" ? 0 : 1, { id: 100 });
            list.update({ height: 200, inputs: { ...options, data: next } });
            expect(list.geometry.known(0)).toBe(300);
            expect(list.geometry.size(2)).toBe(50);
        },
    );

    test("refuses stale measurements and clears estimates across rebuilt arrays", () => {
        const { data, mount } = savedList();
        for (const props of [
            { cross: 400 },
            { dataVersion: 2 },
            { data: data.map((item) => ({ ...item })) },
            { horizontal: true },
            { ItemSeparatorComponent: () => null },
            { extraData: 1 },
            { renderItem: () => null },
            { keyExtractor: () => "different" },
            { data: data.slice(0, 1) },
        ]) {
            expect(mount(props).geometry.size(0)).toBe(50);
        }
        expect(mount({ getFixedItemSize: () => 88 }).geometry.size(0)).toBe(88);
        const swapped = mount();
        swapped.update({ height: 200, inputs: { ...swapped.inputs, data: data.map((item) => ({ ...item })) } });
        expect(swapped.geometry.size(0)).toBe(50);
        const list = mount({ data: [...data] });
        expect(list.geometry.size(0)).toBe(400);
        list.reset("full");
        expect(mount().geometry.size(0)).toBe(50);
    });
});

test("keeps an already drawn forward row when measuring its neighbour pushes it outside overscan", () => {
    const v = new Viewport<number>();
    v.drawLimit = Infinity;
    v.update({ height: 200, inputs: { ...inputs, drawDistance: 200, native: true } });
    v.update({ observed: 300 });
    const { frame } = v;
    const last = frame.rows.at(-1)!;
    v.update({ frame, measurements: [[frame.rows.at(-2)!, 130]] });
    expect(v.frame.rows.at(-1)?.slot).toBe(last.slot);
    expect(v.frame.rows.at(-1)?.key).toBe(last.key);
    v.update({ observed: 1500 });
    expect(v.frame.rows.some((r) => r.key === last.key)).toBe(false);
});

test("keeps the leading chat buffer mounted while a streaming message is remeasured", () => {
    const sourceRows = Array.from({ length: 20 }, (_, id) => ({ id }));
    const source = sourceFor(sourceRows, (item) => String(item.id));
    const v = new Viewport<{ id: number }>();
    const detach = source.subscribe((edit) => v.mutate(source, edit));
    v.update({
        height: 200,
        inputs: {
            dataSource: source,
            drawDistance: 100,
            estimatedItemSize: 100,
            maintainScrollAtEnd: true,
            native: true,
        },
    });
    v.update({ target: { end: true } });
    const first = v.frame.rows[0];
    sourceRows.push({ id: 20 });
    source.insert(sourceRows.length - 1);
    expect(v.frame.rows[0].key).toBe(first.key);
    const measure = (height: number) => v.update({ frame: v.frame, measurements: [[v.frame.rows.at(-1)!, height]] });
    measure(25);
    const top = v.frame.rows[0];
    for (const height of [25, 40, 55]) {
        sourceRows[20] = { id: 20 };
        source.update(20);
        expect(v.geometry.known(20)).toBeUndefined();
        expect(v.geometry.size(20)).toBe(height);
        expect(v.frame.rows[0].slot).toBe(top.slot);
        expect(v.frame.rows[0].key).toBe(top.key);
        measure(height + 15);
        expect(v.geometry.known(20)).toBe(height + 15);
        expect(v.scroll).toBe(v.frame.total - 200);
    }
    sourceRows[20] = { id: 21 };
    source.batch(() => {
        source.remove(20);
        source.insert(20);
    });
    expect(v.geometry.size(20)).toBe(100);
    detach();
});

test.each([false, true])(
    "a macOS jump up from the end keeps the held source while destination rows measure (collection %s)",
    (collection) => {
        const viewport = new Viewport<number>();
        const data = Array.from({ length: 1000 }, (_, i) => i);
        const props = {
            ...inputs,
            ...(collection ? { data: undefined, dataSource: sourceFor(data) } : { data }),
            synchronous: "macos" as const,
        };
        viewport.update({ height: 200, inputs: props });
        viewport.update({ target: { end: true } });
        const source = viewport.scroll;
        const destination = Math.round(source / 2);
        const frame = viewport.update({ generation: viewport.generation, prepare: destination });
        const above = frame.rows.filter((row) => row.top < source);
        expect(above.length).toBeGreaterThan(0);
        viewport.update({ frame, measurements: above.map((row) => [row, 90]) });
        expect(viewport.scroll).toBe(source);
        viewport.update({ currentOffset: destination, generation: viewport.generation, prepare: null });
        const landed = viewport.update({ observed: destination });
        expect(viewport.scroll).toBe(destination);
        expect(landed.rows[0].top).toBeLessThanOrEqual(destination);
        expect(landed.rows.at(-1)!.top + 50).toBeGreaterThanOrEqual(destination + 200);
        // Ordinary measurements outside a preparation still anchor the visible rows.
        const first = landed.rows.find((row) => row.top >= destination)!;
        const offset = first.top - viewport.scroll;
        const next = viewport.update({ frame: landed, measurements: landed.rows.map((row) => [row, 70]) });
        expect(next.rows.find((row) => row.key === first.key)!.top - viewport.scroll).toBeCloseTo(offset, 5);
    },
);

test("macOS keeps the end queued when the old scroll offset arrives during paragraph reflow", () => {
    const view = new Viewport<number>();
    const resize = (cross: number) =>
        view.update({
            height: 200,
            inputs: {
                ...inputs,
                cross,
                drawDistance: 300,
                maintainScrollAtEnd: { on: { itemLayout: true, layout: true } },
                maintainScrollAtEndThreshold: 0,
                native: true,
                synchronous: "macos",
            },
        });
    resize(866);
    view.update({ nativeSize: 5000, observed: 4800 });
    const frame = resize(586);
    const above = frame.rows.find((row) => row.index === 95)!;
    const last = frame.rows.find((row) => row.index === 99)!;
    view.update({
        frame,
        measurements: [
            [above, 424],
            [last, 497],
        ],
    });
    expect(view.frame.total).toBe(5821);
    expect(view.queuedEnd).toBe(true);
    expect(view.scroll).toBe(4800);
    view.update({ nativeSize: 5000, observed: 4800.14 });
    expect(view.queuedEnd).toBe(true);
    // A real reversal still cancels the pending move.
    view.update({ nativeSize: 5821, observed: 4760 });
    expect(view.queuedEnd).toBe(false);
});

test("a fixed-size shrink at the end follows the native clamp without a second anchor shift", () => {
    const view = new Viewport<number>();
    const data = [0, 1, 2];
    const resize = (extraData: number) =>
        view.update({
            height: 200,
            inputs: {
                ...inputs,
                data,
                estimatedItemSize: 100,
                extraData,
                getFixedItemSize: (item) => (item === 0 ? extraData : 100),
                maintainScrollAtEnd: true,
                native: true,
                nativeAnchor: true,
            },
        });
    resize(200);
    view.update({ observed: 200 });
    const shift = view.shift;
    resize(100);
    expect(view.scroll).toBe(100);
    expect(view.shift).toBe(shift);
    view.update({ nativeSize: 300, observed: 100 });
    expect(view.scroll).toBe(100);
    expect(view.intent).toBe(true);
});

test("replacing an Android command keeps the original pool until the landing is observed", () => {
    const view = new Viewport<number>();
    view.update({ height: 200, inputs: { ...inputs, native: true, recycleItems: true, synchronous: true } });
    const generation = view.generation;
    const mounted = () => [...view.frame.rows, ...view.released.values()];
    view.update({ observed: 1000 });
    const pool = mounted().length;
    view.update({ currentOffset: 1000, generation, prepare: 2500 });
    view.update({ currentOffset: 1000, generation, prepare: 4000 });
    view.update({ currentOffset: 4000, generation, prepare: null });
    expect(mounted().map((row) => row.index)).toEqual(expect.arrayContaining([20, 23, 80, 83]));
    view.update({ observed: 4000 });
    expect(mounted()).toHaveLength(pool);
    expect(mounted().map((row) => row.index)).toContain(80);

    // A small step should recycle the outgoing cell, not mount into the vacant jump slots.
    const slots = mounted().map((row) => row.slot);
    view.update({ observed: 4050 });
    expect(mounted().map((row) => row.slot)).toEqual(expect.arrayContaining(slots));
    expect(mounted()).toHaveLength(pool);
});

test.each([1000, 2120])("measurement while an Android raw command prepares %i", (destination) => {
    const view = new Viewport<number>();
    view.update({ height: 200, inputs: { ...inputs, native: true, synchronous: true } });
    const source = 2200;
    view.update({ observed: source });
    const generation = view.generation;
    const frame = view.update({ currentOffset: source, generation, prepare: destination });
    const row = frame.rows.find((item) => item.index === 43)!;
    view.update({ frame, measurements: [[row, 80]] });
    expect(view.geometry.size(43)).toBe(80);
    // A source correction is another scrollTo and would supersede a distant command.
    // Nearby drag steps still need to hold the reader's place.
    expect(view.scroll).toBe(destination === 1000 ? source : source + 30);
    view.update({ currentOffset: destination, generation, prepare: null });
    view.update({ observed: destination });
    expect(view.scroll).toBe(destination);
});

test.each([false, true])("native animation owns the offset as rows measure (initial anchor %s)", (initial) => {
    const view = new Viewport<number>();
    view.update({
        height: 200,
        inputs: { ...inputs, initialScrollAtEnd: initial, native: true, synchronous: true },
    });
    if (!initial) view.update({ target: { end: true } });
    const source = view.scroll;
    const generation = view.generation;
    const frame = view.update({ animated: true, currentOffset: source, generation, prepare: 1000 });
    const row = frame.rows.find((item) => item.index === 20)!;
    view.update({ frame, measurements: [[row, 110]] });
    expect(view.geometry.size(20)).toBe(110);
    expect(view.scroll).toBe(source);
    view.update({ currentOffset: 1000, generation, prepare: null });
    view.update({ observed: 1000 });
    expect(view.scroll).toBe(1000);
    view.update({ frame: view.frame, measurements: [[view.frame.rows[0], 70]] });
    expect(view.scroll).toBe(1020);
});

test.each([false, true])(
    "Android raw jumps keep their absolute offset through first measurements (quiet %s)",
    (quiet) => {
        const view = new Viewport<number>();
        view.update({ height: 200, inputs: { ...inputs, drawDistance: 250, native: true, synchronous: true } });
        const generation = view.generation;
        const destination = 4000;
        view.update({ currentOffset: 0, generation, prepare: 2500 });
        view.update({ generation, prepare: null });
        view.update({ currentOffset: 0, generation, prepare: destination });
        if (!quiet) view.update({ observed: destination });
        view.update({
            confirm: quiet,
            currentOffset: destination,
            generation,
            prepare: null,
            window: { after: 250, before: 250, generation, offset: destination, viewport: 200 },
        });
        const row = (index: number) => view.frame.rows.find((item) => item.index === index)!;
        view.update({ frame: view.frame, measurements: [[row(77), 62]] });
        expect(view.geometry.size(77)).toBe(62);
        expect(view.scroll).toBe(destination);
        view.update({
            frame: view.frame,
            measurements: [
                [row(78), 38],
                [row(77), 82],
            ],
        });
        expect(view.scroll).toBe(destination + 20);
        view.update({ observed: 3000 });
        view.update({ frame: view.frame, measurements: [[row(59), 65]] });
        expect(view.scroll).toBe(3015);
    },
);

test("a cancelled Android command does not suppress size anchoring", () => {
    const view = new Viewport<number>();
    view.update({ height: 200, inputs: { ...inputs, native: true, synchronous: true } });
    const generation = view.generation;
    view.update({ currentOffset: 0, generation, prepare: 1000 });
    view.update({ generation, prepare: null });
    const frame = view.update({ observed: 1000 });
    view.update({ frame, measurements: [[frame.rows.find((row) => row.index === 19)!, 65]] });
    expect(view.scroll).toBe(1015);
});

test("an unordered sticky header is active as soon as its grid row reaches the top", () => {
    for (const [numColumns, stickyHeaderIndices] of [
        [1, [19, 0, 60, 7]],
        [2, [19, 0, 60, 7]],
        [2, [0, 7, 19, 60]],
    ] as const) {
        const viewport = new Viewport<number>();
        const data = Array.from({ length: 200 }, (_, i) => i);
        const grid = { data, estimatedItemSize: 50, numColumns, stickyHeaderIndices: [...stickyHeaderIndices] };
        viewport.update({ height: 400, inputs: grid });
        for (let offset = 0; offset < 4000; offset += 10) {
            viewport.update({ observed: offset });
            // In an unordered array the last eligible entry wins.
            const expected = grid.stickyHeaderIndices.findLast((i) => viewport.geometry.offset(i) <= offset);
            expect(viewport.activeStickyIndex).toBe(expected!);
        }
    }
});
