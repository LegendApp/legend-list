import * as React from "react";

import { MasonryList } from "@legendapp/list/masonry-react";
import { internal, LegendList, useIsLastItem } from "@legendapp/list/react";
import { Pool, Slots } from "@/core/slots";
import { type Row, Viewport } from "@/core/Viewport";
import type { Handle } from "@/hooks/useViewport";
import { beforeEach, expect, test } from "bun:test";
import { sourceFor } from "../helpers/sourceFor";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { useWebHost, webWindow } from "../helpers/useWebHost";
import { installFakeClock, mockListContent } from "../helpers/webScrollHarness";

beforeEach(useWebHost);

const mockNodes = (host: { firstElementChild: unknown }) => (element: { props: { className?: string } }) =>
    element.props.className?.startsWith("legend-list-content-container") ? host.firstElementChild : host;

test("synchronizes web scroll events and imperative jumps and releases observers", () => {
    const observer = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    const active = new Set<Observer>();
    class Observer {
        observe() {
            active.add(this);
        }
        disconnect() {
            active.delete(this);
        }
    }
    const host = Object.assign(new EventTarget(), {
        clientHeight: 200,
        firstElementChild: mockListContent(),
        scrollTop: 0,
    });
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: Observer });
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={Array.from({ length: 100 }, (_, i) => i)}
                    drawDistance={0}
                    estimatedItemSize={50}
                    getFixedItemSize={() => 50}
                    keyExtractor={String}
                    ref={ref}
                    renderItem={({ item }) => <span>{item}</span>}
                />,
                { createNodeMock: mockNodes(host) },
            );
        });
        expect(active.size).toBe(1);
        host.scrollTop = 500;
        act(() => host.dispatchEvent(new Event("scroll")));
        expect(ref.current!.getState().scroll).toBe(500);
        expect(tree.root.findAllByType("span").map((row) => row.props.children)).toContain(10);
        act(() => {
            void ref.current!.scrollToEnd({ animated: false });
        });
        expect(host.scrollTop).toBe(4800);
        expect(tree.root.findAllByType("span").at(-1)!.props.children).toBe(99);

        const sourceRows = Array.from({ length: 100 }, (_, i) => i);
        const source = sourceFor(sourceRows);
        host.scrollTop = 0;
        act(() =>
            tree.update(
                <LegendList
                    dataSource={source}
                    estimatedItemSize={50}
                    key="collection"
                    maintainVisibleContentPosition
                    ref={ref}
                    renderItem={({ item }) => <span>{item}</span>}
                />,
            ),
        );
        act(() => {
            void ref.current!.scrollToIndex({ animated: false, index: 30 });
        });
        expect(host.scrollTop).toBe(1500);
        act(() => {
            sourceRows.splice(40, 0, ...sourceRows.splice(30, 1));
            source.move(30, 40);
            // The previous scroll write can dispatch before the move commits.
            host.dispatchEvent(new Event("scroll"));
        });
        expect(host.scrollTop).toBe(2000);
        expect(ref.current!.getState().start).toBe(40);
    } finally {
        act(() => tree?.unmount());
        if (observer) Object.defineProperty(globalThis, "ResizeObserver", observer);
        else Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
    expect(active.size).toBe(0);
});

test("keeps a single observer and measures a recycled element even when its height does not change", () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    const bindings: object[] = [];
    let disconnected = 0;
    let measures!: (nodes: object[], height?: number) => void;
    let observers = 0;
    class Observer {
        constructor(callback: (entries: unknown[]) => void) {
            observers++;
            measures = (nodes, height = 50) =>
                callback(nodes.map((target) => ({ contentRect: { height, width: 320 }, target })));
        }
        observe(node: object) {
            bindings.push(node);
        }
        unobserve() {}
        disconnect() {
            disconnected++;
        }
    }
    // No synchronous layout box. Only the observer can supply these sizes.
    const children = Array.from({ length: 4 }, () => ({ getClientRects: () => [] }));
    const host = Object.assign(new EventTarget(), {
        clientHeight: 200,
        clientWidth: 320,
        firstElementChild: mockListContent(children),
        scrollTop: 0,
    });
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: Observer });
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={[0, 1, 2, 3, 4, 5]}
                    drawDistance={0}
                    estimatedItemSize={50}
                    recycleItems
                    ref={ref}
                    renderItem={() => null}
                />,
                { createNodeMock: mockNodes(host) },
            );
        });
        act(() => measures(children));
        expect(ref.current!.getState().sizeAtIndex(2)).toBe(50);
        bindings.length = 0;
        // Recycling keeps physical slots in place. The first now displays index 4.
        const recycled = children[0];
        host.scrollTop = 50;
        act(() => host.dispatchEvent(new Event("scroll")));
        expect(observers).toBe(1);
        expect(bindings).toHaveLength(1);
        expect(bindings[0]).toBe(recycled);
        act(() => measures(bindings));
        expect(ref.current!.getState().sizeAtIndex(4)).toBe(50);
        // Resize after a new frame has been requested, before its DOM is committed. Continuous scrolling
        // requests a frame before every delivery, so rows showing unchanged content measure at once.
        bindings.length = 0;
        act(() => {
            ref.current!.setVisibleContentAnchorOffset(10);
            measures([children[2]], 90);
            expect(ref.current!.getState().sizeAtIndex(2)).toBe(90);
        });
        expect(bindings).toEqual([]);
        expect(ref.current!.getState().elementAtIndex(4)).toBe(recycled);
        // A detached slot can still have a pending delivery. Reuse its size until it has a box again.
        let attached = false;
        Object.assign(children[2]!, { getClientRects: () => (attached ? [{}] : []) });
        act(() => measures([children[2]], 0));
        expect(ref.current!.getState().sizeAtIndex(2)).toBe(90);
        attached = true;
        act(() => measures([children[2]], 0));
        expect(ref.current!.getState().sizeAtIndex(2)).toBe(0);
    } finally {
        act(() => tree?.unmount());
        if (descriptor) Object.defineProperty(globalThis, "ResizeObserver", descriptor);
        else Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
    expect(disconnected).toBe(1);
});

test("reobserves a row resized while an edit to its content awaits commit", () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    const bindings: object[] = [];
    let measures!: (nodes: object[], height: number) => void;
    class Observer {
        constructor(callback: (entries: unknown[]) => void) {
            measures = (nodes, height) =>
                callback(nodes.map((target) => ({ contentRect: { height, width: 320 }, target })));
        }
        observe(node: object) {
            bindings.push(node);
        }
        unobserve() {}
        disconnect() {}
    }
    const children = Array.from({ length: 5 }, () => ({ getClientRects: () => [] }));
    const host = Object.assign(new EventTarget(), {
        clientHeight: 200,
        clientWidth: 320,
        firstElementChild: mockListContent(children),
        scrollTop: 0,
    });
    const sourceRows = ["a", "b", "c", "d", "e", "f"];
    const source = sourceFor(sourceRows);
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: Observer });
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    dataSource={source}
                    drawDistance={0}
                    estimatedItemSize={50}
                    ref={ref}
                    renderItem={() => null}
                />,
                { createNodeMock: mockNodes(host) },
            );
        });
        act(() => measures(children.slice(0, 4), 50));
        bindings.length = 0;
        act(() => {
            // The second element still shows "b". After the prepend, index 1 is "a".
            sourceRows.unshift("z");
            source.insert(0, 1);
            measures([children[1]], 90);
            expect(ref.current!.getState().sizeAtIndex(1)).toBe(50);
            expect(ref.current!.getState().sizeAtIndex(2)).toBe(50);
        });
        expect(bindings).toContain(children[1]);
        act(() => measures([children[1]], 90));
        expect(ref.current!.getState().sizeAtIndex(1)).toBe(90);
        expect(ref.current!.getState().sizeAtIndex(2)).toBe(50);
    } finally {
        act(() => tree?.unmount());
        if (descriptor) Object.defineProperty(globalThis, "ResizeObserver", descriptor);
        else Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
});

