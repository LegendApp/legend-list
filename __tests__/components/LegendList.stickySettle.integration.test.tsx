import { WorkKey } from "@/core/ScheduledWork";
import { Signal } from "@/state/Signal";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, mock, spyOn } from "bun:test";
import "../setup";

import * as React from "react";
import { Animated, StyleSheet, Text } from "react-native";

import * as platformScroll from "../../src/core/doScrollTo";
import * as nativeScroll from "../../src/core/doScrollTo.native";
import { setFooterSize } from "../../src/core/updateContentMetrics";
import { updateScroll } from "../../src/core/updateScroll";
import { Platform } from "../../src/platform/Platform";
import * as screenReader from "../../src/platform/screenReader";
import { peek$, type StateContext, useStateContext } from "../../src/state/state";
import type { LegendListRef } from "../../src/types.base";
import { act, render } from "../helpers/testingLibrary";
import { installFakeClock } from "../helpers/webScrollHarness";
import { mountList } from "./LegendList.showImmediately.cases";

const initialPlatform = Platform.OS;
const stickyBoundary = 3260.7916666666665;

// A release can be followed by momentum; the settle waits this long to see it.
async function waitForSettle() {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 150));
    });
}

async function flushFrames() {
    for (let i = 0; i < 12; i++) {
        await act(async () => {
            await new Promise((resolve) => requestAnimationFrame(resolve));
        });
    }
}

function translations(rendered: Pick<ReturnType<typeof render>, "toJSON">) {
    const result = new Map<string, { outputRange: number[]; value: unknown; initialValue: number }>();
    function visit(node: any, translateY?: any) {
        if (typeof node === "string") result.set(node, translateY);
        else {
            const transform = StyleSheet.flatten(node.props?.style)?.transform;
            for (const child of node.children ?? []) visit(child, transform?.[0]?.translateY ?? translateY);
        }
    }
    for (const root of [rendered.toJSON()].flat()) visit(root);
    return result;
}

// A Fabric commit updates the frame while Animated may still own the old transform.
function stickyFrames(list: Awaited<ReturnType<typeof mountList>>, offset: number) {
    type Frame = { top: number; translation: number };
    const frames = new Map<string, Frame>();
    function visit(node: any, frame?: Frame) {
        if (typeof node === "string") {
            if (frame) frames.set(node, frame);
            return;
        }
        const style = StyleSheet.flatten(node.props?.style);
        const curve = style?.transform?.[0]?.translateY;
        if (curve?.outputRange) {
            const [start, limit] = curve.outputRange;
            const y = Math.min(limit, start + Math.max(0, offset - curve.inputRange[0]));
            frame = { top: style.top ?? 0, translation: y + (style.transform[1]?.translateY ?? 0) };
        }
        for (const child of node.children ?? []) visit(child, frame);
    }
    for (const node of [list.tree()].flat()) visit(node);
    return (key: string) => frames.get(key)!;
}

// Native sticky headers read the offset through attachNativeEvent, with no JS value
// listener. When a scroll settles, the list copies the final offset into the JS value
// once so Fabric's end-of-scroll commit writes the pinned transform. These tests drive
// the real list gesture handlers and record what reaches the Animated value.
async function mountStickyList({
    horizontal = false,
    sticky = true,
    crossing = false,
    sparse = false,
    shiftedEnd = false,
    uniform = false,
    showImmediately = false,
    manualEcho = false,
} = {}) {
    const itemSize = sparse ? 100 : crossing ? 60 : 50;
    const viewportSize = crossing ? 610 : 300;
    const itemCount = sparse ? 200 : crossing ? 100 : 40;
    let rows = Array.from({ length: itemCount }, (_, id) => ({
        id: String(id),
        size: crossing && id === 47 ? stickyBoundary - 47 * itemSize : itemSize,
    }));
    if (shiftedEnd) rows[192].size = 500;
    else if (sparse && !uniform) {
        rows[50].size = 500;
        rows[80].size = 40;
    }
    const contentSize = rows.reduce((size, row) => size + row.size, 0);
    const { LegendList } = await import("../../src/components/LegendList");
    const ref = React.createRef<LegendListRef>();
    let ctx: StateContext | undefined;
    let scrollProps: any;
    const commands: [number, boolean][] = [];
    const indicatorStarts: number[] = [];
    const headers: number[] = [];
    const observations: number[] = [];
    const momentum: [string, number][] = [];
    const first: number[] = [];
    const onStickyHeaderChange = ({ index, item }: { index: number; item: { id: string } }) => {
        expect(item).toBe(rows[index]);
        headers.push(index);
    };
    let atDispatch: ReturnType<typeof translations>;
    let readCommit: (() => void) | undefined;
    const attach = spyOn(Animated, "attachNativeEvent").mockImplementation(() => ({ detach: () => {} }));
    const nativeNode = { id: "scroller" };
    const ScrollSurface = React.forwardRef(function StickyScrollSurface(props: any, forwardedRef: React.Ref<any>) {
        ctx = useStateContext();
        scrollProps = props;
        React.useLayoutEffect(() => {
            readCommit?.();
            readCommit = undefined;
        });
        React.useImperativeHandle(forwardedRef, () => ({
            flashScrollIndicators: () => indicatorStarts.push(commands.length),
            getScrollableNode: () => nativeNode,
            getScrollResponder() {
                return this;
            },
            measure: () => {},
            scrollTo: (options: { animated: boolean; x?: number; y?: number }) => {
                const offset = (horizontal ? options.x : options.y) ?? 0;
                // Record committed positions before native movement.
                if (manualEcho) atDispatch = translations(rendered);
                commands.push([offset, options.animated]);
                // Native echoes the write as a scroll event on a later frame.
                if (!manualEcho) requestAnimationFrame(() => scrollProps?.onScroll(event(offset)));
            },
        }));
        return <>{props.children}</>;
    });
    const keyExtractor = (item: { id: string }) => item.id;
    const list = (stickyIndices: number[] | undefined) => (
        <LegendList
            data={rows}
            drawDistance={sparse ? 250 : crossing ? 40 : undefined}
            estimatedItemSize={itemSize}
            estimatedListSize={showImmediately ? { height: 200, width: 300 } : undefined}
            getFixedItemSize={(row) => row.size}
            horizontal={horizontal}
            keyExtractor={keyExtractor}
            maintainVisibleContentPosition={shiftedEnd ? { data: false, size: false } : undefined}
            onFirstVisibleItemChanged={shiftedEnd ? ({ index }) => first.push(index) : undefined}
            onMomentumScrollBegin={({ nativeEvent }) => momentum.push(["begin", nativeEvent.contentOffset.y])}
            onMomentumScrollEnd={({ nativeEvent }) => momentum.push(["end", nativeEvent.contentOffset.y])}
            onScroll={({ nativeEvent }) => observations.push(nativeEvent.contentOffset.y)}
            onStickyHeaderChange={onStickyHeaderChange}
            recycleItems={sparse}
            ref={ref}
            renderItem={({ item }: { item: { id: string } }) => <Text>{item.id}</Text>}
            renderScrollComponent={(props: any) => <ScrollSurface {...props} />}
            showImmediately={showImmediately}
            stickyHeaderIndices={stickyIndices}
        />
    );
    const indices = sparse ? [0, 50, 80, 150] : crossing ? [4, 43, 48] : [0];
    const rendered = render(list(sticky ? indices : undefined));
    await flushFrames();
    act(() =>
        scrollProps.onLayout({ nativeEvent: { layout: { height: viewportSize, width: viewportSize, x: 0, y: 0 } } }),
    );
    await flushFrames();
    function event(offset: number, extent = contentSize, bottom = 0) {
        return {
            nativeEvent: {
                contentInset: Platform.OS === "android" ? { bottom, left: 0, right: 0, top: 0 } : undefined,
                contentOffset: horizontal ? { x: offset, y: 0 } : { x: 0, y: offset },
                contentSize: horizontal
                    ? { height: viewportSize, width: contentSize }
                    : { height: extent, width: viewportSize },
                layoutMeasurement: { height: viewportSize, width: viewportSize },
                velocity: { x: 0, y: 0 },
            },
            timeStamp: Date.now(),
        };
    }
    const reportSize = (size: number) => act(() => scrollProps.onContentSizeChange(viewportSize, size));
    if (manualEcho) reportSize(shiftedEnd ? 20000 : contentSize);
    first.length = 0;
    const value = ctx!.animatedScrollY as unknown as Animated.Value;
    const setValue = spyOn(value, "setValue");
    const addListener = spyOn(value, "addListener");
    const jsUpdate =
        "__onAnimatedValueUpdateReceived" in value ? spyOn(value as any, "__onAnimatedValueUpdateReceived") : mock();

    return {
        addListener,
        atDispatch: (index: number) => atDispatch.get(String(index)),
        attach,
        attachedOffset: () => {
            const [mapping] = attach.mock.calls.at(-1)![2] as any;
            return mapping.nativeEvent.contentOffset[horizontal ? "x" : "y"].getValue();
        },
        beginDrag: (offset: number) => act(() => scrollProps.onScrollBeginDrag(event(offset))),
        beginMomentum: (offset: number) => act(() => scrollProps.onMomentumScrollBegin(event(offset))),
        commands,
        context: () => ctx!,
        endDrag: (offset: number) => act(() => scrollProps.onScrollEndDrag(event(offset))),
        endMomentum: (offset: number) => act(() => scrollProps.onMomentumScrollEnd(event(offset))),
        fadingEdgeLength: scrollProps.fadingEdgeLength,
        // JS-only copies of the offset (the native node is left to the event binding).
        first,
        headers,
        indicatorStarts,
        jsSettled: () => jsUpdate.mock.calls.map(([offset]: any) => offset),
        momentum,
        mounted: (index: number) => translations(rendered).has(String(index)),
        mountedAtDispatch: (index: number) => atDispatch.has(String(index)),
        nativeWrites: () => setValue.mock.calls.map(([offset]) => offset),
        observations,
        ref,
        reportSize,
        rerender: (stickyIndices: number[] | undefined, onFirstCommit?: () => void) => {
            readCommit = onFirstCommit;
            rendered.rerender(list(stickyIndices));
        },
        resizeScroll: (offset: number, extent: number, bottom?: number) =>
            act(() => scrollProps.onScroll(event(offset, extent, bottom))),
        scroll: (...offsets: number[]) => {
            for (const offset of offsets) act(() => scrollProps.onScroll(event(offset)));
        },
        settled: () => [
            ...setValue.mock.calls.map(([offset]) => offset),
            ...jsUpdate.mock.calls.map(([offset]: any) => offset),
        ],
        // Sticky containers re-render on each bump, committing the settled transform.
        stickySettles: () => peek$(ctx!, Signal.stickySettle) ?? 0,
        swapRows: (a: number, b: number) => {
            rows = rows.slice();
            [rows[a], rows[b]] = [rows[b], rows[a]];
            rendered.rerender(list(indices));
        },
        translation: (index: number) => translations(rendered).get(String(index))!,
        unmount: rendered.unmount,
        get writes() {
            return commands.map(([offset]) => offset);
        },
    };
}

