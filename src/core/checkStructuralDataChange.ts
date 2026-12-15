import type { InternalState } from "@/types.internal";

export function checkStructuralDataChange(
    state: InternalState,
    dataProp: readonly unknown[],
    previousData: readonly unknown[] | undefined,
) {
    state.pendingDataComparison = undefined;

    if (!previousData || !dataProp || dataProp.length !== previousData.length) {
        return true;
    }

    const {
        idCache,
        props: { itemsAreEqual, keyExtractor },
    } = state;
    const slots = Object.keys(idCache);
    if (!slots.length) return true;
    for (const key of slots) {
        const i = Number(key);
        if (!Number.isInteger(i) || i >= dataProp.length || dataProp[i] === previousData[i]) continue;
        if (
            !keyExtractor ||
            !itemsAreEqual ||
            (idCache[i] ?? keyExtractor(previousData[i], i)) !== keyExtractor(dataProp[i], i)
        )
            return true;
        const equal = itemsAreEqual(previousData[i], dataProp[i], i, dataProp);
        state.pendingDataComparison ??= { byIndex: [], nextData: dataProp, previousData };
        state.pendingDataComparison.byIndex[i] = equal ? 1 : 2;
        if (!equal) return true;
    }
    state.pendingDataComparison = undefined;
    // Fixed seeks can also resolve sizes without creating keys.
    const store = state.layoutStoreRuntime?.store;
    return !!(
        state.props.getFixedItemSize &&
        store &&
        !store.everyKnownIndex((i) => previousData[i] === dataProp[i] || idCache[i] !== undefined)
    );
}

// Structural checks and mounted slots can both inspect the same item during one commit.
export function getDataComparison(state: InternalState, data: readonly unknown[]) {
    const { previousData, pendingDataComparison: existing } = state;
    if (!previousData) return;
    if (existing?.previousData === previousData && existing.nextData === data) return existing;
    state.pendingDataComparison = { byIndex: [], nextData: data, previousData };
    return state.pendingDataComparison;
}
