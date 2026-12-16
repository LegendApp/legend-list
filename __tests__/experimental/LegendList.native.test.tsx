import * as React from "react";
import { ScrollView, View } from "react-native";

import { createDataSource, type DataSource, useDataSource } from "@/data-source";
import { LegendList } from "@/experimental/LegendList.native";
import { type Handle, useViewport } from "@/experimental/useViewport";
import type { SynchronousScrollControllerProps } from "@/types.base";
import { expect, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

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
        // Native resolves scrollTag by searching descendants of the controller's parent.
        expect(tree.root.findByType(ScrollView).findAllByType(Controller)).toHaveLength(0);
        const old = controller;
        act(() => old.onPrepare(3000, 0));
        expect(rows()).toContain("legend-list-sync-row:60");
        expect(rows()).toContain("legend-list-sync-row:0");
        act(() => React.startTransition(() => tree.update(app(1, true))));
        expect(suspended).toBe(true);
        expect(controller.generation).toBe(old.generation);
        act(() => tree.update(app(1)));
        expect(controller.generation).toBe(old.generation! + 1);
        act(() => old.onPrepare(3500, 0));
        expect(rows()).toHaveLength(4);
        act(() => controller.onPrepare(4000, 0));
        act(() => clock.advance(300));
        act(() => controller.onPrepare(4500, 0));
        act(() => clock.advance(300));
        expect(rows()).toContain("legend-list-sync-row:90");
        expect(rows()).not.toContain("legend-list-sync-row:80");
        act(() => clock.advance(201));
        expect(rows()).toHaveLength(4);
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
        act(() => host.resize(704));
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

test("the hook keeps one collection through rerenders and detaches replaced sources", () => {
    let source!: DataSource<number>;
    const alternate = createDataSource([10, 11], { keyExtractor: String });
    const refs = [React.createRef<Handle>(), React.createRef<Handle>()];
    function App({ swap }: { swap: boolean }) {
        source = useDataSource(swap ? [100] : [0, 1, 2], { keyExtractor: String });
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
        act(() => source.append(3));
        expect(lengths()).toEqual([200, 200]);
        act(() => tree.update(<App swap />));
        expect(source).toBe(first);
        expect(lengths()).toEqual([200, 100]);
        act(() => source.prepend([-1]));
        expect(lengths()).toEqual([250, 100]);
        act(() => alternate.remove(0));
        expect(lengths()).toEqual([250, 50]);
    } finally {
        act(() => tree?.unmount());
    }
});

test("preserving layout only renders cells targeted by the edit", () => {
    const dataSource = createDataSource(
        Array.from({ length: 100 }, (_, id) => ({ id, label: "" })),
        {
            keyExtractor: (row) => String(row.id),
        },
    );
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
        act(() => dataSource.update(99, { id: 99, label: "outside" }, "preserve"));
        expect(rendered).toEqual([]);
        const row = dataSource.getItem(1)!;
        row.label = "same object";
        act(() =>
            dataSource.batch(() => {
                dataSource.update(1, row, "preserve");
                dataSource.update(2, { id: 2, label: "new object" }, "preserve");
            }),
        );
        expect(rendered).toEqual(["same object", "new object"]);
    } finally {
        act(() => tree?.unmount());
    }
});
