import { type ListInputs, Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";

const data = Array.from({ length: 10000 }, (_, i) => i);
const base = { data, estimatedItemSize: 50, keyExtractor: String };
function setup(inputs: ListInputs<number> = base) {
    const v = new Viewport<number>();
    const update = (props: ListInputs<number>) => v.update({ height: 300, inputs: props });
    update(inputs);
    return { original: v.geometry, update, v };
}

test("a new key callback validates distant measurements and refreshes unmeasured keys", () => {
    const { v, update, original } = setup();
    original.measure(8300, 123, "8300");
    original.key(9500, undefined, true);
    update({ ...base, data: data.slice(), keyExtractor: (n) => (n === 9500 ? "fresh" : String(n)) });
    expect(v.geometry).toBe(original);
    expect(v.geometry.key(9500)).toBe("fresh");
    expect(v.geometry.known(8300)).toBe(123);
    update({ ...base, keyExtractor: (n) => String(n === 8300 ? 8310 : n === 8310 ? 8300 : n) });
    expect(v.geometry.known(8310)).toBe(123);
    expect(v.geometry.known(8300)).toBeUndefined();
});

test("equivalent fixed sizes keep the cache but later lookups use the new type and size callbacks", () => {
    const props = { ...base, getFixedItemSize: () => 50, getItemType: () => "small" };
    const { v, update, original } = setup(props);
    original.resolve(8500);
    update({
        ...props,
        getFixedItemSize: (_, i, type) => (type === "large" ? 90 : i === 8001 ? 75 : 50),
        getItemType: (n) => (n === 8000 ? "large" : "small"),
    });
    expect(v.geometry).toBe(original);
    original.resolve(8000);
    original.resolve(8001);
    expect(original.known(8000)).toBe(90);
    expect(original.known(8001)).toBe(75);
    update({ ...props, getFixedItemSize: (_, i) => (i === 8500 ? 85 : 50) });
    v.geometry.resolve(8500);
    expect(v.geometry.known(8500)).toBe(85);
});

test("inline spans preserve identical packing but recheck the entire grid", () => {
    const grid = { ...base, numColumns: 3, overrideItemLayout: () => {} };
    const { v, update, original } = setup(grid);
    original.measure(0, 90, "0");
    update({
        ...grid,
        overrideItemLayout: (layout) => {
            layout.span = 1;
        },
    });
    expect(v.geometry).toBe(original);
    expect(v.geometry.known(0)).toBe(90);
    update({
        ...grid,
        overrideItemLayout: (layout, _, i) => {
            if (i === 9000) layout.span = 2;
        },
    });
    expect(v.geometry.span(9000)).toBe(2);
});

test("a copied array updates sparse fixed sizes without visiting the gap between blocks", () => {
    const props = { ...base, getFixedItemSize: (n: number) => (n === -1 ? 80 : 50) };
    const { v, update, original } = setup(props);
    original.resolveRows(2600);
    original.resolve(9800);
    const edited = data.slice();
    edited[25] = edited[9800] = -1;
    let reads = 0;
    update({
        ...props,
        data: new Proxy(edited, {
            get(rows, k) {
                if (typeof k === "string" && +k >= 0) reads++;
                return Reflect.get(rows, k);
            },
        }),
    });
    expect(v.geometry).toBe(original);
    expect(original.known(25)).toBe(80);
    expect(original.known(9800)).toBe(80);
    expect(reads).toBeLessThan(3000);
});
