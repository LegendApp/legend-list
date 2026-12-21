import * as React from "react";
import { Text } from "react-native";

import { afterEach, describe, expect, it, spyOn } from "bun:test";
import "../setup";

import { LegendList } from "../../src/components/LegendList";
import * as platformScroll from "../../src/core/doScrollTo";
import { doScrollTo as doNativeScrollTo } from "../../src/core/doScrollTo.native";
import { getStartOffsetAdjustment } from "../../src/core/getStartOffsetAdjustment";
import { updateItemSizesBatch } from "../../src/core/updateItemSizes";
import { Platform } from "../../src/platform/Platform";
import { getContentSize } from "../../src/state/getContentSize";
import { peek$, type StateContext, useStateContext } from "../../src/state/state";
import { act, render } from "../helpers/testingLibrary";
import { installFakeClock } from "../helpers/webScrollHarness";

// #663: a chat pinned at the end with animated end following. One update deletes a visible row above
// the last one and appends a taller row. The newest row must end at the bottom, and later appends
// must still be followed.
const VIEWPORT = 600;
const tall = new Set<string>();
const heightOf = (id: number) => (tall.has(String(id)) ? 92 : 46);

type Message = { id: string };

const originalPlatform = Platform.OS;
const restores: (() => void)[] = [];
afterEach(() => {
    for (const restore of restores.splice(0)) restore();
    Platform.OS = originalPlatform;
});

async function runReplace(platform: "ios" | "android" | "web", mvcpData: boolean, clampFirst: boolean) {
    Platform.OS = platform;
    const clock = installFakeClock();
    const now = spyOn(Date, "now").mockImplementation(() => clock.now);
    const perf = spyOn(performance, "now").mockImplementation(() => clock.now);
    const dispatch = spyOn(platformScroll, "doScrollTo").mockImplementation(doNativeScrollTo);
    restores.push(() => {
        dispatch.mockRestore();
        perf.mockRestore();
        now.mockRestore();
        clock.restore();
    });

    let ctx!: StateContext;
    let scrollProps: any;
    let scroll = 0;
    let appliedAdjust = 0;
    let pendingScroll: number | undefined;
    let idCounter = 0;
    const make = (): Message => ({ id: String(++idCounter) });

    const Surface = React.forwardRef(function ScrollSurface(props: any, ref: React.Ref<any>) {
        ctx = useStateContext();
        scrollProps = props;
        React.useImperativeHandle(ref, () => ({
            getScrollableNode: () => null,
            getScrollResponder() {
                return this;
            },
            measure: () => {},
            scrollTo: ({ y }: { y: number }) => {
                pendingScroll = y;
            },
        }));
        return <>{props.children}</>;
    });

    const observe = () =>
        scrollProps.onScroll({
            nativeEvent: {
                contentOffset: { x: 0, y: scroll },
                contentSize: { height: getContentSize(ctx), width: 400 },
                layoutMeasurement: { height: VIEWPORT, width: 400 },
            },
            timeStamp: clock.now,
        });

    const frame = async () => {
        await act(async () => {
            const measurements: { itemKey: string; size: { height: number; width: number } }[] = [];
            for (let i = 0; i < (peek$(ctx, "numContainers") ?? 0); i++) {
                const key = peek$(ctx, `containerItemKey${i}`);
                if (key === undefined || !ctx.state.indexByKey.has(key)) continue;
                const height = heightOf(Number(key));
                if (ctx.state.sizesKnown.get(key) !== height) {
                    measurements.push({ itemKey: key, size: { height, width: 400 } });
                }
            }
            if (measurements.length) updateItemSizesBatch(ctx, measurements);
            if (clampFirst) {
                const maxFirst = Math.max(0, getContentSize(ctx) - VIEWPORT);
                if (scroll > maxFirst + 0.5) {
                    scroll = maxFirst;
                    observe();
                }
            }
            const adjust = peek$(ctx, "scrollAdjust") ?? 0;
            if (adjust !== appliedAdjust) {
                scroll += adjust - appliedAdjust;
                appliedAdjust = adjust;
                observe();
            }
            if (pendingScroll !== undefined) {
                scroll = pendingScroll;
                pendingScroll = undefined;
                observe();
            }
            const maxScroll = Math.max(0, getContentSize(ctx) - VIEWPORT);
            if (scroll > maxScroll + 0.5) {
                scroll = maxScroll;
                observe();
            }
            clock.advance(16);
        });
    };

    // Screen y of an item's bottom edge, relative to the viewport top.
    const screenBottom = (key: string) => {
        const index = ctx.state.indexByKey.get(key);
        if (index === undefined) return undefined;
        const top = ctx.state.positions[index];
        const size = ctx.state.sizes.get(key);
        if (top === undefined || size === undefined) return undefined;
        return getStartOffsetAdjustment(ctx) + top + size - scroll;
    };

    let messages: Message[] = Array.from({ length: 30 }, make);
    const list = (data: Message[]) => (
        <LegendList
            alignItemsAtEnd
            data={data}
            estimatedItemSize={48}
            initialScrollAtEnd
            keyExtractor={(item: Message) => item.id}
            maintainScrollAtEnd={{ animated: true }}
            maintainVisibleContentPosition={{ data: mvcpData }}
            recycleItems
            renderItem={({ item }: { item: Message }) => <Text>{item.id}</Text>}
            renderScrollComponent={(props: any) => <Surface {...props} />}
        />
    );
    const rendered = render(list(messages));
    act(() => scrollProps.onLayout({ nativeEvent: { layout: { height: VIEWPORT, width: 400, x: 0, y: 0 } } }));
    for (let i = 0; i < 40; i++) await frame();

    const failures: string[] = [];
    const check = (label: string) => {
        const last = messages[messages.length - 1].id;
        const gap = VIEWPORT - (screenBottom(last) ?? Number.NaN);
        if (!(Math.abs(gap) <= 1)) {
            failures.push(
                `${label}: newest bottom off by ${gap.toFixed(1)}px, scroll ${scroll.toFixed(1)}, end ${(getContentSize(ctx) - VIEWPORT).toFixed(1)}, following ${peek$(ctx, "isFollowingEnd")}`,
            );
        }
    };
    check("initial");
    // Delete the second-to-last (visible) row and append a taller one in the same update.
    const added = make();
    tall.add(added.id);
    messages = [...messages.slice(0, -2), messages[messages.length - 1], added];
    act(() => rendered.rerender(list(messages)));
    for (let f = 0; f < 30; f++) await frame();
    check("after replace");
    messages = [...messages, make()];
    act(() => rendered.rerender(list(messages)));
    for (let f = 0; f < 30; f++) await frame();
    check("after next append");
    rendered.unmount();
    return failures;
}

describe.each(["ios", "android", "web"] as const)(
    "end following after a visible delete + taller append (%s)",
    (platform) => {
        it.each([
            ["mvcp data true", true, false],
            ["mvcp data false", false, false],
            ["mvcp data true, clamp first", true, true],
        ] as const)("%s", async (_name, mvcpData, clampFirst) => {
            expect(await runReplace(platform, mvcpData, clampFirst)).toEqual([]);
        });
    },
);
