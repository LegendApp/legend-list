import * as React from "react";
import {
    AccessibilityInfo,
    Dimensions,
    I18nManager,
    PixelRatio,
    Platform,
    RefreshControl,
    ScrollView,
    type ScrollViewProps,
    StyleSheet,
    Text,
    View,
} from "react-native";

import { MasonryList } from "@legendapp/list/masonry";
import {
    LegendList,
    type LegendListRef,
    useIsLastItem,
    useListScrollSize,
    useRecyclingState,
    useSyncLayout,
} from "@legendapp/list/react-native";
import { createDataSource, type DataSource, useDataSource } from "@/data-source";
import { type Handle, useViewport } from "@/hooks/useViewport";
import type { AlwaysRenderConfig, SynchronousScrollControllerProps } from "@/types.base";
import { expect, jest, spyOn, test } from "bun:test";
import { synchronousScroll } from "../../packages/synchronous-scroll/src/index.native";
import { sourceFor } from "../helpers/sourceFor";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

// The shared View mock drops refs. Rows measure through them as soon as they mount, as on Fabric.
function measureViews(size: () => number | undefined) {
    const mock = View as unknown as { render: (props: object, ref: React.Ref<unknown>) => React.ReactNode };
    const { render } = mock;
    mock.render = (props, ref) => React.createElement("View", { ...props, ref } as object);
    const createNodeMock = () => ({
        measure: (read: (...values: number[]) => void) => {
            const height = size();
            if (height !== undefined) read(0, 0, 300, height);
        },
    });
    const restore = () => {
        mock.render = render;
    };
    return { createNodeMock, restore };
}

test("measures the layout size of rows, the header and the list inside a scaled parent", () => {
    type Read = (x: number, y: number, width: number, height: number) => void;
    // Fabric applies the scale of every ancestor to `measure`, but not to `measureLayout`.
    const node = (height: number) => ({
        measure: (read: Read) => read(0, 0, 300 * 0.8, height * 0.8),
        measureLayout: (_node: unknown, read: Read) => read(0, 0, 300, height),
        scrollTo: () => {},
    });
    const Surface = React.forwardRef((props: React.PropsWithChildren, forwarded) => {
        React.useImperativeHandle(forwarded, () => node(600));
        return <>{props.children}</>;
    });
    const views = measureViews(() => undefined);
    const ref = React.createRef<Handle>();
    let tree: ReactTestRenderer | undefined;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={[0, 1, 2]}
                    estimatedItemSize={50}
                    keyExtractor={String}
                    ListHeaderComponent={<Text>header</Text>}
                    ref={ref}
                    renderItem={() => null}
                    renderScrollComponent={(props) => <Surface {...props} />}
                />,
                { createNodeMock: () => node(60) },
            );
        });
        const state = ref.current!.getState();
        expect([0, 1, 2].map(state.sizeAtIndex)).toEqual([60, 60, 60]);
        expect(state.contentLength).toBe(240);
        expect(state.scrollLength).toBe(600);
    } finally {
        act(() => tree?.unmount());
        views.restore();
    }
});

test.each([false, true])("flows the empty component between the header and footer (horizontal: %s)", async (h) => {
    const start = h ? "paddingLeft" : "paddingTop";
    const items: string[] = [];
    const dataSource = sourceFor(items);
    const list = (overlay = false) => (
        <LegendList
            contentContainerStyle={{ flexGrow: 1, justifyContent: "center", [start]: 286 }}
            contentOffset={{ x: 1, y: 2 }}
            dataSource={dataSource}
            getFixedItemSize={() => 50}
            horizontal={h}
            ListEmptyComponent={<Text>empty</Text>}
            ListFooterComponent={<Text>footer</Text>}
            ListHeaderComponent={<Text>header</Text>}
            ListHeaderComponentStyle={overlay ? { position: "absolute", top: 7 } : { opacity: 0.5 }}
            recycleItems
            renderItem={({ item }) => <Text>{item}</Text>}
        />
    );
    let tree!: ReactTestRenderer;
    const text = (value: string) => tree.root.find((node) => node.type === Text && node.props.children === value);
    const wrapper = (value: string) => {
        let node = text(value).parent!;
        while (!node.props.style) node = node.parent!;
        return StyleSheet.flatten(node.props.style);
    };
    const host = () => tree.root.findByType(ScrollView).props;
    const padding = () => StyleSheet.flatten(host().contentContainerStyle)[start];
    try {
        act(() => {
            tree = TestRenderer.create(list());
        });
        act(() =>
            tree.root.findByType(ScrollView).props.onLayout({ nativeEvent: { layout: { height: 400, width: 400 } } }),
        );
        expect(padding()).toBe(286);
        expect(host()).toMatchObject({ contentOffset: { x: 1, y: 2 }, horizontal: h });
        expect(StyleSheet.flatten(host().contentContainerStyle).flexGrow).toBe(1);
        for (const edge of ["header", "footer"]) expect(wrapper(edge).position).toBeUndefined();
        expect(wrapper("header").opacity).toBe(0.5);
        const flow = wrapper("empty");
        expect(flow).toMatchObject({ flexGrow: 1, justifyContent: "center", opacity: 1 });
        expect(flow[h ? "width" : "height"]).toBeUndefined();
        expect(flow.flexDirection).toBe(h ? "row" : undefined);

        act(() => tree.update(list(true)));
        expect(wrapper("header")).toEqual({ position: "absolute", top: 7 });

        // Rows take the padding into their own offsets again, without another render of the parent.
        act(() => tree.update(list()));
        act(() => {
            items.push("row");
            dataSource.insert(0);
        });
        expect(padding()).toBe(0);
        expect(wrapper("header")).toMatchObject({ [h ? "start" : "top"]: 286, position: "absolute" });
        expect(wrapper("footer").position).toBe("absolute");

        act(() => {
            items.pop();
            dataSource.remove(0);
        });
        expect(padding()).toBe(286);
        expect(wrapper("empty")).toEqual(flow);
        for (const edge of ["header", "footer"]) expect(wrapper(edge).position).toBeUndefined();
    } finally {
        act(() => tree.unmount());
    }
});

test.each([false, true])("offsets the refresh indicator by both top paddings (custom control: %s)", (custom) => {
    const onRefresh = jest.fn();
    const control = custom ? <RefreshControl onRefresh={onRefresh} progressViewOffset={20} refreshing /> : undefined;
    const list = (padded: boolean, horizontal = false) => (
        <LegendList
            contentContainerStyle={padded ? { padding: 5, paddingVertical: 40 } : undefined}
            data={[1]}
            horizontal={horizontal}
            keyExtractor={String}
            onRefresh={onRefresh}
            progressViewOffset={custom ? 99 : 20}
            recycleItems
            refreshControl={control}
            refreshing
            renderItem={() => null}
            style={padded ? [{ paddingVertical: 10 }, { paddingTop: 20 }] : undefined}
        />
    );
    let tree!: ReactTestRenderer;
    const refresh = () => tree.root.findByType(ScrollView).props.refreshControl;
    try {
        act(() => {
            tree = TestRenderer.create(list(true));
        });
        expect(refresh().props.progressViewOffset).toBe(80);
        expect(refresh().props.onRefresh).toBe(onRefresh);
        expect(refresh().props.refreshing).toBe(true);
        act(() => tree.update(list(false)));
        expect(refresh().props.progressViewOffset).toBe(20);
        if (custom) expect(refresh()).toBe(control);
        // The indicator drops from the top on both axes, so padding before the first column does not move it.
        act(() => tree.update(list(true, true)));
        expect(refresh().props.progressViewOffset).toBe(80);
    } finally {
        act(() => tree.unmount());
    }
});

test("shares viewport hooks with custom hosts, headers and footers, and keeps separators in their row", () => {
    const latest = new Map<string, string>();
    const Probe = ({ name }: { name: string }) => {
        const size = useListScrollSize();
        const [owner] = useRecyclingState((row) => row?.index ?? -1);
        const last = useIsLastItem();
        latest.set(name, [size?.width, size?.height, owner, last].join("/"));
        return null;
    };
    const Header = () => <Probe name="header" />;
    const Footer = () => <Probe name="footer" />;
    const Empty = () => <Probe name="empty" />;
    const Separator = ({ leadingItem }: { leadingItem: number }) => <Probe name={`after${leadingItem}`} />;
    const data = [0, 1, 2];
    const CustomHost = (props: React.ComponentProps<typeof ScrollView>) => {
        const size = useListScrollSize();
        latest.set("custom", [size.width, size.height].join("/"));
        return <ScrollView {...props} />;
    };
    const list = (empty: boolean, custom = true) => (
        <LegendList
            data={empty ? [] : data}
            getFixedItemSize={() => 50}
            ItemSeparatorComponent={Separator}
            keyExtractor={String}
            ListEmptyComponent={Empty}
            ListFooterComponent={Footer}
            ListHeaderComponent={Header}
            renderItem={({ item }) => <Probe name={`row${item}`} />}
            renderScrollComponent={custom ? CustomHost : undefined}
        />
    );
    let tree!: ReactTestRenderer;
    const layout = (width: number, height: number) =>
        act(() => tree.root.findByType(ScrollView).props.onLayout({ nativeEvent: { layout: { height, width } } }));
    try {
        act(() => {
            tree = TestRenderer.create(list(false));
        });
        layout(320, 200);
        expect(latest.get("header")).toBe("320/200/-1/false");
        expect(latest.get("footer")).toBe("320/200/-1/false");
        expect(latest.get("custom")).toBe("320/200");
        expect(latest.get("row2")).toBe("320/200/2/true");
        expect(latest.get("after0")).toBe("320/200/0/false");
        expect(latest.get("after1")).toBe("320/200/1/false");
        layout(288, 230);
        expect(latest.get("header")).toBe("288/230/-1/false");
        expect(latest.get("after1")).toBe("288/230/1/false");
        act(() => tree.update(list(true, false)));
        expect(latest.get("empty")).toBe("288/230/-1/false");
    } finally {
        act(() => tree.unmount());
    }
});

test.each([false, true])("includes content gaps between rows only (horizontal: %s)", (horizontal) => {
    const ref = React.createRef<Handle>();
    const data = [1, 2, 3];
    const fixed = () => 50;
    const list = (gap?: number, override?: number) => (
        <LegendList
            columnWrapperStyle={override === undefined ? undefined : { gap: override }}
            contentContainerStyle={[
                { gap: 4 },
                gap !== undefined && (horizontal ? { columnGap: gap } : { rowGap: gap }),
            ]}
            data={data}
            estimatedListSize={{ height: 320, width: 320 }}
            getFixedItemSize={fixed}
            horizontal={horizontal}
            keyExtractor={String}
            recycleItems
            ref={ref}
            renderItem={() => null}
            showImmediately
        />
    );
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(list());
        });
        expect(ref.current!.getState().positionAtIndex(2)).toBe(108);
        expect(ref.current!.getState().contentLength).toBe(158);
        act(() => tree.update(list(6)));
        expect(ref.current!.getState().positionAtIndex(2)).toBe(112);
        act(() => tree.update(list(6, 2)));
        expect(ref.current!.getState().contentLength).toBe(154);
        act(() => tree.update(list(0)));
        expect(ref.current!.getState().contentLength).toBe(150);
    } finally {
        act(() => tree?.unmount());
    }
});

test.each([
    [{}, 400],
    [{ padding: 16 }, 368],
    [{ paddingHorizontal: 16 }, 368],
    [{ padding: 4, paddingLeft: 10, paddingRight: 20 }, 370],
    [{ paddingEnd: 20, paddingStart: 10 }, 370],
    [{ paddingHorizontal: 16, paddingStart: 0 }, 384],
])("columns with a gap fill the width inside the content padding %j", (content, width) => {
    const header = <Text>header</Text>;
    const footer = <Text>footer</Text>;
    const list = (gap: object, rtl?: boolean) => (
        <LegendList
            columnWrapperStyle={gap}
            contentContainerStyle={content}
            data={[1, 2, 3, 4, 5, 6]}
            getFixedItemSize={() => 50}
            keyExtractor={String}
            ListFooterComponent={footer}
            ListHeaderComponent={header}
            numColumns={3}
            renderItem={({ item }) => <Text>{item}</Text>}
            rtl={rtl}
        />
    );
    let tree!: ReactTestRenderer;
    // The style of the absolute view that the list wraps around this text.
    const place = (child: unknown) => {
        let node = tree.root.find((view) => view.type === Text && view.props.children === child).parent!;
        while (StyleSheet.flatten(node.props.style)?.position !== "absolute") node = node.parent!;
        return StyleSheet.flatten(node.props.style);
    };
    const check = (gap: number) => {
        const column = (width - 2 * gap) / 3;
        for (const [index, item] of [1, 2, 3].entries()) {
            expect(place(item).start).toBeCloseTo(index * (column + gap), 5);
            expect(place(item).width).toBeCloseTo(column, 5);
        }
        for (const edge of ["header", "footer"]) expect(place(edge).width).toBe("100%");
    };
    try {
        act(() => {
            tree = TestRenderer.create(list({ gap: 12 }));
        });
        act(() =>
            tree.root.findByType(ScrollView).props.onLayout({ nativeEvent: { layout: { height: 400, width: 400 } } }),
        );
        check(12);
        act(() => tree.update(list({ columnGap: 6, rowGap: 20 })));
        check(6);
        act(() => tree.update(list({ gap: 12 }, true)));
        check(12);
        // Without a gap the columns are shares of the padded row layer.
        act(() => tree.update(list({ rowGap: 20 })));
        expect(Number.parseFloat(place(3).width as string)).toBeCloseTo(100 / 3, 3);
    } finally {
        act(() => tree?.unmount());
    }
});

test.each([false, true])("a horizontal list measures its start and end padding (rtl: %s)", (rtl) => {
    const ref = React.createRef<Handle>();
    const list = (content: object) => (
        <LegendList
            contentContainerStyle={content}
            data={[1, 2, 3]}
            estimatedListSize={{ height: 320, width: 100 }}
            getFixedItemSize={() => 50}
            horizontal
            keyExtractor={String}
            ListHeaderComponent={<Text>header</Text>}
            ref={ref}
            renderItem={() => null}
            rtl={rtl}
            showImmediately
        />
    );
    let tree!: ReactTestRenderer;
    const header = () => {
        let node = tree.root.findByType(Text).parent!;
        while (!node.props.style) node = node.parent!;
        return StyleSheet.flatten(node.props.style).start;
    };
    try {
        act(() => {
            tree = TestRenderer.create(list({ [rtl ? "paddingRight" : "paddingLeft"]: 10, paddingHorizontal: 20 }));
        });
        expect(ref.current!.getState().contentLength).toBe(180);
        expect(header()).toBe(10);
        act(() => tree.update(list({ paddingEnd: 20, paddingHorizontal: 5, paddingStart: 10 })));
        expect(ref.current!.getState().contentLength).toBe(180);
        expect(header()).toBe(10);
        // The list adds the padding to its own offsets, so the host must not apply it again.
        const host = StyleSheet.flatten(tree.root.findByType(ScrollView).props.contentContainerStyle);
        expect(host).toMatchObject({ paddingEnd: 0, paddingStart: 0 });
    } finally {
        act(() => tree?.unmount());
    }
});

test("an absolute selection toolbar spans the content without contributing to its size", () => {
    const ref = React.createRef<Handle>();
    const toolbar = <View testID="toolbar" />;
    const list = (overlay: boolean) => (
        <LegendList
            data={[1, 2, 3]}
            estimatedListSize={{ height: 100, width: 320 }}
            getFixedItemSize={() => 50}
            keyExtractor={String}
            ListFooterComponent={toolbar}
            ListFooterComponentStyle={overlay ? [{ bottom: 0, position: "absolute", top: 0 }] : undefined}
            recycleItems
            ref={ref}
            renderItem={() => null}
            showImmediately
        />
    );
    let tree!: ReactTestRenderer;
    const measure = (height: number) => {
        const footer = tree.root.findAllByType(View).find((view) => view.props.children === toolbar)!;
        act(() => footer.props.onLayout?.({ nativeEvent: { layout: { height, width: 320 } } }));
    };
    try {
        act(() => {
            tree = TestRenderer.create(list(false));
        });
        measure(20);
        expect(ref.current!.getState().contentLength).toBe(170);
        act(() => tree.update(list(true)));
        measure(150);
        expect(ref.current!.getState().contentLength).toBe(150);
        measure(150);
        expect(ref.current!.getState().contentLength).toBe(150);
        act(() => tree.update(list(false)));
        measure(30);
        expect(ref.current!.getState().contentLength).toBe(180);
    } finally {
        act(() => tree.unmount());
    }
});

test("recovers from invalid column counts, estimates and fixed sizes without repeating diagnostics", () => {
    const messages: string[] = [];
    const warn = console.warn;
    console.warn = (message) => messages.push(String(message));
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    const data = [0, 1, 2, 3];
    const list = (numColumns: number, estimatedItemSize: number, getFixedItemSize?: (item: number) => number) => (
        <LegendList
            data={data}
            estimatedItemSize={estimatedItemSize}
            estimatedListSize={{ height: 200, width: 320 }}
            getFixedItemSize={getFixedItemSize}
            numColumns={numColumns}
            recycleItems={false}
            ref={ref}
            renderItem={() => null}
            showImmediately
        />
    );
    try {
        act(() => {
            tree = TestRenderer.create(list(0, Number.NaN));
        });
        expect(ref.current!.getState().contentLength).toBe(400);
        for (const columns of [-1, 1.5, Number.NaN, Infinity]) {
            act(() => tree.update(list(columns, -10)));
            expect(ref.current!.getState().positionAtIndex(2)).toBe(200);
        }
        act(() => tree.update(list(1, 60, (item) => (item === 1 ? -10 : 60))));
        expect(ref.current!.getState().positionAtIndex(2)).toBe(60);
        expect(ref.current!.getState().contentLength).toBe(180);
        expect(messages.filter((s) => s.includes("numColumns must be a positive integer"))).toHaveLength(1);
        expect(messages.filter((s) => s.includes("Item sizes must be finite non-negative numbers"))).toHaveLength(1);
    } finally {
        act(() => tree?.unmount());
        console.warn = warn;
    }
});

test("resolves a synchronous controller in parent layout when the host ref attaches late", () => {
    let resolved = false;
    function Controller({ resolveScrollTagRef, scrollViewRef }: SynchronousScrollControllerProps) {
        React.useLayoutEffect(() => {
            if (resolveScrollTagRef) {
                resolveScrollTagRef.current = () => {
                    resolved = !!scrollViewRef.current;
                };
                return () => {
                    resolveScrollTagRef.current = null;
                };
            }
        }, [resolveScrollTagRef, scrollViewRef]);
        return null;
    }
    const Host = React.forwardRef(({ children }: React.PropsWithChildren, ref) => {
        React.useImperativeHandle(ref, () => ({}));
        return <>{children}</>;
    });
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={[1, 2]}
                    estimatedListSize={{ height: 200, width: 320 }}
                    getFixedItemSize={() => 50}
                    renderItem={() => null}
                    renderScrollComponent={(props) => <Host {...props} />}
                    showImmediately
                    synchronous={{ getController: () => Controller }}
                />,
            );
        });
        expect(resolved).toBe(true);
    } finally {
        act(() => tree?.unmount());
    }
});

test("only opts list-owned iOS row layouts into native geometry reuse", () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    let tree!: ReactTestRenderer;
    function Controller(_props: SynchronousScrollControllerProps) {
        return null;
    }
    const synchronous = { getController: () => Controller };
    const app = (
        extra: Pick<ScrollViewProps, "contentContainerStyle"> & {
            renderScrollComponent?: (props: ScrollViewProps) => React.ReactElement;
        } = {},
    ) => (
        <LegendList
            data={[1, 2, 3]}
            keyExtractor={String}
            recycleItems
            renderItem={() => null}
            synchronous={synchronous}
            {...extra}
        />
    );
    const cached = () => tree.root.findByType(Controller).props.cacheRowGeometry;
    try {
        act(() => {
            tree = TestRenderer.create(app());
        });
        act(() =>
            tree.root.findByType(ScrollView).props.onLayout({ nativeEvent: { layout: { height: 200, width: 320 } } }),
        );
        expect(cached()).toBe(true);
        act(() => tree.update(app({ contentContainerStyle: { transform: [{ scaleY: 1.2 }] } })));
        expect(cached()).toBe(false);
        act(() => tree.update(app({ contentContainerStyle: { overflow: "hidden" } })));
        expect(cached()).toBe(false);
        act(() => tree.update(app({ renderScrollComponent: (props) => <ScrollView {...props} /> })));
        expect(cached()).toBe(false);
        act(() => tree.update(app()));
        expect(cached()).toBe(true);
    } finally {
        act(() => tree?.unmount());
        Object.assign(Platform, { OS: system });
    }
});

test("keeps native preparation attached to committed inputs and expires missing landings", () => {
    const clock = installFakeClock();
    let controller!: SynchronousScrollControllerProps;
    function Controller(props: SynchronousScrollControllerProps) {
        React.useLayoutEffect(() => {
            controller = props;
        });
        return null;
    }
    const data = Array.from({ length: 200 }, (_, i) => i);
    const synchronous = { getController: () => Controller };
    const pending = new Promise<never>(() => {});
    let suspended = false;
    function Gate(): never {
        suspended = true;
        throw pending;
    }
    const app = (dataVersion: number, suspend = false) => (
        <React.Suspense fallback={null}>
            <LegendList
                data={data}
                dataVersion={dataVersion}
                drawDistance={0}
                estimatedItemSize={50}
                keyExtractor={String}
                recycleItems
                renderItem={() => null}
                synchronous={synchronous}
            />
            {suspend && <Gate />}
        </React.Suspense>
    );
    let tree!: ReactTestRenderer;
    const rows = () =>
        tree.root
            .findAllByType(View)
            .map((node) => node.props.nativeID)
            .filter((id) => id?.startsWith("legend-list-sync-row:"));
    try {
        act(() => {
            tree = TestRenderer.create(app(0));
        });
        act(() => tree.root.findByType(ScrollView).props.onLayout({ nativeEvent: { layout: { height: 200 } } }));
        // Both list implementations keep the controller under its tagged scroll host.
        expect(tree.root.findByType(ScrollView).findAllByType(Controller)).toHaveLength(1);
        const old = controller;
        act(() => old.onPrepareScroll(3000, 0));
        expect(rows()).toContain("legend-list-sync-row:60");
        expect(rows()).toContain("legend-list-sync-row:0");
        act(() => React.startTransition(() => tree.update(app(1, true))));
        expect(suspended).toBe(true);
        expect(controller.generation).toBe(old.generation);
        act(() => tree.update(app(1)));
        expect(controller.generation).toBe(old.generation! + 1);
        // The superseded controller cannot prepare rows. Rows prepared earlier stay mounted where they were.
        act(() => old.onPrepareScroll(3500, 0));
        expect(rows()).not.toContain("legend-list-sync-row:70");
        expect(rows()).toHaveLength(8);
        act(() => controller.onPrepareScroll(4000, 0));
        act(() => clock.advance(300));
        act(() => controller.onPrepareScroll(4500, 0));
        act(() => clock.advance(300));
        expect(rows()).toContain("legend-list-sync-row:90");
        expect(rows()).not.toContain("legend-list-sync-row:80");
        act(() => clock.advance(201));
        // An expired landing no longer holds its rows. The next row reclaims the farthest of them.
        act(() =>
            tree.root.findByType(ScrollView).props.onScroll({
                nativeEvent: {
                    contentOffset: { x: 0, y: 50 },
                    contentSize: { height: 10000, width: 320 },
                    layoutMeasurement: { height: 200, width: 320 },
                },
            }),
        );
        expect(rows()).toContain("legend-list-sync-row:4");
        expect(rows()).not.toContain("legend-list-sync-row:93");
        expect(rows()).toHaveLength(8);
    } finally {
        act(() => tree?.unmount());
        clock.restore();
    }
});

test("does not issue a programmatic scroll during a coast for floating point measurement noise", () => {
    const writes: number[] = [];
    const write = (offset: number) => {
        writes.push(offset);
    };
    const props = {
        data: Array.from({ length: 100 }, (_, i) => i),
        drawDistance: 100,
        estimatedItemSize: 50,
        keyExtractor: String,
        renderItem: () => null,
    };
    let host!: ReturnType<typeof useViewport<number>>;
    function Probe() {
        const result = useViewport(props, null, write, true);
        React.useLayoutEffect(() => {
            host = result;
        });
        return null;
    }
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(<Probe />);
        });
        act(() => host.resize(704, 320));
        const observed = 294 + 2 / 3;
        act(() => host.observe(observed));
        function measure(height: number) {
            const { frame, viewport, publish } = host;
            act(() => publish(viewport.update({ frame, measurements: [[frame.rows[0]!, height]] })));
        }
        measure(50 - 2 ** -44);
        expect(host.viewport.scroll).not.toBe(observed);
        expect(writes).toEqual([]);
        measure(51);
        expect(writes).toHaveLength(1);
        expect(writes[0]).toBeCloseTo(observed + 1, 8);
    } finally {
        act(() => tree?.unmount());
    }
});

test("the hook keeps one source through rerenders and detaches replaced sources", () => {
    let source!: DataSource<number>;
    const sourceRows = [0, 1, 2];
    const alternateRows = [10, 11];
    const alternate = sourceFor(alternateRows);
    const refs = [React.createRef<Handle>(), React.createRef<Handle>()];
    function App({ swap }: { swap: boolean }) {
        source = useDataSource({
            getItem: (i) => sourceRows[i],
            getKey: (i) => String(sourceRows[i]),
            getLength: () => sourceRows.length,
        });
        return (
            <>
                {refs.map((ref, i) => (
                    <LegendList
                        dataSource={swap && i ? alternate : source}
                        estimatedItemSize={50}
                        getFixedItemSize={() => 50}
                        key={i}
                        ref={ref}
                        renderItem={() => null}
                    />
                ))}
            </>
        );
    }
    let tree!: ReactTestRenderer;
    const lengths = () => refs.map((ref) => ref.current!.getState().contentLength);
    try {
        act(() => {
            tree = TestRenderer.create(<App swap={false} />);
        });
        act(() => {
            for (const view of tree.root.findAllByType(ScrollView)) {
                view.props.onLayout({ nativeEvent: { layout: { height: 200 } } });
            }
        });
        const first = source;
        act(() => {
            sourceRows.push(3);
            source.insert(sourceRows.length - 1);
        });
        expect(lengths()).toEqual([200, 200]);
        act(() => tree.update(<App swap />));
        expect(source).toBe(first);
        expect(lengths()).toEqual([200, 100]);
        act(() => {
            sourceRows.unshift(-1);
            source.insert(0, 1);
        });
        expect(lengths()).toEqual([250, 100]);
        act(() => {
            alternateRows.splice(0, 1);
            alternate.remove(0);
        });
        expect(lengths()).toEqual([250, 50]);
    } finally {
        act(() => tree?.unmount());
    }
});

test("preserving layout only renders cells targeted by the edit", () => {
    const dataSourceRows = Array.from({ length: 100 }, (_, id) => ({ id, label: "" }));
    const dataSource = sourceFor(dataSourceRows, (row) => String(row.id));
    const rendered: string[] = [];
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    dataSource={dataSource}
                    drawDistance={0}
                    estimatedItemSize={50}
                    recycleItems
                    renderItem={({ item }) => {
                        rendered.push(item!.label);
                        return null;
                    }}
                />,
            );
        });
        act(() => tree.root.findByType(ScrollView).props.onLayout({ nativeEvent: { layout: { height: 200 } } }));
        expect(rendered).toHaveLength(4);
        rendered.length = 0;
        act(() => {
            dataSourceRows[99] = { id: 99, label: "outside" };
            dataSource.update(99, 1, "preserve");
        });
        expect(rendered).toEqual([]);
        const row = dataSource.getItem(1)!;
        row.label = "same object";
        act(() =>
            dataSource.batch(() => {
                dataSourceRows[1] = row;
                dataSource.update(1, 1, "preserve");
                dataSourceRows[2] = { id: 2, label: "new object" };
                dataSource.update(2, 1, "preserve");
            }),
        );
        expect(rendered).toEqual(["same object", "new object"]);
    } finally {
        act(() => tree?.unmount());
    }
});

