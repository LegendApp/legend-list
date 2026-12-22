import { createDataSource } from "@/data-source";
import { Slots } from "@/experimental/slots";
import { Viewport } from "@/experimental/Viewport";
import { expect, test } from "bun:test";
import { sourceFor } from "../helpers/sourceFor";

test("App A chat keeps the reader's message through paging and follows streaming only at the end", () => {
    const messages = (start: number, count: number) => Array.from({ length: count }, (_, i) => start + i);
    const sourceRows = messages(0, 112);
    const source = sourceFor(sourceRows);
    const view = new Viewport<number>();
    const inputs = {
        alignItemsAtEnd: true,
        dataSource: source,
        drawDistance: 250,
        estimatedItemSize: 60,
        initialScrollAtEnd: true,
        maintainScrollAtEnd: true,
        maintainVisibleContentPosition: true,
        native: true,
        recycleItems: true,
        stickyHeaderIndices: [0, 41, 102],
    };
    view.update({ height: 600, inputs });
    const detach = source.subscribe((edit) => view.mutate(source, edit));
    const atEnd = () => expect(view.frame.total - view.scroll).toBe(view.height);
    atEnd();
    expect(view.activeStickyIndex).toBe(102);
    view.update({ target: { index: 92 } });
    const messageY = () => view.frame.rows.find((row) => row.item === 92)!.top - view.scroll;
    const y = messageY();
    expect(view.activeStickyIndex).toBe(41);
    const older = messages(-30, 30);
    sourceRows.unshift(...older);
    source.insert(0, older.length);
    const paged = { ...inputs, stickyHeaderIndices: [0, 30, 71, 132] };
    view.update({ height: 600, inputs: paged });
    sourceRows.push(112);
    source.insert(sourceRows.length - 1);
    expect(messageY()).toBe(y);
    expect(view.activeStickyIndex).toBe(71);
    view.update({ target: { end: true } });
    expect(view.activeStickyIndex).toBe(132);
    for (const height of [340, 600]) {
        view.update({ height, inputs: paged });
        atEnd();
        const tail = view.frame.rows.find((row) => row.item === 112)!;
        expect(tail.item).toBe(112);
        view.update({ frame: view.frame, measurements: [[tail, height === 340 ? 108 : 146]] });
        atEnd();
    }
    detach();
});

test("Chat History preserves wheel travel and the first visible turn while the reply grows", () => {
    const inputs = {
        alignItemsAtEnd: true,
        data: Array.from({ length: 120 }, (_, i) => i + 1),
        drawDistance: 250,
        estimatedItemSize: 120,
        initialScrollAtEnd: true,
        keyExtractor: String,
        maintainScrollAtEnd: true,
        maintainVisibleContentPosition: true,
        native: true,
        recycleItems: true,
        synchronous: "macos" as const,
    };
    for (const steps of [1, 4]) {
        const view = new Viewport<number>();
        view.update({ height: 480, inputs });
        const leading = () => {
            const row = view.frame.rows.find((r) => r.top + view.geometry.size(r.index) > view.scroll)!;
            return [row.item, row.top - view.scroll];
        };
        expect(leading()).toEqual([117, 0]);
        for (let i = 0; i < steps; i++) view.update({ observed: view.scroll - 960 / steps });
        expect(leading()).toEqual([109, 0]);
        view.update({ target: { end: true } });
        view.update({ observed: view.scroll - 120 });
        const before = leading();
        expect(before).toEqual([116, 0]);
        const tail = view.frame.rows.find((r) => r.item === 120)!;
        view.update({ frame: view.frame, measurements: [[tail, 192]] });
        expect(leading()).toEqual(before);
        view.update({ target: { end: true } });
        expect(view.scroll + view.height).toBe(view.frame.total);
    }
});

