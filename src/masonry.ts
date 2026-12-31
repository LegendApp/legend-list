import type * as React from "react";

import { LegendList, type LegendListProps, type LegendListRef } from "@legendapp/list/react-native";
import { createMasonry, type MasonryProps } from "./viewport/createMasonry";

export type MasonryListProps<T> = MasonryProps<LegendListProps<T>>;
export const MasonryList = createMasonry(LegendList) as <T>(
    props: MasonryListProps<T> & React.RefAttributes<LegendListRef>,
) => React.ReactElement | null;
