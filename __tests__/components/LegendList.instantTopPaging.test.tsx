import { WorkKey } from "@/core/ScheduledWork";
import { describe, expect, it, spyOn } from "bun:test";
import "../setup";

import * as React from "react";
import { Text } from "react-native";

import * as platformScroll from "../../src/core/doScrollTo";
import { doScrollTo as doNativeScrollTo } from "../../src/core/doScrollTo.native";
import { Platform } from "../../src/platform/Platform";
import { type StateContext, useStateContext } from "../../src/state/state";
import type { LegendListRef } from "../../src/types.base";
import { act, render } from "../helpers/testingLibrary";
import { installFakeClock } from "../helpers/webScrollHarness";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function flushFrames() {
    for (let i = 0; i < 12; i++) {
        await act(async () => {
            await new Promise((resolve) => requestAnimationFrame(resolve));
        });
    }
}

type Row = { id: string };
const rows = (count: number, from: number) => Array.from({ length: count }, (_, i) => ({ id: String(from + i) }));

async function mountChat(pageSize: number, advanceFrames = flushFrames) {
    const { LegendList } = await import("../../src/components/LegendList");
    const ref = React.createRef<LegendListRef>();
    let ctx!: StateContext;
    let scrollProps: any;
    const nativeWrites: number[] = [];
    const ScrollSurface = React.forwardRef(function Surface(props: any, forwardedRef: React.Ref<any>) {
        ctx = useStateContext();
        scrollProps = props;
        React.useImperativeHandle(forwardedRef, () => ({
            getScrollableNode: () => null,
            measure: () => {},
            scrollTo: ({ y }: { y: number }) => nativeWrites.push(y),
        }));
        return <>{props.children}</>;
    });
    let data: Row[] = rows(100, 1000);
    let oldest = 1000;
    let starts = 0;
    let ends = 0;
    let armed = false;
    const update = () => act(() => rendered.rerender(list()));
    // A typical async page load: show a loading row, fetch, then replace it with older rows.
    const onStartReached = async () => {
        if (!armed) return;
        starts++;
        await sleep(0);
        data = [{ id: `loader-${oldest}` }, ...data];
        update();
        await sleep(40);
        oldest -= pageSize;
        data = [...rows(pageSize, oldest), ...data.slice(1)];
        update();
    };
    const list = () => (
        <LegendList
            data={data}
            estimatedItemSize={50}
            getFixedItemSize={() => 50}
            keyExtractor={(item: Row) => item.id}
            maintainVisibleContentPosition
            onEndReached={() => ends++}
            onStartReached={onStartReached}
            recycleItems
            ref={ref}
            renderItem={({ item }: { item: Row }) => <Text>{item.id}</Text>}
            renderScrollComponent={(props: any) => <ScrollSurface {...props} />}
        />
    );
    const rendered = render(list());
    const layout = (width: number) =>
        act(() => scrollProps.onLayout({ nativeEvent: { layout: { height: 474, width, x: 0, y: 0 } } }));
    await advanceFrames();
    layout(300);
    await advanceFrames();
    const event = (y: number) => ({
        nativeEvent: {
            contentOffset: { x: 0, y },
            contentSize: { height: data.length * 50, width: 300 },
            layoutMeasurement: { height: 474, width: 300 },
            velocity: { x: 0, y: 0 },
        },
        timeStamp: Date.now(),
    });
    // An instant jump to an offset between drag begin and end.
    const jump = async (from: number, to: number) => {
        act(() => scrollProps.onScrollBeginDrag(event(from)));
        act(() => scrollProps.onScroll(event(to)));
        act(() => scrollProps.onScrollEndDrag(event(to)));
        await advanceFrames();
    };
    // Native MVCP reports the offset that keeps the visible rows in place, unless no event follows.
    const settle = async (y?: number) => {
        await sleep(200);
        if (y !== undefined) act(() => scrollProps.onScroll(event(y)));
        await flushFrames();
        await sleep(150);
        await flushFrames();
    };
    const arm = () => {
        armed = true;
    };
    return {
        arm,
        beginDrag: (y: number) => act(() => scrollProps.onScrollBeginDrag(event(y))),
        data: () => data,
        ends: () => ends,
        jump,
        layout,
        nativeWrites,
        ref,
        rendered,
        scroll: (y: number) => act(() => scrollProps.onScroll(event(y))),
        settle,
        starts: () => starts,
        state: () => ctx.state,
    };
}

