import type { LegendListDataSource } from "@/types.base";
import type { InternalState } from "@/types.internal";

export type IndexedData<ItemT> = ArrayDataAdapter<ItemT> | DataSourceAdapter<ItemT>;

export class ArrayDataAdapter<ItemT> {
    declare readonly source?: undefined;

    constructor(
        readonly array: readonly ItemT[],
        readonly keyExtractor?: (item: ItemT, index: number) => string,
    ) {}

    getItem(index: number) {
        return index >= 0 && index < this.array.length ? this.array[index] : undefined;
    }

    getKey(index: number) {
        return this.keyExtractor ? this.keyExtractor(this.array[index]!, index) : (index as unknown as string);
    }

    getLength() {
        return this.array.length;
    }
}

export class DataSourceAdapter<ItemT> {
    declare readonly array?: undefined;
    subscription?: { length: number; revision: number; stop: () => void };

    constructor(readonly source: LegendListDataSource<ItemT>) {}

    getRevision() {
        return this.subscription?.revision ?? this.source.getRevision();
    }

    getIndex(key: string, length: number) {
        const index = this.source.getIndex?.(key);
        if (
            index !== undefined &&
            Number.isInteger(index) &&
            index >= 0 &&
            index < length &&
            this.getKey(index) === key
        ) {
            return index;
        }
    }

    getItem(index: number) {
        return index >= 0 && index < this.getLength() ? this.source.getItem(index) : undefined;
    }

    getKey(index: number) {
        return this.source.getKey(index);
    }

    getLength() {
        return this.subscription?.length ?? this.source.getLength();
    }
}

// Resolve once with the next props. Span caches depend on stable identity across unrelated renders.
export function resolveIndexedData<ItemT>(
    previous: IndexedData<ItemT> | undefined,
    data: readonly ItemT[],
    dataSource: LegendListDataSource<ItemT> | undefined,
    keyExtractor?: (item: ItemT, index: number) => string,
): IndexedData<ItemT> {
    if (dataSource) {
        return previous?.source === dataSource ? previous : new DataSourceAdapter(dataSource);
    }
    return previous?.array === data && previous.keyExtractor === keyExtractor
        ? previous
        : new ArrayDataAdapter(data, keyExtractor);
}

export function getDataItem(state: InternalState, index: number, containerId?: number) {
    const data = state.indexedData;
    // Sources can return a distinct object per read. Notifications publish
    // changes to the slot before the next layout and revoke it on reset.
    if (containerId !== undefined && data.source) {
        const item = state.containerSlots[containerId]?.item;
        if (
            item?.dataSource === data.source &&
            item.itemIndex === index &&
            (item.dataChangeEpoch === state.dataChangeEpoch || state.dataSourceChange?.batches)
        )
            return item.itemData;
    }
    return data.getItem(index);
}

export function getDataKey(state: InternalState, index: number) {
    return state.indexedData.getKey(index);
}

export function getDataLength(state: InternalState) {
    return state.indexedData.getLength();
}

export function findIndexForKey(state: InternalState, key: string) {
    const data = state.indexedData;
    const length = data.getLength();
    const prepared = state.indexByKey.get(key);
    if (prepared !== undefined && prepared < length && data.getKey(prepared) === key) {
        return prepared;
    }
    if (data.source) return data.getIndex(key, length);
    if (!data.keyExtractor) {
        const index = Number(key);
        return Number.isInteger(index) && String(index) === key && index >= 0 && index < length ? index : undefined;
    }
    for (let index = 0; index < length; index++) {
        if (data.getKey(index) === key) return index;
    }
}
