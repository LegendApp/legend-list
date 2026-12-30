import { expect, it, mock } from "bun:test";
import { WorkKey } from "../../src/core/ScheduledWork";
import "../setup";

import * as React from "react";
import type { ReactTestRendererJSON } from "react-test-renderer";

import { MutationDataSource } from "../../example/screens/fixtures/MutationDataSource";
import { Controller as NativeController } from "../../packages/synchronous-scroll/src/Controller";
import { replaceScrollTarget } from "../../src/core/cancelImperativeScroll";
import { Platform } from "../../src/platform/Platform";
import { LegendList } from "../../src/react-native";
import { type StateContext, set$, useStateContext } from "../../src/state/state";
import type { LegendListRef } from "../../src/types.base";
import type { SynchronousScrollControllerProps } from "../../src/types.react-native";
import { act, render } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

it("attaches the controller before the first frame when the scroll host attaches after its children", () => {
    const os = Platform.OS;
    Platform.OS = "ios";
    const clock = installFakeClock();
    const Host = React.forwardRef(({ children }: React.PropsWithChildren, ref) => {
        React.useImperativeHandle(ref, () => ({ getNativeScrollRef: () => ({ tag: 42 }), measure: () => {} }), []);
        return React.createElement("NativeScrollHost", null, children);
    });
    try {
        const list = render(
            <LegendList
                data={[]}
                recycleItems
                renderItem={() => null}
                renderScrollComponent={(props) => <Host {...props} />}
                synchronous={{ getController: () => NativeController }}
            />,
        );
        expect(list.toJSON()).toMatchObject({
            children: expect.arrayContaining([
                expect.objectContaining({
                    props: expect.objectContaining({ scrollTag: 42 }),
                    type: "LegendListSynchronousScroll",
                }),
            ]),
        });
        list.unmount();
    } finally {
        clock.restore();
        Platform.OS = os;
    }
});

it("retries on the next frame if the host is still unavailable in the parent layout effect", () => {
    const clock = installFakeClock();
    const scrollViewRef = { current: null as null | { tag: number } };
    const resolveScrollTagRef = { current: null as null | (() => void) };
    try {
        const list = render(
            <NativeController
                onPrepareScroll={() => {}}
                resolveScrollTagRef={resolveScrollTagRef}
                scrollViewRef={scrollViewRef}
            />,
        );
        act(() => {
            resolveScrollTagRef.current?.();
        });
        expect(list.toJSON()).toBeNull();
        scrollViewRef.current = { tag: 17 };
        act(() => clock.advance(32));
        expect(list.toJSON()).toMatchObject({ props: expect.objectContaining({ scrollTag: 17 }) });
        expect(resolveScrollTagRef.current).toBeNull();
        list.unmount();
    } finally {
        clock.restore();
    }
});

it("keeps the native scroll host as the only child under a gesture detector", () => {
    const os = Platform.OS;
    Platform.OS = "ios";
    const Controller = () => React.createElement("NativeController");
    const list = render(
        <LegendList
            data={[]}
            recycleItems
            renderItem={() => null}
            renderScrollComponent={({ children }) => React.createElement("NativeScrollHost", null, children)}
            synchronous={{ getController: () => Controller }}
        />,
    );
    try {
        expect(list.toJSON()).toMatchObject({
            children: expect.arrayContaining([expect.objectContaining({ type: "NativeController" })]),
            type: "NativeScrollHost",
        });
    } finally {
        list.unmount();
        Platform.OS = os;
    }
});