function motionList(
    overrides: Pick<
        React.ComponentProps<typeof LegendList>,
        | "onScroll"
        | "synchronous"
        | "ListFooterComponent"
        | "ListHeaderComponent"
        | "contentContainerStyle"
        | "estimatedListSize"
        | "initialScrollAtEnd"
        | "initialScrollIndex"
        | "getFixedItemSize"
        | "numColumns"
        | "stickyHeaderIndices"
        | "onFirstVisibleItemChanged"
        | "onMomentumScrollBegin"
        | "onEndReached"
        | "onStartReached"
        | "maintainScrollAtEnd"
        | "onMomentumScrollEnd"
        | "viewabilityConfig"
        | "onViewableItemsChanged"
    > = {},
    startAtEnd = true,
) {
    const ref = React.createRef<Handle>();
    let surface!: any;
    const writes: number[] = [];
    const animations: boolean[] = [];
    let tree!: ReactTestRenderer;
    let gestures = 0;
    const Host = React.forwardRef((props, forwarded) => {
        surface = props;
        React.useImperativeHandle(forwarded, () => ({
            scrollTo: ({ y, animated }: { y: number; animated: boolean }) => {
                writes.push(y);
                animations.push(animated);
            },
        }));
        return overrides.synchronous ? <View>{surface.children}</View> : null;
    });
    const pending = new Promise<never>(() => {});
    function Gate(): never {
        throw pending;
    }
    const app = (n: number, suspend = false) => (
        <React.Suspense fallback={null}>
            <LegendList
                data={Array.from({ length: n }, (_, i) => i)}
                estimatedItemSize={50}
                getFixedItemSize={() => 50}
                keyExtractor={String}
                maintainScrollAtEnd
                maintainScrollAtEndThreshold={0.25}
                onUserScroll={() => gestures++}
                ref={ref}
                renderItem={() => null}
                renderScrollComponent={(props) => <Host {...props} />}
                {...overrides}
            />
            {suspend && <Gate />}
        </React.Suspense>
    );
    act(() => {
        tree = TestRenderer.create(app(20));
    });
    act(() => surface.onLayout({ nativeEvent: { layout: { height: 300, width: 300 } } }));
    const scroll = (y: number, length = 1000, height = 300) =>
        act(() =>
            surface.onScroll({
                nativeEvent: {
                    contentOffset: { y },
                    contentSize: { height: length },
                    layoutMeasurement: { height },
                },
            }),
        );
    const openingWrites = writes.slice();
    if (startAtEnd) scroll(700);
    writes.length = animations.length = 0;
    return {
        animations,
        extent: (height: number) => act(() => surface.onContentSizeChange(300, height)),
        gestures: () => gestures,
        grow: (count: number, suspend = false) => act(() => tree.update(app(20 + count, suspend))),
        measureEdge: (type: React.ComponentType, height: number) => {
            const wrapper = tree.root.find((n) => n.props.children?.type === type && !!n.props.onLayout);
            act(() => wrapper.props.onLayout({ nativeEvent: { layout: { height, width: 300 } } }));
        },
        openingWrites,
        ref,
        resize: (height: number) => surface.onLayout({ nativeEvent: { layout: { height, width: 300 } } }),
        run: (name: string, y?: number) =>
            act(() => surface[name](y === undefined ? {} : { nativeEvent: { contentOffset: { y } } })),
        scroll,
        unmount: () => act(() => tree.unmount()),
        writes,
    };
}

test.each([true, false])(
    "iOS applies row growth to the live fling only when size anchoring is enabled (%p)",
    async (size) => {
        const os = Platform.OS;
        Object.assign(Platform, { OS: "ios" });
        const ref = React.createRef<Handle>();
        const dataSource = createDataSource({
            getIndex: Number,
            getItem: (i) => i,
            getKey: String,
            getLength: () => 600000,
        });
        const offset = 25000000;
        let tree!: ReactTestRenderer;
        try {
            act(() => {
                tree = TestRenderer.create(
                    <LegendList
                        dataSource={dataSource}
                        drawDistance={150}
                        estimatedItemSize={50}
                        maintainVisibleContentPosition={{ size }}
                        recycleItems
                        ref={ref}
                        renderItem={() => null}
                    />,
                );
            });
            const host = tree.root.findByType(ScrollView);
            const event = (y: number) => ({
                nativeEvent: {
                    contentOffset: { y },
                    contentSize: { height: 30000000 },
                    layoutMeasurement: { height: 200, width: 320 },
                },
            });
            act(() => host.props.onLayout({ nativeEvent: { layout: { height: 200, width: 320 } } }));
            act(() => host.props.onScrollBeginDrag(event(offset + 100)));
            act(() => host.props.onScroll(event(offset + 100)));
            act(() => host.props.onScrollEndDrag(event(offset + 100)));
            act(() => host.props.onMomentumScrollBegin(event(offset + 100)));
            act(() => host.props.onScroll(event(offset)));
            const marker = () =>
                tree.root.find((r) => r.type === View && r.props.style?.width === 0 && r.props.style.transform).props
                    .style;
            expect(host.props.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 0 });
            expect(marker().top).toBeGreaterThan(offset);
            const before = marker().transform[0].translateY;
            const row = tree.root.find(
                (r) =>
                    r.type === View &&
                    r.props.onLayout &&
                    r.props.style?.top + (r.props.style?.transform?.[0]?.translateY ?? 0) === offset - 50,
            ).props;
            row.ref({ measure: (callback: (...values: number[]) => void) => callback(0, 0, 320, 80) });
            await act(async () => row.onLayout({ nativeEvent: { layout: { height: 80, width: 320 } } }));
            expect(ref.current!.getState().sizeAtIndex(499999)).toBe(80);
            const shift = marker().transform[0].translateY - before;
            expect(shift).toBe(size ? 30 : 0);
            expect(ref.current!.getState().scroll).toBe(offset + shift);
            // The host has moved on since JS sampled the fling.
            const live = offset - 120 + shift;
            act(() => host.props.onScroll(event(live)));
            act(() => host.props.onMomentumScrollEnd(event(live)));
            expect(ref.current!.getState().scroll).toBe(live);
        } finally {
            act(() => tree?.unmount());
            Object.assign(Platform, { OS: os });
        }
    },
);

test("forwards one momentum end through iOS measurement corrections during and after momentum", async () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    const ends: number[] = [];
    const writes: number[] = [];
    let surface!: ScrollViewProps;
    const Host = React.forwardRef((props: ScrollViewProps, forwarded) => {
        surface = props;
        React.useImperativeHandle(forwarded, () => ({ scrollTo: ({ y }: { y: number }) => writes.push(y) }));
        return <View>{props.children}</View>;
    });
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={Array.from({ length: 40 }, (_, i) => i)}
                    drawDistance={45}
                    estimatedItemSize={50}
                    keyExtractor={String}
                    onMomentumScrollEnd={(e) => ends.push(e.nativeEvent.contentOffset.y)}
                    recycleItems
                    renderItem={() => null}
                    renderScrollComponent={(props) => <Host {...props} />}
                    synchronous={{ getController: () => () => null }}
                />,
            );
        });
        act(() => surface.onLayout!({ nativeEvent: { layout: { height: 200, width: 320 } } } as never));
        const event = (y: number) =>
            ({
                nativeEvent: {
                    contentOffset: { x: 0, y },
                    contentSize: { height: 2000, width: 320 },
                    layoutMeasurement: { height: 200, width: 320 },
                },
            }) as never;
        const run = (
            name:
                | "onScrollBeginDrag"
                | "onScrollEndDrag"
                | "onMomentumScrollBegin"
                | "onMomentumScrollEnd"
                | "onScroll",
            y: number,
        ) => act(() => surface[name]!(event(y)));
        run("onScroll", 400);
        let height = 50;
        const row = tree.root.find((r) => r.type === View && r.props.nativeID === "legend-list-sync-row:7").props;
        row.ref({ measure: (callback: (...values: number[]) => void) => callback(0, 0, 320, height) });
        run("onScrollBeginDrag", 400);
        run("onScroll", 410);
        run("onScrollEndDrag", 410);
        run("onMomentumScrollBegin", 410);
        height = 80;
        act(() => {
            row.onLayout({ nativeEvent: { layout: { height, width: 320 } } });
            surface.onScroll!(event(430));
        });
        await act(async () => Promise.resolve());
        expect(writes).toEqual([460]);
        run("onMomentumScrollEnd", 430);
        // Fabric reports the instant correction as another momentum end.
        run("onMomentumScrollEnd", 460);
        expect(ends).toEqual([430]);
        run("onScrollBeginDrag", 460);
        run("onScrollEndDrag", 460);
        run("onMomentumScrollBegin", 460);
        run("onMomentumScrollEnd", 460);
        expect(ends).toEqual([430, 460]);

        // A second resize can arrive after deceleration has already ended.
        height = 50;
        await act(async () => {
            row.onLayout({ nativeEvent: { layout: { height, width: 320 } } });
        });
        expect(writes).toEqual([460, 430]);
        run("onScroll", 430);
        run("onMomentumScrollEnd", 430);
        expect(ends).toEqual([430, 460]);
        run("onScrollBeginDrag", 430);
        run("onScrollEndDrag", 430);
        run("onMomentumScrollBegin", 430);
        run("onMomentumScrollEnd", 430);
        expect(ends).toEqual([430, 460, 430]);
    } finally {
        act(() => tree?.unmount());
        Object.assign(Platform, { OS: system });
    }
});

test("a macOS transcript keeps its place when AppKit echoes the offset before reflow", () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "macos" });
    const list = motionList({ getFixedItemSize: undefined }, false);
    try {
        const state = () => list.ref.current!.getState();
        list.scroll(350.2);
        act(() => list.ref.current!.setItemSize("5", { height: 150, width: 300 }));
        expect(list.writes.at(-1)).toBeCloseTo(450.2);
        list.scroll(350);
        expect(state().scroll).toBeCloseTo(450.2);
        list.scroll(450.2, 1100);
        expect(state().start).toBe(7);

        // A scrollbar drag may arrive without onScrollBeginDrag.
        act(() => list.ref.current!.setItemSize("5", { height: 200, width: 300 }));
        list.scroll(320, 1150);
        expect(state().scroll).toBe(320);
    } finally {
        list.unmount();
        Object.assign(Platform, { OS: system });
    }
});

test("a macOS transcript stays at the end when resize reports the previous offset before the write lands", () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "macos" });
    const list = motionList();
    try {
        const state = () => list.ref.current!.getState();
        act(() => list.resize(160));
        expect(list.writes.at(-1)).toBe(840);
        list.scroll(700.04, 1000, 160);
        expect(state().scroll).toBe(840);
        list.grow(1);
        expect(list.writes.at(-1)).toBe(890);
        list.scroll(890, 1050, 160);
        expect(state().isAtEnd).toBe(true);

        // A scrollbar move can leave the end without a drag event.
        act(() => list.resize(120));
        list.scroll(650, 1050, 120);
        expect(state().scroll).toBe(650);
        list.grow(2);
        expect(state().scroll).toBe(650);
    } finally {
        list.unmount();
        Object.assign(Platform, { OS: system });
    }
});

test.each(["mixed", "fixed", "immediate"] as const)(
    "reveals the initial iOS chat at the current host height (%s)",
    (mode) => {
        const system = Platform.OS;
        Object.assign(Platform, { OS: "ios" });
        const clock = installFakeClock();
        let hostHeight = 300;
        const writes: number[] = [];
        let surface!: ScrollViewProps;
        let tree!: ReactTestRenderer;
        const Host = React.forwardRef((props: ScrollViewProps, ref) => {
            surface = props;
            React.useImperativeHandle(ref, () => ({
                measure: (read: (x: number, y: number, width: number, height: number) => void) =>
                    read(0, 0, 320, hostHeight),
                scrollTo: ({ y }: { y: number }) => writes.push(y),
            }));
            return <View>{props.children}</View>;
        });
        const opacity = () =>
            tree.root.find((v) => v.type === View && v.props.style?.direction === "ltr").props.style.opacity;
        const scroll = (y: number, size: number) =>
            act(() =>
                surface.onScroll!({
                    nativeEvent: {
                        contentOffset: { x: 0, y },
                        contentSize: { height: 1000, width: 320 },
                        layoutMeasurement: { height: size, width: 320 },
                    },
                } as never),
            );
        try {
            act(() => {
                tree = TestRenderer.create(
                    <LegendList
                        alignItemsAtEnd
                        data={Array.from({ length: 20 }, (_, i) => i)}
                        estimatedItemSize={50}
                        getFixedItemSize={(item) => (mode === "fixed" || item % 2 === 0 ? 50 : undefined)}
                        initialScrollIndex={{ index: 19, viewPosition: 1 }}
                        keyExtractor={String}
                        maintainScrollAtEnd
                        recycleItems
                        renderItem={() => null}
                        renderScrollComponent={(props) => <Host {...props} />}
                        showImmediately={mode === "immediate"}
                    />,
                );
            });
            if (mode !== "mixed") {
                expect(opacity()).toBe(1);
                return;
            }
            expect(writes.at(-1)).toBe(700);
            expect(surface.contentOffset?.y).toBe(700);
            expect(opacity()).toBe(0);
            // A pinned banner shrinks the host before onLayout delivers its new height.
            hostHeight = 252;
            scroll(700, 300);
            expect(opacity()).toBe(0);
            expect(writes.at(-1)).toBe(748);
            expect(surface.contentOffset?.y).toBe(748);
            scroll(748, 252);
            expect(opacity()).toBe(1);
            expect(surface.contentOffset?.y).toBe(748);
        } finally {
            act(() => tree?.unmount());
            clock.restore();
            Object.assign(Platform, { OS: system });
        }
    },
);

test.each([
    [{ initialScrollAtEnd: true }, 10000 - Dimensions.get("window").height],
    [{ estimatedListSize: { height: 320, width: 300 }, initialScrollAtEnd: true }, 9680],
    [{ initialScrollIndex: 40 }, 4000],
    [{ initialScrollOffset: 123 }, 123],
] as const)("seeds the iOS scroll host before layout for %p", (initial, offset) => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    {...initial}
                    data={Array.from({ length: 100 }, (_, i) => i)}
                    estimatedItemSize={100}
                    renderItem={() => null}
                />,
            );
        });
        expect(tree.root.findByType(ScrollView).props.contentOffset).toEqual({ x: 0, y: offset });
    } finally {
        act(() => tree?.unmount());
        Object.assign(Platform, { OS: system });
    }
});

test.each([
    { initialScrollIndex: 5 },
    { initialScrollAtEnd: true, maintainScrollAtEnd: false },
    { initialScrollIndex: { index: 19, viewPosition: 1 }, maintainScrollAtEnd: { animated: true } },
    { initialScrollAtEnd: true, maintainScrollAtEnd: { on: { layout: false } } },
])("does not request a native opening correction for %p", (options) => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    let controller!: SynchronousScrollControllerProps;
    function Controller(props: SynchronousScrollControllerProps) {
        controller = props;
        return null;
    }
    const list = motionList(
        { ...options, synchronous: { getController: () => Controller, getOpening: synchronousScroll.getOpening } },
        false,
    );
    try {
        expect(controller.initialPlacement?.follow).not.toBe(true);
    } finally {
        list.unmount();
        Object.assign(Platform, { OS: system });
    }
});

test.each([
    [748, 1000, 252, false],
    [748.25, 1000, 252, false],
    [748, 1048, 300, true],
    [748, 1000, 300, true],
    [748, 1048, 252, true],
    [700, 1000, 252, true],
] as const)(
    "checks the synchronous resize receipt at %p for extent %p and height %p",
    (offset, extent, height, write) => {
        const system = Platform.OS;
        Object.assign(Platform, { OS: "ios" });
        const list = motionList({
            initialScrollIndex: { index: 19, viewPosition: 1 },
            synchronous: { getController: () => () => null, getOpening: synchronousScroll.getOpening },
        });
        try {
            act(() => {
                list.resize(252);
                list.scroll(offset, extent, height);
            });
            expect(list.writes).toEqual(write ? [748] : []);
            expect(list.ref.current!.getState().scroll).toBe(748);
        } finally {
            list.unmount();
            Object.assign(Platform, { OS: system });
        }
    },
);

test.each([200, 300, 500])("lands seeded fixed rows when the iOS height estimate is %p", (estimate) => {
    const os = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    const list = motionList(
        {
            estimatedListSize: { height: estimate, width: 300 },
            initialScrollAtEnd: true,
            synchronous: { getController: () => () => null, getOpening: synchronousScroll.getOpening },
        },
        false,
    );
    try {
        // UIKit can retain the first contentOffset when Fabric mounts the measured rows and reveals them together.
        expect(list.openingWrites).toEqual(estimate === 300 ? [] : [700]);
        expect(list.ref.current!.getState().scroll).toBe(700);
        list.resize(300);
        expect(list.writes).toEqual([]);
    } finally {
        list.unmount();
        Object.assign(Platform, { OS: os });
    }
});

test.each([300, 500])("waits for the real %p-point host before revealing seeded fixed rows", (height) => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    let controller!: SynchronousScrollControllerProps;
    const events: string[] = [];
    const rendered = new Set<number>();
    function Controller(props: SynchronousScrollControllerProps) {
        controller = props;
        return null;
    }
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={Array.from({ length: 20 }, (_, i) => i)}
                    estimatedListSize={{ height: 500, width: 300 }}
                    getFixedItemSize={() => 50}
                    initialScrollAtEnd
                    onLoad={() => events.push("load")}
                    onReady={() => events.push("ready")}
                    ref={ref}
                    renderItem={({ index }) => {
                        rendered.add(index);
                        return null;
                    }}
                    synchronous={{ getController: () => Controller, getOpening: synchronousScroll.getOpening }}
                />,
            );
        });
        const host = tree.root.findByType(ScrollView);
        const opacity = () =>
            tree.root.find((node) => node.props.nativeID === "legend-list-sync-row-layer").props.style.opacity;
        expect(rendered.has(19)).toBe(true);
        expect(opacity()).toBe(0);
        expect(controller.initialPlacement?.pending).not.toBe(true);
        expect(events).toEqual([]);
        const layout = (size: number) =>
            act(() => host.props.onLayout({ nativeEvent: { layout: { height: size, width: 300 } } }));
        layout(0);
        expect(opacity()).toBe(0);
        expect(events).toEqual([]);
        layout(height);
        expect(ref.current!.getState().scroll).toBe(1000 - height);
        expect(host.props.contentOffset.y).toBe(1000 - height);
        expect(opacity()).toBe(1);
        layout(height);
        expect(events).toEqual(["load", "ready"]);
    } finally {
        act(() => tree?.unmount());
        Object.assign(Platform, { OS: system });
    }
});

test.each(["ListHeaderComponent", "ListFooterComponent"] as const)(
    "does not confirm fixed rows before measuring %s",
    (edge) => {
        const system = Platform.OS;
        Object.assign(Platform, { OS: "ios" });
        const placements: SynchronousScrollControllerProps["initialPlacement"][] = [];
        function Controller(props: SynchronousScrollControllerProps) {
            placements.push(props.initialPlacement);
            return null;
        }
        const Edge = () => <View style={{ height: 32 }} />;
        const list = motionList(
            {
                [edge]: Edge,
                initialScrollAtEnd: true,
                synchronous: { getController: () => Controller, getOpening: synchronousScroll.getOpening },
            },
            false,
        );
        try {
            expect(placements.length).toBeGreaterThan(0);
            expect(placements.some((request) => request?.pending)).toBe(false);
            list.measureEdge(Edge, 32);
            expect(placements.filter((request) => request?.pending).map((request) => request?.content)).toContain(1032);
            expect(placements.some((request) => request?.pending && request.content !== 1032)).toBe(false);
        } finally {
            list.unmount();
            Object.assign(Platform, { OS: system });
        }
    },
);

test("ignores the estimated iOS end until fixed rows reach the measured host end", () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    const list = motionList(
        {
            estimatedListSize: { height: 500, width: 300 },
            initialScrollAtEnd: true,
            synchronous: { getController: () => () => null, getOpening: synchronousScroll.getOpening },
        },
        false,
    );
    try {
        expect(list.ref.current!.getState().scroll).toBe(700);
        list.scroll(500);
        expect(list.ref.current!.getState().scroll).toBe(700);
        list.scroll(700);
        list.run("onScrollBeginDrag", 700);
        list.scroll(500);
        expect(list.ref.current!.getState().scroll).toBe(500);
    } finally {
        list.unmount();
        Object.assign(Platform, { OS: system });
    }
});

test("Android samples a synchronous fixed opening until the host confirms it", () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    const clock = installFakeClock();
    let tree: ReactTestRenderer | undefined;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={Array.from({ length: 40 }, (_, i) => i)}
                    getFixedItemSize={() => 50}
                    initialScrollIndex={10}
                    keyExtractor={String}
                    renderItem={() => null}
                    synchronous={{ getController: () => () => null }}
                />,
            );
        });
        const host = () => tree!.root.findByType(ScrollView).props;
        const layout = { height: 300, width: 320 };
        act(() => host().onLayout({ nativeEvent: { layout } }));
        expect(host().onScroll).toBeFunction();
        act(() =>
            host().onScroll({
                nativeEvent: {
                    contentOffset: { x: 0, y: 500 },
                    contentSize: { height: 2000, width: 320 },
                    layoutMeasurement: layout,
                },
            }),
        );
        act(() => clock.advance(32));
        expect(host().onScroll).toBeUndefined();
    } finally {
        act(() => tree?.unmount());
        clock.restore();
        Object.assign(Platform, { OS: system });
    }
});

test("updates the synchronous opening target when the host resizes", () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    let controller!: SynchronousScrollControllerProps;
    function Controller(props: SynchronousScrollControllerProps) {
        controller = props;
        return null;
    }
    const list = motionList({
        initialScrollIndex: { index: 19, viewPosition: 1 },
        synchronous: { getController: () => Controller, getOpening: synchronousScroll.getOpening },
    });
    try {
        expect(controller.initialPlacement).toMatchObject({ content: 1000, follow: true, height: 300, offset: 700 });
        act(() => list.resize(252));
        expect(list.ref.current!.getState().scroll).toBe(748);
        expect(controller.initialPlacement).toMatchObject({ content: 1000, follow: true, height: 252, offset: 748 });
    } finally {
        list.unmount();
        Object.assign(Platform, { OS: system });
    }
});

test("ignores the old iOS end after measuring rows and follows the opening resize without animation", () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    const list = motionList({
        initialScrollIndex: { index: 19, viewPosition: 1 },
        maintainScrollAtEnd: { animated: true },
    });
    try {
        list.scroll(741, 1041);
        expect(list.ref.current!.getState().scroll).toBe(700);
        list.scroll(700);
        act(() => list.resize(252));
        expect(list.writes.at(-1)).toBe(748);
        expect(list.animations.at(-1)).toBe(false);
    } finally {
        list.unmount();
        Object.assign(Platform, { OS: system });
    }
});

test("a subpixel adjustment to the initial target does not block subsequent native movement", () => {
    const list = motionList({ initialScrollIndex: { index: 10, viewPosition: 0.0001 } }, false);
    try {
        const y = list.ref.current!.getState().scroll;
        list.scroll(y);
        act(() => list.resize(301));
        const placed = list.ref.current!.getState().scroll;
        expect(Math.abs(placed - y)).toBeGreaterThan(0);
        expect(Math.abs(placed - y)).toBeLessThan(0.001);
        expect(list.writes).toEqual([]);
        list.scroll(310, 1000, 301);
        expect(list.ref.current!.getState().scroll).toBe(310);
    } finally {
        list.unmount();
    }
});

test("keeps the pending initial chat offset through a resize and stale native scroll events", () => {
    const list = motionList({ initialScrollIndex: { index: 19, viewPosition: 1 } });
    try {
        act(() => {
            list.resize(252);
            list.scroll(700.3);
            list.scroll(706);
            list.scroll(700.3);
        });
        expect(list.writes.at(-1)).toBe(748);
        expect(list.ref.current!.getState().scroll).toBe(748);
        list.run("onScrollBeginDrag");
        list.scroll(600);
        expect(list.ref.current!.getState().scroll).toBe(600);
    } finally {
        list.unmount();
    }
});

test.each([
    [19524500, 19524501.00002, true],
    [19524510, 19524501.00002, false],
    [19524500, 19524504, false],
    [24500, 24501.00002, false],
] as const)("checks a rounded initial iOS end at native height %p against %p", (content, total, landed) => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    const clock = installFakeClock();
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    const height = 661 + 1 / 3;
    const count = 100;
    const rows = measureViews(() => total / count);
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={Array.from({ length: count }, (_, i) => i)}
                    estimatedItemSize={total / count}
                    initialScrollAtEnd
                    maintainScrollAtEnd
                    ref={ref}
                    renderItem={() => null}
                />,
                rows,
            );
        });
        const host = tree.root.findByType(ScrollView);
        act(() => host.props.onLayout({ nativeEvent: { layout: { height, width: 300 } } }));
        const layer = () => tree.root.find((v) => v.type === View && v.props.style?.direction === "ltr").props.style;
        expect(layer().opacity).toBe(0);
        const target = ref.current!.getState().scroll;
        expect(target).toBeCloseTo(total - height);
        const scroll = (y: number) =>
            act(() =>
                host.props.onScroll({
                    nativeEvent: {
                        contentOffset: { x: 0, y },
                        contentSize: { height: content, width: 300 },
                        layoutMeasurement: { height, width: 300 },
                    },
                }),
            );
        scroll((content < 100000 ? 24500 : 19524500) - height);
        expect(layer().opacity).toBe(Number(landed));
        expect(ref.current!.getState().scroll).toBe(target);
        scroll(target);
        expect(layer().opacity).toBe(1);
    } finally {
        act(() => tree?.unmount());
        rows.restore();
        clock.restore();
        Object.assign(Platform, { OS: system });
    }
});

test("keeps an iOS opening hidden until measured rows fill the screen", () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    const clock = installFakeClock();
    const ref = React.createRef<Handle>();
    let size: number | undefined;
    const rows = measureViews(() => size);
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={Array.from({ length: 100 }, (_, i) => i)}
                    estimatedItemSize={800}
                    initialScrollAtEnd
                    ref={ref}
                    renderItem={() => null}
                />,
                rows,
            );
        });
        const host = tree.root.findByType(ScrollView);
        act(() => host.props.onLayout({ nativeEvent: { layout: { height: 700, width: 300 } } }));
        const layer = () => tree.root.find((v) => v.type === View && v.props.style?.direction === "ltr").props.style;
        // The estimated last row covers the screen, and iOS reports the offset before the row has a size.
        const { contentLength, scroll } = ref.current!.getState();
        act(() =>
            host.props.onScroll({
                nativeEvent: {
                    contentOffset: { x: 0, y: scroll },
                    contentSize: { height: contentLength, width: 300 },
                    layoutMeasurement: { height: 700, width: 300 },
                },
            }),
        );
        expect(layer().opacity).toBe(0);
    } finally {
        act(() => tree?.unmount());
        rows.restore();
        clock.restore();
        Object.assign(Platform, { OS: system });
    }
});

test("keeps a followed initial end hidden on its window while iOS drops the write and reports the top", () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    const clock = installFakeClock();
    const rows = measureViews(() => 180);
    const ref = React.createRef<Handle>();
    const rendered = new Set<number>();
    const writes: number[] = [];
    let surface!: ScrollViewProps;
    const Host = React.forwardRef((props: ScrollViewProps, forwarded) => {
        surface = props;
        React.useImperativeHandle(forwarded, () => ({ scrollTo: ({ y }: { y: number }) => writes.push(y) }));
        return <View>{props.children}</View>;
    });
    let tree!: ReactTestRenderer;
    const scroll = (y: number, top = 0) =>
        act(() =>
            surface.onScroll!({
                nativeEvent: {
                    contentInset: { bottom: 0, left: 0, right: 0, top },
                    contentOffset: { x: 0, y },
                    contentSize: { height: ref.current!.getState().contentLength, width: 300 },
                    layoutMeasurement: { height: 700, width: 300 },
                },
            } as never),
        );
    const frames = (n: number) => {
        for (let i = 0; i < n; i++) act(() => clock.advance(16));
    };
    const layer = () => tree.root.find((v) => v.type === View && v.props.style?.direction === "ltr").props.style;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    alignItemsAtEnd
                    data={Array.from({ length: 190 }, (_, i) => i)}
                    estimatedItemSize={180}
                    initialScrollAtEnd
                    keyExtractor={String}
                    maintainScrollAtEnd
                    maintainVisibleContentPosition
                    ref={ref}
                    renderItem={({ index }) => {
                        rendered.add(index);
                        return null;
                    }}
                    renderScrollComponent={(props) => <Host {...props} />}
                />,
                rows,
            );
        });
        act(() => surface.onLayout!({ nativeEvent: { layout: { height: 700, width: 300 } } } as never));
        frames(6);
        const end = ref.current!.getState().scroll;
        expect(writes).toContain(end);
        // A keyboard inset retries the end. Native, still at the top, reports the top inset first.
        act(() => ref.current!.reportContentInset({ bottom: 106 }));
        scroll(106, 106);
        frames(4);
        expect(layer().opacity).toBe(0);
        expect(ref.current!.getState().scroll).toBe(end + 106);
        // The retry lands.
        scroll(end + 106, 106);
        expect(layer().opacity).toBe(1);
        expect(ref.current!.getState().scroll).toBe(end + 106);
        expect(Math.min(...rendered)).toBeGreaterThan(180);
    } finally {
        act(() => tree?.unmount());
        rows.restore();
        clock.restore();
        Object.assign(Platform, { OS: system });
    }
});