test("publishes only changed absolute slots while the window moves", () => {
    const viewport = new Viewport<number>();
    const inputs = {
        data: Array.from({ length: 100 }, (_, i) => i),
        drawDistance: 0,
        estimatedItemSize: 50,
        getFixedItemSize: () => 50,
        keyExtractor: String,
    };
    const slots = new Slots<number>();
    const visited: number[] = [];
    function row(entry: Row<number>) {
        visited.push(entry.index);
        return <span style={{ position: "absolute", top: entry.top }}>{entry.item}</span>;
    }
    function Window() {
        return (
            <div>
                <Pool render={row} slots={slots} />
            </div>
        );
    }
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            slots.assign(viewport.update({ height: 200, inputs }));
            tree = TestRenderer.create(<Window />);
        });
        expect(visited).toEqual([0, 1, 2, 3]);
        visited.length = 0;
        act(() => {
            slots.assign(viewport.update({ observed: 50 }));
            tree.update(<Window />);
        });
        expect(visited).toEqual([4]);
        const nodes = tree.root.findAllByType("span");
        expect(nodes.map((node) => node.props.children)).toEqual([4, 1, 2, 3]);
        expect(nodes[0].props.style.top).toBe(200);
        visited.length = 0;
        act(() => {
            slots.assign(viewport.update({ observed: 100 }));
            slots.assign(viewport.update({ observed: 150 }));
            tree.update(<Window />);
        });
        expect(visited).toEqual([5, 6]);
    } finally {
        act(() => tree?.unmount());
    }
});

test("recycled cells distinguish the final keys from a partial last grid row on append", () => {
    const view = new Viewport<number>();
    const slots = new Slots<number>();
    const states = new Map<number, boolean[]>();
    const update = (length: number) => {
        const data = Array.from({ length }, (_, i) => i);
        slots.assign(view.update({ height: 200, inputs: { data, estimatedItemSize: 50, numColumns: 3 } }));
    };
    function row(entry: Row<number>) {
        states.set(entry.index, [entry.last, entry.lastRow]);
        return <span>{entry.item}</span>;
    }
    function Window() {
        return (
            <div>
                <Pool render={row} slots={slots} />
            </div>
        );
    }
    let tree!: ReactTestRenderer;
    try {
        // Start with enough recycled slots to append without growing the pool.
        update(7);
        act(() => {
            update(6);
            tree = TestRenderer.create(<Window />);
        });
        expect(states.get(4)).toEqual([true, true]);
        states.clear();
        act(() => {
            update(7);
            tree.update(<Window />);
        });
        expect(states.get(3)).toEqual([false, false]);
        expect(states.get(4)).toEqual([true, false]);
        expect(states.get(6)).toEqual([true, true]);
        expect(states.has(0)).toBe(false);
    } finally {
        act(() => tree?.unmount());
    }
});

test.each([true, false])("reveals rows measured at exactly their estimate (recycled %p)", (recycleItems) => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    let measure!: (nodes: object[], height: number) => void;
    class Observer {
        constructor(callback: (entries: unknown[]) => void) {
            measure = (nodes, height) =>
                callback(nodes.map((target) => ({ contentRect: { height, width: 320 }, target })));
        }
        observe() {}
        unobserve() {}
        disconnect() {}
    }
    const children = Array.from({ length: 4 }, () => ({ getClientRects: () => [] }));
    const host = Object.assign(new EventTarget(), {
        clientHeight: 240,
        clientWidth: 320,
        firstElementChild: mockListContent(children),
        scrollTop: 0,
    });
    const renders: number[] = [];
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: Observer });
    const opacity = () =>
        tree.root
            .findAll((node) => node.type === "div" && node.props.style?.contain)
            .map((node) => node.props.style.opacity);
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={[0, 1, 2, 3]}
                    drawDistance={0}
                    estimatedItemSize={50}
                    experimental_hideItemsUntilMeasured
                    keyExtractor={String}
                    recycleItems={recycleItems}
                    ref={ref}
                    renderItem={({ item }) => {
                        renders.push(item);
                        return <span>{item}</span>;
                    }}
                />,
                { createNodeMock: mockNodes(host) },
            );
        });
        expect(opacity()).toEqual([0, 0, 0, 0]);
        renders.length = 0;
        act(() => measure(children.slice(0, 2), 50));
        expect(ref.current!.getState().sizeAtIndex(1)).toBe(50);
        expect(opacity()).toEqual([undefined, undefined, 0, 0]);
        act(() => measure(children.slice(2), 50));
        expect(opacity()).toEqual([undefined, undefined, undefined, undefined]);
        // Readiness only changes the wrapper. Items keep their rendered content.
        expect(renders).toEqual([]);
    } finally {
        act(() => tree?.unmount());
        if (descriptor) Object.defineProperty(globalThis, "ResizeObserver", descriptor);
        else Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
});

test.each([true, false])(
    "sizes new rows before they paint and shifts later rows as a group (recycled %p)",
    (recycleItems) => {
        const restore = installObserver();
        const style = Object.getOwnPropertyDescriptor(globalThis, "getComputedStyle");
        const heights = [80, 120, 60, 90, 70, 110];
        const children = Array.from({ length: 6 }, () => ({ getClientRects: () => [{}] }));
        const host = Object.assign(new EventTarget(), {
            clientHeight: 300,
            clientWidth: 320,
            firstElementChild: mockListContent(children),
            scrollTop: 0,
        });
        Object.defineProperty(globalThis, "getComputedStyle", {
            configurable: true,
            value: (node: (typeof children)[number]) => ({ height: `${heights[children.indexOf(node)]}px` }),
        });
        const ref = React.createRef<Handle>();
        let tree!: ReactTestRenderer;
        const rows = () => tree.root.findAll((node) => node.type === "div" && node.props.style?.contain);
        const group = () => {
            let node = rows()[0].parent!;
            while (node.type !== "div") node = node.parent!;
            return node;
        };
        // Where each row paints, keyed by its text.
        const painted = () =>
            Object.fromEntries(
                rows().map((row) => [
                    row.findByType("b").props.children,
                    group().props.style.top + row.props.style.top,
                ]),
            );
        try {
            act(() => {
                tree = TestRenderer.create(
                    <LegendList
                        data={[0, 1, 2, 3, 4, 5]}
                        drawDistance={1000}
                        estimatedItemSize={50}
                        keyExtractor={String}
                        maintainVisibleContentPosition={false}
                        recycleItems={recycleItems}
                        ref={ref}
                        renderItem={({ item }) => <b>{item}</b>}
                    />,
                    { createNodeMock: mockNodes(host) },
                );
            });
            // No observer delivered a size, so the commit itself read them.
            expect(painted()).toEqual({ 0: 0, 1: 80, 2: 200, 3: 260, 4: 350, 5: 420 });
            const before = rows().map((row) => row.props.style.top);
            act(() => ref.current!.setItemSize("0", { height: 180, width: 320 }));
            expect(painted()).toEqual({ 0: 0, 1: 180, 2: 300, 3: 360, 4: 450, 5: 520 });
            // The group moves. Only the row outside the shift changes its own style.
            const moved = rows().filter((row, i) => row.props.style.top !== before[i]);
            expect(moved.map((row) => row.findByType("b").props.children)).toEqual([0]);
        } finally {
            act(() => tree?.unmount());
            if (style) Object.defineProperty(globalThis, "getComputedStyle", style);
            else Reflect.deleteProperty(globalThis, "getComputedStyle");
            restore();
        }
    },
);

