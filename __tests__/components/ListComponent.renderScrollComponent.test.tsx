import * as React from "react";
import { Text, View } from "react-native";

import { Signal } from "@/state/Signal";
import { describe, expect, it, mock, spyOn } from "bun:test";
import * as doMaintainScrollAtEndModule from "../../src/core/doMaintainScrollAtEnd";
import { type StateContext, StateProvider, set$, useStateContext } from "../../src/state/state";
import type { MaintainScrollAtEndOptions } from "../../src/types.base";
import { createMockState } from "../__mocks__/createMockState";
import TestRenderer, { act } from "../helpers/testRenderer";
import "../setup";

function collectTextFromTree(node: any, values: string[] = []) {
    if (node == null) {
        return values;
    }

    if (typeof node === "string") {
        values.push(node);
        return values;
    }

    if (Array.isArray(node)) {
        for (const child of node) {
            collectTextFromTree(child, values);
        }
        return values;
    }

    if (node.children) {
        collectTextFromTree(node.children, values);
    }

    return values;
}

function Header({ events }: { events: string[] }) {
    React.useEffect(() => {
        events.push("mount:header");
        return () => {
            events.push("unmount:header");
        };
    }, [events]);

    return <Text>Header</Text>;
}

function getContentContainerStyle(renderer: TestRenderer.ReactTestRenderer) {
    const styles = renderer.root.findAllByType(View)[0]?.props.contentContainerStyle;
    return Object.assign({}, ...styles.filter(Boolean));
}

function ListComponentHarness({
    alignItemsAtEndPaddingEnabled,
    anchoredEndSpaceSize,
    contentContainerStyle,
    events,
    horizontal = false,
    label,
    ListComponent,
    ListFooterComponent,
    maintainScrollAtEnd,
    maintainVisibleContentPosition,
    onContext,
    onInternalScrollBeginDrag,
    onInternalScrollEndDrag,
    onLayoutFooter,
    onRenderScrollComponent,
    rtl,
}: {
    alignItemsAtEndPaddingEnabled?: boolean;
    anchoredEndSpaceSize?: number;
    contentContainerStyle?: Record<string, unknown>;
    events: string[];
    horizontal?: boolean;
    label: string;
    ListComponent: React.ComponentType<any>;
    ListFooterComponent?: React.ReactNode;
    maintainScrollAtEnd?: boolean | MaintainScrollAtEndOptions;
    maintainVisibleContentPosition?: { data: boolean; size: boolean };
    onContext?: (ctx: StateContext) => void;
    onInternalScrollBeginDrag?: (event: unknown) => void;
    onInternalScrollEndDrag?: (event: unknown) => void;
    onLayoutFooter?: (rect: { height: number; width: number; x: number; y: number }) => void;
    onRenderScrollComponent?: () => void;
    rtl?: boolean;
}) {
    const ctx = useStateContext();
    const state = React.useMemo(() => createMockState(), []);
    state.props.alignItemsAtEnd = !!alignItemsAtEndPaddingEnabled;
    state.props.alignItemsAtEndPaddingEnabled = !!alignItemsAtEndPaddingEnabled;
    state.props.anchoredEndSpace = anchoredEndSpaceSize === undefined ? undefined : { anchorIndex: 0 };
    state.props.horizontal = horizontal;
    state.props.maintainScrollAtEnd = maintainScrollAtEnd;
    if (maintainVisibleContentPosition) state.props.maintainVisibleContentPosition = maintainVisibleContentPosition;
    state.props.rtl = rtl;
    ctx.state = state;
    if (anchoredEndSpaceSize !== undefined) {
        ctx.values.set("anchoredEndSpaceSize", anchoredEndSpaceSize);
    }
    onContext?.(ctx);

    return (
        <ListComponent
            canRender={false}
            contentContainerStyle={contentContainerStyle}
            drawDistance={0}
            estimatedItemSize={100}
            getRenderedItem={() => null}
            horizontal={horizontal}
            initialContentOffset={undefined}
            ListFooterComponent={ListFooterComponent}
            ListHeaderComponent={<Header events={events} />}
            onInternalScrollBeginDrag={onInternalScrollBeginDrag}
            onInternalScrollEndDrag={onInternalScrollEndDrag}
            onLayout={() => {}}
            onLayoutFooter={onLayoutFooter}
            onScroll={() => {}}
            recycleItems={false}
            refScrollView={{ current: null }}
            renderScrollComponent={(scrollProps) => {
                onRenderScrollComponent?.();
                const { children, ...rest } = scrollProps as any;
                return (
                    <View {...rest}>
                        <Text>{label}</Text>
                        {children}
                    </View>
                );
            }}
            scrollAdjustHandler={state.scrollAdjustHandler}
            scrollEventThrottle={0}
            snapToIndices={undefined}
            stickyHeaderIndices={undefined}
            style={{}}
        />
    );
}

