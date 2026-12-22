import type * as React from "react";

import type { DataSource } from "@/data-source";
import type {
    LegendListProps,
    LegendListRef as Ref,
    LegendListDataSourceProps as SourceProps,
    LegendListState as State,
} from "@/types.web";
import type {
    LegendListDataSource,
    LegendListDataSourceModeProps,
    ViewportRef,
    ViewportState,
} from "./collectionTypes";
import { LegendList as List } from "./LegendList";

export type * from "@/types.web";
export type {
    DataSourceMutationBatch,
    DataSourceOperation,
    LegendListDataMode,
    LegendListDataSource,
    LegendListDataSourceModeProps,
    LegendListDataSourceRenderItemProps,
} from "./collectionTypes";
export * from "./LegendList";

export type LegendListState = ViewportState<State>;
export type LegendListRef = ViewportRef<Ref, State>;
export type LegendListComponent = <T = any>(
    props: LegendListProps<T> & React.RefAttributes<LegendListRef>,
) => React.ReactElement | null;

export type LegendListDataSourceProps<
    T = any,
    K extends string | undefined = string | undefined,
    S extends LegendListDataSource<T> = LegendListDataSource<T>,
> = Omit<SourceProps<T, K>, "dataSource" | "renderItem" | "keyExtractor"> & LegendListDataSourceModeProps<T, K, S>;
export type LegendListDataSourceComponent = {
    <T = any>(
        props: LegendListDataSourceProps<T, string | undefined, DataSource<T>> & React.RefAttributes<LegendListRef>,
    ): React.ReactElement | null;
    <T = any>(props: LegendListDataSourceProps<T> & React.RefAttributes<LegendListRef>): React.ReactElement | null;
};
export const LegendList = List as LegendListDataSourceComponent & LegendListComponent;

export { createDataSource, type DataSource, type DataSourceOptions, useDataSource } from "@/data-source";