test("the row group stays inside content that shrinks", () => {
    const restore = installObserver();
    const host = Object.assign(new EventTarget(), {
        clientHeight: 200,
        clientWidth: 320,
        firstElementChild: mockListContent(),
        scrollTop: 0,
    });
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    const list = (data: number[]) => (
        <LegendList
            data={data}
            drawDistance={1000}
            estimatedItemSize={50}
            keyExtractor={String}
            recycleItems
            ref={ref}
            renderItem={({ item }) => <b>{item}</b>}
        />
    );
    const content = () => tree.root.find((node) => node.props.className === "legend-list-content-container");
    const group = () => content().findAllByType("div")[3].props.style.top;
    try {
        act(() => {
            tree = TestRenderer.create(list([0, 1, 2, 3]), { createNodeMock: mockNodes(host) });
        });
        act(() => ref.current!.setItemSize("0", { height: 900, width: 320 }));
        expect(group()).toBe(850);
        act(() => tree.update(list([])));
        expect(group()).toBeLessThanOrEqual(content().props.style.height);
        act(() => tree.update(list([9])));
        expect(group()).toBeLessThanOrEqual(content().props.style.height);
    } finally {
        act(() => tree?.unmount());
        restore();
    }
});

test("rows share the content's coordinates while a sticky header pins", () => {
    const restore = installObserver();
    const host = Object.assign(new EventTarget(), {
        clientHeight: 200,
        clientWidth: 320,
        firstElementChild: mockListContent(),
        scrollTop: 0,
    });
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    const list = (sticky?: number[]) => (
        <LegendList
            data={[0, 1, 2, 3]}
            drawDistance={0}
            estimatedItemSize={50}
            keyExtractor={String}
            recycleItems
            ref={ref}
            renderItem={({ item }) => <b>{item}</b>}
            stickyHeaderIndices={sticky}
        />
    );
    const tops = () =>
        tree.root
            .findAll((node) => node.type === "div" && node.props.style?.contain)
            .map((node) => [node.props.style.position, node.props.style.top]);
    try {
        act(() => {
            tree = TestRenderer.create(list(), { createNodeMock: mockNodes(host) });
        });
        act(() => ref.current!.setItemSize("0", { height: 90, width: 320 }));
        act(() => tree.update(list([0])));
        // CSS pins against the full content, so no row group may sit between them.
        expect(tops()).toEqual([
            ["sticky", 0],
            ["absolute", 90],
            ["absolute", 140],
            ["absolute", 190],
        ]);
        act(() => ref.current!.setItemSize("1", { height: 70, width: 320 }));
        expect(tops().map(([, top]) => top)).toEqual([0, 90, 160]);
    } finally {
        act(() => tree?.unmount());
        restore();
    }
});

function installObserver() {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    class Observer {
        observe() {}
        unobserve() {}
        disconnect() {}
    }
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: Observer });
    return () => {
        if (descriptor) Object.defineProperty(globalThis, "ResizeObserver", descriptor);
        else Reflect.deleteProperty(globalThis, "ResizeObserver");
    };
}

// Delivers a resize to whichever observers watch the node, as the browser does after layout.
function installManualObserver() {
    const restore = installObserver();
    const active = new Map<object, Map<object, (entries: unknown[]) => void>>();
    class Observer {
        constructor(private callback: (entries: unknown[]) => void) {}
        observe(node: object) {
            if (!active.has(node)) active.set(node, new Map());
            active.get(node)!.set(this, this.callback);
        }
        unobserve(node: object) {
            active.get(node)?.delete(this);
        }
        disconnect() {
            for (const observers of active.values()) observers.delete(this);
        }
    }
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: Observer });
    return {
        resize(target: object, height: number, border = height) {
            const entry = {
                borderBoxSize: [{ blockSize: border, inlineSize: 320 }],
                contentRect: { height, width: 320 },
                target,
            };
            act(() => {
                for (const callback of [...(active.get(target)?.values() ?? [])]) callback([entry]);
            });
        },
        restore,
    };
}

function countWebRenders(extra: Record<string, unknown>) {
    const restore = installObserver();
    const host = Object.assign(new EventTarget(), {
        clientHeight: 200,
        clientWidth: 320,
        firstElementChild: mockListContent(),
        getBoundingClientRect: () => ({ height: 10, left: 0, top: 0, width: 320 }),
        getClientRects: () => [],
        scrollTop: 0,
    });
    const counts = { hooks: 0, list: 0 };
    const sticky: number[] = [];
    const Probe = () => {
        useIsLastItem();
        counts.hooks++;
        return null;
    };
    const Header = () => {
        counts.list++;
        return null;
    };
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={Array.from({ length: 200 }, (_, i) => i)}
                    drawDistance={100}
                    estimatedItemSize={50}
                    getFixedItemSize={() => 50}
                    keyExtractor={String}
                    ListHeaderComponent={Header}
                    onStickyHeaderChange={({ index }) => sticky.push(index)}
                    ref={ref}
                    renderItem={() => <Probe />}
                    {...extra}
                />,
                { createNodeMock: mockNodes(host) },
            );
        });
        const before = { ...counts };
        for (let y = 5; y <= 1500; y += 5) {
            host.scrollTop = y;
            act(() => host.dispatchEvent(new Event("scroll")));
        }
        const pinned = tree.root.findAll((node) => node.type === "div" && node.props.style?.position === "sticky");
        expect(
            pinned.every((node) => node.props.style.zIndex === 1000 + ref.current!.getState().activeStickyIndex),
        ).toBe(true);
        return {
            hooks: counts.hooks - before.hooks,
            list: counts.list - before.list,
            pinned: pinned.map((node) => node.props.style.top),
            state: ref.current!.getState().activeStickyIndex,
            sticky,
        };
    } finally {
        act(() => tree?.unmount());
        restore();
    }
}

test.each([false, true])("separators and CSS sticky headers render only on window changes (recycled %p)", (recycle) => {
    const Separator = () => null;
    const plain = countWebRenders({ recycleItems: recycle });
    const separated = countWebRenders({ ItemSeparatorComponent: Separator, recycleItems: recycle });
    // The 30 entering rows render on their own. The list and its header never do.
    expect(plain.list).toBe(0);
    expect(plain.hooks).toBe(30);
    expect(separated.list).toBe(plain.list);
    expect(separated.hooks).toBe(plain.hooks);
    const sticky = countWebRenders({ recycleItems: recycle, stickyHeaderIndices: [0, 10, 20, 30] });
    // Header 30 starts below the last offset because the list header takes 10 pixels.
    expect(sticky.sticky).toEqual([0, 10, 20]);
    expect(sticky.state).toBe(20);
    expect(sticky.pinned).toEqual([0]);
    expect(sticky.list).toBe(0);
});

test("renders each separator after its leading item outside the last row", () => {
    const Separator = ({ leadingItem }: { leadingItem: number }) => <i>{leadingItem}</i>;
    const restore = installObserver();
    const host = Object.assign(new EventTarget(), {
        clientHeight: 200,
        clientWidth: 320,
        firstElementChild: mockListContent(),
        scrollTop: 0,
    });
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={[0, 1, 2]}
                    estimatedItemSize={50}
                    ItemSeparatorComponent={Separator}
                    keyExtractor={String}
                    recycleItems
                    renderItem={({ item }) => <b>{item}</b>}
                />,
                { createNodeMock: mockNodes(host) },
            );
        });
        const rows = tree.root.findAll((node) => node.type === "div" && node.props.style?.contain);
        expect(rows.map((row) => row.findAllByType("i").map((node) => node.props.children))).toEqual([[0], [1], []]);
        expect(rows[0].findByType("b").props.children).toBe(0);
    } finally {
        act(() => tree?.unmount());
        restore();
    }
});

