import type * as React from "react";

import type { DataSource, IndexedDataSource, ListDataSource } from "@legendapp/list/data-source";
import type { LegendListListenerType, ListenerTypeValueMap } from "@/state/state";
import type { LegendListArrayDataModeProps, LegendListDataSourceRenderItemProps as Row } from "@/types.base";

export type {
    DataSource as LegendListDataSource,
    IndexedDataSource as LegendListIndexedDataSource,
} from "@legendapp/list/data-source";

export type LegendListDataSourceRenderItemProps<
    T,
    K extends string | number | undefined = string | number | undefined,
    S extends ListDataSource<T> = DataSource<T>,
> = Omit<Row<T, K>, "dataSource"> & { dataSource: S };

export type LegendListDataSourceModeProps<
    T,
    K extends string | undefined,
    S extends ListDataSource<T> = DataSource<T>,
> = {
    data?: never;
    children?: never;
    dataSource: S;
    renderItem: (info: LegendListDataSourceRenderItemProps<T, K, S>) => React.ReactNode;
};

export type LegendListDataMode<T, K extends string | undefined = string | undefined> =
    | LegendListArrayDataModeProps<T, K>
    | LegendListDataSourceModeProps<T, K>
    | LegendListDataSourceModeProps<T, K, IndexedDataSource<T>>;

export type CollectionProps<P, T, K extends string | undefined, S extends ListDataSource<T> = DataSource<T>> = Omit<
    P,
    "dataSource" | "renderItem"
> &
    LegendListDataSourceModeProps<T, K, S>;

type ViewportSignal = Exclude<
    LegendListListenerType,
    "lastItemKeys" | "lastPositionUpdate" | "numContainers" | "numContainersPooled"
>;

export type ViewportState<S> = Omit<S, "listen"> & {
    listen<K extends ViewportSignal>(name: K, callback: (value: ListenerTypeValueMap[K]) => void): () => void;
};

export type ViewportRef<R, S> = Omit<R, "getState" | "scrollToKey"> & {
    getState(): ViewportState<S>;
    /** Looks up the key on the next list commit. Missing keys resolve without scrolling. */
    scrollToKey: import("@/types.base").LegendListRef["scrollToKey"];
};
