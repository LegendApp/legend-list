import type { DataSource } from "@legendapp/list/data-source";
import type { LegendListArrayDataModeProps, LegendListDataSourceRenderItemProps as Row } from "@/types.base";

export type { DataSource as LegendListDataSource } from "@legendapp/list/data-source";

export type LegendListDataSourceRenderItemProps<
    T,
    K extends string | number | undefined = string | number | undefined,
> = Omit<Row<T, K>, "dataSource"> & { dataSource: DataSource<T> };

export type LegendListDataSourceModeProps<T, K extends string | undefined> = {
    data?: never;
    children?: never;
    dataSource: DataSource<T>;
    renderItem: (info: LegendListDataSourceRenderItemProps<T, K>) => React.ReactNode;
};

export type LegendListDataMode<T, K extends string | undefined = string | undefined> =
    | LegendListArrayDataModeProps<T, K>
    | LegendListDataSourceModeProps<T, K>;

export type CollectionProps<P, T, K extends string | undefined> = Omit<P, "dataSource" | "renderItem"> &
    LegendListDataSourceModeProps<T, K>;
