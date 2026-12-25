// Page fixture for input.mjs. Renders the real LegendList for one arm and exposes probes on window.fixture.
import * as React from "react";
import { createRoot } from "react-dom/client";

import { LegendList } from "@legendapp/list/react";

type Item = { id: number; rev: number };
export type Config = {
    count: number;
    fixed?: boolean; // getFixedItemSize with exact sizes
    min: number; // row size is min + hash(id) % span (+ 12 px per revision)
    span: number;
    late?: boolean; // every third row grows 20-59 px one frame after mount
    estimate: number;
    horizontal?: boolean;
    rtl?: boolean; // list rtl prop and dir="rtl" on its parent
    pageRtl?: boolean; // dir="rtl" on the document only
    follow?: boolean; // maintainScrollAtEnd + initialScrollAtEnd
    focusable?: boolean; // tabIndex=0 on the scroller, so a click on a row focuses it
    paginate?: boolean;
    recycle?: boolean;
    controls?: "button" | "input";
    size: number; // viewport extent along the scroll axis
    cross: number;
};

const next = () => new Promise<number>((resolve) => requestAnimationFrame(resolve));
const hash = (n: number) => {
    let x = Math.imul(n + 1, 2654435761) >>> 0;
    x ^= x >>> 13;
    x = Math.imul(x, 0x5bd1e995) >>> 0;
    return (x ^ (x >>> 15)) >>> 0;
};
const lateGrowth = (id: number) => (hash(id) % 3 === 0 ? 20 + (hash(id >> 1) % 40) : 0);

let config: Config;
let data: Item[] = [];
let pageRequests = 0;
function loadNextPage() {
    if (++pageRequests <= 2) api.append(config.count);
}
const ref = React.createRef<any>();
const shell = document.querySelector("main")!;
const root = createRoot(shell.querySelector("#list")!);
const sizeOf = (item: Item) => config.min + (hash(item.id) % config.span) + item.rev * 12;

function Row({ item }: { item: Item }) {
    const [extra, setExtra] = React.useState(0);
    React.useEffect(() => {
        if (!config.late || !lateGrowth(item.id)) return;
        const frame = requestAnimationFrame(() => setExtra(lateGrowth(item.id)));
        return () => cancelAnimationFrame(frame);
    }, [item.id]);
    const extent = sizeOf(item) + extra;
    const style: React.CSSProperties = config.horizontal
        ? { display: "flex", flexDirection: "column", height: config.cross, width: extent }
        : { height: extent, width: "100%" };
    return (
        <div
            data-row={item.id}
            style={{
                ...style,
                background: item.id % 2 ? "#e4e4ea" : "#c8d8e8",
                borderBottom: "1px solid #888",
                boxSizing: "border-box",
                font: "12px sans-serif",
                overflow: "hidden",
            }}
        >
            {config.controls === "button" ? (
                <button data-control={item.id} type="button">
                    Row {item.id}
                </button>
            ) : null}
            {config.controls === "input" ? <input data-control={item.id} defaultValue={`row ${item.id}`} /> : null}
            {config.controls ? null : `Row ${item.id}.${item.rev}`}
        </div>
    );
}

function render() {
    const listStyle = config.horizontal
        ? { height: config.cross, width: config.size }
        : { height: config.size, width: config.cross };
    root.render(
        <LegendList
            data={data}
            estimatedItemSize={config.estimate}
            getFixedItemSize={config.fixed ? sizeOf : undefined}
            horizontal={config.horizontal}
            initialScrollAtEnd={config.follow || undefined}
            keyExtractor={(item: Item) => String(item.id)}
            maintainScrollAtEnd={config.follow || undefined}
            onEndReached={config.paginate ? loadNextPage : undefined}
            recycleItems={!!config.recycle}
            ref={ref}
            renderItem={({ item }: { item: Item }) => <Row item={item} key={item.id} />}
            rtl={config.rtl || undefined}
            style={listStyle}
        />,
    );
}

const host = () => ref.current?.getScrollableNode() as HTMLElement;
const horizontal = () => !!config.horizontal;
// Logical offset from the start edge (positive in RTL as well).
const offset = () => (horizontal() ? Math.abs(host().scrollLeft) : host().scrollTop);
const range = () =>
    horizontal() ? host().scrollWidth - host().clientWidth : host().scrollHeight - host().clientHeight;
const box = () => host().getBoundingClientRect();

// Position of a row's start edge relative to the viewport start edge, along the scroll axis.
function rowStart(rect: DOMRect, frame: DOMRect) {
    if (!horizontal()) return rect.top - frame.top;
    return config.rtl ? frame.right - rect.right : rect.left - frame.left;
}

