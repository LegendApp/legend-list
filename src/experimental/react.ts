import type * as React from "react";

import type { IndexedDataSource, ListDataSource } from "@legendapp/list/data-source";
import type {
    LegendListProps,
    LegendListRef as Ref,
    LegendListDataSourceProps as SourceProps,
    LegendListState as State,
} from "@/types.web";
import type { ViewportRef, ViewportState } from "./collectionTypes";
import { LegendList as List } from "./LegendList";

export type * from "@/types.web";
export type {
    LegendListDataMode,
    LegendListDataSource,
    LegendListDataSourceModeProps,
    LegendListDataSourceRenderItemProps,
    LegendListIndexedDataSource,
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
    S extends ListDataSource<T> = ListDataSource<T>,
> = SourceProps<T, K, S> & { keyExtractor?: never };
export type LegendListDataSourceComponent = <T = any, S extends ListDataSource<T> = ListDataSource<T>>(
    props: LegendListDataSourceProps<T, string | undefined, S> & React.RefAttributes<LegendListRef>,
) => React.ReactElement | null;
export type LegendListIndexedDataSourceComponent = <T = any>(
    props: LegendListDataSourceProps<T, string | undefined, IndexedDataSource<T>> & React.RefAttributes<LegendListRef>,
) => React.ReactElement | null;
export const LegendList = List as LegendListDataSourceComponent & LegendListComponent;