test("scroll events follow the replaced host when a wrapper takes over", () => {
    const restore = installObserver();
    const ref = React.createRef<Handle>();
    const hosts = [0, 1].map(() => Object.assign(new EventTarget(), { clientHeight: 200, scrollTop: 0 }));
    const content = mockListContent();
    const data = Array.from({ length: 100 }, (_, i) => i);
    const fixed = () => 50;
    let events = 0;
    const onScroll = () => events++;
    const wrapper = ({ children, ref: hostRef }: React.ComponentProps<"main">) => <main ref={hostRef}>{children}</main>;
    const list = (custom: boolean) => (
        <LegendList
            data={data}
            estimatedItemSize={50}
            getFixedItemSize={fixed}
            onScroll={onScroll}
            ref={ref}
            renderItem={({ item }) => <span>{item}</span>}
            renderScrollComponent={custom ? wrapper : undefined}
            useWindowScroll={false}
        />
    );
    let tree!: ReactTestRenderer;
    const scroll = (host: number, value: number) => {
        hosts[host].scrollTop = value;
        act(() => {
            hosts[host].dispatchEvent(new Event("scroll"));
        });
        return ref.current!.getState().scroll;
    };
    try {
        act(() => {
            tree = TestRenderer.create(list(false), {
                createNodeMock: (element) =>
                    element.props.className?.startsWith("legend-list-content-container")
                        ? content
                        : hosts[element.type === "main" ? 1 : 0],
            });
        });
        expect(scroll(0, 250)).toBe(250);
        act(() => tree.update(list(true)));
        expect(scroll(1, 500)).toBe(500);
        expect(scroll(0, 700)).toBe(500);
        act(() => tree.update(list(false)));
        expect(scroll(0, 900)).toBe(900);
        expect(scroll(1, 1300)).toBe(900);
        expect(events).toBe(3);
    } finally {
        act(() => tree?.unmount());
        restore();
    }
});

test("drives a wrapper's custom scroll host and position view through the DOM", () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    class Observer {
        observe() {}
        unobserve() {}
        disconnect() {}
    }
    // React Native Web forwards its scrolling element decorated with getScrollableNode.
    const host = Object.assign(new EventTarget(), { clientHeight: 200, clientWidth: 320, scrollTop: 0 });
    const instance = Object.assign(host, { getScrollableNode: () => host });
    const layer = mockListContent();
    const hostProps: Record<string, unknown>[] = [];
    const placed = new Map<number, readonly unknown[]>();
    const scrolls: number[] = [];
    const refScrollView = React.createRef<unknown>();
    const ref = React.createRef<Handle>();
    function Host({ ref: hostRef, children, ...rest }: Record<string, any>) {
        hostProps.push(rest);
        return <main ref={hostRef}>{children}</main>;
    }
    function Place({ id, children }: { id: number; children?: React.ReactNode }) {
        const values = internal.useArr$([
            `containerPosition${id}`,
            `containerLayoutReady${id}`,
            `containerItemKey${id}`,
        ]);
        placed.set(id, values);
        return <section>{children}</section>;
    }
    // The wrappers pass these props at runtime. The public web types omit them.
    const List = LegendList as unknown as React.ComponentType<Record<string, unknown>>;
    let tree!: ReactTestRenderer;
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: Observer });
    try {
        act(() => {
            tree = TestRenderer.create(
                <List
                    data={Array.from({ length: 100 }, (_, i) => i)}
                    drawDistance={0}
                    estimatedItemSize={50}
                    getFixedItemSize={() => 50}
                    keyExtractor={String}
                    onScroll={(event: { nativeEvent: { contentOffset: { y: number } } }) =>
                        scrolls.push(event.nativeEvent.contentOffset.y)
                    }
                    positionComponentInternal={Place}
                    ref={ref}
                    refScrollView={refScrollView}
                    renderItem={({ item }: { item: number }) => <span>{item}</span>}
                    renderScrollComponent={(props: Record<string, unknown>) => <Host {...props} />}
                    style={[{ flex: 1 }, { direction: "ltr" }]}
                />,
                {
                    createNodeMock: (element) =>
                        element.type === "main"
                            ? instance
                            : element.props.className?.startsWith("legend-list-content-container")
                              ? layer
                              : {},
                },
            );
        });
        expect(refScrollView.current).toBe(instance);
        const options = hostProps.at(-1)!;
        expect(options.horizontal).toBe(false);
        expect(options.onScroll).toBeUndefined();
        expect(options.style).toEqual({ direction: "ltr", flex: 1, overflowAnchor: "none" });
        expect(placed.get(1)).toEqual([50, true, "1"]);

        // The list reads the host's own DOM scroll events, whatever the host does with onScroll.
        host.scrollTop = 500;
        act(() => {
            host.dispatchEvent(new Event("scroll"));
        });
        expect(ref.current!.getState().scroll).toBe(500);
        expect(scrolls).toEqual([500]);
        expect(tree.root.findAllByType("span").map((row) => row.props.children)).toContain(10);
        const slot = [...placed].find(([, [, , key]]) => key === "10")![0];
        expect(placed.get(slot)![0]).toBe(500);

        act(() => {
            void ref.current!.scrollToOffset({ animated: false, offset: 1000 });
        });
        expect(host.scrollTop).toBe(1000);
        expect(tree.root.findAllByType("span").map((row) => row.props.children)).toContain(20);
    } finally {
        act(() => tree?.unmount());
        if (descriptor) Object.defineProperty(globalThis, "ResizeObserver", descriptor);
        else Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
    expect(refScrollView.current).toBeNull();
    host.scrollTop = 0;
    host.dispatchEvent(new Event("scroll"));
    expect(scrolls).toEqual([500]);
});

test("keeps native-only props off its own element and passes them to a custom host", () => {
    const restore = installObserver();
    const host = Object.assign(new EventTarget(), { clientHeight: 200, scrollTop: 0 });
    const content = mockListContent();
    const shared = { "aria-label": "Messages", "data-kind": "chat", id: "chat" };
    const native = { bounces: false, contentInset: { top: 10 }, keyboardShouldPersistTaps: "handled", nativeID: "n" };
    // Code shared with React Native passes these at runtime. The public web types omit some of them.
    const List = LegendList as unknown as React.ComponentType<Record<string, unknown>>;
    const list = (props?: Record<string, unknown>) => (
        <List data={[1, 2, 3]} estimatedItemSize={50} renderItem={() => null} {...shared} {...native} {...props} />
    );
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(list(), {
                createNodeMock: (element) =>
                    element.props.className?.startsWith("legend-list-content-container") ? content : host,
            });
        });
        const root = tree.root.findByProps({ id: "chat", tabIndex: 0 });
        // React warns about an unknown name even when its value is undefined.
        expect(
            Object.keys(root.props)
                .filter((name) => !/^(children|className|ref|style)$/.test(name))
                .sort(),
        ).toEqual(["aria-label", "data-kind", "data-testid", "id", "tabIndex"]);
        const testId = () => tree.root.findByProps({ id: "chat", tabIndex: 0 }).props["data-testid"];
        act(() => tree.update(list({ testID: "native" })));
        expect(testId()).toBe("native");
        act(() => tree.update(list({ "data-testid": "web", testID: "native" })));
        expect(testId()).toBe("web");
        const received: Record<string, unknown>[] = [];
        const renderScrollComponent = ({ ref: hostRef, children: rows, ...props }: Record<string, any>) => {
            received.push(props);
            return <main ref={hostRef}>{rows}</main>;
        };
        act(() => tree.update(list({ renderScrollComponent })));
        expect(received.at(-1)).toMatchObject({ ...shared, ...native });
    } finally {
        act(() => tree?.unmount());
        restore();
    }
});