test.each([690, 400])("retains a released gesture at %i through Suspense until native motion settles", (offset) => {
    const clock = installFakeClock();
    const list = motionList();
    try {
        list.run("onScrollBeginDrag");
        list.scroll(offset);
        list.run("onScrollEndDrag");
        list.run("onMomentumScrollBegin");
        list.grow(3);
        list.grow(3, true);
        act(() => clock.advance(900));
        expect(list.writes).toEqual([]);
        list.grow(3);
        act(() => clock.advance(160));
        expect(list.writes).toEqual(offset === 690 ? [850] : []);
        expect(list.ref.current!.getState().scroll).toBe(offset === 690 ? 850 : 400);
    } finally {
        list.unmount();
        clock.restore();
    }
});

test("restores the committed end when a captured ref was used while hidden", async () => {
    const list = motionList();
    try {
        const handle = list.ref.current!;
        list.grow(0, true);
        await handle.scrollToOffset({ animated: false, offset: 400 });
        expect(list.writes).toEqual([]);
        list.grow(0);
        expect(list.writes).toEqual([700]);
        expect(handle.getState().scroll).toBe(700);
    } finally {
        list.unmount();
    }
});

test.each(["onScrollBeginDrag", "onScrollToTop"])("cancels a queued iOS end animation on %s", async (event) => {
    const os = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    const clock = installFakeClock();
    const list = motionList();
    try {
        list.scroll(200);
        let done = false;
        act(() => {
            void list.ref.current!.scrollToEnd({ animated: true }).then(() => {
                done = true;
            });
        });
        list.run(event);
        act(() => clock.advance(250));
        await Promise.resolve();
        expect(list.writes).toEqual([]);
        expect(done).toBe(true);
    } finally {
        list.unmount();
        clock.restore();
        Object.assign(Platform, { OS: os });
    }
});

test.each(["ios", "android"])("%s follows mid-flick growth once even if momentum ends twice", (os) => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: os });
    const clock = installFakeClock();
    let callbacks = 0;
    const list = motionList({ onScroll: () => callbacks++ });
    try {
        callbacks = 0;
        list.run("onScrollBeginDrag");
        list.scroll(500);
        list.run("onScrollEndDrag", 500);
        list.run("onMomentumScrollBegin");
        list.grow(3);
        list.run("onMomentumScrollEnd", 680);
        expect(list.ref.current!.getState().scroll).toBe(680);
        expect(callbacks).toBe(1);
        expect(list.writes).toEqual([]);
        list.run("onMomentumScrollEnd", 680);
        act(() => clock.advance(50));
        expect(list.writes).toEqual([850]);
    } finally {
        list.unmount();
        clock.restore();
        Object.assign(Platform, { OS: system });
    }
});

test("forwards an explicit near-end write once even when native already reported the offset", async () => {
    const clock = installFakeClock();
    const list = motionList();
    try {
        list.run("onScrollBeginDrag");
        list.scroll(690);
        list.run("onScrollEndDrag", 690);
        let done = false;
        act(() => {
            void list.ref.current!.scrollToOffset({ animated: false, offset: 690 }).then(() => {
                done = true;
            });
        });
        act(() => clock.advance(150));
        await Promise.resolve();
        expect(done).toBe(true);
        expect(list.writes).toEqual([690]);
        list.grow(2);
        expect(list.writes).toEqual([690, 800]);
    } finally {
        list.unmount();
        clock.restore();
    }
});

test.each(["land", "drag", "animate"])("defers the buffer below a distant iOS jump until %s", (action) => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    const clock = installFakeClock();
    const list = motionList({}, false);
    try {
        const ref = list.ref.current!;
        act(() => clock.advance(200));
        act(() => {
            void ref.scrollToOffset({ animated: false, offset: 600 });
        });
        // The rows just above mount with the jump, so they can't move it when they measure.
        const jump = ref.getState();
        expect(jump).toMatchObject({ endBuffered: jump.end, start: 12 });
        expect(jump.startBuffered).toBeLessThan(12);
        if (action === "land") {
            list.scroll(600);
            list.scroll(600);
            act(() => clock.advance(32));
            expect(ref.getState().endBuffered).toBeGreaterThan(jump.endBuffered);
            expect(ref.getState().start).toBe(12);
        } else if (action === "animate") {
            act(() => {
                void ref.scrollToOffset({ animated: true, offset: 200 });
            });
            expect(ref.getState().startBuffered).toBeLessThan(12);
        } else {
            list.run("onScrollBeginDrag", 0);
            expect(ref.getState().startBuffered).toBe(0);
            expect(ref.getState().endBuffered).toBeGreaterThan(6);
        }
    } finally {
        list.unmount();
        clock.restore();
        Object.assign(Platform, { OS: system });
    }
});

test.each(["index", "offset", "received", "cancel", "end"])(
    "retries a dropped instant iOS jump once unless it settled or was canceled (%s)",
    async (mode) => {
        const system = Platform.OS;
        Object.assign(Platform, { OS: "ios" });
        const clock = installFakeClock();
        const list = motionList({}, false);
        try {
            list.scroll(0);
            const ref = list.ref.current!;
            let finished = false;
            act(() => {
                const request =
                    mode === "end"
                        ? ref.scrollToEnd({ animated: false })
                        : mode === "index"
                          ? ref.scrollToIndex({ animated: false, index: 12 })
                          : ref.scrollToOffset({ animated: false, offset: 600 });
                void request.then(() => {
                    finished = true;
                });
            });
            if (mode === "received") list.scroll(600);
            if (mode === "cancel") act(() => ref.cancelScroll());
            const y = mode === "end" ? 700 : 600;
            act(() => clock.advance(499));
            expect(list.writes).toEqual([y]);
            act(() => clock.advance(1));
            const expected = mode === "index" || mode === "offset" ? [y, y] : [y];
            expect(list.writes).toEqual(expected);
            if (mode === "index") list.scroll(y);
            act(() => clock.advance(1200));
            await Promise.resolve();
            expect(finished).toBe(true);
            expect(list.writes).toEqual(expected);
        } finally {
            list.unmount();
            clock.restore();
            Object.assign(Platform, { OS: system });
        }
    },
);

test.each(["missing", "received", "drag"])("recovers an unacknowledged Android chat mount (%s)", (mode) => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    const clock = installFakeClock();
    const list = motionList({ getFixedItemSize: undefined, initialScrollAtEnd: true }, false);
    try {
        list.extent(1000);
        if (mode === "received") list.scroll(700);
        if (mode === "drag") list.run("onScrollBeginDrag");
        act(() => clock.advance(64));
        expect(list.writes).toEqual(mode === "missing" ? [700] : []);
    } finally {
        list.unmount();
        clock.restore();
        Object.assign(Platform, { OS: system });
    }
});

test.each([false, true])(
    "retries a fixed Android index until the vertical offset is reported (seeded %p)",
    (seeded) => {
        const system = Platform.OS;
        Object.assign(Platform, { OS: "android" });
        const clock = installFakeClock();
        const list = motionList(
            {
                estimatedListSize: seeded ? { height: 300, width: 300 } : undefined,
                initialScrollIndex: 10,
                maintainScrollAtEnd: false,
            },
            false,
        );
        try {
            list.extent(1000);
            act(() => clock.advance(48));
            // Neither a late event from before the nudge nor a rounded one from it cancels the final write.
            list.scroll(500);
            list.scroll(Math.round(list.writes[0] * 2.5) / 2.5);
            act(() => clock.advance(16));
            expect(list.writes[1]).toBe(500);
            list.scroll(500);
        } finally {
            list.unmount();
            clock.restore();
            Object.assign(Platform, { OS: system });
        }
    },
);

test("retries a dropped Android opening when the same rows refresh before the first layout", () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    const clock = installFakeClock();
    let surface!: ScrollViewProps;
    let tree!: ReactTestRenderer;
    const writes: number[] = [];
    const Host = React.forwardRef((props: ScrollViewProps, ref) => {
        surface = props;
        React.useImperativeHandle(ref, () => ({ scrollTo: ({ y }: { y: number }) => writes.push(y) }));
        return null;
    });
    const app = () => (
        <LegendList
            data={Array.from({ length: 20 }, (_, i) => i)}
            estimatedListSize={{ height: 300, width: 300 }}
            getFixedItemSize={() => 50}
            initialScrollIndex={10}
            keyExtractor={String}
            renderItem={() => null}
            renderScrollComponent={(props) => <Host {...props} />}
        />
    );
    try {
        act(() => {
            tree = TestRenderer.create(app());
        });
        act(() => tree.update(app()));
        act(() => surface.onLayout!({ nativeEvent: { layout: { height: 300, width: 300 } } } as never));
        act(() => surface.onContentSizeChange!(300, 1000));
        act(() => clock.advance(64));
        expect(writes).toEqual([498, 500]);
    } finally {
        act(() => tree?.unmount());
        clock.restore();
        Object.assign(Platform, { OS: system });
    }
});

test("an animated scroll from the first layout replaces an Android opening", () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    const clock = installFakeClock();
    const ref = React.createRef<Handle>();
    let surface!: ScrollViewProps;
    let tree!: ReactTestRenderer;
    const writes: { animated?: boolean; y: number }[] = [];
    const Host = React.forwardRef((props: ScrollViewProps, forwarded) => {
        surface = props;
        React.useImperativeHandle(forwarded, () => ({
            scrollTo: ({ animated, y }: { animated?: boolean; y: number }) => writes.push({ animated, y }),
        }));
        return null;
    });
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={Array.from({ length: 20 }, (_, i) => i)}
                    estimatedListSize={{ height: 300, width: 300 }}
                    getFixedItemSize={() => 50}
                    initialScrollIndex={10}
                    keyExtractor={String}
                    onLayout={() => void ref.current!.scrollToOffset({ animated: true, offset: 600 })}
                    ref={ref}
                    renderItem={() => null}
                    renderScrollComponent={(props) => <Host {...props} />}
                />,
            );
        });
        act(() => surface.onLayout!({ nativeEvent: { layout: { height: 300, width: 300 } } } as never));
        act(() => surface.onContentSizeChange!(300, 1000));
        act(() => clock.advance(80));
        expect(writes).toEqual([{ animated: true, y: 600 }]);
    } finally {
        act(() => tree?.unmount());
        clock.restore();
        Object.assign(Platform, { OS: system });
    }
});

test("retries a dropped Android opening when the same rows refresh first", () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    const clock = installFakeClock();
    const list = motionList({ initialScrollIndex: 10, maintainScrollAtEnd: false }, false);
    try {
        list.extent(1000);
        list.grow(0);
        act(() => clock.advance(64));
        expect(list.writes).toEqual([498, 500]);
    } finally {
        list.unmount();
        clock.restore();
        Object.assign(Platform, { OS: system });
    }
});

test("waits for Android to mount keyboard padding before following the end", () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    const clock = installFakeClock();
    const list = motionList();
    try {
        list.extent(1000);
        act(() => list.ref.current!.reportContentInset({ bottom: 180 }));
        act(() => clock.advance(16));
        expect(list.writes).toEqual([]);
        list.extent(1180);
        act(() => clock.advance(16));
        expect(list.writes).toEqual([880]);
        list.scroll(880, 1180);
        expect(list.ref.current!.getState().distanceFromEnd).toBe(0);
    } finally {
        list.unmount();
        clock.restore();
        Object.assign(Platform, { OS: system });
    }
});

test.each(["superseded", "retargeted", "missing"])(
    "waits for a usable Android extent before committing an end jump (%s)",
    async (mode) => {
        const saved = Platform.OS;
        Object.assign(Platform, { OS: "android" });
        const clock = installFakeClock();
        const first: number[] = [];
        const list = motionList(
            { maintainScrollAtEnd: false, onFirstVisibleItemChanged: ({ index }) => first.push(index) },
            false,
        );
        try {
            list.extent(1000);
            list.grow(4);
            first.length = 0;
            let done = false;
            act(() => {
                void list.ref.current!.scrollToEnd({ animated: false, viewOffset: 50 }).then(() => {
                    done = true;
                });
            });
            if (mode !== "missing") {
                list.extent(1200);
                if (mode === "retargeted") list.grow(6);
                else list.extent(1000);
            }
            act(() => clock.advance(64));
            await Promise.resolve();
            expect(done).toBe(false);
            expect(first).toEqual([]);
            expect(list.writes).toEqual([]);
            const height = mode === "retargeted" ? 1300 : 1200;
            if (mode !== "missing") list.extent(height);
            act(() => clock.advance(mode === "missing" ? 450 : 32));
            expect(list.writes).toEqual([height - 350]);
            list.scroll(height - 350, height);
            act(() => clock.advance(64));
            await Promise.resolve();
            expect(first).toEqual([(height - 350) / 50]);
            expect(done).toBe(true);
        } finally {
            list.unmount();
            clock.restore();
            Object.assign(Platform, { OS: saved });
        }
    },
);

test.each(["ios", "android"])("follows the end when native content length arrives after the append on %s", (os) => {
    const saved = Platform.OS;
    Object.assign(Platform, { OS: os });
    const clock = installFakeClock();
    const list = motionList();
    try {
        list.extent(1000);
        list.grow(2);
        act(() => clock.advance(64));
        expect(list.writes).toEqual(os === "android" ? [] : [800]);
        list.extent(1100);
        act(() => clock.tick());
        const writes = os === "android" ? [800] : [800, 800];
        expect(list.writes).toEqual(writes);
        list.scroll(800, 1100);
        act(() => clock.advance(600));
        expect(list.writes).toEqual(writes);
    } finally {
        list.unmount();
        clock.restore();
        Object.assign(Platform, { OS: saved });
    }
});

test.each(["ios", "android"])("%s confirms a new end write, not the one before it", (os) => {
    const saved = Platform.OS;
    Object.assign(Platform, { OS: os });
    const clock = installFakeClock();
    const list = motionList({ getFixedItemSize: undefined });
    const wait = (ms: number) => act(() => clock.advance(ms));
    try {
        list.extent(1000);
        list.grow(4);
        list.extent(1200);
        wait(32);
        // The report is 100 short of the end. Its check is due after the next write.
        list.scroll(800, 1200);
        wait(80);
        act(() => list.ref.current!.setItemSize("23", { height: 65, width: 300 }));
        list.extent(1215);
        wait(48);
        list.scroll(900, 1215);
        wait(300);
        expect(list.ref.current!.getState().scroll).toBe(915);
        expect(list.writes.at(-1)).toBe(915);
    } finally {
        list.unmount();
        clock.restore();
        Object.assign(Platform, { OS: saved });
    }
});

test("iOS keeps following the end when it reports an older offset before an end write lands", () => {
    const saved = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    const clock = installFakeClock();
    const list = motionList({ getFixedItemSize: undefined });
    const resize = (index: number, height: number) =>
        act(() => list.ref.current!.setItemSize(String(index), { height, width: 300 }));
    try {
        list.grow(4);
        list.extent(1200);
        expect(list.writes.at(-1)).toBe(900);
        list.scroll(700, 1200);
        resize(23, 150);
        list.scroll(900, 1300);
        act(() => clock.advance(200));
        expect(list.writes.at(-1)).toBe(1000);
        list.scroll(1000, 1300);
        const writes = list.writes.length;
        act(() => clock.advance(500));
        expect(list.writes).toHaveLength(writes);
        // The reader can still leave the end.
        list.run("onScrollBeginDrag");
        list.scroll(700, 1300);
        list.run("onScrollEndDrag", 700);
        act(() => clock.advance(500));
        resize(23, 200);
        act(() => clock.advance(500));
        expect(list.writes).toHaveLength(writes);
    } finally {
        list.unmount();
        clock.restore();
        Object.assign(Platform, { OS: saved });
    }
});

test("Android still sends a waiting end write after the total changes by a rounding error", () => {
    const saved = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    const clock = installFakeClock();
    const list = motionList({ getFixedItemSize: undefined });
    try {
        list.extent(1000);
        list.grow(2);
        act(() => clock.advance(64));
        expect(list.writes).toEqual([]);
        const total = list.ref.current!.getState().contentLength;
        act(() => list.ref.current!.setItemSize("0", { height: 50 + 1e-9, width: 300 }));
        const next = list.ref.current!.getState().contentLength;
        expect(next).not.toBe(total);
        list.extent(next);
        act(() => clock.advance(64));
        expect(list.writes).toHaveLength(1);
        expect(list.writes[0]).toBeCloseTo(total - 300, 5);
    } finally {
        list.unmount();
        clock.restore();
        Object.assign(Platform, { OS: saved });
    }
});

test("native animation retries use time since the last progress even if the wall clock changes", async () => {
    const saved = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    const clock = installFakeClock();
    const now = spyOn(performance, "now").mockImplementation(() => clock.now);
    const wall = spyOn(Date, "now").mockReturnValue(1000);
    const list = motionList({ maintainScrollAtEnd: false }, false);
    try {
        list.scroll(0);
        let done = false;
        act(() => {
            void list.ref.current!.scrollToOffset({ animated: true, offset: 600 }).then(() => {
                done = true;
            });
        });
        wall.mockReturnValue(11000);
        act(() => clock.tick(100));
        expect(list.writes).toEqual([600]);
        list.scroll(240);
        act(() => clock.tick(499));
        expect(list.writes).toEqual([600]);
        act(() => clock.tick(1));
        expect(list.writes).toEqual([600, 600]);
        list.scroll(600);
        act(() => clock.tick());
        await Promise.resolve();
        expect(done).toBe(true);
    } finally {
        list.unmount();
        wall.mockRestore();
        now.mockRestore();
        clock.restore();
        Object.assign(Platform, { OS: saved });
    }
});

test("queues an instant command behind the Android animator and settles each request once", async () => {
    const saved = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    const clock = installFakeClock();
    const list = motionList({ maintainScrollAtEnd: false }, false);
    try {
        list.scroll(0);
        let settled = 0;
        act(() => {
            void list.ref.current!.scrollToOffset({ animated: true, offset: 600 }).then(() => settled++);
        });
        list.run("onMomentumScrollBegin");
        act(() => {
            void list.ref.current!.scrollToOffset({ animated: false, offset: 100 }).then(() => settled++);
        });
        list.scroll(250);
        act(() => clock.tick());
        await Promise.resolve();
        expect(list.writes).toEqual([600]);
        expect(settled).toBe(1);
        list.run("onMomentumScrollEnd");
        act(() => clock.tick());
        expect(list.writes).toEqual([600, 100]);
        list.scroll(100);
        act(() => clock.tick());
        await Promise.resolve();
        expect(settled).toBe(2);
    } finally {
        list.unmount();
        clock.restore();
        Object.assign(Platform, { OS: saved });
    }
});

for (const scenario of ["stable", "resized", "interrupted"] as const) {
    test(`Android animated jump limits scroll commands when the target is ${scenario}`, async () => {
        const saved = Platform.OS;
        Object.assign(Platform, { OS: "android" });
        const clock = installFakeClock();
        const list = motionList({ getFixedItemSize: () => undefined, maintainScrollAtEnd: false }, false);
        try {
            let done = false;
            list.scroll(0);
            act(() => {
                void list.ref.current!.scrollToIndex({ animated: true, index: 12 }).then(() => {
                    done = true;
                });
            });
            act(() => clock.tick());
            expect(list.writes).toEqual([600]);
            const changing = scenario !== "stable";
            for (const y of [120, 240, 360]) {
                list.scroll(y);
                if (changing) act(() => list.ref.current!.setItemSize("10", { height: 50 + y / 6, width: 300 }));
                act(() => clock.tick());
                expect(list.writes).toEqual([600]);
            }
            if (scenario === "interrupted") {
                list.run("onScrollBeginDrag", 360);
                list.scroll(220);
                list.run("onScrollEndDrag", 220);
            } else {
                list.scroll(600);
                act(() => clock.tick());
                if (changing) {
                    expect(list.writes).toEqual([600, 660]);
                    list.scroll(660);
                    act(() => clock.tick());
                }
            }
            await Promise.resolve();
            expect(done).toBe(true);
            act(() => clock.advance(2000));
            expect(list.writes).toEqual(scenario === "resized" ? [600, 660] : [600]);
            expect(list.animations.every(Boolean)).toBe(true);
            expect(list.ref.current!.getState().scroll).toBe(scenario === "interrupted" ? 220 : changing ? 660 : 600);
        } finally {
            list.unmount();
            clock.restore();
            Object.assign(Platform, { OS: saved });
        }
    });
}

test("jumps near the Android destination and animates natively to the updated end", async () => {
    const saved = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    const clock = installFakeClock();
    const motion: string[] = [];
    const list = motionList(
        {
            maintainScrollAtEnd: false,
            onMomentumScrollBegin: () => motion.push("begin"),
            onMomentumScrollEnd: () => motion.push("end"),
        },
        false,
    );
    try {
        list.grow(180);
        list.extent(10000);
        list.scroll(0, 10000);
        let done = false;
        act(() => {
            void list.ref.current!.scrollToEnd({ animated: true }).then(() => {
                done = true;
            });
        });
        expect(list.writes).toEqual([]);
        list.grow(184);
        list.extent(10200);
        // The new tail moves the approach viewport before the first command.
        act(() => clock.tick());
        expect(list.writes).toEqual([]);
        act(() => clock.tick());
        expect(list.writes).toEqual([9000, 9900]);
        expect(list.animations).toEqual([false, true]);
        list.scroll(9000, 10200);
        expect(done).toBe(false);
        list.scroll(9900, 10200);
        act(() => clock.tick());
        await Promise.resolve();
        expect(done).toBe(true);
        expect(motion).toEqual([]);
    } finally {
        list.unmount();
        clock.restore();
        Object.assign(Platform, { OS: saved });
    }
});

for (const exit of ["release", "momentum", "dropped", "away", "command", "unmount"]) {
    test(`resolves growth during native motion on ${exit}`, () => {
        const clock = installFakeClock();
        const list = motionList();
        try {
            list.run("onScrollBeginDrag");
            list.scroll(690);
            list.run("onScrollEndDrag");
            list.grow(2);
            act(() => clock.advance(99));
            expect(list.writes).toEqual([]);
            if (exit === "unmount") {
                list.unmount();
                act(() => clock.advance(1000));
                expect(list.writes).toEqual([]);
                return;
            }
            if (exit === "command") {
                act(() => {
                    void list.ref.current!.scrollToOffset({ animated: false, offset: 100 });
                });
            } else if (exit !== "release") {
                list.run("onMomentumScrollBegin");
                act(() => clock.advance(200));
                list.scroll(exit === "away" ? 300 : 680, 1100);
                list.grow(3);
                expect(list.writes).toEqual([]);
                if (exit !== "dropped") list.run("onMomentumScrollEnd");
            }
            act(() => clock.advance(1000));
            expect(list.writes).toEqual(
                exit === "command" ? [100] : exit === "away" ? [] : [exit === "release" ? 800 : 850],
            );
            expect(list.gestures()).toBe(1);
        } finally {
            if (exit !== "unmount") list.unmount();
            clock.restore();
        }
    });
}

test("reports only independent accessibility motion bursts across reader toggles and drag transitions", async () => {
    const original = AccessibilityInfo.addEventListener;
    let toggle!: (enabled: boolean) => void;
    let removed = false;
    AccessibilityInfo.addEventListener = ((_name: string, cb: typeof toggle) => {
        toggle = cb;
        return {
            remove() {
                removed = true;
            },
        };
    }) as typeof original;
    const clock = installFakeClock();
    const list = motionList();
    try {
        list.scroll(610);
        list.scroll(600);
        expect(list.gestures()).toBe(0);
        toggle(true);
        await Promise.resolve();
        list.scroll(590);
        list.scroll(580, 1010);
        expect(list.gestures()).toBe(0);
        list.scroll(550, 1010);
        list.scroll(540, 1010);
        expect(list.gestures()).toBe(1);
        list.scroll(560, 1010);
        expect(list.gestures()).toBe(2);
        list.run("onScrollBeginDrag");
        list.scroll(450);
        list.run("onScrollEndDrag");
        list.scroll(420);
        list.scroll(400);
        expect(list.gestures()).toBe(3);
        act(() => clock.advance(151));
        list.scroll(380);
        list.scroll(330);
        expect(list.gestures()).toBe(4);
        list.scroll(0);
        list.run("onScrollToTop");
        expect(list.gestures()).toBe(4);
        list.run("onScrollToTop");
        expect(list.gestures()).toBe(5);
        toggle(false);
        list.scroll(450);
        expect(list.gestures()).toBe(5);
    } finally {
        list.unmount();
        clock.restore();
        AccessibilityInfo.addEventListener = original;
    }
    expect(removed).toBe(true);
});

test("keeps keyboard-owned space out of the native layer and leaves opening motion to the controller", () => {
    let tree!: ReactTestRenderer;
    const ref = React.createRef<Handle>();
    const Extent = ({ children }: React.PropsWithChildren<{ committedSize: number }>) => <>{children}</>;
    const sizes: number[] = [];
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    anchoredEndSpace={{ anchorIndex: 18, onSizeChanged: (size) => sizes.push(size) }}
                    anchoredEndSpaceOwnerInternal="scroll"
                    contentExtentComponentInternal={Extent}
                    data={Array.from({ length: 20 }, (_, i) => i)}
                    estimatedItemSize={50}
                    getFixedItemSize={() => 50}
                    initialScrollAtEnd
                    keyExtractor={String}
                    maintainScrollAtEnd
                    ref={ref}
                    renderItem={() => null}
                />,
            );
        });
        const host = tree.root.findByType(ScrollView);
        act(() => host.props.onLayout({ nativeEvent: { layout: { height: 300, width: 300 } } }));
        const sample = () => {
            const s = ref.current!.getState();
            return [tree.root.findByType(Extent).props.committedSize, s.contentLength, s.scroll];
        };
        expect(host.props.anchoredEndSpaceOwnerInternal).toBeUndefined();
        expect(host.props.contentExtentComponentInternal).toBeUndefined();
        expect(sample()).toEqual([1000, 1200, 900]);
        const internal = ref.current as Handle & {
            reportContentInsetForScrollInternal: (value: { bottom: number }) => void;
        };
        act(() => internal.reportContentInsetForScrollInternal({ bottom: 350 }));
        expect(sample()).toEqual([1000, 1350, 900]);
        act(() => host.props.onScroll({ nativeEvent: { contentOffset: { y: 1050 } } }));
        expect(sample()).toEqual([1000, 1350, 1050]);
        // The controller can move past the reported inset when the keyboard exceeds the viewport.
        act(() => host.props.onScroll({ nativeEvent: { contentOffset: { y: 1059 } } }));
        expect(sample()).toEqual([1000, 1350, 1059]);
        act(() => ref.current!.reportContentInset({ bottom: 200 }));
        expect(sample()).toEqual([1000, 1200, 900]);
        expect(sizes).toEqual([200]);
    } finally {
        act(() => tree?.unmount());
    }
});

test.each([
    ["opening", 0, 750, undefined],
    ["opened", 2100, 700, undefined],
    ["scrolled away", 0, 300, 300],
    ["dragged a little and released", 0, 680, 680],
    ["sent to an offset near the end", 0, 680, "offset"],
    ["sent short of the end", 0, 680, "end"],
])("moves the initial end with a keyboard inset only while the list opens (%s)", (_, elapsed, position, left) => {
    let now = 0;
    const timers = installFakeClock();
    const clock = spyOn(performance, "now").mockImplementation(() => now);
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    anchoredEndSpaceOwnerInternal="scroll"
                    data={Array(20).fill(0)}
                    estimatedItemSize={50}
                    getFixedItemSize={() => 50}
                    initialScrollAtEnd
                    keyExtractor={(_item, index) => String(index)}
                    maintainScrollAtEnd
                    ref={ref}
                    renderItem={() => null}
                />,
            );
        });
        const host = tree.root.findByType(ScrollView);
        act(() => host.props.onLayout({ nativeEvent: { layout: { height: 300, width: 300 } } }));
        const scroll = (y: number) => act(() => host.props.onScroll({ nativeEvent: { contentOffset: { y } } }));
        scroll(700);
        now += elapsed;
        if (left === "offset") {
            act(() => void ref.current!.scrollToOffset({ animated: false, offset: 680 }));
            scroll(680);
        } else if (left === "end") {
            act(() => void ref.current!.scrollToEnd({ animated: false, viewOffset: 20 }));
            scroll(680);
            now += 200;
            act(() => timers.advance(200));
        } else if (left) {
            const at = (y: number) => ({ nativeEvent: { contentOffset: { y }, velocity: { y: 0 } } });
            act(() => host.props.onScrollBeginDrag(at(700)));
            scroll(left);
            act(() => host.props.onScrollEndDrag(at(left)));
            // Let the release settle.
            now += 200;
            act(() => timers.advance(200));
        }
        const internal = ref.current as Handle & {
            reportContentInsetForScrollInternal: (
                value: { bottom: number },
                options: { keepInitialScrollAtEnd: boolean },
            ) => void;
        };
        act(() => internal.reportContentInsetForScrollInternal({ bottom: 50 }, { keepInitialScrollAtEnd: true }));
        expect(ref.current!.getState().scroll).toBe(position);
        if (elapsed || left) return;
        // The controller can move past the reported inset when the keyboard exceeds the viewport.
        act(() => internal.reportContentInsetForScrollInternal({ bottom: 350 }, { keepInitialScrollAtEnd: true }));
        scroll(1059);
        expect(ref.current!.getState().scroll).toBe(1059);
    } finally {
        act(() => tree?.unmount());
        clock.mockRestore();
        timers.restore();
    }
});

