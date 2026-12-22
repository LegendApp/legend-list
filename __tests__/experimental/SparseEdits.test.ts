import { createDataSource } from "@/data-source";
import { Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";

test("mixed measured and missing heights follow their keys through sequential edits", () => {
    const ids = Array.from({ length: 331 }, (_, i) => String(i));
    const source = createDataSource({
        getIndex: (key) => ids.indexOf(key),
        getItem: (i) => ids[i],
        getKey: (i) => ids[i],
        getLength: () => ids.length,
    });
    const view = new Viewport<string>();
    const estimate = 41.375;
    view.update({
        height: 80,
        inputs: { dataSource: source, estimatedItemSize: estimate, maintainVisibleContentPosition: true },
    });
    const off = source.subscribe((batch) => view.mutate(source, batch));
    const measured = new Map<string, number>();
    function measure(index: number, size: number) {
        view.geometry.measure(index, size, ids[index]);
        measured.set(ids[index], size);
    }
    function check() {
        let top = 0;
        const g = view.geometry;
        for (const [i, key] of ids.entries()) {
            const size = measured.get(key);
            expect(g.known(i)).toBe(size);
            expect(g.offset(i)).toBe(top);
            if (size !== 0) expect(g.at(top)).toBe(i);
            top += size ?? estimate;
        }
        expect(g.total).toBe(top);
    }
    for (let i = 0; i < ids.length; i += 10) measure(i, i % 30 ? i / 4 : 0);
    for (const i of [1, 31, 32, 63, 64, 65, 127, 128, 255, 256]) measure(i, i / 8);
    check();
    for (let n = 0; n < 32; n++) {
        const i = (n * 17) % 264;
        source.batch(() => {
            ids.splice(i, 0, `a${n}`, `b${n}`);
            source.insert(i, 2);
            ids.splice(180, 0, ...ids.splice(i, 38));
            source.move(i, 180, 38);
            for (const id of ids.slice(60, 67)) measured.delete(id);
            source.update(60, 7, "invalidate");
            ids.splice(128, 2);
            source.remove(128, 2);
        });
        check();
        measure(64, n / 4);
    }
    ids.reverse();
    source.reset();
    check();
    off();
});