test("reports each new content size once, to the latest callback", () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    const observers = new Map<object, () => void>();
    class Observer {
        constructor(private callback: (entries: unknown[]) => void) {}
        observe(node: object) {
            if (node === content) observers.set(this, () => this.callback([]));
        }
        unobserve() {}
        disconnect() {
            observers.delete(this);
        }
    }
    let shown = true;
    const content = Object.assign(mockListContent(), {
        getClientRects: () => (shown ? [{}] : []),
        offsetHeight: 150,
        offsetWidth: 320,
    });
    const host = Object.assign(new EventTarget(), { clientHeight: 200, scrollTop: 0 });
    const calls: unknown[][] = [];
    // The public web types omit some props that code shared with React Native passes.
    const List = LegendList as unknown as React.ComponentType<Record<string, unknown>>;
    const list = (id?: string, props?: Record<string, unknown>) => (
        <List
            data={[1, 2, 3]}
            estimatedItemSize={50}
            onContentSizeChange={id && ((...size: number[]) => calls.push([id, ...size]))}
            renderItem={() => null}
            {...props}
        />
    );
    const notify = (height = content.offsetHeight) => {
        content.offsetHeight = height;
        act(() => {
            for (const callback of observers.values()) callback();
        });
    };
    let tree!: ReactTestRenderer;
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: Observer });
    try {
        act(() => {
            tree = TestRenderer.create(list("a"), {
                createNodeMock: (element) =>
                    element.props.className?.startsWith("legend-list-content-container") ? content : host,
            });
        });
        notify();
        const [observer] = observers.keys();
        act(() => tree.update(list("b")));
        notify();
        expect([...observers.keys()]).toEqual([observer]);
        expect(calls).toEqual([["a", 320, 150]]);
        notify(200);
        expect(calls).toEqual([
            ["a", 320, 150],
            ["b", 320, 200],
        ]);
        shown = false;
        notify(0);
        shown = true;
        notify(200);
        expect(calls).toHaveLength(2);
        // A custom host gets the callback instead, so the list must not report as well.
        let received: unknown;
        const renderScrollComponent = ({ children, onContentSizeChange, ref }: Record<string, any>) => {
            received = onContentSizeChange;
            return <main ref={ref}>{children}</main>;
        };
        act(() => tree.update(list("c", { renderScrollComponent })));
        expect(received).toBeFunction();
        expect(observers.size).toBe(0);
        act(() => tree.update(list()));
        expect(observers.size).toBe(0);
    } finally {
        act(() => tree?.unmount());
        if (descriptor) Object.defineProperty(globalThis, "ResizeObserver", descriptor);
        else Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
});

test("writes React Native axis shorthands out per side in every web style", () => {
    const restore = installObserver();
    const host = Object.assign(new EventTarget(), {
        clientHeight: 200,
        getBoundingClientRect: () => ({ height: 0, width: 0 }),
        getClientRects: () => [],
        scrollTop: 0,
        style: {},
    });
    const content = mockListContent();
    // Styles shared with React Native. The public web types only know CSS.
    const List = LegendList as unknown as React.ComponentType<Record<string, unknown>>;
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <List
                    contentContainerStyle={[
                        { paddingLeft: 8, paddingVertical: 30 },
                        { padding: 4, paddingHorizontal: 24 },
                    ]}
                    data={[1, 2, 3]}
                    getFixedItemSize={() => 50}
                    id="host"
                    ListFooterComponent={<i />}
                    ListFooterComponentStyle={{
                        margin: 2,
                        marginBlock: 3,
                        marginHorizontal: 5,
                        marginVertical: 4,
                        paddingVertical: 6,
                    }}
                    ListHeaderComponent={<b />}
                    ListHeaderComponentStyle={[{ paddingHorizontal: "5%" }]}
                    ref={ref}
                    renderItem={() => null}
                    style={{ marginHorizontal: 16, marginTop: 2, marginVertical: null, padding: 1 }}
                />,
                {
                    createNodeMock: (element) =>
                        element.props.className?.startsWith("legend-list-content-container") ? content : host,
                },
            );
        });
        const styles = [
            tree.root.findByProps({ id: "host", tabIndex: 0 }),
            tree.root.findByProps({ className: "legend-list-content-container" }),
            tree.root.findByType("b").parent!,
            tree.root.findByType("i").parent!,
        ].map((node) => node.props.style);
        expect(styles[0]).toMatchObject({
            marginLeft: 16,
            marginRight: 16,
            marginTop: 2,
            paddingBottom: 1,
            paddingLeft: 1,
        });
        // The list applies the padding along the scroll axis itself.
        expect(styles[1]).toMatchObject({ paddingBottom: 0, paddingLeft: 8, paddingRight: 24, paddingTop: 0 });
        expect(ref.current!.getState().contentLength).toBe(30 + 150 + 30);
        expect(styles[2]).toMatchObject({ paddingLeft: "5%", paddingRight: "5%" });
        expect(styles[3]).toMatchObject({ marginBlock: 3, marginLeft: 5, marginRight: 5, paddingTop: 6 });
        expect(styles[3]).not.toHaveProperty("marginTop");
        // React writes only the properties that change, so a value for all four sides could later replace these.
        for (const style of styles) {
            expect(style).not.toHaveProperty("margin");
            expect(style).not.toHaveProperty("padding");
        }
        for (const style of styles)
            expect(Object.keys(style).filter((name) => /[ng](Horizontal|Vertical)$/.test(name) && style[name])).toEqual(
                [],
            );
    } finally {
        act(() => tree?.unmount());
        restore();
    }
});

test("content padding along the scroll axis stays with the list when it changes", () => {
    const restore = installObserver();
    const host = Object.assign(new EventTarget(), { clientHeight: 200, scrollTop: 0 });
    const content = mockListContent();
    const ref = React.createRef<Handle>();
    const list = (size: number, data: number[]) => (
        <LegendList
            contentContainerStyle={{ padding: size, paddingLeft: 8 }}
            data={data}
            getFixedItemSize={() => 50}
            ListEmptyComponent={<i />}
            ref={ref}
            renderItem={() => null}
        />
    );
    let tree!: ReactTestRenderer;
    const padding = () =>
        Object.fromEntries(
            Object.entries(
                tree.root.findByProps({ className: "legend-list-content-container" }).props.style as object,
            ).filter(([name]) => name.startsWith("padding")),
        );
    try {
        act(() => {
            tree = TestRenderer.create(list(24, [1, 2, 3, 4, 5]), {
                createNodeMock: (element) =>
                    element.props.className?.startsWith("legend-list-content-container") ? content : host,
            });
        });
        // React writes only the changed properties, so a changed `padding` would undo an unchanged zero.
        const axis = { paddingBlock: 0, paddingBottom: 0, paddingTop: 0 };
        expect(padding()).toEqual({ ...axis, paddingLeft: 8, paddingRight: 24 });
        act(() => tree.update(list(30, [1, 2, 3, 4, 5])));
        expect(padding()).toEqual({ ...axis, paddingLeft: 8, paddingRight: 30 });
        expect(ref.current!.getState().contentLength).toBe(30 + 250 + 30);
        // Nothing is positioned in an empty list, so CSS applies all of it.
        act(() => tree.update(list(30, [])));
        expect(padding()).toEqual({ paddingBottom: 30, paddingLeft: 8, paddingRight: 30, paddingTop: 30 });
    } finally {
        act(() => tree?.unmount());
        restore();
    }
});

