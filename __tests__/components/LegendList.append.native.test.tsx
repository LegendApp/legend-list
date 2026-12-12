import { afterEach, expect, it, mock, spyOn } from "bun:test";
import "../setup";

import * as platformScroll from "../../src/core/doScrollTo";
import * as nativeScroll from "../../src/core/doScrollTo.native";
import { PixelRatio } from "../../src/platform/PixelRatio.native";
import { Platform } from "../../src/platform/Platform";
import type { MaintainScrollAtEndOptions } from "../../src/types.base";
import { act } from "../helpers/testRenderer";
import { mountList } from "./LegendList.showImmediately.cases";

const originalPlatform = Platform.OS;
const rows = Array.from({ length: 12 }, (_, i) => String(i));
let list: Awaited<ReturnType<typeof mountList>>;

afterEach(() => {
    list.unmount();
    Platform.OS = originalPlatform;
    mock.restore();
});

async function frames(count = 1) {
    for (let i = 0; i < count; i++) {
        list.tick();
        await Promise.resolve();
    }
}

const measureGrid = () => list.measureRows((key) => (key === "9" || key === "11" ? 40 : 100));

async function mountGrid(
    platform: "android" | "ios",
    maintainScrollAtEnd: boolean | MaintainScrollAtEndOptions,
    initialRows = 10,
    reportExtent = true,
) {
    mock.module("@/platform/Platform", () => ({ Platform, PlatformAdjustBreaksScroll: platform === "android" }));
    spyOn(platformScroll, "doScrollTo").mockImplementation(nativeScroll.doScrollTo);
    spyOn(platformScroll, "prepareScroll").mockImplementation(nativeScroll.prepareScroll);
    list = await mountList(platform, {
        data: rows.slice(0, initialRows),
        drawDistance: 250,
        estimatedItemSize: 100,
        estimatedListSize: { height: 300, width: 250 },
        getFixedItemSize: undefined,
        maintainScrollAtEnd,
        numColumns: 2,
        recycleItems: true,
    });
    list.mount();
    list.layout(300);
    measureGrid();
    if (reportExtent) list.extent(initialRows * 50);
    await frames(4);
}

async function append(platform: "android" | "ios", initialRows = 10, nextRows = 12, reportExtent = true) {
    await mountGrid(platform, { animated: false, on: { dataAppend: true } }, initialRows, reportExtent);
    if (initialRows === 10) {
        act(() => {
            void list.ref.current!.scrollToEnd({ animated: false });
        });
        list.emitScroll(200);
        await frames(3);
    }
    list.scrollWrites.length = 0;
    list.rerender({ data: rows.slice(0, nextRows) });
    measureGrid();
}

it.each([true, false])(
    "settles a replacement offset after the last pixel or a stable report (arrives: %s)",
    async (arrives) => {
        await mountGrid("ios", false);
        spyOn(PixelRatio, "get").mockReturnValue(3);
        const arrivals: number[] = [];
        act(() => {
            void list.ref.current!.scrollToOffset({ animated: false, offset: 20 });
            void list.ref
                .current!.scrollToOffset({ animated: true, offset: 120 })
                .then(() => arrivals.push(list.offset()));
        });
        list.emitScroll(20);
        const now = Date.now();
        const time = spyOn(Date, "now").mockReturnValue(now);
        list.emitScroll(120 - 1 / 3);
        time.mockReturnValue(now + 16);
        await frames(3);
        time.mockReturnValue(now + 51);
        list.tick(3);
        expect(arrivals).toEqual([]);
        if (arrives) list.emitScroll(120);
        time.mockReturnValue(now + 67);
        await frames();
        expect(arrivals).toEqual([arrives ? 120 : 120 - 1 / 3]);
        expect(list.scrollWrites).toEqual([20, 120]);
    },
);

it.each(["reaches target", "stops short", "stalls"])(
    "keeps a short Android scroll pending until momentum %s",
    async (outcome) => {
        await mountGrid("android", false);
        spyOn(PixelRatio, "get").mockReturnValue(2.625);
        const arrivals: number[] = [];
        const start = Date.now();
        const time = spyOn(Date, "now").mockReturnValue(start);
        act(() => {
            void list.ref
                .current!.scrollToEnd({ animated: true, viewOffset: 160 })
                .then(() => arrivals.push(list.offset()));
        });
        list.emitScroll(0, "onMomentumScrollBegin");
        const short = 40 - 2 / 2.625;
        list.emitScroll(short);
        time.mockReturnValue(start + 16);
        await frames();
        time.mockReturnValue(start + 67);
        list.tick(51);
        await Promise.resolve();
        expect(arrivals).toEqual([]);
        const landing = outcome === "reaches target" ? 40 : short;
        if (outcome !== "stalls") list.emitScroll(landing, "onMomentumScrollEnd");
        await frames();
        const wait = outcome === "stalls" ? 500 : 100;
        time.mockReturnValue(start + 67 + wait);
        list.tick(wait);
        await frames();
        expect(arrivals).toEqual([landing]);
        expect(list.scrollWrites).toEqual([40]);
    },
);