function holdProjections(list: Awaited<ReturnType<typeof mountStickyList>>) {
    const value = list.context().animatedScrollY as unknown as Animated.Value;
    const commits: (() => void)[] = [];
    spyOn(value, "stopAnimation").mockImplementation((callback) => {
        commits.push(() => callback!(0));
    });
    const jump = (offset: number) =>
        act(() => {
            void list.ref.current!.scrollToOffset({ animated: false, offset });
        });
    return { commits, jump };
}

describe("native sticky headers copy the settled offset into the JS value", () => {
    // The shared Animated.Value mock lacks the members sticky positioning and the
    // listener check need; add them for this file only.
    const proto = Animated.Value.prototype as any;
    const added: string[] = [];
    let updateValue: (value: number) => void;
    beforeAll(() => {
        const members: Record<string, unknown> = {
            __onAnimatedValueUpdateReceived(value: number) {
                this._value = value;
            },
            addListener: () => "listener",
            interpolate(config: { outputRange: number[] }) {
                return { ...config, initialValue: (this as any).getValue(), value: this };
            },
        };
        for (const [name, fn] of Object.entries(members)) {
            if (!(name in proto)) {
                proto[name] = fn;
                added.push(name);
            }
        }
        updateValue = proto.__onAnimatedValueUpdateReceived;
    });
    afterAll(() => {
        for (const name of added) delete proto[name];
    });

    beforeEach(() => {
        // Bun resolves .ts by default; Metro resolves this dependency to .native.ts.
        spyOn(platformScroll, "doScrollTo").mockImplementation(nativeScroll.doScrollTo);
        spyOn(platformScroll, "prepareScroll").mockImplementation(nativeScroll.prepareScroll);
        spyOn(platformScroll, "getScrollStart").mockImplementation(nativeScroll.getScrollStart);
    });

    afterEach(() => {
        proto.__onAnimatedValueUpdateReceived = updateValue;
        Platform.OS = initialPlatform;
        mock.restore();
    });

    it("binds the Android scroll surface and tall sticky row to the same native updates through recycling", async () => {
        Platform.OS = "android";
        const { LegendList } = await import("../../src/components/LegendList");
        const data = Array.from({ length: 200 }, (_, index) => String(index));
        const ref = React.createRef<LegendListRef>();
        const renderItem = ({ item }: { item: string }) => <Text>{item}</Text>;
        const list = (sticky: boolean, fade?: number) => (
            <LegendList
                {...(fade === undefined ? {} : { fadingEdgeLength: fade })}
                data={data}
                estimatedItemSize={100}
                getFixedItemSize={(key) => (key === "50" ? 500 : key === "80" ? 40 : 100)}
                keyExtractor={(key) => key}
                recycleItems
                ref={ref}
                renderItem={renderItem}
                stickyHeaderIndices={sticky ? [0, 50, 80, 150] : undefined}
            />
        );
        const rendered = render(list(true));
        try {
            const surface = () => rendered.toJSON().props;
            const redraw = surface().fadingEdgeLength;
            const size = { height: 300, width: 300 };
            act(() => surface().onLayout({ nativeEvent: { layout: { ...size, x: 0, y: 0 } } }));
            await flushFrames();

            for (const y of [5050, 5927, 6357, 6777, 7184, 7575, 7947, 8296, 8621]) {
                act(() =>
                    surface().onScroll({
                        nativeEvent: {
                            contentOffset: { x: 0, y },
                            contentSize: { height: 20340, width: 300 },
                            layoutMeasurement: size,
                        },
                    }),
                );
                const bound = translations(rendered).get("50");
                expect(ref.current!.getState().activeStickyIndex).toBe(y < 8400 ? 50 : 80);
                expect(bound?.outputRange).toEqual([5000, 7900]);
                expect(surface().fadingEdgeLength).toBe(redraw);
                expect(redraw?.value).toBe(bound?.value);
                expect(redraw.outputRange).toEqual([0, 0]);
            }
            rendered.rerender(list(true, 12));
            expect(surface().fadingEdgeLength).toBe(12);
            rendered.rerender(list(false));
            expect(surface().fadingEdgeLength).toBeUndefined();
            Platform.OS = "ios";
            rendered.rerender(list(true));
            expect(surface().fadingEdgeLength).toBeUndefined();
        } finally {
            rendered.unmount();
        }
    });

    it.each([
        [3263, false],
        [3261, true],
    ] as const)(
        "mounts the preceding sticky header on a cached reverse crossing from %s (forced: %s)",
        async (start, forceUpdate) => {
            const list = await mountStickyList({ crossing: true });
            const ctx = list.context();
            try {
                list.scroll(2800);
                await flushFrames();
                list.scroll(3400);
                await flushFrames();
                list.scroll(start);
                await flushFrames();
                expect(list.ref.current!.getState().positionAtIndex(48)).toBe(stickyBoundary);
                expect(ctx.state.scrollForNextCalculateItemsInView).toEqual({
                    bottom: stickyBoundary + 660,
                    top: 2820,
                });
                expect(list.ref.current!.getState().activeStickyIndex).toBe(48);
                expect(ctx.state.containerItemKeys.has("4")).toBe(false);

                if (forceUpdate) act(() => updateScroll(ctx, 3260, true, { fromNativeScrollEvent: true }));
                else list.scroll(3260);
                expect(list.ref.current!.getState().activeStickyIndex).toBe(43);
                expect(ctx.state.containerItemKeys.has("4")).toBe(true);
            } finally {
                list.unmount();
            }
        },
    );

    it("copies the final offset once when a drag ends without momentum", async () => {
        const list = await mountStickyList();
        try {
            list.beginDrag(0);
            list.scroll(40, 120, 200);
            expect(list.settled()).toEqual([]);
            expect(list.stickySettles()).toBe(0);
            list.endDrag(200);
            await waitForSettle();
            expect(list.settled()).toEqual([200]);
            expect(list.stickySettles()).toBe(1);
            expect(list.addListener).not.toHaveBeenCalled();
        } finally {
            list.unmount();
        }
    });

    it("copies the momentum end offset after a fling", async () => {
        const list = await mountStickyList();
        try {
            list.beginDrag(0);
            list.scroll(60, 180);
            list.endDrag(180);
            list.beginMomentum(180);
            list.scroll(320, 410, 437);
            list.endMomentum(437);
            await waitForSettle();
            expect(list.settled()).toEqual([437]);
            expect(list.stickySettles()).toBe(1);
            expect(list.context().state.isMomentumScrolling).toBe(false);
        } finally {
            list.unmount();
        }
    });

    it("does not rewrite the value when a settle has no new scroll events", async () => {
        const list = await mountStickyList();
        try {
            list.beginDrag(0);
            list.scroll(150);
            list.endDrag(150);
            list.beginMomentum(150);
            list.endMomentum(150);
            await waitForSettle();
            expect(list.settled()).toEqual([150]);
            expect(list.stickySettles()).toBe(1);
        } finally {
            list.unmount();
        }
    });

    it.each([true, false])("copies the target after a programmatic scrollToOffset (animated %s)", async (animated) => {
        const list = await mountStickyList();
        try {
            let done = false;
            act(() => {
                void list.ref.current!.scrollToOffset({ animated, offset: 600 }).then(() => {
                    done = true;
                });
            });
            // Keep a live header at the outgoing offset until native reports the move.
            expect(list.jsSettled()).toEqual([]);
            expect(list.nativeWrites()).toEqual([]);
            await flushFrames();
            await waitForSettle();
            expect(list.writes).toEqual([600]);
            expect(done).toBe(true);
            expect(list.context().state.scroll).toBe(600);
            expect(list.settled().at(-1)).toBe(600);
            expect(list.stickySettles()).toBeGreaterThan(0);
        } finally {
            list.unmount();
        }
    });

    it.each(["cold", "reported", "superseded", "footer"])(
        "rechecks the %s end extent when Android mounts it",
        async (mode) => {
            Platform.OS = "android";
            const list = await mountStickyList({ manualEcho: true, shiftedEnd: true, sparse: true, sticky: false });
            try {
                if (mode !== "cold") await waitForSettle();
                let done!: Promise<void>;
                act(() => {
                    done = list.ref.current!.scrollToEnd({ animated: false, viewOffset: 50 });
                });
                await flushFrames();
                expect(list.writes).toEqual([]);
                // The size callback can precede the UI thread mounting that revision.
                list.reportSize(20400);
                if (mode === "superseded") list.reportSize(20000);
                if (mode === "footer")
                    act(() => {
                        setFooterSize(list.context(), 100);
                    });
                if (mode === "footer" || mode === "superseded") await flushFrames();
                expect(list.writes).toEqual([]);
                expect(list.first).toEqual([]);
                const size = mode === "footer" ? 20500 : 20400;
                if (mode === "footer" || mode === "superseded") list.reportSize(size);
                await flushFrames();
                const y = size - 350;
                expect(list.writes).toEqual([y]);
                list.resizeScroll(y, size);
                await flushFrames();
                await done;
                expect(list.first).toEqual([mode === "footer" ? 197 : 196]);
                expect(list.writes).toEqual([y]);
            } finally {
                list.unmount();
            }
        },
    );

    it("bounds Android end preparation when the scroller omits a changed extent", async () => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, shiftedEnd: true, sparse: true, sticky: false });
        try {
            await waitForSettle();
            let done!: Promise<void>;
            act(() => {
                done = list.ref.current!.scrollToEnd({ animated: false, viewOffset: 50 });
            });
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 550));
            });
            list.scroll(20050);
            await flushFrames();
            await done;
            expect(list.writes).toEqual([20050]);
            expect(list.context().state.scrollingTo).toBeUndefined();
        } finally {
            list.unmount();
        }
    });

    it.each(["grow", "shrink", "supersede", "lost read", "momentum end"])(
        "keeps one end command through a footer change during the sticky read (%s)",
        async (mode) => {
            Platform.OS = "android";
            const list = await mountStickyList({ manualEcho: true, sparse: true, uniform: true });
            const { commits, jump } = holdProjections(list);
            const footer = (height: number) => {
                act(() => {
                    setFooterSize(list.context(), height);
                });
                if (mode !== "momentum end") list.reportSize(20000 + height);
            };
            try {
                if (mode === "momentum end") list.beginMomentum(0);
                let done!: Promise<void>;
                act(() => {
                    done = list.ref.current!.scrollToEnd({ animated: false, viewOffset: 50 });
                });
                expect(commits).toHaveLength(1);
                const first = commits.shift()!;
                footer(100);
                if (mode === "shrink") {
                    footer(200);
                    footer(25);
                }
                expect(list.writes).toEqual([]);
                expect(list.headers).toEqual([0]);
                if (mode === "supersede") {
                    jump(10000);
                    act(first);
                    expect(list.writes).toEqual([]);
                    act(commits.shift()!);
                    expect(list.writes).toEqual([10000]);
                    list.scroll(10000);
                    await done;
                    return;
                }
                if (mode === "lost read") {
                    await act(async () => {
                        await new Promise((resolve) => setTimeout(resolve, 550));
                    });
                } else act(first);
                if (mode === "momentum end") {
                    list.endMomentum(0);
                    await waitForSettle();
                    expect(list.writes).toEqual([]);
                    expect(commits).toHaveLength(0);
                    list.reportSize(20100);
                    await flushFrames();
                }
                expect(list.writes).toEqual([]);
                expect(commits).toHaveLength(1);
                act(commits.shift()!);
                const y = mode === "shrink" ? 19675 : 19750;
                expect(list.writes).toEqual([y]);
                expect(list.headers).toEqual([0, 150]);
                expect(list.atDispatch(150)?.outputRange).toEqual([y, y]);
                for (const index of [0, 1, 2, 197, 198, 199]) expect(list.mountedAtDispatch(index)).toBe(true);
                if (mode === "lost read") act(first);
                list.resizeScroll(y, y + 350);
                await flushFrames();
                await done;
                expect(list.writes).toEqual([y]);
                expect(list.context().state.scroll).toBe(y);
            } finally {
                list.unmount();
            }
        },
    );

    it("keeps the source while a revised end crosses a sticky boundary and waits for extent", async () => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true, uniform: true });
        const { commits } = holdProjections(list);
        try {
            let done!: Promise<void>;
            act(() => {
                done = list.ref.current!.scrollToEnd({ animated: false, viewOffset: 4800 });
            });
            const first = commits.shift()!;
            act(() => {
                setFooterSize(list.context(), 5200);
            });
            act(first);
            list.scroll(0);
            expect(list.writes).toEqual([]);
            expect(commits).toHaveLength(0);
            list.reportSize(25200);
            await flushFrames();
            expect(commits).toHaveLength(1);
            act(() => {
                setFooterSize(list.context(), 250);
            });
            list.reportSize(20250);
            act(commits.shift()!);
            expect(list.writes).toEqual([]);
            expect(list.headers).toEqual([0]);
            act(commits.shift()!);
            expect(list.writes).toEqual([15150]);
            expect(list.headers).toEqual([0, 150]);
            expect(list.atDispatch(150)?.outputRange).toEqual([15150, 15150]);
            for (const index of [0, 1, 2, 151, 152, 153, 154]) expect(list.mountedAtDispatch(index)).toBe(true);
            list.resizeScroll(15150, 20250);
            await flushFrames();
            await done;
            expect(list.writes).toEqual([15150]);
        } finally {
            list.unmount();
        }
    });

    it.each(["ios", "android"] as const)(
        "retries an issued %s end once per mounted extent before receipt",
        async (platform) => {
            Platform.OS = platform;
            const list = await mountStickyList({ manualEcho: true, sparse: true, uniform: true });
            try {
                let done!: Promise<void>;
                act(() => {
                    done = list.ref.current!.scrollToEnd({ animated: false, viewOffset: 50 });
                });
                expect(list.writes).toEqual([19650]);
                list.resizeScroll(19500, 19800);
                act(() => {
                    setFooterSize(list.context(), 100);
                });
                list.reportSize(20000);
                list.reportSize(20000);
                expect(list.writes).toEqual([19650, 19750]);
                list.reportSize(20100);
                list.reportSize(20100);
                expect(list.writes).toEqual([19650, 19750, 19750]);
                list.resizeScroll(19750, 20100);
                await flushFrames();
                await done;
                expect(list.writes).toEqual([19650, 19750, 19750]);
            } finally {
                list.unmount();
            }
        },
    );

    it("waits for the native projection before resetting and chaining Android jumps", async () => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        const { commits, jump } = holdProjections(list);
        try {
            list.scroll(10100);
            await flushFrames();
            for (const [offset, from, to] of [
                [0, 80, 0],
                [10000, 0, 80],
                [16000, 80, 150],
                [6000, 150, 50],
            ]) {
                const issued = list.writes;
                jump(offset);
                await flushFrames();
                expect(list.writes).toEqual(issued);
                expect(commits).toHaveLength(1);
                const source = issued.at(-1) ?? 10100;
                expect(list.translation(from).outputRange).toEqual([source, source]);
                expect(list.translation(to).outputRange).toEqual([offset, offset]);
                if (offset >= 10000) expect(list.translation(0).outputRange).toEqual([0, 0]);
                act(commits.shift()!);
                expect(list.writes).toEqual([...issued, offset]);
                if (offset === 0 || offset === 6000) {
                    list.scroll(offset);
                    await flushFrames();
                }
                if (offset === 16000) list.scroll(10000);
            }
            expect(list.headers).toEqual([0, 80, 0, 80, 150, 50]);
            expect(list.nativeWrites()).toEqual([]);
        } finally {
            list.unmount();
        }
    });

    it.each([
        [16000, 6000],
        [11000, 6000],
        [16000, 11000],
    ])("keeps the observed Android viewport when replacing %i with %i", async (second, third) => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        const { commits, jump } = holdProjections(list);
        const { state } = list.context();
        const live = [8400, 15300];
        try {
            jump(10000);
            act(commits.shift()!);
            jump(second);
            list.scroll(10000);
            expect(list.observations).toEqual([10000]);
            expect(list.writes).toEqual([10000]);
            expect(list.translation(80).outputRange).toEqual(second === 11000 ? live : [10000, 10000]);
            act(commits.shift()!);
            jump(third);
            expect(list.writes).toEqual([10000, second]);
            expect(list.headers).toEqual(second === 11000 ? [0, 80] : [0, 80, 150]);
            expect([state.lastNativeScroll, state.scroll]).toEqual([10000, third]);
            expect(list.translation(80).outputRange).toEqual(
                second === 11000 || third === 11000 ? live : [10000, 10000],
            );
            for (const index of [97, 98, 99]) {
                expect(list.mounted(index)).toBe(true);
                const id = state.containerItemKeys.get(String(index))!;
                expect(peek$(list.context(), `containerPosition${id}`)).toBe(index * 100 + 340);
            }
            const body = second === 11000 ? [107, 108, 109] : [157, 158, 159];
            for (const index of body) expect(list.mounted(index)).toBe(true);
            if (second === 16000) expect(list.translation(150).outputRange).toEqual([16000, 16000]);
            list.scroll(second);
            expect(state.scroll).toBe(third);
            if (third === 6000) expect(list.translation(50).outputRange).toEqual([6000, 6000]);
            else expect(list.translation(80).outputRange).toEqual([11000, 11000]);
            act(commits.shift()!);
            expect(list.writes).toEqual([10000, second, third]);
            for (const index of body) expect(list.mountedAtDispatch(index)).toBe(true);
            list.scroll(third);
            await flushFrames();
            expect(list.observations).toEqual(list.writes);
            expect(list.indicatorStarts).toEqual([]);
            expect(list.momentum).toEqual([]);
            expect(list.headers.at(-1)).toBe(third === 6000 ? 50 : 80);
            expect(state.scrollingTo).toBeUndefined();
        } finally {
            list.unmount();
        }
    });

    it.each([
        { afterDispatch: false, third: 11000 },
        { afterDispatch: true, third: 11000 },
        { afterDispatch: false, third: 6000 },
    ])(
        "covers a late Android observation during $third (after dispatch: $afterDispatch)",
        async ({ afterDispatch, third }) => {
            Platform.OS = "android";
            const list = await mountStickyList({ manualEcho: true, sparse: true });
            const { commits, jump } = holdProjections(list);
            const { state } = list.context();
            try {
                jump(10000);
                act(commits.shift()!);
                jump(16000);
                act(commits.shift()!);
                jump(third);
                if (afterDispatch) act(commits.shift()!);

                list.scroll(10000);
                const settles = list.stickySettles();
                list.scroll(10000);
                expect(list.stickySettles()).toBe(settles);
                expect(list.observations).toEqual([10000, 10000]);
                expect(list.jsSettled()).toEqual([10000]);
                expect(list.nativeWrites()).toEqual([]);
                expect([state.scroll, state.scrollPending]).toEqual([third, third]);
                const translation = third === 11000 ? [8400, 15300] : [10000, 10000];
                expect(list.translation(80).outputRange).toEqual(translation);
                const target = third === 11000 ? [107, 108, 109] : [57, 58, 59];
                for (const index of [97, 98, 99, 157, 158, 159, ...target]) expect(list.mounted(index)).toBe(true);
                expect(state.containerItemKeys.size).toBeLessThan(30);
                if (!afterDispatch) {
                    expect(list.headers).toEqual([0, 80, 150]);
                    expect(commits).toHaveLength(1);
                    act(commits.shift()!);
                    expect(list.atDispatch(80)?.outputRange).toEqual(translation);
                    for (const index of [97, 98, 99]) expect(list.mountedAtDispatch(index)).toBe(true);
                }
                // The second write may never echo.
                list.scroll(third);
                await flushFrames();
                expect(list.writes).toEqual([10000, 16000, third]);
                expect(list.headers).toEqual([0, 80, 150, third === 11000 ? 80 : 50]);
                expect(state.scrollingTo).toBeUndefined();
                expect(state.scrollTargetPinnedRange).toBeUndefined();
            } finally {
                list.unmount();
            }
        },
    );

    it.each(["cancel", "replace", "late", "recycle"])(
        "keeps the observed origin across a pending Android read (%s)",
        async (mode) => {
            Platform.OS = "android";
            const list = await mountStickyList({ manualEcho: true, sparse: true });
            const { commits, jump } = holdProjections(list);
            try {
                jump(10000);
                act(commits.shift()!);
                jump(16000);
                act(commits.shift()!);
                const late = mode === "late" || mode === "recycle";
                const next = mode === "recycle" ? 11000 : 6000;
                if (!late) list.scroll(10000);
                jump(next);
                if (mode === "cancel") {
                    act(() => list.ref.current!.cancelScroll());
                    act(commits.shift()!);
                    expect(list.context().state.scroll).toBe(10000);
                    expect(list.writes).toEqual([10000, 16000]);
                    expect(list.translation(80).outputRange).toEqual([8400, 15300]);
                    return;
                }
                if (late) {
                    list.scroll(10000);
                    act(commits.shift()!);
                }
                jump(2000);
                if (mode === "replace") act(commits.shift()!);
                expect(list.translation(80).outputRange).toEqual(next === 11000 ? [8400, 15300] : [10000, 10000]);
                for (const index of [97, 98, 99]) expect(list.mounted(index)).toBe(true);
                act(commits.shift()!);
                list.scroll(2000);
                await flushFrames();
                expect(list.writes).toEqual(late ? [10000, 16000, next, 2000] : [10000, 16000, 2000]);
            } finally {
                list.unmount();
            }
        },
    );

    it("retains the initial Android window when replacing an unsent jump before any echo", async () => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        const { commits, jump } = holdProjections(list);
        try {
            jump(10000);
            act(commits.shift()!);
            jump(16000);
            act(commits.shift()!);
            jump(6000);
            jump(11000);
            act(commits.shift()!);
            expect(list.writes).toEqual([10000, 16000]);
            expect(list.translation(0)?.outputRange).toEqual([0, 0]);
            for (const index of [1, 2, 157, 158, 159]) expect(list.mounted(index)).toBe(true);
            act(commits.shift()!);
            list.scroll(11000);
            await flushFrames();
            expect(list.headers).toEqual([0, 80, 150, 80]);
        } finally {
            list.unmount();
        }
    });

    it("bounds Android pins while the observed viewport advances one write behind", async () => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        const { commits, jump } = holdProjections(list);
        try {
            for (let y = 1000; y <= 18000; y += 1000) {
                jump(y);
                if (y > 1000) list.scroll(y - 1000);
                act(commits.shift()!);
                expect(list.context().state.containerItemKeys.size).toBeLessThan(30);
            }
            list.scroll(18000);
            await flushFrames();
            expect(list.writes).toHaveLength(18);
            expect(list.headers).toEqual([0, 50, 80, 150]);
        } finally {
            list.unmount();
        }
    });

    it("ignores acknowledgements after replacing, canceling or tearing down a projection", async () => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        const { commits, jump } = holdProjections(list);
        try {
            jump(10000);
            jump(16000);
            expect(list.writes).toEqual([]);
            act(commits.shift()!);
            act(() => list.ref.current!.cancelScroll());
            act(commits.shift()!);
            expect(list.headers).toEqual([0]);
            jump(6000);
        } finally {
            list.unmount();
        }
        act(commits.shift()!);
        expect(list.writes).toEqual([]);
    });

    it("keeps the Android sticky binding at the source until each instant jump is observed", async () => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        try {
            const ctx = list.context();
            const value = ctx.animatedScrollY as unknown as Animated.Value & { getValue(): number };
            expect(list.attach.mock.calls.at(-1)?.[2]).toEqual([{ nativeEvent: { contentOffset: { y: value } } }]);
            let source = 0;
            let header = 0;
            for (const [offset, nextHeader] of [
                [10000, 80],
                [16000, 150],
                [10000, 80],
                [0, 0],
            ]) {
                act(() => {
                    void list.ref.current!.scrollToOffset({ animated: false, offset });
                });
                expect(list.writes.at(-1)).toBe(offset);
                for (const index of [header, nextHeader]) {
                    const id = ctx.state.containerItemKeys.get(String(index));
                    expect(ctx.state.stickyContainerPool.has(id!)).toBe(true);
                }
                expect(list.atDispatch(header)?.outputRange).toEqual([source, source]);
                expect(list.atDispatch(nextHeader)?.outputRange).toEqual([offset, offset]);
                expect(list.translation(header)?.outputRange).toEqual([source, source]);
                expect(list.translation(nextHeader)?.outputRange).toEqual([offset, offset]);
                expect(value.getValue()).toBe(source);
                list.scroll(offset);
                expect(value.getValue()).toBe(offset);
                expect(list.translation(nextHeader).value).toBe(value);
                const [start, end] = list.translation(nextHeader).outputRange;
                expect(end).toBeGreaterThan(start);
                await flushFrames();
                expect(ctx.state.scrollingTo).toBeUndefined();
                source = offset;
                header = nextHeader;
            }
            expect(list.writes).toEqual([10000, 16000, 10000, 0]);
            expect(list.jsSettled()).toEqual(list.writes);
            expect(list.nativeWrites()).toEqual([]);
        } finally {
            list.unmount();
        }
    });

    it("has both row windows at the first 4810 command, without delaying short travel", async () => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        try {
            act(() => {
                void list.ref.current!.scrollToOffset({ animated: false, offset: 4810 });
            });
            expect([1, 2, 48, 49, 50].map(list.mountedAtDispatch)).toEqual([true, true, true, true, true]);
            list.scroll(4810);
            await flushFrames();
            const { commits, jump } = holdProjections(list);
            jump(4900);
            expect(list.writes).toEqual([4810, 4900]);
            expect(commits).toHaveLength(0);
        } finally {
            list.unmount();
        }
    });

    it("commits both bodies before moving a shared Android header in either direction", async () => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        const { jump, commits } = holdProjections(list);
        try {
            const live = list.translation(0);
            expect(live.outputRange).toEqual([0, 4900]);
            for (const y of [4810, 0, 4950, 0]) {
                const source = list.writes.at(-1) ?? 0;
                const issued = list.writes;
                jump(y);
                expect(list.writes).toEqual(issued);
                expect(list.translation(0)).toBe(live);
                if (source) list.scroll(source);
                act(commits.shift()!);
                expect(list.writes).toEqual([...issued, y]);
                expect(list.atDispatch(0)).toBe(live);
                for (const i of [1, 2, 49, 50]) expect(list.mountedAtDispatch(i)).toBe(true);
                list.scroll(y);
                await flushFrames();
                expect(list.context().state.scrollingTo).toBeUndefined();
                expect(list.translation(0)).toBe(live);
            }
            expect(list.headers).toEqual([0]);
            expect(list.nativeWrites()).toEqual([]);
        } finally {
            list.unmount();
        }
    });

    it("keeps a replacement under the same header live across a delayed echo", async () => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        const { jump, commits } = holdProjections(list);
        try {
            jump(10000);
            act(commits.shift()!);
            expect(list.atDispatch(80).outputRange).toEqual([10000, 10000]);
            jump(11000);
            jump(12000);
            list.scroll(10000);
            act(commits.shift()!);
            expect(list.writes).toEqual([10000]);
            act(commits.shift()!);
            expect(list.writes).toEqual([10000, 12000]);
            expect(list.atDispatch(80).outputRange).toEqual([8400, 15300]);
            expect(list.mountedAtDispatch(97)).toBe(true);
            expect(list.mountedAtDispatch(117)).toBe(true);
            list.scroll(12000);
            await flushFrames();
            expect(list.headers).toEqual([0, 80]);
            expect(list.context().state.scrollingTo).toBeUndefined();
        } finally {
            list.unmount();
        }
    });

    it.each([4810, 10000])("bounds an omitted driver read and ignores its late callback at %i", async (y) => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        const { jump, commits } = holdProjections(list);
        try {
            jump(y);
            expect(list.writes).toEqual([]);
            await act(async () => {
                await new Promise((resolve) => setTimeout(resolve, 550));
            });
            expect(list.writes).toEqual([y]);
            list.scroll(y);
            act(commits.shift()!);
            await flushFrames();
            expect(list.writes).toEqual([y]);
            expect(list.context().state.scrollingTo).toBeUndefined();
        } finally {
            list.unmount();
        }
    });

    it("keeps a shared header live and clamps separate projections at push-off", async () => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        const jump = (offset: number) =>
            act(() => {
                void list.ref.current!.scrollToOffset({ animated: false, offset });
            });
        try {
            jump(4950);
            expect(list.translation(0).outputRange).toEqual([0, 4900]);
            list.scroll(4950);
            await flushFrames();
            jump(10000);
            expect(list.atDispatch(0)?.outputRange).toEqual([4900, 4900]);
            expect(list.atDispatch(80)?.outputRange).toEqual([10000, 10000]);
            list.scroll(10000);
            await flushFrames();
            jump(4950);
            expect(list.atDispatch(0)?.outputRange).toEqual([4900, 4900]);
            expect(list.atDispatch(80)?.outputRange).toEqual([10000, 10000]);
            list.beginDrag(10000);
            expect(list.translation(80).outputRange).toEqual([8400, 15300]);
        } finally {
            list.unmount();
        }
    });

    it("does not prime silent, canceled or superseded Android jumps, or write during a gesture", async () => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        const jump = (offset: number) =>
            act(() => {
                void list.ref.current!.scrollToOffset({ animated: false, offset });
            });
        try {
            act(() => {
                void list.ref.current!.scrollToOffset({ animated: false, offset: 10000 });
                list.ref.current!.cancelScroll();
            });
            expect(list.writes).toEqual([]);
            jump(10000);
            expect(list.jsSettled()).toEqual([]);
            act(() => list.ref.current!.cancelScroll());
            expect(list.jsSettled()).toEqual([]);
            expect(list.context().state.scroll).toBe(0);
            expect(list.translation(0).outputRange).toEqual([0, 4900]);
            jump(10000);
            jump(16000);
            expect(list.atDispatch(0)?.outputRange).toEqual([0, 0]);
            expect(list.atDispatch(150)?.outputRange).toEqual([16000, 16000]);
            expect(list.jsSettled()).toEqual([]);
            list.scroll(15999.8);
            expect(list.jsSettled()).toEqual([15999.8]);
            await flushFrames();
            jump(10000);
            await waitForSettle();
            expect(list.context().state.scrollingTo).toBeUndefined();
            expect(list.jsSettled()).toEqual([15999.8]);
            expect(list.translation(80).outputRange).toEqual([8400, 15300]);
            list.beginDrag(15999.8);
            list.scroll(15950, 15900);
            expect(list.jsSettled()).toEqual([15999.8]);
            list.endDrag(15900);
            await waitForSettle();
            expect(list.jsSettled()).toEqual([15999.8, 15900]);
            act(() => {
                void list.ref.current!.scrollToOffset({ animated: true, offset: 16000 });
            });
            list.scroll(15950, 16000);
            expect(list.jsSettled()).toEqual([15999.8, 15900]);
            await waitForSettle();
            expect(list.jsSettled()).toEqual([15999.8, 15900, 16000]);
            expect(list.addListener).not.toHaveBeenCalled();
            expect(list.nativeWrites()).toEqual([]);
        } finally {
            list.unmount();
        }
    });

    it("notifies once for the measured initial viewport after an estimated layout", async () => {
        Platform.OS = "android";
        const list = await mountStickyList({ showImmediately: true, sparse: true });
        try {
            expect(list.context().state.scrollLength).toBe(300);
            expect(list.headers).toEqual([0]);
        } finally {
            list.unmount();
        }
    });

    it("does not publish a projected header removed before commit", async () => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        try {
            act(() => {
                void list.ref.current!.scrollToOffset({ animated: false, offset: 10000 });
                list.rerender(undefined);
            });
            expect(list.writes).toEqual([10000]);
            list.scroll(10000);
            await flushFrames();
            expect(list.headers).toEqual([0]);
            expect(list.ref.current!.getState().activeStickyIndex).toBe(-1);
        } finally {
            list.unmount();
        }
    });

    it("publishes only committed sticky changes across cancellation, replacement and drag", async () => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        const jump = (offset: number) => list.ref.current!.scrollToOffset({ animated: false, offset });
        try {
            expect(list.headers).toEqual([0]);
            act(() => {
                void jump(10000);
                list.ref.current!.cancelScroll();
            });
            expect(list.headers).toEqual([0]);
            act(() => {
                void jump(10000);
                void jump(16000);
                expect(list.ref.current!.getState().activeStickyIndex).toBe(0);
                expect(list.headers).toEqual([0]);
            });
            expect(list.writes).toEqual([16000]);
            expect(list.ref.current!.getState().activeStickyIndex).toBe(150);
            expect(list.headers).toEqual([0, 150]);
            list.scroll(16000);
            await flushFrames();
            list.beginDrag(16000);
            list.scroll(10000, 9999, 0);
            list.endDrag(0);
            expect(list.headers).toEqual([0, 150, 80, 0]);
        } finally {
            list.unmount();
        }
    });

    it.each([{ count: 2 }, { count: 3 }, { count: 3, replaceUnsent: true }, { count: 5 }, { count: 27 }])(
        "keeps the latest issued jump through delayed and omitted echoes %o",
        async ({ count, replaceUnsent }) => {
            Platform.OS = "android";
            const list = await mountStickyList({ manualEcho: true, sparse: true });
            const { state } = list.context();
            const pending: Promise<void>[] = [];
            const offsets = [10000, 16000, ...Array.from({ length: count - 2 }, (_, i) => (i % 2 ? 16000 : 6000))];
            try {
                for (const offset of offsets) {
                    act(() => {
                        if (replaceUnsent && offset === 6000)
                            pending.push(list.ref.current!.scrollToOffset({ animated: false, offset: 2000 }));
                        pending.push(list.ref.current!.scrollToOffset({ animated: false, offset }));
                    });
                    expect(state.containerItemKeys.size).toBeLessThan(30);
                }
                const expected = [0, 80, 150, ...offsets.slice(2).map((y) => (y === 6000 ? 50 : 150))];
                expect(list.writes).toEqual(offsets);
                expect(list.headers).toEqual(expected);
                const last = offsets.at(-1)!;
                const earlier = count === 27 ? [10000, 16000] : offsets.slice(0, -1);
                for (const y of earlier) {
                    list.scroll(y);
                    expect(list.observations.at(-1)).toBe(y);
                    expect(list.ref.current!.getState().activeStickyIndex).toBe(expected.at(-1));
                    expect([state.scroll, state.scrollPending]).toEqual([last, last]);
                    expect(state.scrollingTo).toBeDefined();
                    for (const key of count === 2
                        ? ["150", "156", "157", "158", "159"]
                        : ["50", "56", "57", "58", "59"])
                        expect(state.containerItemKeys.has(key)).toBe(true);
                    if (count === 3) {
                        expect(state.containerItemKeys.has("150")).toBe(true);
                        if (!replaceUnsent) expect(state.containerItemKeys.has("0")).toBe(true);
                    }
                }
                list.scroll(last);
                await flushFrames();
                await Promise.all(pending);
                expect(state.scrollingTo).toBeUndefined();
                expect(list.headers).toEqual(expected);
                expect(list.writes).toEqual(offsets);
            } finally {
                list.unmount();
            }
        },
    );

    it.each([true, false])("settles the last JS target after only a superseded echo (sticky: %s)", async (sticky) => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true, sticky });
        const { state } = list.context();
        try {
            let first!: Promise<void>;
            let last!: Promise<void>;
            act(() => {
                first = list.ref.current!.scrollToOffset({ animated: false, offset: 10000 });
            });
            act(() => {
                last = list.ref.current!.scrollToOffset({ animated: false, offset: 11000 });
            });
            list.scroll(10000);
            await act(async () => {
                await Promise.all([first, last]);
            });
            expect(list.writes).toEqual([10000, 11000]);
            expect([state.scroll, state.scrollPending]).toEqual([11000, 11000]);
            expect(state.lastNativeScroll).toBe(10000);
            expect(state.scrollingTo).toBeUndefined();
            expect(list.headers).toEqual(sticky ? [0, 80] : []);
        } finally {
            list.unmount();
        }
    });

    it.each(["ios", "android"] as const)(
        "promotes an already mounted row to sticky before dispatch on %s",
        async (os) => {
            Platform.OS = os;
            const list = await mountStickyList({ manualEcho: true, sparse: true });
            try {
                list.scroll(9340);
                expect(list.mounted(90)).toBe(true);
                act(() => {
                    void list.ref.current!.scrollToOffset({ animated: false, offset: 10000 });
                    list.rerender([0, 50, 80, 90, 150]);
                });
                expect(list.writes).toEqual([10000]);
                expect(list.headers.at(-1)).toBe(90);
                expect(list.atDispatch(90)?.outputRange).toEqual([10000, 10000]);
                list.scroll(10000);
                await flushFrames();
                expect(list.translation(90)?.outputRange).toEqual([9340, 15240]);
                expect(list.translation(80)?.outputRange).toEqual([8400, 9300]);
            } finally {
                list.unmount();
            }
        },
    );

    it.each(["ios", "android"] as const)(
        "updates a retained header's push limit after a balanced reorder on %s",
        async (os) => {
            const list = await mountList(os, {
                data: ["a", "b", "c", "d"],
                drawDistance: 400,
                estimatedItemSize: 100,
                estimatedListSize: { height: 150, width: 250 },
                getFixedItemSize: (item) => (item === "b" ? 150 : item === "d" ? 50 : 100),
                maintainVisibleContentPosition: false,
                recycleItems: true,
                renderItem: ({ item }) => <Text>{item}</Text>,
                showImmediately: false,
                stickyHeaderIndices: [0, 2],
            });
            const range = (item: string) => translations({ toJSON: list.tree }).get(item)?.outputRange;
            try {
                list.mount();
                list.layout(150);
                list.extent(400);
                list.tick();
                list.emitScroll(125);
                expect(range("a")).toEqual([0, 150]);
                const before = stickyFrames(list, 125);
                list.rerender({ data: ["a", "d", "c", "b"] });
                expect(list.state().totalSize).toBe(400);
                expect(range("c")?.[0]).toBe(150);
                expect(range("a")).toEqual([0, 50]);
                const after = stickyFrames(list, 125);
                for (const [key, expected] of [
                    ["a", -75],
                    ["c", 25],
                ] as const) {
                    const { top, translation } = after(key);
                    expect(top + before(key).translation - 125).toBe(expected);
                    expect(top + translation - 125).toBe(expected);
                }
                // The replacement curve must keep tracking subsequent motion, including reversal.
                const reverse = stickyFrames(list, 25);
                expect(reverse("a").top + reverse("a").translation - 25).toBe(0);
                expect(reverse("c").top + reverse("c").translation - 25).toBe(125);
                list.rerender({ data: ["a", "b", "c", "d"] });
                const restored = stickyFrames(list, 125);
                expect(restored("a").top + restored("a").translation).toBe(125);
                expect(restored("c").top + restored("c").translation).toBe(250);
                expect(list.scrollWrites).toEqual([]);
            } finally {
                list.unmount();
            }
        },
    );

    it.each(["ios", "android"] as const)("pins the first enabled header at the observed offset on %s", async (os) => {
        Platform.OS = os;
        const list = await mountStickyList({ sparse: true, sticky: false });
        try {
            list.scroll(950);
            expect(list.mounted(9)).toBe(true);
            const first: number[] = [];
            list.rerender([9, 11], () => first.push(list.translation(9)?.initialValue));
            expect(first).toEqual([950]);
            expect(list.headers.at(-1)).toBe(9);
            expect(list.translation(9).outputRange).toEqual([900, 1000]);
            expect(list.translation(9).initialValue).toBe(950);
            const value = list.translation(9).value as { getValue(): number };
            expect(value.getValue()).toBe(950);
            let sticky = true;
            list.rerender([], () => {
                sticky = !!list.translation(9);
            });
            expect(sticky).toBe(false);
            expect(list.writes).toEqual([]);
        } finally {
            list.unmount();
        }
    });

    it("updates header bindings without waiting for another scroll", async () => {
        Platform.OS = "ios";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        try {
            list.scroll(9440);
            expect(list.headers.at(-1)).toBe(80);
            list.rerender([0, 50, 80, 90, 150]);
            expect(list.headers.at(-1)).toBe(90);
            expect(list.translation(90)?.outputRange).toEqual([9340, 15240]);
            expect(list.translation(80)?.outputRange).toEqual([8400, 9300]);
            list.rerender([0, 50, 80, 150]);
            expect(list.headers.slice(-3)).toEqual([80, 90, 80]);
            expect(list.mounted(90)).toBe(true);
            expect(list.translation(90)).toBeUndefined();
            expect(list.translation(80)?.outputRange).toEqual([8400, 15300]);
            expect(list.writes).toEqual([]);
        } finally {
            list.unmount();
        }
    });

    it("keeps the header on its configured index when mounted keys swap", async () => {
        Platform.OS = "ios";
        const list = await mountStickyList({ manualEcho: true, sparse: true, uniform: true });
        try {
            list.scroll(8050);
            expect(list.translation(80)?.outputRange).toEqual([8000, 14900]);
            list.swapRows(80, 81);
            expect(list.mounted(80)).toBe(true);
            expect(list.translation(80)).toBeUndefined();
            expect(list.translation(81)?.outputRange).toEqual([8000, 14900]);
        } finally {
            list.unmount();
        }
    });

    it("publishes the current winning sticky item when headers change before dispatch", async () => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        try {
            act(() => {
                void list.ref.current!.scrollToOffset({ animated: false, offset: 10000 });
                list.rerender([0, 50, 80, 90, 150]);
            });
            expect(list.writes).toEqual([10000]);
            expect(list.headers).toEqual([0, 90]);
            expect(list.ref.current!.getState().activeStickyIndex).toBe(90);
            expect(list.atDispatch(90)?.outputRange).toEqual([10000, 10000]);
            list.scroll(10000);
            await flushFrames();
            expect(list.headers).toEqual([0, 90]);
        } finally {
            list.unmount();
        }
    });

    it.each(["outside", "screen reader", "resize", "inset"])(
        "accepts %s movement during a replacement",
        async (mode) => {
            Platform.OS = "android";
            const list = await mountStickyList({ manualEcho: true, sparse: true });
            const { state } = list.context();
            try {
                list.scroll(1);
                for (const offset of [10000, 16000, 6000])
                    act(() => {
                        void list.ref.current!.scrollToOffset({ animated: false, offset });
                    });
                if (mode === "screen reader") spyOn(screenReader, "isScreenReaderEnabled").mockReturnValue(true);
                const y = mode === "outside" ? 3000 : 12000;
                if (mode === "inset") list.resizeScroll(y, 20340, 40);
                else if (mode === "resize") list.resizeScroll(y, 17500);
                else list.scroll(y);
                expect(state.scroll).toBe(y);
                expect(list.observations.at(-1)).toBe(y);
            } finally {
                list.unmount();
            }
        },
    );

    it.each(["cancel", "drag", "clamp"])("accepts the physical offset on %s during a chain", async (mode) => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        const { state } = list.context();
        try {
            for (const offset of [10000, 16000, 11000])
                act(() => {
                    void list.ref.current!.scrollToOffset({ animated: false, offset });
                });
            if (mode === "clamp") {
                list.resizeScroll(10000, 10300);
            } else {
                list.scroll(10000);
                expect(state.scroll).toBe(11000);
                if (mode === "cancel") act(() => list.ref.current!.cancelScroll());
                else list.beginDrag(10000);
            }
            expect([state.scroll, state.scrollPending]).toEqual([10000, 10000]);
            if (mode === "drag") {
                list.scroll(6000);
                list.endDrag(6000);
                expect(state.scroll).toBe(6000);
                expect(list.headers.at(-1)).toBe(50);
            }
        } finally {
            list.unmount();
        }
    });

    it.each(["before", "after"] as const)(
        "keeps both windows when an old echo arrives %s the replacement commit",
        async (when) => {
            Platform.OS = "android";
            const list = await mountStickyList({ manualEcho: true, sparse: true });
            const { state } = list.context();
            const jump = (offset: number) => list.ref.current!.scrollToOffset({ animated: false, offset });
            const settled: number[] = [];
            try {
                act(() => {
                    void jump(10000).then(() => settled.push(10000));
                });
                expect(list.commands).toEqual([[10000, false]]);
                expect(list.headers).toEqual([0, 80]);
                act(() => {
                    void jump(16000).then(() => settled.push(16000));
                    if (when === "before") list.scroll(10000);
                });
                expect(list.commands).toEqual([
                    [10000, false],
                    [16000, false],
                ]);
                if (when === "after") list.scroll(10000);
                await flushFrames();
                expect(settled).toEqual([10000]);
                for (const index of [80, 96, 97, 98, 99, 150, 156, 157, 158, 159]) {
                    expect(state.containerItemKeys.has(String(index))).toBe(true);
                }
                expect(list.translation(80).outputRange).toEqual([10000, 10000]);
                expect(list.translation(150).outputRange).toEqual([16000, 16000]);
                expect(state.containerItemKeys.size).toBeLessThan(26);
                list.scroll(16000);
                await flushFrames();
                expect(list.writes).toEqual([10000, 16000]);
                expect(settled).toEqual([10000, 16000]);
                expect(list.headers).toEqual([0, 80, 150]);
                expect(state.scrollingTo).toBeUndefined();
                expect(state.scroll).toBe(16000);
            } finally {
                list.unmount();
            }
        },
    );

    it.each([100, 10100])("animates to %i from the real source when replacing an unsent jump", async (offset) => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        const { state } = list.context();
        const settled: number[] = [];
        const clock = installFakeClock();
        try {
            act(() => {
                void list.ref
                    .current!.scrollToOffset({ animated: false, offset: 10000 })
                    .then(() => settled.push(10000));
                expect(list.writes).toEqual([]);
                void list.ref.current!.scrollToOffset({ animated: true, offset }).then(() => settled.push(offset));
            });
            expect(list.writes).toEqual([]);
            expect([state.scroll, state.scrollPending, state.startNoBuffer]).toEqual([0, 0, 0]);
            expect(state.containerItemKeys.has("0")).toBe(true);
            let previous = 0;
            for (let frame = 0; frame < 60 && previous !== offset; frame++) {
                const count = list.commands.length;
                await act(async () => clock.tick());
                if (list.commands.length === count) continue;
                const [y, animated] = list.commands[count];
                expect(animated).toBe(false);
                expect(y).toBeGreaterThan(previous);
                expect(y - previous).toBeLessThanOrEqual(900);
                expect(list.mountedAtDispatch(state.startNoBuffer!)).toBe(true);
                if (!previous) expect(settled).toEqual([10000]);
                list.scroll(y);
                previous = y;
            }
            expect(previous).toBe(offset);
            expect(list.writes.filter((y) => y === offset)).toHaveLength(1);
            await act(async () => clock.advance(64));
            expect(settled).toEqual([10000, offset]);
            expect(list.indicatorStarts).toEqual([]);
            expect(list.fadingEdgeLength).toBeUndefined();
            expect(list.headers).toEqual(offset === 100 ? [0] : [0, 50, 80]);
            expect(list.observations).toEqual(list.writes);
            expect(list.momentum).toEqual([
                ["begin", list.writes[0]],
                ["end", offset],
            ]);
            expect(state.scroll).toBe(offset);
        } finally {
            clock.restore();
            list.unmount();
        }
    });

    it.each(["index", "offset"])("retries a projected iOS %s jump once if native never moved", async (kind) => {
        Platform.OS = "ios";
        const list = await mountStickyList({ manualEcho: true, sparse: true, sticky: false, uniform: true });
        const { state } = list.context();
        try {
            list.scroll(500);
            let pending!: Promise<void>;
            act(() => {
                const ref = list.ref.current!;
                pending =
                    kind === "index"
                        ? ref.scrollToIndex({ animated: false, index: 100 })
                        : ref.scrollToOffset({ animated: false, offset: 10000 });
            });
            expect(list.writes).toEqual([10000]);
            expect(state.scroll).toBe(10000);
            expect(state.lastNativeScroll).toBe(500);
            act(() => {
                state.scheduledWork.flush(WorkKey.checkFinishedScrollFallback);
            });
            expect(list.writes).toEqual([10000, 10000]);
            expect(state.scrollingTo).toBeDefined();
            list.scroll(10000);
            await flushFrames();
            await pending;
            expect(state.scrollingTo).toBeUndefined();
            expect(list.writes).toEqual([10000, 10000]);
        } finally {
            list.unmount();
        }
    });

    it("arms the silent fallback only after sending and cancels an uncommitted replacement", async () => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        const { state } = list.context();
        const jump = (offset: number) => list.ref.current!.scrollToOffset({ animated: false, offset });
        try {
            act(() => {
                void jump(10000);
            });
            act(() => {
                void jump(16000);
                list.scroll(10000);
                list.ref.current!.cancelScroll();
            });
            expect(list.writes).toEqual([10000]);
            expect(list.headers).toEqual([0, 80]);
            expect(state.scroll).toBe(10000);
            let pending!: Promise<void>;
            act(() => {
                pending = jump(16000);
                expect(state.scheduledWork.has(WorkKey.checkFinishedScrollFallback)).toBe(false);
            });
            expect(list.writes).toEqual([10000, 16000]);
            expect(state.scheduledWork.has(WorkKey.checkFinishedScrollFallback)).toBe(true);
            await act(async () => {
                await pending;
            });
            expect(state.scroll).toBe(16000);
            expect(list.headers).toEqual([0, 80, 150]);
            expect(state.scrollingTo).toBeUndefined();
        } finally {
            list.unmount();
        }
    });

    it.each([false, true])("animates from the issued offset with another jump pending: %s", async (pending) => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        try {
            act(() => {
                void list.ref.current!.scrollToOffset({ animated: false, offset: 10000 });
            });
            act(() => {
                if (pending) void list.ref.current!.scrollToOffset({ animated: false, offset: 16000 });
                void list.ref.current!.scrollToOffset({ animated: true, offset: 10100 });
            });
            await flushFrames();
            expect(list.writes[0]).toBe(10000);
            list.scroll(10000);
            await flushFrames();
            const frames = list.writes.slice(1);
            expect(frames.length).toBeGreaterThan(1);
            expect(frames.every((y, i) => y > (frames[i - 1] ?? 10000) && y <= 10100)).toBe(true);
            expect(frames.at(-1)).toBe(10100);
            list.scroll(...frames);
            await flushFrames();
            expect(list.headers).toEqual([0, 80]);
            expect(list.context().state.scrollingTo).toBeUndefined();
        } finally {
            list.unmount();
        }
    });

    it.each([
        { fallback: false, offsets: [500.19], order: "during read" },
        { fallback: false, offsets: [500.19], order: "before" },
        { fallback: false, offsets: [500.19], order: "after" },
        { fallback: false, offsets: [500.19, 500.75], order: "after" },
        { fallback: false, offsets: [500.19, 330], order: "after" },
        { fallback: true, offsets: [500.19], order: "after" },
        { fallback: true, offsets: [500.19, 330], order: "after" },
    ])(
        "keeps the sticky landing when an Android step echoes ($order, offsets $offsets, fallback $fallback)",
        async ({ order, offsets, fallback }) => {
            Platform.OS = "android";
            if (fallback) delete proto.__onAnimatedValueUpdateReceived;
            const list = await mountStickyList({ manualEcho: true, sparse: true });
            const clock = installFakeClock();
            try {
                const ref = list.ref.current!;
                act(() => {
                    void ref.scrollToIndex({ animated: true, index: 20 });
                });
                for (let i = 0; i < 10 && list.writes.length < 2; i++) await act(async () => clock.tick());
                const [first, second] = list.writes;
                expect(second).toBeGreaterThan(first);
                list.scroll(first);
                const live = list.translation(0);
                const echo = second + 0.02;
                const held = order === "during read" ? holdProjections(list) : undefined;
                act(() => {
                    void ref.scrollToOffset({ animated: false, offset: 500 });
                });
                if (held) {
                    expect(list.writes).toEqual([first, second]);
                    list.scroll(echo);
                    expect(list.jsSettled()).toEqual([]);
                    act(held.commits.shift()!);
                }
                expect(list.writes).toEqual([first, second, 500]);
                expect(list.atDispatch(0)).toBe(live);

                const receipts = order === "after" ? [...offsets, echo] : [echo, ...offsets];
                act(() => list.scroll(...(held ? offsets : receipts)));
                expect(list.observations).toEqual([first, ...receipts]);
                const accepted = offsets.at(-1)!;
                const { state } = list.context();
                expect(state.scroll).toBe(accepted);
                if (!fallback) {
                    // A custom scroller may repeat the rejected event during cancellation.
                    state.refScroller.current!.getCurrentScrollOffset = () => receipts.at(-1)!;
                    expect(list.jsSettled()).toEqual([offsets[0]]);
                }
                expect(list.nativeWrites()).toEqual([]);
                await act(async () => clock.advance(240));
                expect(state.scrollingTo).toBeUndefined();
                expect([state.scroll, state.scrollPending]).toEqual([accepted, accepted]);
                expect(list.settled().at(-1)).toBe(accepted);
                expect(list.nativeWrites()).toEqual(fallback ? [accepted] : []);
                expect(list.writes).toEqual([first, second, 500]);
            } finally {
                clock.restore();
                list.unmount();
            }
        },
    );

    it.each(["cancel", "replace", "drag"])("ends Android momentum on %s at the last observed point", async (action) => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        const clock = installFakeClock();
        try {
            let promise!: Promise<void>;
            act(() => {
                promise = list.ref.current!.scrollToOffset({ animated: true, offset: 10000 });
            });
            await act(async () => clock.advance(64));
            expect(list.momentum).toEqual([]);
            const [first, second] = list.writes;
            expect(second).toBeGreaterThan(first);
            list.scroll(first, second);
            expect(list.momentum).toEqual([["begin", first]]);
            act(() => {
                if (action === "cancel") list.ref.current!.cancelScroll();
                if (action === "replace") void list.ref.current!.scrollToOffset({ animated: false, offset: 0 });
            });
            if (action === "drag") list.beginDrag(second);
            await promise;
            expect(list.momentum).toEqual([
                ["begin", first],
                ["end", second],
            ]);
            const count = list.writes.length;
            await act(async () => clock.advance(1000));
            expect(list.writes).toHaveLength(count);
            expect(list.momentum).toHaveLength(2);
        } finally {
            clock.restore();
            list.unmount();
        }
    });

    it("stops a paced Android animation on teardown", async () => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        let request!: Promise<void>;
        act(() => {
            request = list.ref.current!.scrollToOffset({ animated: true, offset: 10100 });
        });
        await flushFrames();
        const writes = list.writes;
        list.scroll(writes[0]);
        list.unmount();
        await request;
        expect(list.momentum).toEqual([["begin", writes[0]]]);
        await flushFrames();
        expect(writes[0]).toBeGreaterThan(0);
        expect(writes.at(-1)).toBeLessThan(10100);
        expect(list.writes).toEqual(writes);
    });

    it("settles an unsent jump on teardown without writing to the detached scroller", async () => {
        Platform.OS = "android";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        let pending!: Promise<void>;
        act(() => {
            pending = list.ref.current!.scrollToOffset({ animated: false, offset: 10000 });
            list.unmount();
        });
        await pending;
        expect(list.writes).toEqual([]);
        expect(list.headers).toEqual([0]);
    });

    it.each([false, true])("commits both iOS windows before an instant jump (sticky %p)", async (sticky) => {
        Platform.OS = "ios";
        const list = await mountStickyList({ manualEcho: true, sparse: true, sticky, uniform: !sticky });
        try {
            act(() => {
                void list.ref.current!.scrollToOffset({ animated: false, offset: 10000 });
            });
            await flushFrames();
            expect(list.writes).toEqual([10000]);
            const destination = sticky ? [80, 96, 97, 98, 99] : [100, 101, 102];
            for (const index of [0, 1, 2, ...destination]) expect(list.mountedAtDispatch(index)).toBe(true);
            if (!sticky) expect(list.mountedAtDispatch(104)).toBe(false);
            list.scroll(10000);
            if (!sticky) {
                list.scroll(10000);
                expect(list.mounted(104)).toBe(false);
            }
            await flushFrames();
            expect(list.context().state.scrollingTo).toBeUndefined();
            if (!sticky) expect(list.mounted(104)).toBe(true);
        } finally {
            list.unmount();
        }
    });

    it.each([100, 10100])("drops an uncommitted iOS jump when an animation replaces it at %i", async (offset) => {
        Platform.OS = "ios";
        const list = await mountStickyList({ manualEcho: true, sparse: true });
        const settled: number[] = [];
        try {
            act(() => {
                void list.ref
                    .current!.scrollToOffset({ animated: false, offset: 10000 })
                    .then(() => settled.push(10000));
                void list.ref.current!.scrollToOffset({ animated: true, offset }).then(() => settled.push(offset));
            });
            await flushFrames();
            expect(list.commands).toEqual(
                offset === 100
                    ? [[offset, true]]
                    : [
                          [9200, false],
                          [offset, true],
                      ],
            );
            expect(list.headers).toEqual([0]);
            expect(settled).toEqual([10000]);
            expect(list.mounted(1)).toBe(true);
            list.scroll(offset);
            await flushFrames();
            expect(settled).toEqual([10000, offset]);
            expect(list.headers).toEqual(offset === 100 ? [0] : [0, 80]);
        } finally {
            list.unmount();
        }
    });

    it("binds a recycled sticky header to the instant destination before the native echo", async () => {
        const list = await mountStickyList({ sparse: true });
        const ctx = list.context();
        try {
            for (const offset of [10000, 16000, 10000]) {
                act(() => {
                    void list.ref.current!.scrollToOffset({ animated: false, offset });
                });
                await flushFrames();
            }
            await waitForSettle();
            expect(ctx.state.containerItemKeys.has("0")).toBe(false);
            expect(list.jsSettled().at(-1)).toBe(10000);
            act(() => {
                void list.ref.current!.scrollToOffset({ animated: false, offset: 0 });
            });
            expect(ctx.state.containerItemKeys.has("0")).toBe(true);
            expect(list.translation(0).outputRange).toEqual([0, 0]);
            expect(list.nativeWrites()).toEqual([]);
            await flushFrames();
            expect(list.jsSettled().at(-1)).toBe(0);
            expect(list.translation(0).outputRange).toEqual([0, 4900]);
        } finally {
            list.unmount();
        }
    });

    it("copies the target after a programmatic scrollToIndex", async () => {
        const list = await mountStickyList();
        try {
            act(() => {
                void list.ref.current!.scrollToIndex({ animated: true, index: 10 });
            });
            await flushFrames();
            await waitForSettle();
            expect(list.writes).toEqual([500]);
            expect(list.settled().at(-1)).toBe(500);
        } finally {
            list.unmount();
        }
    });

    it("reads the x offset for horizontal lists", async () => {
        const list = await mountStickyList({ horizontal: true });
        try {
            expect(list.attach.mock.calls.at(-1)?.[2]).toEqual([
                { nativeEvent: { contentOffset: { x: list.context().animatedScrollY } } },
            ]);
            list.beginDrag(0);
            list.scroll(90, 260);
            list.endDrag(260);
            await waitForSettle();
            expect(list.settled()).toEqual([260]);
        } finally {
            list.unmount();
        }
    });

    it("initializes each horizontal binding from x without writing during a drag", async () => {
        const list = await mountStickyList({ horizontal: true, sticky: false });
        try {
            list.scroll(260);
            list.rerender([0]);
            expect(list.attachedOffset()).toBe(260);
            list.rerender(undefined);
            list.beginDrag(260);
            list.scroll(380);
            list.rerender([0]);
            expect(list.attachedOffset()).toBe(380);
            expect(list.nativeWrites()).toEqual([]);
        } finally {
            list.unmount();
        }
    });

    it("never applies an offset recorded before sticky headers were removed", async () => {
        const list = await mountStickyList();
        try {
            list.beginDrag(0);
            list.scroll(100);
            list.rerender(undefined);
            await flushFrames();
            // Without sticky headers the native value is no longer driven.
            list.scroll(900);
            list.endDrag(900);
            list.rerender([0]);
            await flushFrames();
            expect(list.attachedOffset()).toBe(900);
            expect(list.nativeWrites()).toEqual([]);
            // A settle with no scroll since rebinding must not move native back to 100.
            list.beginDrag(900);
            list.endDrag(900);
            await waitForSettle();
            expect(list.attachedOffset()).toBe(900);
            expect(list.settled()).toEqual([]);
        } finally {
            list.unmount();
        }
    });

    it("writes nothing after unmounting mid-scroll", async () => {
        const list = await mountStickyList();
        const ctx = list.context();
        list.beginDrag(0);
        list.scroll(80, 240);
        list.unmount();
        ctx.state.isDragging = false;
        act(() => {
            // A late gesture end after unmount must not touch the detached value.
            const { syncScrollActive } = require("../../src/core/cancelImperativeScroll");
            syncScrollActive(ctx);
        });
        await waitForSettle();
        expect(list.settled()).toEqual([]);
        expect(list.addListener).not.toHaveBeenCalled();
    });

    it("leaves non-sticky lists alone", async () => {
        const list = await mountStickyList({ sticky: false });
        try {
            list.beginDrag(0);
            list.scroll(100, 300);
            list.endDrag(300);
            await waitForSettle();
            expect(list.settled()).toEqual([]);
            expect(list.stickySettles()).toBe(0);
            expect(list.attach).not.toHaveBeenCalled();
        } finally {
            list.unmount();
        }
    });
    it("does not settle at a fling release that continues into momentum", async () => {
        const list = await mountStickyList();
        try {
            list.beginDrag(0);
            list.scroll(60, 180);
            // Native emits onScrollEndDrag before onMomentumScrollBegin, so isScrollActive
            // is briefly false at every fling release. A copy here lands while momentum is
            // already moving the native value.
            list.endDrag(180);
            list.beginMomentum(180);
            list.scroll(320, 410, 437);
            await waitForSettle();
            expect(list.settled()).toEqual([]);
            expect(list.stickySettles()).toBe(0);
            list.endMomentum(437);
            await waitForSettle();
            expect(list.settled()).toEqual([437]);
            expect(list.stickySettles()).toBe(1);
        } finally {
            list.unmount();
        }
    });

    it("copies the settled offset into JS without writing the native node", async () => {
        const list = await mountStickyList();
        try {
            list.beginDrag(0);
            list.scroll(40, 200);
            list.endDrag(200);
            await waitForSettle();
            // The event binding already drives native. A native write is queued until after
            // the next mount, so it can overwrite a newer offset (an MVCP adjust or a new
            // gesture) and leave the header misplaced until the next scroll event.
            expect(list.nativeWrites()).toEqual([]);
            expect(list.jsSettled()).toEqual([200]);
            expect(list.stickySettles()).toBe(1);
        } finally {
            list.unmount();
        }
    });
});