test("content padding that only the browser can resolve counts along the scroll axis", () => {
    const restore = installObserver();
    const computed = Object.getOwnPropertyDescriptor(globalThis, "getComputedStyle");
    const host = Object.assign(new EventTarget(), { clientHeight: 200, scrollTop: 0 });
    const content = Object.assign(mockListContent(), { getClientRects: () => [{}] });
    const style: Record<string, string> = { cssText: "padding-top: 0px" };
    content.style = style;
    const applied: (string | undefined)[] = [];
    Object.defineProperty(globalThis, "getComputedStyle", {
        configurable: true,
        value: () => {
            applied.push(style.paddingTop);
            return { paddingBottom: "30px", paddingLeft: "8px", paddingRight: "8px", paddingTop: "16px" };
        },
    });
    const ref = React.createRef<Handle>();
    const list = (props: Record<string, unknown>) => (
        <LegendList
            data={[1, 2, 3]}
            getFixedItemSize={() => 50}
            keyExtractor={String}
            ref={ref}
            renderItem={() => null}
            {...props}
        />
    );
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(list({ contentContainerStyle: { paddingTop: 20 } }), {
                createNodeMock: (element) =>
                    element.props.className?.startsWith("legend-list-content-container") ? content : host,
            });
        });
        // A number needs no help from the browser.
        expect(applied).toEqual([]);
        expect(ref.current!.getState().contentLength).toBe(20 + 150);
        for (const props of [
            { contentContainerClassName: "p" },
            { contentContainerStyle: { paddingTop: "1rem" } },
            { contentContainerStyle: { paddingBlockEnd: 30 } },
        ]) {
            applied.length = 0;
            act(() => tree.update(list(props)));
            expect(applied.length).toBeGreaterThan(0);
            expect(ref.current!.getState().contentLength).toBe(16 + 150 + 30);
            // The zeros along the scroll axis come back after the read.
            expect(style.cssText).toBe("padding-top: 0px");
        }
        act(() => tree.update(list({ contentContainerStyle: { paddingTop: "1rem" } })));
        expect(applied.at(-1)).toBe("1rem");
        act(() => tree.update(list({})));
        expect(ref.current!.getState().contentLength).toBe(150);
    } finally {
        act(() => tree?.unmount());
        if (computed) Object.defineProperty(globalThis, "getComputedStyle", computed);
        else Reflect.deleteProperty(globalThis, "getComputedStyle");
        restore();
    }
});

test("the first row starts below a header's own padding", () => {
    const observer = installManualObserver();
    const node = () => ({
        clientHeight: 200,
        getBoundingClientRect: () => ({ height: header.offsetHeight * scale, width: 320 }),
        getClientRects: () => [{}],
        offsetHeight: 34,
        scrollTop: 0,
    });
    let scale = 0.5;
    const header = node();
    const host = Object.assign(new EventTarget(), node());
    const content = mockListContent();
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={[1, 2, 3]}
                    getFixedItemSize={() => 50}
                    id="host"
                    ListHeaderComponent={<b />}
                    ListHeaderComponentStyle={{ paddingBottom: 12, paddingTop: 12 }}
                    ref={ref}
                    renderItem={() => null}
                />,
                {
                    createNodeMock: (element) =>
                        element.props.className?.startsWith("legend-list-content-container")
                            ? content
                            : element.props.id === "host"
                              ? host
                              : header,
                },
            );
        });
        const length = () => ref.current!.getState().contentLength;
        // A scaled parent, such as a dialog that opens, shrinks the rectangle but not the layout.
        expect(length()).toBe(34 + 150);
        scale = 1;
        observer.resize(header, 10, 34);
        expect(length()).toBe(34 + 150);
        header.offsetHeight = 50;
        observer.resize(header, 10, 50);
        expect(length()).toBe(50 + 150);
    } finally {
        act(() => tree?.unmount());
        observer.restore();
    }
});

test("changing onLayout preserves the observer and reports the next resize to the latest callback", () => {
    const observer = installManualObserver();
    const host = Object.assign(new EventTarget(), {
        clientHeight: 200,
        getBoundingClientRect: () => ({}),
        scrollTop: 0,
    });
    const content = mockListContent();
    const calls: string[] = [];
    const List = LegendList as unknown as React.ComponentType<Record<string, unknown>>;
    const app = (name: string) => <List data={[1]} onLayout={() => calls.push(name)} renderItem={() => null} />;
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(app("first"), {
                createNodeMock: (element) =>
                    element.props.className?.startsWith("legend-list-content-container") ? content : host,
            });
        });
        calls.length = 0;
        act(() => tree.update(app("second")));
        expect(calls).toEqual([]);
        host.clientHeight = 240;
        observer.resize(host, 240);
        expect(calls).toEqual(["second"]);
    } finally {
        act(() => tree?.unmount());
        observer.restore();
    }
});

test("a revealed list shows the rows at an offset the browser moved to as it hid", () => {
    const observer = installManualObserver();
    const clientRects = { visible: true };
    const host = Object.assign(new EventTarget(), {
        clientHeight: 200,
        getBoundingClientRect: () => ({}),
        getClientRects: () => (clientRects.visible ? [{}] : []),
        scrollTop: 0,
    });
    const content = mockListContent();
    const never = new Promise(() => {});
    const Pending = () => {
        throw never;
    };
    const ref = React.createRef<Handle>();
    const data = Array.from({ length: 100 }, (_, i) => i);
    const app = (hidden: boolean) => (
        <React.Suspense fallback={null}>
            <LegendList
                data={data}
                getFixedItemSize={() => 50}
                ref={ref}
                renderItem={({ item }) => <span>{item}</span>}
            />
            {hidden && <Pending />}
        </React.Suspense>
    );
    const rows = () => tree.root.findAllByType("span").map((row) => row.props.children);
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(app(false), {
                createNodeMock: (element) =>
                    element.props.className?.startsWith("legend-list-content-container") ? content : host,
            });
        });
        observer.resize(host, 200);
        // The offset changes, but React removes the listener before its scroll event.
        const hideAt = (offset: number) => {
            host.scrollTop = offset;
            act(() => tree.update(app(true)));
            host.dispatchEvent(new Event("scroll"));
        };
        hideAt(1500);
        expect(rows()).not.toContain(30);
        act(() => tree.update(app(false)));
        observer.resize(host, 200);
        expect(host.scrollTop).toBe(1500);
        expect(ref.current!.getState().scroll).toBe(1500);
        expect(rows()).toEqual(expect.arrayContaining([30, 31, 32, 33]));
        // An outer element can still hide it, and its offset then reads as zero.
        hideAt(3000);
        clientRects.visible = false;
        host.scrollTop = 0;
        act(() => tree.update(app(false)));
        observer.resize(host, 0);
        expect(ref.current!.getState().scroll).toBe(1500);
        clientRects.visible = true;
        host.scrollTop = 3000;
        observer.resize(host, 200);
        expect(rows()).toEqual(expect.arrayContaining([60, 61, 62, 63]));
    } finally {
        act(() => tree?.unmount());
        observer.restore();
    }
});

test("an opening wins over an offset from before the list mounted", () => {
    const observer = installManualObserver();
    // For example, the reader scrolled server-rendered rows before hydration.
    const host = Object.assign(new EventTarget(), {
        clientHeight: 200,
        getBoundingClientRect: () => ({}),
        getClientRects: () => [{}],
        scrollTop: 600,
    });
    const content = mockListContent();
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <React.StrictMode>
                    <LegendList
                        data={Array.from({ length: 100 }, (_, i) => i)}
                        getFixedItemSize={() => 50}
                        initialScrollIndex={40}
                        renderItem={() => null}
                    />
                </React.StrictMode>,
                {
                    createNodeMock: (element) =>
                        element.props.className?.startsWith("legend-list-content-container") ? content : host,
                },
            );
        });
        observer.resize(host, 200);
        expect(host.scrollTop).toBe(2000);
    } finally {
        act(() => tree?.unmount());
        observer.restore();
    }
});