it("keeps the active preparation across a suspended replacement until the data commits", () => {
    const os = Platform.OS;
    Platform.OS = "ios";
    const pending = new Promise<never>(() => {});
    let suspended = false;
    function Gate() {
        suspended = true;
        throw pending;
    }
    let committed: SynchronousScrollControllerProps;
    let ctx: StateContext;
    function Controller(props: SynchronousScrollControllerProps) {
        const context = useStateContext();
        React.useLayoutEffect(() => {
            ctx = context;
            committed = props;
        });
        return null;
    }
    const synchronous = { getController: () => Controller };
    const data = Array.from({ length: 50 }, (_, i) => i);
    const app = (dataVersion: number, suspend = false) => (
        <React.Suspense fallback={null}>
            <LegendList
                data={data}
                dataVersion={dataVersion}
                estimatedItemSize={50}
                estimatedListSize={{ height: 200, width: 320 }}
                recycleItems
                renderItem={() => null}
                synchronous={synchronous}
            />
            {suspend && <Gate />}
        </React.Suspense>
    );
    let renderer: ReactTestRenderer | undefined;
    try {
        act(() => {
            renderer = TestRenderer.create(app(0));
        });
        const original = committed!;
        act(() => original.onPrepareScroll(1000, 0));
        const preparation = ctx!.state.scrollPreparation;
        expect(preparation?.destination).toBe(1000);
        act(() => React.startTransition(() => renderer!.update(app(1, true))));
        expect(suspended).toBe(true);
        expect(ctx!.state.scrollPreparation).toBe(preparation);
        expect(committed!.generation).toBe(original.generation);
        act(() => renderer!.update(app(1)));
        expect(committed!.generation).toBe(original.generation! + 1);
        expect(ctx!.state.scrollPreparation).toBeUndefined();
        act(() => original.onPrepareScroll(1200, 0));
        expect(ctx!.state.scrollPreparation).toBeUndefined();
        act(() => committed.onPrepareScroll(1300, 0));
        expect(ctx!.state.scrollPreparation?.destination).toBe(1300);
    } finally {
        act(() => renderer?.unmount());
        Platform.OS = os;
    }
});

it.each(["ios", "android", "macos", "windows"] as const)("lets the native adapter decide availability on %s", (os) => {
    const previous = Platform.OS;
    Platform.OS = os;
    const synchronous = { getController: mock(() => undefined) };
    try {
        const list = render(<LegendList data={[]} recycleItems renderItem={() => null} synchronous={synchronous} />);
        expect(synchronous.getController).toHaveBeenCalledTimes(1);
        list.unmount();
    } finally {
        Platform.OS = previous;
    }
});

it("only resolves native sticky headers for an active controller with sticky rows", () => {
    const getStickyHeader = mock(() => undefined);
    const adapter = { getController: () => () => null, getStickyHeader };
    const unavailable = { getController: () => undefined, getStickyHeader };
    const list = (synchronous: typeof adapter | typeof unavailable, indices?: number[]) => (
        <LegendList data={[1, 2]} renderItem={() => null} stickyHeaderIndices={indices} synchronous={synchronous} />
    );
    const rendered = render(list(unavailable, [0]));
    try {
        rendered.rerender(list(adapter));
        expect(getStickyHeader).not.toHaveBeenCalled();
        rendered.rerender(list(adapter, [0]));
        rendered.rerender(list(adapter, [1]));
        expect(getStickyHeader).toHaveBeenCalledTimes(1);
    } finally {
        rendered.unmount();
    }
});

it("passes the native scroll identity through the adapter only when its controller is available", () => {
    const os = Platform.OS;
    Platform.OS = "android";
    const getScrollViewNativeID = mock((nativeID: string | undefined) => `encoded:${nativeID ?? ""}`);
    const renderScrollComponent = mock((_props: { nativeID?: string }) => null);
    const enabled = { getController: () => () => null, getScrollViewNativeID };
    const unavailable = { getController: () => undefined, getScrollViewNativeID };
    const list = (synchronous: typeof enabled | typeof unavailable | undefined, nativeID?: string) => (
        <LegendList
            data={[]}
            nativeID={nativeID}
            recycleItems
            renderItem={() => null}
            renderScrollComponent={renderScrollComponent}
            synchronous={synchronous}
        />
    );
    const rendered = render(list(unavailable, "original"));
    try {
        expect(renderScrollComponent.mock.calls.at(-1)?.[0].nativeID).toBe("original");
        expect(getScrollViewNativeID).not.toHaveBeenCalled();
        rendered.rerender(list(enabled));
        expect(renderScrollComponent.mock.calls.at(-1)?.[0].nativeID).toBe("encoded:");
        rendered.rerender(list(enabled, "updated"));
        expect(renderScrollComponent.mock.calls.at(-1)?.[0].nativeID).toBe("encoded:updated");
        rendered.rerender(list(undefined, "updated"));
        expect(renderScrollComponent.mock.calls.at(-1)?.[0].nativeID).toBe("updated");
    } finally {
        rendered.unmount();
        Platform.OS = os;
    }
});

