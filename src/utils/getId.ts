import type { InternalState } from "@/types.internal";

// Refresh the key even when the index was cached before a data change.
export function getId(state: InternalState, index: number): string {
    if (!state.props.dataSource && !state.props.data) {
        return "";
    }

    const data = state.indexedData;
    const id = (index < data.getLength() ? data.getKey(index) : null) as string;
    state.idCache[index] = id;
    return id;
}