for (const platform of ["ios", "android"] as const) {
    it(`keeps the first row covered as a resized end clamps to the start on ${platform}`, async () => {
        await mountGrid(platform, true);
        spyOn(PixelRatio, "get").mockReturnValue(3);
        list.emitScroll(0);
        // The measured last cell is the anchor for the in-flight end request.
        act(() => list.ref.current!.setItemSize("9", { height: 100, width: 125 }));
        let resolved = false;
        act(() => {
            void list.ref.current!.scrollToEnd({ animated: true, viewOffset: 160 }).then(() => {
                resolved = true;
            });
        });
        await frames();
        // One physical pixel from zero. Native is still travelling towards the original end.
        list.emitScroll(1 / 3);
        list.measureRows((key) => (key === "0" || key === "1" ? 50 : undefined));
        list.extent(450);
        await frames();
        expect(list.rows()[0][1]).toBe(0);
        expect(list.state().scrollAdjustHandler.getAdjust()).toBe(0);
        expect(list.state().scroll).toBeGreaterThanOrEqual(0);
        expect(list.state().scrollingTo?.isScrollToEnd).toBe(true);
        list.emitScroll(10);
        await frames();
        // Redirect the active animation before it can stop at the obsolete end.
        expect(list.scrollWrites).toEqual([40, 0]);
        expect(list.state().scrollingTo?.isScrollToEnd).toBe(true);
        list.emitScroll(40);
        await frames();
        // Native can deliver the last two pixels after the completion frame.
        spyOn(Date, "now").mockReturnValue(Date.now());
        list.emitScroll(2 / 3);
        await frames(2);
        expect(resolved).toBe(false);
        list.emitScroll(1 / 3);
        // The last pixel in a short iOS animation took 51ms, spanning three frames.
        await frames(3);
        expect(resolved).toBe(false);
        list.emitScroll(0);
        await frames(5);
        expect(resolved).toBe(true);
        expect(list.scrollWrites).toEqual([40, 0]);
        expect(list.state().scrollingTo).toBeUndefined();
    });

    it.each([true, false])(`replays only a missed end after resizing on ${platform} (landed: %s)`, async (landed) => {
        await mountGrid(platform, true);
        list.emitScroll(0);
        act(() => {
            void list.ref.current!.scrollToEnd({ animated: true, viewOffset: 5 });
        });
        list.emitScroll(10);
        list.measureRows((key) => (key === "0" ? 150 : undefined));
        list.extent(550);
        await frames();
        list.emitScroll(195);
        const now = Date.now();
        spyOn(Date, "now").mockReturnValue(now + 500);
        await frames(32);
        expect(list.scrollWrites).toEqual([195, 245]);
        // The corrected animation can take more than 100ms to report its first movement.
        await frames(9);
        expect(list.scrollWrites).toEqual([195, 245]);
        // The last scroll event can arrive between completion and the queued follow.
        list.emitScroll(244.25);
        expect(list.rows().find(([id]) => id === "8")?.[1]).toBe(450);
        await frames();
        if (landed) list.emitScroll(245);
        else list.tick(100);
        await frames(4);
        expect(list.scrollWrites).toEqual(landed ? [195, 245] : [195, 245, 245]);
        if (!landed) {
            list.emitScroll(245);
            await frames(4);
        }
        expect(list.state().scrollingTo).toBeUndefined();
        expect(list.state().maintainingScrollAtEnd).toBeUndefined();
    });
}

it("finishes when the native iOS adjustment reaches the growing end", async () => {
    await mountGrid("ios", true);
    act(() => {
        void list.ref.current!.scrollToEnd({ animated: true, viewOffset: 5 });
    });
    list.emitScroll(10);
    list.measureRows((key) => (key === "0" ? 150 : undefined));
    list.extent(550);
    await frames();
    list.emitScroll(245);
    await frames(3);
    expect(list.state().scrollingTo).toBeUndefined();
    expect(list.scrollWrites).toEqual([195]);
});