describe("ListComponent renderScrollComponent", () => {
    it("updates iOS native MVCP when restoration is toggled", async () => {
        const { Platform } = await import("../../src/platform/Platform");
        const { ListComponent } = await import("../../src/components/ListComponent?native-mvcp-mode-transition");
        const originalPlatform = Platform.OS;
        let renderer!: TestRenderer.ReactTestRenderer;

        try {
            Platform.OS = "ios";
            for (const enabled of [true, false, true]) {
                const tree = (
                    <StateProvider>
                        <ListComponentHarness
                            events={[]}
                            ListComponent={ListComponent}
                            label="native"
                            maintainVisibleContentPosition={{ data: enabled, size: enabled }}
                        />
                    </StateProvider>
                );
                act(() => {
                    if (renderer) renderer.update(tree);
                    else renderer = TestRenderer.create(tree);
                });
                expect(renderer.root.findAllByType(View)[0]?.props.maintainVisibleContentPosition).toEqual(
                    enabled ? { minIndexForVisible: 0 } : undefined,
                );
            }
        } finally {
            Platform.OS = originalPlatform;
            act(() => renderer?.unmount());
        }
    });

    it.each(["ios", "android"] as const)("gates %s native MVCP on the restoration configuration", async (platform) => {
        const { Platform } = await import("../../src/platform/Platform");
        const { ListComponent } = await import("../../src/components/ListComponent?native-mvcp-gate");
        const originalPlatform = Platform.OS;
        let renderer!: TestRenderer.ReactTestRenderer;

        try {
            Platform.OS = platform;
            for (const [config, expected] of [
                [{ data: false, size: false }, undefined],
                [{ data: false, size: true }, { minIndexForVisible: 0 }],
            ] as const) {
                const tree = (
                    <StateProvider>
                        <ListComponentHarness
                            events={[]}
                            ListComponent={ListComponent}
                            label="native"
                            maintainVisibleContentPosition={config}
                        />
                    </StateProvider>
                );
                act(() => {
                    if (renderer) renderer.update(tree);
                    else renderer = TestRenderer.create(tree);
                });
                expect(renderer.root.findAllByType(View)[0]?.props.maintainVisibleContentPosition).toEqual(expected);
            }
        } finally {
            Platform.OS = originalPlatform;
            act(() => renderer?.unmount());
        }
    });

    it("materializes anchored end space only when the list owns it", async () => {
        const { ListComponent } = await import("../../src/components/ListComponent?custom-scroll-anchored-end-space");
        const events: string[] = [];
        let ctx!: StateContext;
        let renderer!: TestRenderer.ReactTestRenderer;

        try {
            act(() => {
                renderer = TestRenderer.create(
                    <StateProvider>
                        <ListComponentHarness
                            anchoredEndSpaceSize={80}
                            contentContainerStyle={{ paddingBottom: 12 }}
                            events={events}
                            ListComponent={ListComponent}
                            label="custom"
                            onContext={(value) => {
                                ctx = value;
                            }}
                        />
                    </StateProvider>,
                );
            });

            expect(getContentContainerStyle(renderer).paddingBottom).toBe(92);

            act(() => set$(ctx, "anchoredEndSpaceSize", 40));

            expect(getContentContainerStyle(renderer).paddingBottom).toBe(52);

            ctx.state.props.anchoredEndSpaceOwner = "scroll";
            act(() => set$(ctx, "anchoredEndSpaceSize", 80));
            expect(getContentContainerStyle(renderer).paddingBottom).toBe(12);
        } finally {
            act(() => {
                renderer?.unmount();
            });
        }
    });

    it("materializes horizontal anchored end space on the logical end side", async () => {
        const { ListComponent } = await import("../../src/components/ListComponent?custom-scroll-logical-end-space");
        const events: string[] = [];
        let renderer!: TestRenderer.ReactTestRenderer;
        const renderHarness = (rtl: boolean) => (
            <StateProvider>
                <ListComponentHarness
                    anchoredEndSpaceSize={40}
                    contentContainerStyle={{ paddingLeft: 7, paddingRight: 12 }}
                    events={events}
                    horizontal
                    ListComponent={ListComponent}
                    label="horizontal"
                    rtl={rtl}
                />
            </StateProvider>
        );

        try {
            act(() => {
                renderer = TestRenderer.create(renderHarness(false));
            });

            expect(getContentContainerStyle(renderer).paddingLeft).toBe(7);
            expect(getContentContainerStyle(renderer).paddingRight).toBe(52);

            act(() => {
                renderer.update(renderHarness(true));
            });

            expect(getContentContainerStyle(renderer).paddingLeft).toBe(47);
            expect(getContentContainerStyle(renderer).paddingRight).toBe(12);
        } finally {
            act(() => {
                renderer?.unmount();
            });
        }
    });

    it("uses border-box sizing for web content containers", async () => {
        const { Platform } = await import("react-native");
        const previousPlatform = Platform.OS;
        const { ListComponent } = await import("../../src/components/ListComponent?custom-scroll-web-end-space");
        const events: string[] = [];
        let renderer!: TestRenderer.ReactTestRenderer;

        try {
            Platform.OS = "web" as any;
            act(() => {
                renderer = TestRenderer.create(
                    <StateProvider>
                        <ListComponentHarness
                            contentContainerStyle={{ boxSizing: "content-box", paddingBottom: 12 }}
                            events={events}
                            ListComponent={ListComponent}
                            label="web"
                        />
                    </StateProvider>,
                );
            });

            expect(getContentContainerStyle(renderer)).toMatchObject({
                boxSizing: "border-box",
                paddingBottom: 12,
            });
        } finally {
            Platform.OS = previousPlatform;
            act(() => {
                renderer?.unmount();
            });
        }
    });

    it.each([
        { axis: "vertical", padding: "paddingBottom", size: "height" },
        { axis: "horizontal", padding: "paddingRight", size: "width" },
    ])("renders $axis anchored end space as an element on web", async ({ axis, padding, size }) => {
        const { Platform } = await import("react-native");
        const previousPlatform = Platform.OS;
        const { ListComponent } = await import(`../../src/components/ListComponent?web-anchored-end-space-${axis}`);
        const events: string[] = [];
        let ctx!: StateContext;
        let renderer!: TestRenderer.ReactTestRenderer;
        const getSpacerStyles = () =>
            renderer.root
                .findAllByType(View)
                .map((view) => view.props.style)
                .filter((style) => style?.flexShrink === 0 && style[size] !== undefined);

        try {
            Platform.OS = "web" as any;
            act(() => {
                renderer = TestRenderer.create(
                    <StateProvider>
                        <ListComponentHarness
                            anchoredEndSpaceSize={80}
                            contentContainerStyle={{ [padding]: 12 }}
                            events={events}
                            horizontal={axis === "horizontal"}
                            ListComponent={ListComponent}
                            label="web"
                            onContext={(value) => {
                                ctx = value;
                            }}
                        />
                    </StateProvider>,
                );
            });

            expect(getContentContainerStyle(renderer)[padding]).toBe(12);
            expect(getSpacerStyles()).toEqual([{ flexShrink: 0, [size]: 80 }]);

            act(() => set$(ctx, "anchoredEndSpaceSize", 0));
            expect(getSpacerStyles()).toEqual([]);

            ctx.state.props.anchoredEndSpaceOwner = "scroll";
            act(() => set$(ctx, "anchoredEndSpaceSize", 80));
            expect(getSpacerStyles()).toEqual([]);
        } finally {
            Platform.OS = previousPlatform;
            act(() => {
                renderer?.unmount();
            });
        }
    });

    it("forwards the internal drag boundaries to native scroll components", async () => {
        const { Platform } = await import("../../src/platform/Platform");
        const { ListComponent } = await import("../../src/components/ListComponent?native-edge-drag-boundary");
        const events: string[] = [];
        let receivedScrollProps: Record<string, unknown> | undefined;
        let renderer!: TestRenderer.ReactTestRenderer;
        const originalPlatform = Platform.OS;

        try {
            Platform.OS = "ios";
            act(() => {
                renderer = TestRenderer.create(
                    <StateProvider>
                        <ListComponentHarness
                            events={events}
                            ListComponent={ListComponent}
                            label="native"
                            onInternalScrollBeginDrag={() => events.push("drag")}
                            onInternalScrollEndDrag={() => events.push("drag-end")}
                            onRenderScrollComponent={() => {}}
                        />
                    </StateProvider>,
                );
            });

            const renderedView = renderer.root.findAllByType(View)[0];
            receivedScrollProps = renderedView?.props;
            act(() => {
                (receivedScrollProps?.onScrollBeginDrag as ((event: unknown) => void) | undefined)?.({
                    nativeEvent: {},
                });
                (receivedScrollProps?.onScrollEndDrag as ((event: unknown) => void) | undefined)?.({
                    nativeEvent: {},
                });
            });

            expect(typeof receivedScrollProps?.onScrollBeginDrag).toBe("function");
            expect(typeof receivedScrollProps?.onScrollEndDrag).toBe("function");
            expect(events).toContain("drag");
            expect(events).toContain("drag-end");
        } finally {
            Platform.OS = originalPlatform;
            act(() => {
                renderer?.unmount();
            });
        }
    });

    it("keeps the scroll subtree mounted when the render callback identity changes", async () => {
        const { ListComponent } = await import("../../src/components/ListComponent?render-scroll-component");
        const events: string[] = [];
        let renderer!: TestRenderer.ReactTestRenderer;

        act(() => {
            renderer = TestRenderer.create(
                <StateProvider>
                    <ListComponentHarness events={events} ListComponent={ListComponent} label="first" />
                </StateProvider>,
            );
        });

        expect(collectTextFromTree(renderer.toJSON())).toContain("first");
        expect(events).toEqual(["mount:header"]);

        act(() => {
            renderer.update(
                <StateProvider>
                    <ListComponentHarness events={events} ListComponent={ListComponent} label="second" />
                </StateProvider>,
            );
        });

        expect(collectTextFromTree(renderer.toJSON())).toContain("second");
        expect(events).toEqual(["mount:header"]);

        act(() => {
            renderer.unmount();
        });
    });

    it("does not rerender the custom scroll wrapper when alignItemsAtEnd padding changes", async () => {
        const { ListComponent } = await import("../../src/components/ListComponent?align-items-at-end-spacer");
        const events: string[] = [];
        let renderScrollComponentCount = 0;
        let ctx!: StateContext;
        let renderer!: TestRenderer.ReactTestRenderer;

        act(() => {
            renderer = TestRenderer.create(
                <StateProvider>
                    <ListComponentHarness
                        alignItemsAtEndPaddingEnabled
                        events={events}
                        ListComponent={ListComponent}
                        label="first"
                        onContext={(nextCtx) => {
                            ctx = nextCtx;
                        }}
                        onRenderScrollComponent={() => {
                            renderScrollComponentCount++;
                        }}
                    />
                </StateProvider>,
            );
        });

        expect(renderScrollComponentCount).toBe(1);

        act(() => {
            set$(ctx, Signal.alignItemsAtEndPadding, 200);
        });

        expect(renderScrollComponentCount).toBe(1);
        expect(collectTextFromTree(renderer.toJSON())).toContain("first");

        act(() => {
            renderer.unmount();
        });
    });

    it("updates footer metrics before bootstrap footer layout and maintains scroll after it", async () => {
        const layoutViews: Array<{
            children: React.ReactNode;
            onLayoutChange: (
                rect: { height: number; width: number; x: number; y: number },
                fromLayoutEffect: boolean,
            ) => void;
        }> = [];
        mock.module("@/platform/LayoutView", () => ({
            LayoutView: (props: (typeof layoutViews)[number]) => {
                layoutViews.push(props);
                return <View>{props.children}</View>;
            },
        }));

        const { ListComponent } = await import("../../src/components/ListComponent?footer-layout-order");
        const events: string[] = [];
        let ctx!: StateContext;
        let renderer!: TestRenderer.ReactTestRenderer;
        const doMaintainScrollAtEndSpy = spyOn(doMaintainScrollAtEndModule, "doMaintainScrollAtEnd").mockImplementation(
            () => {
                events.push("maintain");
                return true;
            },
        );

        try {
            act(() => {
                renderer = TestRenderer.create(
                    <StateProvider>
                        <ListComponentHarness
                            events={events}
                            ListComponent={ListComponent}
                            ListFooterComponent={<Text>Footer</Text>}
                            label="first"
                            maintainScrollAtEnd
                            onContext={(nextCtx) => {
                                ctx = nextCtx;
                            }}
                            onLayoutFooter={() => {
                                events.push(`bootstrap:${ctx.values.get("footerSize")}`);
                            }}
                        />
                    </StateProvider>,
                );
            });

            const footerLayout = layoutViews.at(-1);
            expect(footerLayout).toBeDefined();

            act(() => {
                footerLayout?.onLayoutChange({ height: 40, width: 320, x: 0, y: 0 }, false);
            });

            expect(events).toEqual(["mount:header", "bootstrap:40", "maintain"]);
            expect(doMaintainScrollAtEndSpy).toHaveBeenCalledWith(ctx);
        } finally {
            doMaintainScrollAtEndSpy.mockRestore();
            act(() => {
                renderer?.unmount();
            });
        }
    });
});
