import { LegendListRuntime, internal as sharedInternal } from "@/entrypoints/shared";
import type { LegendListComponent, LegendListDataSourceComponent } from "@/types.react-native";
export const LegendList = LegendListRuntime as LegendListDataSourceComponent & LegendListComponent;

/** @internal */
export const internal = sharedInternal;

export { createDataSource, type DataSource, type DataSourceOptions, useDataSource } from "@/data-source";
export {
    useAdaptiveRender,
    useAdaptiveRenderChange,
    useIsLastItem,
    useListScrollSize,
    useRecyclingEffect,
    useRecyclingState,
    useSyncLayout,
    useViewability,
    useViewabilityAmount,
} from "@/entrypoints/shared";
export type { DataSourceMutationBatch, DataSourceOperation } from "@/types.base";
export * from "@/types.react-native";
