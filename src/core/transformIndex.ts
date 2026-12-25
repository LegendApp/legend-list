import type { DataSourceOperation } from "@/types.base";

export function transformIndex(index: number, op: DataSourceOperation, dropInvalid: boolean) {
    if (op.type === "move") {
        const { from, to, count } = op;
        if (index >= from && index < from + count) return to + index - from;
        const afterRemoval = index >= from + count ? index - count : index;
        return afterRemoval >= to ? afterRemoval + count : afterRemoval;
    }
    if (
        dropInvalid &&
        op.type === "update" &&
        op.layout === "invalidate" &&
        index >= op.index &&
        index < op.index + op.count
    )
        return -1;
    if (op.type !== "splice" || index < op.index) return index;
    if (index >= op.index + op.deleteCount) return index + op.insertCount - op.deleteCount;
    // A target can land in a replacement slot. The old key cannot.
    return dropInvalid ? -1 : Math.min(index, op.index + Math.max(0, op.insertCount - 1));
}
