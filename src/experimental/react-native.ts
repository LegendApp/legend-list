import type * as React from "react";

import type { DataSource, IndexedDataSource, ListDataSource } from "@legendapp/list/data-source";
import type {
    LegendListProps,
    LegendListRef as Ref,
    LegendListDataSourceProps as SourceProps,
    LegendListState as State,
} from "@/types.react-native";
import type { CollectionProps, ViewportRef, ViewportState } from "./collectionTypes";
import { LegendList as List } from "./LegendList.native";

export type * from "@/types.react-native";
export type {
    LegendListDataMode,
    LegendListDataSource,
    LegendListDataSourceModeProps,
    LegendListDataSourceRenderItemProps,
    LegendListIndexedDataSource,
} from "./collectionTypes";
export * from "./LegendList.native";
export type LegendListState = ViewportState<State>;
export type LegendListRef = ViewportRef<Ref, State>;
export type LegendListComponent = <T = any>(
    props: LegendListProps<T> & React.RefAttributes<LegendListRef>,
) => React.ReactElement | null;

export type LegendListDataSourceProps<
    T = any,
    K extends string | undefined = string | undefined,
    S extends ListDataSource<T> = DataSource<T>,
> = CollectionProps<SourceProps<T, K>, T, K, S>;
export type LegendListDataSourceComponent = <T = any>(
    props: LegendListDataSourceProps<T> & React.RefAttributes<LegendListRef>,
) => React.ReactElement | null;
export type LegendListIndexedDataSourceComponent = <T = any>(
    props: LegendListDataSourceProps<T, string | undefined, IndexedDataSource<T>> & React.RefAttributes<LegendListRef>,
) => React.ReactElement | null;
export const LegendList = List as LegendListDataSourceComponent &
    LegendListIndexedDataSourceComponent &
    LegendListComponent;