describe("instant jump to the start of a paged chat", () => {
    it("calls onStartReached once per page while a loading row is shown", async () => {
        const chat = await mountChat(50);
        await chat.jump(0, 500);
        await sleep(150);
        chat.arm();
        let offset = 500;
        for (let page = 1; page <= 3; page++) {
            await chat.jump(offset, 0);
            await chat.settle(2500);
            offset = 2500;
            expect(chat.data().length).toBe(100 + page * 50);
            expect(chat.starts()).toBe(page);
        }
        chat.rendered.unmount();
    });

    it("keeps paging after a short page leaves the start inside the threshold", async () => {
        const chat = await mountChat(2);
        await chat.jump(0, 500);
        await sleep(150);
        chat.arm();
        await chat.jump(500, 0);
        // No scroll event follows the page, so only the recheck after the request settles can continue.
        await chat.settle();
        expect(chat.starts()).toBeGreaterThan(1);
        chat.rendered.unmount();
    });
});

async function withPublicStartSeek(
    test: (
        chat: Awaited<ReturnType<typeof mountChat>>,
        seek: Promise<void>,
        advanceFrames: () => Promise<void>,
    ) => Promise<void>,
    from: "closed" | "middle" | "prepared" = "prepared",
) {
    const clock = installFakeClock();
    const originalPlatform = Platform.OS;
    Platform.OS = "ios";
    const time = spyOn(Date, "now").mockImplementation(() => clock.now);
    const scroll = spyOn(platformScroll, "doScrollTo").mockImplementation(doNativeScrollTo);
    const advanceFrames = async () => {
        for (let i = 0; i < 8; i++) await act(async () => clock.tick());
    };
    try {
        const chat = await mountChat(50, advanceFrames);
        try {
            await chat.jump(0, chatEnd);
            expect(chat.ends()).toBe(1);
            expect(chat.state().edgeReachedGate).toBe("closed");
            const startOffset = from === "middle" ? 2500 : chatEnd;
            if (from === "middle") chat.scroll(startOffset);
            else if (from === "prepared") chat.beginDrag(chatEnd);
            const gate = from === "middle" ? undefined : from;
            chat.arm();
            expect(chat.state().edgeReachedGate).toBe(gate);
            expect(chat.state().lastNativeScroll).toBe(startOffset);

            let seek!: Promise<void>;
            act(() => {
                seek = chat.ref.current!.scrollToOffset({ animated: false, offset: 0 });
            });
            expect(chat.nativeWrites.at(-1)).toBe(0);
            expect(chat.state().scrollingTo?.targetOffset).toBe(0);
            expect(chat.state().scroll).toBe(0);
            expect(chat.state().edgeReachedGate).toBe(gate);
            expect(chat.starts()).toBe(0);

            await test(chat, seek, advanceFrames);
        } finally {
            chat.rendered.unmount();
        }
    } finally {
        scroll.mockRestore();
        time.mockRestore();
        clock.restore();
        Platform.OS = originalPlatform;
    }
}

const chatEnd = 100 * 50 - 474;

