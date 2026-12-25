import type { PrefixLayoutStore } from "../../src/core/PrefixLayoutStore";
import { RowLayoutStore } from "../../src/core/RowLayoutStore";

// Include zero-height measurements when checking the aggregate after a mutation.
export function measuredAverage(store: PrefixLayoutStore | RowLayoutStore) {
    // biome-ignore lint/complexity/useLiteralKeys: Inspect internal totals without exposing test APIs.
    const samples = store instanceof RowLayoutStore ? store["samples"] : store["root"];
    return samples?.count ? samples.sum / samples.count : undefined;
}
