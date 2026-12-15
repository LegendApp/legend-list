import { afterEach, expect, it, mock, spyOn } from "bun:test";
import "../setup";

import * as platformScroll from "../../src/core/doScrollTo";
import * as nativeScroll from "../../src/core/doScrollTo.native";
import { onScroll } from "../../src/core/onScroll";
import { setFooterSize } from "../../src/core/updateContentMetrics";
import { Platform } from "../../src/platform/Platform";
import { act } from "../helpers/testRenderer";
import { mountList } from "./LegendList.showImmediately.cases";

const originalPlatform = Platform.OS;
afterEach(() => {
    Platform.OS = originalPlatform;
    mock.restore();
});

async function mountMotion(options: Parameters<typeof mountList>[1]) {
    spyOn(platformScroll, "doScrollTo").mockImplementation(nativeScroll.doScrollTo);
    spyOn(platformScroll, "prepareScroll").mockImplementation(nativeScroll.prepareScroll);
    spyOn(platformScroll, "getScrollStart").mockImplementation(nativeScroll.getScrollStart);
    let now = 1000000;
    spyOn(Date, "now").mockImplementation(() => now);
    const list = await mountList("android", {
        drawDistance: 250,
        estimatedItemSize: 100,
        estimatedListSize: { height: 300, width: 250 },
        getFixedItemSize: () => 100,
        maintainVisibleContentPosition: false,
        recycleItems: true,
        ...options,
    });
    const tick = async (ms = 16) => {
        now += ms;
        list.tick(ms);
        await Promise.resolve();
    };
    return { list, tick };
}

async function play(count: number, drawDistance: number, footer?: number, frameMs = 16) {
    const size = (key: string) => (footer ? 100 : [140, 36, 73, 151][Number(key) % 4]);
    const { list, tick } = await mountMotion({
        data: Array.from({ length: count }, (_, i) => String(i)),
        drawDistance,
        getFixedItemSize: size,
    });
    try {
        list.mount();
        list.layout(300);
        list.extent(count * 100 - (footer ? 200 : 0));
        for (let i = 0; i < 4; i++) await tick();
        list.emitScroll(0);
        const target = count * 100 + (footer ?? 0) - 300;
        let actual = 0;
        let settled: number | undefined;
        act(() => {
            const ref = list.ref.current!;
            const done = footer
                ? ref.scrollToEnd({ animated: true })
                : ref.scrollToOffset({ animated: true, offset: target });
            void done.then(() => {
                settled = actual;
            });
        });
        if (footer) {
            act(() => setFooterSize(list.context(), footer));
            expect(list.scrollWrites).toHaveLength(0);
            list.extent(count * 100 + footer);
        }
        for (let i = 0; i < 100 && (i + 1) * frameMs <= 3500 && settled === undefined; i++) {
            await tick(frameMs);
            for (const y of list.scrollWrites.splice(0)) {
                expect(y).toBeGreaterThan(actual);
                expect(y - actual).toBeLessThan(frameMs === 16 ? 451 : 901);
                let through = y;
                for (const [k, top] of list.rows()) {
                    if (top !== undefined && top <= through + 0.5) through = Math.max(through, top + size(k));
                }
                expect(through).toBeGreaterThanOrEqual(Math.min(y + 300, count * 100) - 0.5);
                actual = y;
                list.emitScroll(y);
            }
        }
        expect(settled).toBe(target);
    } finally {
        list.unmount();
    }
}

it.each([
    [18, 600],
    [30, 8500],
])("paces the updated end after %i rows gain a %i point footer", (count, footer) => play(count, 250, footer));
it.each([0, 250])("retains an absolute landing as sparse estimates settle with buffer %i", (drawDistance) =>
    play(200, drawDistance),
);
it.each([
    [104, 100],
    [200, 60],
    [200, 100],
])("covers each incoming viewport across %i rows with a %i ms frame interval", (count, frameMs) =>
    play(count, 0, undefined, frameMs),
);

