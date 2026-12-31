import * as React from "react";
import { Platform, type SectionBase, type SectionListData, type SectionListRenderItemInfo } from "react-native";

import type {
    LegendListProps,
    LegendListRef,
    LegendListRenderItemProps,
    OnViewableItemsChangedInfo,
    ViewToken,
} from "@legendapp/list/react-native";
import { internal, LegendList } from "@legendapp/list/react-native";
import {
    type BuildSectionListDataResult,
    buildSectionListData,
    type FlatSectionListItem,
    type SectionItemSeparator,
    type SectionListSeparatorProps,
    type SectionSeparator,
} from "./flattenSections";

const { typedForwardRef, typedMemo } = internal;

type SectionListScrollParams = {
    animated?: boolean;
    itemIndex: number;
    sectionIndex: number;
    viewOffset?: number;
    viewPosition?: number;
    viewPositionFallback?: "start" | "end";
};

export type SectionListViewToken<ItemT, SectionT> = {
    item: ItemT;
    key: string;
    index: number;
    isViewable: boolean;
    section: SectionListData<ItemT, SectionT>;
};

export type SectionListOnViewableItemsChanged<ItemT, SectionT> =
    | ((info: {
          end: number;
          endBuffered: number;
          viewableItems: Array<SectionListViewToken<ItemT, SectionT>>;
          changed: Array<SectionListViewToken<ItemT, SectionT>>;
          start: number;
          startBuffered: number;
      }) => void)
    | null;

type SectionListFlatItem<ItemT, SectionT extends SectionBase<ItemT>> = FlatSectionListItem<
    ItemT,
    SectionListData<ItemT, SectionT>
>;

export type SectionListGetFixedItemSizeInfo<ItemT, SectionT extends SectionBase<ItemT>> =
    | (SectionListRenderItemInfo<ItemT, SectionT> & { type: "item" })
    | { section: SectionListData<ItemT, SectionT>; type: "header" }
    | { section: SectionListData<ItemT, SectionT>; type: "footer" }
    | ({ type: "item-separator" } & SectionListSeparatorProps<ItemT, SectionT>)
    | ({ type: "section-separator" } & SectionListSeparatorProps<ItemT, SectionT>);

export type SectionListGetFixedItemSize<ItemT, SectionT extends SectionBase<ItemT>> = (
    info: SectionListGetFixedItemSizeInfo<ItemT, SectionT>,
) => number | undefined;

type SectionListLegendProps<ItemT, SectionT extends SectionBase<ItemT>> = Omit<
    LegendListProps<SectionListFlatItem<ItemT, SectionT>>,
    | "data"
    | "children"
    | "renderItem"
    | "keyExtractor"
    | "ItemSeparatorComponent"
    | "getItemType"
    | "getFixedItemSize"
    | "stickyHeaderIndices"
    | "numColumns"
    | "columnWrapperStyle"
    | "onViewableItemsChanged"
>;

export type SectionListProps<ItemT, SectionT extends SectionBase<ItemT> = SectionBase<ItemT>> = SectionListLegendProps<
    ItemT,
    SectionT
> & {
    sections: ReadonlyArray<SectionListData<ItemT, SectionT>>;
    extraData?: any;
    renderItem?: (info: SectionListRenderItemInfo<ItemT, SectionT>) => React.ReactElement | null;
    renderSectionHeader?: (info: { section: SectionListData<ItemT, SectionT> }) => React.ReactElement | null;
    renderSectionFooter?: (info: { section: SectionListData<ItemT, SectionT> }) => React.ReactElement | null;
    ItemSeparatorComponent?: React.ComponentType<SectionListSeparatorProps<ItemT, SectionT>> | null;
    SectionSeparatorComponent?:
        | React.ComponentType<SectionListSeparatorProps<ItemT, SectionT>>
        | React.ReactElement
        | null;
    getFixedItemSize?: SectionListGetFixedItemSize<ItemT, SectionT>;
    keyExtractor?: (item: ItemT, index: number) => string;
    stickySectionHeadersEnabled?: boolean;
    onViewableItemsChanged?: SectionListOnViewableItemsChanged<ItemT, SectionT>;
};

/**
 * Key-based methods use flattened keys: `${sectionKey}:item:${itemKey}` for items,
 * `${sectionKey}:header` and `${sectionKey}:footer` for section chrome,
 * `${sectionKey}:separator:${itemIndex}` for item separators, and
 * `${sectionKey}:section-separator` for section separators.
 * `sectionKey` is the section's key, or `section-${sectionIndex}` when omitted; `itemKey` comes
 * from the section or list keyExtractor. anchorVisibleContent accepts and returns these same keys.
 */
export type SectionListRef = LegendListRef & {
    scrollToLocation(params: SectionListScrollParams): void;
};

type SectionListComponentProps<ItemT, SectionT extends SectionBase<ItemT>> = SectionListProps<ItemT, SectionT>;

