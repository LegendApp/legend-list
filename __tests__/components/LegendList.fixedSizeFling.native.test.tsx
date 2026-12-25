import * as React from "react";

import { Signal } from "@/state/Signal";
import { afterEach, expect, it, spyOn } from "bun:test";
import "../setup";

import { LegendList } from "../../src/components/LegendList";
import * as platformScroll from "../../src/core/doScrollTo";
import { doScrollTo as doNativeScrollTo } from "../../src/core/doScrollTo.native";
import { updateItemSizesBatch } from "../../src/core/updateItemSizes";
import { Platform } from "../../src/platform/Platform";
import { getContentSize } from "../../src/state/getContentSize";
import { peek$, type StateContext, useStateContext } from "../../src/state/state";
import { act, render } from "../helpers/testingLibrary";
import { installFakeClock } from "../helpers/webScrollHarness";

// A 600-row chat mixing fixed-size day, photo and voice rows with measured text rows. Upward inputs
// of 600 points per frame mount unresolved fixed rows above rows that stay on screen.
const VIEWPORT = 682;
type Row = { height: number; key: string; kind: "day" | "photo" | "text" | "voice" };
const makeRows = (textHeight: (r: number) => number) =>
    Array.from({ length: 600 }, (_, index): Row => {
        const r = (index * 2654435761) % 100;
        const key = `m${index}`;
        if (index % 25 === 0) return { height: 40, key, kind: "day" };
        if (r < 15) return { height: 269, key, kind: "photo" };
        if (r < 23) return { height: 58, key, kind: "voice" };
        return { height: textHeight(r), key, kind: "text" };
    });

const originalPlatform = Platform.OS;
const restores: (() => void)[] = [];
afterEach(() => {
    for (const restore of restores.splice(0)) restore();
    Platform.OS = originalPlatform;
});

function mountChat(mode: "end" | "index", rows: Row[], dynamic?: "array" | "source") {
    const rowByKey = new Map(rows.map((row) => [row.key, row]));
    Platform.OS = "ios";
    const clock = installFakeClock();
    const dispatch = spyOn(platformScroll, "doScrollTo").mockImplementation(doNativeScrollTo);
    restores.push(() => {
        dispatch.mockRestore();
        clock.restore();
    });

    let ctx!: StateContext;
    let scrollProps: any;
    let scroll = 0;
    let appliedAdjust = 0;
    const observe = () =>
        scrollProps.onScroll({
            nativeEvent: {
                contentOffset: { x: 0, y: scroll },
                contentSize: { height: getContentSize(ctx), width: 390 },
                layoutMeasurement: { height: VIEWPORT, width: 390 },
            },
            timeStamp: clock.now,
        });
    function Surface({ children, ref, ...props }: any) {
        ctx = useStateContext();
        if (!scrollProps && props.contentOffset) scroll = props.contentOffset.y;
        scrollProps = props;
        React.useImperativeHandle(ref, () => ({
            getScrollableNode: () => null,
            measure: () => {},
            scrollTo: ({ y }: { y: number }) =>
                requestAnimationFrame(() => {
                    scroll = y;
                    observe();
                }),
        }));
        return <>{children}</>;
    }
    const mounted = render(
        <LegendList
            alignItemsAtEnd={mode === "end"}
            {...(dynamic === "source"
                ? {
                      dataSource: {
                          getIndex: (key: string) => Number(key.slice(1)),
                          getItem: (index: number) => rows[index],
                          getKey: (index: number) => rows[index].key,
                          getLength: () => rows.length,
                          getRevision: () => 0,
                          subscribe: () => () => {},
                      },
                  }
                : { data: rows, keyExtractor: (row: Row) => row.key })}
            estimatedItemSize={89}
            getFixedItemSize={dynamic ? undefined : (row: Row) => (row.kind === "text" ? undefined : row.height)}
            getItemType={(row: Row) => row.kind}
            initialScrollAtEnd={mode === "end"}
            initialScrollIndex={mode === "index" ? 300 : undefined}
            maintainScrollAtEnd
            maintainVisibleContentPosition
            recycleItems
            renderItem={() => null}
            renderScrollComponent={(props: any) => <Surface {...props} />}
        />,
    );
    restores.unshift(() => act(() => mounted.unmount()));

    // Native MVCP moves the offset by each ScrollAdjust change; mounted rows then report their layout.
    const syncNative = () => {
        const adjust = peek$(ctx, Signal.scrollAdjust) ?? 0;
        if (adjust !== appliedAdjust) {
            scroll += adjust - appliedAdjust;
            appliedAdjust = adjust;
            act(observe);
        }
    };
    const frame = (ms = 16) => {
        act(() => clock.advance(ms));
        syncNative();
        const unmeasured = [...ctx.state.containerItemKeys.keys()].filter((key) => !ctx.state.sizesKnown.has(key));
        if (unmeasured.length) {
            act(() =>
                updateItemSizesBatch(
                    ctx,
                    unmeasured.map((itemKey) => ({
                        itemKey,
                        size: { height: rowByKey.get(itemKey)!.height, width: 390 },
                    })),
                ),
            );
        }
        syncNative();
    };
    // Rendered rows: key -> top in the viewport, from the committed container positions.
    const screen = (onScreenOnly = true) => {
        const out = new Map<string, number>();
        for (let i = 0; i < peek$(ctx, "numContainers"); i++) {
            const key = peek$(ctx, `containerItemKey${i}`);
            const position = peek$(ctx, `containerPosition${i}`);
            const y = position - scroll;
            if (
                key !== undefined &&
                position > -1e6 &&
                (!onScreenOnly || (y + rowByKey.get(key)!.height > 0 && y < VIEWPORT))
            ) {
                out.set(key, y);
            }
        }
        return out;
    };

    act(() => scrollProps.onLayout({ nativeEvent: { layout: { height: VIEWPORT, width: 390, x: 0, y: 0 } } }));
    for (let pass = 0; pass < 6 && !ctx.state.didFinishInitialScroll; pass++) frame(32);
    frame(500);
    for (let i = 0; i < 12; i++) frame(i === 0 ? 32 : 16);
    const input = (dy: number) => {
        scroll += dy;
        act(observe);
    };
    return {
        ctx,
        fling(dy: number) {
            input(dy);
            frame();
        },
        frame,
        input,
        screen,
        get scroll() {
            return scroll;
        },
    };
}

