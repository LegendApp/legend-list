import type {
    LegendListComponent,
    LegendListRef,
    LegendListDataSourceProps as SourceProps,
} from "@/types.react-native";
import type { CollectionProps } from "./collectionTypes";
import { LegendList as List } from "./LegendList.native";

export type * from "@/types.react-native";
export type {
    LegendListDataMode,
    LegendListDataSource,
    LegendListDataSourceModeProps,
    LegendListDataSourceRenderItemProps,
} from "./collectionTypes";
export * from "./LegendList.native";
export type LegendListDataSourceProps<T = any, K extends string | undefined = string | undefined> = CollectionProps<
    SourceProps<T, K>,
    T,
    K
>;
export type LegendListDataSourceComponent = <T = any>(
    props: LegendListDataSourceProps<T> & React.RefAttributes<LegendListRef>,
) => React.ReactElement | null;
export const LegendList = List as LegendListDataSourceComponent & LegendListComponent;
