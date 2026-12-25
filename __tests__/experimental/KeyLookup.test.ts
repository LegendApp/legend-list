import type { ListInputs } from "@/experimental/Viewport";
import { Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";
import { sourceFor } from "../helpers/sourceFor";

const N = 20_000;
const far = N - 10;

function counted() {
    let reads = 0;
    const keyExtractor = (item: number) => {
        reads++;
        return `row-${item}`;
    };
    return { keyExtractor, reads: () => reads };
}
const rendered = (viewport: Viewport<number>, key: string) => viewport.frame.rows.find((row) => row.key === key);
const position = (viewport: Viewport<number>, key: string) => {
    const index = viewport.geometry.index(key);
    return index === undefined ? undefined : viewport.positionAtIndex(index);
};

test("default array keys resolve only their canonical index without reading rows", () => {
    let reads = 0;
    const data = new Proxy(new Array<number>(N), {
        get(target, property, receiver) {
            if (typeof property === "string" && /^\d+$/.test(property)) reads++;
            return Reflect.get(target, property, receiver);
        },
    });
    const viewport = new Viewport<number>();
    viewport.update({ height: 200, inputs: { data, drawDistance: 0, estimatedItemSize: 10 } });
    reads = 0;
    const g = viewport.geometry;
    expect(g.index(String(far))).toBe(far);
    expect(g.index("0")).toBe(0);
    for (const key of ["01", "-0", "-1", "1e3", "1.5", " 1", String(N), "", "x"]) expect(g.index(key)).toBeUndefined();
    expect(reads).toBe(0);
    expect(position(viewport, String(far))).toBe(far * 10);
});

test("a pinned far key costs no full scan per frame or per edit, including replaced geometry", () => {
    for (const fixed of [false, true]) {
        const { keyExtractor, reads } = counted();
        let data = Array.from({ length: N }, (_, i) => i);
        const viewport = new Viewport<number>();
        const inputs = (): ListInputs<number> => ({
            alwaysRender: { keys: [`row-${far}`] },
            data,
            drawDistance: 0,
            estimatedItemSize: 10,
            getFixedItemSize: fixed ? () => 10 : undefined,
            keyExtractor,
        });
        viewport.update({ height: 200, inputs: inputs() });
        expect(rendered(viewport, `row-${far}`)?.index).toBe(far);

        // Scroll frames re-resolve the pin. Each frame may read only a few keys.
        let before = reads();
        for (let y = 10; y <= 2000; y += 10) viewport.update({ observed: y });
        expect(rendered(viewport, `row-${far}`)?.index).toBe(far);
        expect(reads() - before).toBeLessThan(N / 10);

        // Edits replace the array. The pin must not trigger a full scan each time.
        before = reads();
        for (let rev = 1; rev <= 12; rev++) {
            data = data.slice();
            viewport.update({ height: 200, inputs: inputs() });
            expect(rendered(viewport, `row-${far}`)?.index).toBe(far);
        }
        expect(reads() - before).toBeLessThan(N);

        // A prepend shifts the pinned row. Its shifted index is checked before any scan.
        before = reads();
        data = [-2, -1, ...data];
        viewport.update({ height: 200, inputs: inputs() });
        expect(rendered(viewport, `row-${far}`)?.index).toBe(far + 2);
        expect(position(viewport, `row-${far}`)).toBe(viewport.positionAtIndex(far + 2));
        expect(reads() - before).toBeLessThan(N / 10);
    }
});

test("a replacement that reorders keys never reuses a stale index", () => {
    const { keyExtractor } = counted();
    let data = Array.from({ length: 100 }, (_, i) => i);
    const viewport = new Viewport<number>();
    const update = (dataVersion?: number) =>
        viewport.update({
            height: 200,
            inputs: {
                alwaysRender: { keys: ["row-90"] },
                data,
                dataVersion,
                drawDistance: 0,
                estimatedItemSize: 10,
                keyExtractor,
            },
        });
    update();
    expect(viewport.geometry.index("row-90")).toBe(90);
    // Same length, moved key.
    data = data.slice().reverse();
    update();
    expect(viewport.geometry.index("row-90")).toBe(9);
    expect(rendered(viewport, "row-90")?.index).toBe(9);
    // Same data, new dataVersion.
    update(1);
    expect(viewport.geometry.index("row-90")).toBe(9);
    // Removed, then present again.
    data = data.filter((item) => item !== 90);
    update(2);
    expect(viewport.geometry.index("row-90")).toBeUndefined();
    expect(rendered(viewport, "row-90")).toBeUndefined();
    data = [...data, 90];
    update(3);
    expect(viewport.geometry.index("row-90")).toBe(99);
    expect(rendered(viewport, "row-90")?.index).toBe(99);
});

test("a missed key is found once it is appended, and a cleared cache keeps resolving", () => {
    const { keyExtractor } = counted();
    let data = Array.from({ length: 50 }, (_, i) => i);
    const viewport = new Viewport<number>();
    const update = () =>
        viewport.update({ height: 200, inputs: { data, drawDistance: 0, estimatedItemSize: 10, keyExtractor } });
    update();
    expect(viewport.geometry.index("row-50")).toBeUndefined();
    expect(viewport.geometry.index("row-50")).toBeUndefined();
    data = [...data, 50];
    update();
    expect(viewport.geometry.index("row-50")).toBe(50);
    viewport.reset("full");
    expect(viewport.geometry.index("row-50")).toBe(50);
    expect(viewport.geometry.index("row-49")).toBe(49);
});

test("collection moves, removals and inserts keep a pinned key at its current index", () => {
    const sourceRows = Array.from({ length: 1000 }, (_, i) => i);
    const source = sourceFor(sourceRows, (item: number) => `row-${item}`);
    const viewport = new Viewport<number>();
    viewport.update({
        height: 200,
        inputs: { alwaysRender: { keys: ["row-900"] }, dataSource: source, drawDistance: 0, estimatedItemSize: 10 },
    });
    const detach = source.subscribe((edit) => viewport.mutate(source, edit));
    const pinned = () => rendered(viewport, "row-900")?.index;
    expect(pinned()).toBe(900);
    sourceRows.unshift(-1, -2);
    source.insert(0, 2);
    expect(pinned()).toBe(902);
    sourceRows.splice(10, 0, ...sourceRows.splice(902, 1));
    source.move(902, 10);
    expect(pinned()).toBe(10);
    expect(position(viewport, "row-900")).toBe(viewport.positionAtIndex(10));
    sourceRows.splice(10, 1);
    source.remove(10);
    expect(pinned()).toBeUndefined();
    expect(viewport.geometry.index("row-900")).toBeUndefined();
    sourceRows.splice(500, 0, 900);
    source.insert(500, 1);
    expect(pinned()).toBe(500);
    sourceRows[500] = 900;
    source.update(500, 1, "preserve");
    expect(pinned()).toBe(500);
    sourceRows.splice(0, sourceRows.length, 900);
    source.reset();
    expect(pinned()).toBe(0);
    detach();
});

test("a pinned key missing from a source does not rescan on every frame, and appears after an edit", () => {
    const collectionRows = Array.from({ length: N }, (_, i) => i);
    const collection = sourceFor(collectionRows);
    let reads = 0;
    const source = {
        getItem: (index: number) => collection.getItem(index),
        getKey: (index: number) => {
            reads++;
            return collection.getKey(index);
        },
        getLength: () => collection.getLength(),
        getRevision: () => collection.getRevision(),
        subscribe: (listener: Parameters<typeof collection.subscribe>[0]) => collection.subscribe(listener),
    } as unknown as typeof collection;
    const viewport = new Viewport<number>();
    viewport.update({
        height: 200,
        inputs: {
            alwaysRender: { keys: [String(N + 1), String(far)] },
            dataSource: source,
            drawDistance: 0,
            estimatedItemSize: 10,
        },
    });
    const detach = collection.subscribe((edit) => viewport.mutate(source, edit));
    expect(rendered(viewport, String(far))?.index).toBe(far);
    const before = reads;
    for (let y = 10; y <= 2000; y += 10) viewport.update({ observed: y });
    expect(reads - before).toBeLessThan(N / 10);
    expect(rendered(viewport, String(N + 1))).toBeUndefined();
    collectionRows.push(N);
    collection.insert(collectionRows.length - 1);
    collectionRows.push(N + 1);
    collection.insert(collectionRows.length - 1);
    expect(rendered(viewport, String(N + 1))?.index).toBe(N + 1);
    collection.update(0, 1, "preserve");
    expect(rendered(viewport, String(far))?.index).toBe(far);
    detach();
});
