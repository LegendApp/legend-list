import { createDataSource } from "@/data-source";
import { Controls } from "@/experimental/Controls";
import type { ListProps } from "@/experimental/useViewport";
import { Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";

function setup(props: Record<string, unknown>) {
    const view = new Viewport<number>();
    const controls = new Controls(view, () => controls.commit());
    const apply = (next: Record<string, unknown>) => {
        controls.props = next as unknown as ListProps<number>;
        view.update({ height: 200, inputs: next });
        controls.commit();
    };
    apply({ drawDistance: 150, estimatedItemSize: 50, renderItem: () => null, ...props });
    const scroll = (y: number) => {
        view.update({ observed: y });
        controls.commit();
    };
    return { apply, controls, scroll, view };
}

test("an instant web end jump releases on the final measurement before another row arrives", async () => {
    const data = Array.from({ length: 100 }, (_, i) => i);
    const { apply, controls, view } = setup({ data, native: false });
    const done = controls.ref.scrollToEnd({ animated: false });
    expect(controls.moving).toBe(true);
    controls.publish(view.update({ frame: view.frame, measurements: view.frame.rows.map((row) => [row, 60]) }));
    expect(view.scroll).toBe(view.frame.total - view.height);
    expect(controls.moving).toBe(false);
    await done;
    const landed = view.scroll;
    apply({ ...view.inputs, data: [...data, 100] });
    expect(view.scroll).toBe(landed);
    expect(view.frame.total - view.height).toBeGreaterThan(landed);
});

test.each([false, true])("resolves a position listener's key only after data changes (collection %p)", (collection) => {
    let reads = 0;
    const keyExtractor = (item: number) => {
        reads++;
        return item === -3 ? "late" : String(item);
    };
    const values = Array.from({ length: 10000 }, (_, i) => i);
    const source = createDataSource(values, { keyExtractor });
    const base = { estimatedItemSize: 50 };
    const list = (data: number[]) => (collection ? { ...base, dataSource: source } : { ...base, data, keyExtractor });
    const { apply, controls, scroll } = setup(list(values));
    const positions: string[] = [];
    const listen = (key: string) => controls.ref.getState().listenToPosition(key, (y) => positions.push(`${key}@${y}`));
    scroll(10);
    const stop = [listen("9999"), listen("late")];
    reads = 0;
    for (let y = 1; y <= 20; y++) scroll(10 + (y % 2));
    expect(reads).toBe(0);
    expect(positions).toEqual([]);

    // A prepend shifts the cached index. Only the probes and the missing key read keys.
    const prepended = [-2, -1, ...values];
    if (collection) source.prepend([-2, -1]);
    apply(list(prepended));
    expect(positions).toEqual(["9999@500050"]);
    const scan = reads;
    expect(scan).toBeLessThan(2 * prepended.length);
    reads = 0;
    scroll(10);
    expect(reads).toBe(0);

    // A late key appears, and a removed key stops reporting until it returns.
    const late = [...prepended, -3];
    if (collection) source.append(-3);
    apply(list(late));
    expect(positions.at(-1)).toBe(`late@${(late.length - 1) * 50}`);
    const removed = late.filter((item) => item !== 9999);
    if (collection) source.remove(late.indexOf(9999));
    apply(list(removed));
    const count = positions.length;
    reads = 0;
    scroll(11);
    expect(reads).toBe(0);
    expect(positions).toHaveLength(count);
    for (const fn of stop) fn();
});

test("a position listener follows a distant key without loading its row", () => {
    let added = 0;
    const loaded: number[] = [];
    const source = createDataSource({
        getIndex: (key) => Number(key) + added,
        getItem(index) {
            if (index > 9000) loaded.push(index);
            return index - added;
        },
        getKey: (index) => String(index - added),
        getLength: () => 10000 + added,
    });
    const { controls, view } = setup({ dataSource: source });
    const detach = source.subscribe((edit) => {
        view.mutate(source, edit);
        controls.commit();
    });
    const positions: number[] = [];
    const stop = controls.ref.getState().listenToPosition("9999", (y) => positions.push(y));
    added = 2;
    source.applyChanges([{ deleteCount: 0, index: 0, insertCount: added, type: "splice" }]);
    expect(positions).toEqual([500050]);
    expect(loaded).toEqual([]);
    stop();
    detach();
});

test("a position callback can edit the collection and later listeners see the new layout", () => {
    const source = createDataSource([0, 1, 2, 3, 4], { keyExtractor: String });
    const { controls, view } = setup({ dataSource: source, estimatedItemSize: 50 });
    const detach = source.subscribe((edit) => {
        view.mutate(source, edit);
        controls.commit();
    });
    const seen: string[] = [];
    const state = controls.ref.getState();
    const stops = [
        state.listenToPosition("4", (y) => {
            seen.push(`4@${y}`);
            if (y === 350) source.prepend([-1]);
        }),
        state.listenToPosition("3", (y) => seen.push(`3@${y}`)),
    ];
    source.prepend([-2, -3, -4]);
    expect(seen).toEqual(["4@350", "4@400", "3@350"]);
    for (const stop of stops) stop();
    detach();
});

test("state listeners read only their own field and keep unchanged snap offsets", () => {
    const { controls, view, scroll } = setup({
        data: Array.from({ length: 100 }, (_, i) => i),
        snapToIndices: [0, 5, 10],
    });
    const names = [
        "activeStickyIndex",
        "isAtEnd",
        "isAtStart",
        "isNearEnd",
        "isNearStart",
        "isWithinMaintainScrollAtEndThreshold",
        "snapToOffsets",
    ] as const;
    let snapshots = 0;
    const snapshot = controls.state;
    controls.state = () => {
        snapshots++;
        return snapshot();
    };
    let offsets = 0;
    const position = view.positionAtIndex;
    view.positionAtIndex = (index) => {
        offsets++;
        return position(index);
    };
    const state = snapshot();
    offsets = 0;
    controls.commit();
    const base = offsets;
    const values: Record<string, unknown[]> = {};
    const stops = names.map((name) =>
        state.listen(name, (value) => {
            values[name] = [...(values[name] ?? []), value];
        }),
    );
    const first = controls.snapOffsets(controls.props.snapToIndices);
    expect(first).toEqual([0, 250, 500]);
    offsets = 0;
    controls.commit();
    expect(offsets).toBe(base);
    scroll(10);
    expect(snapshots).toBe(0);
    expect(values).toEqual({ isAtStart: [false] });
    // A measurement after the last snap index keeps the same array.
    controls.publish(view.update({ frame: view.frame, measurements: [[{ fixed: false, index: 11, key: "11" }, 80]] }));
    expect(controls.snapOffsets(controls.props.snapToIndices)).toBe(first);
    controls.publish(view.update({ frame: view.frame, measurements: [[{ fixed: false, index: 1, key: "1" }, 80]] }));
    expect(values.snapToOffsets).toEqual([[0, 280, 530]]);
    expect(state.isAtStart).toBe(true);
    expect(snapshot().isAtStart).toBe(false);
    for (const stop of stops) stop();
});
