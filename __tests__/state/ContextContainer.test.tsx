import { beforeEach, describe, expect, it, mock } from "bun:test";
import "../setup";

import { memo, type ReactNode, useEffect, useMemo } from "react";
import { Text } from "react-native";

import { clearViewabilityAmount, hasViewabilityConsumers, publishViewabilityToken } from "../../src/core/viewability";
import {
    ContextContainer,
    type ContextContainerType,
    useAdaptiveRender,
    useAdaptiveRenderChange,
    useIsLastItem,
    useListScrollSize,
    useRecyclingEffect,
    useRecyclingState,
    useSyncLayout,
    useViewability,
    useViewabilityAmount,
} from "../../src/state/ContextContainer";
import {
    ContextState,
    StateProvider,
    set$,
    useArr$,
    useListState,
    useSelector$,
    useStateContext,
} from "../../src/state/state";
import type { ViewAmountToken, ViewabilityConfigCallbackPairs, ViewToken } from "../../src/types.base";
import { clearWarnDevOnceForTests } from "../../src/utils/helpers";
import { act, render } from "../helpers/testingLibrary";

type ContainerSignals = {
    containerId: number;
    index: number;
    itemKey: string;
    triggerLayout: () => void;
    value: any;
};

const noopTriggerLayout = () => {};

function createContainerSignals(overrides?: Partial<ContainerSignals>): ContainerSignals {
    return {
        containerId: 0,
        index: 0,
        itemKey: "item-0",
        triggerLayout: noopTriggerLayout,
        value: { id: 0, text: "Item 0" },
        ...overrides,
    };
}

function SignalBackedContainerProvider({ children, signals }: { children: ReactNode; signals: ContainerSignals }) {
    const ctx = useStateContext();
    const { containerId, index, itemKey, value } = signals;
    const providerValue = useMemo<ContextContainerType>(
        () => ({
            containerId,
            triggerLayout: signals.triggerLayout,
        }),
        [containerId, signals.triggerLayout],
    );

    ctx.values.set(`containerItemKey${containerId}`, itemKey);
    ctx.values.set(`containerItemIndex${containerId}`, index);
    ctx.values.set(`containerItemData${containerId}`, value);

    return <ContextContainer.Provider value={providerValue}>{children}</ContextContainer.Provider>;
}

function withContainer(row: ReactNode, signals: ContainerSignals) {
    return (
        <StateProvider>
            <SignalBackedContainerProvider signals={signals}>{row}</SignalBackedContainerProvider>
        </StateProvider>
    );
}

function ViewabilityStateProvider({
    children,
    pairs,
}: {
    children: ReactNode;
    pairs: ViewabilityConfigCallbackPairs<any> | undefined;
}) {
    const ctx = useStateContext();
    ctx.state ??= { viewabilityConfigCallbackPairs: undefined } as any;
    useEffect(() => {
        ctx.state.viewabilityConfigCallbackPairs = pairs;
    }, [ctx, pairs]);
    return children;
}

