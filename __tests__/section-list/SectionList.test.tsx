import React from "react";
import type { SectionListRenderItemInfo } from "react-native";

import { beforeEach, describe, expect, it, mock } from "bun:test";
import { act, render } from "../helpers/testingLibrary";

import "../setup";

import { internal } from "@legendapp/list/react-native";
import { buildSectionListData } from "../../src/section-list/flattenSections";
import type { SectionListRef } from "../../src/section-list/SectionList";

const legendListProps: any[] = [];
const scrollCalls: any[] = [];

function registerLegendListMock() {
    mock.module("@legendapp/list/react-native", () => {
        const LegendList = React.forwardRef((props: any, ref) => {
            legendListProps.push(props);
            React.useImperativeHandle(ref, () => ({
                getScrollableNode: () => null,
                getScrollResponder: () => ({}),
                getState: () => ({}) as any,
                scrollIndexIntoView: () => {},
                scrollItemIntoView: () => {},
                scrollToEnd: () => {},
                scrollToIndex: (params: any) => scrollCalls.push(params),
                scrollToOffset: () => {},
                setScrollProcessingEnabled: () => {},
                setVisibleContentAnchorOffset: () => {},
            }));
            return null;
        });
        LegendList.displayName = "LegendListMock";
        return { internal, LegendList };
    });
}

describe("buildSectionListData", () => {
    it("flattens sections and generates sticky header indices", () => {
        const sections = [
            { data: ["one", "two"], key: "a" },
            { data: [], key: "b" },
        ];

        const { data, stickyHeaderIndices, sectionMeta } = buildSectionListData({
            ItemSeparatorComponent: () => null,
            keyExtractor: (item: string) => item,
            renderSectionFooter: () => null,
            renderSectionHeader: () => null,
            SectionSeparatorComponent: () => null,
            sections,
            stickySectionHeadersEnabled: true,
        });

        expect(stickyHeaderIndices).toEqual([0, 6]);
        expect(sectionMeta).toEqual([
            { footer: 4, header: 0, items: [1, 3] },
            { footer: 7, header: 6, items: [] },
        ]);
        expect(data.map((item) => item.kind)).toEqual([
            "header",
            "item",
            "item-separator",
            "item",
            "footer",
            "section-separator",
            "header",
            "footer",
        ]);
    });
});