// Text rows measured at their estimate leave fixed sizes resolved during a pass as the only change.
// When an input leaves one row of the previous view on screen, often clipped at its top, that row must
// keep its input position while fixed rows above it resolve and through settling.
it.each(["index", "end"] as const)("holds the only surviving row at its input position (%s start)", (mode) => {
    const chat = mountChat(
        mode,
        makeRows(() => 89),
    );
    const failures: string[] = [];
    let clipped = 0;
    while (chat.scroll > 600) {
        const survivors = [...chat.screen()].filter(([, y]) => y + 600 < VIEWPORT);
        chat.fling(-600);
        if (survivors.length !== 1) continue;
        const [key, top] = survivors[0];
        const moved = chat.screen().get(key);
        for (let i = 0; i < 12; i++) chat.frame();
        const settled = chat.screen().get(key);
        if (top < 0) clipped++;
        if (moved !== top + 600 || settled !== top + 600) failures.push(`${key}: ${top + 600} ${moved} ${settled}`);
    }
    expect(clipped).toBeGreaterThan(0);
    expect(failures).toEqual([]);
});

// Measured text sizes adjust the offset too. Fixed rows that pass resolves must move with the anchor.
it("keeps every surviving row at its input position through measured passes (end start)", () => {
    const chat = mountChat(
        "end",
        makeRows((r) => 45 + (r % 5) * 20),
    );
    const failures: string[] = [];
    while (chat.scroll > 600) {
        const survivors = [...chat.screen()].filter(([, y]) => y + 600 < VIEWPORT);
        chat.fling(-600);
        const after = chat.screen();
        for (const [key, top] of survivors) {
            if (after.get(key) !== top + 600) failures.push(`${key}: ${top + 600} ${after.get(key)}`);
        }
    }
    expect(failures).toEqual([]);
});

// A 700-point input leaves no row of the previous view on screen, but rows the previous pass rendered
// in its draw buffer land in view. They must keep their input position while fixed rows above resolve.
it.each(["index", "end"] as const)("holds rendered buffer rows that land in view (%s start)", (mode) => {
    const chat = mountChat(
        mode,
        makeRows(() => 89),
    );
    const failures: string[] = [];
    let landed = 0;
    while (chat.scroll > 700) {
        const rendered = chat.screen(false);
        chat.fling(-700);
        for (const [key, y] of chat.screen()) {
            const top = rendered.get(key);
            if (top === undefined) continue;
            landed++;
            if (y !== top + 700) failures.push(`${key}: ${top + 700} ${y}`);
        }
    }
    expect(landed).toBeGreaterThan(0);
    expect(failures).toEqual([]);
});

// A 1,500-point first input from the end lands on no row rendered before it. The first interaction
// recalculates viewability in a second pass during the same event; that pass must not anchor on the
// rows the first pass just placed, so the destination holds while the event runs.
it("keeps a disjoint first input's destination during the event (end start)", () => {
    const chat = mountChat(
        "end",
        makeRows((r) => 45 + (r % 5) * 20),
    );
    expect(chat.ctx.state.hasViewabilityInteraction).toBeFalsy();
    const before = peek$(chat.ctx, Signal.scrollAdjust) ?? 0;
    chat.input(-1500);
    expect(chat.ctx.state.hasViewabilityInteraction).toBe(true);
    expect(peek$(chat.ctx, Signal.scrollAdjust) ?? 0).toBe(before);
});

it.each([
    ["array", 540],
    ["source", 540],
    ["array", -540],
    ["source", -540],
] as const)("positions new %s rows by learned type before measurement (step %i)", (input, step) => {
    const heights = { day: 30, photo: 360, text: 96, voice: 54 };
    const types = Object.keys(heights) as Row["kind"][];
    const rows = Array.from({ length: 600 }, (_, index) => {
        const kind = types[index % types.length];
        return { height: heights[kind], key: `m${index}`, kind };
    });
    const chat = mountChat("index", rows, input);
    const state = chat.ctx.state;
    const seen = new Set<Row["kind"]>();
    for (let pass = 0; pass < 4; pass++) {
        chat.input(step);
        const screen = chat.screen(false);
        for (const [key, top] of screen) {
            if (state.sizesKnown.has(key)) continue;
            const index = Number(key.slice(1));
            const nextTop = screen.get(rows[index + 1].key);
            seen.add(rows[index].kind);
            expect(state.layout!.getSize(index)).toBe(rows[index].height);
            if (nextTop !== undefined) expect(nextTop - top).toBe(rows[index].height);
        }
        chat.frame();
    }
    expect(seen).toEqual(new Set(types));
});