test("issues a covered grid offset before an animated replacement in the same batch", () => {
    const saved = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    const clock = installFakeClock();
    const list = motionList({ numColumns: 2 }, false);
    try {
        list.extent(500);
        act(() => clock.advance(64));
        const ref = list.ref.current!;
        act(() => {
            void ref.scrollToOffset({ animated: false, offset: 20 });
            void ref.scrollToOffset({ animated: true, offset: 120 });
        });
        expect(list.writes).toEqual([20, 120]);
        list.scroll(120, 500);
        act(() => clock.advance(80));
        expect(ref.getState().scroll).toBe(120);
    } finally {
        list.unmount();
        clock.restore();
        Object.assign(Platform, { OS: saved });
    }
});

test.each([true, false])("retargets a queued iOS end only if native misses the growing tail (landed %p)", (landed) => {
    const saved = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    const clock = installFakeClock();
    const list = motionList({ numColumns: 2 }, false);
    try {
        list.extent(500);
        list.scroll(0, 500);
        act(() => {
            void list.ref.current!.scrollToEnd({ animated: true, viewOffset: 5 });
        });
        expect(list.writes).toEqual([]);
        list.scroll(10, 500);
        list.grow(2);
        list.extent(550);
        act(() => clock.tick());
        expect(list.writes).toEqual([195]);
        list.scroll(landed ? 245 : 195, 550);
        act(() => clock.advance(64));
        expect(list.writes).toEqual(landed ? [195] : [195, 245]);
    } finally {
        list.unmount();
        clock.restore();
        Object.assign(Platform, { OS: saved });
    }
});

test.each(["drag", "replace", "cancel", "unmount"])(
    "does not resume a long Android animation after %s",
    async (action) => {
        const saved = Platform.OS;
        Object.assign(Platform, { OS: "android" });
        const clock = installFakeClock();
        const list = motionList({ stickyHeaderIndices: [0, 10] }, false);
        try {
            list.grow(180);
            list.extent(10000);
            const ref = list.ref.current!;
            let done!: Promise<void>;
            act(() => {
                done = ref.scrollToOffset({ animated: true, offset: 9000 });
            });
            expect(list.writes).toEqual([]);
            if (action === "drag") list.run("onScrollBeginDrag");
            else if (action === "replace")
                act(() => {
                    void ref.scrollToOffset({ animated: false, offset: 500 });
                });
            else if (action === "cancel") act(() => ref.cancelScroll());
            else list.unmount();
            act(() => clock.advance(1000));
            await done;
            expect(list.writes).toEqual(action === "replace" ? [500] : []);
            expect(list.animations).not.toContain(true);
        } finally {
            if (action !== "unmount") list.unmount();
            clock.restore();
            Object.assign(Platform, { OS: saved });
        }
    },
);

test.each([true, false])(
    "starts a new animation at the last issued Android jump with an unsent replacement %p",
    (pending) => {
        const saved = Platform.OS;
        Object.assign(Platform, { OS: "android" });
        const clock = installFakeClock();
        const list = motionList({ stickyHeaderIndices: [0, 10, 15] }, false);
        try {
            const jump = (offset: number, animated = false) => {
                void list.ref.current!.scrollToOffset({ animated, offset });
            };
            act(() => jump(500));
            act(() => {
                if (pending) jump(100);
                jump(600, true);
            });
            list.scroll(500);
            for (let i = 0; i < 30; i++) act(() => clock.tick());
            expect(list.writes).toEqual([500, 600]);
            expect(list.animations).toEqual([false, true]);
        } finally {
            list.unmount();
            clock.restore();
            Object.assign(Platform, { OS: saved });
        }
    },
);

test("forwards momentum ends of gestures and requested scrolls, but not of the list's own writes", async () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    const clock = installFakeClock();
    const ends: number[] = [];
    const list = motionList({
        getFixedItemSize: undefined,
        onMomentumScrollEnd: (e) => ends.push(e.nativeEvent.contentOffset.y),
    });
    // Fabric reports a momentum end for every instant write.
    const report = () => {
        for (const y of list.writes.splice(0)) {
            list.scroll(y);
            list.run("onMomentumScrollEnd", y);
        }
    };
    try {
        report();
        ends.length = 0;
        list.grow(6);
        list.extent(1300);
        for (let i = 0; i < 30; i++) act(() => clock.tick());
        expect(list.writes).toContain(1000);
        report();
        expect(ends).toEqual([]);

        act(() => void list.ref.current!.scrollToOffset({ animated: false, offset: 400 }));
        report();
        expect(ends).toEqual([400]);
        // A scroll that the system animates, such as VoiceOver paging, has no beginning.
        list.run("onMomentumScrollEnd", 700);
        expect(ends).toEqual([400, 700]);
        // A gesture can stop where the list wrote before.
        list.run("onScrollBeginDrag", 700);
        list.run("onMomentumScrollBegin", 900);
        list.run("onMomentumScrollEnd", 1000);
        expect(ends).toEqual([400, 700, 1000]);
    } finally {
        list.unmount();
        clock.restore();
        Object.assign(Platform, { OS: system });
    }
});

test("forwards only native Android momentum events, including on interruption", async () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    const clock = installFakeClock();
    const events: string[] = [];
    const list = motionList({
        onMomentumScrollBegin: (e) => events.push(`begin ${e.nativeEvent.contentOffset.y}`),
        onMomentumScrollEnd: (e) => events.push(`end ${e.nativeEvent.contentOffset.y}`),
        stickyHeaderIndices: [0, 10],
    });
    try {
        let done!: Promise<void>;
        act(() => {
            done = list.ref.current!.scrollToOffset({ animated: true, offset: 250 });
        });
        expect(list.animations).toEqual([true]);
        list.scroll(654);
        expect(events).toEqual([]);
        list.run("onMomentumScrollBegin", 654);
        list.scroll(615);
        act(() => list.ref.current!.cancelScroll());
        await done;
        expect(events).toEqual(["begin 654"]);
        list.run("onMomentumScrollEnd", 517);
        expect(events).toEqual(["begin 654", "end 517"]);
        expect(list.gestures()).toBe(0);
    } finally {
        list.unmount();
        clock.restore();
        Object.assign(Platform, { OS: system });
    }
});

for (const action of ["drag", "record", "scroll"])
    test(`opens waitForInteraction from ${action} once`, () => {
        const seen: number[][] = [];
        const list = motionList(
            {
                onViewableItemsChanged: ({ viewableItems }) => seen.push(viewableItems.map((v) => v.index)),
                viewabilityConfig: { itemVisiblePercentThreshold: 50, waitForInteraction: true },
            },
            false,
        );
        try {
            expect(seen).toEqual([]);
            if (action === "drag") list.run("onScrollBeginDrag");
            else if (action === "record") act(() => list.ref.current!.recordInteraction?.());
            else list.scroll(100);
            const first = action === "scroll" ? 2 : 0;
            expect(seen).toEqual([Array.from({ length: 6 }, (_, i) => first + i)]);
            act(() => list.ref.current!.recordInteraction?.());
            expect(seen).toHaveLength(1);
        } finally {
            list.unmount();
        }
    });

for (const mode of ["array", "collection"]) {
    test(`fresh scrollbar jumps supersede delayed row corrections in a large ${mode}`, () => {
        const system = Platform.OS;
        Object.assign(Platform, { OS: "macos" });
        const clock = installFakeClock();
        const data = Array.from({ length: 86016 }, (_, i) => i);
        const input = mode === "array" ? { data, keyExtractor: String } : { dataSource: sourceFor(data) };
        const ref = React.createRef<Handle>();
        function Row(_props: { item: number | undefined }) {
            return null;
        }
        let tree!: ReactTestRenderer;
        const state = () => ref.current!.getState();
        const event = (y: number) => ({
            nativeEvent: {
                contentOffset: { x: 0, y },
                contentSize: { height: state().contentLength, width: 900 },
                layoutMeasurement: { height: 668, width: 900 },
            },
        });
        const scroll = (y: number) => act(() => tree.root.findByType(ScrollView).props.onScroll(event(y)));
        try {
            act(() => {
                tree = TestRenderer.create(
                    <LegendList
                        {...input}
                        estimatedItemSize={100}
                        maintainVisibleContentPosition={{ data: false, size: true }}
                        recycleItems
                        ref={ref}
                        renderItem={({ item }) => <Row item={item} />}
                    />,
                );
            });
            act(() =>
                tree.root
                    .findByType(ScrollView)
                    .props.onLayout({ nativeEvent: { layout: { height: 668, width: 900 } } }),
            );
            act(() => clock.advance(240));
            let start = 30000;
            for (const height of [40, 220]) {
                for (const destination of [72000, 1000, 43000, 84000, 2000]) {
                    scroll(state().positionAtIndex(start));
                    act(() => clock.advance(16));
                    const before = state();
                    expect(before.startBuffered).toBeLessThan(before.start);
                    act(() => ref.current!.setItemSize(String(before.start - 1), { height, width: 900 }));
                    expect(state().scroll).not.toBe(before.scroll);
                    const offset = state().positionAtIndex(destination);
                    scroll(offset);
                    for (const elapsed of [0, 120]) {
                        act(() => clock.advance(elapsed));
                        const current = state();
                        expect(current.scroll).toBe(offset);
                        expect(current.start).toBe(destination);
                        expect(current.end).toBeGreaterThanOrEqual(destination);
                        const rendered = tree.root.findAllByType(Row).map((row) => row.props.item);
                        for (let i = destination; i <= current.end; i++) expect(rendered).toContain(i);
                    }
                    start += 100;
                }
            }
        } finally {
            act(() => tree?.unmount());
            clock.restore();
            Object.assign(Platform, { OS: system });
        }
    });
}

test("pinning a mounted row after a short reversal keeps the window and its measurements", () => {
    const data = Array.from({ length: 2000 }, (_, i) => i);
    const keyExtractor = jest.fn((i: number) => `b${i}`);
    const props = {
        data,
        drawDistance: 100,
        estimatedItemSize: 50,
        keyExtractor,
        recycleItems: true,
        renderItem: () => null,
    };
    const write = jest.fn();
    let host!: ReturnType<typeof useViewport<number>>;
    function Probe({ pins, distance = 100 }: { pins?: AlwaysRenderConfig; distance?: number }) {
        const result = useViewport(
            { ...props, alwaysRender: pins, drawDistance: distance },
            null,
            write,
            "macos",
            undefined,
            0,
            0,
            undefined,
            { ios: false },
        );
        React.useLayoutEffect(() => {
            host = result;
        });
        return null;
    }
    let tree!: ReactTestRenderer;
    const indices = () => host.frame.rows.map((r) => r.index);
    try {
        act(() => {
            tree = TestRenderer.create(<Probe />);
        });
        act(() => host.resize(200, 320));
        act(() => host.observe(50030));
        const before = host.frame;
        act(() => host.observe(50010));
        expect(host.frame).toBe(before);
        expect(indices()[0]).toBe(999);
        keyExtractor.mockClear();
        act(() => tree.update(<Probe pins={{ keys: ["b1002"] }} />));
        expect(host.frame).toBe(before);
        expect(keyExtractor).not.toHaveBeenCalled();
        act(() => tree.update(<Probe pins={{ indices: [1002] }} />));
        expect(host.frame).toBe(before);
        act(() => tree.update(<Probe />));
        expect(host.frame).toBe(before);
        expect(write).not.toHaveBeenCalled();

        act(() => tree.update(<Probe pins={{ keys: ["b1002"] }} />));
        act(() => host.resize(230, 320));
        act(() => host.observe(51000));
        expect(indices()).toContain(1002);
        act(() => tree.update(<Probe pins={{ bottom: 1, indices: [80], top: 1 }} />));
        expect(indices()).not.toContain(1002);
        expect(indices()).toEqual(expect.arrayContaining([0, 80, 1999]));
        const retained = host.frame;
        act(() => tree.update(<Probe pins={{ indices: [0, 80], keys: ["b80", "b1999"] }} />));
        expect(host.frame).toBe(retained);
        act(() => tree.update(<Probe pins={{ keys: ["b80"] }} />));
        expect(indices()).toContain(80);
        expect(indices()).not.toContain(0);
        expect(indices()).not.toContain(1999);
        act(() => tree.update(<Probe />));
        for (const i of [0, 80, 1999]) expect(indices()).not.toContain(i);
        act(() => host.resize(200, 320));
        expect(indices()).not.toContain(1002);
        act(() => tree.update(<Probe distance={0} pins={{ keys: ["b1021"] }} />));
        expect(indices()).toEqual([1020, 1021, 1022, 1023]);
    } finally {
        act(() => tree?.unmount());
    }
});

test.each(["android", "ios", "macos"])("%s scroll coverage excludes padding at both ends of the row layer", (os) => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: os });
    let tree!: ReactTestRenderer;
    const list = (top: number, bottom: number) => (
        <LegendList
            contentContainerStyle={{ paddingBottom: bottom, paddingTop: top }}
            data={Array.from({ length: 100 }, (_, i) => i)}
            estimatedItemSize={50}
            getFixedItemSize={() => 50}
            renderItem={() => null}
            synchronous={{ getController: () => () => null }}
        />
    );
    try {
        act(() => {
            tree = TestRenderer.create(list(81, 68));
        });
        act(() =>
            tree.root.findByType(ScrollView).props.onLayout({ nativeEvent: { layout: { height: 796, width: 866 } } }),
        );
        const coverage = () =>
            tree.root.find((node) => node.type === View && node.props.nativeID === "legend-list-sync-row-layer").props
                .style;
        expect(coverage()).toMatchObject({ height: 5000, top: 81 });
        act(() => tree.update(list(10, 139)));
        expect(coverage()).toMatchObject({ height: 5000, top: 10 });
        act(() => tree.update(list(0, 0)));
        expect(coverage().height).toBe(5000);
    } finally {
        act(() => tree?.unmount());
        Object.assign(Platform, { OS: system });
    }
});

test("limits macOS scrollbar preparation to the two visible windows and restores overscan after release", () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "macos" });
    let controller!: SynchronousScrollControllerProps;
    function Controller(props: SynchronousScrollControllerProps) {
        React.useLayoutEffect(() => {
            controller = props;
        });
        return null;
    }
    const data = Array.from({ length: 100 }, (_, i) => i);
    const synchronous = { getController: () => Controller };
    const ref = React.createRef<Handle>();
    const list = (version: number) => (
        <LegendList
            alwaysRender={{ indices: [99] }}
            data={data}
            dataVersion={version}
            drawDistance={200}
            estimatedItemSize={50}
            getFixedItemSize={() => 50}
            ref={ref}
            renderItem={() => null}
            synchronous={synchronous}
        />
    );
    let tree!: ReactTestRenderer;
    const indices = () =>
        tree.root
            .findAllByType(View)
            .flatMap(({ props }) =>
                props.nativeID?.startsWith("legend-list-sync-row:") ? [Number(props.nativeID.split(":")[1])] : [],
            );
    try {
        act(() => {
            tree = TestRenderer.create(list(1));
        });
        act(() => tree.root.findByType(ScrollView).props.onLayout({ nativeEvent: { layout: { height: 200 } } }));
        act(() => controller.onPrepareScroll(50, 0));
        expect(indices()).toContain(7);
        act(() => controller.onPrepareScroll(2000, 0));
        act(() => tree.update(list(1)));
        expect(ref.current!.getState()).toMatchObject({ endBuffered: 4, startBuffered: 0 });
        expect(indices()).toEqual([0, 1, 2, 3, 40, 41, 42, 43, 99]);
        act(() => controller.onScrollbarDrag!(true));
        act(() => controller.onPrepareScroll(1999.6, 0));
        expect(indices()).toContain(39);
        act(() => controller.onPrepareScroll(null));
        expect(indices()).toEqual([0, 1, 2, 3, 99]);
        act(() => controller.onScrollbarDrag!(false));
        expect(ref.current!.getState().endBuffered).toBe(13);
        const old = controller;
        act(() => controller.onScrollbarDrag!(true));
        act(() => controller.onPrepareScroll(3000, 0));
        act(() => controller.onScrollbarDrag!(false));
        expect(indices()).toEqual([0, 1, 2, 3, 60, 61, 62, 63, 99]);
        act(() => controller.onPrepareScroll(null));
        expect(indices()).toContain(7);
        act(() => tree.update(list(2)));
        act(() => old.onScrollbarDrag!(true));
        act(() => controller.onPrepareScroll(50, 0));
        expect(indices()).toContain(7);
    } finally {
        act(() => tree?.unmount());
        Object.assign(Platform, { OS: system });
    }
});

test("keeps the last usable viewport, collection and inset reports through a zero-height keyboard layout", () => {
    const ref = React.createRef<Handle>();
    const dataSourceRows = Array.from({ length: 20 }, (_, i) => i);
    const dataSource = sourceFor(dataSourceRows);
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    dataSource={dataSource}
                    estimatedItemSize={50}
                    maintainScrollAtEnd
                    ref={ref}
                    renderItem={() => null}
                />,
            );
        });
        const host = tree.root.findByType(ScrollView);
        const resize = (height: number) =>
            act(() => host.props.onLayout({ nativeEvent: { layout: { height, width: 350 } } }));
        resize(276);
        act(() => host.props.onScroll({ nativeEvent: { contentOffset: { y: 724 } } }));
        act(() => ref.current!.setScrollProcessingEnabled(false));
        resize(3);
        resize(0);
        act(() => host.props.onScroll({ nativeEvent: { contentOffset: { y: 1000 } } }));
        act(() => ref.current!.setScrollProcessingEnabled(true));
        act(() => ref.current!.reportContentInset({ bottom: 336 }));
        expect(ref.current!.getState()).toMatchObject({
            contentLength: 1336,
            distanceFromEnd: 609,
            scroll: 997,
            scrollLength: 3,
            start: 19,
        });
        act(() => {
            dataSourceRows.push(20);
            dataSource.insert(dataSourceRows.length - 1);
        });
        expect(ref.current!.getState().contentLength).toBe(1386);
        resize(276);
        act(() => ref.current!.reportContentInset({ bottom: 0 }));
        expect(ref.current!.getState()).toMatchObject({ contentLength: 1050, scrollLength: 276 });
    } finally {
        act(() => tree?.unmount());
    }
});

test("accepts public subscriptions before the first native layout", () => {
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    const sizes: number[] = [];
    const ready: boolean[] = [];
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList data={[1, 2]} estimatedItemSize={50} ref={ref} renderItem={() => null} />,
            );
        });
        const state = ref.current!.getState();
        const release = [
            state.listen("headerSize", () => {}),
            state.listen("footerSize", () => {}),
            state.listen("readyToRender", (value) => ready.push(value)),
            state.listen("otherAxisSize", (value) => sizes.push(value)),
        ];
        const layout = (width: number) =>
            act(() =>
                tree.root.findByType(ScrollView).props.onLayout({ nativeEvent: { layout: { height: 200, width } } }),
            );
        layout(320);
        release.forEach((stop) => stop());
        layout(400);
        expect(ready).toEqual([true]);
        expect(sizes).toEqual([]);
    } finally {
        act(() => tree?.unmount());
    }
});

test.each([0, 32])("sizes a horizontal list from its children with %i points of padding", (paddingBottom) => {
    let tree!: ReactTestRenderer;
    const ref = React.createRef<Handle>();
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    contentContainerStyle={{ paddingBottom }}
                    data={[1, 2, 3]}
                    estimatedItemSize={50}
                    getFixedItemSize={paddingBottom ? () => 50 : undefined}
                    horizontal
                    ref={ref}
                    renderItem={() => null}
                />,
            );
        });
        const host = tree.root.findByType(ScrollView);
        const sizes: (number | boolean)[] = [];
        const ready = ref.current!.getState().listen("readyToRender", (value) => sizes.push(value));
        const stop = ref.current!.getState().listen("otherAxisSize", (value) => sizes.push(value));
        const layout = (height: number) => ({ nativeEvent: { layout: { height, width: 150 } } });
        act(() => host.props.onLayout(layout(paddingBottom)));
        const rows = () => host.findAllByType(View).filter((v) => v.props.style?.position === "absolute");
        const measure = (item: number, height: number) => act(() => rows()[item]!.props.onLayout(layout(height)));
        expect(rows()[0]!.props.style.height).toBeUndefined();
        measure(0, 50);
        measure(1, 75);
        measure(2, 50);
        expect(sizes).toEqual([50, 75]);
        expect(host.findAllByType(View).some((v) => v.props.style?.minHeight === 75)).toBe(true);
        act(() => host.props.onLayout(layout(paddingBottom + 75)));
        expect(rows()[0]!.props.style.height).toBe("100%");
        expect(sizes).toEqual([50, 75, true]);
        ready();
        stop();
    } finally {
        act(() => tree?.unmount());
    }
});

test.each([
    [false, 0],
    [true, 0],
    [false, 70],
    [true, 70],
])(
    "releases a measured cross size when the parent narrows the list (horizontal %p, padding %i)",
    (horizontal, padding) => {
        let tree!: ReactTestRenderer;
        const ref = React.createRef<Handle>();
        const cross = horizontal ? "height" : "width";
        const min = horizontal ? "minHeight" : "minWidth";
        try {
            act(() => {
                tree = TestRenderer.create(
                    <LegendList
                        contentContainerStyle={
                            horizontal ? { paddingVertical: padding } : { paddingHorizontal: padding }
                        }
                        data={[1, 2]}
                        estimatedItemSize={50}
                        horizontal={horizontal}
                        ref={ref}
                        renderItem={() => null}
                    />,
                );
            });
            const host = tree.root.findByType(ScrollView);
            const sizes: number[] = [];
            const stop = ref.current!.getState().listen("otherAxisSize", (value) => sizes.push(value));
            const layout = (size: number) => ({ nativeEvent: { layout: { height: 200, width: 150, [cross]: size } } });
            const minimum = () => host.findAllByType(View).find((v) => v.props.style?.[min])?.props.style[min];
            act(() => host.props.onLayout(layout(2 * padding)));
            const rows = host
                .findAllByType(View)
                .filter((v) => v.props.style?.position === "absolute" && v.props.onLayout);
            act(() => rows[0]!.props.onLayout(layout(320)));
            expect(minimum()).toBe(320);
            // The list's own automatic size keeps the measured minimum.
            act(() => host.props.onLayout(layout(320 + 2 * padding)));
            expect(minimum()).toBe(320);
            // Including a one-point border on each side.
            act(() => host.props.onLayout(layout(322 + 2 * padding)));
            expect(minimum()).toBe(320);
            // A narrower parent must not leave rows overflowing a stale minimum.
            act(() => host.props.onLayout(layout(200 + 2 * padding)));
            expect(minimum()).toBeUndefined();
            expect(sizes).toEqual([320, 0]);
            stop();
        } finally {
            act(() => tree?.unmount());
        }
    },
);

test("exposes the custom scroll component and its animation target separately", () => {
    const ref = React.createRef<Handle>();
    const surface = React.createRef<any>();
    const animatable = {};
    const node = {};
    const handle = {
        getNativeScrollRef: () => animatable,
        getScrollableNode: () => node,
        getScrollResponder: () => null,
        scrollTo: () => {},
    };
    const Host = React.forwardRef((_props, forwarded) => {
        React.useImperativeHandle(forwarded, () => handle);
        return null;
    });
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={[1]}
                    ref={ref}
                    refScrollView={surface}
                    renderItem={() => null}
                    renderScrollComponent={(props) => <Host {...props} />}
                />,
            );
        });
        expect(surface.current).toBe(handle);
        expect(ref.current!.getNativeScrollRef()).toBe(handle);
        expect(ref.current!.getAnimatableRef()).toBe(animatable);
        expect(ref.current!.getScrollableNode()).toBe(node);
        expect(ref.current!.getScrollResponder()).toBeNull();
    } finally {
        act(() => tree?.unmount());
    }
    expect(surface.current).toBeNull();
});

test("does not schedule another overscan commit for less than one estimated row", () => {
    const clock = installFakeClock();
    const props = {
        data: Array.from({ length: 100 }, (_, id) => id),
        estimatedItemSize: 48,
        renderItem: () => null,
    };
    let host!: ReturnType<typeof useViewport<number>>;
    const committed: number[] = [];
    const write = () => {};
    function Probe() {
        const result = useViewport(props, null, write, true, undefined, 0, 0, undefined, { ios: false });
        React.useLayoutEffect(() => {
            host = result;
            committed.push(result.frame.rows.length);
        });
        return null;
    }
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(<Probe />);
        });
        act(() => host.resize(384, 320));
        act(() => clock.advance(100));
        act(() => clock.advance(16));
        expect(committed).toEqual([0, 10, 20]);
    } finally {
        act(() => tree?.unmount());
        clock.restore();
    }
});

test.each([
    ["ios", 50, 0.5, true],
    ["ios", 50, 1, true],
    ["android", 99, 1, true],
    ["android", 50, 1, false],
] as const)("stages the initial buffer on %s at index %s with viewPosition %s", (os, index, viewPosition, deferred) => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: os });
    const clock = installFakeClock();
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={Array.from({ length: 100 }, (_, i) => i)}
                    drawDistance={350}
                    estimatedItemSize={50}
                    getFixedItemSize={() => 50}
                    initialScrollIndex={{ index, viewPosition }}
                    ref={ref}
                    renderItem={() => null}
                />,
            );
        });
        act(() =>
            tree.root.findByType(ScrollView).props.onLayout({ nativeEvent: { layout: { height: 200, width: 320 } } }),
        );
        const state = () => ref.current!.getState();
        const span = () => state().endBuffered - state().startBuffered;
        const initial = span();
        const scroll = index * 50 - 150 * viewPosition;
        expect(state().scroll).toBe(scroll);
        act(() => clock.advance(99));
        expect(span()).toBe(initial);
        act(() => clock.advance(1));
        if (deferred) expect(span()).toBeGreaterThan(initial);
        else expect(span()).toBe(initial);
        expect(state().scroll).toBe(scroll);
    } finally {
        act(() => tree?.unmount());
        clock.restore();
        Object.assign(Platform, { OS: system });
    }
});

test.each([false, true])("widens the initial render window in steps (synchronous %s)", (synchronous) => {
    const Item = () => null;
    const clock = installFakeClock();
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={Array.from({ length: 100 }, (_, i) => i)}
                    estimatedItemSize={50}
                    getFixedItemSize={() => 50}
                    ref={ref}
                    renderItem={() => <Item />}
                    synchronous={synchronous ? { getController: () => () => null } : undefined}
                />,
            );
        });
        act(() =>
            tree.root.findByType(ScrollView).props.onLayout({ nativeEvent: { layout: { height: 200, width: 320 } } }),
        );
        const check = (endBuffered: number) => {
            expect(ref.current!.getState()).toMatchObject({
                end: 4,
                endBuffered,
                scroll: 0,
                start: 0,
                startBuffered: 0,
            });
            expect(tree.root.findAllByType(Item)).toHaveLength(endBuffered + 1);
        };
        check(5);
        act(() => clock.advance(99));
        check(5);
        act(() => clock.advance(1));
        check(11);
        act(() => clock.advance(16));
        check(15);
    } finally {
        act(() => tree?.unmount());
        clock.restore();
    }
});

test.each([
    ["array", true],
    ["array", false],
    ["source", true],
    ["source", false],
] as const)(
    "widens fixed iOS rows from an %s after the first paint only on immediate mount (%p)",
    (form, showImmediately) => {
        const system = Platform.OS;
        Object.assign(Platform, { OS: "ios" });
        const clock = installFakeClock();
        const rows = Array.from({ length: 100 }, (_, i) => i);
        const ref = React.createRef<Handle>();
        let tree!: ReactTestRenderer;
        try {
            act(() => {
                tree = TestRenderer.create(
                    <LegendList
                        {...(form === "array" ? { data: rows } : { dataSource: sourceFor(rows) })}
                        drawDistance={300}
                        estimatedItemSize={50}
                        estimatedListSize={{ height: 150, width: 320 }}
                        getFixedItemSize={() => 50}
                        ref={ref}
                        renderItem={() => null}
                        showImmediately={showImmediately}
                    />,
                );
            });
            act(() =>
                tree.root
                    .findByType(ScrollView)
                    .props.onLayout({ nativeEvent: { layout: { height: 150, width: 320 } } }),
            );
            const buffered = () => ref.current!.getState().endBuffered;
            act(() => clock.advance(15));
            const first = buffered();
            act(() => clock.advance(1));
            if (showImmediately) expect(buffered()).toBeGreaterThan(first);
            else expect(buffered()).toBe(first);
            act(() => clock.advance(84));
            expect(buffered()).toBeGreaterThan(first);
        } finally {
            act(() => tree?.unmount());
            clock.restore();
            Object.assign(Platform, { OS: system });
        }
    },
);