it("keeps the shrinking first row at the origin on the Android return trip", async () => {
    await mountGrid("android", true);
    list.emitScroll(175);
    act(() => {
        void list.ref.current!.scrollToEnd({ animated: true, viewOffset: 140 });
    });
    await frames();
    list.emitScroll(100);
    list.measureRows((key) => (key === "0" || key === "1" ? 50 : undefined));
    list.extent(450);
    list.emitScroll(60);
    spyOn(Date, "now").mockReturnValue(Date.now() + 500);
    await frames(32);
    list.emitScroll(12);
    expect(list.rows()[0][1]).toBe(0);
    expect(list.scrollWrites).toEqual([60, 10]);
    list.emitScroll(10);
    await frames(4);
    expect(list.state().scrollingTo).toBeUndefined();
});

it.each(["ios", "android"] as const)("follows a grid append with one native write on %s", async (platform) => {
    await append(platform);
    if (platform === "android") list.extent(600);
    await frames();
    expect(list.scrollWrites).toEqual([300]);
    if (platform === "ios") list.extent(600);
    list.emitScroll(300);
    await frames(4);
    expect(list.scrollWrites).toEqual([300]);
    expect(list.state().scrollingTo).toBeUndefined();
    expect(list.state().maintainingScrollAtEnd).toBeUndefined();
});

it("waits for the mounted Android extent when measurement precedes the size event", async () => {
    await append("android");
    await frames(3);
    expect(list.scrollWrites).toEqual([]);
    list.extent(600);
    await frames();
    expect(list.scrollWrites).toEqual([300]);
    list.emitScroll(300);
    await frames(4);
    expect(list.scrollWrites).toEqual([300]);
    expect(list.state().scrollingTo).toBeUndefined();
});

it.each([6, 10])(
    "recovers a silently clamped iOS append from %d items, even after a late mount",
    async (initialRows) => {
        await append("ios", initialRows);
        // Let the first fallback check run while the old end is still the native limit.
        await frames(8);
        expect(list.scrollWrites[0]).toBe(300);
        expect(list.scrollWrites).toHaveLength(1);
        list.extent(600);
        await frames();
        expect(list.scrollWrites).toEqual([300, 300]);
        list.emitScroll(300);
        await frames(4);
        expect(list.state().scrollingTo).toBeUndefined();
    },
);

it("drops an iOS size retry when a new request takes over", async () => {
    await append("ios");
    await frames();
    list.extent(600);
    act(() => {
        void list.ref.current!.scrollToOffset({ animated: false, offset: 100 });
    });
    list.emitScroll(100);
    await frames(4);
    expect(list.scrollWrites).toEqual([300, 100]);
});

it.each(["android", "ios"] as const)("retargets a %s append when a cell grows beyond its row", async (platform) => {
    await append(platform);
    list.extent(600);
    await frames();
    expect(list.scrollWrites).toEqual([300]);
    list.measureRows((key) => (key === "11" ? 170 : undefined));
    await Promise.resolve();
    list.extent(670);
    await frames();
    list.emitScroll(370);
    await frames(4);
    expect(list.scrollWrites).toEqual([300, 370]);
    expect(list.state().maintainingScrollAtEnd).toBeUndefined();
});

it("does not reissue a stationary append before the first native event", async () => {
    await append("ios", 4, 6);
    await frames();
    const writes = list.scrollWrites.length;
    list.extent(300);
    await frames(4);
    expect(list.scrollWrites).toHaveLength(writes);
});

it("settles a custom surface that omits size and scroll events without repeated writes", async () => {
    await append("ios", 10, 12, false);
    await frames(48);
    expect(list.scrollWrites).toEqual([300]);
    expect(list.offset()).toBe(300);
    expect(list.state().scrollingTo).toBeUndefined();
});

it.each([false, true])(
    "waits for an iOS shifted end echo after mounting the sparse tail (clamped %s)",
    async (clamped) => {
        spyOn(platformScroll, "doScrollTo").mockImplementation(nativeScroll.doScrollTo);
        spyOn(platformScroll, "prepareScroll").mockImplementation(nativeScroll.prepareScroll);
        list = await mountList("ios", {
            data: Array.from({ length: 200 }, (_, i) => String(i)),
            drawDistance: 250,
            estimatedItemSize: 100,
            estimatedListSize: { height: 300, width: 250 },
            getFixedItemSize: (item) => (item === "196" ? 500 : 100),
            recycleItems: true,
        });
        list.mount();
        list.layout(300);
        list.extent(20000);
        await frames(4);
        act(() => {
            void list.ref.current!.scrollToEnd({ animated: false, viewOffset: 50 });
        });
        expect(list.scrollWrites).toEqual([20050]);
        list.extent(20400);
        expect(list.scrollWrites).toEqual([20050]);
        if (clamped) {
            await frames();
            expect(list.scrollWrites).toEqual([20050, 20050]);
        }
        list.emitScroll(20050);
        await frames(4);
        expect(list.scrollWrites).toHaveLength(clamped ? 2 : 1);
        expect(list.state().scrollingTo).toBeUndefined();
    },
);
