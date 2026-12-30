import * as React from "react";

import { masonryGeometry } from "./MasonryLayout";

export type MasonryProps<P extends { data?: unknown; renderItem?: unknown }> = Omit<
    P,
    | "children"
    | "horizontal"
    | "overrideItemLayout"
    | "stickyHeaderIndices"
    | "stickyHeaderConfig"
    | "synchronous"
    | "ItemSeparatorComponent"
    | "anchoredEndSpace"
> &
    Required<Pick<P, "data" | "renderItem">>;

export function createMasonry(List: React.ElementType) {
    return React.forwardRef(function MasonryList({ numColumns = 2, ...props }: { numColumns?: number }, ref) {
        return React.createElement(List, { ...props, layoutInternal: masonryGeometry, numColumns, ref });
    });
}
