import { Controls } from "@/experimental/Controls";
import { type ListInputs, Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";

function middle(extra: ListInputs<number> = {}) {
    const v = new Viewport<number>();
    const inputs = {
        data: Array.from({ length: 10_000 }, (_, i) => i),
        drawDistance: 250,
        estimatedItemSize: 50,
        initialScrollIndex: { index: 5000, viewPosition: 0.5 },
        ios: true,
        keyExtractor: String,
        maintainVisibleContentPosition: true,
        native: true,
        recycleItems: true,
        synchronous: true,
        ...extra,
    };
    v.drawLimit = Infinity;
    v.update({ height: 600, inputs });
    return v;
}
test("the first movement from a middle row and a quick reversal both fit in the mounted window", () => {
    for (const sign of [-1, 1]) {
        const v = middle({ getFixedItemSize: () => 50 });
        const check = (y: number) => {
            const { rows } = v.frame;
            expect(rows[0]!.top).toBeLessThanOrEqual(y);
            expect(rows.at(-1)!.top + 50).toBeGreaterThanOrEqual(y + 600);
        };
        const to = v.scroll + sign * 328;
        check(to);
        v.update({ observed: to });
        check(to + sign * 410);
        check(to - sign * 410);
    }
});

test("a few tall opening rows don't force a correction for each preceding batch of short rows", () => {
    const v = middle({ estimatedItemSize: 100, estimateFromRows: true });
    const size = (index: number) => (index >= 4996 && index < 5007 ? 322 : 38);
    function settle() {
        for (let n = 0; n < 30; n++) {
            const { frame } = v;
            const fresh = frame.rows.filter((row) => v.geometry.needsSize(row));
            if (!fresh.length) return;
            v.update({ frame, measurements: fresh.map((r) => [r, size(r.index)]) });
        }
        throw new Error("The opening never settled");
    }
    settle();
    v.landing = undefined;
    let worst = 0;

    for (let k = 0; k < 79; k++) {
        const to = v.scroll - 193;
        v.update({ observed: to });
        settle();
        worst = Math.max(worst, Math.abs(to - v.scroll));
    }
    const expected = 4996 * 38 + 4 * 322 + (322 - 600) / 2 - 79 * 193;
    expect(v.start * 38 + v.scroll - v.geometry.offset(v.start)).toBeCloseTo(expected, 2);
    expect(worst).toBeLessThan(v.height);
});
test("late native resize receipts while heading to the start request only one page", () => {
    const v = middle({ getFixedItemSize: () => 50, initialScrollIndex: undefined });
    const c = new Controls(v, () => {});
    let pages = 0;
    c.props = {
        data: v.inputs.data!,
        onStartReached: () => {
            pages++;
        },
        renderItem: () => null,
    };
    const native = (observed: number, nativeSize = v.frame.total) => {
        c.observed = observed;
        v.update({ nativeSize, observed });
        c.events.edges();
    };
    native(2600);
    native(2197);
    // The newly measured rows above the reader have already shrunk.
    v.update({ observed: 290 });
    c.events.edges();
    for (const y of [1721, 1244, 767, 290]) native(y, v.frame.total + y - 290);
    expect(pages).toBe(1);
    // A real trip away and back requests the next page normally.
    native(840);
    native(190);
    expect(pages).toBe(2);
});
