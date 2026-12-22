import type { LegendListListenerType, ListenerTypeValueMap } from "@/state/state";
import type {
    LegendListArrayDataModeProps,
    LegendListDataSource,
    LegendListDataSourceRenderItemProps as Row,
} from "@/types.base";

export type { DataSourceMutationBatch, DataSourceOperation, LegendListDataSource } from "@/types.base";

export type LegendListDataSourceRenderItemProps<
    T,
    K extends string | number | undefined = string | number | undefined,
    S extends LegendListDataSource<T> = LegendListDataSource<T>,
> = Omit<Row<T, K>, "dataSource"> & { dataSource: S };

export interface LegendListDataSourceModeProps<
    T,
    K extends string | undefined,
    S extends LegendListDataSource<T> = LegendListDataSource<T>,
> {
    children?: never;
    data?: never;
    keyExtractor?: never;
    dataSource: S;
    renderItem: (props: LegendListDataSourceRenderItemProps<T, K, S>) => React.ReactNode;
}

export type LegendListDataMode<T, K extends string | undefined = string | undefined> =
    | LegendListArrayDataModeProps<T, K>
    | LegendListDataSourceModeProps<T, K>;

type ViewportSignal = Exclude<LegendListListenerType, "lastPositionUpdate" | "numContainers" | "numContainersPooled">;

export type ViewportState<S> = Omit<S, "listen"> & {
    listen<K extends ViewportSignal>(name: K, callback: (value: ListenerTypeValueMap[K]) => void): () => void;
};

export type ViewportRef<R, S> = Omit<R, "getState" | "scrollToKey"> & {
    getState(): ViewportState<S>;
    /** Looks up the key on the next list commit. Missing keys resolve without scrolling. */
    scrollToKey: import("@/types.base").LegendListRef["scrollToKey"];
};
