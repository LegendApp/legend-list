import type React from "react";

import { getDataItem } from "@/core/IndexedData";
import { Signal } from "@/state/Signal";
import { peek$, type StateContext } from "@/state/state";
import { isNullOrUndefined } from "@/utils/helpers";

export function getRenderedItem(
    ctx: StateContext,
    key: string,
    containerId: number,
    onReadIndex?: () => void,
    committedState = ctx.state,
) {
    const state = ctx.state;
    if (!state) {
        return null;
    }
    if (!state.props.dataSource && !state.props.data) {
        throw new TypeError("LegendList data is unavailable");
    }

    const { indexByKey, props } = state;
    const { getItemType, renderItem } = props;
    const metadata = state.containerSlots[containerId]?.item;
    // The source may have changed again before a queued row render runs.
    const assigned =
        metadata && (metadata.dataSource || metadata.dataChangeEpoch !== state.dataChangeEpoch) ? metadata : undefined;
    const { data, dataSource } = assigned ?? props;
    const index = metadata?.itemIndex ?? indexByKey.get(key);
    if (index === undefined || (dataSource && (!assigned || indexByKey.get(key) !== index))) return null;

    let renderedItem: React.ReactNode = null;
    const extraData = peek$(ctx, Signal.extraData);
    const item = assigned ? assigned.itemData : getDataItem(state, index);
    const shouldRender = !!dataSource || !isNullOrUndefined(item);
    if (renderItem && shouldRender) {
        const type = assigned
            ? (assigned.itemType ?? "")
            : item !== undefined && getItemType
              ? (getItemType(item, index) ?? "")
              : "";
        let isRendering = true;
        const sharedItemProps = {
            extraData,
            // Reads after render, such as in event handlers, see the item's current index.
            get index() {
                onReadIndex?.();
                return isRendering ? index : (committedState.indexByKey.get(key) ?? index);
            },
            item,
            type,
        };
        const itemProps = Object.assign(sharedItemProps, dataSource ? { dataSource } : { data });

        renderedItem = renderItem(itemProps) as React.ReactNode;
        isRendering = false;
        return { index, item, renderedItem, type };
    }

    return { index, item, renderedItem };
}