it.each([
    ["array", false, "ios"],
    ["array", false, "macos"],
    ["array", true, "ios"],
    ["data source", false, "ios"],
] as const)("pins both viewports for %s with paging %s on %s", (mode, pagingEnabled, platform) => {
    const os = Platform.OS;
    const clock = installFakeClock();
    let controller: SynchronousScrollControllerProps | undefined;
    let scrollProps: any;
    let ctx: StateContext;
    const scrollRef = {
        getScrollableNode: () => ({}),
        measure: (callback: (x: number, y: number, width: number, height: number) => void) => callback(0, 0, 300, 200),
        scrollTo: () => {},
    };
    function Surface({ ref, ...props }: React.ComponentProps<"div"> & { ref: React.Ref<typeof scrollRef> }) {
        scrollProps = props;
        ctx = useStateContext();
        React.useImperativeHandle(ref, () => scrollRef);
        return <>{props.children}</>;
    }
    function Controller(props: SynchronousScrollControllerProps) {
        controller = props;
        return null;
    }
    const synchronous = { getController: mock(() => Controller) };
    const renderBody = mock(() => null);
    function Body() {
        return renderBody();
    }
    const data = Array.from({ length: 100 }, (_, index) => ({ index }));
    const dataSource = new MutationDataSource({
        generatedItemFactory: (index) => ({ index }),
        generatedKeyPrefix: "row-",
        length: data.length,
    });
    const list = (
        enabled: boolean,
        dataVersion = 0,
        adapter: { getController: () => typeof Controller } = synchronous,
    ) => (
        <LegendList
            alwaysRender={{ indices: [99] }}
            {...(mode === "array" ? { data, dataVersion } : { dataSource })}
            drawDistance={platform === "macos" ? 200 : 0}
            estimatedItemSize={50}
            estimatedListSize={{ height: 200, width: 300 }}
            getFixedItemSize={() => 50}
            pagingEnabled={pagingEnabled}
            recycleItems
            renderItem={({ index }) => (index === 41 ? <Body /> : null)}
            renderScrollComponent={(props: any) => <Surface {...props} />}
            synchronous={enabled ? adapter : undefined}
        />
    );
    Platform.OS = "web";
    const rendered = render(list(true));
    try {
        expect(synchronous.getController).not.toHaveBeenCalled();
        Platform.OS = platform;
        rendered.rerender(list(false));
        expect(synchronous.getController).not.toHaveBeenCalled();
        rendered.rerender(list(true));

        act(() => {
            scrollProps.onLayout({ nativeEvent: { layout: { height: 200, width: 300, x: 0, y: 0 } } });
            clock.advance(300);
        });
        expect(synchronous.getController).toHaveBeenCalledTimes(1);
        expect(scrollProps.pagingEnabled).toBe(pagingEnabled);
        expect(controller?.scrollViewRef.current).toBe(scrollRef);
        function hasNativeID(node: ReactTestRendererJSON | string | null, id: string): boolean {
            return (
                !!node &&
                typeof node !== "string" &&
                (node.props.nativeID === id || !!node.children?.some((child) => hasNativeID(child, id)))
            );
        }
        function scrollTo(y: number) {
            act(() =>
                scrollProps.onScroll({
                    nativeEvent: {
                        contentOffset: { x: 0, y },
                        contentSize: { height: 5000, width: 300 },
                        layoutMeasurement: { height: 200, width: 300 },
                    },
                    timeStamp: Date.now(),
                }),
            );
        }

        const mounted = (id: string) => [rendered.toJSON()].flat().some((root) => hasNativeID(root, id));
        const row = (index: number) => mounted(`legend-list-sync-row:${index}`);
        expect(mounted("legend-list-sync-row-layer")).toBe(true);
        expect(row(0)).toBeTruthy();
        expect(row(40)).toBeFalsy();
        expect(row(99)).toBeTruthy();

        if (platform === "macos") {
            expect(ctx!.state.endBuffered).toBeGreaterThan(ctx!.state.endNoBuffer!);
            act(() => controller!.onPrepareScroll(50, 0));
            expect(ctx!.state.endBuffered).toBeGreaterThan(ctx!.state.endNoBuffer!);
        }
        if (platform === "macos") act(() => controller!.onScrollbarDrag!(true));
        act(() => controller!.onPrepareScroll(2000, 0));
        expect(ctx!.state.endBuffered).toBe(ctx!.state.endNoBuffer);
        expect(row(0)).toBeTruthy();
        expect(row(39)).toBeFalsy();
        expect(row(40)).toBeTruthy();
        expect(row(99)).toBeTruthy();

        const key = ctx!.state.idCache[41]!;
        const slot = ctx!.state.containerItemKeys.get(key)!;
        const generation = ctx!.state.containerSlots[slot].generation;
        expect(renderBody).toHaveBeenCalledTimes(1);
        act(() => set$(ctx!, `containerPosition${slot}`, 2051));
        act(() => set$(ctx!, `containerPosition${slot}`, 2050));
        expect(renderBody).toHaveBeenCalledTimes(1);
        // An upward coast can uncover a fraction of the row before a boundary.
        act(() => controller!.onPrepareScroll(1999.6, 0));
        expect(row(39)).toBeTruthy();
        expect(ctx!.state.containerItemKeys.get(key)).toBe(slot);
        expect(ctx!.state.containerSlots[slot].generation).toBe(generation);
        expect(renderBody).toHaveBeenCalledTimes(1);
        expect(row(43)).toBeTruthy();

        act(() => controller!.onPrepareScroll(1500, 0));
        expect(row(0)).toBeTruthy();
        expect(row(30)).toBeTruthy();
        expect(row(40)).toBeFalsy();
        act(() => controller!.onPrepareScroll(2000, pagingEnabled ? 0 : 1850));
        if (!pagingEnabled) {
            // Native can advance partway while the rest of the destination is mounting.
            scrollTo(1925);
            expect(ctx!.state.scroll).toBe(1925);
            expect(row(37)).toBeTruthy();
            expect(row(43)).toBeTruthy();
        }
        act(() => controller!.onPrepareScroll(null, 2000));
        expect(row(43)).toBeTruthy();
        expect(row(40)).toBeTruthy();
        scrollTo(2050);
        act(() => clock.advance(32));
        expect(ctx!.state.scrollPreparation).toBeUndefined();
        expect([...ctx!.state.props.alwaysRenderIndicesSet]).toEqual([99]);
        expect(row(41)).toBeTruthy();
        if (platform === "macos") {
            expect(ctx!.state.endBuffered).toBe(ctx!.state.endNoBuffer);
            act(() => controller!.onScrollbarDrag!(false));
            expect(ctx!.state.endBuffered).toBeGreaterThan(ctx!.state.endNoBuffer!);
            act(() => controller!.onScrollbarDrag!(true));
        }
        expect(row(99)).toBeTruthy();

        act(() => controller!.onPrepareScroll(3000, 2050));
        if (platform === "macos") act(() => controller!.onScrollbarDrag!(false));
        expect(row(60)).toBeTruthy();
        expect(ctx!.state.endBuffered).toBe(ctx!.state.endNoBuffer);
        act(() => controller!.onPrepareScroll(null));
        if (platform === "macos") expect(ctx!.state.endBuffered).toBeGreaterThan(ctx!.state.endNoBuffer!);
        expect(ctx!.state.scrollPreparation).toBeUndefined();
        expect([...ctx!.state.props.alwaysRenderIndicesSet]).toEqual([99]);

        act(() => controller!.onPrepareScroll(3000, 2050));
        act(() => controller!.onPrepareScroll(null, 3000));
        expect(row(60)).toBeTruthy();
        act(() => clock.advance(550));
        expect(ctx!.state.scrollPreparation).toBeUndefined();
        expect([...ctx!.state.props.alwaysRenderIndicesSet]).toEqual([99]);

        const previous = controller!;
        const previousGeneration = previous.generation;
        act(() => controller!.onPrepareScroll(3000, 2050));
        if (mode === "array") {
            rendered.rerender(list(true, 1));
        } else {
            act(() => dataSource.move(60, 65, 1));
        }
        expect(controller!.generation).not.toBe(previousGeneration);
        expect(ctx!.state.scrollPreparation).toBeUndefined();
        expect([...ctx!.state.props.alwaysRenderIndicesSet]).toEqual([99]);

        act(() => previous.onPrepareScroll(2000, 0));
        expect(ctx!.state.scrollPreparation).toBeUndefined();
        const replaced = controller!;
        rendered.rerender(list(true, 1, { getController: () => (props) => Controller(props) }));
        expect(controller!.generation).toBe(replaced.generation);
        act(() => replaced.onPrepareScroll(2000, 0));
        expect(ctx!.state.scrollPreparation).toBeUndefined();

        // Reusing a component type must not revive the listener from its previous mount.
        rendered.rerender(list(true, 1));
        act(() => replaced.onPrepareScroll(2000, 0));
        expect(ctx!.state.scrollPreparation).toBeUndefined();

        const detached = controller!;
        act(() => detached.onPrepareScroll(1000, 0));
        expect(row(20)).toBeTruthy();
        expect(ctx!.state.scheduledWork.has(WorkKey.scrollPreparation)).toBe(true);
        rendered.rerender(list(false, 1));
        act(() => detached.onPrepareScroll(2000, 0));
        expect(ctx!.state.scheduledWork.has(WorkKey.scrollPreparation)).toBe(false);
        expect(ctx!.state.scrollPreparation).toBeUndefined();
        expect(mounted("legend-list-sync-row-layer")).toBe(false);
        expect(row(40)).toBeFalsy();
    } finally {
        rendered.unmount();
        Platform.OS = os;
        clock.restore();
    }
});

