import * as React from "react";

import { beforeEach, describe, expect, it, mock } from "bun:test";
import "../setup";

import { scheduleContainerLayout } from "@/core/scheduleContainerLayout";
import { type StateContext, StateProvider, set$, useStateContext } from "@/state/state";
import type { ContentExtentComponentInternalProps } from "@/types.internal";
import { createMockState } from "../__mocks__/createMockState";
import { act, render } from "../helpers/testingLibrary";

const measureCalls: number[] = [];
let observeMeasurement: (() => void) | undefined;

function registerContainerMock() {
    mock.module("@/components/Container", () => ({
        Container: () => null,
    }));
}

function registerMeasureContainersMock() {
    mock.module("@/core/measureContainersInLayoutEffect", () => ({
        measureContainersInLayoutEffect: () => {
            observeMeasurement?.();
            measureCalls.push(measureCalls.length + 1);
        },
    }));
}

type SetupProps = {
    columnWrapperStyle: Record<string, any>;
    numColumns: number;
    onContext?: (ctx: StateContext) => void;
    otherAxisSize?: number;
    readyToRender?: boolean;
    children: React.ReactNode;
};

const Setup = ({
    columnWrapperStyle,
    numColumns,
    onContext,
    otherAxisSize = 0,
    readyToRender = true,
    children,
}: SetupProps) => {
    const ctx = useStateContext();
    ctx.state ??= createMockState();
    onContext?.(ctx);
    ctx.columnWrapperStyle = columnWrapperStyle;
    ctx.values.set("numColumns", numColumns);
    ctx.values.set("numContainersPooled", 1);
    ctx.values.set("otherAxisSize", otherAxisSize);
    ctx.values.set("readyToRender", readyToRender);
    ctx.values.set("totalSize", 0);
    return <>{children}</>;
};

