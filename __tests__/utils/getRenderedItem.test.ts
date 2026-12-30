import React from "react";

import { Signal } from "@/state/Signal";
import { beforeEach, describe, expect, it, mock } from "bun:test";
import { getContainerSlot } from "../../src/core/containerItemMetadata";
import "../setup"; // Import global test setup
import { Text } from "react-native";

import { createContainerItemMetadata } from "../../src/core/containerItemMetadata";
import type { StateContext } from "../../src/state/state";
import type { InternalState } from "../../src/types.internal";
import { getRenderedItem } from "../../src/utils/getRenderedItem";
import { createMockContext } from "../__mocks__/createMockContext";
import { render } from "../helpers/testingLibrary";

// Mock renderItem components for testing
const MockRenderItem = ({ item, index }: { item: any; index: number }) => {
    const label = item && typeof item === "object" && "name" in item ? (item as any).name : String(item);
    return React.createElement("div", { key: index }, `Item ${label} at ${index}`);
};

const ThrowingRenderItem = () => {
    throw new Error("Render error");
};

describe("getRenderedItem", () => {
    const containerId = 0;
    let mockCtx: StateContext;
    let mockState: InternalState;

    beforeEach(() => {
        mockCtx = createMockContext(
            {
                [Signal.extraData]: null,
            },
            {
                indexByKey: new Map([
                    ["item_0", 0],
                    ["item_1", 1],
                    ["item_2", 2],
                ]),
                props: {
                    data: [
                        { id: "item1", name: "First" },
                        { id: "item2", name: "Second" },
                        { id: "item3", name: "Third" },
                    ],
                    renderItem: MockRenderItem,
                },
            },
        );
        mockState = mockCtx.state;
    });

    describe("basic functionality", () => {
        it("should return rendered item with correct structure", () => {
            const result = getRenderedItem(mockCtx, "item_1", containerId);

            expect(result).not.toBeNull();
            expect(result!.index).toBe(1);
            expect(result!.item).toEqual({ id: "item2", name: "Second" });
            expect(result!.renderedItem).toBeDefined();
            expect(React.isValidElement(result!.renderedItem)).toBe(true);
        });

        it("should pass correct props to renderItem", () => {
            const renderItem = mock((props: any) => React.createElement("div", null, props.item.name));
            mockState.props.renderItem = renderItem;

            const result = getRenderedItem(mockCtx, "item_0", containerId);

            expect(result).not.toBeNull();
            expect(renderItem).toHaveBeenCalledWith({
                data: mockState.props.data,
                extraData: null,
                index: 0,
                item: { id: "item1", name: "First" },
                type: "",
            });
            expect(React.isValidElement(result!.renderedItem)).toBe(true);
            const element = result!.renderedItem as React.ReactElement;
            expect(element.type).toBe("div");
        });

        it("should include extraData from context", () => {
            const extraData = { theme: "dark", version: "1.0" };
            const renderItem = mock((props: any) => React.createElement("div", null, props.extraData.theme));
            mockState.props.renderItem = renderItem;
            mockCtx.values.set(Signal.extraData, extraData);

            const result = getRenderedItem(mockCtx, "item_1", containerId);

            expect(result).not.toBeNull();
            expect(renderItem).toHaveBeenCalledWith(
                expect.objectContaining({
                    extraData,
                    item: { id: "item2", name: "Second" },
                }),
            );
            const element = result!.renderedItem as React.ReactElement;
            expect(element.props.children).toBe("dark");
        });

        it("should handle different item types", () => {
            mockState.props.data = ["apple", "banana", "cherry"];
            mockState.indexByKey = new Map([
                ["fruit_0", 0],
                ["fruit_1", 1],
                ["fruit_2", 2],
            ]);

            const result = getRenderedItem(mockCtx, "fruit_1", containerId);

            expect(result).not.toBeNull();
            expect(result!.index).toBe(1);
            expect(result!.item).toBe("banana");
        });
    });

    describe("edge cases", () => {
        it("should return null when state is null", () => {
            mockCtx.state = null as any;
            const result = getRenderedItem(mockCtx, "item_0", containerId);

            expect(result).toBeNull();
        });

        it("should return null when state is undefined", () => {
            mockCtx.state = undefined as any;
            const result = getRenderedItem(mockCtx, "item_0", containerId);

            expect(result).toBeNull();
        });

        it("should return null when key is not found in indexByKey", () => {
            const result = getRenderedItem(mockCtx, "non_existent_key", containerId);

            expect(result).toBeNull();
        });

        it("should return null when index is undefined in indexByKey", () => {
            mockState.indexByKey.set("undefined_index", undefined as any);

            const result = getRenderedItem(mockCtx, "undefined_index", containerId);

            expect(result).toBeNull();
        });

        it("should handle empty indexByKey map", () => {
            mockState.indexByKey = new Map();

            const result = getRenderedItem(mockCtx, "item_0", containerId);

            expect(result).toBeNull();
        });

        it("should handle null renderItem", () => {
            (mockState.props as any).renderItem = null;

            const result = getRenderedItem(mockCtx, "item_0", containerId);

            expect(result).not.toBeNull();
            expect(result!.index).toBe(0);
            expect(result!.item).toEqual({ id: "item1", name: "First" });
            expect(result!.renderedItem).toBeNull();
        });

        it("should handle undefined renderItem", () => {
            mockState.props.renderItem = undefined;

            const result = getRenderedItem(mockCtx, "item_0", containerId);

            expect(result).not.toBeNull();
            expect(result!.index).toBe(0);
            expect(result!.item).toEqual({ id: "item1", name: "First" });
            expect(result!.renderedItem).toBeNull();
        });

        it("should handle index out of bounds", () => {
            mockState.indexByKey.set("out_of_bounds", 10);

            const result = getRenderedItem(mockCtx, "out_of_bounds", containerId);

            expect(result).not.toBeNull();
            expect(result!.index).toBe(10);
            expect(result!.item).toBeUndefined(); // data[10] doesn't exist
            expect(result!.renderedItem).toBeDefined(); // renderItem still gets called
        });

        it("should handle negative index", () => {
            mockState.indexByKey.set("negative", -1);

            const result = getRenderedItem(mockCtx, "negative", containerId);

            expect(result).not.toBeNull();
            expect(result!.index).toBe(-1);
            expect(result!.item).toBeUndefined(); // data[-1] doesn't exist
        });
    });

    describe("renderItem behavior", () => {
        it("should handle renderItem throwing an error", () => {
            mockState.props.renderItem = ThrowingRenderItem;

            expect(() => getRenderedItem(mockCtx, "item_0", containerId)).toThrow("Render error");
        });

        it("should handle renderItem returning null", () => {
            mockState.props.renderItem = () => null;

            const result = getRenderedItem(mockCtx, "item_0", containerId);

            expect(result).not.toBeNull();
            expect(result!.renderedItem).toBeNull();
        });

        it("should handle renderItem returning undefined", () => {
            mockState.props.renderItem = () => undefined;

            const result = getRenderedItem(mockCtx, "item_0", containerId);

            expect(result).not.toBeNull();
            expect(result!.renderedItem).toBeUndefined();
        });

        it("should handle renderItem returning non-React element", () => {
            mockState.props.renderItem = () => "plain string";

            const result = getRenderedItem(mockCtx, "item_0", containerId);

            expect(result).not.toBeNull();
            expect(result!.renderedItem).toBe("plain string");
        });

        it("should handle complex renderItem with multiple props", () => {
            const complexRenderItem = mock(({ item, index, extraData, type }: any) =>
                React.createElement(
                    "div",
                    {
                        "data-id": item.id,
                        "data-index": index,
                        "data-theme": extraData?.theme,
                        "data-type": type,
                    },
                    item.name,
                ),
            );

            mockState.props.getItemType = () => "message";
            mockState.props.renderItem = complexRenderItem;
            mockCtx.values.set(Signal.extraData, { theme: "dark" });

            const result = getRenderedItem(mockCtx, "item_1", containerId);

            expect(result).not.toBeNull();
            expect(complexRenderItem).toHaveBeenCalledWith({
                data: mockState.props.data,
                extraData: { theme: "dark" },
                index: 1,
                item: { id: "item2", name: "Second" },
                type: "message",
            });
            expect(React.isValidElement(result!.renderedItem)).toBe(true);
            const element = result!.renderedItem as React.ReactElement;
            expect(element.type).toBe("div");
            expect(element.props["data-theme"]).toBe("dark");
            expect(element.props["data-type"]).toBe("message");
        });

        it("should support hook components returned from the render callback", () => {
            const HookItem = ({ item }: any) => {
                const [label] = React.useState(item.name);
                return React.createElement(Text, null, label);
            };
            const MemoContainer = () => {
                const renderedItem = React.useMemo(
                    () => getRenderedItem(mockCtx, "item_0", containerId)?.renderedItem ?? null,
                    [],
                );
                return React.createElement(React.Fragment, null, renderedItem);
            };

            mockState.props.renderItem = ({ item }: any) => React.createElement(HookItem, { item });

            const result = getRenderedItem(mockCtx, "item_0", containerId);

            expect(result).not.toBeNull();
            expect(React.isValidElement(result!.renderedItem)).toBe(true);
            expect((result!.renderedItem as React.ReactElement).type).toBe(HookItem);
            expect(() => {
                const rendered = render(React.createElement(MemoContainer));
                rendered.unmount();
            }).not.toThrow();
        });
    });

    describe("context interaction", () => {
        it("should handle missing extraData in context", () => {
            mockCtx.values.delete(Signal.extraData);

            const result = getRenderedItem(mockCtx, "item_0", containerId);

            expect(result).not.toBeNull();
            expect(React.isValidElement(result!.renderedItem)).toBe(true);
        });

        it("should handle different extraData types", () => {
            const testCases = [null, undefined, "", 0, false, [], {}, { complex: { nested: "data" } }];

            testCases.forEach((extraData, _idx) => {
                mockCtx.values.set(Signal.extraData, extraData);

                const result = getRenderedItem(mockCtx, "item_0", containerId);

                expect(result).not.toBeNull();
                expect(React.isValidElement(result!.renderedItem)).toBe(true);
            });
        });
    });

    describe("data handling", () => {
        it("should handle empty data array", () => {
            mockState.props.data = [];
            mockState.indexByKey.set("empty", 0);

            const result = getRenderedItem(mockCtx, "empty", containerId);

            expect(result).not.toBeNull();
            expect(result!.index).toBe(0);
            expect(result!.item).toBeUndefined();
        });

        it("should handle null data array", () => {
            mockState.props.data = null as any;

            // This will throw because data[index] tries to access null[index]
            expect(() => {
                getRenderedItem(mockCtx, "item_0", containerId);
            }).toThrow();
        });

        it("should handle different data types", () => {
            mockState.props.data = [null, undefined, "", 0, false, { complex: "object" }, [1, 2, 3]];

            mockState.indexByKey = new Map([
                ["null_item", 0],
                ["undefined_item", 1],
                ["empty_string", 2],
                ["zero", 3],
                ["false_item", 4],
                ["object", 5],
                ["array", 6],
            ]);

            const testKeys = ["null_item", "undefined_item", "empty_string", "zero", "false_item", "object", "array"];

            testKeys.forEach((key, idx) => {
                const result = getRenderedItem(mockCtx, key, containerId);

                expect(result).not.toBeNull();
                expect(result!.index).toBe(idx);
                expect(result!.item).toBe(mockState.props.data[idx]);
            });
        });

        it("should render items when data value is 0", () => {
            mockState.props.data = [0, 1];
            mockState.indexByKey = new Map([
                ["zero", 0],
                ["one", 1],
            ]);

            mockState.props.renderItem = ({ item }: any) => React.createElement("div", null, `Value: ${item}`);

            const result = getRenderedItem(mockCtx, "zero", containerId);

            expect(result).not.toBeNull();
            expect(result!.item).toBe(0);
            expect(result!.renderedItem).not.toBeNull();
            expect(React.isValidElement(result!.renderedItem)).toBe(true);
            const element = result!.renderedItem as React.ReactElement;
            expect(element.type).toBe("div");
            expect(element.props.children).toBe("Value: 0");
        });
    });

    describe("container assignment metadata", () => {
        it("renders an assigned source placeholder but never the next occupant of a removed row", () => {
            const getItem = mock(() => ({ id: "new", name: "Replacement" }));
            mockState.props.dataSource = {
                getItem,
                getKey: () => "new",
                getLength: () => 1,
                getRevision: () => 1,
                subscribe: () => () => {},
            };
            const slot = getContainerSlot(mockState, containerId);
            slot.item = createContainerItemMetadata(mockState, 0, undefined);
            const renderItem = mock(() => null);
            mockState.props.renderItem = renderItem;

            const placeholder = getRenderedItem(mockCtx, "item_0", containerId);
            expect(placeholder?.item).toBeUndefined();
            expect(renderItem).toHaveBeenCalledTimes(1);
            expect(getItem).not.toHaveBeenCalled();

            mockState.indexByKey.delete("item_0");
            expect(getRenderedItem(mockCtx, "item_0", containerId)).toBeNull();
            slot.item = undefined;
            mockState.indexByKey.set("new", 0);
            expect(getRenderedItem(mockCtx, "new", containerId)).toBeNull();
            expect(renderItem).toHaveBeenCalledTimes(1);
            expect(getItem).not.toHaveBeenCalled();
        });

        it("renders the container's coherent previous assignment while a prepended data generation is pending", () => {
            const previousData = Array.from({ length: 4 }, (_, index) => ({
                id: `existing-${index}`,
                name: `Existing ${index}`,
            }));
            const prependedData = Array.from({ length: 2 }, (_, index) => ({
                id: `prepended-${index}`,
                name: `Prepended ${index}`,
            }));
            const renderItem = mock((props: any) => props.item.id);
            mockState.props.data = previousData;
            mockState.props.renderItem = renderItem;
            mockState.indexByKey = new Map(previousData.map((item, index) => [item.id, index]));
            getContainerSlot(mockState, 7).item = createContainerItemMetadata(
                mockState,
                1,
                previousData[1],
                "existing",
            );

            mockState.dataChangeEpoch += 1;
            mockState.props.data = [...prependedData, ...previousData];

            const result = getRenderedItem(mockCtx, "existing-1", 7);

            expect(result).toEqual({
                index: 1,
                item: previousData[1],
                renderedItem: "existing-1",
                type: "existing",
            });
            expect(renderItem).toHaveBeenCalledWith({
                data: previousData,
                extraData: null,
                index: 1,
                item: previousData[1],
                type: "existing",
            });
        });

        it("uses refreshed container metadata after the new layout generation is synchronized", () => {
            const previousData = Array.from({ length: 4 }, (_, index) => ({
                id: `existing-${index}`,
                name: `Existing ${index}`,
            }));
            const prependedData = Array.from({ length: 2 }, (_, index) => ({
                id: `prepended-${index}`,
                name: `Prepended ${index}`,
            }));
            const nextData = [...prependedData, ...previousData];
            mockState.dataChangeEpoch = 1;
            mockState.props.data = nextData;
            mockState.indexByKey = new Map(previousData.map((item, index) => [item.id, index]));
            getContainerSlot(mockState, 7).item = createContainerItemMetadata(
                mockState,
                3,
                previousData[1],
                "existing",
            );

            const result = getRenderedItem(mockCtx, "existing-1", 7);

            expect(result?.index).toBe(3);
            expect(result?.item).toBe(previousData[1]);
        });

        it("can render a current container assignment when the global key-index map is empty", () => {
            const data = [{ id: "assigned", name: "Assigned" }];
            mockState.props.data = data;
            mockState.indexByKey.clear();
            getContainerSlot(mockState, 4).item = createContainerItemMetadata(mockState, 0, data[0], "row");

            const result = getRenderedItem(mockCtx, "assigned", 4);

            expect(result?.index).toBe(0);
            expect(result?.item).toBe(data[0]);
        });

        it("uses current data for a non-structural replacement in the same data epoch", () => {
            const previousData = [{ id: "stable", name: "Before" }];
            const nextData = [{ id: "stable", name: "After" }];
            mockState.props.data = previousData;
            mockState.indexByKey = new Map([["stable", 0]]);
            getContainerSlot(mockState, 2).item = createContainerItemMetadata(mockState, 0, previousData[0], "row");
            mockState.props.data = nextData;

            const result = getRenderedItem(mockCtx, "stable", 2);

            expect(result?.item).toBe(nextData[0]);
            expect(result?.index).toBe(0);
        });
    });

    describe("performance and stress testing", () => {
        it("should handle large datasets efficiently", () => {
            const largeData = Array.from({ length: 10000 }, (_, i) => ({ id: `item${i}`, name: `Item ${i}` }));
            mockState.props.data = largeData;

            // Create a large indexByKey map
            const largeIndexMap = new Map();
            for (let i = 0; i < 10000; i++) {
                largeIndexMap.set(`large_item_${i}`, i);
            }
            mockState.indexByKey = largeIndexMap;

            const start = Date.now();

            // Test multiple calls
            for (let i = 0; i < 100; i++) {
                const key = `large_item_${i * 100}`;
                const result = getRenderedItem(mockCtx, key, containerId);
                expect(result).not.toBeNull();
            }

            const duration = Date.now() - start;
            expect(duration).toBeLessThan(100); // Should be very fast
        });

        it("should handle rapid consecutive calls", () => {
            const start = Date.now();

            for (let i = 0; i < 1000; i++) {
                const key = `item_${i % 3}`;
                getRenderedItem(mockCtx, key, containerId);
            }

            const duration = Date.now() - start;
            expect(duration).toBeLessThan(100); // Should be very fast
        });

        it("should maintain memory efficiency", () => {
            const initialMemory = process.memoryUsage().heapUsed;

            // Generate many rendered items
            for (let i = 0; i < 1000; i++) {
                getRenderedItem(mockCtx, `item_${i % 3}`, containerId);
            }

            const finalMemory = process.memoryUsage().heapUsed;
            const memoryIncrease = finalMemory - initialMemory;

            // Should not have significant memory increase
            expect(memoryIncrease).toBeLessThan(10 * 1024 * 1024); // Less than 10MB
        });
    });

    describe("error handling and recovery", () => {
        it("should handle corrupted indexByKey", () => {
            mockState.indexByKey = null as any;

            expect(() => {
                getRenderedItem(mockCtx, "item_0", containerId);
            }).toThrow();
        });

        it("should handle corrupted props", () => {
            mockState.props = null as any;

            expect(() => {
                getRenderedItem(mockCtx, "item_0", containerId);
            }).toThrow();
        });

        it("should handle string keys", () => {
            mockState.indexByKey.set("string_key", 1);

            const result = getRenderedItem(mockCtx, "string_key", containerId);

            expect(result).not.toBeNull();
            expect(result!.index).toBe(1);
        });

        it("should handle numeric string keys", () => {
            mockState.indexByKey.set("123", 2);

            const result = getRenderedItem(mockCtx, "123", containerId);

            expect(result).not.toBeNull();
            expect(result!.index).toBe(2);
        });

        it("should handle empty string key", () => {
            mockState.indexByKey.set("", 0);

            const result = getRenderedItem(mockCtx, "", containerId);

            expect(result).not.toBeNull();
            expect(result!.index).toBe(0);
        });

        it("should handle special character keys", () => {
            const specialKeys = ["@#$%", "key with spaces", "key\nwith\nnewlines", "🚀💫"];

            specialKeys.forEach((key, idx) => {
                mockState.indexByKey.set(key, idx);

                const result = getRenderedItem(mockCtx, key, containerId);

                expect(result).not.toBeNull();
                expect(result!.index).toBe(idx);
            });
        });
    });
});