test("separates native edge proximity from delivery and retries once per drag", () => {
    const calls: number[] = [];
    const list = motionList(
        {
            maintainScrollAtEnd: false,
            onEndReached: ({ distanceFromEnd }) => {
                calls.push(distanceFromEnd);
            },
        },
        false,
    );
    try {
        expect(list.ref.current!.getState()).toMatchObject({ isNearStart: true, isStartReached: false });
        list.run("onScrollBeginDrag");
        list.scroll(580);
        list.scroll(600);
        expect(calls).toEqual([120]);
        expect(list.ref.current!.getState().isEndReached).toBe(true);
        list.run("onScrollEndDrag");
        list.run("onScrollBeginDrag");
        list.scroll(650);
        list.scroll(700);
        expect(calls).toEqual([120, 50]);
        list.scroll(300);
        expect(list.ref.current!.getState().isEndReached).toBe(false);
    } finally {
        list.unmount();
    }
});

test("rechecks committed data after a page request settles and ignores late completion after unmount", async () => {
    const clock = installFakeClock();
    const calls: number[] = [];
    let done!: () => void;
    const list = motionList({
        maintainScrollAtEnd: false,
        onEndReached: ({ distanceFromEnd }) => {
            calls.push(distanceFromEnd);
            return new Promise<void>((resolve) => {
                done = resolve;
            });
        },
    });
    try {
        list.grow(1);
        expect(calls).toEqual([0]);
        done();
        await Promise.resolve();
        act(() => clock.advance(32));
        expect(calls).toEqual([0, 50]);
        list.grow(2);
    } finally {
        list.unmount();
        clock.restore();
    }
    done();
    await Promise.resolve();
    expect(calls).toEqual([0, 50]);
});

test("keeps fractional native scroll samples and only refetches a padded empty result once", () => {
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    const ends: number[] = [];
    const rows = [0, 1];
    const app = (data: number[]) => (
        <LegendList
            contentContainerStyle={{ paddingTop: 8 }}
            data={data}
            estimatedItemSize={233.125}
            getFixedItemSize={() => 233.125}
            keyExtractor={String}
            onEndReached={({ distanceFromEnd }) => {
                ends.push(distanceFromEnd);
            }}
            ref={ref}
            renderItem={() => null}
        />
    );
    try {
        act(() => {
            tree = TestRenderer.create(app(rows));
        });
        const host = tree.root.findByType(ScrollView);
        act(() => host.props.onLayout({ nativeEvent: { layout: { height: 474, width: 320 } } }));
        for (let i = 1; i <= 4; i++) act(() => host.props.onScroll({ nativeEvent: { contentOffset: { y: i / 16 } } }));
        expect(ref.current!.getState().scroll).toBe(0.25);
        expect(ends).toEqual([0.25]);
        act(() => tree.update(app([])));
        act(() => tree.update(app([])));
        expect(ends).toEqual([0.25, -466]);
    } finally {
        act(() => tree?.unmount());
    }
});

test("moves the recycled host without rebuilding its children and reveals measured rows", async () => {
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    contentContainerStyle={{ paddingTop: 7 }}
                    data={[0, 1, 2, 3, 4, 5, 6, 7, 8, 9]}
                    drawDistance={0}
                    estimatedItemSize={50}
                    experimental_hideItemsUntilMeasured
                    keyExtractor={String}
                    recycleItems
                    ref={ref}
                    renderItem={() => null}
                    synchronous={{ getController: () => () => null }}
                />,
            );
        });
        const host = tree.root.findByType(ScrollView);
        act(() => host.props.onLayout({ nativeEvent: { layout: { height: 180, width: 320 } } }));
        const row = (index: number) =>
            tree.root.find((node) => node.type === View && node.props.nativeID === `legend-list-sync-row:${index}`)
                .props;
        const before = row(1);
        expect(before.style.top).toBe(57);
        expect(before.style.opacity).toBe(0);
        const resize = async (index: number, height: number) => {
            const props = row(index);
            props.ref({ measure: (cb: (...values: number[]) => void) => cb(0, 0, 320, height) });
            await act(async () => {
                props.onLayout({ nativeEvent: { layout: { height, width: 320 } } });
                await Promise.resolve();
            });
        };
        await resize(0, 60);
        expect(row(1).style.top).toBe(67);
        expect(row(1).children).toBe(before.children);
        expect(row(1).onLayout).toBe(before.onLayout);
        await resize(1, 63);
        expect(row(1).style.opacity).toBeUndefined();
        expect(row(2).style.top).toBe(130);
        expect(row(2).style.opacity).toBe(0);
        await resize(2, 50);
        expect(row(2).style.opacity).toBeUndefined();
        act(() => host.props.onScroll({ nativeEvent: { contentOffset: { y: 260 } } }));
        expect(row(6).style.top).toBe(ref.current!.getState().positionAtIndex(6) + 7);
    } finally {
        act(() => tree?.unmount());
    }
});

test("a late layout event that measures the cached height does not commit another frame", async () => {
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    let commits = 0;
    let height = 50;
    const measure = jest.fn((read: (...values: number[]) => void) => read(0, 0, 320, height));
    try {
        act(() => {
            tree = TestRenderer.create(
                <React.Profiler id="measure" onRender={() => commits++}>
                    <LegendList
                        data={[0, 1, 2]}
                        estimatedItemSize={48}
                        keyExtractor={String}
                        recycleItems
                        ref={ref}
                        renderItem={() => null}
                        synchronous={{ getController: () => () => null }}
                    />
                </React.Profiler>,
            );
        });
        act(() =>
            tree.root.findByType(ScrollView).props.onLayout({ nativeEvent: { layout: { height: 200, width: 320 } } }),
        );
        const row = () =>
            tree.root.find((node) => node.type === View && node.props.nativeID === "legend-list-sync-row:0").props;
        row().ref({ measure });
        const layout = async (reported: number) => {
            await act(async () => {
                row().onLayout({ nativeEvent: { layout: { height: reported, width: 320 } } });
                await Promise.resolve();
            });
        };
        await layout(50);
        expect(ref.current!.getState().sizeAtIndex(0)).toBe(50);
        measure.mockClear();
        commits = 0;
        await layout(55);
        expect(measure).toHaveBeenCalled();
        expect(commits).toBe(0);
        height = 55;
        await layout(55);
        expect(ref.current!.getState().positionAtIndex(1)).toBe(55);
        expect(commits).toBeGreaterThan(0);
    } finally {
        act(() => tree?.unmount());
    }
});

test("preserves a row resize queued in the same native event batch as a scroll", async () => {
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={Array.from({ length: 20 }, (_, i) => i)}
                    drawDistance={45}
                    estimatedItemSize={50}
                    keyExtractor={String}
                    // An observer keeps JS scroll samples flowing alongside native windows.
                    onScroll={() => {}}
                    recycleItems
                    ref={ref}
                    renderItem={() => null}
                    synchronous={{ getController: () => () => null }}
                />,
            );
        });
        const scroll = tree.root.findByType(ScrollView);
        act(() => scroll.props.onLayout({ nativeEvent: { layout: { height: 200, width: 320 } } }));
        const { props } = tree.root.find((row) => row.type === View && row.props.nativeID === "legend-list-sync-row:3");
        let height = 50;
        props.ref({ measure: (callback: (...values: number[]) => void) => callback(0, 0, 320, height) });
        const move = (y: number) =>
            scroll.props.onScroll({
                nativeEvent: {
                    contentOffset: { x: 0, y },
                    contentSize: { height: 1000, width: 320 },
                    layoutMeasurement: { height: 200, width: 320 },
                },
            });
        act(() => move(65));
        expect(ref.current!.getState().sizeAtIndex(3)).toBe(50);
        height = 39;
        act(() => {
            props.onLayout({ nativeEvent: { layout: { height, width: 320 } } });
            move(150);
        });
        await act(async () => Promise.resolve());
        const state = ref.current!.getState();
        expect(state.sizeAtIndex(3)).toBe(39);
        expect(state.positionAtIndex(4) - state.positionAtIndex(3)).toBe(39);
    } finally {
        act(() => tree?.unmount());
    }
});

test("recycles, adds and measures rows without rendering the list or its scroll wrapper", async () => {
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    let hosts = 0;
    const rendered: number[] = [];
    const viewable: number[][] = [];
    const Host = (props: React.ComponentProps<typeof ScrollView>) => {
        hosts++;
        return <ScrollView {...props} />;
    };
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    alignItemsAtEnd
                    data={Array.from({ length: 40 }, (_, i) => i)}
                    drawDistance={0}
                    estimatedItemSize={50}
                    keyExtractor={String}
                    onViewableItemsChanged={({ viewableItems }) =>
                        viewable.push(viewableItems.map((entry) => entry.index))
                    }
                    recycleItems
                    ref={ref}
                    renderItem={({ item }) => {
                        rendered.push(item);
                        return null;
                    }}
                    renderScrollComponent={(props) => <Host {...props} />}
                    synchronous={{ getController: () => () => null }}
                />,
            );
        });
        const scroll = tree.root.findByType(ScrollView);
        act(() => scroll.props.onLayout({ nativeEvent: { layout: { height: 200, width: 320 } } }));
        const row = (index: number) =>
            tree.root.find((node) => node.type === View && node.props.nativeID === `legend-list-sync-row:${index}`)
                .props;
        const heights = new Map<number, number>();
        const attach = () => {
            for (const { props } of tree.root.findAllByType(View)) {
                if (!props.nativeID?.startsWith("legend-list-sync-row:")) continue;
                props.ref({
                    measure(callback: (...values: number[]) => void) {
                        const index = Number(props.nativeID.split(":")[1]);
                        callback(0, 0, 320, heights.get(index) ?? 50);
                    },
                });
            }
        };
        const move = (y: number) =>
            act(() =>
                scroll.props.onScroll({
                    nativeEvent: {
                        contentOffset: { x: 0, y },
                        contentSize: { height: 2000, width: 320 },
                        layoutMeasurement: { height: 200, width: 320 },
                    },
                }),
            );
        const before = hosts;
        expect(() => row(4)).toThrow();
        // A partially visible row at each edge grows the pool.
        move(25);
        expect(row(4)).toBeDefined();
        expect(hosts).toBe(before);
        attach();
        const total = ref.current!.getState().contentLength;
        rendered.length = 0;
        viewable.length = 0;
        const recycled = row(0).style;
        move(75);
        move(125);
        expect(hosts).toBe(before);
        expect(rendered).toEqual([5, 6]);
        expect(ref.current!.getState().contentLength).toBe(total);
        // The leaving row's host moved to the end without rebuilding the list.
        expect(row(6).style).not.toBe(recycled);
        expect(row(6).style.marginTop).toBe(300 - total);
        expect(ref.current!.getState().start).toBe(2);
        await act(async () => Promise.resolve());
        expect(viewable.length).toBeGreaterThan(0);

        // Measuring a row that a recycled assignment revealed changes the extent. Only the row layer renders.
        attach();
        heights.set(6, 80);
        await act(async () => {
            row(6).onLayout({ nativeEvent: { layout: { height: 80, width: 320 } } });
            await Promise.resolve();
        });
        const measured = ref.current!.getState();
        expect(measured.sizeAtIndex(6)).toBe(80);
        expect(measured.positionAtIndex(7) - measured.positionAtIndex(6)).toBe(80);
        expect(measured.contentLength).not.toBe(total);
        expect(hosts).toBe(before);
        expect(row(2).style.top).toBe(measured.positionAtIndex(2));

        // Pending keys resolve through recycled commits.
        const renders = hosts;
        let done = false;
        await act(async () => {
            void ref.current!.scrollToKey({ animated: false, key: "missing" }).then(() => {
                done = true;
            });
            await Promise.resolve();
        });
        expect(done).toBe(true);
        act(() => {
            void ref.current!.scrollToKey({ animated: false, key: "9" });
        });
        expect(ref.current!.getState().scroll).toBe(ref.current!.getState().positionAtIndex(9));
        expect(row(9)).toBeDefined();
        expect(hosts).toBe(renders);
    } finally {
        act(() => tree?.unmount());
    }
});

test("a zero-height last item stays below the last message when the padding changes", () => {
    const list = (bottom: number) => (
        <LegendList
            alignItemsAtEnd
            alwaysRender={{ indices: [2] }}
            contentContainerStyle={{ paddingBottom: bottom }}
            data={[0, 1, 2]}
            estimatedItemSize={90}
            getFixedItemSize={(item) => (item === 2 ? 0 : 90)}
            keyExtractor={String}
            recycleItems
            renderItem={() => null}
            synchronous={{ getController: () => () => null }}
        />
    );
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(list(0));
        });
        const host = tree.root.findByType(ScrollView);
        act(() => host.props.onLayout({ nativeEvent: { layout: { height: 140, width: 320 } } }));
        const tail = (padding: number) => {
            const { top, marginTop } = tree.root.find(
                (node) => node.type === View && node.props.nativeID === "legend-list-sync-row:2",
            ).props.style;
            return top === "100%" ? 180 + padding + marginTop : top;
        };
        expect(tail(0)).toBe(180);
        act(() => tree.update(list(15)));
        expect(tail(15)).toBe(180);
    } finally {
        act(() => tree?.unmount());
    }
});

test("a chat row renders at most once for a run of changes on one side of it", async () => {
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    const data = [0, 1, 2, 3, 4, 5];
    const app = (alignItemsAtEnd: boolean) => (
        <LegendList
            alignItemsAtEnd={alignItemsAtEnd}
            contentContainerStyle={{ paddingBottom: 14, paddingTop: 7 }}
            contentInset={{ bottom: 13, left: 0, right: 0, top: 0 }}
            data={data}
            estimatedItemSize={50}
            keyExtractor={String}
            recycleItems
            ref={ref}
            renderItem={() => null}
            synchronous={{ getController: () => () => null }}
        />
    );
    try {
        act(() => {
            tree = TestRenderer.create(app(true));
        });
        const host = tree.root.findByType(ScrollView);
        act(() => host.props.onLayout({ nativeEvent: { layout: { height: 220, width: 320 } } }));
        const row = (index: number) =>
            tree.root.find((node) => node.type === View && node.props.nativeID === `legend-list-sync-row:${index}`)
                .props;
        const position = (index: number) => {
            const { marginTop, top } = row(index).style;
            // Only the virtualized rows are marked for coverage. The layout containing them also has padding.
            const marker = tree.root.find(
                (node) => node.type === View && node.props.nativeID === "legend-list-sync-row-layer",
            );
            const layer = marker.props.style.top === undefined ? marker : marker.parent!;
            return top === "100%" ? layer.props.style.height + marginTop : top;
        };
        const before = row(2).style;
        const resize = async (index: number, height: number) => {
            const props = row(index);
            props.ref({ measure: (cb: (...values: number[]) => void) => cb(0, 0, 320, height) });
            await act(async () => {
                props.onLayout({ nativeEvent: { layout: { height, width: 320 } } });
                await Promise.resolve();
            });
        };
        await resize(0, 80);
        expect(ref.current!.getState().positionAtIndex(2)).toBe(130);
        expect(row(2).style).toBe(before);
        expect(before.top).toBe("100%");
        expect(before.marginTop).toBe(-214);
        expect(position(0)).toBe(7);
        // Reading down measures messages below. The first moves the end, and later ones leave this row alone.
        await resize(3, 63);
        expect(position(2)).toBe(137);
        const read = row(2).style;
        await resize(4, 90);
        expect(row(2).style).toBe(read);
        await resize(4, 50);
        expect(row(2).style).toBe(read);
        // Reading up measures messages above, and works the same way from the end.
        await resize(0, 90);
        expect(position(2)).toBe(147);
        const above = row(2).style;
        await resize(1, 60);
        expect(row(2).style).toBe(above);
        expect(position(2)).toBe(157);
        await resize(1, 50);
        await resize(0, 80);
        expect(row(2).style).toBe(above);
        act(() => tree.update(app(false)));
        expect(row(2).style.top).toBe(ref.current!.getState().positionAtIndex(2) + 7);
        expect(row(2).style.marginTop).toBeUndefined();
        act(() => tree.update(app(true)));
        expect(position(2)).toBe(137);
        act(() => host.props.onLayout({ nativeEvent: { layout: { height: 600, width: 320 } } }));
        expect(position(2)).toBe(360);
    } finally {
        act(() => tree?.unmount());
    }
});

test("remeasures recycled views after a cache reset without requiring new refs", () => {
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    const reads: number[] = [];
    let height = 55;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={[0, 1, 2]}
                    estimatedItemSize={50}
                    keyExtractor={String}
                    recycleItems
                    ref={ref}
                    renderItem={() => null}
                    synchronous={{ getController: () => () => null }}
                />,
            );
        });
        const host = tree.root.findByType(ScrollView);
        act(() => host.props.onLayout({ nativeEvent: { layout: { height: 250, width: 320 } } }));
        for (const { props } of tree.root.findAllByType(View)) {
            if (!props.nativeID?.startsWith("legend-list-sync-row:")) continue;
            const index = Number(props.nativeID.split(":")[1]);
            props.ref({
                measure(callback: (...args: number[]) => void) {
                    reads.push(index);
                    callback(0, 0, 320, height);
                },
            });
        }
        act(() => ref.current!.clearCaches());
        expect(reads).toEqual([0, 1, 2]);
        reads.length = 0;
        height = 63;
        act(() => ref.current!.clearCaches());
        expect(reads).toEqual([0, 1, 2]);
        expect(ref.current!.getState().sizeAtIndex(1)).toBe(63);
    } finally {
        act(() => tree?.unmount());
    }
});

test("coalesces explicit layout requests for the assigned native rows", async () => {
    const sync: Array<() => void> = [];
    const measured: number[] = [];
    function Item({ index }: { index: number }) {
        sync[index] = useSyncLayout();
        return null;
    }
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={[0, 1, 2, 3]}
                    estimatedItemSize={50}
                    keyExtractor={String}
                    renderItem={({ index }) => <Item index={index} />}
                    synchronous={{ getController: () => () => null }}
                />,
            );
        });
        act(() =>
            tree.root.findByType(ScrollView).props.onLayout({ nativeEvent: { layout: { height: 250, width: 320 } } }),
        );
        // The native View mock discards refs. Attach a measurement spy to each actual slot.
        for (const { props } of tree.root.findAllByType(View)) {
            if (!props.nativeID?.startsWith("legend-list-sync-row:")) continue;
            const index = Number(props.nativeID.split(":")[1]);
            props.ref({ measure: () => measured.push(index) });
        }
        act(() => {
            sync[1]();
            sync[1]();
            sync[3]();
        });
        expect(measured).toEqual([1, 3]);
        const changed = tree.root.find(
            (node) => node.type === View && node.props.nativeID === "legend-list-sync-row:2",
        );
        const report = () => changed.props.onLayout({ nativeEvent: { layout: { height: 75, width: 320 } } });
        for (const layoutFirst of [true, false]) {
            measured.length = 0;
            act(() => {
                if (layoutFirst) report();
                sync[1]();
                if (!layoutFirst) report();
            });
            expect(measured).toEqual([1, 2]);
            await Promise.resolve();
            expect(measured).toEqual([1, 2]);
        }
        measured.length = 0;
        await act(async () => {
            for (const { props } of tree.root.findAllByType(View)) {
                if (!props.nativeID?.startsWith("legend-list-sync-row:")) continue;
                const index = Number(props.nativeID.split(":")[1]);
                props.onLayout({ nativeEvent: { layout: { height: index === 2 ? 75 : 50 } } });
            }
            await Promise.resolve();
        });
        expect(measured).toEqual([2]);
    } finally {
        act(() => tree?.unmount());
    }
});

test("ignores layout and recycling edits outside a row", () => {
    let value = 0;
    let edit!: (n: number) => void;
    function Unassigned() {
        [value, edit] = useRecyclingState(17);
        const measure = useSyncLayout();
        React.useLayoutEffect(() => measure(), [measure]);
        return null;
    }
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(<Unassigned />);
        });
        act(() => edit(23));
        expect(value).toBe(17);
    } finally {
        act(() => tree?.unmount());
    }
});

for (const collection of [false, true]) {
    for (const readsIndex of [false, true]) {
        test(`only rerenders moved ${collection ? "collection" : "array"} rows when index is ${readsIndex ? "read" : "ignored"}`, () => {
            const sourceRows = [1, 2, 3];
            const source = sourceFor(sourceRows);
            const rendered: number[] = [];
            const later = new Map<number, () => number>();
            function render(info: { item: number | undefined; index: number }) {
                later.set(info.item!, () => info.index);
                rendered.push(readsIndex ? info.index : info.item!);
                return null;
            }
            const app = (data: number[]) => {
                const props = { drawDistance: 0, estimatedItemSize: 50, recycleItems: true, renderItem: render };
                return collection ? (
                    <LegendList dataSource={source} {...props} />
                ) : (
                    <LegendList data={data} keyExtractor={String} {...props} />
                );
            };
            let tree!: ReactTestRenderer;
            try {
                act(() => {
                    tree = TestRenderer.create(app([1, 2, 3]));
                });
                act(() =>
                    tree.root.findByType(ScrollView).props.onLayout({ nativeEvent: { layout: { height: 200 } } }),
                );
                expect(rendered).toHaveLength(3);
                rendered.length = 0;
                act(() => {
                    if (collection)
                        source.batch(() => {
                            sourceRows.splice(2, 0, ...sourceRows.splice(0, 1));
                            source.move(0, 2);
                            sourceRows.splice(1, 0, ...sourceRows.splice(0, 1));
                            source.move(0, 1);
                        });
                    else tree.update(app([3, 2, 1]));
                });
                expect(rendered.sort()).toEqual(readsIndex ? [0, 2] : []);
                expect([1, 2, 3].map((i) => later.get(i)!())).toEqual([2, 1, 0]);
            } finally {
                act(() => tree?.unmount());
            }
        });
    }
}

test("keeps the row mounted across render callbacks and skips semantically equal replacements", () => {
    type Item = { id: string; label: string };
    const events: string[] = [];
    function Row({ label }: Item) {
        React.useLayoutEffect(() => {
            events.push("mount");
            return () => {
                events.push("unmount");
            };
        }, []);
        return <View testID={label} />;
    }
    function render({ item }: { item: Item }) {
        events.push(item.label);
        return <Row {...item} />;
    }
    const app = (label: string, renderItem = render) => (
        <LegendList
            data={[{ id: "a", label }]}
            getFixedItemSize={() => 100}
            itemsAreEqual={(a, b) => a.id === b.id && a.label === b.label}
            keyExtractor={(item) => item.id}
            renderItem={renderItem}
        />
    );
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(app("alpha"));
        });
        act(() =>
            tree.root.findByType(ScrollView).props.onLayout({ nativeEvent: { layout: { height: 200, width: 320 } } }),
        );
        expect(events).toEqual(["alpha", "mount"]);
        act(() => tree.update(app("alpha")));
        expect(events).toEqual(["alpha", "mount"]);
        act(() => tree.update(app("beta", (info) => render(info))));
        expect(events).toEqual(["alpha", "mount", "beta"]);
        expect(tree.root.findByType(Row).props.label).toBe("beta");
    } finally {
        act(() => tree?.unmount());
    }
    expect(events.at(-1)).toBe("unmount");
});

test("refreshes rendered data readers, dataVersion and explicit item updates", () => {
    const data = [{ id: 1, label: "old" }];
    const seen: string[] = [];
    const keyExtractor = (row: (typeof data)[number]) => String(row.id);
    const render = (info: { data: readonly (typeof data)[number][]; item: (typeof data)[number] }) => {
        if (info.item.id === 1) seen.push(info.item.label + info.data.length);
        return null;
    };
    const app = (items: typeof data, version: number) => (
        <LegendList
            data={items}
            dataVersion={version}
            estimatedItemSize={50}
            keyExtractor={keyExtractor}
            renderItem={render}
        />
    );
    const sourceRows = data.slice();
    const source = sourceFor(sourceRows, keyExtractor);
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(app(data, 0));
        });
        act(() => tree.root.findByType(ScrollView).props.onLayout({ nativeEvent: { layout: { height: 200 } } }));
        const next = [...data, { id: 2, label: "tail" }];
        act(() => tree.update(app(next, 0)));
        data[0].label = "new";
        act(() => tree.update(app(next, 1)));
        expect(seen).toEqual(["old1", "old2", "new2"]);
        act(() =>
            tree.update(
                <LegendList
                    dataSource={source}
                    renderItem={({ item }) => {
                        seen.push(item!.label);
                        return null;
                    }}
                />,
            ),
        );
        seen.length = 0;
        data[0].label = "updated";
        act(() => {
            sourceRows[0] = data[0];
            source.update(0);
        });
        expect(seen).toEqual(["updated"]);
        data[0].label = "mixed";
        act(() =>
            source.batch(() => {
                sourceRows[0] = data[0];
                source.update(0, 1, "preserve");
                sourceRows.push({ id: 3, label: "new row" });
                source.insert(sourceRows.length - 1);
            }),
        );
        expect(seen).toEqual(["updated", "mixed", "new row"]);
    } finally {
        act(() => tree?.unmount());
    }
});

test("an acknowledged jump cannot time out while the next frame is suspended", async () => {
    const clock = installFakeClock();
    const list = motionList({}, false);
    const frame = globalThis.requestAnimationFrame;
    try {
        // Simulate a backgrounded host where timers still run while frames are paused.
        let resume!: FrameRequestCallback;
        globalThis.requestAnimationFrame = (callback) => {
            resume = callback;
            return 1;
        };
        let done = false;
        act(() => {
            void list.ref.current!.scrollToIndex({ animated: false, index: 8 }).then(() => {
                done = true;
            });
        });
        list.scroll(400);
        act(() => clock.advance(600));
        await Promise.resolve();
        expect(done).toBe(false);
        act(() => resume(clock.now));
        await Promise.resolve();
        expect(done).toBe(true);
    } finally {
        globalThis.requestAnimationFrame = frame;
        list.unmount();
        clock.restore();
    }
});

test("an acknowledgement for the previous native write cannot redirect a pending jump", () => {
    const list = motionList({}, false);
    const jump = (index: number) => {
        void list.ref.current!.scrollToIndex({ animated: false, index });
    };
    try {
        act(() => jump(12));
        act(() => {
            jump(2);
            list.scroll(600);
        });
        expect(list.writes).toEqual([600, 100]);
        expect(list.ref.current!.getState().start).toBe(2);
        list.scroll(100);
        list.run("onScrollBeginDrag");
        list.scroll(600);
        expect(list.ref.current!.getState().start).toBe(12);
    } finally {
        list.unmount();
    }
});

test("preserves logical anchor positions when a native write is rounded to the nearest pixel", () => {
    const list = motionList({}, false);
    const half = 0.5 / PixelRatio.get();
    try {
        for (let i = 1; i <= 8; i++) {
            act(() => {
                void list.ref.current!.scrollToOffset({ animated: false, offset: i * 50 });
            });
            list.scroll(i * 50 + half);
            expect(list.ref.current!.getState().scroll).toBe(i * 50);
        }
        list.scroll(400 + half * 2);
        expect(list.ref.current!.getState().scroll).toBe(400 + half * 2);
        list.run("onScrollBeginDrag");
        list.scroll(400 + half * 3);
        expect(list.ref.current!.getState().scroll).toBe(400 + half * 3);
    } finally {
        list.unmount();
    }
});

test("uses synchronous host bounds for initial dwell and ignores a late measurement after layout", () => {
    jest.useFakeTimers();
    const list = React.createRef<Handle>();
    const reported: number[][] = [];
    let tree!: ReactTestRenderer;
    let surface: any;
    let finish!: (x: number, y: number, width: number, height: number) => void;
    const Host = React.forwardRef((props, ref) => {
        surface = props;
        React.useImperativeHandle(ref, () => ({
            measure(callback: typeof finish) {
                finish = callback;
                callback(0, 0, 300, 200);
            },
        }));
        return null;
    });
    try {
        act(() => {
            tree = TestRenderer.create(
                <React.StrictMode>
                    <LegendList
                        data={[0, 1, 2, 3]}
                        estimatedItemSize={100}
                        getFixedItemSize={() => 100}
                        keyExtractor={String}
                        onViewableItemsChanged={({ viewableItems }) =>
                            reported.push(viewableItems.map((entry) => entry.index))
                        }
                        ref={list}
                        renderItem={() => null}
                        renderScrollComponent={(props) => <Host {...props} />}
                        viewabilityConfig={{ itemVisiblePercentThreshold: 50, minimumViewTime: 250 }}
                    />
                </React.StrictMode>,
            );
        });
        expect(list.current!.getState().scrollLength).toBe(200);
        act(() => jest.advanceTimersByTime(240));
        expect(reported).toEqual([]);
        act(() => jest.advanceTimersByTime(20));
        expect(reported).toEqual([[0, 1]]);
        act(() => surface.onLayout({ nativeEvent: { layout: { height: 300, width: 300 } } }));
        act(() => finish(0, 0, 300, 200));
        expect(list.current!.getState().scrollLength).toBe(300);
    } finally {
        act(() => tree?.unmount());
        jest.useRealTimers();
    }
});

