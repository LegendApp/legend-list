import { getDataComparison } from "@/core/checkStructuralDataChange";
import { getDataKey } from "@/core/IndexedData";
import type { InternalState } from "@/types.internal";

export function shouldMaintainScrollAtEndOnDataChange(state: InternalState, didColumnsChange = state.didColumnsChange) {
    const {
        previousData,
        props: { data, keyExtractor, maintainScrollAtEnd },
    } = state;
    const onDataChange = maintainScrollAtEnd?.onDataChange;
    if (didColumnsChange || !onDataChange) return false;
    if (onDataChange !== "append") return true;
    if (!previousData || data.length <= previousData.length) return false;

    // Anchor resolution, end preparation and the final command share this comparison.
    const comparison = getDataComparison(state, data)!;
    comparison.isAppend ??= previousData.every(
        (item, index) => item === data[index] || (keyExtractor?.(item, index) ?? index) === getDataKey(state, index),
    );
    return comparison.isAppend;
}
