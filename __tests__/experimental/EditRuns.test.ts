import { createDataSource } from "@/data-source";
import { Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";

function random(seed: number) {
    return (max: number) => {
        seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
        return Math.floor((seed / 2 ** 32) * max);
    };
}

// Long random batches cross run splits, joins, slot reuse and rebuilds.
for (const estimateFromRows of [undefined, true] as const) {
    for (const numColumns of [1, 3]) {
        for (const fixed of [false, true]) {
            test(`random batches match a plain array (learned=${!!estimateFromRows}, columns=${numColumns}, fixed=${fixed})`, () => {
                for (let seed = 1; seed <= 4; seed++) {
                    const pick = random(seed * 7919 + numColumns);
                    const ids = Array.from({ length: 200 + pick(200) }, (_, i) => `k${i}`);
                    let next = 0;
                    const source = createDataSource({
                        getIndex: (key) => ids.indexOf(key),
                        getItem: (i) => ids[i],
                        getKey: (i) => ids[i],
                        getLength: () => ids.length,
                    });
                    const view = new Viewport<string>();
                    const gap = seed % 2 ? 4 : 0;
                    view.update({
                        height: 160,
                        inputs: {
                            columnWrapperStyle: { gap },
                            dataSource: source,
                            estimatedItemSize: 40,
                            estimateFromRows,
                            getFixedItemSize: fixed ? (id) => (id.startsWith("k") ? 24 : undefined) : undefined,
                            maintainVisibleContentPosition: true,
                            numColumns,
                        },
                    });
                    const off = source.subscribe((batch) => view.mutate(source, batch));
                    const sizes = new Map<string, number>();
                    const fixedAt = (i: number) => fixed && ids[i].startsWith("k");
                    const check = () => {
                        const g = view.geometry;
                        const { estimate } = g;
                        expect(g.length).toBe(ids.length);
                        let top = 0;
                        for (let i = 0; i < ids.length; i += numColumns) {
                            let height = 0;
                            for (let j = i; j < Math.min(ids.length, i + numColumns); j++) {
                                const known = g.known(j);
                                if (fixedAt(j)) expect(known === undefined || known === 24).toBe(true);
                                else expect(known).toBe(sizes.get(ids[j]));
                                expect(g.key(j)).toBe(ids[j]);
                                height = Math.max(height, known ?? estimate);
                                expect(Math.abs(g.offset(j) - top)).toBeLessThan(1e-6);
                            }
                            if (height + gap > 0 && g.offset(i) < g.total - 1e-6) expect(g.at(g.offset(i))).toBe(i);
                            top += height + gap;
                        }
                        expect(Math.abs(g.total - Math.max(0, top - gap))).toBeLessThan(1e-6);
                    };
                    for (let round = 0; round < 120; round++) {
                        for (let n = pick(12); n--; ) {
                            const i = pick(ids.length);
                            if (fixedAt(i)) continue;
                            const size = pick(6) ? pick(800) / 8 : 0;
                            sizes.set(ids[i], size);
                            view.geometry.measure(i, size, ids[i]);
                        }
                        view.geometry.learn();
                        view.update({ target: { index: pick(ids.length) } });
                        const row = view.frame.rows.find((r) => view.geometry.offset(r.index) >= view.scroll);
                        const before = row && view.geometry.offset(row.index) - view.scroll;
                        const { estimate } = view.geometry;
                        let touched = false;
                        source.batch(() => {
                            for (let n = 1 + pick(5); n--; ) {
                                const i = pick(ids.length);
                                const count = Math.min(ids.length - i, 1 + pick(pick(4) ? 4 : 60));
                                const op = pick(4);
                                if (op === 0 || ids.length < 100) {
                                    const added = Array.from({ length: count }, () => `n${next++}`);
                                    ids.splice(i, 0, ...added);
                                    source.insert(i, added.length);
                                } else if (op === 1) {
                                    for (const id of ids.splice(i, count)) {
                                        sizes.delete(id);
                                        touched ||= id === row?.key;
                                    }
                                    source.remove(i, count);
                                } else if (op === 2) {
                                    const moved = ids.splice(i, count);
                                    const to = pick(ids.length + 1);
                                    ids.splice(to, 0, ...moved);
                                    source.move(i, to, count);
                                } else {
                                    for (const id of ids.slice(i, i + count)) sizes.delete(id);
                                    source.update(i, count, "invalidate");
                                }
                            }
                        });
                        check();
                        // The first visible row stays in place unless it was removed or the list clamped.
                        const g = view.geometry;
                        const at = row ? ids.indexOf(row.key) : -1;
                        const end = Math.max(0, view.frame.total - 160);
                        if (
                            !touched &&
                            at >= 0 &&
                            before! < 160 &&
                            estimate === g.estimate &&
                            row!.index === g.index(row!.key)
                        )
                            if (view.scroll > 0 && view.scroll < end)
                                expect(Math.abs(g.offset(at) - view.scroll - before!)).toBeLessThan(1e-6);
                    }
                    ids.reverse();
                    source.reset();
                    if (!fixed) check();
                    off();
                }
            });
        }
    }
}

test("removed trailing rows cannot stay as the scroll anchor or keep their sizes", () => {
    const ids = Array.from({ length: 90 }, (_, i) => `k${i}`);
    const source = createDataSource({
        getItem: (i) => ids[i],
        getKey: (i) => ids[i],
        getLength: () => ids.length,
    });
    const view = new Viewport<string>();
    view.update({
        height: 160,
        inputs: { dataSource: source, estimatedItemSize: 40, maintainVisibleContentPosition: true },
    });
    const off = source.subscribe((batch) => view.mutate(source, batch));
    for (let i = 60; i < 90; i++) view.geometry.measure(i, 20, ids[i]);
    // The first row at least partly visible within ten pixels anchors the edit, not the row above it.
    view.update({ observed: view.geometry.offset(76) + 15 });
    ids.splice(71, 19);
    source.remove(71, 19);
    expect(view.overlap ?? 0).toBeLessThan(ids.length);
    expect(view.geometry.total).toBe(60 * 40 + 11 * 20);
    // Slots freed at the end can be used again without their old heights.
    ids.push("new");
    source.insert(71);
    expect(view.geometry.known(71)).toBeUndefined();
    expect(view.geometry.total).toBe(60 * 40 + 11 * 20 + 40);
    off();
});

function edited(ids: string[], inputs = {}) {
    const source = createDataSource({
        getItem: (i) => ids[i],
        getKey: (i) => ids[i],
        getLength: () => ids.length,
    });
    const view = new Viewport<string>();
    view.update({
        height: 100,
        inputs: { dataSource: source, estimatedItemSize: 10, maintainVisibleContentPosition: true, ...inputs },
    });
    source.subscribe((batch) => view.mutate(source, batch));
    return { source, view };
}

test("a replacement with the same key keeps its place, rerenders and is measured again", () => {
    const ids = Array.from({ length: 60 }, (_, i) => `k${i}`);
    const { source, view } = edited(ids);
    for (let i = 0; i < 40; i++) view.geometry.measure(i, 20, ids[i]);
    view.update({ observed: 400 });
    const { version } = view.frame.rows.find(({ key }) => key === "k20")!;
    source.batch(() => {
        ids.unshift("a", "b", "c");
        source.insert(0, 3);
        source.remove(23);
        source.insert(23);
    });
    const row = view.frame.rows.find(({ key }) => key === "k20")!;
    expect(row.index).toBe(23);
    expect(row.version).not.toBe(version);
    expect(view.geometry.known(23)).toBeUndefined();
    expect(view.geometry.known(24)).toBe(20);
    expect(view.scroll).toBe(430);
});

test("an invalidated streaming tail keeps its height as a hint", () => {
    const ids = Array.from({ length: 30 }, (_, i) => `k${i}`);
    const { source, view } = edited(ids, { maintainScrollAtEnd: true });
    view.geometry.measure(29, 80, "k29");
    source.update(29, 1, "invalidate");
    expect(view.geometry.known(29)).toBeUndefined();
    expect(view.geometry.size(29)).toBe(80);
    source.update(5, 1, "invalidate");
    expect(view.geometry.size(5)).toBe(10);
});

test("a learned estimate follows the rows that remain", () => {
    const ids = Array.from({ length: 30 }, (_, i) => `k${i}`);
    const { source, view } = edited(ids, { estimateFromRows: true });
    view.geometry.measure(3, 20, "k3");
    view.geometry.measure(4, 60, "k4");
    view.geometry.learn();
    expect(view.geometry.estimate).toBe(40);
    ids.splice(4, 1);
    source.remove(4);
    expect(view.geometry.estimate).toBe(20);
    ids.splice(3, 1);
    source.remove(3);
    expect(view.geometry.estimate).toBe(10);
});

test("edits at the largest length stay inside the tree's 32-bit indexes", () => {
    let length = 0xffffffff;
    const source = createDataSource({
        getIndex: (key) => Number(key),
        getItem: (i) => i,
        getKey: String,
        getLength: () => length,
    });
    const view = new Viewport<number>();
    view.update({ height: 100, inputs: { dataSource: source, estimatedItemSize: 10 } });
    source.subscribe((batch) => view.mutate(source, batch));
    for (let round = 0; round < 3; round++) {
        length--;
        source.remove(5);
        length++;
        source.insert(9);
        const last = length - 1;
        view.geometry.measure(last, 30, String(last));
        expect(view.geometry.offset(last)).toBe(last * 10);
        expect(view.geometry.total).toBe(last * 10 + 30);
        expect(view.geometry.at(last * 10 + 5)).toBe(last);
    }
});

test("a sliding window of rows does not accumulate removed slots", () => {
    const ids = Array.from({ length: 100 }, (_, i) => `k${i}`);
    const { source, view } = edited(ids);
    for (let i = 100; i < 6000; i++) {
        source.batch(() => {
            ids.shift();
            source.remove(0);
            ids.push(`k${i}`);
            source.insert(99);
        });
        view.geometry.measure(99, 12, ids[99]);
    }
    expect(view.geometry.total).toBe(1200);
    const { blocks } = view.geometry as unknown as { blocks: unknown[] };
    expect(blocks.length).toBeLessThan(10);
});
