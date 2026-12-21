import type { ListDataSource } from "@legendapp/list/data-source";
import type { LegendListListenerType, ListenerTypeValueMap } from "@/state/state";
import type {
    LegendListArrayDataModeProps,
    LegendListDataSourceModeProps as Mode,
    LegendListDataSourceRenderItemProps as Row,
} from "@/types.base";

export type {
    IndexedDataSource as LegendListIndexedDataSource,
    ListDataSource as LegendListDataSource,
} from "@legendapp/list/data-source";

export type LegendListDataSourceRenderItemProps<
    T,
    K extends string | number | undefined = string | number | undefined,
    S extends ListDataSource<T> = ListDataSource<T>,
> = Row<T, K, S>;

export type LegendListDataSourceModeProps<
    T,
    K extends string | undefined,
    S extends ListDataSource<T> = ListDataSource<T>,
> = Mode<T, K, S> & { keyExtractor?: never };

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
