import { type ListInputs, Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";

const data = Array.from({ length: 10000 }, (_, i) => i);
const base = { data, estimatedItemSize: 50, keyExtractor: String };
function warnings(run: (messages: string[]) => void) {
    const messages: string[] = [];
    const warn = console.warn;
    console.warn = (message) => messages.push(String(message));
    try {
        run(messages);
    } finally {
        console.warn = warn;
    }
}
function list(props: ListInputs<number> = base) {
    const view = new Viewport<number>();
    const update = (inputs: ListInputs<number>) => view.update({ height: 300, inputs });
    update(props);
    return { update, view };
}
test("repeated key changes warn once per list after expensive reconciliation, including on array copies", () => {
    warnings((messages) => {
        for (let i = 0; i < 2; i++) {
            const { view, update } = list();
            for (let j = 0; j < 600; j++) view.geometry.measure(j, 50, String(j));
            const refresh = () => update({ ...base, data: data.slice(), keyExtractor: (n) => String(n) });
            refresh();
            expect(messages).toHaveLength(i);
            refresh();
            refresh();
            expect(messages).toHaveLength(i + 1);
            expect(messages[i]).toContain("keyExtractor");
            expect(messages[i]).toContain("600 cached rows");
        }
    });
});
test("large data alone, stable callbacks, and isolated changes stay quiet", () => {
    warnings((messages) => {
        const { view, update } = list();
        for (let j = 0; j < 3; j++) update({ ...base, keyExtractor: (n) => String(n) });
        for (let j = 0; j < 600; j++) view.geometry.measure(j, 50, String(j));
        update(base);
        update({ ...base, data: data.slice() });
        update({ ...base, keyExtractor: (n) => String(n) });
        expect(messages).toEqual([]);
    });
});
test("groups fixed size and item type changes without suppressing a new layout", () => {
    warnings((messages) => {
        const props = (size: number) => ({ ...base, getFixedItemSize: () => size, getItemType: () => "row" });
        const { view, update } = list(props(50));
        view.geometry.resolveRows(599);
        update(props(50));
        update(props(60));
        expect(view.geometry.size(300)).toBe(60);
        expect(messages).toHaveLength(1);
        expect(messages[0]).toContain("getFixedItemSize");
        expect(messages[0]).toContain("getItemType");
    });
});
test("key changes do not report a scan of an unchanged grid", () => {
    warnings((messages) => {
        const grid = { ...base, numColumns: 2, overrideItemLayout: () => {} };
        const { update } = list(grid);
        for (let i = 0; i < 3; i++) update({ ...grid, keyExtractor: (n) => String(n) });
        expect(messages).toEqual([]);
    });
});

test("span warnings reflect actual grid packing", () => {
    warnings((messages) => {
        for (const numColumns of [1, 2]) {
            const props = () => ({ ...base, numColumns, overrideItemLayout: () => {} });
            const { update } = list(props());
            update(props());
            update(props());
        }
        expect(messages).toHaveLength(1);
        expect(messages[0]).toContain("overrideItemLayout");
        expect(messages[0]).toContain("10000 grid items");
    });
});

test("a key change still replaces the visible identities when the data is unchanged", () => {
    warnings((messages) => {
        const { view, update } = list();
        for (const prefix of ["a", "b"]) {
            for (let i = 0; i < 600; i++) view.geometry.measure(i, 50, view.geometry.key(i));
            update({ ...base, keyExtractor: (item) => prefix + item });
            expect(view.frame.rows[0].key).toBe(`${prefix}0`);
        }
        expect(messages).toHaveLength(1);
    });
});

test("an item type change alone skips measured keys on the same array", () => {
    warnings((messages) => {
        let keys = 0;
        const props = {
            ...base,
            keyExtractor: (n: number) => {
                keys++;
                return String(n);
            },
        };
        const { view, update } = list(props);
        for (let i = 0; i < 600; i++) view.geometry.measure(i, 50, String(i));
        for (const type of ["one", "two", "three"]) {
            keys = 0;
            update({ ...props, getItemType: () => type });
            expect(keys).toBeLessThan(100);
            expect(view.frame.rows[0].type).toBe(type);
        }
        expect(messages).toHaveLength(0);
    });
});