it.each([
    "held",
    "queued",
    "queued landing",
    "queued cancel",
    "cancel",
    "noop",
    "fallback",
    "fallback delayed",
    "fallback later",
    "shift cancel",
    "tail resize",
    "tail resize cancel",
    "reverse",
    "explicit",
    "ios",
    "ios animated",
    "ios animated cancel",
    "disabled",
    "disable while held",
] as const)("handles end follow during synchronous preparation (%s)", (scenario) => {
    const os = Platform.OS;
    Platform.OS = scenario.startsWith("ios") ? "ios" : "macos";
    const clock = installFakeClock();
    const listRef = React.createRef<LegendListRef>();
    let controller: SynchronousScrollControllerProps;
    let ctx!: StateContext;
    let surface: any;
    const scrollTo = mock(() => {});
    function Surface({ ref, ...props }: any) {
        surface = props;
        React.useImperativeHandle(ref, () => ({
            getScrollableNode: () => ({}),
            measure: (callback: any) => callback(0, 0, 300, 200),
            scrollTo,
        }));
        return props.children;
    }
    function Controller(props: SynchronousScrollControllerProps) {
        ctx = useStateContext();
        controller = props;
        return null;
    }
    const data = Array.from({ length: 100 }, (_, i) => i);
    const list = (enabled: boolean) => (
        <LegendList
            data={data}
            estimatedItemSize={50}
            estimatedListSize={{ height: 200, width: 300 }}
            getFixedItemSize={(_, index) => (index === 99 ? undefined : 50)}
            maintainScrollAtEnd
            recycleItems
            ref={listRef}
            renderItem={() => null}
            renderScrollComponent={(props: any) => <Surface {...props} />}
            synchronous={enabled ? { getController: () => Controller } : undefined}
        />
    );
    const rendered = render(list(scenario !== "disabled"));
    const scroll = (y: number) =>
        act(() =>
            surface.onScroll({
                nativeEvent: {
                    contentOffset: { x: 0, y },
                    contentSize: { height: y === 4780 ? 4980 : y === 4800 ? 5000 : 5020, width: 300 },
                    layoutMeasurement: { height: 200, width: 300 },
                },
                timeStamp: Date.now(),
            }),
        );
    const measure = () => act(() => listRef.current!.setItemSize("99", { height: 70, width: 300 }));
    try {
        act(() => surface.onLayout({ nativeEvent: { layout: { height: 200, width: 300, x: 0, y: 0 } } }));
        act(() => clock.advance(300));
        scroll(4800);
        scrollTo.mockClear();
        const queued = scenario.startsWith("queued");
        if (queued) measure();
        if (scenario !== "disabled")
            act(() => controller.onPrepareScroll(2000, 4800, scenario.startsWith("ios animated")));
        if (scenario === "shift cancel") {
            // Native clamps the source when the tail shrinks during preparation.
            act(() => listRef.current!.setItemSize("99", { height: 30, width: 300 }));
            scroll(4780);
        }
        if (!queued) measure();
        if (scenario.startsWith("tail resize")) {
            scroll(4820);
            const cancelled = scenario === "tail resize cancel";
            if (cancelled) act(() => controller.onPrepareScroll(null));
            act(() => clock.advance(32));
            if (!cancelled) act(() => controller.onPrepareScroll(null, 2004));
            scroll(2004);
            act(() => clock.advance(80));
            if (cancelled) expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ y: 4820 }));
            else expect(scrollTo).not.toHaveBeenCalled();
            return;
        }
        if (scenario === "explicit") {
            act(() => {
                void listRef.current!.scrollToOffset({ animated: false, offset: 1000 });
            });
            act(() => clock.advance(32));
            expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ y: 1000 }));
            return;
        }
        if (scenario !== "queued landing" && scenario !== "queued cancel") {
            act(() => clock.advance(32));
            if (scenario === "ios" || scenario === "disabled") {
                expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ y: 4820 }));
                return;
            }
            expect(scrollTo).not.toHaveBeenCalled();
        }
        if (scenario === "disable while held") {
            rendered.rerender(list(false));
            act(() => clock.advance(32));
            expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ y: 4820 }));
            return;
        }
        if (scenario === "reverse") act(() => controller.onPrepareScroll(4820, 4780));
        const cancel = scenario.endsWith("cancel");
        const landing = scenario === "reverse" ? 4790 : scenario === "noop" ? 4800 : 2000;
        act(() => controller.onPrepareScroll(null, cancel ? undefined : landing));
        if (scenario === "ios animated") {
            expect(ctx.state.nativeMeasurement?.offset).toBe(landing);
            expect(ctx.state.scroll).toBe(4800);
        }
        // The macOS deadline now reports the applied offset before a delayed scroll sample.
        if (scenario === "fallback delayed") act(() => clock.advance(16));
        if (scenario === "fallback later") act(() => clock.advance(80));
        if (scenario.startsWith("fallback")) {
            scroll(2000);
            act(() => clock.advance(16));
            expect(scrollTo).not.toHaveBeenCalledWith(expect.objectContaining({ y: 4820 }));
        }
        act(() => clock.advance(32));
        if (cancel || scenario === "noop" || scenario === "reverse")
            expect(scrollTo).toHaveBeenCalledWith(expect.objectContaining({ y: 4820 }));
        else {
            expect(scrollTo).not.toHaveBeenCalled();
            scroll(2000);
            act(() => clock.advance(550));
            expect(scrollTo).not.toHaveBeenCalled();
        }
    } finally {
        rendered.unmount();
        clock.restore();
        Platform.OS = os;
    }
});