test("a 300-row feed sweep renders each row once and a reaction updates one row with separators", () => {
    const host = Object.assign(new EventTarget(), {
        clientHeight: 500,
        firstElementChild: mockListContent(),
        scrollTop: 0,
    });
    const data = Array.from({ length: 300 }, (_, id) => ({ id, likes: 0 }));
    const calls: number[] = [];
    const renderItem = ({ item }: { item: (typeof data)[number] }) => {
        calls.push(item.id);
        return <span>{`${item.id}:${item.likes}`}</span>;
    };
    const keyExtractor = (item: (typeof data)[number]) => String(item.id);
    const divider = () => <hr />;
    const size = () => 50;
    const feed = (items: typeof data) => (
        <LegendList
            data={items}
            drawDistance={100}
            estimatedItemSize={50}
            getFixedItemSize={size}
            ItemSeparatorComponent={divider}
            keyExtractor={keyExtractor}
            recycleItems
            renderItem={renderItem}
        />
    );
    let tree!: ReactTestRenderer;
    const restore = installObserver();
    try {
        act(() => {
            tree = TestRenderer.create(feed(data), { createNodeMock: mockNodes(host) });
        });
        const labels = () => tree.root.findAllByType("span").map((row) => row.props.children);
        for (let i = 0; i <= 290; i += 5) {
            host.scrollTop = i * 50;
            act(() => host.dispatchEvent(new Event("scroll")));
            expect(labels()).toEqual(expect.arrayContaining(data.slice(i, i + 10).map((item) => `${item.id}:0`)));
        }
        expect(new Set(calls).size).toBe(300);
        expect(calls).toHaveLength(300);
        expect(tree.root.findAllByType("hr")).toHaveLength(labels().length - 1);
        calls.length = 0;
        const next = data.slice();
        next[294] = { id: 294, likes: 1 };
        act(() => tree.update(feed(next)));
        expect(labels()).toContain("294:1");
        expect(labels()).not.toContain("294:0");
        expect(calls).toEqual([294]);
        expect(host.scrollTop).toBe(14500);
    } finally {
        act(() => tree?.unmount());
        restore();
    }
});

test("a page appended during a large browser scroll step keeps the rows behind the viewport mounted", () => {
    const host = Object.assign(new EventTarget(), {
        clientHeight: 500,
        firstElementChild: mockListContent(),
        scrollTop: 0,
    });
    const items = Array.from({ length: 60 }, (_, id) => ({ id }));
    const calls: number[] = [];
    const renderItem = ({ item }: { item: (typeof items)[number] }) => {
        calls.push(item.id);
        return <span>{item.id}</span>;
    };
    const keyExtractor = (item: (typeof items)[number]) => String(item.id);
    const size = () => 50;
    const Feed = () => {
        const [pages, setPages] = React.useState(1);
        const more = React.useCallback(() => setPages((n) => Math.min(n + 1, 3)), []);
        return (
            <LegendList
                data={React.useMemo(() => items.slice(0, pages * 20), [pages])}
                estimatedItemSize={50}
                getFixedItemSize={size}
                keyExtractor={keyExtractor}
                onEndReached={more}
                onEndReachedThreshold={0.5}
                recycleItems
                renderItem={renderItem}
            />
        );
    };
    const clock = installFakeClock();
    const settle = () => act(() => clock.advance(120));
    let tree!: ReactTestRenderer;
    const restore = installObserver();
    try {
        act(() => {
            tree = TestRenderer.create(<Feed />, { createNodeMock: mockNodes(host) });
        });
        settle();
        // Each step is more than two thirds of the viewport, like a page-down or a wheel flick.
        for (let y = 400; y < 3000; y += 400) {
            host.scrollTop = y;
            act(() => host.dispatchEvent(new Event("scroll")));
            settle();
        }
        expect(tree.root.findAllByType("span").map((row) => row.props.children)).toContain(59);
        expect(calls.filter((id, i) => calls.indexOf(id) !== i)).toEqual([]);
    } finally {
        act(() => tree?.unmount());
        restore();
        clock.restore();
    }
});

test("measures a row appended at a followed end before it paints", () => {
    const descriptors = ["ResizeObserver", "getComputedStyle"].map(
        (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
    );
    let measures!: (nodes: object[]) => void;
    class Observer {
        constructor(callback: (entries: unknown[]) => void) {
            measures = (nodes) =>
                callback(nodes.map((target) => ({ contentRect: { height: heights.get(target), width: 320 }, target })));
        }
        observe() {}
        unobserve() {}
        disconnect() {}
    }
    // The appended row is shorter than its estimate.
    const children = Array.from({ length: 6 }, () => ({ getClientRects: () => [{}] }));
    const heights = new Map<object, number>(children.map((node, i) => [node, i < 4 ? 50 : 20]));
    const host = Object.assign(new EventTarget(), {
        clientHeight: 200,
        clientWidth: 320,
        firstElementChild: mockListContent(children),
        scrollTop: 0,
    });
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    const list = (count: number) => (
        <LegendList
            data={Array.from({ length: count }, (_, i) => i)}
            estimatedItemSize={50}
            maintainScrollAtEnd
            ref={ref}
            renderItem={() => null}
        />
    );
    Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: Observer });
    Object.defineProperty(globalThis, "getComputedStyle", {
        configurable: true,
        value: (node: object) => ({ height: `${heights.get(node)}px` }),
    });
    try {
        act(() => {
            tree = TestRenderer.create(list(4), { createNodeMock: mockNodes(host) });
        });
        act(() => measures(children.slice(0, 4)));
        expect(host.scrollTop).toBe(0);
        // No ResizeObserver delivery follows the append. The committed end must already use the real size.
        act(() => tree.update(list(5)));
        expect(ref.current!.getState().sizeAtIndex(4)).toBe(20);
        expect(host.scrollTop).toBe(20);
    } finally {
        act(() => tree?.unmount());
        for (const [name, descriptor] of descriptors) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else Reflect.deleteProperty(globalThis, name);
        }
    }
});

test("refilling after page-sized scrolls stays within two draw distances", () => {
    const host = Object.assign(new EventTarget(), {
        clientHeight: 480,
        firstElementChild: mockListContent(),
        scrollTop: 0,
    });
    const clock = installFakeClock();
    const restore = installObserver();
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={Array.from({ length: 1000 }, (_, id) => id)}
                    drawDistance={480}
                    estimatedItemSize={24}
                    getFixedItemSize={() => 24}
                    keyExtractor={String}
                    recycleItems
                    renderItem={({ item }) => <span>{item}</span>}
                />,
                { createNodeMock: mockNodes(host) },
            );
        });
        const advance = (ms: number) => act(() => clock.advance(ms));
        advance(120);
        for (const [step, pages] of [
            [1, 16],
            [-1, 8],
        ] as const) {
            for (let i = 0; i < pages; i++) {
                host.scrollTop += step * host.clientHeight;
                act(() => host.dispatchEvent(new Event("scroll")));
                advance(16);
            }
            advance(120);
            const ids = tree.root.findAllByType("span").map((row) => row.props.children);
            const top = host.scrollTop / 24;
            expect(ids).toEqual(expect.arrayContaining(Array.from({ length: 20 }, (_, i) => top + i)));
            // Twenty visible rows plus forty buffered rows and at most two boundary rows.
            expect(ids.length).toBeLessThanOrEqual(62);
        }
    } finally {
        act(() => tree?.unmount());
        restore();
        clock.restore();
    }
});

