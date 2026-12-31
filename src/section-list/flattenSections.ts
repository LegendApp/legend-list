import type * as React from "react";
import type { SectionBase } from "react-native";

type SectionListData<ItemT, SectionT> = SectionBase<ItemT, SectionT> & SectionT;

export type SectionListSeparatorProps<ItemT, SectionT> = {
    highlighted: boolean;
    leadingItem?: ItemT;
    leadingSection?: SectionListData<ItemT, SectionT>;
    section: SectionListData<ItemT, SectionT>;
    trailingItem?: ItemT;
    trailingSection?: SectionListData<ItemT, SectionT>;
};

export type SectionHeaderItem<SectionT> = {
    kind: "header";
    key: string;
    section: SectionT;
    sectionIndex: number;
};

export type SectionFooterItem<SectionT> = {
    kind: "footer";
    key: string;
    section: SectionT;
    sectionIndex: number;
};

export type SectionBodyItem<ItemT, SectionT> = {
    kind: "item";
    key: string;
    section: SectionT;
    sectionIndex: number;
    item: ItemT;
    itemIndex: number;
    absoluteItemIndex: number;
};

type SeparatorKeys = {
    leadingKey?: string;
    trailingKey?: string;
};

export type SectionItemSeparator<ItemT, SectionT> = SeparatorKeys & {
    kind: "item-separator";
    key: string;
    section: SectionT;
    sectionIndex: number;
    leadingItem: ItemT;
    leadingItemIndex: number;
    trailingItem?: ItemT;
};

export type SectionSeparator<SectionT> = SeparatorKeys & {
    kind: "section-separator";
    key: string;
    leadingSection: SectionT;
    leadingSectionIndex: number;
    trailingSection?: SectionT;
};

export type FlatSectionListItem<ItemT, SectionT> =
    | SectionHeaderItem<SectionT>
    | SectionFooterItem<SectionT>
    | SectionBodyItem<ItemT, SectionT>
    | SectionItemSeparator<ItemT, SectionT>
    | SectionSeparator<SectionT>;

export type SectionMeta = {
    header?: number;
    footer?: number;
    items: number[];
};

export type BuildSectionListDataResult<ItemT, SectionT> = {
    data: Array<FlatSectionListItem<ItemT, SectionT>>;
    sectionMeta: SectionMeta[];
    stickyHeaderIndices: number[];
};

type BuildSectionListDataOptions<ItemT, SectionT> = {
    sections: ReadonlyArray<SectionListData<ItemT, SectionT>>;
    renderSectionHeader?:
        | ((info: { section: SectionListData<ItemT, SectionT> }) => React.ReactElement | null)
        | undefined;
    renderSectionFooter?:
        | ((info: { section: SectionListData<ItemT, SectionT> }) => React.ReactElement | null)
        | undefined;
    ItemSeparatorComponent?: React.ComponentType<any> | null | undefined;
    SectionSeparatorComponent?: React.ComponentType<any> | React.ReactElement | null | undefined;
    stickySectionHeadersEnabled: boolean | undefined;
    keyExtractor?: (item: ItemT, index: number) => string;
};

const defaultKeyExtractor = (item: any, index: number) => {
    const key = item?.key ?? item?.id;
    return key != null ? String(key) : String(index);
};

const getSectionKey = <ItemT, SectionT>(section: SectionListData<ItemT, SectionT>, sectionIndex: number) =>
    section.key ?? `section-${sectionIndex}`;

export function buildSectionListData<ItemT, SectionT>({
    sections,
    renderSectionHeader,
    renderSectionFooter,
    ItemSeparatorComponent,
    SectionSeparatorComponent,
    stickySectionHeadersEnabled,
    keyExtractor = defaultKeyExtractor,
}: BuildSectionListDataOptions<ItemT, SectionT>): BuildSectionListDataResult<ItemT, SectionT> {
    const data: Array<FlatSectionListItem<ItemT, SectionT>> = [];
    const sectionMeta: SectionMeta[] = [];
    const stickyHeaderIndices: number[] = [];
    let absoluteItemIndex = 0;
    let pendingSeparator: SectionItemSeparator<ItemT, SectionT> | SectionSeparator<SectionT> | undefined;

    for (let sectionIndex = 0; sectionIndex < sections.length; sectionIndex++) {
        const section = sections[sectionIndex];
        const items = section.data ?? [];
        const meta: SectionMeta = { items: [] };
        const sectionKey = getSectionKey(section, sectionIndex);

        const hasHeader = typeof renderSectionHeader === "function";
        const hasFooter = typeof renderSectionFooter === "function";
        const hasItemSeparator = Boolean(ItemSeparatorComponent || section.ItemSeparatorComponent);
        const hasSectionSeparator = Boolean(SectionSeparatorComponent);

        if (hasHeader) {
            const headerIndex = data.length;
            data.push({
                key: `${sectionKey}:header`,
                kind: "header",
                section,
                sectionIndex,
            });
            meta.header = headerIndex;
            if (stickySectionHeadersEnabled) {
                stickyHeaderIndices.push(headerIndex);
            }
        }

        let itemKey: string | undefined;
        for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
            const item = items[itemIndex] as ItemT;
            const itemKeyExtractor = section.keyExtractor ?? keyExtractor;
            itemKey = `${sectionKey}:item:${itemKeyExtractor(item, itemIndex)}`;

            // Link separators as item keys become available, skipping section headers and footers.
            if (pendingSeparator) {
                pendingSeparator.trailingKey = itemKey;
                pendingSeparator = undefined;
            }

            data.push({
                absoluteItemIndex: absoluteItemIndex++,
                item,
                itemIndex,
                key: itemKey,
                kind: "item",
                section,
                sectionIndex,
            });
            meta.items.push(data.length - 1);

            if (hasItemSeparator && itemIndex < items.length - 1) {
                pendingSeparator = {
                    key: `${sectionKey}:separator:${itemIndex}`,
                    kind: "item-separator",
                    leadingItem: item,
                    leadingItemIndex: itemIndex,
                    leadingKey: itemKey,
                    section,
                    sectionIndex,
                    trailingItem: items[itemIndex + 1] as ItemT,
                };
                data.push(pendingSeparator);
            }
        }

        if (hasFooter) {
            data.push({
                key: `${sectionKey}:footer`,
                kind: "footer",
                section,
                sectionIndex,
            });
            meta.footer = data.length - 1;
        }

        const isLastSection = sectionIndex === sections.length - 1;
        if (hasSectionSeparator && !isLastSection) {
            pendingSeparator = {
                key: `${sectionKey}:section-separator`,
                kind: "section-separator",
                leadingKey: itemKey,
                leadingSection: section,
                leadingSectionIndex: sectionIndex,
                trailingSection: sections[sectionIndex + 1],
            };
            data.push(pendingSeparator);
        }

        sectionMeta.push(meta);
    }

    return { data, sectionMeta, stickyHeaderIndices };
}