it("ignores delayed preparation and release after the data generation changes", () => {
    const onPrepareScroll = mock(() => {});
    const list = render(
        <NativeController generation={4} onPrepareScroll={onPrepareScroll} scrollViewRef={{ current: { tag: 17 } }} />,
    );
    const controller = list.toJSON() as ReactTestRendererJSON;
    for (const active of [true, false]) {
        controller.props.onPrepareScroll({ nativeEvent: { active, currentOffset: 90, epoch: 3, offset: 120 } });
    }
    expect(onPrepareScroll).not.toHaveBeenCalled();
    controller.props.onPrepareScroll({ nativeEvent: { active: true, currentOffset: 90, epoch: 4, offset: 120 } });
    expect(onPrepareScroll).toHaveBeenCalledWith(120, 90, undefined);
    list.unmount();
});

it.each(["ios", "android"] as const)("preserves scroll delivery for observers on %s", (os) => {
    const previous = Platform.OS;
    Platform.OS = os;
    let ctx!: StateContext;
    let suppress: boolean | undefined;
    let distance: number | undefined;
    const Controller = (props: SynchronousScrollControllerProps) => {
        ctx = useStateContext();
        distance = props.windowDistance;
        suppress = props.suppressScrollEvents;
        return null;
    };
    const adapter = { getController: () => Controller };
    try {
        const props = { data: [1, 2], renderItem: () => null, synchronous: adapter };
        const list = render(<LegendList {...props} drawDistance={250} />);
        expect(distance).toBe(250);
        const surface = () => [list.toJSON()].flat().find((node) => node?.props.onScrollEndDrag).props;
        expect(suppress).toBe(true);
        expect(surface().onScroll).toBeUndefined();
        act(() => replaceScrollTarget(ctx.state, { animated: true } as NonNullable<typeof ctx.state.scrollingTo>));
        expect(surface().onScroll).toBeFunction();
        act(() => replaceScrollTarget(ctx.state));
        expect(surface().onScroll).toBeUndefined();
        for (const observer of [
            { onScroll: () => {} },
            { onEndReached: () => {} },
            { onStartReached: () => {} },
            { onViewableItemsChanged: () => {} },
            os === "ios" ? { stickyHeaderIndices: [0] } : { onStickyHeaderChange: () => {} },
            { automaticallyAdjustKeyboardInsets: true },
        ]) {
            list.rerender(<LegendList {...props} {...observer} drawDistance={250} />);
            expect(distance).toBe(250);
            expect(suppress).toBe(false);
            expect(surface().onScroll).toBeFunction();
        }
        list.rerender(<LegendList {...props} drawDistance={250} />);
        expect(distance).toBe(250);
        expect(suppress).toBe(true);
        expect(surface().onScroll).toBeUndefined();
        list.rerender(<LegendList {...props} drawDistance={0} />);
        expect(distance).toBe(0);
        expect(suppress).toBe(false);
        expect(surface().onScroll).toBeFunction();
        list.rerender(<LegendList {...props} drawDistance={250} synchronous={undefined} />);
        expect(surface().onScroll).toBeFunction();
        list.unmount();
    } finally {
        Platform.OS = previous;
    }
});