type SeparatorOverrides = { highlighted: boolean } & Record<string, unknown>;
type UpdateSeparator = (change: (prev: SeparatorOverrides) => SeparatorOverrides) => void;
type SeparatorUpdates = Record<"leading" | "trailing", Map<string, UpdateSeparator>>;

const defaultOverrides: SeparatorOverrides = { highlighted: false };

// Size callbacks receive the same item shape without allocating handlers for offscreen rows.
const defaultSeparators = {
    highlight: () => {},
    unhighlight: () => {},
    updateProps: () => {},
};

function getSeparators(key: string, updates: SeparatorUpdates): SectionListRenderItemInfo<unknown>["separators"] {
    function setHighlighted(highlighted: boolean) {
        const update = (prev: SeparatorOverrides) =>
            prev.highlighted === highlighted ? prev : { ...prev, highlighted };
        updates.leading.get(key)?.(update);
        updates.trailing.get(key)?.(update);
    }

    return {
        highlight: () => setHighlighted(true),
        unhighlight: () => setHighlighted(false),
        updateProps: (select, props) => updates[select].get(key)?.((prev) => ({ ...prev, ...props })),
    };
}

function getSectionListItemInfo<ItemT, SectionT extends SectionBase<ItemT>>(
    item: SectionListFlatItem<ItemT, SectionT>,
    updates?: SeparatorUpdates,
): SectionListGetFixedItemSizeInfo<ItemT, SectionT> {
    switch (item.kind) {
        case "item":
            return {
                index: item.itemIndex,
                item: item.item,
                section: item.section,
                separators: updates ? getSeparators(item.key, updates) : defaultSeparators,
                type: item.kind,
            };
        case "item-separator":
        case "section-separator":
            return getSeparatorInfo(item);
        default:
            return { section: item.section, type: item.kind };
    }
}

function getSeparatorInfo<ItemT, SectionT>(item: SectionItemSeparator<ItemT, SectionT> | SectionSeparator<SectionT>) {
    const isItem = item.kind === "item-separator";
    const section = isItem ? item.section : item.leadingSection;
    return {
        highlighted: false,
        leadingItem: isItem ? item.leadingItem : undefined,
        leadingSection: section,
        section,
        trailingItem: isItem ? item.trailingItem : undefined,
        trailingSection: isItem ? item.section : item.trailingSection,
        type: item.kind,
    };
}

function SectionListSeparator<Props extends object>({
    component,
    info,
    leadingKey,
    trailingKey,
    updates,
}: {
    component: React.ComponentType<Props> | React.ReactElement;
    info: Props;
    leadingKey?: string;
    trailingKey?: string;
    updates: SeparatorUpdates;
}) {
    // The flattened key is positional, so a new pair of neighbors resets the overrides without remounting the line.
    const owner = React.useMemo(() => ({}), [leadingKey, trailingKey]);
    const [edit, setEdit] = React.useState<{ owner: object; overrides: SeparatorOverrides }>();
    const overrides = edit?.owner === owner ? edit.overrides : defaultOverrides;
    React.useLayoutEffect(() => {
        const update: UpdateSeparator = (change) =>
            setEdit((prev) => {
                const current = prev?.owner === owner ? prev.overrides : defaultOverrides;
                const next = change(current);
                return next === current ? prev : { overrides: next, owner };
            });
        // The same line trails one item and leads the next.
        if (leadingKey) updates.trailing.set(leadingKey, update);
        if (trailingKey) updates.leading.set(trailingKey, update);
        return () => {
            if (leadingKey) updates.trailing.delete(leadingKey);
            if (trailingKey) updates.leading.delete(trailingKey);
        };
    }, [owner, updates]);

    if (React.isValidElement(component)) {
        return React.cloneElement(component, overrides);
    }
    const Component = component;
    return <Component {...info} {...overrides} />;
}