describe("SectionList separators", () => {
    it("keeps the two sides of an empty section separate", () => {
        const { data } = buildSectionListData({
            SectionSeparatorComponent: () => null,
            sections: [
                { data: ["a"], key: "one" },
                { data: [], key: "empty" },
                { data: ["b"], key: "two" },
            ],
            stickySectionHeadersEnabled: false,
        });
        const separators = data.filter((row) => row.kind === "section-separator");
        expect(separators.map(({ leadingKey, trailingKey }) => [leadingKey, trailingKey])).toEqual([
            ["one:item:0", undefined],
            [undefined, "two:item:0"],
        ]);
    });

    it("binds the first separators once when an empty list fills", async () => {
        const { SectionList } = await import("../../src/section-list/SectionList");
        let mounts = 0;
        let first: SectionListRenderItemInfo<string>["separators"];
        let highlighted: boolean | undefined;
        const Separator = (props: { highlighted: boolean }) => {
            React.useLayoutEffect(() => {
                mounts++;
            }, []);
            highlighted = props.highlighted;
            return null;
        };
        const list = (data: string[]) => (
            <SectionList
                estimatedListSize={{ height: 200, width: 320 }}
                getFixedItemSize={() => 20}
                ItemSeparatorComponent={Separator}
                recycleItems={false}
                renderItem={({ index, separators }) => {
                    if (index === 0) first = separators;
                    return null;
                }}
                sections={data.length ? [{ data, key: "one" }] : []}
                showImmediately
            />
        );
        const { rerender, unmount } = render(list([]));
        rerender(list(["a", "b"]));
        expect(mounts).toBe(1);
        expect(highlighted).toBe(false);
        act(() => first.highlight());
        expect(highlighted).toBe(true);
        unmount();
    });

    it("updates only the separators next to a row, including across section headers and footers", async () => {
        const { SectionList } = await import("../../src/section-list/SectionList");
        const rows = new Map<string, SectionListRenderItemInfo<string>["separators"]>();
        const renders: string[] = [];
        const SectionSeparator = ({ highlighted, color }: { highlighted?: boolean; color: string }) => {
            renders.push(`section:${highlighted}:${color}`);
            return null;
        };
        const { unmount } = render(
            <SectionList
                estimatedListSize={{ height: 500, width: 320 }}
                getFixedItemSize={() => 20}
                ItemSeparatorComponent={({ highlighted, leadingItem }) => {
                    renders.push(`${leadingItem}:${highlighted}`);
                    return null;
                }}
                recycleItems
                renderItem={({ item, separators }) => {
                    rows.set(item, separators);
                    renders.push(item);
                    return null;
                }}
                renderSectionFooter={() => null}
                renderSectionHeader={() => null}
                SectionSeparatorComponent={<SectionSeparator color="gray" />}
                sections={[
                    { data: ["a", "b"], key: "one" },
                    { data: ["c", "d"], key: "two" },
                ]}
                showImmediately
                stickySectionHeadersEnabled={false}
            />,
        );

        expect(renders).toContain("section:false:gray");
        renders.length = 0;
        act(() => rows.get("b")!.unhighlight());
        expect(renders).toEqual([]);
        act(() => rows.get("b")!.highlight());
        expect(renders.sort()).toEqual(["a:true", "section:true:gray"]);
        renders.length = 0;
        act(() => rows.get("b")!.highlight());
        expect(renders).toEqual([]);
        act(() => rows.get("c")!.updateProps("leading", { color: "red" }));
        expect(renders).toEqual(["section:true:red"]);
        renders.length = 0;
        act(() => rows.get("b")!.unhighlight());
        expect(renders.sort()).toEqual(["a:false", "section:false:red"]);
        unmount();
    });

    it("reuses a recycled separator without carrying custom props to different neighbors", async () => {
        const { SectionList } = await import("../../src/section-list/SectionList");
        const rows = new Map<string, SectionListRenderItemInfo<string>["separators"]>();
        const labels = new Map<string | undefined, string | undefined>();
        let mounts = 0;
        const Separator = ({ leadingItem, label }: { leadingItem?: string; label?: string }) => {
            React.useLayoutEffect(() => {
                mounts++;
            }, []);
            labels.set(leadingItem, label);
            return null;
        };
        const list = (data: string[]) => (
            <SectionList
                estimatedListSize={{ height: 200, width: 320 }}
                getFixedItemSize={() => 20}
                ItemSeparatorComponent={Separator}
                keyExtractor={(item) => item}
                recycleItems
                renderItem={({ item, separators }) => {
                    rows.set(item, separators);
                    return null;
                }}
                sections={[{ data, key: "one" }]}
                showImmediately
            />
        );
        const { rerender, unmount } = render(list(["a", "b"]));
        act(() => rows.get("a")!.updateProps("trailing", { label: "a-b" }));
        expect(labels.get("a")).toBe("a-b");

        rerender(list(["x", "y"]));
        expect(labels.get("x")).toBeUndefined();
        act(() => rows.get("x")!.updateProps("trailing", { label: "x-y" }));
        expect(labels.get("x")).toBe("x-y");

        rerender(list(["a", "b"]));
        expect(labels.get("a")).toBeUndefined();
        expect(mounts).toBe(1);

        // Prepending hands the line after "a" to another separator.
        rerender(list(["x", "a", "b"]));
        expect(labels.get("x")).toBeUndefined();
        act(() => rows.get("a")!.updateProps("trailing", { label: "a-b" }));
        expect(labels.get("a")).toBe("a-b");
        expect(labels.get("x")).toBeUndefined();
        expect(mounts).toBe(2);
        unmount();
    });
});

