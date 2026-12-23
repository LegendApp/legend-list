// Compare equivalent input forms with bun test ./__tests__/repros/inputParity.cases.tsx.
// These probes exercise the JS side of the native host. They do not measure device timings.
import * as React from "react";
import { Platform, ScrollView } from "react-native";

import { Controls } from "@/experimental/Controls";
import { LegendList } from "@/experimental/LegendList.native";
import { acknowledge, expectOffset, nativeMotion } from "@/experimental/nativeMotion";
import { type Handle, useViewport } from "@/experimental/useViewport";
import { Viewport } from "@/experimental/Viewport";
import { describe, expect, test } from "bun:test";
import { sourceFor } from "../helpers/sourceFor";
import { act } from "../helpers/testingLibrary";
import Renderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

const Empty = () => null;

function native(
    os: "android" | "ios",
    run: (tree: ReactTestRenderer, clock: ReturnType<typeof installFakeClock>) => void,
) {
    const previous = Platform.OS;
    Object.assign(Platform, { OS: os });
    const clock = installFakeClock();
    let tree!: ReactTestRenderer;
    try {
        act(() => {
            tree = Renderer.create(<Empty />);
        });
        run(tree, clock);
    } finally {
        act(() => tree?.unmount());
        clock.restore();
        Object.assign(Platform, { OS: previous });
    }
}