describe("public instant seek to the start of a paged chat", () => {
    it("waits for a native landing after fallback when the shared gate is unset", () =>
        withPublicStartSeek(async (chat, seek, advanceFrames) => {
            await advanceFrames();
            await seek;
            expect(chat.state().lastNativeScroll).toBe(2500);
            expect(chat.starts()).toBe(0);
            chat.layout(301);
            expect(chat.starts()).toBe(0);

            chat.scroll(0);
            expect(chat.starts()).toBe(1);
            chat.scroll(0);
            chat.layout(300);
            await advanceFrames();
            expect(chat.data()).toHaveLength(150);
            expect(chat.starts()).toBe(1);
            expect(chat.ends()).toBe(1);
        }, "middle"));

    it("pages after a direct native landing following an end delivery without drag preparation", () =>
        withPublicStartSeek(async (chat, seek, advanceFrames) => {
            chat.scroll(0);
            expect(chat.starts()).toBe(0);
            await advanceFrames();
            await seek;
            expect(chat.starts()).toBe(1);
            expect(chat.data()).toHaveLength(150);
            chat.scroll(0);
            chat.scroll(2500);
            await advanceFrames();
            expect(chat.starts()).toBe(1);
            expect(chat.ends()).toBe(1);
        }, "closed"));

    for (const observeMiddleOffset of [false, true]) {
        it(`requests one older page after settling ${observeMiddleOffset ? "with" : "without"} a middle sample`, () =>
            withPublicStartSeek(async (chat, seek, advanceFrames) => {
                chat.layout(301);
                if (observeMiddleOffset) {
                    chat.scroll(3000);
                    expect(chat.state().scrollingTo?.targetOffset).toBe(0);
                    expect(chat.state().edgeReachedGate).toBeUndefined();
                }
                chat.scroll(0);
                expect(chat.state().scrollingTo?.targetOffset).toBe(0);
                expect(chat.state().edgeReachedGate).toBe(observeMiddleOffset ? undefined : "prepared");
                expect(chat.starts()).toBe(0);

                await advanceFrames();
                expect(chat.state().scrollingTo).toBeUndefined();
                await seek;
                expect(chat.starts()).toBe(1);
                expect(chat.data()).toHaveLength(150);
                chat.layout(300);
                chat.scroll(0);
                chat.scroll(2500);
                await advanceFrames();
                expect(chat.starts()).toBe(1);
                expect(chat.ends()).toBe(1);
            }));
    }

    for (const echo of ["missing", "after fallback", "after a stale end echo following fallback"] as const) {
        it(`separates promise fallback from paging with a landing echo ${echo}`, () =>
            withPublicStartSeek(async (chat, seek, advanceFrames) => {
                await advanceFrames();
                expect(chat.state().scrollingTo).toBeUndefined();
                await seek;
                expect(chat.state().lastNativeScroll).toBe(chatEnd);
                expect(chat.starts()).toBe(0);
                chat.layout(301);
                expect(chat.starts()).toBe(0);
                if (echo !== "missing") {
                    if (echo === "after a stale end echo following fallback") {
                        chat.scroll(chatEnd);
                        expect(chat.starts()).toBe(0);
                        expect(chat.ends()).toBe(1);
                    }
                    chat.scroll(0);
                    expect(chat.starts()).toBe(1);
                    chat.scroll(0);
                    await advanceFrames();
                    expect(chat.starts()).toBe(1);
                    expect(chat.data()).toHaveLength(150);
                }
                expect(chat.ends()).toBe(1);
            }));
    }

    it("waits for the landing after a delayed end echo", () =>
        withPublicStartSeek(async (chat, seek, advanceFrames) => {
            chat.scroll(chatEnd);
            expect(chat.starts()).toBe(0);
            expect(chat.state().scrollingTo?.targetOffset).toBe(0);
            chat.scroll(0);
            await advanceFrames();
            await seek;
            expect(chat.starts()).toBe(1);
            expect(chat.ends()).toBe(1);
        }));

    it("leaves paging to the gesture when a new drag interrupts the seek", () =>
        withPublicStartSeek(async (chat, seek, advanceFrames) => {
            chat.beginDrag(chatEnd);
            await advanceFrames();
            await seek;
            expect(chat.state().scrollingTo).toBeUndefined();
            expect(chat.starts()).toBe(0);
            chat.scroll(0);
            expect(chat.starts()).toBe(1);
            expect(chat.ends()).toBe(1);
        }));

    it("drops the old landing when a replacement dispatches immediately", () =>
        withPublicStartSeek(async (chat, seek, advanceFrames) => {
            let replacement!: Promise<void>;
            act(() => {
                replacement = chat.ref.current!.scrollToOffset({ animated: false, offset: chatEnd });
            });
            await seek;
            expect(chat.nativeWrites.at(-1)).toBe(chatEnd);
            chat.scroll(0);
            expect(chat.starts()).toBe(0);
            chat.scroll(chatEnd);
            await advanceFrames();
            await replacement;
            expect(chat.starts()).toBe(0);
            expect(chat.ends()).toBe(1);
        }));

    for (const settlesFirst of [false, true]) {
        it(`drops the old landing when a replacement waits for layout (fallback first: ${settlesFirst})`, () =>
            withPublicStartSeek(async (chat, seek, advanceFrames) => {
                if (settlesFirst) await advanceFrames();
                let replacement!: Promise<void>;
                let replacementSettled = false;
                act(() => {
                    replacement = chat.ref.current!.scrollToKey({ animated: false, key: "not-laid-out" });
                    void replacement.then(() => {
                        replacementSettled = true;
                    });
                });
                await seek;
                expect(chat.state().scheduledWork.has(WorkKey.imperativeScrollReady)).toBe(true);
                chat.scroll(0);
                await advanceFrames();
                expect(chat.state().scrollingTo).toBeUndefined();
                expect(replacementSettled).toBe(false);
                expect(chat.starts()).toBe(0);
                expect(chat.ends()).toBe(1);
                chat.beginDrag(0);
                await replacement;
            }));
    }

    for (const trigger of ["layout", "native echo"] as const) {
        it(`ignores the canceled start during a ${trigger} while a replacement waits with an unset gate`, () =>
            withPublicStartSeek(async (chat, seek, advanceFrames) => {
                await advanceFrames();
                await seek;
                expect(chat.state().lastNativeScroll).toBe(2500);
                expect(chat.starts()).toBe(0);

                let replacement!: Promise<void>;
                act(() => {
                    replacement = chat.ref.current!.scrollToKey({ animated: false, key: "not-laid-out" });
                });
                expect(chat.state().scheduledWork.has(WorkKey.imperativeScrollReady)).toBe(true);
                if (trigger === "layout") chat.layout(301);
                else chat.scroll(0);
                expect(chat.state().scheduledWork.has(WorkKey.imperativeScrollReady)).toBe(true);
                expect(chat.starts()).toBe(0);

                chat.scroll(500);
                chat.beginDrag(500);
                await replacement;
                chat.scroll(0);
                expect(chat.starts()).toBe(1);
                expect(chat.ends()).toBe(1);
            }, "middle"));
    }

    for (const settlesFirst of [false, true]) {
        it(`pages once when a same-start replacement lands (fallback first: ${settlesFirst})`, () =>
            withPublicStartSeek(async (chat, seek, advanceFrames) => {
                if (settlesFirst) await advanceFrames();
                expect(chat.state().scrollingTo?.targetOffset).toBe(settlesFirst ? undefined : 0);
                expect(chat.state().lastNativeScroll).toBe(chatEnd);
                expect(chat.state().scroll).toBe(0);
                expect(chat.state().edgeReachedGate).toBe("prepared");
                const writesBefore = chat.nativeWrites.length;
                let replacement!: Promise<void>;
                act(() => {
                    replacement = chat.ref.current!.scrollToOffset({ animated: false, offset: 0 });
                });
                await seek;
                expect(chat.nativeWrites.length).toBe(writesBefore + 1);
                expect(chat.nativeWrites.at(-1)).toBe(0);
                expect(chat.state().scrollingTo?.targetOffset).toBe(0);
                expect(chat.starts()).toBe(0);
                chat.scroll(0);
                expect(chat.state().lastNativeScroll).toBe(0);
                expect(chat.starts()).toBe(0);
                await advanceFrames();
                expect(chat.state().scrollingTo).toBeUndefined();
                await replacement;
                expect(chat.starts()).toBe(1);
                chat.scroll(0);
                chat.scroll(2500);
                await advanceFrames();
                expect(chat.starts()).toBe(1);
                expect(chat.data()).toHaveLength(150);
                expect(chat.ends()).toBe(1);
            }));
    }
});
