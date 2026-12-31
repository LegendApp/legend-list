import type * as React from "react";

import type {
    LegendListProps,
    LegendListRef as Ref,
    LegendListDataSourceProps as SourceProps,
    LegendListState as State,
} from "@/types.react-native";
import type { LegendListDataSourceModeProps, ViewportRef, ViewportState } from "./viewport/collectionTypes";
import { LegendList as List } from "./viewport/LegendList.native";

export type * from "@/types.react-native";
export type {
    LegendListDataMode,
    LegendListDataSource,
    LegendListDataSourceModeProps,
    LegendListDataSourceRenderItemProps,
} from "./viewport/collectionTypes";
export * from "./viewport/LegendList.native";
export type LegendListState = ViewportState<State>;
export type LegendListRef = ViewportRef<Ref, State>;
export type LegendListComponent = <T = any>(
    props: LegendListProps<T> & React.RefAttributes<LegendListRef>,
) => React.ReactElement | null;

export type LegendListDataSourceProps<T = any, K extends string | undefined = string | undefined> = Omit<
    SourceProps<T, K>,
    "dataSource" | "renderItem" | "keyExtractor"
> &
    LegendListDataSourceModeProps<T, K>;
export type LegendListDataSourceComponent = <T = any>(
    props: LegendListDataSourceProps<T> & React.RefAttributes<LegendListRef>,
) => React.ReactElement | null;
export const LegendList = List as LegendListDataSourceComponent & LegendListComponent;

export { createDataSource, type DataSource, type DataSourceOptions, useDataSource } from "@/data-source";