describe("SectionList", () => {
    beforeEach(() => {
        registerLegendListMock();
        legendListProps.length = 0;
        scrollCalls.length = 0;
    });

    it("maps scrollToLocation to the correct flattened index", async () => {
        const { SectionList } = await import("../../src/section-list/SectionList");
        const ref = React.createRef<SectionListRef<string, any>>();

        const { unmount } = render(
            <SectionList
                keyExtractor={(item) => item}
                ref={ref}
                renderItem={({ item }) => <>{item}</>}
                renderSectionHeader={({ section }) => <>{section.key}</>}
                sections={[
                    { data: ["a", "b"], key: "one" },
                    { data: ["c"], key: "two" },
                ]}
            />,
        );

        const props = legendListProps[0];
        expect(props.stickyHeaderIndices).toEqual([0, 3]);
        expect(props.data[4].key).toBe("two:item:c");

        ref.current?.scrollToLocation({ itemIndex: 0, sectionIndex: 1, viewOffset: 12, viewPosition: 0.5 });
        expect(scrollCalls[0]).toEqual({
            animated: undefined,
            index: 4,
            viewOffset: 12,
            viewPosition: 0.5,
        });

        ref.current?.scrollToLocation({ itemIndex: -1, sectionIndex: 0 });
        expect(scrollCalls[1]).toMatchObject({ index: 0 });

        unmount();
    });

    it("translates viewability callbacks to SectionList tokens", async () => {
        const { SectionList } = await import("../../src/section-list/SectionList");
        const viewable: any[] = [];
        const ranges: any[] = [];

        const { unmount } = render(
            <SectionList
                onViewableItemsChanged={({ viewableItems, start, end, startBuffered, endBuffered }) => {
                    viewable.push(...viewableItems);
                    ranges.push({ end, endBuffered, start, startBuffered });
                }}
                renderItem={({ item }) => <>{item}</>}
                renderSectionHeader={({ section }) => <>{section.key}</>}
                sections={[{ data: ["a"], key: "one" }]}
            />,
        );

        const props = legendListProps.at(-1);
        const [header, sectionItem] = props.data;

        props.onViewableItemsChanged({
            changed: [{ containerId: 0, index: 1, isViewable: false, item: sectionItem, key: sectionItem.key }],
            end: 1,
            endBuffered: 2,
            start: 0,
            startBuffered: 0,
            viewableItems: [
                { containerId: 0, index: 0, isViewable: true, item: header, key: header.key },
                { containerId: 0, index: 1, isViewable: true, item: sectionItem, key: sectionItem.key },
            ],
        });

        expect(viewable).toEqual([
            {
                index: 0,
                isViewable: true,
                item: "a",
                key: sectionItem.key,
                section: sectionItem.section,
            },
        ]);
        expect(ranges).toEqual([{ end: 1, endBuffered: 2, start: 0, startBuffered: 0 }]);

        unmount();
    });

    it("passes SectionList-shaped info to getFixedItemSize", async () => {
        const { SectionList } = await import("../../src/section-list/SectionList");
        const fixedSizes: string[] = [];

        const { unmount } = render(
            <SectionList
                getFixedItemSize={(info) => {
                    switch (info.type) {
                        case "header":
                            fixedSizes.push(`${info.type}:${info.section.key}`);
                            return 32;
                        case "item":
                            fixedSizes.push(`${info.type}:${info.item}:${info.index}`);
                            return 48;
                        default:
                            return undefined;
                    }
                }}
                renderItem={({ item }) => <>{item}</>}
                renderSectionHeader={({ section }) => <>{section.key}</>}
                sections={[{ data: ["a"], key: "one" }]}
            />,
        );

        const props = legendListProps.at(-1);
        expect(props.getFixedItemSize(props.data[0], 0, "header")).toBe(32);
        expect(props.getFixedItemSize(props.data[1], 1, "item")).toBe(48);
        expect(fixedSizes).toEqual(["header:one", "item:a:0"]);

        unmount();
    });

    it("passes footer and separator info to getFixedItemSize", async () => {
        const { SectionList } = await import("../../src/section-list/SectionList");
        const fixedSizes: string[] = [];

        const { unmount } = render(
            <SectionList
                getFixedItemSize={(info) => {
                    switch (info.type) {
                        case "footer":
                            fixedSizes.push(`${info.type}:${info.section.key}`);
                            return 20;
                        case "item-separator":
                            fixedSizes.push(`${info.type}:${info.leadingItem}:${info.trailingItem}`);
                            return 8;
                        case "section-separator":
                            fixedSizes.push(`${info.type}:${info.leadingSection?.key}:${info.trailingSection?.key}`);
                            return 12;
                        default:
                            return undefined;
                    }
                }}
                ItemSeparatorComponent={() => null}
                renderItem={({ item }) => <>{item}</>}
                renderSectionFooter={({ section }) => <>{section.key}</>}
                SectionSeparatorComponent={() => null}
                sections={[
                    { data: ["a", "b"], key: "one" },
                    { data: [], key: "two" },
                ]}
            />,
        );

        const props = legendListProps.at(-1);
        const itemSeparator = props.data.find((item: any) => item.kind === "item-separator");
        const footer = props.data.find((item: any) => item.kind === "footer");
        const sectionSeparator = props.data.find((item: any) => item.kind === "section-separator");

        expect(props.getFixedItemSize(footer, 3, "footer")).toBe(20);
        expect(props.getFixedItemSize(itemSeparator, 1, "item-separator")).toBe(8);
        expect(props.getFixedItemSize(sectionSeparator, 4, "section-separator")).toBe(12);
        expect(fixedSizes).toEqual(["footer:one", "item-separator:a:b", "section-separator:one:two"]);

        unmount();
    });

    it("passes matching item info to renderItem and getFixedItemSize", async () => {
        const { SectionList } = await import("../../src/section-list/SectionList");
        const renderItemInfo: string[] = [];
        const fixedSizeInfo: string[] = [];

        const { unmount } = render(
            <SectionList
                getFixedItemSize={(info) => {
                    if (info.type === "item") {
                        fixedSizeInfo.push(`${info.section.key}:${info.item}:${info.index}`);
                    }
                    return undefined;
                }}
                renderItem={({ item, index, section }) => {
                    renderItemInfo.push(`${section.key}:${item}:${index}`);
                    return <>{item}</>;
                }}
                sections={[{ data: ["a"], key: "one" }]}
            />,
        );

        const props = legendListProps.at(-1);
        const sectionItem = props.data.find((item: any) => item.kind === "item");

        props.renderItem({ index: 0, item: sectionItem });
        props.getFixedItemSize(sectionItem, 0, "item");

        expect(renderItemInfo).toEqual(["one:a:0"]);
        expect(fixedSizeInfo).toEqual(renderItemInfo);

        unmount();
    });
});
