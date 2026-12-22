// biome-ignore lint/style/useImportType: Leaving this out makes it crash in some environments
import * as React from "react";
import { Animated } from "react-native";

import type { DataSource } from "@legendapp/list/react-native";
import {
    LegendList,
    type LegendListDataSourceProps,
    type LegendListProps,
    type LegendListRef,
} from "@legendapp/list/react-native";

// Animated infers only the last overload and recursively maps objects. Keep row data and
// source handles intact while still accepting animated view props.
type AnimatedProps<P extends { data?: unknown; dataSource?: unknown }> = Animated.AnimatedProps<
    Omit<P, "data" | "dataSource"> & React.RefAttributes<LegendListRef>
> &
    Pick<P, "data" | "dataSource">;

const AnimatedLegendList = Animated.createAnimatedComponent(LegendList) as Pick<React.FC, keyof React.FC> & {
    <T>(
        props: AnimatedProps<LegendListDataSourceProps<T, string | undefined, DataSource<T>>>,
    ): React.ReactElement | null;
    <T>(props: AnimatedProps<LegendListDataSourceProps<T>>): React.ReactElement | null;
    <T>(props: AnimatedProps<LegendListProps<T>>): React.ReactElement | null;
};

export { AnimatedLegendList };
