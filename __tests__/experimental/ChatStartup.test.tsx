import * as React from "react";
import { Animated, Platform, View } from "react-native";

import { createDataSource, LegendList } from "@/experimental/react-native";
import type { Handle } from "@/experimental/useViewport";
import type { SynchronousScrollControllerProps } from "@/types.base";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { synchronousScroll } from "../../packages/synchronous-scroll/src/index.native";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

// The native Animated mock has no interpolate. Pinned headers only need a value object here.
const animated = Animated.Value.prototype;
const originalCurve = Object.getOwnPropertyDescriptor(animated, "interpolate");
beforeAll(() => {
    Object.defineProperty(animated, "interpolate", { configurable: true, value: () => new Animated.Value(0) });
});
afterAll(() => {
    if (originalCurve) Object.defineProperty(animated, "interpolate", originalCurve);
    else Reflect.deleteProperty(animated, "interpolate");
});

// A synthetic chat with the props of the measured app chat open: 112 rows, fixed-size sticky date pills,
// measured message rows of mixed heights, opened at the last row with
// viewPosition 1. The app widens drawDistance from 50 to 350 in onLoad.
type Row = { id: string; pill: boolean; height: number };
const HEIGHTS = [66, 94, 203, 73, 66, 36];
const rows: Row[] = Array.from({ length: 112 }, (_, i) => {
    const pill = i % 14 === 4;
    return { height: pill ? 36 : HEIGHTS[i % HEIGHTS.length], id: `m${i}`, pill };
});
const last = rows.length - 1;
const sticky = rows.flatMap((row, i) => (row.pill ? [i] : []));
const fixedSize = (row: Row) => (row.pill ? row.height : undefined);
const itemType = (row: Row) => (row.pill ? "pill" : "message");
const keyOf = (row: Row) => row.id;
const chatSource = () =>
    createDataSource({
        getIndex: (key) => Number(key.slice(1)),
        getItem: (index) => rows[index],
        getKey: (index) => keyOf(rows[index]),
        getLength: () => rows.length,
    });
const padding = { paddingBottom: 16 };
const VIEWPORT = 610;
const WIDTH = 402;
const INITIAL_DRAW = 50;
const LOADED_DRAW = 350;

const indexIn = (node: any, depth = 0): number | undefined => {
    if (!node || depth > 6) return;
    if (Array.isArray(node)) {
        for (const child of node) {
            const found = indexIn(child, depth + 1);
            if (found !== undefined) return found;
        }
        return;
    }
    const props = node.props;
    if (!props) return;
    if (props.item && typeof props.item === "object" && "id" in props.item) return rows.indexOf(props.item);
    return indexIn(props.children, depth + 1);
};

test("opens a measured chat at its end rendering each row once and writing one landing per measured batch", () =>
    openChat("ios", last));

test("mounts the last chat row early without queuing a scroll over the native landing", () =>
    openChat("ios", last, false, fixedSize, "seed"));

test("mounts an estimated data source early and accepts native confirmation", () =>
    openChat("ios", last, false, fixedSize, "source", 100));

test("waits for the host before rendering unestimated data source rows and still lands natively", () =>
    openChat("ios", last, false, fixedSize, "source"));

test("checks a data source end target without reading its rows", () => {
    const dataSource = createDataSource({
        getIndex: Number,
        getItem: () => {
            throw new Error("Unexpected row read");
        },
        getKey: String,
        getLength: () => 100_000,
    });
    const seed = (index: number) =>
        synchronousScroll.getOpening!({ dataSource, initialScrollIndex: { index, viewPosition: 1 } }, true)?.seed;
    expect(seed(99_999)).toBe(true);
    expect(seed(50_000)).toBe(false);
    expect(synchronousScroll.getOpening!({ dataSource, initialScrollAtEnd: true }, true)?.seed).toBe(true);
    expect(
        synchronousScroll.getOpening!({ dataSource: { getLength: () => 0 }, initialScrollAtEnd: true }, true)?.seed,
    ).toBe(false);
});

test("retries a seeded landing when neither the native confirmation nor the first scroll arrives", () =>
    openChat("ios", last, false, fixedSize, "retry"));

test("seeds only supported vertical end openings", () => {
    const canSeed = (options: object) => synchronousScroll.getOpening!(options, true)?.seed;
    const props = { contentExtentComponentInternal: View, data: rows, initialScrollAtEnd: true };
    expect(canSeed(props)).toBe(true);
    expect(synchronousScroll.getOpening!(props, true, 1040)?.seed).toBe(false);
    expect(canSeed({ ...props, horizontal: true })).toBe(false);
    expect(canSeed({ ...props, columnWrapperStyle: { rowGap: 8 } })).toBe(false);
    expect(canSeed({ ...props, anchoredEndSpace: {} })).toBe(false);
    expect(canSeed({ ...props, ListHeaderComponentStyle: { top: 2 } })).toBe(false);
    expect(canSeed({ data: rows, initialScrollIndex: { index: last - 1, viewPosition: 1 } })).toBe(false);
    expect(canSeed({ data: rows, initialScrollIndex: { index: last, viewOffset: 0, viewPosition: 1 } })).toBe(true);
    expect(canSeed({ data: rows, initialScrollIndex: { index: last, viewOffset: 1, viewPosition: 1 } })).toBe(false);
    expect(canSeed({ data: rows, initialScrollIndex: { index: last, viewPosition: 1 } })).toBe(true);
});