test("a deferred data read sees the newest committed array without rerendering the row", () => {
    let tree!: ReactTestRenderer;
    let later!: () => readonly number[];
    let renders = 0;
    const render = (info: { item: number; data: readonly number[] }) => {
        if (info.item === 1) {
            renders++;
            later = () => info.data;
        }
        return null;
    };
    const app = (items: number[]) => (
        <LegendList data={items} estimatedItemSize={50} keyExtractor={String} renderItem={render} />
    );
    try {
        act(() => {
            tree = TestRenderer.create(app([1, 2, 3]));
        });
        act(() => tree.root.findByType(ScrollView).props.onLayout({ nativeEvent: { layout: { height: 100 } } }));
        const appended = [1, 2, 3, 4];
        act(() => tree.update(app(appended)));
        expect(renders).toBe(1);
        expect(later()).toBe(appended);
        const moved = [2, 1, 3, 4];
        act(() => tree.update(app(moved)));
        expect(later()).toBe(moved);
    } finally {
        act(() => tree?.unmount());
    }
});

test("instant native navigation waits for its own landing and resolves after the layout frame", async () => {
    const clock = installFakeClock();
    const list = motionList({}, false);
    const events: string[] = [];
    const move = (offset: number, label: string) => {
        act(() => {
            void list.ref.current!.scrollToOffset({ animated: false, offset }).then(() => events.push(label));
        });
    };
    try {
        move(150, "first");
        await Promise.resolve();
        expect(events).toEqual([]);
        move(350, "second");
        await Promise.resolve();
        expect(events).toEqual(["first"]);
        list.scroll(150);
        act(() => clock.tick());
        await Promise.resolve();
        expect(list.ref.current!.getState().scroll).toBe(350);
        expect(events).toEqual(["first"]);
        list.scroll(350);
        await Promise.resolve();
        expect(events).toEqual(["first"]);
        act(() => clock.tick());
        await Promise.resolve();
        expect(events).toEqual(["first", "second"]);
        move(500, "dropped");
        act(() => clock.advance(600));
        await Promise.resolve();
        expect(events).toEqual(["first", "second", "dropped"]);
    } finally {
        list.unmount();
        clock.restore();
    }
});

test("native insets extend the minimum without changing row alignment or excluding raw zero", () => {
    const previous = Platform.OS;
    Platform.OS = "ios";
    const ref = React.createRef<Handle>();
    let tree: ReactTestRenderer | undefined;
    let surface!: React.ComponentProps<typeof ScrollView>;
    const writes: number[] = [];
    const Host = React.forwardRef((props: React.ComponentProps<typeof ScrollView>, forwarded) => {
        surface = props;
        React.useImperativeHandle(forwarded, () => ({
            scrollTo: ({ x, y }: { x: number; y: number }) => writes.push(y ?? x),
        }));
        return null;
    });
    const inset = { bottom: 86, left: 0, right: 0, top: 116 };
    const app = (minHeight?: number, horizontal = false) => (
        <LegendList
            contentContainerStyle={horizontal ? { minWidth: 1000 } : { minHeight }}
            contentInset={horizontal ? { ...inset, left: 86 } : inset}
            data={[1]}
            estimatedHeaderSize={300}
            estimatedItemSize={50}
            getFixedItemSize={() => 50}
            horizontal={horizontal}
            ListHeaderComponent={() => <View />}
            ref={ref}
            renderItem={() => null}
            renderScrollComponent={(props) => <Host {...props} />}
            rtl={horizontal}
        />
    );
    const resize = (height: number) =>
        act(() => surface.onLayout!({ nativeEvent: { layout: { height, width: height } } } as never));
    const move = (options?: number) => {
        act(() => {
            if (options === undefined) void ref.current!.scrollToEnd({ animated: false });
            else void ref.current!.scrollToOffset({ animated: false, offset: options });
        });
        return ref.current!.getState().scroll;
    };
    try {
        act(() => {
            tree = TestRenderer.create(app());
        });
        resize(874);
        expect(surface.contentInset).toEqual(inset);
        expect(move()).toBe(-116);
        expect(move(0)).toBe(0);
        act(() => tree!.update(app(861.667)));
        expect(move(1000)).toBeCloseTo(73.667, 6);
        expect(writes.at(-1)).toBeCloseTo(73.667, 6);
        expect(ref.current!.getState().contentLength).toBeCloseTo(947.667, 6);
        act(() => tree!.update(app(1300)));
        act(() => {
            void ref.current!.scrollToIndex({ animated: false, index: 0, viewPosition: 0 });
        });
        expect(ref.current!.getState().scroll).toBe(-116);
        expect(move()).toBe(512);
        act(() => tree!.update(app(undefined, true)));
        resize(600);
        expect(move(0)).toBe(0);
        expect(writes.at(-1)).toBe(400);
        expect(move(950)).toBe(400);
        expect(writes.at(-1)).toBe(0);
        act(() =>
            surface.onScroll!({ nativeEvent: { contentOffset: { x: 0 }, contentSize: { width: 1000 } } } as never),
        );
        expect(ref.current!.getState()).toMatchObject({ distanceFromEnd: 0, isAtEnd: true, scroll: 400 });
    } finally {
        act(() => tree?.unmount());
        Platform.OS = previous;
    }
});

test("an RTL list ignores a scroll event that still reports the width from before its rows grew", () => {
    const previous = Platform.OS;
    Platform.OS = "android";
    const ref = React.createRef<Handle>();
    let tree: ReactTestRenderer | undefined;
    let surface!: React.ComponentProps<typeof ScrollView>;
    const Host = React.forwardRef((props: React.ComponentProps<typeof ScrollView>, forwarded) => {
        surface = props;
        React.useImperativeHandle(forwarded, () => ({ scrollTo: () => {} }));
        return null;
    });
    const app = (length: number) => (
        <LegendList
            data={Array.from({ length }, (_, i) => i)}
            estimatedItemSize={50}
            getFixedItemSize={() => 50}
            horizontal
            keyExtractor={String}
            ref={ref}
            renderItem={() => null}
            renderScrollComponent={(props) => <Host {...props} />}
            rtl
        />
    );
    const scroll = (x: number, width: number) =>
        act(() =>
            surface.onScroll!({
                nativeEvent: { contentOffset: { x }, contentSize: { width }, layoutMeasurement: { width: 300 } },
            } as never),
        );
    try {
        act(() => {
            tree = TestRenderer.create(app(20));
        });
        act(() => surface.onLayout!({ nativeEvent: { layout: { height: 300, width: 300 } } } as never));
        // An inverted host measures from the far end: logical 500 is native 1000 - 300 - 500.
        scroll(200, 1000);
        expect(ref.current!.getState().scroll).toBe(500);
        // Six rows are added at the end, which is the native start. Logical 500 is now native 500.
        act(() => tree!.update(app(26)));
        scroll(500, 1000);
        expect(ref.current!.getState().scroll).toBe(500);
        scroll(500, 1300);
        expect(ref.current!.getState().scroll).toBe(500);
        // A rounded width is still current.
        scroll(400, 1300.5);
        expect(ref.current!.getState().scroll).toBe(600.5);
        // Native stores a long width as a 32-bit float.
        const total = 700_001 * 50;
        act(() => tree!.update(app(700_001)));
        expect(Math.abs(Math.fround(total) - total)).toBeGreaterThan(1);
        scroll(total - 300 - 1000, Math.fround(total));
        expect(Math.abs(ref.current!.getState().scroll - 1000)).toBeLessThan(5);
    } finally {
        act(() => tree?.unmount());
        Platform.OS = previous;
    }
});

test.each([
    ["ios", true, -62],
    ["ios", false, 0],
    ["android", true, 0],
] as const)("scrolls above zero only for an iOS host that allows overflow (%s, %s)", (os, allowed, top) => {
    const previous = Platform.OS;
    Platform.OS = os;
    const clock = installFakeClock();
    const ref = React.createRef<Handle>();
    let tree: ReactTestRenderer | undefined;
    let surface!: React.ComponentProps<typeof ScrollView>;
    const writes: number[] = [];
    // The wrapper lets UIKit add the safe area. Neither the list's props nor scroll events describe that inset.
    const Host = React.forwardRef((props: React.ComponentProps<typeof ScrollView>, forwarded) => {
        surface = props;
        React.useImperativeHandle(forwarded, () => ({
            getScrollResponder: () => ({ props: { ...props, scrollToOverflowEnabled: allowed } }),
            scrollTo: ({ y }: { y: number }) => writes.push(y),
        }));
        return null;
    });
    const app = (count = 100) => (
        <LegendList
            data={Array.from({ length: count }, (_, i) => i)}
            estimatedItemSize={50}
            getFixedItemSize={() => 50}
            initialScrollIndex={40}
            ref={ref}
            renderItem={() => null}
            renderScrollComponent={(props) => <Host {...props} />}
        />
    );
    const report = (y: number) =>
        act(() =>
            surface.onScroll!({
                nativeEvent: {
                    contentInset: { bottom: 0, left: 0, right: 0, top: 0 },
                    contentOffset: { x: 0, y },
                    contentSize: { height: 5000, width: 300 },
                    layoutMeasurement: { height: 600, width: 300 },
                },
            } as never),
        );
    const run = (scroll: () => unknown) => {
        writes.length = 0;
        act(() => void scroll());
        act(() => clock.advance(100));
        const y = writes.at(-1)!;
        report(y);
        act(() => clock.advance(700));
        return y;
    };
    const list = () => ref.current!;
    try {
        act(() => {
            tree = TestRenderer.create(app());
        });
        act(() => surface.onLayout!({ nativeEvent: { layout: { height: 600, width: 300 } } } as never));
        report(2000);
        act(() => clock.advance(2500));
        expect(run(() => list().scrollToOffset({ animated: false, offset: -62 }))).toBe(top);
        expect(list().getState().scroll).toBe(top);
        // A later render must not pull the list back to zero.
        writes.length = 0;
        act(() => tree!.update(app(101)));
        act(() => clock.advance(100));
        expect(writes).toEqual([]);
        expect(list().getState().scroll).toBe(top);

        expect(run(() => list().scrollToOffset({ animated: false, offset: 0 }))).toBe(0);
        expect(run(() => list().scrollToOffset({ animated: true, offset: -62 }))).toBe(top);
        run(() => list().scrollToIndex({ animated: false, index: 20 }));
        expect(run(() => list().scrollToIndex({ animated: false, index: 0, viewOffset: 62 }))).toBe(top);
        // Centering the first row asks for no space above it.
        run(() => list().scrollToIndex({ animated: false, index: 20 }));
        expect(run(() => list().scrollToIndex({ animated: false, index: 0, viewPosition: 0.5 }))).toBe(0);
        run(() => list().scrollToIndex({ animated: false, index: 20 }));
        expect(run(() => list().scrollToIndex({ animated: false, index: 0 }))).toBe(0);
    } finally {
        act(() => tree?.unmount());
        clock.restore();
        Platform.OS = previous;
    }
});

test.each([false, true])(
    "a paged list keeps its item when a width change gives every row a new fixed size (rtl %p)",
    (rtl) => {
        const previous = Platform.OS;
        Platform.OS = "android";
        const clock = installFakeClock();
        const ref = React.createRef<Handle>();
        let tree: ReactTestRenderer | undefined;
        let surface!: React.ComponentProps<typeof ScrollView>;
        const writes: number[] = [];
        const Host = React.forwardRef((props: React.ComponentProps<typeof ScrollView>, forwarded) => {
            surface = props;
            React.useImperativeHandle(forwarded, () => ({ scrollTo: ({ x }: { x: number }) => writes.push(x) }));
            return null;
        });
        const data = Array.from({ length: 40 }, (_, i) => i);
        // A foldable, split view or rotation changes the list width, and with it every page.
        const app = (width: number) => (
            <LegendList
                data={data}
                getFixedItemSize={() => width}
                horizontal
                keyExtractor={String}
                ref={ref}
                renderItem={() => null}
                renderScrollComponent={(props) => <Host {...props} />}
                rtl={rtl}
            />
        );
        try {
            act(() => {
                tree = TestRenderer.create(app(300));
            });
            act(() => surface.onLayout!({ nativeEvent: { layout: { height: 600, width: 300 } } } as never));
            act(() => {
                void ref.current!.scrollToIndex({ animated: false, index: 10 });
            });
            // The host confirms the landing, and the reader stays on the page for a while.
            const native = rtl ? 12000 - 300 - 3000 : 3000;
            act(() =>
                surface.onScroll!({
                    nativeEvent: {
                        contentOffset: { x: native },
                        contentSize: { width: 12000 },
                        layoutMeasurement: { width: 300 },
                    },
                } as never),
            );
            act(() => clock.advance(3000));
            expect(ref.current!.getState().scroll).toBe(3000);
            act(() => tree!.update(app(180)));
            act(() => surface.onLayout!({ nativeEvent: { layout: { height: 600, width: 180 } } } as never));
            act(() => clock.advance(100));
            // Item 10 again: 10 × 180 from the start, or measured from the far end of 40 × 180 when inverted.
            expect(writes.at(-1)).toBe(rtl ? 40 * 180 - 180 - 1800 : 1800);
        } finally {
            act(() => tree?.unmount());
            clock.restore();
            Platform.OS = previous;
        }
    },
);

test.each([false, true])(
    "retries row measurements after a hidden page swaps its data (horizontal %s)",
    (horizontal) => {
        let hidden = false;
        let empty = false;
        let tree!: ReactTestRenderer;
        const list = React.createRef<Handle>();
        type Measure = (x: number, y: number, width: number, height: number) => void;
        const Surface = React.forwardRef((props: React.PropsWithChildren, ref) => {
            React.useImperativeHandle(ref, () => ({
                measure: (write: Measure) => write(0, 0, hidden ? 0 : 300, hidden ? 0 : 600),
                scrollTo: () => {},
            }));
            return <>{props.children}</>;
        });
        const Row = ({ children, refView }: React.PropsWithChildren<{ refView: React.Ref<View> }>) => {
            React.useImperativeHandle(
                refView,
                () =>
                    ({
                        measure: (write: Measure) =>
                            hidden || empty
                                ? write(0, 0, 0, 0)
                                : write(0, 0, horizontal ? 40 : 300, horizontal ? 0 : 40),
                    }) as View,
                [],
            );
            return <>{children}</>;
        };
        const renderList = (extraData: number) => {
            const app = (
                <LegendList
                    contentContainerStyle={{ minHeight: 600 }}
                    data={extraData ? ["b"] : ["a"]}
                    estimatedItemSize={120}
                    extraData={extraData}
                    horizontal={horizontal}
                    keyExtractor={String}
                    positionComponentInternal={Row}
                    recycleItems
                    ref={list}
                    renderItem={() => null}
                    renderScrollComponent={(props) => <Surface {...props} />}
                />
            );
            act(() => {
                if (tree) tree.update(app);
                else tree = TestRenderer.create(app);
            });
        };
        try {
            renderList(0);
            expect(list.current!.getState().sizeAtIndex(0)).toBe(40);
            hidden = true;
            renderList(1);
            expect(list.current!.getState().sizes.has("b")).toBe(false);
            hidden = false;
            const layer = tree.root.findByType(View);
            act(() => layer.props.onLayout({ nativeEvent: { layout: { height: 600, width: 300 } } }));
            expect(list.current!.getState().sizes.get("b")).toBe(40);
            empty = true;
            renderList(2);
            expect(list.current!.getState().sizes.get("b")).toBe(0);
        } finally {
            act(() => tree?.unmount());
        }
    },
);

test("keeps row sizes with their items after an insert when the row view keeps its first ref", () => {
    const sizes: Record<string, number> = { a: 40, b: 40, c: 40, first: 40, tall: 90 };
    type Measure = (x: number, y: number, width: number, height: number) => void;
    const Mounted = React.createContext({ item: "" });
    const Item = ({ item }: { item: string }) => {
        React.useContext(Mounted).item = item;
        return null;
    };
    // Reanimated.View attaches the callback it mounted with and ignores a new one.
    const Row = ({ children, refView }: React.PropsWithChildren<{ refView: React.Ref<View> }>) => {
        const [mounted] = React.useState({ item: "", ref: refView });
        React.useImperativeHandle(
            mounted.ref,
            () => ({ measure: (write: Measure) => write(0, 0, 300, sizes[mounted.item]) }) as View,
            [],
        );
        return <Mounted.Provider value={mounted}>{children}</Mounted.Provider>;
    };
    const Surface = React.forwardRef((props: React.PropsWithChildren, ref) => {
        React.useImperativeHandle(ref, () => ({
            measure: (write: Measure) => write(0, 0, 300, 600),
            scrollTo: () => {},
        }));
        return <>{props.children}</>;
    });
    const list = React.createRef<Handle>();
    let tree: ReactTestRenderer | undefined;
    const show = (data: string[]) => {
        const app = (
            <LegendList
                data={data}
                estimatedItemSize={50}
                extraData={data}
                keyExtractor={String}
                positionComponentInternal={Row}
                recycleItems
                ref={list}
                renderItem={({ item }: { item: string }) => <Item item={item} />}
                renderScrollComponent={(props) => <Surface {...props} />}
            />
        );
        act(() => {
            if (tree) tree.update(app);
            else tree = TestRenderer.create(app);
        });
        return data.map((_, index) => list.current!.getState().sizeAtIndex(index));
    };
    try {
        expect(show(["a", "b", "tall", "c"])).toEqual([40, 40, 90, 40]);
        expect(show(["first", "a", "b", "tall", "c"])).toEqual([40, 40, 40, 90, 40]);
    } finally {
        act(() => tree?.unmount());
    }
});

test.each(["cancel", "land", "reverse", "queued", "clamp", "ios", "animated", "interrupted"])(
    "coordinates tail growth with synchronous preparation (%s)",
    (scenario) => {
        const system = Platform.OS;
        const animated = scenario === "animated" || scenario === "interrupted";
        Object.assign(Platform, { OS: scenario === "ios" || animated ? "ios" : "macos" });
        const clock = installFakeClock();
        let controller!: SynchronousScrollControllerProps;
        function Controller(props: SynchronousScrollControllerProps) {
            controller = props;
            return null;
        }
        const writes: number[] = [];
        const Surface = React.forwardRef((props: React.ComponentProps<typeof ScrollView>, forwarded) => {
            React.useImperativeHandle(forwarded, () => ({
                scrollTo: ({ y }: { y: number }) => writes.push(y),
            }));
            return <View>{props.children}</View>;
        });
        const ref = React.createRef<Handle>();
        let tree!: ReactTestRenderer;
        try {
            act(() => {
                tree = TestRenderer.create(
                    <LegendList
                        data={Array.from({ length: 100 }, (_, i) => i)}
                        estimatedItemSize={50}
                        getFixedItemSize={(i) => (i < 99 ? 50 : undefined)}
                        maintainScrollAtEnd
                        ref={ref}
                        renderItem={() => null}
                        renderScrollComponent={(props) => <Surface {...props} />}
                        synchronous={{ getController: () => Controller }}
                    />,
                );
            });
            const surface = () => tree.root.findByType(Surface).props;
            act(() => surface().onLayout({ nativeEvent: { layout: { height: 200, width: 300 } } }));
            act(() => clock.advance(300));
            const scroll = (y: number) =>
                act(() =>
                    surface().onScroll({
                        nativeEvent: {
                            contentOffset: { x: 0, y },
                            contentSize: { height: ref.current!.getState().contentLength, width: 300 },
                        },
                    }),
                );
            const size = (height: number) => act(() => ref.current!.setItemSize("99", { height, width: 300 }));
            scroll(4800);
            writes.length = 0;
            if (scenario === "queued") size(70);
            act(() => controller.onPrepareScroll(2000, 4800, animated));
            if (scenario === "clamp") {
                size(30);
                scroll(4780);
            }
            if (scenario !== "queued") size(70);
            act(() => clock.advance(32));
            if (scenario === "ios") {
                expect(writes).toEqual([4820]);
                return;
            }
            expect(writes).toEqual([]);
            if (scenario === "reverse") act(() => controller.onPrepareScroll(4820, 4780));
            const landing = scenario === "land" || scenario === "queued" || scenario === "animated";
            act(() => controller.onPrepareScroll(null, landing ? 2000 : undefined));
            act(() => clock.advance(80));
            if (landing) scroll(2000);
            act(() => clock.advance(550));
            expect(writes).toEqual(landing ? [] : [4820]);
            expect(ref.current!.getState().scroll).toBe(landing ? 2000 : 4820);
        } finally {
            act(() => tree?.unmount());
            clock.restore();
            Object.assign(Platform, { OS: system });
        }
    },
);

test.each(["array", "source"])("reuses only estimates on remount (%s)", (mode) => {
    const data = Array.from({ length: 40 }, (_, id) => ({ id }));
    const keyExtractor = (item: { id: number }) => String(item.id);
    const props = {
        ...(mode === "array" ? { data, keyExtractor } : { dataSource: sourceFor(data, keyExtractor) }),
        drawDistance: 0,
        estimatedItemSize: 50,
        renderItem: () => null,
    };
    let host!: ReturnType<typeof useViewport<{ id: number }>>;
    const committed: number[] = [];
    const write = () => {};
    function Probe() {
        const result = useViewport(props, null, write, true, undefined, 0, 0, undefined, { ios: true });
        React.useLayoutEffect(() => {
            host = result;
            committed.push(result.frame.rows.length);
        });
        return null;
    }
    let tree!: ReactTestRenderer;
    const open = () => {
        act(() => {
            tree = TestRenderer.create(<Probe />);
        });
        act(() => host.resize(200, 320));
    };
    try {
        open();
        expect(committed).toEqual([0, 4]);
        const { frame } = host;
        act(() => host.publish(host.viewport.update({ frame, measurements: [[frame.rows[0]!, 300]] })));
        act(() => tree.unmount());
        committed.length = 0;
        open();
        expect(committed).toEqual([0, 1]);
        expect(host.viewport.geometry.known(0)).toBeUndefined();
        expect(host.viewport.geometry.size(0)).toBe(300);
        act(() => host.controls.ref.clearCaches({ mode: "full" }));
        expect(host.viewport.geometry.size(0)).toBe(50);
    } finally {
        act(() => tree?.unmount());
    }
});

for (const mode of ["array", "source"] as const) {
    test.each(["immediate", "native end"])(`restores provisional row sizes before layout (%s, ${mode})`, (opening) => {
        const data = Array.from({ length: 40 }, (_, i) => i);
        const input = mode === "array" ? { data, keyExtractor: String } : { dataSource: sourceFor(data) };
        const end = opening === "native end";
        const index = end ? data.length - 1 : 0;
        const renderItem = () => null;
        let host!: ReturnType<typeof useViewport<number>>;
        let tree!: ReactTestRenderer;
        const write = () => {};
        function Probe({ width }: { width: number }) {
            host = useViewport<number>(
                {
                    ...input,
                    drawDistance: 0,
                    estimatedItemSize: 50,
                    estimatedListSize: { height: 200, width },
                    initialScrollAtEnd: end,
                    renderItem,
                    showImmediately: !end,
                },
                null,
                write,
                true,
                undefined,
                0,
                0,
                undefined,
                { ios: true, placing: end, seedRows: end },
            );
            return null;
        }
        const open = (width: number) => {
            act(() => {
                tree = TestRenderer.create(<Probe width={width} />);
            });
        };
        const measure = (size: number) => {
            const { frame, viewport } = host;
            const row = frame.rows.find((r) => r.index === index)!;
            act(() => host.publish(viewport.update({ frame, measurements: [[row, size]] })));
        };
        try {
            // Cache the actual width, even though the first hint was wrong.
            open(400);
            act(() => host.resize(200, 320));
            measure(300);
            act(() => tree.unmount());
            open(400);
            expect(host.viewport.geometry.size(index)).toBe(50);
            act(() => tree.unmount());
            open(320);
            expect(host.viewport.inputs.cross).toBe(0);
            expect(host.viewport.geometry.known(index)).toBeUndefined();
            expect(host.viewport.geometry.size(index)).toBe(300);
            expect(host.frame.rows.map((row) => row.index)).toEqual([index]);
            act(() => host.resize(200, 240));
            measure(50);
            expect(host.viewport.geometry.known(index)).toBe(50);
            expect(host.frame.rows).toHaveLength(4);
            if (end) expect(host.viewport.scroll).toBe(1800);
            act(() => host.controls.ref.clearCaches({ mode: "full" }));
            act(() => tree.unmount());
            open(320);
            expect(host.viewport.geometry.size(index)).toBe(50);
        } finally {
            act(() => tree?.unmount());
        }
    });
}

test.each([
    ["array", false],
    ["array", true],
    ["source", false],
    ["source", true],
] as const)("an Android %s ignores an older end receipt during streaming (fixed %p)", (form, fixed) => {
    const os = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    const rows = Array.from({ length: 20 }, (_, i) => i);
    const dataSource = sourceFor(rows);
    const list = () => (
        <LegendList
            {...(form === "array" ? { data: rows.slice(), keyExtractor: String } : { dataSource })}
            estimatedItemSize={50}
            getFixedItemSize={fixed ? () => 50 : undefined}
            initialScrollAtEnd
            maintainScrollAtEnd
            maintainVisibleContentPosition
            ref={ref}
            renderItem={() => null}
        />
    );
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(list());
        });
        const host = tree.root.findByType(ScrollView);
        const report = (y: number) =>
            act(() => host.props.onScroll({ nativeEvent: { contentOffset: { y }, contentSize: { height: y + 300 } } }));
        act(() => host.props.onLayout({ nativeEvent: { layout: { height: 300, width: 350 } } }));
        expect(host.props.maintainVisibleContentPosition).toEqual({ minIndexForVisible: 0 });
        const top = () => {
            const { top: origin, transform } = tree.root.find(
                (r) => r.type === View && r.props.style?.width === 0 && r.props.style.transform,
            ).props.style;
            return origin + transform[0].translateY;
        };
        const before = top();
        report(700);
        act(() => {
            rows.unshift(-2, -1);
            if (form === "array") tree.update(list());
            else dataSource.insert(0, 2);
        });
        // Arrays correct the offset from JavaScript instead of moving the native anchor.
        if (form === "source") expect(top() - before).toBe(100);
        expect(ref.current!.getState().scroll).toBe(800);
        act(() => {
            rows.push(20);
            if (form === "array") tree.update(list());
            else dataSource.insert(rows.length - 1);
        });
        report(800);
        expect(ref.current!.getState().scroll).toBe(850);
        if (form === "source") expect(top() - before).toBe(150);
        act(() => host.props.onScrollBeginDrag({}));
        report(700);
        expect(ref.current!.getState().scroll).toBe(700);
    } finally {
        act(() => tree?.unmount());
        Object.assign(Platform, { OS: os });
    }
});

test.each(["array", "source"])("an Android %s accepts the current end after a row grows below the reader", (form) => {
    const os = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    const rows = Array.from({ length: 20 }, (_, i) => i);
    const input = form === "array" ? { data: rows, keyExtractor: String } : { dataSource: sourceFor(rows) };
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    {...input}
                    estimatedItemSize={50}
                    initialScrollAtEnd
                    maintainScrollAtEnd={{ on: { dataChange: true } }}
                    maintainVisibleContentPosition
                    ref={ref}
                    renderItem={() => null}
                />,
            );
        });
        const host = tree.root.findByType(ScrollView);
        const report = (y: number) =>
            act(() => host.props.onScroll({ nativeEvent: { contentOffset: { y }, contentSize: { height: y + 300 } } }));
        act(() => host.props.onLayout({ nativeEvent: { layout: { height: 300, width: 350 } } }));
        report(700);
        act(() => ref.current!.setItemSize("19", { height: 78, width: 350 }));
        expect(ref.current!.getState()).toMatchObject({ contentLength: 1028, scroll: 700 });
        report(728);
        expect(ref.current!.getState().scroll).toBe(728);
    } finally {
        act(() => tree?.unmount());
        Object.assign(Platform, { OS: os });
    }
});