it("prepares ahead without reporting a proposed offset as an observed scroll", () => {
    const os = Platform.OS;
    Platform.OS = "ios";
    let ctx!: StateContext;
    let controller!: SynchronousScrollControllerProps;
    function Controller(props: SynchronousScrollControllerProps) {
        ctx = useStateContext();
        controller = props;
        return null;
    }
    const onScroll = mock(() => {});
    const onViewableItemsChanged = mock(() => {});
    const first = mock(() => {});
    try {
        const list = render(
            <LegendList
                data={Array.from({ length: 100 }, (_, i) => i)}
                drawDistance={100}
                estimatedItemSize={50}
                estimatedListSize={{ height: 200, width: 320 }}
                onFirstVisibleItemChanged={first}
                onScroll={onScroll}
                onViewableItemsChanged={onViewableItemsChanged}
                renderItem={() => null}
                synchronous={{ getController: () => Controller }}
            />,
        );
        const { state } = ctx;
        const { scroll, lastNativeScroll } = state;
        const calculate = mock(state.triggerCalculateItemsInView!);
        state.triggerCalculateItemsInView = calculate;
        const counts = () => [
            onScroll.mock.calls.length,
            first.mock.calls.length,
            onViewableItemsChanged.mock.calls.length,
        ];
        const before = counts();
        const observed = [state.startNoBuffer, state.endNoBuffer, state.idsInView];
        const window = {
            after: 180,
            before: 20,
            content: 5000,
            currentOffset: scroll + 950,
            offset: scroll + 1000,
            speed: 2,
            viewport: 200,
        };
        act(() => controller.onWindow!(window));
        expect(calculate).toHaveBeenCalledWith({ nativeWindow: window, scrollVelocity: 2 });
        expect(state.startBuffered).toBe(19);
        expect(state.endBuffered).toBe(27);
        act(() => state.triggerCalculateItemsInView!({ doMVCP: true, mvcpAdjustmentSource: "item-size" }));
        expect(state.nativeMeasurement?.offset).toBe(scroll + 950);
        expect(state.startBuffered).toBe(19);
        expect(state.endBuffered).toBe(27);
        expect([state.startNoBuffer, state.endNoBuffer, state.idsInView]).toEqual(observed);
        expect(counts()).toEqual(before);
        expect(state.scroll).toBe(scroll);
        expect(state.lastNativeScroll).toBe(lastNativeScroll);
        act(() => controller.onPrepareScroll(scroll + 1100, scroll + 1000));
        expect(state.scrollPreparation).toBeDefined();
        act(() => controller.onPrepareScroll(null, scroll + 1100));
        expect(state.scrollPreparation).toBeUndefined();
        expect(state.scheduledWork.has(WorkKey.scrollPreparation)).toBe(false);
        expect(state.nativeMeasurement?.offset).toBe(scroll + 1100);
        act(() => controller.onWindow!(window));
        expect(state.nativeMeasurement?.offset).toBe(scroll + 950);
        expect(state.scroll).toBe(scroll);
        expect(counts()).toEqual(before);
        // A second swipe cancels the hold before a sparse scroll event reaches JS.
        const read = mock(() => scroll + 1500);
        controller.readOffsetRef!.current = read;
        act(() => controller.onPrepareScroll(scroll + 1200, scroll + 950));
        act(() => controller.onPrepareScroll(null));
        expect(read).toHaveBeenCalledWith(state.dataChangeEpoch, state.scrollLength);
        expect(state.scrollPreparation).toBeUndefined();
        expect(state.nativeMeasurement?.offset).toBe(scroll + 1500);
        expect(state.startBuffered).toBeLessThanOrEqual(30);
        expect(state.endBuffered).toBeGreaterThanOrEqual(33);
        read.mockImplementation(() => scroll + 2100);
        act(() => state.triggerCalculateItemsInView!({}));
        expect(state.startBuffered).toBeGreaterThan(33);
        expect(state.startBuffered).toBeLessThanOrEqual(42);
        expect(state.endBuffered).toBeGreaterThanOrEqual(45);
        // The original window request can arrive after the user has scrolled past it.
        act(() => controller.onWindow!(window));
        expect(state.startBuffered).toBeGreaterThan(27);
        expect(state.startBuffered).toBeLessThanOrEqual(42);
        expect(state.endBuffered).toBeGreaterThanOrEqual(45);
        act(() => state.triggerCalculateItemsInView!({ doMVCP: true, mvcpAdjustmentSource: "item-size" }));
        expect(state.nativeMeasurement?.offset).toBe(scroll + 2100);
        expect(state.scroll).toBe(scroll);
        expect(state.lastNativeScroll).toBe(lastNativeScroll);
        expect(counts()).toEqual(before);
        controller.readOffsetRef!.current = null;
        state.scrollLength += 100;
        act(() => state.triggerCalculateItemsInView!({ doMVCP: true, mvcpAdjustmentSource: "item-size" }));
        expect(state.nativeMeasurement).toBeUndefined();
        list.unmount();
    } finally {
        Platform.OS = os;
    }
});