test("Markdown focus, typing and splitting keep the paragraph still and only publish changed content", () => {
    const blocks = Array.from({ length: 2401 }, (_, i) => ({ id: String(i), text: "paragraph" }));
    const source = createDataSource({
        getIndex: (key: string) => blocks.findIndex((b) => b.id === key),
        getItem: (i: number) => blocks[i],
        getKey: (i: number) => blocks[i].id,
        getLength: () => blocks.length,
    });
    const view = new Viewport<(typeof blocks)[number]>();
    const slots = new Slots(view);
    const inputs = {
        dataSource: source,
        drawDistance: 250,
        estimatedItemSize: 120,
        maintainVisibleContentPosition: true,
        native: true,
        recycleItems: true,
        synchronous: "macos" as const,
    };
    view.update({ height: 900, inputs });
    for (const index of [2350, 1200]) {
        view.update({ target: { index } });
        const frame = view.frame;
        view.update({ frame, measurements: frame.rows.map((r) => [r, 80 + (r.index % 5) * 20]) });
    }
    const paragraph = () => view.frame.rows.find((r) => r.key === "1202")!;
    const y = paragraph().top - view.scroll;
    expect(y).toBeGreaterThanOrEqual(0);
    expect(y).toBeLessThan(view.height);
    slots.assign(view.frame);
    const published: string[] = [];
    for (const signal of slots.signals) {
        signal.move = () => {};
        signal.notify = (row) => published.push(row?.key ?? "empty");
    }
    const before = view.frame.rows.map((row) => row.key);
    slots.assign(view.update({ height: 900, inputs: { ...inputs, alwaysRender: { keys: ["1202"] } } }));
    expect(view.frame.rows.filter((row) => !before.includes(row.key))).toEqual([]);
    expect(published).toEqual([]);
    const detach = source.subscribe((edit) => {
        view.mutate(source, edit);
        slots.assign(view.frame);
    });
    for (const letter of "STYPED") {
        blocks[1202] = { id: "1202", text: blocks[1202].text + letter };
        source.update(1202, 1, "preserve");
        expect(paragraph().item?.text).toBe(blocks[1202].text);
        expect(paragraph().top - view.scroll).toBe(y);
    }
    expect(published).toEqual(Array(6).fill("1202"));
    blocks.splice(1203, 0, { id: "split", text: "" });
    source.insert(1203, 1);
    expect(view.frame.rows.find((r) => r.index === 1203)?.key).toBe("split");
    expect(paragraph().top - view.scroll).toBe(y);
    detach();
});

test("Code jumps and inserts in a million lines stay sparse, including a distant pinned line", () => {
    let inserted = 0;
    let reads = 0;
    const line = (index: number) => (index < inserted ? "new" : String(index - inserted));
    const source = createDataSource({
        getIndex: (key: string) => (key === "new" ? 0 : Number(key) + inserted),
        getItem: (i: number) => {
            reads++;
            return `line ${line(i)}`;
        },
        getKey: (i: number) => {
            reads++;
            return line(i);
        },
        getLength: () => 1_000_000 + inserted,
    });
    const view = new Viewport<string>();
    view.update({
        height: 480,
        inputs: {
            alwaysRender: { keys: ["999999"] },
            dataSource: source,
            drawDistance: 100,
            estimatedItemSize: 20,
            maintainVisibleContentPosition: true,
        },
    });
    const detach = source.subscribe((edit) => view.mutate(source, edit));
    for (const index of [500000, 999970, 2, 500000]) {
        view.update({ target: { index } });
        expect(view.frame.rows.find((r) => r.top === view.scroll)?.item).toBe(`line ${index}`);
    }
    inserted++;
    source.insert(0, 1);
    expect(view.frame.rows.find((r) => r.top === view.scroll)?.item).toBe("line 500000");
    expect(view.frame.rows.find((r) => r.key === "999999")?.index).toBe(1_000_000);
    expect(reads).toBeLessThan(1000);
    detach();
});

test("settings pages release their measurement pins without moving a short last page under the title bar", () => {
    const sizes = [305, 880, 260, 590, 850, 750, 280, 90];
    const last = sizes.length - 1;
    const title = 52;
    const height = 640;
    const view = new Viewport<number>();
    const inputs = {
        anchoredEndSpace: { anchorIndex: last, anchorOffset: title },
        data: sizes,
        estimatedItemSize: 300,
        insetEnd: 20,
        insetStart: title,
        native: true,
    };
    view.update({ height, inputs });
    expect(view.frame.rows.some((row) => row.index === last)).toBe(false);
    const frame = view.update({ height, inputs: { ...inputs, alwaysRender: { top: sizes.length } } });
    expect(frame.rows).toHaveLength(sizes.length);
    view.update({ frame, measurements: frame.rows.map((row) => [row, sizes[row.index]]) });
    const select = (index: number) => {
        view.update({ target: { index, viewOffset: title, viewPosition: 0 } });
        const expected = sizes.slice(0, index).reduce((sum, h) => sum + h, 0);
        expect(view.scroll).toBe(expected);
        expect(view.positionAtIndex(index)).toBe(expected);
    };
    select(last);
    const released = view.update({ height, inputs });
    expect(released.rows.length).toBeLessThan(sizes.length);
    expect(released.total - view.scroll).toBe(height);
    expect(view.positionAtIndex(last) + title - view.scroll).toBe(title);
    select(0);
    select(last);
});

test("a handwritten source can update rows and resolve keys without an index lookup", () => {
    const rows = ["first", "second"];
    const store = sourceFor(rows);
    const source = {
        getItem: (index: number) => rows[index],
        getKey: (index: number) => `row-${index}`,
        getLength: () => rows.length,
        getRevision: () => store.getRevision(),
        subscribe: store.subscribe.bind(store),
    };
    const view = new Viewport<string>();
    view.update({ height: 200, inputs: { dataSource: source, estimatedItemSize: 60 } });
    const detach = source.subscribe((batch) => view.mutate(source, batch));
    rows[1] = "changed";
    store.update(1);
    expect(view.geometry.index("row-1")).toBe(1);
    expect(view.frame.rows[1].item).toBe("changed");
    detach();
});