test("accepts a native landing after measurement without waiting for a JS scroll receipt", () =>
    openChat("ios", last, false, fixedSize, "confirm"));

test("waits for Android to reach a measured interior index before calling onLoad", () => openChat("android", 53));

test("reports Android readiness when recycled rows match their estimates", () => openChat("android", 53, true));

test("waits for Android placement when only the sticky date pills have fixed sizes", () =>
    openChat("android", 53, false, fixedSize));

test("widening the synchronous Android chat buffer needs no further scroll", () =>
    openChat("android", last, false, fixedSize, "android"));

async function openChat(
    os: "ios" | "android",
    target: number,
    exact = false,
    getFixedItemSize = os === "ios" ? fixedSize : undefined,
    synchronous?: "confirm" | "seed" | "retry" | "source" | "android",
    estimatedItemSize?: number,
) {
    const seed = synchronous === "seed" || synchronous === "retry" || synchronous === "source";
    const data =
        synchronous === "source" || synchronous === "android"
            ? { dataSource: chatSource() }
            : { data: rows, keyExtractor: keyOf };
    const rowHeight = (index: number) => (exact ? 100 : rows[index].height);
    let controller!: SynchronousScrollControllerProps;
    function Controller(props: SynchronousScrollControllerProps) {
        controller = props;
        return null;
    }
    const adapter = {
        getController: () => Controller,
        getOpening: seed ? synchronousScroll.getOpening : undefined,
    };
    const system = Platform.OS;
    Object.assign(Platform, { OS: os });
    const clock = installFakeClock();
    const ref = React.createRef<Handle>();
    const renders = new Map<number, number>();
    const writes: number[] = [];
    const queued: number[] = [];
    const loads: number[] = [];
    let native = 0;
    let surface: any;
    let measuredHost = false;
    let mountOffset: number | undefined;
    let tree!: ReactTestRenderer;
    // The native host records writes and reports each one back as a scroll event on the next frame.
    const Host = React.forwardRef((props: any, forwarded) => {
        if (!surface) mountOffset = props.contentOffset?.y;
        surface = props;
        React.useImperativeHandle(forwarded, () => ({
            getScrollableNode: () => ({}),
            measure: (read: (...v: number[]) => void) => {
                if (!measuredHost) {
                    measuredHost = true;
                    expect(renders.has(last)).toBe(seed && (synchronous !== "source" || !!estimatedItemSize));
                }
                read(0, 0, WIDTH, VIEWPORT);
            },
            scrollTo: ({ y }: { y: number }) => {
                writes.push(y);
                queued.push(y);
            },
            scrollToEnd: () => {},
        }));
        return React.createElement("Host", props, props.children);
    });
    const renderScrollComponent = (props: object) => <Host {...props} />;
    const renderItem = ({ index }: { index: number }) => {
        renders.set(index, (renders.get(index) ?? 0) + 1);
        return <View style={{ height: rowHeight(index) }} />;
    };
    const onLoad = () => {
        expect(native).toBe(ref.current!.getState().scroll);
        loads.push(writes.length);
        queueMicrotask(() => tree.update(app(LOADED_DRAW)));
    };
    const app = (drawDistance: number) => (
        <LegendList
            alignItemsAtEnd
            contentContainerStyle={padding}
            {...data}
            drawDistance={drawDistance}
            estimatedItemSize={estimatedItemSize}
            experimental_hideItemsUntilMeasured
            getFixedItemSize={getFixedItemSize}
            getItemType={itemType}
            initialScrollIndex={{ index: target, viewPosition: 1 }}
            maintainScrollAtEnd
            maintainVisibleContentPosition
            onLoad={onLoad}
            recycleItems
            ref={ref as never}
            renderItem={renderItem}
            renderScrollComponent={renderScrollComponent}
            stickyHeaderIndices={exact ? undefined : sticky}
            synchronous={synchronous ? adapter : undefined}
        />
    );
    // Fabric attaches the rows of one commit and sends their onLayout events together.
    const placed = new Map<unknown, { index: number; y: number }>();
    let batches = 0;
    const nativeFrame = async () => {
        const fresh: Array<[any, number, number]> = [];
        let measured = false;
        for (const node of tree.root.findAll(
            (n: any) => n.props.collapsable === false && n.props.onLayout && typeof n.props.ref === "function",
        )) {
            const index = indexIn(node.props.children);
            if (index === undefined || index < 0) continue;
            const { top, marginTop } = node.props.style;
            const y = top === "100%" ? ref.current!.getState().contentLength + marginTop : top;
            const previous = placed.get(node);
            if (previous?.index === index && previous.y === y) continue;
            // Fabric reports moves too. Only new messages supply a new size.
            if (previous?.index !== index && !rows[index].pill) measured = true;
            placed.set(node, { index, y });
            fresh.push([node, index, y]);
        }
        if (measured) batches++;
        if (fresh.length)
            await act(async () => {
                for (const [node, index, y] of fresh) {
                    const height = rowHeight(index);
                    node.props.ref({ measure: (read: (...v: number[]) => void) => read(0, 0, WIDTH, height) });
                    node.props.onLayout({ nativeEvent: { layout: { height, width: WIDTH, x: 0, y } } });
                }
            });
        if (seed && controller.initialPlacement?.pending && !loads.length) {
            // Fabric commits contentOffset before dispatching queued scroll commands.
            expect(surface.contentOffset.y).toBe(controller.initialPlacement.offset);
            expect(queued).toEqual([]);
            if (synchronous !== "retry") {
                native = surface.contentOffset.y;
                await act(async () => controller.onInitialPlacement?.());
                expect(loads).toHaveLength(1);
            }
        }
        await act(async () => clock.tick(16));
        while (queued.length) {
            native = queued.shift()!;
            if (synchronous === "confirm" && !loads.length) {
                if (controller.initialPlacement?.pending && native === controller.initialPlacement.offset)
                    await act(async () => {
                        controller.onInitialPlacement?.();
                        // The native layer is visible already. No React commit or scroll receipt is needed.
                        expect(loads).toHaveLength(1);
                        controller.onInitialPlacement?.();
                    });
                continue;
            }
            await act(async () =>
                surface.onScroll({
                    nativeEvent: {
                        contentInset: { bottom: 0, left: 0, right: 0, top: 0 },
                        contentOffset: { x: 0, y: native },
                        contentSize: { height: 100_000, width: WIDTH },
                        layoutMeasurement: { height: VIEWPORT, width: WIDTH },
                    },
                }),
            );
        }
    };
    try {
        act(() => {
            tree = TestRenderer.create(app(exact ? LOADED_DRAW : INITIAL_DRAW));
        });
        if (os === "ios") expect(mountOffset).toBeGreaterThan(0);
        if (synchronous && os === "ios") expect(controller.initialPlacement?.pending).toBe(false);
        await act(async () => surface.onLayout({ nativeEvent: { layout: { height: VIEWPORT, width: WIDTH } } }));
        for (let frame = 0; frame < 8; frame++) await nativeFrame();
        const state = ref.current!.getState();
        const bottom = (index: number) => state.positionAtIndex(index) + (state.sizeAtIndex(index) ?? 0);

        if (target !== last) {
            expect(loads).toHaveLength(1);
            expect(native).toBe(state.scroll);
            expect(native + VIEWPORT - bottom(target)).toBe(padding.paddingBottom);
            return;
        }

        // Settled at the end: the last row ends one bottom padding above the native viewport's bottom.
        expect(state.isAtEnd).toBe(true);
        expect(native).toBe(state.scroll);
        expect(native + VIEWPORT - bottom(last)).toBe(padding.paddingBottom);

        // onLoad ran once, right after the measured landing replaced the estimated one.
        expect(loads).toHaveLength(1);
        if (seed) expect(loads[0]).toBe(synchronous === "retry" ? 1 : 0);
        else expect(loads[0]).toBeLessThanOrEqual(2);

        // Each row rendered once, across the open and the drawDistance widening. Pills are fixed and may
        // also render as pinned headers, so only message rows are compared with the draw window.
        expect([...renders].filter(([, n]) => n > 1)).toEqual([]);
        const drawn = rows
            .map((_, i) => i)
            .filter(
                (i) =>
                    !rows[i].pill &&
                    bottom(i) > state.scroll - LOADED_DRAW &&
                    state.positionAtIndex(i) < state.scroll + VIEWPORT + LOADED_DRAW,
            );
        const rendered = [...renders.keys()].filter((i) => !rows[i].pill);
        expect(drawn.filter((i) => !renders.has(i))).toEqual([]);
        // Opening on estimates can briefly include extra rows before the first measurements land.
        expect(rendered.length - drawn.length).toBeLessThanOrEqual(4);
        expect(batches).toBeLessThanOrEqual(seed ? 3 : 2);
        if (synchronous && synchronous !== "confirm") expect(writes.length).toBe(loads[0]);
        expect(writes.length).toBeLessThanOrEqual(1 + batches);
        expect(new Set(writes).size).toBe(writes.length);
    } finally {
        act(() => tree?.unmount());
        clock.restore();
        Object.assign(Platform, { OS: system });
    }
}