export const SectionList = typedMemo(
    typedForwardRef(function SectionListInner<ItemT, SectionT extends SectionBase<ItemT>>(
        props: SectionListComponentProps<ItemT, SectionT>,
        ref: React.ForwardedRef<SectionListRef>,
    ) {
        const {
            sections,
            renderItem: renderItemProp,
            renderSectionHeader,
            renderSectionFooter,
            ItemSeparatorComponent,
            SectionSeparatorComponent,
            stickySectionHeadersEnabled = Platform.OS === "ios",
            keyExtractor,
            extraData,
            onViewableItemsChanged,
            getFixedItemSize,
            horizontal,
            ...restProps
        } = props;

        const legendListRef = React.useRef<LegendListRef>(null);
        const [separatorUpdates] = React.useState<SeparatorUpdates>(() => ({
            leading: new Map(),
            trailing: new Map(),
        }));

        const flattened: BuildSectionListDataResult<ItemT, SectionListData<ItemT, SectionT>> = React.useMemo(
            () =>
                buildSectionListData<ItemT, SectionListData<ItemT, SectionT>>({
                    ItemSeparatorComponent,
                    keyExtractor,
                    renderSectionFooter,
                    renderSectionHeader,
                    SectionSeparatorComponent,
                    sections,
                    stickySectionHeadersEnabled: !horizontal && stickySectionHeadersEnabled,
                }),
            [
                sections,
                extraData,
                renderSectionHeader,
                renderSectionFooter,
                ItemSeparatorComponent,
                SectionSeparatorComponent,
                stickySectionHeadersEnabled,
                keyExtractor,
                horizontal,
            ],
        );

        const { data, sectionMeta, stickyHeaderIndices } = flattened;

        const handleGetFixedItemSize = React.useCallback(
            (item: SectionListFlatItem<ItemT, SectionT>) => getFixedItemSize?.(getSectionListItemInfo(item)),
            [getFixedItemSize],
        );

        const handleViewableItemsChanged = React.useMemo(() => {
            if (!onViewableItemsChanged) return undefined;
            return ({
                viewableItems,
                changed,
                start,
                end,
                startBuffered,
                endBuffered,
            }: OnViewableItemsChangedInfo<FlatSectionListItem<ItemT, SectionListData<ItemT, SectionT>>>) => {
                const mapToken = (
                    token: ViewToken<FlatSectionListItem<ItemT, SectionListData<ItemT, SectionT>>>,
                ): SectionListViewToken<ItemT, SectionT> | null => {
                    if (token.item.kind !== "item") return null;
                    return {
                        index: token.item.itemIndex,
                        isViewable: token.isViewable,
                        item: token.item.item,
                        key: token.key,
                        section: token.item.section,
                    };
                };

                const mappedViewable = viewableItems.map(mapToken).filter(Boolean) as Array<
                    SectionListViewToken<ItemT, SectionT>
                >;
                const mappedChanged = changed.map(mapToken).filter(Boolean) as Array<
                    SectionListViewToken<ItemT, SectionT>
                >;

                onViewableItemsChanged({
                    changed: mappedChanged,
                    end,
                    endBuffered,
                    start,
                    startBuffered,
                    viewableItems: mappedViewable,
                });
            };
        }, [onViewableItemsChanged]);

        const renderItem = React.useCallback(
            ({ item }: LegendListRenderItemProps<SectionListFlatItem<ItemT, SectionT>>) => {
                if (item.kind === "item-separator" || item.kind === "section-separator") {
                    const component =
                        item.kind === "item-separator"
                            ? (item.section.ItemSeparatorComponent ?? ItemSeparatorComponent)
                            : SectionSeparatorComponent;
                    if (!component) return null;
                    return (
                        <SectionListSeparator
                            component={component}
                            info={getSeparatorInfo(item)}
                            leadingKey={item.leadingKey}
                            trailingKey={item.trailingKey}
                            updates={separatorUpdates}
                        />
                    );
                }
                const info = getSectionListItemInfo(item, separatorUpdates);
                switch (info.type) {
                    case "header":
                        return renderSectionHeader ? renderSectionHeader(info) : null;
                    case "footer":
                        return renderSectionFooter ? renderSectionFooter(info) : null;
                    case "item": {
                        const render =
                            (info.section.renderItem as SectionListProps<ItemT, SectionT>["renderItem"]) ??
                            renderItemProp;
                        return render ? render(info) : null;
                    }
                    default:
                        return null;
                }
            },
            [
                ItemSeparatorComponent,
                SectionSeparatorComponent,
                renderItemProp,
                renderSectionFooter,
                renderSectionHeader,
                separatorUpdates,
            ],
        );

        const scrollToLocation = React.useCallback(
            ({
                sectionIndex,
                itemIndex,
                viewOffset,
                viewPosition,
                viewPositionFallback,
                animated,
            }: SectionListScrollParams) => {
                const meta = sectionMeta[sectionIndex];
                if (!meta) return;
                const target = itemIndex === -1 ? (meta.header ?? meta.items[0] ?? meta.footer) : meta.items[itemIndex];
                if (target === undefined) return;

                legendListRef.current?.scrollToIndex({
                    animated,
                    index: target,
                    viewOffset,
                    viewPosition,
                    viewPositionFallback,
                });
            },
            [sectionMeta],
        );

        React.useImperativeHandle(
            ref,
            () => ({
                ...(legendListRef.current as LegendListRef),
                scrollToLocation,
            }),
            [scrollToLocation],
        );

        return (
            <LegendList
                {...restProps}
                columnWrapperStyle={undefined}
                data={data}
                getFixedItemSize={getFixedItemSize ? handleGetFixedItemSize : undefined}
                getItemType={(item) => item.kind}
                keyExtractor={(item) => item.key}
                numColumns={1}
                onViewableItemsChanged={handleViewableItemsChanged}
                ref={legendListRef}
                renderItem={renderItem}
                stickyHeaderIndices={!horizontal ? stickyHeaderIndices : undefined}
            />
        );
    }),
);