it.each([
    ["index", 10006],
    ["end", 19706],
    ["absolute", 10000],
    ["silent", 10000],
    ["late", 10000],
    ["replace", 50],
    ["reverse", 1000],
    ["large", 319700],
    ["final", 19706],
    ["append", 10100],
] as const)("owns Android motion through %s", async (kind, expected) => {
    const momentum: string[] = [];
    const data = Array.from({ length: kind === "append" ? 103 : 200 }, (_, i) => String(i));
    const { list, tick } = await mountMotion({
        data,
        getFixedItemSize: undefined,
        onMomentumScrollBegin: () => momentum.push("begin"),
        onMomentumScrollEnd: () => momentum.push("end"),
    });
    try {
        list.mount();
        list.layout(300);
        list.measureRows(() => 100);
        list.extent(data.length * 100);
        for (let i = 0; i < 4; i++) await tick();
        list.emitScroll(0);
        const ref = list.ref.current!;
        let resolved: number | undefined;
        act(() => {
            const request = ["end", "large", "final", "append"].includes(kind)
                ? ref.scrollToEnd({ animated: true })
                : kind === "reverse"
                  ? ref.scrollToKey({ animated: true, key: "100" })
                  : kind === "index"
                    ? ref.scrollToIndex({ animated: true, index: 100 })
                    : ref.scrollToOffset({ animated: true, offset: 10000 });
            void request.then(() => {
                resolved = list.offset();
            });
        });
        let last = 0;
        let previous = 0;
        let gap = 0;
        for (let i = 0; i < 180; i++) {
            await tick();
            if (list.offset() !== previous) {
                gap = Math.max(gap, i - last);
                last = i;
                previous = list.offset();
                if (kind !== "silent" && kind !== "late" && kind !== "replace") list.emitScroll(previous);
            }
            if (kind === "late" && i === 60) list.emitScroll(list.offset());
            if (kind === "final" ? previous === 19700 : i === (kind === "reverse" ? 20 : 10)) {
                if (kind === "append") {
                    list.rerender({ data: [...data, "103"] });
                    await Promise.resolve();
                    await Promise.resolve();
                    list.extent(10400);
                }
                if (kind === "replace")
                    act(() => {
                        void ref.scrollToOffset({ animated: false, offset: 50 });
                    });
                if (kind === "reverse") {
                    const next = data.slice();
                    next.splice(10, 0, ...next.splice(100, 1));
                    list.rerender({ data: next });
                }
                if (kind === "end" || kind === "final" || kind === "large")
                    act(() => setFooterSize(list.context(), kind === "large" ? 300000 : 6));
                if (kind === "index" || kind === "absolute")
                    list.measureRows((key) => (key === "15" ? 106 : undefined));
                if (kind === "index" || kind === "end" || kind === "absolute" || kind === "large" || kind === "final")
                    list.extent(kind === "large" ? 320000 : 20006);
            }
        }
        if (kind === "append" || kind === "silent" || kind === "late") {
            const rowKeys = list.rows().map(([k]) => k);
            const first = expected / 100;
            for (let i = 0; i < 3; i++) expect(rowKeys).toContain(String(first + i));
        }
        expect(list.scrollWrites.at(-1)).toBe(expected);
        expect(list.scrollWrites.filter((v) => v === expected)).toHaveLength(1);
        expect(list.scrollWrites.length).toBeLessThanOrEqual(90);
        if (kind === "replace") expect(list.scrollWrites).not.toContain(10000);
        else expect(resolved).toBe(expected);
        if (!["silent", "late", "replace"].includes(kind)) {
            expect(gap).toBeLessThan(5);
            expect(momentum).toEqual(["begin", "end"]);
        }
        expect(list.state().scrollingTo).toBeUndefined();
    } finally {
        list.unmount();
    }
});

function expectFixedRows(list: Awaited<ReturnType<typeof mountList>>, y: number) {
    const rows = new Map(list.rows());
    for (let index = Math.floor(y / 100); index < Math.ceil((y + 300) / 100); index++) {
        expect(rows.get(String(index))).toBe(index * 100);
    }
}

it("ends an interrupted paced scroll at the UI receipt without changing the previous JS event", async () => {
    let begin: any;
    let end: any;
    const { list, tick } = await mountMotion({
        data: Array.from({ length: 24 }, (_, i) => String(i)),
        onMomentumScrollBegin: (event) => {
            begin = event;
        },
        onMomentumScrollEnd: (event) => {
            end = event;
        },
        onProgrammaticMomentumInternal: (_name: string, event: any, readOffset?: boolean) =>
            readOffset ? { ...event, contentOffset: { x: 0, y: 86.476 } } : undefined,
    });
    try {
        list.mount();
        list.layout(300);
        list.extent(2400);
        for (let i = 0; i < 4; i++) await tick();
        list.emitScroll(0);
        const ref = list.ref.current!;
        act(() => {
            void ref.scrollToOffset({ animated: true, offset: 2000 });
        });
        for (let i = 0; i < 10 && !list.scrollWrites.length; i++) await tick();
        const event = Object.assign(Object.create({ persist: mock(() => {}) }), {
            nativeEvent: {
                contentOffset: { x: 0, y: 21.714 },
                contentSize: { height: 2400, width: 250 },
                layoutMeasurement: { height: 300, width: 250 },
            },
        });
        act(() => onScroll(list.context(), event));
        await tick();
        expect(list.scrollWrites).toHaveLength(2);
        act(() => {
            void ref.scrollToOffset({ animated: false, offset: 500 });
        });
        await tick();
        expect(begin).toBe(event);
        expect(begin.nativeEvent.contentOffset.y).toBe(21.714);
        expect(end.persist).toBe(event.persist);
        expect(end.nativeEvent.contentOffset.y).toBe(86.476);
    } finally {
        list.unmount();
    }
});

