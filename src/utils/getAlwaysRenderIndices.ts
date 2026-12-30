import type { IndexedData } from "@/core/IndexedData";
import type { AlwaysRenderConfig } from "@/types.base";

const toCount = (value = 0) => (Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0);

export function getAlwaysRenderIndices<ItemT>(
    config: AlwaysRenderConfig | undefined,
    data: IndexedData<ItemT>,
    anchorIndex = -1,
): number[] {
    if (!config && anchorIndex < 0) return [];
    const length = data.getLength();
    if (!length) return [];

    const result = new Set<number>();
    const top = Math.min(length, toCount(config?.top));
    const bottom = length - toCount(config?.bottom);
    const tail = anchorIndex >= 0 ? Math.min(bottom, Math.floor(anchorIndex)) : bottom;
    for (let i = 0; i < top; i++) result.add(i);
    for (let i = Math.max(top, tail); i < length; i++) result.add(i);

    if (config?.indices) {
        for (const index of config.indices) {
            if (Number.isFinite(index) && index >= 0 && index < length) result.add(Math.floor(index));
        }
    }

    if (config?.keys?.length) {
        const keys = new Set(config.keys);
        if (data.source?.getIndex) {
            for (const key of keys) {
                const index = data.getIndex(key, length);
                if (index !== undefined) result.add(index);
            }
        } else {
            for (let i = 0; i < length && keys.size; i++) {
                const key = data.getKey(i);
                if (keys.has(key)) {
                    result.add(i);
                    keys.delete(key);
                }
            }
        }
    }

    return Array.from(result).sort((a, b) => a - b);
}
