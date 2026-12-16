import type { LegendListComponent, LegendListRef, LegendListDataSourceProps as SourceProps } from "@/types.web";
import type { CollectionProps } from "./collectionTypes";
import { LegendList as List } from "./LegendList";

export type * from "@/types.web";
export type {
    LegendListDataMode,
    LegendListDataSource,
    LegendListDataSourceModeProps,
    LegendListDataSourceRenderItemProps,
} from "./collectionTypes";
export * from "./LegendList";

export type LegendListDataSourceProps<T = any, K extends string | undefined = string | undefined> = CollectionProps<
    SourceProps<T, K>,
    T,
    K
>;
export type LegendListDataSourceComponent = <T = any>(
    props: LegendListDataSourceProps<T> & React.RefAttributes<LegendListRef>,
) => React.ReactElement | null;
export const LegendList = List as LegendListDataSourceComponent & LegendListComponent;