it.each([false, true])("delivers paced momentum without JS listeners (interrupted %s)", async (interrupt) => {
    const events: [string, number][] = [];
    const props = {
        data: Array.from({ length: 24 }, (_, i) => String(i)),
        onProgrammaticMomentumInternal: (name: string, event: { contentOffset: { y: number } }) => {
            events.push([name, event.contentOffset.y]);
            return undefined;
        },
    };
    const { list, tick } = await mountMotion(props);
    try {
        list.mount();
        list.layout(300);
        list.extent(2400);
        for (let i = 0; i < 4; i++) await tick();
        list.emitScroll(0);
        const ref = list.ref.current!;
        act(() => {
            void ref.scrollToOffset({ animated: true, offset: 2000 });
        });
        let sent = 0;
        for (let i = 0; i < 50; i++) {
            await tick();
            while (sent < list.scrollWrites.length) {
                list.emitScroll(list.scrollWrites[sent++]);
                if (interrupt && sent === 2)
                    act(() => {
                        void ref.scrollToOffset({ animated: false, offset: 0 });
                    });
            }
        }
        expect(list.scrollWrites.at(-1)).toBe(interrupt ? 0 : 2000);
        expect(events).toEqual([
            ["onMomentumScrollBegin", list.scrollWrites[0]],
            ["onMomentumScrollEnd", interrupt ? list.scrollWrites[1] : 2000],
        ]);
    } finally {
        list.unmount();
    }
});

it.each([
    ["before", 104],
    ["after", 133],
] as const)("keeps one momentum cycle when rows arrive %s the last scroll event", async (when, count) => {
    const data = Array.from({ length: count }, (_, i) => String(i));
    const target = (count - 3) * 100;
    const momentum: string[] = [];
    let endEvent: unknown;
    const { list, tick } = await mountMotion({
        data: data.slice(0, 103),
        onMomentumScrollBegin: () => momentum.push("begin"),
        onMomentumScrollEnd: (receipt) => {
            momentum.push("end");
            endEvent = receipt;
        },
    });
    const append = async () => {
        list.rerender({ data });
        await Promise.resolve();
        list.extent(count * 100);
        await Promise.resolve();
    };
    const event = {
        nativeEvent: {
            contentInset: { bottom: 0, left: 0, right: 0, top: 0 },
            contentOffset: { x: 0, y: target },
            contentSize: { height: count * 100, width: 250 },
            layoutMeasurement: { height: 300, width: 250 },
            zoomScale: 1,
        },
        persist: mock(() => {}),
    };
    try {
        list.mount();
        list.layout(300);
        list.extent(10300);
        for (let i = 0; i < 4; i++) await tick();
        list.emitScroll(0);
        let resolved: number | undefined;
        act(() => {
            void list.ref.current!.scrollToEnd({ animated: true }).then(() => {
                resolved = list.offset();
            });
        });
        for (let i = 0; i < 120 && resolved === undefined; i++) {
            await tick();
            for (const y of list.scrollWrites.splice(0)) {
                if (y === 10000 && when === "before") await append();
                expectFixedRows(list, y);
                if (y === target) act(() => onScroll(list.context(), event));
                else list.emitScroll(y);
                if (y === 10000 && when === "after") await append();
            }
        }
        await tick();
        expect(resolved).toBe(target);
        expect(momentum).toEqual(["begin", "end"]);
        expect(endEvent).toBe(event);
        expect(event.persist).toHaveBeenCalled();
    } finally {
        list.unmount();
    }
});

