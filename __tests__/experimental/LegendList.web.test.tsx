import * as React from "react";

import { createDataSource } from "@/data-source";
import { LegendList } from "@/experimental/LegendList";
import type { Handle } from "@/experimental/useViewport";
import { expect, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";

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
        firstElementChild: { children: [] },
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
                { createNodeMock: () => host },
            );
        });
        expect(active.size).toBe(1);
        host.scrollTop = 500;
        act(() => tree.root.findAllByType("div")[0]!.props.onScroll({ currentTarget: host }));
        expect(ref.current!.getState().scroll).toBe(500);
        expect(tree.root.findAllByType("span").map((row) => row.props.children)).toContain(10);
        act(() => {
            void ref.current!.scrollToEnd({ animated: false });
        });
        expect(host.scrollTop).toBe(4800);
        expect(tree.root.findAllByType("span").at(-1)!.props.children).toBe(99);

        const source = createDataSource(
            Array.from({ length: 100 }, (_, i) => i),
            { keyExtractor: String },
        );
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
            source.move(30, 40);
            // The previous scroll write can dispatch before the move commits.
            tree.root.findAllByType("div")[0]!.props.onScroll({ currentTarget: host });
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