function rowAt(fraction: number) {
    const frame = box();
    const along = Math.min(0.999, Math.max(0.001, fraction));
    const x = horizontal()
        ? config.rtl
            ? frame.right - along * frame.width
            : frame.left + along * frame.width
        : frame.left + Math.min(20, frame.width / 2);
    const y = horizontal() ? frame.top + frame.height / 2 : frame.top + along * frame.height;
    const hit = document.elementFromPoint(x, y)?.closest<HTMLElement>("[data-row]");
    return hit && host().contains(hit) ? hit : undefined;
}

function snapshot() {
    const frame = box();
    const rows: Record<string, number> = {};
    for (const node of host().querySelectorAll<HTMLElement>("[data-row]")) {
        const rect = node.getBoundingClientRect();
        const start = rowStart(rect, frame);
        const extent = horizontal() ? rect.width : rect.height;
        if (start + extent > 0 && start < (horizontal() ? frame.width : frame.height)) rows[node.dataset.row!] = start;
    }
    const first = rowAt(0.002);
    const last = rowAt(0.996);
    const anchor = rowAt(0.4);
    const active = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-row]");
    return {
        active: active && host().contains(active) ? Number(active.dataset.row) : null,
        activeTag: document.activeElement?.tagName ?? null,
        anchor: anchor ? Number(anchor.dataset.row) : null,
        covered: !!first && !!last,
        first: first ? Number(first.dataset.row) : null,
        gap: range() - offset(),
        hostFocused: document.activeElement === host(),
        last: last ? Number(last.dataset.row) : null,
        offset: offset(),
        page: document.scrollingElement!.scrollTop + Math.abs(document.scrollingElement!.scrollLeft),
        range: range(),
        rows,
    };
}

// Per-frame recording, started before trusted input and stopped after it settles.
let log: { t: number; marks: string[] }[] = [];
let marks: string[] = [];
let recording = false;
async function record() {
    recording = true;
    log = [];
    marks = [];
    while (recording) {
        const t = await next();
        // Sample in the task after this frame's paint, after every other frame callback has run.
        await afterPaint();
        log.push({ t, ...snapshot(), marks });
        marks = [];
    }
}
const channel = new MessageChannel();
let painted: (() => void)[] = [];
channel.port1.onmessage = () => {
    const done = painted;
    painted = [];
    for (const resolve of done) resolve();
};
const afterPaint = () =>
    new Promise<void>((resolve) => {
        painted.push(resolve);
        channel.port2.postMessage(0);
    });

const trusted = { keydown: 0, pointerdown: 0, untrusted: 0, wheel: 0 };
for (const type of ["wheel", "keydown", "pointerdown"] as const) {
    window.addEventListener(
        type,
        (event) => {
            if (event.isTrusted) trusted[type]++;
            else trusted.untrusted++;
        },
        { capture: true, passive: true },
    );
}

async function settle(quiet = 10, limit = 180) {
    let last = Number.NaN;
    let still = 0;
    for (let i = 0; i < limit && still < quiet; i++) {
        await next();
        const value = offset();
        still = value === last ? still + 1 : 0;
        last = value;
    }
    return snapshot();
}

// A plain scroller with the same geometry calibrates what the browser does for each input.
function control(cfg: { horizontal?: boolean; rtl?: boolean; size: number; cross: number }) {
    const node = document.querySelector<HTMLElement>("#control")!;
    node.dir = cfg.rtl ? "rtl" : "ltr";
    node.style.cssText = cfg.horizontal
        ? `width:${cfg.size}px;height:${cfg.cross}px;overflow:auto`
        : `height:${cfg.size}px;width:${cfg.cross}px;overflow:auto`;
    node.innerHTML = cfg.horizontal
        ? '<div style="width:200000px;height:100%;background:repeating-linear-gradient(90deg,#ddd 0 50px,#eee 50px 100px)"></div>'
        : '<div style="height:200000px;background:repeating-linear-gradient(#ddd 0 50px,#eee 50px 100px)"></div>';
    const read = () => (cfg.horizontal ? Math.abs(node.scrollLeft) : node.scrollTop);
    return {
        place: (value: number) => {
            if (cfg.horizontal) node.scrollLeft = cfg.rtl ? -value : value;
            else node.scrollTop = value;
        },
        read,
        rect: () => node.getBoundingClientRect().toJSON(),
        async settle() {
            let last = Number.NaN;
            let still = 0;
            for (let i = 0; i < 180 && still < 10; i++) {
                await next();
                still = read() === last ? still + 1 : 0;
                last = read();
            }
            return read();
        },
        smooth(value: number) {
            if (cfg.horizontal) node.scrollTo({ behavior: "smooth", left: cfg.rtl ? -value : value });
            else node.scrollTo({ behavior: "smooth", top: value });
        },
    };
}
let calibrator: ReturnType<typeof control> | undefined;