test("iOS WebKit interrupts momentum only for a positive prepend correction on its own scroller", () => {
    const writes: string[] = [];
    const host = Object.assign(new EventTarget(), {
        clientHeight: 200,
        firstElementChild: mockListContent(),
        ownerDocument: { defaultView: { CSS: { supports: (name: string) => name === "-webkit-touch-callout" } } },
        style: { overflowY: "auto" },
    });
    let offset = 0;
    Object.defineProperties(host, {
        offsetHeight: {
            get: () => {
                writes.push(`layout:${host.style.overflowY}`);
                return 200;
            },
        },
        scrollTop: {
            get: () => offset,
            set(value: number) {
                writes.push(host.style.overflowY);
                offset = value;
            },
        },
    });
    const rows = Array.from({ length: 100 }, (_, i) => i);
    const render = (data: number[]) => (
        <LegendList
            data={data}
            estimatedListSize={{ height: 200, width: 320 }}
            getFixedItemSize={() => 50}
            keyExtractor={String}
            maintainVisibleContentPosition
            renderItem={() => null}
        />
    );
    const restore = installObserver();
    let tree!: ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(render(rows), { createNodeMock: mockNodes(host) });
    });
    try {
        offset = 500;
        act(() => host.dispatchEvent(new Event("scroll")));
        writes.length = 0;
        act(() => tree.update(render([-2, -1, ...rows])));
        expect(offset).toBe(600);
        expect(writes).toEqual(["layout:hidden", "hidden"]);
        expect(host.style.overflowY).toBe("auto");
        act(() => tree.update(render(rows)));
        expect(offset).toBe(500);
        expect(writes.at(-1)).toBe("auto");
    } finally {
        act(() => tree.unmount());
        restore();
    }
});

test.each([
    ["array", true],
    ["array", false],
    ["source", true],
    ["source", false],
] as const)(
    "showImmediately fills an empty list in the commit that replaces its %s (recycled %p)",
    (form, recycled) => {
        const observer = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
        class Observer {
            observe() {}
            disconnect() {}
        }
        const host = Object.assign(new EventTarget(), {
            clientHeight: 200,
            firstElementChild: mockListContent(),
            scrollTop: 0,
        });
        const mounted = new Set<number>();
        const commits: number[][] = [];
        function Tracked({ index }: { index: number }) {
            React.useLayoutEffect(() => {
                mounted.add(index);
                return () => {
                    mounted.delete(index);
                };
            }, [index]);
            return null;
        }
        function App({ data }: { data: number[] }) {
            React.useLayoutEffect(() => {
                commits.push([...mounted]);
            }, [data]);
            return (
                <LegendList
                    {...(form === "array" ? { data, keyExtractor: String } : { dataSource: sourceFor(data) })}
                    estimatedItemSize={50}
                    estimatedListSize={{ height: 200, width: 300 }}
                    recycleItems={recycled}
                    renderItem={({ index }) => <Tracked index={index} />}
                    showImmediately
                />
            );
        }
        let tree!: ReactTestRenderer;
        Object.defineProperty(globalThis, "ResizeObserver", { configurable: true, value: Observer });
        try {
            act(() => {
                tree = TestRenderer.create(<App data={[]} />, { createNodeMock: mockNodes(host) });
            });
            act(() => tree.update(<App data={[1, 2, 3, 4]} />));
            expect(commits).toEqual([[], [0, 1, 2, 3]]);
        } finally {
            act(() => tree?.unmount());
            if (observer) Object.defineProperty(globalThis, "ResizeObserver", observer);
            else Reflect.deleteProperty(globalThis, "ResizeObserver");
        }
    },
);

test("previous rows on web match the shared map for windows, gaps and either direction", async () => {
    const native = await import("@/core/window.native");
    const rowsAt = (indices: number[]) => indices.map((index) => ({ index, key: String(index) }) as Row<unknown>);
    const range = Array.from({ length: 12 }, (_, i) => 20 + i);
    for (const [mounted, consecutive] of [
        [range, true],
        [[], true],
        [[3, ...range, 0, 90], false],
        [[18, 7, ...range], false],
    ] as const)
        for (const byIndex of [true, false])
            for (const forward of [true, false])
                for (const shift of [0, 3, -3, 11, 500]) {
                    const [expected, actual] = [native, webWindow].map(({ previousRows }) => {
                        const previous = previousRows(rowsAt([...mounted]), byIndex, forward, consecutive);
                        // A peek leaves the row for later.
                        const seen = [previous.get(byIndex ? 25 : "25")];
                        for (const index of [...mounted.map((i) => i + shift), 0, 3, 7, 25]) {
                            // While scrolling, a key that looks like an index finds nothing.
                            for (const id of [byIndex ? String(index) : index, byIndex ? index : String(index)]) {
                                const row = previous.get(id);
                                if (row) expect(previous.delete(id)).toBe(true);
                                seen.push(row);
                            }
                        }
                        const left: Row<unknown>[] = [];
                        previous.forEach((row) => left.push(row));
                        return { left, seen };
                    });
                    expect(actual).toEqual(expected);
                }
});

test("a list without a document leaves scrolling to the window", () => {
    // The first render of a server and of hydration. React keeps server styles that do not match.
    expect(typeof document).toBe("undefined");
    class Observer {
        disconnect() {}
        observe() {}
    }
    const globals = {
        getComputedStyle: () => ({ direction: "rtl" }),
        ResizeObserver: Observer,
        window: new EventTarget(),
    };
    const previous = Object.keys(globals).map(
        (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
    );
    for (const [name, value] of Object.entries(globals))
        Object.defineProperty(globalThis, name, { configurable: true, value, writable: true });
    const host = Object.assign(new EventTarget(), { firstElementChild: mockListContent() });
    const read = (useWindowScroll: boolean) => {
        let tree!: ReactTestRenderer;
        act(() => {
            tree = TestRenderer.create(
                <LegendList
                    data={[1]}
                    estimatedItemSize={50}
                    horizontal
                    keyExtractor={String}
                    renderItem={() => null}
                    rtl
                    style={{ direction: "ltr" }}
                    useWindowScroll={useWindowScroll}
                />,
                { createNodeMock: mockNodes(host) },
            );
        });
        const { style, tabIndex } = tree.root.findAllByType("div")[0].props;
        act(() => tree.unmount());
        return [style.direction, style.overflowX, tabIndex];
    };
    try {
        expect(read(true)).toEqual(["rtl", "visible", undefined]);
        expect(read(false)).toEqual(["ltr", "auto", 0]);
    } finally {
        for (const [name, descriptor] of previous) {
            if (descriptor) Object.defineProperty(globalThis, name, descriptor);
            else Reflect.deleteProperty(globalThis, name);
        }
    }
});

test("replacing every mounted key reads each previous row a bounded number of times", () => {
    let reads = 0;
    const rows = Array.from(
        { length: 1000 },
        (_, index) =>
            ({
                index,
                get key() {
                    reads++;
                    return `old-${index}`;
                },
            }) as Row<unknown>,
    );
    const previous = webWindow.previousRows(rows, false, true, true);
    for (let i = 0; i < rows.length; i++) expect(previous.get(`new-${i}`)).toBeUndefined();
    expect(reads).toBeLessThan(10 * rows.length);
});

test("web masonry uses two columns through the package entrypoint", () => {
    const restore = installObserver();
    const host = Object.assign(new EventTarget(), {
        clientHeight: 200,
        firstElementChild: mockListContent(),
        scrollTop: 0,
    });
    const ref = React.createRef<Handle>();
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = TestRenderer.create(
                <MasonryList
                    data={Array.from({ length: 100 }, (_, i) => i)}
                    estimatedItemSize={50}
                    getFixedItemSize={() => 50}
                    ref={ref}
                    renderItem={({ item }) => <span>{item}</span>}
                />,
                { createNodeMock: mockNodes(host) },
            );
        });
        act(() => {
            void ref.current!.scrollToEnd({ animated: false });
        });
        expect(host.scrollTop).toBe(2300);
    } finally {
        act(() => tree?.unmount());
        restore();
    }
});