test.each([
    ["ios", false],
    ["ios", true],
    ["macos", false],
    ["macos", true],
] as const)("positions 21pt editor lines at the float boundary on %s (recycle %p)", (platform, recycleItems) => {
    const os = Platform.OS;
    Object.assign(Platform, { OS: platform });
    const paddingTop = 2 ** 24 - 42;
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    contentContainerStyle={{ paddingTop }}
                    data={Array.from({ length: 40 }, (_, index) => index)}
                    estimatedItemSize={21}
                    getFixedItemSize={() => 21}
                    keyExtractor={String}
                    onScroll={() => {}}
                    recycleItems={recycleItems}
                    renderItem={() => null}
                    synchronous={{ getController: () => () => null }}
                />,
            );
        });
        const scroll = tree.root.findByType(ScrollView);
        act(() => scroll.props.onLayout({ nativeEvent: { layout: { height: 200, width: 320 } } }));
        act(() =>
            scroll.props.onScroll({
                nativeEvent: { contentOffset: { y: paddingTop }, contentSize: { height: paddingTop + 840 } },
            }),
        );
        for (let i = 0; i < 10; i++) {
            const { style, blockOffset } = tree.root.find(
                (row) => typeof row.type === "string" && row.props.nativeID === `legend-list-sync-row:${i}`,
            ).props;
            const y = paddingTop + 21 * i;
            if (platform === "macos") {
                expect(style.transform).toBeUndefined();
                expect(style.top).toBeLessThan(2 ** 22);
                const start = Math.fround(style.top);
                const end = Math.fround(start + 21);
                expect(blockOffset + start).toBe(y);
                expect(blockOffset + end).toBe(y + 21);
            } else {
                // Yoga and the transform matrix each store their coordinates in single precision.
                expect(Math.fround(style.top) + Math.fround(style.transform?.[0].translateY ?? 0)).toBe(y);
            }
        }
    } finally {
        act(() => tree?.unmount());
        Object.assign(Platform, { OS: os });
    }
});

test("ignores Android rounding at distant offsets without swallowing a real resize", async () => {
    const os = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    contentContainerStyle={{ paddingTop: 0.2 }}
                    data={Array.from({ length: 50000 }, (_, i) => i)}
                    drawDistance={100}
                    estimatedItemSize={50}
                    keyExtractor={String}
                    // An observer keeps JS scroll samples flowing alongside native windows.
                    onScroll={() => {}}
                    ref={ref}
                    renderItem={() => null}
                    synchronous={{ getController: () => () => null }}
                />,
            );
        });
        const scroll = tree.root.findByType(ScrollView);
        act(() => scroll.props.onLayout({ nativeEvent: { layout: { height: 200, width: 320 } } }));
        act(() =>
            scroll.props.onScroll({
                nativeEvent: {
                    contentOffset: { x: 0, y: 2000000 },
                    contentSize: { height: 2500000, width: 320 },
                    layoutMeasurement: { height: 200, width: 320 },
                },
            }),
        );
        const { props } = tree.root.find(
            (row) => row.type === View && row.props.nativeID === "legend-list-sync-row:40000",
        );
        expect(props.style.top).toBe(2000000 + 1 / PixelRatio.get());
        let height = 50;
        props.ref({ measure: (cb: (...values: number[]) => void) => cb(0, 0, 320, height) });
        async function resize(size: number) {
            height = size;
            await act(async () => {
                props.onLayout({ nativeEvent: { layout: { height, width: 320 } } });
                await Promise.resolve();
            });
            return ref.current!.getState().sizeAtIndex(40000);
        }
        expect(await resize(60)).toBe(60);
        expect(await resize(60.5)).toBe(60);
        expect(await resize(61)).toBe(61);
    } finally {
        act(() => tree?.unmount());
        Object.assign(Platform, { OS: os });
    }
});

function retainingList(initial: Partial<React.ComponentProps<typeof LegendList<number>>> = {}) {
    const log: string[] = [];
    const renders: number[] = [];
    let instances = 0;
    const Cell = ({ item, extra }: { item: number; extra: unknown }) => {
        const [id] = React.useState(() => ++instances);
        renders.push(item);
        React.useEffect(() => {
            log.push(`mount ${id}`);
            return () => void log.push(`unmount ${id}`);
        }, [id]);
        return <View accessibilityHint={String(extra)} testID={`cell ${item} ${id}`} />;
    };
    const data = Array.from({ length: 40 }, (_, i) => i);
    const renderItem = ({ item, extraData }: { item: number; extraData?: unknown }) => (
        <Cell extra={extraData} item={item} />
    );
    const getItemType = (item: number) => (item % 10 === 2 ? "b" : "a");
    const synchronous = { getController: () => () => null };
    const ref = React.createRef<Handle>();
    const list = (props: Partial<React.ComponentProps<typeof LegendList<number>>> = {}) => (
        <LegendList
            data={data}
            drawDistance={0}
            estimatedItemSize={50}
            getItemType={getItemType}
            keyExtractor={String}
            recycleItems
            ref={ref}
            renderItem={renderItem}
            synchronous={synchronous}
            {...initial}
            {...props}
        />
    );
    let tree!: ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(list());
    });
    const host = () => tree.root.findByType(ScrollView);
    act(() => host().props.onLayout({ nativeEvent: { layout: { height: 200, width: 320 } } }));
    const cells = () =>
        tree.root
            .findAll((node) => node.type === View && /^cell /.test(node.props.testID))
            .map((node) => {
                const [, item, id] = node.props.testID.split(" ").map(Number);
                let row = node.parent;
                while (row && !(row.type === View && row.props.style?.position === "absolute")) row = row.parent;
                return { extra: node.props.accessibilityHint as string, id, item, row: row!.props };
            });
    const cell = (item: number) => cells().find((entry) => entry.item === item);
    const onScroll = (y: number) =>
        act(() =>
            host().props.onScroll({
                nativeEvent: {
                    contentOffset: { x: 0, y },
                    contentSize: { height: 2000, width: 320 },
                    layoutMeasurement: { height: 200, width: 320 },
                },
            }),
        );
    const scroll = (from: number, to: number) => {
        for (let y = from; from < to ? y <= to : y >= to; y += from < to ? 50 : -50) onScroll(y);
    };
    const rendersOf = (item: number) => renders.filter((entry) => entry === item).length;
    // Every mounted row shows a distinct item, and the synchronous controller finds each index once.
    const distinct = () => {
        const all = cells();
        expect(new Set(all.map((entry) => entry.item)).size).toBe(all.length);
        expect(new Set(all.map((entry) => entry.row.nativeID)).size).toBe(all.length);
        expect(all.every((entry) => entry.row.nativeID === `legend-list-sync-row:${entry.item}`)).toBe(true);
    };
    // Report a new native size for a mounted row through its host view.
    const resize = async (item: number, height: number) => {
        const row = cell(item)!.row;
        row.ref({ measure: (done: (...values: number[]) => void) => done(0, 0, 320, height) });
        await act(async () => {
            row.onLayout({ nativeEvent: { layout: { height, width: 320 } } });
            await Promise.resolve();
        });
    };
    return {
        cell,
        cells,
        close: () => act(() => tree.unmount()),
        distinct,
        list,
        log,
        onScroll,
        ref,
        renders,
        rendersOf,
        resize,
        scroll,
        tree,
    };
}

test("keeps the first row active one million points from the end", () => {
    const list = retainingList();
    try {
        const data = Array.from({ length: 20000 }, (_, i) => i);
        act(() => list.tree.update(list.list({ alignItemsAtEnd: true, data })));
        expect(list.cell(0)!.row.nativeID).toBe("legend-list-sync-row:0");
        expect(list.cell(0)!.row.style.top).toBe(0);
    } finally {
        list.close();
    }
});

test("keeps a recycled native row mounted when the next item has another type", () => {
    const list = retainingList({ getItemType: (item) => String(Math.floor(item / 5)) });
    try {
        const first = list.cells().map(({ id }) => id);
        list.onScroll(250);
        list.onScroll(500);
        expect(first).toContain(list.cell(10)!.id);
        list.distinct();
    } finally {
        list.close();
    }
});

test("reserves a released message for a matching row later in the same window", () => {
    const list = retainingList({
        getItemType: (item) => (item === 10 ? "date" : item === 2 || item === 12 ? "message" : "image"),
    });
    try {
        const message = list.cell(2)!.id;
        list.onScroll(250);
        expect(list.cell(2)!.id).toBe(message);
        list.onScroll(500);
        expect(list.cell(12)!.id).toBe(message);
        list.distinct();
    } finally {
        list.close();
    }
});

test("keeps a released native row mounted in place without any update until a compatible row reclaims it", () => {
    const list = retainingList();
    try {
        const first = list.cell(2)!;
        expect(first.row.nativeID).toBe("legend-list-sync-row:2");
        expect(typeof first.row.onLayout).toBe("function");
        expect(typeof first.row.ref).toBe("function");
        list.scroll(0, 250);
        // Releasing the row updates neither its cell nor its host. It stays where it was, like a synchronous container.
        const released = list.cell(2)!;
        expect(released.id).toBe(first.id);
        expect(released.row).toBe(first.row);
        expect(list.rendersOf(2)).toBe(1);
        expect(released.row.style.top).toBe(100);
        expect(released.row.nativeID).toBe("legend-list-sync-row:2");
        expect(released.row.accessibilityElementsHidden).toBeUndefined();
        expect(released.row.pointerEvents).toBeUndefined();
        expect(list.cells().length).toBeLessThan(8);
        list.distinct();
        // Row 12 enters several updates later and rebinds the same mounted subtree.
        list.scroll(250, 500);
        const reused = list.cell(12)!;
        expect(reused.id).toBe(first.id);
        expect(list.cell(2)).toBeUndefined();
        expect(reused.row.nativeID).toBe("legend-list-sync-row:12");
        expect(reused.row.style.top).toBe(600);
        expect(typeof reused.row.ref).toBe("function");
        list.scroll(500, 1000);
        expect(list.cell(22)!.id).toBe(first.id);
        // Rows of the common type pair up within each update and never remount either.
        expect(list.log.filter((entry) => entry.startsWith("unmount"))).toEqual([]);
        // Returning to a released row reuses its slot without rendering or moving it.
        list.scroll(1000, 1200);
        const left = list.cell(22)!;
        expect(left.row.style.top).toBe(1100);
        const renders = list.rendersOf(22);
        list.scroll(1200, 1100);
        const restored = list.cell(22)!;
        expect(restored.id).toBe(first.id);
        expect(restored.row).toBe(left.row);
        expect(list.rendersOf(22)).toBe(renders);
        expect(list.log.filter((entry) => entry.startsWith("unmount"))).toEqual([]);
        list.distinct();
    } finally {
        list.close();
    }
});

test("keeps a released native row through a jump and its reversal without overlapping active rows", () => {
    const list = retainingList();
    try {
        const first = list.cell(2)!;
        list.scroll(0, 250);
        // Rows 26 to 30 share the common type, so the jump reclaims only the rows that just left.
        list.onScroll(1300);
        expect(list.cell(2)!.row).toBe(first.row);
        list.distinct();
        list.onScroll(0);
        const restored = list.cell(2)!;
        expect(restored.id).toBe(first.id);
        expect(restored.row).toBe(first.row);
        expect(list.rendersOf(2)).toBe(1);
        list.distinct();
        const active = list.cells().filter((entry) => entry.item < 4);
        expect(active.map((entry) => entry.row.style.top).sort((a, b) => a - b)).toEqual([0, 50, 100, 150]);
        // Rapid reversals bind the same released rows again.
        list.scroll(0, 250);
        list.scroll(250, 0);
        expect(list.cell(2)!.id).toBe(first.id);
        expect(list.rendersOf(2)).toBe(1);
        list.distinct();
    } finally {
        list.close();
    }
});

test("moves released native rows with measured offsets and measures their own size changes", async () => {
    // Rows 1 and 2 leave together. Other types reuse only rows released in an earlier update.
    const list = retainingList({ getItemType: (item: number) => (item === 1 ? "c" : item % 10 === 2 ? "b" : "a") });
    try {
        list.onScroll(150);
        expect(list.cell(1)!.row.style.top).toBe(50);
        const two = list.cell(2)!;
        const three = list.cell(3)!;
        expect(two.row.style.top).toBe(100);
        const renders = list.rendersOf(2);
        // A released row still owns its space. Its new size moves the released row after it.
        await list.resize(1, 80);
        expect(list.ref.current!.getState().sizeAtIndex(1)).toBe(80);
        const moved = list.cell(2)!;
        expect(moved.id).toBe(two.id);
        expect(moved.row.style.top).toBe(130);
        expect(list.rendersOf(2)).toBe(renders);
        expect(list.cell(3)!.row.style.top).toBe(three.row.style.top + 30);
        list.distinct();
        // Returning places every row by the new size.
        list.onScroll(0);
        expect(list.cell(2)!.id).toBe(two.id);
        expect(list.cell(2)!.row.style.top).toBe(130);
        expect(list.rendersOf(2)).toBe(renders);
        list.distinct();
    } finally {
        list.close();
    }
});

test("places rows that leave because a row above them grew at their new offsets", async () => {
    const list = retainingList();
    try {
        list.scroll(0, 250);
        // Row 5 now fills the viewport and pushes the rows after it out of the window in the same update.
        await list.resize(5, 300);
        expect(list.cell(5)!.row.style.top).toBe(250);
        const others = list.cells().filter((entry) => entry.item !== 5);
        expect(others.some((entry) => entry.item > 5)).toBe(true);
        for (const entry of others) {
            const top = entry.row.style.top;
            expect(top < 250 ? top + 50 <= 250 : top >= 550).toBe(true);
        }
        list.distinct();
    } finally {
        list.close();
    }
});

test("keeps released rows of an end-aligned list in place when a row after them grows", async () => {
    const list = retainingList({ alignItemsAtEnd: true, data: Array.from({ length: 12 }, (_, i) => i) });
    try {
        list.scroll(0, 250);
        const before = list.cell(2)!;
        const active = list.cells().find((entry) => entry.item > 4)!;
        await list.resize(active.item, 70);
        const after = list.cell(2)!;
        expect(after.id).toBe(before.id);
        expect(after.row.style.top).toBe(100);
        expect(list.rendersOf(2)).toBe(1);
    } finally {
        list.close();
    }
});

test("ignores a released row's late measurement once its slot shows another row", async () => {
    const list = retainingList();
    try {
        list.scroll(0, 250);
        const row = list.cell(2)!.row;
        let late: ((...values: number[]) => void) | undefined;
        row.ref({
            measure: (done: (...values: number[]) => void) => {
                late = done;
            },
        });
        await act(async () => {
            row.onLayout({ nativeEvent: { layout: { height: 90, width: 320 } } });
            await Promise.resolve();
        });
        expect(late).toBeDefined();
        list.scroll(250, 500);
        expect(list.cell(12)).toBeDefined();
        act(() => late!(0, 0, 320, 90));
        expect(list.ref.current!.getState().sizeAtIndex(2)).toBeUndefined();
        expect(list.cell(12)!.row.style.top).toBe(600);
    } finally {
        list.close();
    }
});

test.each([false, true])(
    "measures recycling state changes in the same commit without onLayout (recycleItems: %s)",
    (recycleItems) => {
        const heights: number[] = [];
        const resize: Array<(height: number) => void> = [];
        const reads: number[] = [];
        function Item({ index }: { index: number }) {
            const [height, setHeight] = useRecyclingState(50);
            resize[index] = setHeight;
            React.useLayoutEffect(() => {
                heights[index] = height;
            }, [height, index]);
            return <View testID={`cell ${index} 0`} />;
        }
        const list = retainingList({ recycleItems, renderItem: ({ index }) => <Item index={index} /> });
        try {
            for (const { item, row } of list.cells()) {
                row.ref({
                    measure: (done: (...values: number[]) => void) => {
                        reads.push(item);
                        done(0, 0, 320, heights[item]);
                    },
                });
            }
            act(() => list.ref.current!.clearCaches());
            const oldResize = resize[2];
            for (const height of [66, 34]) {
                reads.length = 0;
                act(() => {
                    resize[1](height);
                    resize[2](100 - height);
                });
                expect(reads).toEqual([1, 2]);
                expect(list.cell(2)!.row.style.top).toBe(50 + height);
                expect(list.cell(3)!.row.style.top).toBe(150);
            }
            if (recycleItems) {
                list.scroll(0, 500);
                expect(list.cell(2)).toBeUndefined();
                expect(list.cell(12)).toBeDefined();
                reads.length = 0;
                act(() => oldResize(90));
                expect(reads).toEqual([]);
                expect(heights[12]).toBe(50);
            }
        } finally {
            list.close();
        }
    },
);

test("extraData repositions adjacent rows together when their total height stays the same", () => {
    const list = retainingList({ extraData: 0 });
    try {
        const heights = [50, 50, 50, 50];
        for (let index = 0; index < heights.length; index++) {
            list.cell(index)!.row.ref({
                measure: (done: (...values: number[]) => void) => done(0, 0, 320, heights[index]),
            });
        }
        for (const height of [66, 34, 50]) {
            heights[1] = height;
            heights[2] = 100 - height;
            // No onLayout yet. The shorter row and its neighbor must already meet.
            act(() => list.tree.update(list.list({ extraData: height })));
            expect(list.cell(2)!.row.style.top).toBe(50 + height);
            expect(list.cell(3)!.row.style.top).toBe(150);
        }
    } finally {
        list.close();
    }
});

test("rerenders released native rows with a changed renderer and then reuses them unchanged", () => {
    const list = retainingList({ extraData: 1 });
    try {
        const first = list.cell(2)!;
        list.scroll(0, 250);
        act(() => list.tree.update(list.list({ extraData: 2 })));
        const released = list.cell(2)!;
        expect(released.id).toBe(first.id);
        expect(released.extra).toBe("2");
        const renders = list.rendersOf(2);
        list.scroll(250, 0);
        expect(list.cell(2)!.id).toBe(first.id);
        expect(list.rendersOf(2)).toBe(renders);
    } finally {
        list.close();
    }
});

test("follows released native rows through data changes and drops those that cannot stay", () => {
    const list = retainingList();
    try {
        const first = list.cell(2)!;
        list.scroll(0, 250);
        expect(list.cell(2)!.row.style.top).toBe(100);
        // The item now has the common type. Its released copy must not stay mounted beside a new one.
        act(() => list.tree.update(list.list({ getItemType: () => "a" })));
        expect(list.cell(2)).toBeUndefined();
        expect(list.log).toContain(`unmount ${first.id}`);
        list.scroll(250, 0);
        expect(list.cells().filter((entry) => entry.item === 2)).toHaveLength(1);
        expect(list.cell(2)!.row.style.top).toBe(100);
        list.distinct();
        act(() => list.tree.update(list.list()));
        list.scroll(0, 300);
        const kept = list.cell(2)!;
        expect(kept.row.style.top).toBe(100);
        // Appending keeps every key at its index. The released row stays without rendering.
        const renders = list.rendersOf(2);
        const appended = Array.from({ length: 41 }, (_, i) => i);
        act(() => list.tree.update(list.list({ data: appended })));
        expect(list.cell(2)!.id).toBe(kept.id);
        expect(list.rendersOf(2)).toBe(renders);
        // A prepend moves every key by the same amount. The released row follows its key.
        act(() => list.tree.update(list.list({ data: [-1, ...appended] })));
        const shifted = list.cell(2)!;
        expect(shifted.id).toBe(kept.id);
        expect(shifted.row.nativeID).toBe("legend-list-sync-row:3");
        expect(shifted.row.style.top).toBe(150);
        // New keys replace every row.
        act(() => list.tree.update(list.list({ data: Array.from({ length: 40 }, (_, i) => i + 100) })));
        expect(list.cell(2)).toBeUndefined();
        expect(list.log).toContain(`unmount ${kept.id}`);
        expect(list.cells().every((entry) => entry.item >= 100)).toBe(true);
    } finally {
        list.close();
    }
});

test("reuses the slot of a row whose type changes in place", () => {
    const list = retainingList();
    try {
        const slots = () => list.tree.root.findAll((node) => (node.type as { name?: string })?.name === "RenderSlot");
        const size = slots().length;
        for (let i = 0; i < 6; i++) {
            const type = i % 2 ? "a" : "c";
            act(() => list.tree.update(list.list({ getItemType: (item: number) => (item === 1 ? type : "a") })));
        }
        expect(slots().length).toBe(size);
        expect(list.cells().map((entry) => entry.item)).toEqual([0, 1, 2, 3]);
        list.distinct();
    } finally {
        list.close();
    }
});

test("updates, relocates and drops released native rows with data source edits", () => {
    type Entry = { id: number; label: string };
    const dataSourceRows = Array.from({ length: 40 }, (_, id) => ({ id, label: "a" }));
    const dataSource = sourceFor(dataSourceRows, (entry: Entry) => String(entry.id));
    const log: string[] = [];
    const shown = new Map<number, { label: string; renders: number; instance: number }>();
    let instances = 0;
    const Cell = ({ entry }: { entry: Entry }) => {
        const [instance] = React.useState(() => ++instances);
        const label = entry.label;
        shown.set(entry.id, { instance, label, renders: (shown.get(entry.id)?.renders ?? 0) + 1 });
        React.useEffect(() => () => void log.push(`unmount ${instance}`), []);
        return <View testID={`entry ${entry.id}`} />;
    };
    let tree!: ReactTestRenderer;
    const host = () => tree.root.findByType(ScrollView);
    const scroll = (from: number, to: number) => {
        for (let y = from; from < to ? y <= to : y >= to; y += from < to ? 50 : -50)
            act(() =>
                host().props.onScroll({
                    nativeEvent: {
                        contentOffset: { x: 0, y },
                        contentSize: { height: 2000, width: 320 },
                        layoutMeasurement: { height: 200, width: 320 },
                    },
                }),
            );
    };
    const row = (id: number) => {
        let node = tree.root.findAll((entry) => entry.type === View && entry.props.testID === `entry ${id}`)[0];
        while (node && !(node.type === View && node.props.style?.position === "absolute")) node = node.parent!;
        return node?.props;
    };
    const nativeIDs = () =>
        tree.root
            .findAllByType(View)
            .map((node) => node.props.nativeID)
            .filter((id) => id?.startsWith("legend-list-sync-row:"));
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    dataSource={dataSource}
                    drawDistance={0}
                    estimatedItemSize={50}
                    getItemType={(value: Entry) => (value.id % 10 === 2 ? "b" : "a")}
                    recycleItems
                    renderItem={({ item }) => <Cell entry={item!} />}
                    synchronous={{ getController: () => () => null }}
                />,
            );
        });
        act(() => host().props.onLayout({ nativeEvent: { layout: { height: 200, width: 320 } } }));
        scroll(0, 250);
        const instance = shown.get(2)!.instance;
        expect(row(2).style.top).toBe(100);
        // An in-place content edit reaches the released row, as it would an active one.
        const entry = dataSource.getItem(2)!;
        entry.label = "edited";
        act(() => {
            dataSourceRows[2] = entry;
            dataSource.update(2, 1, "preserve");
        });
        expect(shown.get(2)).toMatchObject({ instance, label: "edited", renders: 2 });
        // An insert above moves the released row to its new index and position.
        act(() => {
            dataSourceRows.splice(0, 0, { id: -1, label: "a" });
            dataSource.insert(0, 1);
        });
        expect(shown.get(2)!.instance).toBe(instance);
        expect(row(2).nativeID).toBe("legend-list-sync-row:3");
        expect(row(2).style.top).toBe(150);
        expect(new Set(nativeIDs()).size).toBe(nativeIDs().length);
        // An edit that may change the row's layout drops it.
        act(() => {
            dataSourceRows[3] = { id: 2, label: "replaced" };
            dataSource.update(3);
        });
        expect(row(2)).toBeUndefined();
        expect(log).toContain(`unmount ${instance}`);
        expect(new Set(nativeIDs()).size).toBe(nativeIDs().length);
    } finally {
        act(() => tree?.unmount());
    }
});

test("repeated mixed-type scrolls reuse warm cells and render at most once per arriving row", () => {
    const list = retainingList();
    try {
        const roundTrip = () => {
            list.scroll(0, 1500);
            list.scroll(1500, 0);
        };
        roundTrip();
        list.log.length = 0;
        list.renders.length = 0;
        roundTrip();
        expect(list.cell(0)?.item).toBe(0);
        expect(list.log).toEqual([]);
        expect(list.renders.length).toBeGreaterThan(0);
        expect(list.renders.length).toBeLessThanOrEqual(60);
    } finally {
        list.close();
    }
});

test("layout deliveries bound initial measures and leave unchanged siblings alone", async () => {
    const list = retainingList();
    try {
        const measurements: number[] = [];
        const sizes = new Map<number, number>();
        const layout = (item: number) =>
            list.cell(item)!.row.onLayout({ nativeEvent: { layout: { height: sizes.get(item), width: 320 } } });
        const items = list.cells().map(({ item }) => item);
        for (const item of items) {
            sizes.set(item, 52);
            list.cell(item)!.row.ref({
                measure(done: (x: number, y: number, width: number, height: number) => void) {
                    measurements.push(item);
                    done(0, 0, 320, sizes.get(item)!);
                },
            });
        }
        const deliver = () =>
            act(async () => {
                items.forEach(layout);
                await Promise.resolve();
            });
        await deliver();
        expect(items.length).toBeGreaterThan(1);
        expect(new Set(measurements)).toEqual(new Set(items));
        expect(measurements.length).toBeLessThanOrEqual(items.length * 2);
        measurements.length = 0;
        await deliver();
        expect(measurements).toEqual([]);
        sizes.set(items[1], 75);
        await deliver();
        expect(measurements).toEqual([items[1]]);
    } finally {
        list.close();
    }
});

type HostType = Parameters<ReactTestRenderer["root"]["findByType"]>[0];

test("the Markdown editor keeps its end through width changes and late AppKit reports", () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "macos" });
    const clock = installFakeClock();
    const ref = React.createRef<LegendListRef>();
    const source = createDataSource({
        getIndex: Number,
        getItem: (i: number) => i,
        getKey: String,
        getLength: () => 2401,
    });
    const state = () => ref.current!.getState();
    let tree!: ReactTestRenderer;
    const host = () => tree.root.findByType(ScrollView as unknown as HostType).props;
    const resize = (width: number) => act(() => host().onLayout({ nativeEvent: { layout: { height: 796, width } } }));
    const scroll = (offset: number, total: number, width: number) =>
        act(() =>
            host().onScroll({
                nativeEvent: {
                    contentOffset: { x: 0, y: offset },
                    contentSize: { height: total, width },
                    layoutMeasurement: { height: 796, width },
                },
            }),
        );
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    contentContainerStyle={{ paddingBottom: 68, paddingTop: 81 }}
                    dataSource={source}
                    estimatedItemSize={200}
                    maintainScrollAtEnd={{ on: { itemLayout: true, layout: true } }}
                    maintainScrollAtEndThreshold={0}
                    maintainVisibleContentPosition={{ data: false, size: true }}
                    ref={ref}
                    renderItem={() => null}
                    synchronous={{ getController: () => () => null }}
                />,
            );
        });
        resize(866);
        act(() => clock.advance(300));
        const initial = state().contentLength;
        scroll((initial - 796) / 2, initial, 866);
        scroll(initial - 796, initial, 866);
        expect(state().end).toBe(2400);
        for (const width of [586, 866, 586, 866]) {
            const prior = state();
            resize(width);
            const height = width === 586 ? 510 : 200;
            act(() => {
                for (const index of [2396, 2400]) ref.current!.setItemSize(String(index), { height, width });
            });
            // The old native end can be delivered before the queued frame.
            if (width === 586) scroll(prior.scroll + 0.14, prior.contentLength, width);
            act(() => clock.advance(250));
            const next = state();
            expect(Math.abs(next.contentLength - initial - 2 * (height - 200))).toBeLessThan(1);
            expect(next.end).toBe(2400);
            expect(Math.abs(next.contentLength - 796 - next.scroll)).toBeLessThan(1);
            scroll(next.scroll, next.contentLength, width);
        }
    } finally {
        act(() => tree?.unmount());
        clock.restore();
        Object.assign(Platform, { OS: system });
    }
});

test("no stale message in a recycled transcript after jumping from 442 to 562", () => {
    const ref = React.createRef<LegendListRef>();
    const data = Array.from({ length: 315 }, (_, i) => 405 + i);
    const mounted = new Map<object, number>();
    let reused = false;
    function Bubble({ id }: { id: number }) {
        const [index] = useRecyclingState((row) => row?.index);
        const slot = React.useRef(null);
        if (mounted.get(slot) === 442 && id === 562) reused = true;
        mounted.set(slot, id);
        return <Text testID={`row-${index}`}>{String(id)}</Text>;
    }
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={data}
                    estimatedItemSize={50}
                    getFixedItemSize={() => 50}
                    getItemType={(id) => String(id % 2)}
                    itemsAreEqual={(a, b) => a === b}
                    keyExtractor={String}
                    recycleItems
                    ref={ref}
                    renderItem={({ item }) => <Bubble id={item!} />}
                />,
            );
        });
        const host = () => tree.root.findByType(ScrollView as unknown as HostType).props;
        act(() => host().onLayout({ nativeEvent: { layout: { height: 300, width: 420 } } }));
        for (const start of [37, 157, 37, 157]) {
            act(() => host().onScroll({ nativeEvent: { contentOffset: { y: start * 50 } } }));
            expect(ref.current!.getState().start).toBe(start);
            for (let i = start; i < start + 6; i++) {
                const row = tree.root.findByProps({ testID: `row-${i}` });
                expect(row.props.children).toBe(String(data[i]));
            }
        }
        expect(reused).toBe(true);
    } finally {
        act(() => tree?.unmount());
    }
});