async function flushAsync() {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

async function renderViewabilityHook(useTestHook: () => void, pairs: ViewabilityConfigCallbackPairs<any> | undefined) {
    const consoleWarnSpy = mock(() => {});
    const originalWarn = console.warn;
    console.warn = consoleWarnSpy as typeof console.warn;
    const signals = createContainerSignals();

    const TestComponent = () => {
        useTestHook();
        return <Text>Test</Text>;
    };

    try {
        const { unmount } = render(
            <StateProvider>
                <ViewabilityStateProvider pairs={pairs}>
                    <SignalBackedContainerProvider signals={signals}>
                        <TestComponent />
                    </SignalBackedContainerProvider>
                </ViewabilityStateProvider>
            </StateProvider>,
        );
        await flushAsync();
        unmount();
    } finally {
        console.warn = originalWarn;
    }

    return consoleWarnSpy;
}

describe("ContextContainer hooks", () => {
    beforeEach(() => {
        clearWarnDevOnceForTests();
    });

    describe("useArr$", () => {
        it("keeps NaN snapshots stable and preserves previously returned values", async () => {
            let ctx: ReturnType<typeof useStateContext>;
            const snapshots: unknown[][] = [];
            const Probe = () => {
                ctx = useStateContext();
                const values = useArr$(["containerItemKey0", "extraData", "containerItemIndex0"]);
                snapshots.push(values);
                if (snapshots.length > 5) throw new Error("Repeated renders for unchanged values");
                return null;
            };
            const screen = render(
                <StateProvider>
                    <Probe />
                </StateProvider>,
            );
            await flushAsync();
            act(() => set$(ctx, "extraData", Number.NaN));
            await flushAsync();
            const first = snapshots.at(-1);
            screen.rerender(
                <StateProvider>
                    <Probe />
                </StateProvider>,
            );
            expect(snapshots.at(-1)).toBe(first);
            act(() => set$(ctx, "containerItemIndex0", 3));
            await flushAsync();

            expect(first).toEqual([undefined, Number.NaN, undefined]);
            expect(snapshots.at(-1)).toEqual([undefined, Number.NaN, 3]);
        });

        it("should keep inline signal arrays stable when signal names do not change", async () => {
            let capturedCtx: ReturnType<typeof useStateContext> | undefined;
            let renders = 0;

            const TestComponent = ({ label }: { label: string }) => {
                const ctx = useStateContext();
                const [mode] = useArr$(["adaptiveRender"]);
                capturedCtx = ctx;
                renders++;
                return <Text>{`${label}:${mode}`}</Text>;
            };

            const screen = render(
                <StateProvider>
                    <TestComponent label="first" />
                </StateProvider>,
            );
            await flushAsync();

            const listeners = capturedCtx!.listeners.get("adaptiveRender");
            const listener = listeners ? [...listeners][0] : undefined;
            expect(listener).toBeDefined();

            screen.rerender(
                <StateProvider>
                    <TestComponent label="second" />
                </StateProvider>,
            );
            await flushAsync();

            expect(renders).toBe(2);
            expect(capturedCtx!.listeners.get("adaptiveRender")?.size).toBe(1);
            expect([...(capturedCtx!.listeners.get("adaptiveRender") ?? [])][0]).toBe(listener);
        });

        it("should resubscribe inline signal arrays when signal names change", async () => {
            let capturedCtx: ReturnType<typeof useStateContext> | undefined;

            const TestComponent = ({ id }: { id: number }) => {
                const ctx = useStateContext();
                const [itemKey] = useArr$([`containerItemKey${id}`]);
                capturedCtx = ctx;
                return <Text>{itemKey}</Text>;
            };

            const screen = render(
                <StateProvider>
                    <TestComponent id={0} />
                </StateProvider>,
            );
            await flushAsync();

            expect(capturedCtx!.listeners.get("containerItemKey0")?.size).toBe(1);

            screen.rerender(
                <StateProvider>
                    <TestComponent id={1} />
                </StateProvider>,
            );
            await flushAsync();

            expect(capturedCtx!.listeners.get("containerItemKey0")?.size).toBe(0);
            expect(capturedCtx!.listeners.get("containerItemKey1")?.size).toBe(1);
        });

        it("keeps live subscriptions when the render alias changes", async () => {
            let alias!: NonNullable<React.ContextType<typeof ContextState>>;

            function Reader() {
                const [size] = useArr$(["totalSize"]);
                const selected = useSelector$("headerSize", (value) => value);
                return <Text>{`${size}:${selected}`}</Text>;
            }

            function List({ prepared }: { prepared?: boolean }) {
                const { context } = useListState();
                const { live } = context;
                alias = prepared
                    ? {
                          live,
                          render: { ...live, values: new Map([...live.values, ["totalSize", 5], ["headerSize", 9]]) },
                      }
                    : context;
                return (
                    <ContextState.Provider value={alias}>
                        <Reader />
                    </ContextState.Provider>
                );
            }

            const screen = render(<List />);
            await flushAsync();
            const sizeListeners = alias.live.listeners.get("totalSize")!;
            const headerListeners = alias.live.listeners.get("headerSize")!;
            const [sizeListener] = sizeListeners;
            const [headerListener] = headerListeners;
            expect(sizeListener).toBeDefined();
            expect(headerListener).toBeDefined();

            screen.rerender(<List prepared />);
            await flushAsync();
            expect(screen.toJSON().children).toEqual(["5:9"]);
            expect([...sizeListeners]).toEqual([sizeListener]);
            expect([...headerListeners]).toEqual([headerListener]);

            const store = alias.live;
            alias.render = store;
            act(() => {
                set$(store, "totalSize", 10);
                set$(store, "headerSize", 20);
            });
            expect(screen.toJSON().children).toEqual(["10:20"]);
        });
    });

    describe("useAdaptiveRender", () => {
        it("should re-render when the adaptive render changes", async () => {
            let capturedCtx: ReturnType<typeof useStateContext> | undefined;
            let renders = 0;
            const modes: string[] = [];

            const TestComponent = () => {
                const ctx = useStateContext();
                const mode = useAdaptiveRender();
                capturedCtx = ctx;
                renders++;
                modes.push(mode);
                return <Text>{mode}</Text>;
            };

            render(
                <StateProvider>
                    <TestComponent />
                </StateProvider>,
            );

            await act(async () => {
                set$(capturedCtx!, "adaptiveRender", "light");
            });

            expect(renders).toBe(2);
            expect(modes).toEqual(["normal", "light"]);
        });
    });

    describe("useAdaptiveRenderChange", () => {
        it("should call onChange without forcing a component re-render", async () => {
            let capturedCtx: ReturnType<typeof useStateContext> | undefined;
            let renders = 0;
            const modes: string[] = [];

            const TestComponent = () => {
                const ctx = useStateContext();
                capturedCtx = ctx;
                renders++;
                useAdaptiveRenderChange((mode) => modes.push(mode));
                return <Text>Test</Text>;
            };

            render(
                <StateProvider>
                    <TestComponent />
                </StateProvider>,
            );

            await flushAsync();
            await act(async () => {
                set$(capturedCtx!, "adaptiveRender", "light");
            });

            expect(renders).toBe(1);
            expect(modes).toEqual(["light"]);
        });
    });

    describe("useViewability", () => {
        it("should warn when viewability is not configured", async () => {
            const consoleWarnSpy = await renderViewabilityHook(() => {
                useViewability(() => {});
                useViewabilityAmount(() => {});
            }, undefined);

            expect(consoleWarnSpy).toHaveBeenCalledTimes(2);
            expect(consoleWarnSpy).toHaveBeenCalledWith(
                "[legend-list] useViewability requires viewability to be configured on the owning LegendList. Add viewabilityConfig with a visibility threshold.",
            );
            expect(consoleWarnSpy).toHaveBeenCalledWith(
                "[legend-list] useViewabilityAmount requires viewability to be configured on the owning LegendList. Add viewabilityConfig with a visibility threshold.",
            );
        });

        it("should warn when the configId does not match", async () => {
            const consoleWarnSpy = await renderViewabilityHook(
                () => useViewability(() => {}, "row"),
                [
                    {
                        viewabilityConfig: { id: "other", itemVisiblePercentThreshold: 50 },
                    },
                ],
            );

            expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
            expect(consoleWarnSpy).toHaveBeenCalledWith(
                '[legend-list] useViewability for configId "row" requires a matching viewabilityConfig.id on the owning LegendList. Add an id to viewabilityConfig and pass the same id to useViewability.',
            );
        });

        it("should not warn when the configId matches", async () => {
            const consoleWarnSpy = await renderViewabilityHook(() => {
                useViewability(() => {}, "row");
                useViewabilityAmount(() => {});
            }, [
                {
                    viewabilityConfig: { id: "row", itemVisiblePercentThreshold: 50 },
                },
            ]);

            expect(consoleWarnSpy).not.toHaveBeenCalled();
        });

        it("keeps both row subscriptions live until each child unmounts", async () => {
            const signals = createContainerSignals();
            let ctx!: ReturnType<typeof useStateContext>;
            const events: string[] = [];
            function Observer({ name }: { name: string }) {
                ctx = useStateContext();
                useViewability(() => events.push(name));
                useViewabilityAmount(() => events.push(`${name}-amount`));
                return null;
            }
            const row = (second: boolean) =>
                withContainer(
                    <>
                        <Observer name="first" />
                        {second && <Observer name="second" />}
                    </>,
                    signals,
                );
            const screen = render(row(true));
            await flushAsync();
            const token = { containerId: 0, index: 0, isViewable: true, item: signals.value, key: signals.itemKey };
            const publish = () => {
                publishViewabilityToken(ctx, "", token);
                clearViewabilityAmount(ctx, {
                    ...token,
                    percentOfScroller: 20,
                    percentVisible: 100,
                    scrollSize: 200,
                    size: 40,
                    sizeVisible: 40,
                });
            };
            publish();
            screen.rerender(row(false));
            await flushAsync();
            publish();
            screen.unmount();
            publish();
            expect(events).toEqual(["first", "second", "first-amount", "second-amount", "first", "first-amount"]);
            expect(hasViewabilityConsumers(ctx)).toBe(false);
        });

        it("keeps numeric config ids distinct across containers", async () => {
            let ctx!: ReturnType<typeof useStateContext>;
            const events: string[] = [];
            function Row({ id }: { id: string }) {
                ctx = useStateContext();
                useViewability((token) => events.push(`${id}-${token.key}`), id);
                return null;
            }
            const screen = render(
                <StateProvider>
                    <SignalBackedContainerProvider signals={createContainerSignals({ containerId: 1, itemKey: "a" })}>
                        <Row id="23" />
                    </SignalBackedContainerProvider>
                    <SignalBackedContainerProvider signals={createContainerSignals({ containerId: 12, itemKey: "b" })}>
                        <Row id="3" />
                    </SignalBackedContainerProvider>
                </StateProvider>,
            );
            await flushAsync();
            publishViewabilityToken(ctx, "23", { containerId: 1, index: 0, isViewable: true, item: "a", key: "a" });
            publishViewabilityToken(ctx, "3", { containerId: 12, index: 1, isViewable: true, item: "b", key: "b" });
            screen.unmount();
            expect(events).toEqual(["23-a", "3-b"]);
        });

        it("never replays a previous occupant's item or amount on mount", async () => {
            const signals = createContainerSignals();
            const onVisible = mock(() => {});
            function Observer() {
                const ctx = useStateContext();
                const previous = {
                    containerId: signals.containerId,
                    index: 1,
                    isViewable: true,
                    item: "old",
                    key: "old",
                };
                ctx.mapViewabilityConfigStates.set("", {
                    byContainer: [previous],
                    end: 1,
                    endBuffered: 1,
                    start: 1,
                    startBuffered: 1,
                    viewableItems: [previous],
                });
                ctx.mapViewabilityAmountValues.set(signals.containerId, {
                    ...previous,
                    percentOfScroller: 20,
                    percentVisible: 100,
                    scrollSize: 200,
                    size: 40,
                    sizeVisible: 40,
                });
                useViewability(onVisible);
                useViewabilityAmount(onVisible);
                return null;
            }
            const screen = render(withContainer(<Observer />, signals));
            await flushAsync();
            screen.unmount();
            expect(onVisible).not.toHaveBeenCalled();
        });

        it("should request a calculation when the first viewability consumer mounts", async () => {
            const contextValue = createContainerSignals();
            let calculations = 0;

            const TestComponent = () => {
                const ctx = useStateContext();
                ctx.state = {
                    scrollForNextCalculateItemsInView: { bottom: 100, top: 0 },
                    triggerCalculateItemsInView: () => calculations++,
                    viewabilityConfigCallbackPairs: [],
                } as any;
                useViewability(() => {});
                return <Text>Test</Text>;
            };

            render(
                <StateProvider>
                    <ContextContainer.Provider value={contextValue}>
                        <TestComponent />
                    </ContextContainer.Provider>
                </StateProvider>,
            );
            await flushAsync();

            expect(calculations).toBe(1);
        });

        it("should register callback when used inside context", async () => {
            const callback = (token: ViewToken) => {
                expect(token).toBeDefined();
            };

            const signals = createContainerSignals();
            let capturedCtx: any;

            const TestComponent = () => {
                const ctx = useStateContext();
                capturedCtx = ctx;
                useViewability(callback);
                return <Text>Test</Text>;
            };

            const { unmount } = render(withContainer(<TestComponent />, signals));

            await flushAsync();

            // Verify callback was registered
            const key = `${signals.containerId}:`;
            expect(capturedCtx.mapViewabilityCallbacks.has(key)).toBe(true);
            expect(capturedCtx.mapViewabilityCallbacks.get(key)?.size).toBe(1);

            unmount();
        });

        it("should fail gracefully when used outside context", () => {
            const callback = () => {
                throw new Error("Should not be called");
            };

            const TestComponent = () => {
                useViewability(callback);
                return <Text>Test</Text>;
            };

            // Should not throw
            expect(() => {
                const { unmount } = render(
                    <StateProvider>
                        <TestComponent />
                    </StateProvider>,
                );
                unmount();
            }).not.toThrow();
        });

        it("should handle configId parameter", async () => {
            const callback = () => {};
            const configId = "custom-config";
            const signals = createContainerSignals();
            let capturedCtx: any;

            const TestComponent = () => {
                const ctx = useStateContext();
                capturedCtx = ctx;
                useViewability(callback, configId);
                return <Text>Test</Text>;
            };

            const { unmount } = render(withContainer(<TestComponent />, signals));

            await flushAsync();

            const key = `${signals.containerId}:${configId}`;
            expect(capturedCtx.mapViewabilityCallbacks.has(key)).toBe(true);

            unmount();
        });

        it("should call callback with initial value if available", async () => {
            const signals = createContainerSignals();
            const mockToken: ViewToken = {
                containerId: signals.containerId,
                index: 0,
                isViewable: true,
                item: { id: 0, text: "Item 0" },
                key: "item-0",
            };
            let callbackCalled = false;
            let receivedToken: ViewToken | undefined;

            const callback = (token: ViewToken) => {
                callbackCalled = true;
                receivedToken = token;
            };

            let _capturedCtx: any;

            const TestComponent = () => {
                const ctx = useStateContext();
                _capturedCtx = ctx;
                // Set initial value before hook runs
                ctx.mapViewabilityConfigStates.set("", {
                    byContainer: [mockToken],
                    end: 0,
                    endBuffered: 0,
                    start: 0,
                    startBuffered: 0,
                    viewableItems: [mockToken],
                });
                useViewability(callback);
                return <Text>Test</Text>;
            };

            const { unmount } = render(withContainer(<TestComponent />, signals));

            await flushAsync();

            // Callback should be called with initial value
            expect(callbackCalled).toBe(true);
            expect(receivedToken).toEqual(mockToken);

            unmount();
        });
    });

    describe("useViewabilityAmount", () => {
        it("should register callback when used inside context", async () => {
            const callback = (token: ViewAmountToken) => {
                expect(token).toBeDefined();
            };

            const signals = createContainerSignals();
            let capturedCtx: any;

            const TestComponent = () => {
                const ctx = useStateContext();
                capturedCtx = ctx;
                useViewabilityAmount(callback);
                return <Text>Test</Text>;
            };

            const { unmount } = render(withContainer(<TestComponent />, signals));

            await flushAsync();

            // Verify callback was registered
            expect(capturedCtx.mapViewabilityAmountCallbacks.has(signals.containerId)).toBe(true);
            expect(capturedCtx.mapViewabilityAmountCallbacks.get(signals.containerId)?.size).toBe(1);

            unmount();
        });

        it("should fail gracefully when used outside context", () => {
            const callback = () => {
                throw new Error("Should not be called");
            };

            const TestComponent = () => {
                useViewabilityAmount(callback);
                return <Text>Test</Text>;
            };

            // Should not throw
            expect(() => {
                const { unmount } = render(
                    <StateProvider>
                        <TestComponent />
                    </StateProvider>,
                );
                unmount();
            }).not.toThrow();
        });

        it("should call callback with initial value if available", async () => {
            const signals = createContainerSignals();
            const mockToken: ViewAmountToken = {
                containerId: 0,
                index: 0,
                isViewable: true,
                item: { id: 0, text: "Item 0" },
                key: "item-0",
                percentOfScroller: 50,
                percentVisible: 100,
                scrollSize: 1000,
                size: 100,
                sizeVisible: 100,
            };
            let callbackCalled = false;
            let receivedToken: ViewAmountToken | undefined;

            const callback = (token: ViewAmountToken) => {
                callbackCalled = true;
                receivedToken = token;
            };

            let _capturedCtx: any;

            const TestComponent = () => {
                const ctx = useStateContext();
                _capturedCtx = ctx;
                // Set initial value before hook runs
                ctx.mapViewabilityAmountValues.set(signals.containerId, mockToken);
                useViewabilityAmount(callback);
                return <Text>Test</Text>;
            };

            const { unmount } = render(withContainer(<TestComponent />, signals));

            await flushAsync();

            // Callback should be called with initial value
            expect(callbackCalled).toBe(true);
            expect(receivedToken).toEqual(mockToken);

            unmount();
        });
    });

    describe("useRecyclingEffect", () => {
        it("runs and cleans up inline effects only on reassignment, with the latest committed item", async () => {
            const events: string[] = [];
            const Row = () => {
                useRecyclingEffect(({ prevItem, prevIndex, item, index }) => {
                    events.push(`${prevItem}@${prevIndex} -> ${item}@${index}`);
                    return () => {
                        events.push(`cleanup ${item}`);
                    };
                });
                return null;
            };
            const row = (itemKey: string, index: number, value: string) =>
                withContainer(<Row />, createContainerSignals({ index, itemKey, value }));
            const screen = render(row("a", 0, "A"));
            screen.rerender(row("a", 0, "A"));
            screen.rerender(row("a", 4, "A2"));
            await flushAsync();
            expect(events).toEqual([]);
            screen.rerender(row("b", 1, "B"));
            screen.rerender(row("b", 2, "B2"));
            await flushAsync();
            expect(events).toEqual(["A2@4 -> B@1"]);
            screen.rerender(row("c", 3, "C"));
            screen.unmount();
            await flushAsync();
            expect(events).toEqual(["A2@4 -> B@1", "cleanup B", "B2@2 -> C@3", "cleanup C"]);
        });

        it("should work when used inside context", async () => {
            const effectCalls: any[] = [];

            const effect = (info: any) => {
                effectCalls.push(info);
            };

            const signals = createContainerSignals({
                index: 0,
                itemKey: "item-0",
                value: { id: 0, text: "Item 0" },
            });

            const TestComponent = () => {
                useRecyclingEffect(effect);
                return <Text>Test</Text>;
            };

            const { unmount } = render(withContainer(<TestComponent />, signals));

            await flushAsync();

            // First render - no effect should run (no previous value)
            expect(effectCalls).toHaveLength(0);

            unmount();
        });

        it("should run from container signal changes without changing context value", async () => {
            const signals = createContainerSignals();
            const effectCalls: any[] = [];
            let capturedCtx: ReturnType<typeof useStateContext> | undefined;
            let syncLayoutRenders = 0;

            const SyncLayoutConsumer = memo(() => {
                syncLayoutRenders++;
                useSyncLayout();
                return <Text>Sync layout</Text>;
            });

            const TestComponent = () => {
                const ctx = useStateContext();
                capturedCtx = ctx;
                useRecyclingEffect((info) => {
                    effectCalls.push(info);
                });
                return <Text>Test</Text>;
            };

            const StableProvider = () => {
                const ctx = useStateContext();
                const providerValue = useMemo<ContextContainerType>(
                    () => ({
                        containerId: signals.containerId,
                        triggerLayout: signals.triggerLayout,
                    }),
                    [],
                );

                ctx.values.set(`containerItemKey${signals.containerId}`, signals.itemKey);
                ctx.values.set(`containerItemIndex${signals.containerId}`, signals.index);
                ctx.values.set(`containerItemData${signals.containerId}`, signals.value);

                return (
                    <ContextContainer.Provider value={providerValue}>
                        <SyncLayoutConsumer />
                        <TestComponent />
                    </ContextContainer.Provider>
                );
            };

            const { unmount } = render(
                <StateProvider>
                    <StableProvider />
                </StateProvider>,
            );

            await flushAsync();

            expect(effectCalls).toEqual([]);
            expect(syncLayoutRenders).toBe(1);

            await act(async () => {
                set$(capturedCtx!, `containerItemKey${signals.containerId}`, "item-1");
                set$(capturedCtx!, `containerItemIndex${signals.containerId}`, 1);
                set$(capturedCtx!, `containerItemData${signals.containerId}`, { id: 1, text: "Item 1" });
            });
            await flushAsync();

            expect(effectCalls).toEqual([
                {
                    index: 1,
                    item: { id: 1, text: "Item 1" },
                    prevIndex: 0,
                    prevItem: { id: 0, text: "Item 0" },
                },
            ]);
            expect(syncLayoutRenders).toBe(1);

            unmount();
        });

        it("should fail gracefully when used outside context", () => {
            const effect = () => {
                throw new Error("Should not be called");
            };

            const TestComponent = () => {
                useRecyclingEffect(effect);
                return <Text>Test</Text>;
            };

            // Should not throw
            expect(() => {
                const { unmount } = render(
                    <StateProvider>
                        <TestComponent />
                    </StateProvider>,
                );
                unmount();
            }).not.toThrow();
        });
    });

    describe("useRecyclingState", () => {
        it("should initialize state with value when used inside context", () => {
            const signals = createContainerSignals({
                index: 0,
                itemKey: "item-0",
                value: { id: 0, text: "Item 0" },
            });

            let capturedState: any;

            const TestComponent = () => {
                const [state] = useRecyclingState("initial");
                capturedState = state;
                return <Text>{String(state)}</Text>;
            };

            const { unmount } = render(withContainer(<TestComponent />, signals));

            expect(capturedState).toBe("initial");

            unmount();
        });

        it("should initialize state with function when used inside context", () => {
            const signals = createContainerSignals({
                index: 0,
                itemKey: "item-0",
                value: { id: 0, text: "Item 0" },
            });

            let capturedState: any;

            const TestComponent = () => {
                const [state] = useRecyclingState((info) => `computed-${info.index}`);
                capturedState = state;
                return <Text>{String(state)}</Text>;
            };

            const { unmount } = render(withContainer(<TestComponent />, signals));

            expect(capturedState).toBe("computed-0");

            unmount();
        });

        it("should update state when setState is called inside context", () => {
            const signals = createContainerSignals({
                index: 0,
                itemKey: "item-0",
                value: { id: 0, text: "Item 0" },
            });

            let capturedState: any;
            let setStateFn: any;
            let triggerLayoutCalled = false;

            signals.triggerLayout = () => {
                triggerLayoutCalled = true;
            };

            const TestComponent = () => {
                const [state, setState] = useRecyclingState("initial");
                capturedState = state;
                setStateFn = setState;
                return <Text>{String(state)}</Text>;
            };

            const { unmount } = render(withContainer(<TestComponent />, signals));

            expect(capturedState).toBe("initial");

            act(() => {
                setStateFn("updated");
            });

            // State should be updated
            expect(capturedState).toBe("updated");
            // triggerLayout should be called
            expect(triggerLayoutCalled).toBe(true);

            unmount();
        });

        it("never exposes the previous row to a render and skips retries on unedited rows", () => {
            const seen: number[] = [];
            const Row = () => {
                const [value] = useRecyclingState(({ item }) => item.id);
                seen.push(value);
                return null;
            };
            const renderRow = (id: number) =>
                withContainer(<Row />, createContainerSignals({ index: id, itemKey: String(id), value: { id } }));
            const screen = render(renderRow(1));
            screen.rerender(renderRow(2));
            screen.rerender(renderRow(1));
            expect(seen).toEqual([1, 2, 1]);
        });

        it("ignores late edits from a recycled row, even when its key returns", () => {
            let edit!: (value: number | ((previous: number) => number)) => void;
            let current = 0;
            const Row = () => {
                [current, edit] = useRecyclingState(10);
                return null;
            };
            const renderRow = (itemKey: string) => withContainer(<Row />, createContainerSignals({ itemKey }));
            const screen = render(renderRow("a"));
            const stale = edit;
            act(() => edit(11));
            screen.rerender(renderRow("b"));
            expect(current).toBe(10);
            act(() => {
                edit((value) => value + 1);
                edit((value) => value * 2);
                stale(99);
            });
            expect(current).toBe(22);
            screen.rerender(renderRow("a"));
            act(() => stale(99));
            expect(current).toBe(10);
        });

        it("should reset state when itemKey changes", () => {
            const signals1 = createContainerSignals({
                index: 0,
                itemKey: "item-0",
                value: { id: 0, text: "Item 0" },
            });

            let capturedState: any;
            let setStateFn: any;

            const TestComponent = () => {
                const [state, setState] = useRecyclingState("initial");
                capturedState = state;
                setStateFn = setState;
                return <Text>{String(state)}</Text>;
            };

            const { rerender, unmount } = render(withContainer(<TestComponent />, signals1));

            // Update state
            act(() => {
                setStateFn("updated");
            });
            expect(capturedState).toBe("updated");

            // Change itemKey
            const signals2 = createContainerSignals({
                index: 1,
                itemKey: "item-1",
                value: { id: 1, text: "Item 1" },
            });

            act(() => {
                rerender(withContainer(<TestComponent />, signals2));
            });

            // State should reset to initial value
            expect(capturedState).toBe("initial");

            unmount();
        });

        it("should reset state from container signals without changing context value", () => {
            const signals = createContainerSignals();
            let capturedCtx: ReturnType<typeof useStateContext> | undefined;
            let capturedState: any;
            let setStateFn: any;
            let recyclingRenders = 0;
            let syncLayoutRenders = 0;

            const SyncLayoutConsumer = memo(() => {
                syncLayoutRenders++;
                useSyncLayout();
                return <Text>Sync layout</Text>;
            });

            const RecyclingStateConsumer = () => {
                recyclingRenders++;
                const [state, setState] = useRecyclingState((info) => `computed-${info.index}-${info.item.id}`);
                capturedState = state;
                setStateFn = setState;
                return <Text>{String(state)}</Text>;
            };

            const StableProvider = () => {
                const ctx = useStateContext();
                capturedCtx = ctx;
                const providerValue = useMemo<ContextContainerType>(
                    () => ({
                        containerId: signals.containerId,
                        triggerLayout: signals.triggerLayout,
                    }),
                    [],
                );

                ctx.values.set(`containerItemKey${signals.containerId}`, signals.itemKey);
                ctx.values.set(`containerItemIndex${signals.containerId}`, signals.index);
                ctx.values.set(`containerItemData${signals.containerId}`, signals.value);

                return (
                    <ContextContainer.Provider value={providerValue}>
                        <SyncLayoutConsumer />
                        <RecyclingStateConsumer />
                    </ContextContainer.Provider>
                );
            };

            const { unmount } = render(
                <StateProvider>
                    <StableProvider />
                </StateProvider>,
            );

            expect(capturedState).toBe("computed-0-0");
            expect(recyclingRenders).toBe(1);
            expect(syncLayoutRenders).toBe(1);

            act(() => {
                setStateFn("updated");
            });

            expect(capturedState).toBe("updated");

            act(() => {
                set$(capturedCtx!, `containerItemKey${signals.containerId}`, "item-1");
                set$(capturedCtx!, `containerItemIndex${signals.containerId}`, 1);
                set$(capturedCtx!, `containerItemData${signals.containerId}`, { id: 1, text: "Item 1" });
            });

            expect(capturedState).toBe("computed-1-1");
            expect(recyclingRenders).toBeGreaterThan(1);
            expect(syncLayoutRenders).toBe(1);

            unmount();
        });

        it("should not reset state when index and data change for the same itemKey", () => {
            const signals = createContainerSignals();
            let capturedCtx: ReturnType<typeof useStateContext> | undefined;
            let capturedState: any;
            let setStateFn: any;

            const TestComponent = () => {
                const ctx = useStateContext();
                capturedCtx = ctx;
                const [state, setState] = useRecyclingState((info) => `computed-${info.index}-${info.item.id}`);
                capturedState = state;
                setStateFn = setState;
                return <Text>{String(state)}</Text>;
            };

            const { unmount } = render(withContainer(<TestComponent />, signals));

            expect(capturedState).toBe("computed-0-0");

            act(() => {
                setStateFn("updated");
            });

            expect(capturedState).toBe("updated");

            act(() => {
                set$(capturedCtx!, `containerItemIndex${signals.containerId}`, 1);
                set$(capturedCtx!, `containerItemData${signals.containerId}`, { id: 1, text: "Item 1" });
            });

            expect(capturedState).toBe("updated");

            unmount();
        });

        it("should fail gracefully when used outside context", () => {
            let capturedState: any;
            let setStateFn: any;

            const TestComponent = () => {
                const [state, setState] = useRecyclingState("initial");
                capturedState = state;
                setStateFn = setState;
                return <Text>{String(state)}</Text>;
            };

            const { unmount } = render(
                <StateProvider>
                    <TestComponent />
                </StateProvider>,
            );

            // Should return initial value
            expect(capturedState).toBe("initial");

            // setState should be a no-op
            act(() => {
                setStateFn("updated");
            });

            // State should remain unchanged (no-op)
            expect(capturedState).toBe("initial");

            unmount();
        });

        it("should handle function initializer when used outside context", () => {
            let capturedState: any;

            const TestComponent = () => {
                const [state] = useRecyclingState(() => "computed");
                capturedState = state;
                return <Text>{String(state)}</Text>;
            };

            const { unmount } = render(
                <StateProvider>
                    <TestComponent />
                </StateProvider>,
            );

            // Should compute initial value
            expect(capturedState).toBe("computed");

            unmount();
        });

        it("should not subscribe outside context to real container item signals", () => {
            let capturedCtx: ReturnType<typeof useStateContext> | undefined;
            let renders = 0;

            const TestComponent = () => {
                const ctx = useStateContext();
                capturedCtx = ctx;
                renders++;
                const [state] = useRecyclingState(() => "outside");
                const isLast = useIsLastItem();
                return <Text>{`${state}-${isLast}`}</Text>;
            };

            const { unmount } = render(
                <StateProvider>
                    <TestComponent />
                </StateProvider>,
            );

            expect(renders).toBe(1);

            act(() => {
                set$(capturedCtx!, "containerItemKey0", "item-1");
                set$(capturedCtx!, "containerItemIndex0", 1);
                set$(capturedCtx!, "containerItemData0", { id: 1, text: "Item 1" });
            });

            expect(renders).toBe(1);

            unmount();
        });
    });

    describe("useIsLastItem", () => {
        it("should return true when item is last inside context", async () => {
            const signals = createContainerSignals({
                itemKey: "item-2",
            });

            let _capturedCtx: any;
            let capturedIsLast: boolean;

            const TestComponent = () => {
                const ctx = useStateContext();
                _capturedCtx = ctx;
                // Set lastItemKeys before hook runs
                ctx.values.set("lastItemKeys", ["item-2"]);
                const isLast = useIsLastItem();
                capturedIsLast = isLast;
                return <Text>{String(isLast)}</Text>;
            };

            const { unmount } = render(withContainer(<TestComponent />, signals));

            await flushAsync();

            expect(capturedIsLast).toBe(true);

            unmount();
        });

        it("should return false when item is not last inside context", async () => {
            const signals = createContainerSignals({
                itemKey: "item-0",
            });

            let _capturedCtx: any;
            let capturedIsLast: boolean;

            const TestComponent = () => {
                const ctx = useStateContext();
                _capturedCtx = ctx;
                // Set lastItemKeys before hook runs
                ctx.values.set("lastItemKeys", ["item-2"]);
                const isLast = useIsLastItem();
                capturedIsLast = isLast;
                return <Text>{String(isLast)}</Text>;
            };

            const { unmount } = render(withContainer(<TestComponent />, signals));

            await flushAsync();

            expect(capturedIsLast).toBe(false);

            unmount();
        });

        it("should update only for itemKey and lastItemKeys changes", () => {
            const signals = createContainerSignals({
                itemKey: "item-0",
            });
            let capturedCtx: ReturnType<typeof useStateContext> | undefined;
            let capturedIsLast: boolean | undefined;
            let renders = 0;

            const LastItemKeysProvider = ({ children }: { children: ReactNode }) => {
                const ctx = useStateContext();
                capturedCtx = ctx;
                ctx.values.set("lastItemKeys", ["item-2"]);
                return children;
            };

            const TestComponent = () => {
                renders++;
                capturedIsLast = useIsLastItem();
                return <Text>{String(capturedIsLast)}</Text>;
            };

            const { unmount } = render(
                <StateProvider>
                    <LastItemKeysProvider>
                        <SignalBackedContainerProvider signals={signals}>
                            <TestComponent />
                        </SignalBackedContainerProvider>
                    </LastItemKeysProvider>
                </StateProvider>,
            );

            expect(capturedIsLast).toBe(false);
            expect(renders).toBe(1);

            act(() => {
                set$(capturedCtx!, `containerItemIndex${signals.containerId}`, 1);
                set$(capturedCtx!, `containerItemData${signals.containerId}`, { id: 1, text: "Item 1" });
            });

            expect(capturedIsLast).toBe(false);
            expect(renders).toBe(1);

            act(() => {
                set$(capturedCtx!, `containerItemKey${signals.containerId}`, "item-2");
            });

            expect(capturedIsLast).toBe(true);
            expect(renders).toBe(2);

            act(() => {
                set$(capturedCtx!, "lastItemKeys", ["item-3"]);
            });

            expect(capturedIsLast).toBe(false);
            expect(renders).toBe(3);

            unmount();
        });

        it("should fail gracefully when used outside context", () => {
            let capturedIsLast: boolean;

            const TestComponent = () => {
                const isLast = useIsLastItem();
                capturedIsLast = isLast;
                return <Text>{String(isLast)}</Text>;
            };

            const { unmount } = render(
                <StateProvider>
                    <TestComponent />
                </StateProvider>,
            );

            // Should return false when outside context
            expect(capturedIsLast).toBe(false);

            unmount();
        });
    });

    describe("useListScrollSize", () => {
        it("should return scroll size when used inside LegendList", async () => {
            let capturedSize: any;

            const TestComponent = () => {
                const ctx = useStateContext();
                // Set scrollSize before hook runs
                ctx.values.set("scrollSize", { height: 800, width: 400 });
                const size = useListScrollSize();
                capturedSize = size;
                return <Text>{String(size.width)}</Text>;
            };

            const { unmount } = render(
                <StateProvider>
                    <TestComponent />
                </StateProvider>,
            );

            await flushAsync();

            expect(capturedSize).toEqual({ height: 800, width: 400 });

            unmount();
        });

        it("should work when used outside LegendList (no context dependency)", async () => {
            // This hook doesn't depend on ContextContainer, so it should work fine
            let capturedSize: any;

            const TestComponent = () => {
                const ctx = useStateContext();
                // Set scrollSize before hook runs
                ctx.values.set("scrollSize", { height: 600, width: 300 });
                const size = useListScrollSize();
                capturedSize = size;
                return <Text>{String(size.width)}</Text>;
            };

            const { unmount } = render(
                <StateProvider>
                    <TestComponent />
                </StateProvider>,
            );

            await flushAsync();

            expect(capturedSize).toEqual({ height: 600, width: 300 });

            unmount();
        });
    });

    describe("useSyncLayout", () => {
        it("should return triggerLayout function when used inside context (new architecture)", async () => {
            // IsNewArchitecture is set to true in setup.ts via global.nativeFabricUIManager
            let triggerLayoutCalled = false;
            const signals = createContainerSignals({
                triggerLayout: () => {
                    triggerLayoutCalled = true;
                },
            });

            let capturedSyncLayout: any;

            const TestComponent = () => {
                const syncLayout = useSyncLayout();
                capturedSyncLayout = syncLayout;
                return <Text>Test</Text>;
            };

            const { unmount } = render(withContainer(<TestComponent />, signals));

            await flushAsync();

            expect(capturedSyncLayout).toBe(signals.triggerLayout);

            // Call it
            act(() => {
                capturedSyncLayout();
            });

            expect(triggerLayoutCalled).toBe(true);

            unmount();
        });

        it("should return noop when used outside context (new architecture)", async () => {
            // IsNewArchitecture is set to true in setup.ts
            let capturedSyncLayout: any;

            const TestComponent = () => {
                const syncLayout = useSyncLayout();
                capturedSyncLayout = syncLayout;
                return <Text>Test</Text>;
            };

            const { unmount } = render(
                <StateProvider>
                    <TestComponent />
                </StateProvider>,
            );

            await flushAsync();

            // Should return noop function
            expect(typeof capturedSyncLayout).toBe("function");

            // Calling it should not throw
            act(() => {
                capturedSyncLayout();
            });

            unmount();
        });
    });
});
