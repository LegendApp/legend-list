import * as React from "react";
import { createRoot } from "react-dom/client";

import { LegendList, type LegendListRef } from "@legendapp/list/react";
import { createDataSource } from "@/data-source";

const ref = React.createRef<LegendListRef>();
const root = createRoot(document.querySelector("main")!);
const next = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
const count = 1_000_000;
const height = 480;
const step = 24;
const size = () => step;
let rows: number[];
let source: ReturnType<typeof createDataSource<number>> | undefined;
let input: WeakRef<object>;
let mode: string;
let keys = 0;
let renders = 0;
let moves = 0;
let late = 0;
let anchor = 0;
let prepended = 0;
// Encode a new revision without changing the row key or allocating a million objects.
const id = (item: number) => item % count;
const keyExtractor = (item: number) => {
    keys++;
    return `row-${id(item)}`;
};
const renderItem = ({ item }: { item: number | undefined }) => {
    renders++;
    return (
        <div data-id={id(item!)} style={{ height: step }}>
            {item}
        </div>
    );
};
function mount() {
    const props = {
        drawDistance: 480,
        estimatedItemSize: step,
        getFixedItemSize: mode === "fixed" ? size : undefined,
        maintainVisibleContentPosition: true,
        recycleItems: true,
        ref,
        renderItem,
        style: { height, width: 360 },
    };
    root.render(
        source ? (
            <LegendList {...props} dataSource={source} />
        ) : (
            <LegendList {...props} data={rows} keyExtractor={keyExtractor} />
        ),
    );
}

function ready() {
    const row = document.elementFromPoint(10, 1)?.closest<HTMLElement>("[data-id]");
    return (
        Number(row?.dataset.id) === anchor &&
        row?.getBoundingClientRect().top === 0 &&
        !!document.elementFromPoint(10, height - 1)?.closest("[data-id]")
    );
}

async function settle() {
    for (let i = 0; i < 30; i++) {
        await next();
        if (ready()) return;
    }
    const node = ref.current?.getScrollableNode() as HTMLElement;
    throw Error(
        JSON.stringify({
            anchor,
            first: document.elementFromPoint(10, 1)?.outerHTML.slice(0, 180),
            mode,
            start: ref.current?.getState().start,
            top: document.elementFromPoint(10, 1)?.getBoundingClientRect().top,
            y: node?.scrollTop,
        }),
    );
}

async function walk(from: number, to: number, stride: number) {
    const node = ref.current!.getScrollableNode() as HTMLElement;
    for (let i = from; i <= to; i++) {
        anchor = i * stride;
        node.scrollTop = (anchor + prepended) * step;
        moves++;
        await next();
        if (!ready()) {
            late++;
            await settle();
        }
    }
}

export async function run(stage: string, name: string, windows: number) {
    keys = renders = moves = late = 0;
    const start = performance.now();
    switch (stage) {
        case "warm":
            mode = name;
            rows = Array.from({ length: 2000 }, (_, i) => i);
            if (mode === "collection")
                source = createDataSource({
                    getItem: (i) => rows[i],
                    getKey: (i) => keyExtractor(rows[i]),
                    getLength: () => rows.length,
                });
            mount();
            await settle();
            await walk(1, 8, 40);
            root.render(null);
            source = undefined;
            rows = [];
            anchor = 0;
            break;
        case "input":
            rows = Array.from({ length: count }, (_, i) => i);
            if (mode === "collection") {
                source = createDataSource({
                    getItem: (i) => rows[i],
                    getKey: (i) => keyExtractor(rows[i]),
                    getLength: () => rows.length,
                });
            }
            input = new WeakRef(source ?? rows);
            break;
        case "mount":
            mount();
            await settle();
            break;
        case "short":
            await walk(1, 16, 20);
            break;
        case "long":
            await walk(17, windows, 20);
            break;
        case "repeat":
            await walk(1, windows, 20);
            break;
        case "sparse":
            await walk(1, 48, 20000);
            break;
        case "streamEarly":
        case "streamLate":
            if (!source) throw Error("Missing collection");
            for (let i = 0; i < 24; i++) {
                const value = anchor + (i % 2 ? 0 : count);
                rows[anchor] = value;
                source.update(anchor, 1, "preserve");
                await settle();
                if (document.elementFromPoint(10, 1)?.textContent !== String(value)) throw Error("Stale update");
            }
            break;
        case "prepend":
            for (let i = 0; i < 8; i++) {
                const items = [-prepended - 2, -prepended - 1];
                prepended += 2;
                if (source) {
                    rows.unshift(...items);
                    source.insert(0, items.length);
                } else {
                    rows = items.concat(rows);
                    mount();
                }
                await next();
                await settle();
                if (ref.current!.getState().start !== anchor + prepended) throw Error("Stale anchor");
            }
            input = new WeakRef(source ?? rows);
            break;
        case "reset":
            ref.current!.clearCaches({ mode: "full" });
            await next();
            await settle();
            break;
        case "unmount":
            root.render(null);
            break;
        case "dispose":
            root.unmount();
            break;
        case "release":
            rows = [];
            source = undefined;
            break;
        default:
            throw Error(stage);
    }
    const elapsed = performance.now() - start;
    await next();
    await next();
    if (ref.current && !ready()) await settle();
    const mounted = document.querySelectorAll("[data-id]").length;
    if (!!mounted !== !!ref.current) throw Error("Mount mismatch");
    return { elapsed, keys, late, mounted, moves, renders };
}

export function alive() {
    return !!input?.deref();
}