test.each([
    ["onScroll", 1, false],
    ["onScroll", 60, false],
    ["onScrollEndDrag", 60, false],
    ["onMomentumScrollEnd", 60, false],
    ["onScroll", 60, true],
    ["onScrollEndDrag", 60, true],
] as const)(
    "iOS keeps the visible messages when %s predates a %i-row prepend (next drag: %p)",
    (name, count, nextDrag) => {
        const os = Platform.OS;
        Object.assign(Platform, { OS: "ios" });
        const ref = React.createRef<Handle>();
        const data = Array.from({ length: 100 }, (_, i) => i);
        const receive = jest.fn();
        const render = (items: number[]) => (
            <LegendList
                alignItemsAtEnd
                data={items}
                estimatedItemSize={50}
                getFixedItemSize={() => 50}
                keyExtractor={String}
                maintainVisibleContentPosition
                {...{ [name]: receive }}
                recycleItems
                ref={ref}
                renderItem={() => null}
            />
        );
        let tree!: ReactTestRenderer;
        try {
            act(() => {
                tree = TestRenderer.create(render(data));
            });
            const host = tree.root.findByType(ScrollView);
            const event = (y: number, height = 5000) => ({
                nativeEvent: {
                    contentOffset: { y },
                    contentSize: { height },
                    layoutMeasurement: { height: 400, width: 320 },
                },
            });
            act(() => host.props.onLayout({ nativeEvent: { layout: { height: 400, width: 320 } } }));
            act(() => host.props.onScrollBeginDrag(event(600)));
            act(() => host.props.onScroll(event(600)));
            if (nextDrag || name !== "onScrollEndDrag") {
                act(() => host.props.onScrollEndDrag(event(600)));
                act(() => host.props.onMomentumScrollBegin(event(600)));
            }
            act(() => host.props.onScroll(event(400)));
            const state = () => ref.current!.getState();
            const shift = count * 50;
            act(() => tree.update(render([...Array.from({ length: count }, (_, i) => i - count), ...data])));
            expect(state().scroll).toBe(400 + shift);
            if (nextDrag) {
                act(() => host.props.onMomentumScrollEnd(event(400)));
                act(() => host.props.onScrollBeginDrag(event(400)));
            }
            // The last scroll from the old content may reach JS after the new rows commit.
            const old = event(250, 5000.33);
            act(() => host.props[name](old));
            expect(receive).toHaveBeenCalledWith(old);
            expect(state().scroll).toBe(400 + shift);
            expect(state().startBuffered).toBeLessThanOrEqual(8 + count);
            expect(state().endBuffered).toBeGreaterThanOrEqual(15 + count);
            act(() => host.props.onScroll(event(150)));
            expect(state().scroll).toBe(400 + shift);
            if (name === "onScrollEndDrag")
                act(() => host.props.onMomentumScrollBegin(event(100 + shift, 5000 + shift)));
            act(() => host.props.onScroll(event(100 + shift, 5000 + shift)));
            expect(state().scroll).toBe(100 + shift);
            act(() => host.props.onScroll(event(200, 5000 + shift)));
            expect(state().scroll).toBe(200);
        } finally {
            act(() => tree?.unmount());
            Object.assign(Platform, { OS: os });
        }
    },
);

test.each([
    [true, true, "initial"],
    [false, false, "initial"],
    [true, false, "before drag"],
    [false, true, "before drag"],
    [true, false, "during drag"],
    [false, true, "during drag"],
] as const)("iOS custom scroll view forwarding %p to %p (%s)", (initial, forward, change) => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "ios" });
    let tree!: ReactTestRenderer;
    let surface!: ScrollViewProps;
    const ref = React.createRef<Handle>();
    const writes: number[] = [];
    let switchHost!: (enabled: boolean) => void;
    const Host = React.forwardRef((props: ScrollViewProps, forwarded) => {
        const [enabled, set] = React.useState(initial);
        switchHost = set;
        const current = React.useRef<ScrollViewProps | undefined>(undefined);
        React.useLayoutEffect(() => {
            current.current = enabled ? props : undefined;
        });
        surface = props;
        React.useImperativeHandle(
            forwarded,
            () => ({
                getScrollResponder: () => ({ props: current.current }),
                scrollTo: ({ y }: { y: number }) => writes.push(y),
            }),
            [],
        );
        return <View>{props.children}</View>;
    });
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={Array.from({ length: 60 }, (_, i) => i)}
                    estimatedItemSize={50}
                    keyExtractor={String}
                    ref={ref}
                    renderItem={() => null}
                    renderScrollComponent={(props) => <Host {...props} />}
                />,
            );
        });
        act(() => surface.onLayout!({ nativeEvent: { layout: { height: 200, width: 320 } } } as never));
        if (change === "before drag") act(() => switchHost(forward));
        const event = { nativeEvent: { contentOffset: { y: 400 } } } as never;
        act(() => surface.onScrollBeginDrag!(event));
        act(() => surface.onScroll!(event));
        act(() => surface.onScrollEndDrag!(event));
        act(() => surface.onMomentumScrollBegin!(event));
        const marker = () =>
            tree.root.findAll((r) => r.type === View && r.props.style?.width === 0 && r.props.style.transform)[0]?.props
                .style.transform[0].translateY;
        const before = marker();
        if (change === "during drag") act(() => switchHost(forward));
        // An anchor that appears midway through the gesture has no starting position.
        const anchored = forward && (change !== "during drag" || initial);
        act(() => ref.current!.setItemSize("7", { height: 80, width: 320 }));
        expect(ref.current!.getState().scroll).toBe(430);
        expect(writes).toEqual(anchored ? [] : [430]);
        if (anchored) expect(marker() - before).toBe(30);
        else if (change === "during drag") expect(marker()).toBe(before);
        else expect(marker()).toBeUndefined();
    } finally {
        act(() => tree?.unmount());
        Object.assign(Platform, { OS: system });
    }
});

test.each(["onScroll", "onScrollEndDrag", "onMomentumScrollEnd"] as const)(
    "iOS keeps the visible rows when %s predates a large measured correction",
    (name) => {
        const os = Platform.OS;
        Object.assign(Platform, { OS: "ios" });
        const ref = React.createRef<Handle>();
        const receive = jest.fn();
        let tree!: ReactTestRenderer;
        try {
            act(() => {
                tree = TestRenderer.create(
                    <LegendList
                        data={Array.from({ length: 200 }, (_, i) => i)}
                        estimatedItemSize={50}
                        keyExtractor={String}
                        {...{ [name]: receive }}
                        recycleItems
                        ref={ref}
                        renderItem={() => null}
                    />,
                );
            });
            const host = tree.root.findByType(ScrollView);
            const event = (y: number, height: number) => ({
                nativeEvent: {
                    contentOffset: { y },
                    contentSize: { height },
                    layoutMeasurement: { height: 400, width: 320 },
                },
            });
            const state = () => ref.current!.getState();
            const window = () => [state().startBuffered, state().endBuffered];
            act(() => host.props.onLayout({ nativeEvent: { layout: { height: 400, width: 320 } } }));
            act(() => host.props.onScrollBeginDrag(event(3000, 10_000)));
            act(() => host.props.onScroll(event(3000, 10_000)));
            if (name !== "onScrollEndDrag") {
                act(() => host.props.onScrollEndDrag(event(3000, 10_000)));
                act(() => host.props.onMomentumScrollBegin(event(3000, 10_000)));
            }
            act(() => host.props.onScroll(event(2990, 10_000)));
            act(() => ref.current!.setItemSize("58", { height: 700, width: 320 }));
            expect(state().scroll).toBe(3640);
            const kept = window();
            // Fabric has not mounted the correction, so the host still reports its old offset and height.
            const old = event(2970, 10_000);
            act(() => host.props[name](old));
            expect(receive).toHaveBeenCalledWith(old);
            expect(state().scroll).toBe(3640);
            expect(window()).toEqual(kept);
            if (name === "onMomentumScrollEnd") return;
            // The mounted correction moves the live offset. Events with the new height count again, wherever they are.
            act(() => host.props.onScroll(event(2970, 10_650)));
            expect(state().scroll).toBe(2970);
        } finally {
            act(() => tree?.unmount());
            Object.assign(Platform, { OS: os });
        }
    },
);

test.each(["onScroll", "onScrollEndDrag", "onMomentumScrollEnd"] as const)(
    "iOS accepts %s after two measurements change the anchor but preserve total height",
    (name) => {
        const os = Platform.OS;
        Object.assign(Platform, { OS: "ios" });
        const ref = React.createRef<Handle>();
        const receive = jest.fn();
        let tree!: ReactTestRenderer;
        try {
            act(() => {
                tree = TestRenderer.create(
                    <LegendList
                        data={Array.from({ length: 200 }, (_, i) => i)}
                        estimatedItemSize={50}
                        keyExtractor={String}
                        {...{ [name]: receive }}
                        recycleItems
                        ref={ref}
                        renderItem={() => null}
                    />,
                );
            });
            const host = tree.root.findByType(ScrollView);
            const event = (y: number, height: number) => ({
                nativeEvent: {
                    contentOffset: { y },
                    contentSize: { height },
                    layoutMeasurement: { height: 400, width: 320 },
                },
            });
            const state = () => ref.current!.getState();
            act(() => host.props.onLayout({ nativeEvent: { layout: { height: 400, width: 320 } } }));
            act(() => host.props.onScrollBeginDrag(event(3000, 10_000)));
            act(() => host.props.onScroll(event(3000, 10_000)));
            if (name !== "onScrollEndDrag") {
                act(() => host.props.onScrollEndDrag(event(3000, 10_000)));
                act(() => host.props.onMomentumScrollBegin(event(3000, 10_000)));
            }
            act(() => host.props.onScroll(event(2990, 10_000)));
            act(() => {
                ref.current!.setItemSize("58", { height: 90, width: 320 });
                ref.current!.setItemSize("64", { height: 10, width: 320 });
            });
            expect(state().scroll).toBe(3030);
            expect(state().contentLength).toBe(10_000);
            // Both new sizes have mounted. The user has dragged back to the old offset.
            const current = event(2980, 10_000);
            act(() => host.props[name](current));
            expect(receive).toHaveBeenCalledWith(current);
            expect(state().scroll).toBe(2980);
        } finally {
            act(() => tree?.unmount());
            Object.assign(Platform, { OS: os });
        }
    },
);

test("an explicit carousel height tolerates pixel rounding as its recycled parent moves", () => {
    const os = Platform.OS;
    const ratio = spyOn(PixelRatio, "get").mockReturnValue(2.625);
    Object.assign(Platform, { OS: "android" });
    let tree!: ReactTestRenderer;
    let size: ReturnType<typeof useListScrollSize> | undefined;
    const Probe = () => {
        size = useListScrollSize();
        return null;
    };
    const fixed = jest.fn(() => 80);
    const receive = jest.fn();
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={Array.from({ length: 100 }, (_, i) => i)}
                    getFixedItemSize={fixed}
                    horizontal
                    keyExtractor={String}
                    onLayout={receive}
                    recycleItems
                    renderItem={() => <Probe />}
                    style={[{ height: 120 }, { height: 100 }]}
                />,
            );
        });
        const host = () => tree.root.findByType(ScrollView);
        const layout = (height: number, width = 320) => {
            const event = { nativeEvent: { layout: { height, width } } };
            act(() => host().props.onLayout(event));
            expect(receive).toHaveBeenLastCalledWith(event);
        };
        layout(100.19047546386719);
        const calls = fixed.mock.calls.length;
        expect(calls).toBeGreaterThan(0);
        layout(99.80952453613281);
        expect(fixed.mock.calls.length).toBe(calls);
        expect(size).toMatchObject({ height: 100, width: 320 });
        layout(97);
        expect(size).toMatchObject({ height: 97, width: 320 });
        layout(100.19047546386719, 480);
        expect(size).toMatchObject({ height: 100, width: 480 });
    } finally {
        act(() => tree?.unmount());
        ratio.mockRestore();
        Object.assign(Platform, { OS: os });
    }
});

test("iOS ignores superseded masonry scroll corrections until a drag takes over", () => {
    const previous = Platform.OS;
    Platform.OS = "ios";
    const List = MasonryList;
    const ref = React.createRef<LegendListRef>();
    const data = Array.from({ length: 1000 }, (_, i) => i);
    const list = (columns: number) => (
        <List data={data} estimatedItemSize={100} numColumns={columns} ref={ref} renderItem={() => null} />
    );
    let tree!: ReactTestRenderer;
    const host = () => tree.root.findByType(ScrollView).props;
    const scroll = (y: number) => ({
        nativeEvent: { contentOffset: { y }, contentSize: { height: 25000 }, layoutMeasurement: { height: 400 } },
    });
    try {
        act(() => {
            tree = TestRenderer.create(list(2));
        });
        act(() => host().onLayout({ nativeEvent: { layout: { height: 400, width: 360 } } }));
        act(() => host().onScroll(scroll(6000)));
        act(() => tree.update(list(4)));
        expect(ref.current!.getState().scroll).toBe(3000);
        act(() => host().onScroll(scroll(6000)));
        expect(ref.current!.getState().scroll).toBe(3000);
        act(() => host().onScroll(scroll(3000)));
        act(() => host().onScroll(scroll(6000)));
        expect(ref.current!.getState().scroll).toBe(3000);
        const distance = ref.current!.getState().distanceFromEnd;
        act(() => host().onMomentumScrollEnd(scroll(6000)));
        expect(ref.current!.getState().distanceFromEnd).toBe(distance);
        act(() => host().onScrollBeginDrag(scroll(3000)));
        act(() => host().onScroll(scroll(3100)));
        expect(ref.current!.getState().scroll).toBe(3100);
    } finally {
        act(() => tree.unmount());
        Platform.OS = previous;
    }
});

test.each([3, 20])("opens Android RTL at index zero with %i rows", (count) => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    const clock = installFakeClock();
    let tree!: ReactTestRenderer;
    const writes: number[] = [];
    let surface!: ScrollViewProps;
    const Host = React.forwardRef((props: ScrollViewProps, ref) => {
        surface = props;
        React.useImperativeHandle(ref, () => ({
            measure: (read: (x: number, y: number, width: number, height: number) => void) => read(0, 0, 300, 300),
            scrollTo: ({ x }: { x: number }) => writes.push(x),
        }));
        return <View>{props.children}</View>;
    });
    const opacities = () =>
        tree.root
            .findAll((node) => node.type === View && node.props.style?.opacity !== undefined)
            .map((node) => node.props.style.opacity);
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={Array.from({ length: count }, (_, i) => i)}
                    estimatedItemSize={50}
                    getFixedItemSize={() => 50}
                    horizontal
                    initialScrollIndex={0}
                    keyExtractor={String}
                    renderItem={() => null}
                    renderScrollComponent={(props) => <Host {...props} />}
                    rtl
                />,
            );
        });
        const scroll = (x: number) =>
            act(() =>
                surface.onScroll!({
                    nativeEvent: {
                        contentOffset: { x, y: 0 },
                        contentSize: { height: 300, width: count * 50 },
                        layoutMeasurement: { height: 300, width: 300 },
                    },
                } as any),
            );
        act(() => clock.advance(48));
        if (count === 20) {
            // React Native's first layout moves an RTL host to its right edge, which is index zero.
            // Nothing needs to be sent. The list waits for that report.
            expect(opacities()).toContain(0);
            scroll(700);
        }
        // Three rows fit in the viewport, so the host can't move and the list sends offset 0 as before.
        expect(writes).toEqual(count === 20 ? [] : [0]);
        expect(opacities()).not.toContain(0);
    } finally {
        act(() => tree?.unmount());
        clock.restore();
        Object.assign(Platform, { OS: system });
    }
});

// A wide Android RTL host for the opening tests: 20 rows of 50 in a 300 viewport, so native 700 is index zero.
function openAndroidRtl(props: Partial<React.ComponentProps<typeof LegendList<number>>>) {
    const writes: number[] = [];
    let surface!: ScrollViewProps;
    let tree!: ReactTestRenderer;
    const Host = React.forwardRef((next: ScrollViewProps, ref) => {
        surface = next;
        React.useImperativeHandle(ref, () => ({
            measure: (read: (x: number, y: number, width: number, height: number) => void) => read(0, 0, 300, 300),
            scrollTo: ({ x }: { x: number }) => writes.push(x),
        }));
        return <View>{next.children}</View>;
    });
    act(() => {
        tree = TestRenderer.create(
            <LegendList
                data={Array.from({ length: 20 }, (_, i) => i)}
                estimatedItemSize={50}
                getFixedItemSize={() => 50}
                horizontal
                keyExtractor={String}
                renderItem={() => null}
                renderScrollComponent={(next) => <Host {...next} />}
                rtl
                {...props}
            />,
        );
    });
    return {
        opacities: () =>
            tree.root
                .findAll((node) => node.type === View && node.props.style?.opacity !== undefined)
                .map((node) => node.props.style.opacity),
        scroll: (x: number, width = 1000) =>
            act(() =>
                surface.onScroll!({
                    nativeEvent: {
                        contentOffset: { x, y: 0 },
                        contentSize: { height: 300, width },
                        layoutMeasurement: { height: 300, width: 300 },
                    },
                } as any),
            ),
        tree: () => tree,
        writes,
    };
}

test("opens Android RTL at an index with one scroll after the first native report, however late it comes", () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    const clock = installFakeClock();
    let time = 0;
    const now = spyOn(performance, "now").mockImplementation(() => time);
    const list = openAndroidRtl({ initialScrollIndex: 10 });
    try {
        act(() => clock.advance(16));
        // Slow rows keep JS busy, so no frame runs for 2 s. A command sent before the content lays out is lost,
        // so nothing is sent yet.
        time += 2000;
        expect(list.writes).toEqual([]);
        expect(list.opacities()).toContain(0);
        // The first layout moved the host to its right edge (native 700, index zero).
        list.scroll(700);
        // Logical 500 is native 1000 - 300 - 500.
        expect(list.writes).toEqual([200]);
        expect(list.opacities()).toContain(0);
        list.scroll(200);
        expect(list.opacities()).not.toContain(0);
        expect(list.writes).toEqual([200]);
    } finally {
        act(() => list.tree().unmount());
        now.mockRestore();
        clock.restore();
        Object.assign(Platform, { OS: system });
    }
});

test("falls back to sending the Android RTL opening when no native report comes", () => {
    const system = Platform.OS;
    Object.assign(Platform, { OS: "android" });
    const clock = installFakeClock();
    const now = spyOn(performance, "now").mockImplementation(() => clock.now);
    const list = openAndroidRtl({ initialScrollIndex: 10 });
    try {
        // Frames run, so JS is free, but native never reports. After 30 frames the list sends once.
        act(() => clock.advance(29 * 16));
        expect(list.writes).toEqual([]);
        act(() => clock.advance(16));
        expect(list.writes).toEqual([200]);
        expect(list.opacities()).toContain(0);
        // A list whose native view never confirms is still revealed 450 ms later.
        act(() => clock.advance(500));
        expect(list.opacities()).not.toContain(0);
    } finally {
        act(() => list.tree().unmount());
        now.mockRestore();
        clock.restore();
        Object.assign(Platform, { OS: system });
    }
});

test("opens a short Android RTL list in a right-to-left app without waiting for a native report", () => {
    const system = Platform.OS;
    const { isRTL } = I18nManager;
    Object.assign(Platform, { OS: "android" });
    I18nManager.isRTL = true;
    const clock = installFakeClock();
    // Measured rows that fit in the viewport: the host can't move, so native never reports.
    const list = openAndroidRtl({ data: [0, 1, 2], getFixedItemSize: undefined, initialScrollIndex: 0 });
    try {
        act(() => clock.advance(48));
        expect(list.opacities()).not.toContain(0);
        expect(list.writes).toEqual([0]);
    } finally {
        act(() => list.tree().unmount());
        clock.restore();
        I18nManager.isRTL = isRTL;
        Object.assign(Platform, { OS: system });
    }
});

test("Android widens the last page without treating the clamp to its old end as a scroll", () => {
    const previous = Platform.OS;
    Platform.OS = "android";
    const clock = installFakeClock();
    const ref = React.createRef<Handle>();
    let tree: ReactTestRenderer | undefined;
    let surface!: React.ComponentProps<typeof ScrollView>;
    const writes: number[] = [];
    const Host = React.forwardRef((props: React.ComponentProps<typeof ScrollView>, forwarded) => {
        surface = props;
        React.useImperativeHandle(forwarded, () => ({ scrollTo: ({ x }: { x: number }) => writes.push(x) }));
        return null;
    });
    const data = Array.from({ length: 40 }, (_, i) => i);
    const app = (width: number) => (
        <LegendList
            data={data}
            getFixedItemSize={() => width}
            horizontal
            keyExtractor={String}
            ref={ref}
            renderItem={() => null}
            renderScrollComponent={(props) => <Host {...props} />}
        />
    );
    const extent = (width: number) => act(() => surface.onContentSizeChange!(width, 600));
    const layout = (width: number) =>
        act(() => surface.onLayout!({ nativeEvent: { layout: { height: 600, width } } } as never));
    const scroll = (x: number, content: number, width: number) =>
        act(() =>
            surface.onScroll!({
                nativeEvent: {
                    contentOffset: { x },
                    contentSize: { width: content },
                    layoutMeasurement: { width },
                },
            } as never),
        );
    try {
        act(() => {
            tree = TestRenderer.create(app(180));
        });
        layout(180);
        extent(7200);
        scroll(39 * 180, 7200, 180);
        act(() => tree!.update(app(300)));
        layout(300);
        // The wider host mounts before its content, so Android moves back to the old end.
        scroll(7200 - 300, 7200, 300);
        expect(ref.current!.getState().scroll).toBe(39 * 300);
        extent(12000);
        act(() => clock.advance(32));
        expect(writes.at(-1)).toBe(39 * 300);
        scroll(39 * 300, 12000, 300);
        // A reader without a drag can reach the new end before the next write goes out.
        act(() => tree!.update(app(180)));
        layout(180);
        scroll(38 * 180, 7200, 180);
        extent(7200);
        act(() => tree!.update(app(300)));
        layout(300);
        extent(12000);
        scroll(39 * 300, 12000, 300);
        expect(ref.current!.getState().scroll).toBe(39 * 300);
    } finally {
        act(() => tree?.unmount());
        clock.restore();
        Platform.OS = previous;
    }
});

test.each(["before", "after"])(
    "a resized iOS RTL list ignores its write for the old width (%s its commit)",
    (order) => {
        const previous = Platform.OS;
        Platform.OS = "ios";
        let time = 0;
        const now = spyOn(performance, "now").mockImplementation(() => time);
        const ref = React.createRef<Handle>();
        let tree: ReactTestRenderer | undefined;
        let surface!: React.ComponentProps<typeof ScrollView>;
        const writes: number[] = [];
        const Host = React.forwardRef((props: React.ComponentProps<typeof ScrollView>, forwarded) => {
            surface = props;
            React.useImperativeHandle(forwarded, () => ({ scrollTo: ({ x }: { x: number }) => writes.push(x) }));
            return null;
        });
        const data = Array.from({ length: 40 }, (_, i) => i);
        const app = (width: number) => (
            <LegendList
                data={data}
                getFixedItemSize={() => width}
                horizontal
                keyExtractor={String}
                ref={ref}
                renderItem={() => null}
                renderScrollComponent={(props) => <Host {...props} />}
                rtl
            />
        );
        const layout = (width: number) =>
            surface.onLayout!({ nativeEvent: { layout: { height: 600, width } } } as never);
        const scroll = (x: number, page: number) =>
            surface.onScroll!({
                nativeEvent: {
                    contentOffset: { x },
                    contentSize: { width: 40 * page },
                    layoutMeasurement: { width: page },
                },
            } as never);
        try {
            act(() => {
                tree = TestRenderer.create(app(300));
            });
            act(() => layout(300));
            act(() => scroll(12000 - 300 - 3000, 300));
            expect(ref.current!.getState().scroll).toBe(3000);
            // The new pages commit before the host reports its new width, so this write still uses the old one.
            act(() => tree!.update(app(180)));
            const stale = 7200 - 300 - 1800;
            expect(writes.at(-1)).toBe(stale);
            if (order === "before")
                act(() => {
                    layout(180);
                    scroll(stale, 180);
                });
            else {
                act(() => layout(180));
                act(() => scroll(stale, 180));
            }
            // UIKit can deliver no event for the corrected write.
            expect(writes.at(-1)).toBe(7200 - 180 - 1800);
            expect(ref.current!.getState().scroll).toBe(1800);
            // UIKit also reports an ending for each write.
            act(() =>
                surface.onMomentumScrollEnd!({
                    nativeEvent: { contentOffset: { x: stale }, contentSize: { width: 7200 } },
                } as never),
            );
            expect(ref.current!.getState().scroll).toBe(1800);
            expect(ref.current!.getState().distanceFromEnd).toBe(7200 - 180 - 1800);
            // A later scroll to the same offset is the reader's.
            time = 600;
            act(() => scroll(stale, 180));
            expect(ref.current!.getState().scroll).toBe(1920);
            act(() => scroll(7200 - 180 - 1980, 180));
            expect(ref.current!.getState().scroll).toBe(1980);
        } finally {
            act(() => tree?.unmount());
            now.mockRestore();
            Platform.OS = previous;
        }
    },
);

test("leaves overflow visible by default and updates item clipping on reassignment", () => {
    const data = [0, 1, 2];
    const renderItem = ({ item }: { item: number }) => <Text>{String(item)}</Text>;
    const keyExtractor = (_item: number, index: number) => String(index);
    const getFixedItemSize = () => 50;
    const list = (clipItemOverflow?: boolean | ((item: number, index: number) => boolean), items = data) => (
        <LegendList
            clipItemOverflow={clipItemOverflow}
            data={items}
            getFixedItemSize={getFixedItemSize}
            keyExtractor={keyExtractor}
            recycleItems
            renderItem={renderItem}
        />
    );
    let tree!: ReactTestRenderer;
    const overflow = (item: number) => {
        let node = tree.root.find((label) => label.type === Text && label.props.children === String(item)).parent!;
        while (!node.props.style) node = node.parent!;
        return StyleSheet.flatten(node.props.style).overflow;
    };
    try {
        act(() => {
            tree = TestRenderer.create(list());
        });
        act(() =>
            tree.root.findByType(ScrollView).props.onLayout({ nativeEvent: { layout: { height: 200, width: 320 } } }),
        );
        expect(data.map(overflow)).toEqual([undefined, undefined, undefined]);
        act(() => tree.update(list(true)));
        expect(data.map(overflow)).toEqual(["hidden", "hidden", "hidden"]);
        expect(tree.root.findByType(ScrollView).props).not.toHaveProperty("clipItemOverflow");
        const shouldClip = (item: number, index: number) => item !== 1 && index !== 2;
        act(() => tree.update(list(shouldClip)));
        expect(data.map(overflow)).toEqual(["hidden", undefined, undefined]);
        act(() => tree.update(list(shouldClip, [1, 0, 2])));
        expect(data.map(overflow)).toEqual(["hidden", undefined, undefined]);
        act(() => tree.update(list(false)));
        expect(data.map(overflow)).toEqual([undefined, undefined, undefined]);
    } finally {
        act(() => tree?.unmount());
    }
});

test.each([false, true])(
    "macOS batches end growth until the next frame unless the reader scrolls away (%p)",
    (leave) => {
        const system = Platform.OS;
        Object.assign(Platform, { OS: "macos" });
        const clock = installFakeClock();
        const list = motionList({ synchronous: { getController: () => () => null } });
        try {
            list.grow(1);
            act(() => clock.advance(64));
            expect(list.writes).toEqual([750]);

            list.grow(2);
            list.grow(3);
            // AppKit acknowledges the previous write after the next append has committed.
            list.run("onMomentumScrollEnd", 750);
            expect(list.writes).toEqual([750]);
            if (leave) list.scroll(450, 1150);
            act(() => clock.advance(64));
            expect(list.writes).toEqual(leave ? [750] : [750, 850]);
            expect(list.ref.current!.getState().scroll).toBe(leave ? 450 : 850);
        } finally {
            list.unmount();
            clock.restore();
            Object.assign(Platform, { OS: system });
        }
    },
);

test.each(["ios", "android"])("%s stops correcting a missed end after one retry", (os) => {
    const saved = Platform.OS;
    Object.assign(Platform, { OS: os });
    const clock = installFakeClock();
    const now = spyOn(performance, "now").mockImplementation(() => clock.now);
    const list = motionList({ getFixedItemSize: undefined });
    try {
        list.extent(1000);
        list.grow(4);
        list.extent(1200);
        // A mounted write may still be unconfirmed after the mount fallback expires.
        if (os === "android") act(() => clock.advance(520));
        expect(list.writes).toEqual([900]);
        list.scroll(750, 1200);
        act(() => clock.advance(160));
        expect(list.writes).toEqual([900, 900]);
        const count = list.writes.length;
        list.scroll(750, 1200);
        act(() => clock.advance(500));
        expect(list.writes).toHaveLength(count);
    } finally {
        list.unmount();
        now.mockRestore();
        clock.restore();
        Object.assign(Platform, { OS: saved });
    }
});