const layout = { height: 200, width: 320 };
const renderItem = () => null;
for (const mode of ["array", "source"] as const) {
    const input = (data: number[]) =>
        mode === "array" ? { data, keyExtractor: String } : { dataSource: sourceFor(data) };
    describe(mode, () => {
        test.each([40, undefined])("places 10,000 uniform fixed rows with estimate %p", (estimatedItemSize) => {
            native("ios", (tree) => {
                const ref = React.createRef<Handle>();
                const data = Array.from({ length: 10_000 }, (_, i) => i);
                const reads = new Set<number>();
                act(() =>
                    tree.update(
                        <LegendList
                            {...input(data)}
                            drawDistance={0}
                            estimatedItemSize={estimatedItemSize}
                            getFixedItemSize={(_, i) => {
                                reads.add(i);
                                return 40;
                            }}
                            ref={ref}
                            renderItem={renderItem}
                        />,
                    ),
                );
                act(() =>
                    tree.root
                        .find((node) => Object.is(node.type, ScrollView))
                        .props.onLayout({ nativeEvent: { layout } }),
                );
                const state = ref.current!.getState();
                expect(reads.size).toBeLessThanOrEqual(20);
                expect([state.contentLength, state.positionAtIndex(5000)]).toEqual([400_000, 200_000]);
            });
        });

        test("showImmediately fills an empty list on the first commit of a replacement", () => {
            native("ios", (tree) => {
                const commits: number[] = [];
                let mounted = 0;
                function Row() {
                    React.useLayoutEffect(() => {
                        mounted++;
                        return () => {
                            mounted--;
                        };
                    }, []);
                    return null;
                }
                function App({ items }: { items: number[] }) {
                    React.useLayoutEffect(() => {
                        commits.push(mounted);
                    });
                    return (
                        <LegendList
                            {...input(items)}
                            drawDistance={0}
                            estimatedItemSize={50}
                            estimatedListSize={layout}
                            renderItem={() => <Row />}
                            showImmediately
                        />
                    );
                }
                act(() => tree.update(<App items={[]} />));
                act(() => tree.update(<App items={[1, 2, 3, 4]} />));
                expect(mounted).toBe(4);
                expect(commits).toEqual([0, 4]);
            });
        });

        test("expands the buffer after the first immediate fixed-row paint", () => {
            native("ios", (tree, clock) => {
                const ref = React.createRef<Handle>();
                const data = Array.from({ length: 100 }, (_, i) => i);
                act(() =>
                    tree.update(
                        <LegendList
                            {...input(data)}
                            drawDistance={300}
                            estimatedItemSize={50}
                            estimatedListSize={layout}
                            getFixedItemSize={() => 50}
                            ref={ref}
                            renderItem={renderItem}
                            showImmediately
                        />,
                    ),
                );
                act(() =>
                    tree.root
                        .find((node) => Object.is(node.type, ScrollView))
                        .props.onLayout({ nativeEvent: { layout } }),
                );
                const buffered = () => ref.current!.getState().endBuffered;
                act(() => clock.advance(15));
                const first = buffered();
                act(() => clock.advance(1));
                const next = buffered();
                act(() => clock.advance(100));
                expect(buffered()).toBeGreaterThan(first);
                expect(next).toBeGreaterThan(first);
            });
        });

        test.each([false, true])("reuses a tall row on reopening with showImmediately=%p", (showImmediately) => {
            native("ios", (tree) => {
                const props = {
                    ...input(Array.from({ length: 100 }, (_, i) => i)),
                    // Array sizes are saved by key extractor. Each case needs its own.
                    ...(mode === "array" && { keyExtractor: (item: number) => String(item) }),
                    drawDistance: 0,
                    estimatedItemSize: 50,
                    estimatedListSize: layout,
                    renderItem,
                    showImmediately,
                };
                let host!: ReturnType<typeof useViewport<number>>;
                const write = () => {};
                function Probe() {
                    const result = useViewport(props, null, write, true, undefined, 0, 0, undefined, { ios: true });
                    React.useLayoutEffect(() => {
                        host = result;
                    });
                    return null;
                }
                const open = () => {
                    act(() => tree.update(<Probe />));
                    act(() => host.resize(layout.height, layout.width));
                };
                open();
                const { frame } = host;
                expect(frame.rows.length).toBe(4);
                act(() => host.publish(host.viewport.update({ frame, measurements: [[frame.rows[0], 300]] })));
                act(() => tree.update(<Empty />));
                open();
                expect(host.frame.rows.length).toBe(1);
            });
        });

        // Same late wrapped-line update as the macOS source case in Controls.test.ts.
        test("a distant macOS end landing survives a line wrapping after the first receipt", async () => {
            const os = Platform.OS;
            const length = 210_000;
            const data = Array.from({ length }, (_, id) => ({ height: 21, id }));
            type Line = (typeof data)[number];
            const keyExtractor = (row: Line) => String(row.id);
            const source = sourceFor(data, keyExtractor);
            const layoutForLines = {
                estimatedItemSize: 21,
                estimateFromRows: "visible" as const,
                getFixedItemSize: (line: Line) => line.height,
                native: true,
                renderItem,
            };
            const inputs = {
                ...layoutForLines,
                ...(mode === "array" ? { data: data.slice(), keyExtractor } : { dataSource: source }),
            };
            const view = new Viewport<Line>();
            const writes: number[] = [];
            const controls = new Controls(view, () => {
                if (controls.moving && view.scroll !== writes.at(-1)) {
                    writes.push(view.scroll);
                    expectOffset(controls, view.scroll);
                }
                controls.commit();
            });
            controls.host = { current: { scrollTo() {} } };
            Object.assign(Platform, { OS: "macos" });
            const unmount = nativeMotion(controls, false).mount();
            const stop = source.subscribe((edit) => controls.publish(view.mutate(source, edit)));
            try {
                controls.props = inputs;
                view.update({ height: 564, inputs });
                controls.commit();
                const done = controls.ref.scrollToIndex({ animated: false, index: length - 2 });
                expect(acknowledge(controls, writes[0]!, 0.5)).toBe(true);
                expect(view.scroll).toBe(view.endOffset);
                data[length - 3] = { height: 63, id: length - 3 };
                if (mode === "array") {
                    const next = { ...layoutForLines, data, keyExtractor };
                    controls.props = next;
                    controls.publish(view.update({ height: 564, inputs: next }));
                } else source.update(length - 3);
                const remaining = view.endOffset - view.scroll;
                controls.gesture();
                await done;
                expect(view.endOffset).toBe(writes[0]! + 42);
                expect(remaining).toBe(0);
            } finally {
                stop();
                unmount();
                Object.assign(Platform, { OS: os });
            }
        });

        test.each([false, true])("an old Android end event cannot interrupt streaming (fixed=%p)", (fixed) => {
            native("android", (tree, clock) => {
                const ref = React.createRef<Handle>();
                let data = Array.from({ length: 20 }, (_, i) => i);
                const source = sourceFor(data);
                const size = fixed ? () => 50 : undefined;
                const app = () => (
                    <LegendList
                        {...(mode === "array" ? { data, keyExtractor: String } : { dataSource: source })}
                        estimatedItemSize={50}
                        getFixedItemSize={size}
                        initialScrollAtEnd
                        maintainScrollAtEnd
                        maintainVisibleContentPosition
                        ref={ref}
                        renderItem={renderItem}
                    />
                );
                act(() => tree.update(app()));
                const host = tree.root.find((node) => Object.is(node.type, ScrollView));
                const bounds = { height: 300, width: 350 };
                const report = (y: number) =>
                    act(() =>
                        host.props.onScroll({
                            nativeEvent: {
                                contentOffset: { y },
                                contentSize: { height: y + bounds.height },
                                layoutMeasurement: bounds,
                            },
                        }),
                    );
                act(() => host.props.onLayout({ nativeEvent: { layout: bounds } }));
                const offset = () => ref.current!.getState().scroll;
                const append = (id: number) =>
                    act(() => {
                        if (mode === "array") {
                            data = [...data, id];
                            tree.update(app());
                        } else {
                            data.push(id);
                            source.insert(data.length - 1);
                        }
                    });
                report(700);
                act(() => {
                    if (mode === "array") {
                        data = [-2, -1, ...data];
                        tree.update(app());
                    } else {
                        data.unshift(-2, -1);
                        source.insert(0, 2);
                    }
                });
                expect(offset()).toBe(800);
                append(20);
                expect(offset()).toBe(850);
                report(800);
                const older = offset();
                act(() => clock.advance(1100));
                append(21);
                expect([older, offset()]).toEqual([850, 900]);
            });
        });
    });
}
