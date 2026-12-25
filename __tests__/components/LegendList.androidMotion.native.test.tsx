import { afterEach, expect, it, mock, spyOn } from "bun:test";
import "../setup";

import * as platformScroll from "../../src/core/doScrollTo";
import * as nativeScroll from "../../src/core/doScrollTo.native";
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
        for (let i = 0; i < 35 && !list.scrollWrites.length; i++) await tick();
        expect(list.scrollWrites).toEqual([target - 900, target]);
        list.emitScroll(target - 900);
        list.emitScroll(target - 900, "onMomentumScrollBegin");
        for (let i = 1; i <= 15; i++) {
            actual = target - 900 + i * 60;
            list.emitScroll(actual);
            await tick(frameMs);
        }
        list.emitScroll(target, "onMomentumScrollEnd");
        await tick();
        expect(list.scrollWrites).toEqual([target - 900, target]);
        expect(settled).toBe(target);
    } finally {
        list.unmount();
    }
}

it.each([
    [18, 600],
    [30, 8500],
])("prepares the updated end after %i rows gain a %i point footer", (count, footer) => play(count, 250, footer));
it.each([0, 250])("retains an absolute landing as sparse estimates settle with buffer %i", (drawDistance) =>
    play(200, drawDistance),
);
it.each([
    [104, 100],
    [200, 60],
    [200, 100],
])("hands off once across %i rows with a %i ms frame interval", (count, frameMs) => play(count, 0, undefined, frameMs));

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
        for (let i = 0; i < 5; i++) await tick();
        const initialEnd = ["end", "large", "final"].includes(kind) ? 19700 : 10000;
        expect(list.scrollWrites).toEqual([initialEnd - 900, initialEnd]);
        if (kind !== "silent" && kind !== "late") {
            list.emitScroll(initialEnd - 900);
            list.emitScroll(initialEnd - 900, "onMomentumScrollBegin");
            list.emitScroll(initialEnd - 500);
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
                await Promise.resolve();
            }
            if (kind === "final") list.emitScroll(initialEnd);
            if (["end", "final", "large"].includes(kind))
                act(() => setFooterSize(list.context(), kind === "large" ? 300000 : 6));
            if (kind === "index" || kind === "absolute") list.measureRows((key) => (key === "95" ? 106 : undefined));
            if (["index", "end", "absolute", "large", "final"].includes(kind))
                list.extent(kind === "large" ? 320000 : 20006);
            if (kind !== "reverse") list.emitScroll(initialEnd);
            list.emitScroll(kind === "reverse" ? initialEnd - 500 : initialEnd, "onMomentumScrollEnd");
        }
        let seen = 2;
        for (let i = 0; i < 180; i++) {
            await tick();
            if (kind === "late" && i === 60) list.emitScroll(initialEnd);
            for (const offset of list.scrollWrites.slice(seen)) list.emitScroll(offset);
            seen = list.scrollWrites.length;
        }
        if (kind === "append" || kind === "silent" || kind === "late") {
            const rowKeys = list.rows().map(([k]) => k);
            const first = expected / 100;
            for (let i = 0; i < 3; i++) expect(rowKeys).toContain(String(first + i));
        }
        expect(list.scrollWrites.at(-1)).toBe(expected);
        expect(list.scrollWrites.filter((v) => v === expected)).toHaveLength(1);
        if (kind !== "replace") expect(resolved).toBe(expected);
        expect(momentum).toEqual(["silent", "late"].includes(kind) ? [] : ["begin", "end"]);
        expect(list.state().scrollingTo).toBeUndefined();
    } finally {
        list.unmount();
    }
});

it("uses a single native animation and only forwards native momentum", async () => {
    const momentum: number[] = [];
    const { list, tick } = await mountMotion({
        data: Array.from({ length: 40 }, (_, i) => String(i)),
        onMomentumScrollBegin: (e) => momentum.push(e.nativeEvent.contentOffset.y),
        onMomentumScrollEnd: (e) => momentum.push(e.nativeEvent.contentOffset.y),
    });
    try {
        list.mount();
        list.layout(300);
        list.extent(4000);
        for (let i = 0; i < 4; i++) await tick();
        list.emitScroll(0);
        let done!: Promise<void>;
        act(() => {
            done = list.ref.current!.scrollToOffset({ animated: true, offset: 730 });
        });
        expect(list.scrollWrites).toEqual([730]);
        list.emitScroll(20);
        expect(momentum).toEqual([]);
        list.emitScroll(20, "onMomentumScrollBegin");
        for (const y of [100, 400, 550, 730]) {
            list.emitScroll(y);
            await tick();
        }
        expect(momentum).toEqual([20]);
        list.emitScroll(730, "onMomentumScrollEnd");
        await tick();
        await done;
        expect(momentum).toEqual([20, 730]);
        expect(list.scrollWrites).toEqual([730]);
    } finally {
        list.unmount();
    }
});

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