it.each([
    ["delayed", 16, 250],
    ["coalesced", 16, 250],
    ["intermediate", 16, 250],
    ["intermediate", 16, 0],
    ["end correction", 16, 250],
    ["delayed", 33, 250],
    ["coalesced", 33, 250],
] as const)(
    "continues from the last write during replacement (%s, %ims, buffer %i)",
    async (delivery, stepMs, drawDistance) => {
        const correctEnd = delivery === "end correction";
        const data = Array.from({ length: 200 }, (_, i) => String(i));
        const { list, tick } = await mountMotion({
            data: correctEnd ? data.slice(0, 103) : data,
            drawDistance,
            refScrollView: (view) => {
                if (view) delete view.getCurrentScrollOffset;
            },
        });
        const resize = async (count: number) => {
            list.rerender({ data: data.slice(0, count) });
            await Promise.resolve();
            list.extent(count * 100);
        };
        try {
            list.mount();
            list.layout(300);
            list.extent(correctEnd ? 10300 : 20000);
            for (let i = 0; i < 4; i++) await tick();
            list.emitScroll(0);
            let settled = 0;
            const run = (offset?: number) =>
                act(() => {
                    const ref = list.ref.current!;
                    const scroll =
                        offset === undefined
                            ? ref.scrollToEnd({ animated: true })
                            : ref.scrollToOffset({ animated: true, offset });
                    void scroll.then(() => {
                        settled++;
                    });
                });
            run(correctEnd ? undefined : 10000);
            let replaced = false;
            let previous = 0;
            let intermediate: number | undefined;
            let held: number | undefined;
            let sourceKey: string | undefined;
            for (let i = 0; i < 130 && settled < 2; i++) {
                // The recorded 33ms frame advanced from 4328.76 to 5224.32 before Android echoed it.
                await tick(previous > 4300 && !replaced ? stepMs : 16);
                for (const y of list.scrollWrites.splice(0)) {
                    expect(y).toBeGreaterThanOrEqual(previous);
                    previous = y;
                    if (correctEnd && y === 10000) await resize(133);
                    expectFixedRows(list, y);
                    if (delivery === "intermediate" && y > 4000 && intermediate === undefined) {
                        intermediate = y;
                        continue;
                    }
                    if (!replaced && (correctEnd ? y === 13000 : y > 4500)) {
                        replaced = true;
                        if (correctEnd) await resize(200);
                        const observed = list.ref.current!.getState().scroll;
                        sourceKey = String(Math.floor(observed / 100));
                        if (stepMs === 33) expect(y - observed).toBeGreaterThan(890);
                        run(15000);
                        expectFixedRows(list, observed);
                        await tick();
                        expect(list.scrollWrites).toHaveLength(0);
                        expectFixedRows(list, observed);
                        expectFixedRows(list, y);
                        if (delivery === "delayed") list.emitScroll(y);
                        else if (intermediate !== undefined) {
                            expectFixedRows(list, intermediate);
                            list.emitScroll(intermediate);
                            expectFixedRows(list, intermediate);
                            expectFixedRows(list, y);
                        } else held = observed;
                    } else {
                        if (held !== undefined) {
                            expectFixedRows(list, held);
                            held = undefined;
                        }
                        list.emitScroll(stepMs === 33 ? Math.round(y * 2.625) / 2.625 : y);
                    }
                }
            }
            expect(previous).toBe(15000);
            expect(list.rows().map(([key]) => key)).not.toContain(sourceKey);
            expect(settled).toBe(2);
        } finally {
            list.unmount();
        }
    },
);

it.each(["moving", "queued", "drag", "silent"] as const)(
    "protects a pending jump from an Android animator (%s)",
    async (kind) => {
        const { list, tick } = await mountMotion({ data: Array.from({ length: 100 }, (_, i) => String(i)) });
        try {
            list.mount();
            list.layout(300);
            list.extent(10000);
            for (let i = 0; i < 4; i++) await tick();
            list.emitScroll(0);
            const ref = list.ref.current!;
            let settled = 0;
            const go = (offset: number, animated: boolean) =>
                act(() => {
                    void ref.scrollToOffset({ animated, offset }).then(() => {
                        settled++;
                    });
                });
            go(600, true);
            if (kind !== "queued") list.emitScroll(0, "onMomentumScrollBegin");
            go(4350, false);
            await tick();
            if (kind === "queued") {
                await tick();
                await tick();
                list.emitScroll(0, "onMomentumScrollBegin");
            }
            // RN's native animator keeps writing after an instant scrollTo.
            for (const y of [100, 300, 500]) {
                list.emitScroll(y);
                await tick();
            }
            expect(list.scrollWrites).toEqual([600]);
            expect(settled).toBe(1);
            if (kind === "drag") list.emitScroll(500, "onScrollBeginDrag");
            if (kind !== "silent") list.emitScroll(600, "onMomentumScrollEnd");
            if (kind === "moving") {
                await tick();
                expect(list.scrollWrites).toEqual([600, 4350]);
            }
            for (let i = 0; i < 60 && settled < 2; i++) {
                await tick();
                if (list.offset() === 4350) list.emitScroll(4350);
            }
            expect(settled).toBe(2);
            expect(list.scrollWrites).toEqual(kind === "drag" ? [600] : [600, 4350]);
        } finally {
            list.unmount();
        }
    },
);