export const api = {
    append(count = 1) {
        const start = data.length ? data[data.length - 1].id + 1 : 0;
        data = data.concat(Array.from({ length: count }, (_, i) => ({ id: start + i, rev: 0 })));
        marks.push(`append:${count}`);
        render();
    },
    calibrate(cfg: { horizontal?: boolean; rtl?: boolean; size: number; cross: number }) {
        calibrator = control(cfg);
        return calibrator.rect();
    },
    controlPlace: (value: number) => calibrator!.place(value),
    controlRead: () => calibrator!.read(),
    controlSettle: () => calibrator!.settle(),
    controlSmooth: (value: number) => calibrator!.smooth(value),
    async controlTrace(frames: number) {
        const values: number[] = [];
        for (let i = 0; i < frames; i++) {
            await next();
            await afterPaint();
            values.push(calibrator!.read());
        }
        return values;
    },
    growLast() {
        data = data.slice();
        const last = data[data.length - 1];
        data[data.length - 1] = { ...last, rev: last.rev + 1 };
        marks.push("grow");
        render();
    },
    isHorizontal: () => horizontal(),
    jump(index: number, animated: boolean, viewPosition = 0) {
        const promise: Promise<unknown> = Promise.resolve(ref.current.scrollToIndex({ animated, index, viewPosition }));
        const state = { status: "pending" as string };
        promise.then(
            () => {
                state.status = "resolved";
            },
            () => {
                state.status = "rejected";
            },
        );
        (window as any).jumpState = state;
        marks.push(`jump:${index}`);
    },
    jumpState: () => (window as any).jumpState?.status,
    mark: (label: string) => marks.push(label),
    async mount(cfg: Config) {
        root.render(null);
        await next();
        config = cfg;
        pageRequests = 0;
        document.documentElement.dir = cfg.pageRtl ? "rtl" : "ltr";
        (shell.querySelector("#list") as HTMLElement).dir = cfg.rtl ? "rtl" : "ltr";
        data = Array.from({ length: cfg.count }, (_, id) => ({ id, rev: 0 }));
        render();
        for (let i = 0; i < 40 && !host(); i++) await next();
        if (cfg.focusable) host().tabIndex = 0;
        return settle();
    },
    nativeSmooth(value: number) {
        marks.push(`native:${value}`);
        if (horizontal()) host().scrollTo({ behavior: "smooth", left: config.rtl ? -value : value });
        else host().scrollTo({ behavior: "smooth", top: value });
    },
    pages: () => pageRequests,
    rect: () => box().toJSON(),
    async scrollSteps(offsets: number[]) {
        const samples = [];
        for (const top of offsets) {
            host().scrollTop = top;
            await next();
            samples.push(snapshot());
        }
        return samples;
    },
    // Chromium can paint rows ahead of scrollTop during a smooth scroll. Check every mounted pair.
    seams(value: number, count: number) {
        return new Promise<{ frames: number; worst: number; seams: [number, string, number][] }>((resolve) => {
            const probe = document.body.appendChild(document.createElement("div"));
            probe.style.cssText = "position:fixed;left:0;top:0;height:1px;overflow:hidden";
            const seams: [number, string, number][] = [];
            let k = 0;
            let frames = 0;
            let worst = 0;
            const observer = new ResizeObserver(() => {
                const frame = box();
                const rows = Array.from(host().querySelectorAll<HTMLElement>("[data-row]"), (node) => {
                    const rect = node.getBoundingClientRect();
                    return [Number(node.dataset.row), rowStart(rect, frame), horizontal() ? rect.width : rect.height];
                }).sort((a, b) => a[0] - b[0]);
                if (rows.length >= 2) frames++;
                for (let j = 1; j < rows.length; j++) {
                    const [a, start, extent] = rows[j - 1];
                    if (rows[j][0] !== a + 1) continue;
                    const d = Math.round(rows[j][1] - (start + extent));
                    worst = Math.max(worst, Math.abs(d));
                    if (Math.abs(d) > 2) seams.push([k, `${a}/${a + 1}`, d]);
                }
            });
            // Created after the list's observer, so it is delivered after the list handles each frame's sizes.
            observer.observe(probe);
            api.nativeSmooth(value);
            const tick = () => {
                probe.style.width = `${(++k % 2) + 1}px`;
                if (k < count) requestAnimationFrame(tick);
                else {
                    observer.disconnect();
                    probe.remove();
                    resolve({ frames, seams, worst });
                }
            };
            requestAnimationFrame(tick);
        });
    },
    settle,
    snapshot,
    start() {
        void record();
    },
    async stop() {
        recording = false;
        await next();
        return log;
    },
    toEnd(animated: boolean) {
        void ref.current.scrollToEnd({ animated });
    },
    trusted: () => ({ ...trusted }),
};