describe("Containers native", () => {
    it("preserves the old-architecture update path in a fresh process", () => {
        const proc = Bun.spawnSync(["bun", "test", "./__tests__/components/Containers.oldarch.cases.tsx"], {
            cwd: process.cwd(),
            stderr: "pipe",
            stdout: "pipe",
        });
        expect({ exitCode: proc.exitCode, stderr: proc.stderr.toString() }).toEqual({
            exitCode: 0,
            stderr: expect.any(String),
        });
    });

    beforeEach(() => {
        measureCalls.length = 0;
        observeMeasurement = undefined;
        registerContainerMock();
        registerMeasureContainersMock();
    });

    for (const horizontal of [false, true]) {
        it(`commits a shrinking content extent with Fabric row positions and grows it at once (horizontal: ${horizontal})`, async () => {
            const { PositionView } = await import("@/components/PositionView");
            mock.module("@/components/Container", () => ({
                Container: ({ id }: { id: number }) => {
                    const refView = React.useRef<any>(null);
                    return (
                        <PositionView
                            horizontal={horizontal}
                            id={id}
                            onLayout={() => {}}
                            refView={refView}
                            style={horizontal ? { width: 100 } : { height: 100 }}
                        >
                            last row
                        </PositionView>
                    );
                },
            }));
            const { Containers } = await import("@/components/Containers");
            let ctx: StateContext;
            function GeometrySetup({ children }: { children: React.ReactNode }) {
                ctx = useStateContext();
                ctx.state = createMockState();
                ctx.state.props.anchoredEndSpace = { anchorIndex: 0 } as any;
                ctx.values.set("numColumns", 1);
                ctx.values.set("numContainersPooled", 1);
                ctx.values.set("readyToRender", true);
                ctx.values.set("totalSize", 1000);
                ctx.values.set("containerItemKey0", "last");
                ctx.values.set("containerPosition0", 900);
                return children;
            }
            const { toJSON, unmount } = render(
                <StateProvider>
                    <GeometrySetup>
                        <Containers
                            freshDataTransitionEpoch={0}
                            getRenderedItem={() => null}
                            horizontal={horizontal}
                            recycleItems={false}
                        />
                    </GeometrySetup>
                </StateProvider>,
            );
            const geometry = () => {
                const tree = toJSON() as any;
                const axis = horizontal ? ["width", "minWidth"] : ["height", "minHeight"];
                const sizes = axis.map((key) => tree.props.style[key] ?? 0);
                return {
                    // Animated updates change these values outside a React commit.
                    extent: Math.max(...sizes.map((size) => (typeof size === "number" ? size : size.getValue()))),
                    rowPosition: tree.children[0].props.style[1][horizontal ? "left" : "top"],
                };
            };
            expect(geometry()).toEqual({ extent: 1000, rowPosition: 900 });
            let beforeCommit: ReturnType<typeof geometry> | undefined;
            act(() => {
                // A row above shrinks by 300px. Both signals change in one batch,
                // but Fabric cannot move the row until the React commit.
                set$(ctx!, "containerPosition0", 600);
                set$(ctx!, "totalSize", 700);
                beforeCommit = geometry();
            });
            expect(beforeCommit).toEqual({ extent: 1000, rowPosition: 900 });
            expect(geometry()).toEqual({ extent: 700, rowPosition: 600 });
            act(() => {
                // The row grows back. End space outside the content (anchored end space)
                // shrinks at once, so the extent must not wait for the commit either.
                set$(ctx!, "containerPosition0", 900);
                set$(ctx!, "totalSize", 1000);
                beforeCommit = geometry();
            });
            expect(beforeCommit).toEqual({ extent: 1000, rowPosition: 600 });
            expect(geometry()).toEqual({ extent: 1000, rowPosition: 900 });
            unmount();
        });
    }

    it("keeps the Fabric content extent off the Animated path without anchored end space", async () => {
        mock.module("@/components/Container", () => ({ Container: () => null }));
        const { Containers } = await import("../../src/components/Containers.native?no-anchored-end-space");
        let ctx: StateContext;
        function GeometrySetup({ children }: { children: React.ReactNode }) {
            ctx = useStateContext();
            if (!ctx.state) {
                ctx.state = createMockState();
                ctx.values.set("numColumns", 1);
                ctx.values.set("numContainersPooled", 1);
                ctx.values.set("readyToRender", true);
                ctx.values.set("totalSize", 1000);
            }
            return children;
        }
        const { toJSON, unmount } = render(
            <StateProvider>
                <GeometrySetup>
                    <Containers
                        freshDataTransitionEpoch={0}
                        getRenderedItem={() => null}
                        horizontal={false}
                        recycleItems={false}
                    />
                </GeometrySetup>
            </StateProvider>,
        );
        // An Animated height would make every size change an extra native commit outside React.
        expect((toJSON() as any).props.style.height).toBe(1000);
        act(() => set$(ctx!, "totalSize", 1200));
        expect((toJSON() as any).props.style.height).toBe(1200);
        unmount();
    });

    for (const horizontal of [false, true]) {
        it(`moves the containers layer with absorbed scroll corrections (horizontal: ${horizontal})`, async () => {
            mock.module("@/components/Container", () => ({ Container: () => null }));
            const { Containers } = await import(
                `../../src/components/Containers.native?containers-offset-${horizontal ? "x" : "y"}`
            );
            let ctx: StateContext;
            function GeometrySetup({ children }: { children: React.ReactNode }) {
                ctx = useStateContext();
                if (!ctx.state) {
                    ctx.state = createMockState();
                    ctx.values.set("numColumns", 1);
                    ctx.values.set("numContainersPooled", 1);
                    ctx.values.set("readyToRender", true);
                    ctx.values.set("totalSize", 1000);
                }
                return children;
            }
            const { toJSON, unmount } = render(
                <StateProvider>
                    <GeometrySetup>
                        <Containers
                            freshDataTransitionEpoch={0}
                            getRenderedItem={() => null}
                            horizontal={horizontal}
                            recycleItems={false}
                        />
                    </GeometrySetup>
                </StateProvider>,
            );
            expect((toJSON() as any).props.style.transform).toBeUndefined();
            act(() => set$(ctx!, "containersOffset", 44));
            expect((toJSON() as any).props.style.transform).toEqual([
                horizontal ? { translateX: 44 } : { translateY: 44 },
            ]);
            unmount();
        });
    }

    for (const horizontal of [false, true]) {
        it(`${horizontal ? "does not wrap a horizontal layer in" : "hands the committed extent to"} an integration's content extent wrapper`, async () => {
            const { Containers } = await import(
                `../../src/components/Containers.native?content-extent-${horizontal ? "x" : "y"}`
            );
            const received: number[] = [];
            function ContentExtent({ children, committedSize }: ContentExtentComponentInternalProps) {
                received.push(committedSize);
                return React.createElement("content-extent", null, children);
            }
            let ctx: StateContext;
            function Content() {
                ctx = useStateContext();
                // Set up once, so a re-render doesn't reset totalSize after the test changes it.
                if (!ctx.state) {
                    ctx.state = createMockState({ props: { contentExtentComponentInternal: ContentExtent } as any });
                    // The layer's end margin cancels the trailing gap, so the wrapper must include it.
                    ctx.columnWrapperStyle = horizontal ? { columnGap: 12 } : { rowGap: 12 };
                    ctx.values.set("numColumns", 1);
                    ctx.values.set("numContainersPooled", 0);
                    ctx.values.set("readyToRender", true);
                    ctx.values.set("totalSize", 1000);
                }
                return (
                    <Containers
                        freshDataTransitionEpoch={0}
                        getRenderedItem={() => null}
                        horizontal={horizontal}
                        recycleItems={false}
                    />
                );
            }
            const { toJSON, unmount } = render(
                <StateProvider>
                    <Content />
                </StateProvider>,
            );
            const tree = toJSON() as any;
            if (horizontal) {
                // Only vertical lists are wrapped: the keyboard integration's end space is a bottom inset.
                expect(tree.type).not.toBe("content-extent");
                expect(tree.props.style.minWidth).toBe(1000);
                expect(received).toHaveLength(0);
            } else {
                expect(tree.type).toBe("content-extent");
                expect(tree.children[0].props.style.minHeight).toBe(1000);
                expect(received.at(-1)).toBe(988);

                // The wrapper only sees a shrink once React commits it with the row positions.
                act(() => set$(ctx!, "totalSize", 700));
                expect(received.at(-1)).toBe(688);
            }
            unmount();
        });
    }

    it("commits Fabric content extent for every distinct total size", async () => {
        const { Containers } = await import("../../src/components/Containers.native?extent-commit-count");
        let ctx: StateContext;
        let commits = 0;
        function Content() {
            ctx = useStateContext();
            ctx.state = createMockState();
            ctx.values.set("readyToRender", true);
            ctx.values.set("numContainersPooled", 0);
            ctx.values.set("totalSize", 1000);
            return (
                <Containers
                    freshDataTransitionEpoch={0}
                    getRenderedItem={() => null}
                    horizontal={false}
                    recycleItems={false}
                />
            );
        }
        const list = render(
            <StateProvider>
                <React.Profiler id="extent" onRender={() => commits++}>
                    <Content />
                </React.Profiler>
            </StateProvider>,
        );
        expect(commits).toBe(1);
        for (const size of [900, 800, 700]) act(() => set$(ctx!, "totalSize", size));
        expect(commits).toBe(4);
        act(() => set$(ctx!, "totalSize", 700));
        expect(commits).toBe(4);
        list.unmount();
    });

    it("runs coordinated measurement after child layout effects", async () => {
        const { ContainerLayoutCoordinator } = await import("@/components/ContainerLayoutCoordinator");
        let didRunChildLayoutEffect = false;
        let didObserveCommittedChild = false;

        observeMeasurement = () => {
            didObserveCommittedChild = didRunChildLayoutEffect;
        };

        function Child() {
            const ctx = useStateContext();
            ctx.state ??= createMockState();

            React.useLayoutEffect(() => {
                didRunChildLayoutEffect = true;
                scheduleContainerLayout(ctx, 0);
            }, [ctx]);
            return null;
        }

        const { unmount } = render(
            <StateProvider>
                <ContainerLayoutCoordinator>
                    <Child />
                </ContainerLayoutCoordinator>
            </StateProvider>,
        );

        expect(didObserveCommittedChild).toBe(true);
        expect(measureCalls).toHaveLength(1);
        unmount();
    });

    it("applies row gap for single column without horizontal margin", async () => {
        const { Containers } = await import("@/components/Containers");

        const { toJSON, unmount } = render(
            <StateProvider>
                <Setup columnWrapperStyle={{ gap: 20 }} numColumns={1}>
                    <Containers
                        freshDataTransitionEpoch={0}
                        getRenderedItem={() => null}
                        horizontal={false}
                        recycleItems={false}
                    />
                </Setup>
            </StateProvider>,
        );

        const style = (toJSON() as any)?.props?.style;
        expect(style?.marginBottom).toBe(-20);
        expect(style?.marginHorizontal).toBeUndefined();

        unmount();
    });

    it("applies column gap margin when multiple columns", async () => {
        const { Containers } = await import("@/components/Containers");

        const { toJSON, unmount } = render(
            <StateProvider>
                <Setup columnWrapperStyle={{ gap: 16 }} numColumns={2}>
                    <Containers
                        freshDataTransitionEpoch={0}
                        getRenderedItem={() => null}
                        horizontal={false}
                        recycleItems={false}
                    />
                </Setup>
            </StateProvider>,
        );

        const style = (toJSON() as any)?.props?.style;
        expect(style?.marginBottom).toBe(-16);
        expect(style?.marginHorizontal).toBe(-16);

        unmount();
    });

    it("keeps horizontal native content at full height before item measurement", async () => {
        const { Containers } = await import("@/components/Containers");

        const { toJSON, unmount } = render(
            <StateProvider>
                <Setup columnWrapperStyle={{}} numColumns={1}>
                    <Containers
                        freshDataTransitionEpoch={0}
                        getRenderedItem={() => null}
                        horizontal
                        recycleItems={false}
                    />
                </Setup>
            </StateProvider>,
        );

        const style = (toJSON() as any)?.props?.style;
        expect(style?.height).toBe("100%");
        expect(style?.minHeight).toBe(0);

        unmount();
    });

    it("uses measured cross-axis size for horizontal native content", async () => {
        const { Containers } = await import("@/components/Containers");

        const { toJSON, unmount } = render(
            <StateProvider>
                <Setup columnWrapperStyle={{}} numColumns={1} otherAxisSize={180}>
                    <Containers
                        freshDataTransitionEpoch={0}
                        getRenderedItem={() => null}
                        horizontal
                        recycleItems={false}
                    />
                </Setup>
            </StateProvider>,
        );

        const style = (toJSON() as any)?.props?.style;
        expect(style?.height).toBe(180);
        expect(style?.minHeight).toBe(180);

        unmount();
    });

    it("runs the parent measurement pass for a scheduled all-container request", async () => {
        const { Containers } = await import("@/components/Containers");
        let ctx: StateContext | undefined;

        const { unmount } = render(
            <StateProvider>
                <Setup
                    columnWrapperStyle={{}}
                    numColumns={1}
                    onContext={(value) => {
                        ctx = value;
                    }}
                >
                    <Containers
                        freshDataTransitionEpoch={0}
                        getRenderedItem={() => null}
                        horizontal={false}
                        recycleItems={false}
                    />
                </Setup>
            </StateProvider>,
        );

        expect(measureCalls).toHaveLength(0);

        act(() => {
            scheduleContainerLayout(ctx!);
        });

        expect(measureCalls).toHaveLength(1);
        unmount();
    });

    it("disables native interaction while the container layer is hidden", async () => {
        const { Containers } = await import("@/components/Containers");

        const { toJSON, unmount } = render(
            <StateProvider>
                <Setup columnWrapperStyle={{}} numColumns={1} readyToRender={false}>
                    <Containers
                        freshDataTransitionEpoch={0}
                        getRenderedItem={() => null}
                        horizontal={false}
                        recycleItems={false}
                    />
                </Setup>
            </StateProvider>,
        );

        const props = (toJSON() as any)?.props;
        expect(props?.style?.opacity).toBe(0);
        expect(props?.pointerEvents).toBe("none");
        unmount();
    });

    it("keeps the native visual layer stable when only the layout epoch changes", async () => {
        const { Containers } = await import("@/components/Containers");
        let ctx: StateContext | undefined;

        const { toJSON, unmount } = render(
            <StateProvider>
                <Setup
                    columnWrapperStyle={{}}
                    numColumns={1}
                    onContext={(value) => {
                        ctx = value;
                    }}
                >
                    <Containers
                        freshDataTransitionEpoch={0}
                        getRenderedItem={() => null}
                        horizontal={false}
                        recycleItems={false}
                    />
                </Setup>
            </StateProvider>,
        );
        const styleBefore = (toJSON() as any)?.props?.style;

        act(() => {
            scheduleContainerLayout(ctx!);
        });

        expect((toJSON() as any)?.props?.style).toBe(styleBefore);
        unmount();
    });
});
