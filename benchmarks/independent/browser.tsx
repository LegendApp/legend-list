import * as React from "react";
import { createRoot } from "react-dom/client";

import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { createDataSource } from "@/data-source";

const next = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const height = 500;
const width = 360;
const step = 50;
const size = (id: number) => (id & 1 ? 60 : 40);
const ref = React.createRef<LegendListRef>();
type Item = { id: number; revision: number };
const makeItem = (id: number, revision = 0) => ({ id, revision });
const counts = () => ({ frames: [] as number[], keys: 0, misses: 0, renders: 0, sizes: 0, viewable: 0 });
let counters = counts();
const root = createRoot(document.querySelector("main")!);
const extract = ({ id }: Item) => {
    counters.keys++;
    return String(id);
};
const fixed = ({ id }: Item) => {
    counters.sizes++;
    return size(id);
};
const viewable = () => counters.viewable++;
const render = ({ item }: { item: Item | undefined }) => {
    counters.renders++;
    return (
        <div data-revision={item!.revision} data-row={item!.id} style={{ height: size(item!.id) }}>
            <b>Row {item!.id}</b>{" "}
            <span>
                Message {item!.id % 53}.{item!.revision}
            </span>
        </div>
    );
};
let rows: Item[];
let source: ReturnType<typeof createDataSource<Item>> | undefined;
let mode = "";
function mount() {
    const props = {
        drawDistance: 250,
        estimatedItemSize: step,
        getFixedItemSize: mode === "dynamic" ? undefined : fixed,
        maintainVisibleContentPosition: true,
        numColumns: mode === "grid" ? 2 : 1,
        onViewableItemsChanged: viewable,
        recycleItems: true,
        ref,
        renderItem: render,
        style: { height, width },
    };
    root.render(
        source ? (
            <LegendList {...props} dataSource={source} />
        ) : (
            <LegendList {...props} data={rows} keyExtractor={extract} />
        ),
    );
}
function top() {
    const row = document.elementFromPoint(20, 2)?.closest<HTMLElement>("[data-row]");
    return row && row.getBoundingClientRect().top === 0 ? Number(row.dataset.row) : undefined;
}
function check(expected: number) {
    const node = ref.current!.getScrollableNode() as HTMLElement;
    const id = top();
    if (
        id !== expected ||
        node.clientHeight !== height ||
        !document.elementFromPoint(20, height - 2)?.closest("[data-row]")
    ) {
        throw new Error(
            JSON.stringify({
                expected,
                first: id,
                height: node.clientHeight,
                mode,
                scroll: node.scrollTop,
                start: ref.current!.getState().start,
            }),
        );
    }
}
async function measure(stage: string) {
    // Begin both mounts at a frame boundary. Bundle evaluation ends at different phases of the display cycle.
    let commit: number | undefined;
    let frameSpan: number | undefined;
    const initialFrame = stage === "mount" ? await next() : undefined;
    counters = counts();
    const start = performance.now();
    if (initialFrame !== undefined) {
        const observer = new MutationObserver(() => {
            if (document.querySelector("[data-row]")) {
                commit = performance.now() - start;
                observer.disconnect();
            }
        });
        observer.observe(document.querySelector("main")!, { childList: true, subtree: true });
        mount();
        for (let i = 0; i < 30; i++) {
            frameSpan = (await next()) - initialFrame;
            if (top() === 0 && document.elementFromPoint(20, height - 2)?.closest("[data-row]")) break;
        }
        counters.frames.push(performance.now() - start);
        observer.disconnect();
        if (commit === undefined) throw Error("Missing DOM commit");
        check(0);
        await pause(220);
        check(0);
    } else if (stage === "seek") {
        for (const index of [80000, 400, 95600, 18000, 64000, 2000]) {
            const before = performance.now();
            await ref.current!.scrollToIndex({ animated: false, index, viewPosition: 0 });
            counters.frames.push(performance.now() - before);
            await next();
            await next();
            check(index);
        }
    } else if (stage === "scroll") {
        const node = ref.current!.getScrollableNode() as HTMLElement;
        const grid = mode === "grid";
        let last = await next();
        for (let i = 1; i <= 60; i++) {
            node.scrollTop = (grid ? 180 : 200) * i;
            const now = await next();
            counters.frames.push(now - last);
            last = now;
            if (top() !== i * (grid ? 6 : 4) || !document.elementFromPoint(20, height - 2)?.closest("[data-row]"))
                counters.misses++;
        }
        await next();
        await next();
        check(grid ? 360 : 240);
    } else {
        const anchor = top()!;
        const startIndex = ref.current!.getState().start;
        for (let i = 1; i <= 12; i++) {
            const before = performance.now();
            if (stage === "prepend") {
                const items = [makeItem(-2 * i), makeItem(-2 * i + 1)];
                if (source) {
                    rows.unshift(...items);
                    source.insert(0, items.length);
                } else rows = items.concat(rows);
            } else if (stage === "append") {
                const item = makeItem(100000 + i);
                if (source) {
                    rows.push(item);
                    source.insert(rows.length - 1);
                } else rows = rows.concat(item);
            } else {
                const visible = makeItem(anchor, i);
                const distant = makeItem(anchor + 50000, i);
                if (!source) rows = rows.slice();
                rows[startIndex] = visible;
                rows[startIndex + 50000] = distant;
                source?.batch(() => {
                    source!.update(startIndex, 1, "preserve");
                    source!.update(startIndex + 50000, 1, "preserve");
                });
            }
            if (!source) mount();
            await next();
            await next();
            check(anchor);
            if (
                stage === "update" &&
                document.querySelector<HTMLElement>(`[data-row="${anchor}"]`)?.dataset.revision !== String(i)
            )
                throw new Error("Missed visible item update");
            counters.frames.push(performance.now() - before);
        }
        const expected = startIndex + (stage === "prepend" ? 24 : 0);
        if (ref.current!.getState().start !== expected) throw new Error(`Incorrect anchor index after ${stage}`);
    }
    const node = ref.current!.getScrollableNode() as HTMLElement;
    return {
        ...counters,
        commit,
        elapsed: performance.now() - start,
        frameSpan,
        mounted: node.querySelectorAll("[data-row]").length,
        scroll: node.scrollTop,
    };
}

export const bench = {
    async clear() {
        root.render(null);
        await next();
        await next();
        rows = [];
        source = undefined;
    },
    measure,
    prepare(name: string) {
        mode = name;
        rows = Array.from({ length: 100000 }, (_, i) => makeItem(i));
        source =
            name === "collection"
                ? createDataSource({
                      getItem: (i) => rows[i],
                      getKey: (i) => extract(rows[i]),
                      getLength: () => rows.length,
                  })
                : undefined;
    },
};
