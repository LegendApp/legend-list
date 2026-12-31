import * as React from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";

import { Viewport } from "@/experimental/Viewport";
import { Engine } from "./engine";

declare const BASE: boolean;
declare const UNIFORM: boolean;

const data = Array.from({ length: 10000 }, (_, i) => i);
const offsets = Array.from({ length: 600 }, (_, i) => 10000 + (i < 300 ? i : 600 - i) * 12);
const heights = [40, 60, 35, 65, 45, 55];
const root = createRoot(document.body.appendChild(document.createElement("main")));
const Line = React.memo(function Item({ index, top }: { index: number; top: number }) {
    return <div style={{ height: 50, position: "absolute", top }}>{index}</div>;
});
export function run(render: boolean, countRows = false) {
    const base = new Viewport<number>();
    base.drawLimit = Infinity;
    base.update({
        height: 600,
        inputs: { data, drawDistance: 400, estimatedItemSize: 50, getFixedItemSize: () => 50, recycleItems: true },
    });
    const engine = new Engine(data, 50, 400 + 400 / 3);
    let described = 0;
    if (BASE && countRows) {
        const describe = base.describe.bind(base);
        base.describe = (...args) => {
            described++;
            return describe(...args);
        };
    }
    let previous: readonly { index: number; top: number }[] = [];
    let changes = 0,
        volume = 0;
    const start = performance.now();
    for (const y of offsets) {
        if (!BASE) engine.apply({ intent: y });
        const rows = BASE ? base.update({ observed: y }).rows : engine.rows;
        if (rows === previous) continue;
        previous = rows;
        changes++;
        volume += rows.length;
        if (render)
            flushSync(() => root.render(rows.map(({ index, top }) => <Line index={index} key={index} top={top} />)));
    }
    const elapsed = performance.now() - start;
    if (render) {
        const nodes = document.querySelectorAll("main > div");
        if (nodes.length !== previous.length) throw Error("mount count");
        nodes.forEach((el, i) => {
            if (el.textContent !== String(previous[i].index) || (el as HTMLElement).offsetTop !== previous[i].top)
                throw Error("wrong row");
        });
        flushSync(() => root.render(null));
    }
    return { built: BASE ? (countRows ? described : undefined) : engine.built, changes, elapsed, volume };
}
export function verify() {
    const engine = new Engine(data, 50, 400 + 400 / 3);
    const v = new Viewport<number>();
    v.drawLimit = Infinity;
    v.update({
        height: 600,
        inputs: { data, drawDistance: 400, estimatedItemSize: 50, getFixedItemSize: () => 50, recycleItems: true },
    });
    for (const y of [...offsets, 0, 499400, 250000, 300, 0]) {
        engine.apply({ intent: y });
        const rows = BASE ? v.update({ observed: y }).rows : engine.rows;
        const first = Math.floor(y / 50),
            last = Math.ceil((y + 600) / 50) - 1;
        for (let i = first; i <= last; i++)
            if (!rows.some((row) => row.index === i && row.top === 50 * i)) throw Error(`coverage ${i}`);
    }
    if (UNIFORM || BASE) return;
    engine.apply({ intent: 10020 });
    engine.apply({
        header: 30,
        height: 580,
        sizes: [
            [190, 80],
            [191, 70],
            [192, 35],
        ],
    });
    if (engine.scroll !== 10085) throw Error(`anchor ${engine.scroll}`);
    engine.apply({ intent: "end" });
    engine.apply({ height: 440, sizes: [[9999, 110]] });
    if (engine.scroll !== engine.total - 440) throw Error("end");
    engine.apply({ intent: 150 });
    engine.apply({ sizes: [[9999, 60]] });
    if (Number(engine.scroll) !== 150) throw Error("user takeover");
    for (const cut of [10, 11, 49]) {
        const list = new Engine(data, 50, 250);
        list.apply({ intent: 100 + cut });
        list.apply({ sizes: [[2, 0]] });
        if (list.scroll !== (cut > 10 ? 50 : 100) + cut) throw Error("cut row");
    }
    // A temporary clamp must not overwrite a pending anchor. A real scroll replaces it.
    for (const takeOver of [true, false]) {
        const list = new Engine(data.slice(0, 20), 50, 250);
        list.apply({ intent: 400 });
        list.apply({ sizes: [[19, 0]] });
        if (takeOver) list.apply({ intent: 300 });
        list.apply({ height: 500 });
        if (list.scroll !== (takeOver ? 300 : 400)) throw Error("clamped anchor");
    }
    // Independent prefix-sum oracle, including changes that land in the middle of a scroll.
    const oracle = new Engine(data.slice(0, 400), 50, 400);
    const sizes = Array(400).fill(50);
    const prefix = (i: number) => sizes.slice(0, i).reduce((a, b) => a + b, 0);
    for (let step = 0; step < 200; step++) {
        const index = (step * 37) % 375;
        const within = step % 10;
        oracle.apply({ intent: prefix(index) + within });
        const changes: [number, number][] = [];
        for (let j = 0; j < 4; j++) {
            const at = (step * 89 + j * 11) % 400;
            const size = 30 + ((step * 47 + j) % 40);
            changes.push([at, size]);
            sizes[at] = size;
        }
        oracle.apply({ sizes: changes });
        if (oracle.scroll !== prefix(index) + within || oracle.total !== prefix(400)) throw Error("drift");
        for (const row of oracle.rows) if (row.top !== prefix(row.index)) throw Error("stale row");
    }
}
export function batch() {
    const engine = new Engine(data, 50, 400);
    const v = new Viewport<number>();
    v.drawLimit = Infinity;
    v.update({
        height: 600,
        inputs: { data, drawDistance: 400, estimatedItemSize: 50, maintainVisibleContentPosition: true },
    });
    v.update({ observed: 10020 });
    v.update({ frame: v.frame, measurements: v.frame.rows.map((row) => [row, 50]) });
    engine.apply({ intent: 10020 });
    let writes = 0;
    const start = performance.now();
    for (let i = 0; i < 300; i++) {
        if (BASE) {
            const frame = v.frame;
            const first = frame.rows.findIndex((row) => row.index === 195);
            const next = v.update({
                frame,
                measurements: heights.map((size, j) => [frame.rows[first + j], size + (i % 2)]),
            });
            if (next !== frame) writes++;
        } else engine.apply({ sizes: heights.map((size, j) => [195 + j, size + (i % 2)]) });
    }
    const elapsed = performance.now() - start;
    const scroll = BASE ? v.scroll : engine.scroll;
    if (scroll !== 10026) throw Error(`batch drift ${scroll}`);
    return { elapsed, scroll, writes: BASE ? writes : engine.writes - 1 };
}
