import type { DataSourceAdapter } from "@/core/IndexedData";
import type { DataSourceMutationBatch } from "@/types.base";

function isNonNegativeInteger(value: number) {
    return Number.isInteger(value) && value >= 0;
}

function isRangeValid(index: number, count: number, length: number) {
    return isNonNegativeInteger(index) && isNonNegativeInteger(count) && index + count <= length;
}

function validateDataSourceMutationBatch(
    revision: number,
    length: number,
    batch: DataSourceMutationBatch,
    previousRevision: number,
    previousLength: number,
) {
    if (batch.previousRevision !== previousRevision || batch.revision <= batch.previousRevision)
        return "revision sequence is invalid";
    if (batch.previousLength !== previousLength) return "previous length does not match the observed source";
    if (!isNonNegativeInteger(batch.length)) return "next length is invalid";
    if (revision !== batch.revision || length !== batch.length) return "batch does not match the readable source state";
    if (batch.operations.some((op) => op.type === "reset")) {
        return batch.operations.length === 1 ? undefined : "reset must be the only operation in a batch";
    }
    let nextLength = previousLength;
    for (const op of batch.operations) {
        if (op.type === "splice") {
            if (!isRangeValid(op.index, op.deleteCount, nextLength) || !isNonNegativeInteger(op.insertCount))
                return "splice range is invalid";
            nextLength = nextLength - op.deleteCount + op.insertCount;
        } else if (op.type === "move") {
            if (
                !isRangeValid(op.from, op.count, nextLength) ||
                !isNonNegativeInteger(op.to) ||
                op.to > nextLength - op.count
            )
                return "move range is invalid";
        } else if (op.type === "update" && !isRangeValid(op.index, op.count, nextLength)) {
            return "update range is invalid";
        }
    }
    if (nextLength !== length) return "operation lengths do not produce the declared next length";
}

export function observeDataSource(
    adapter: DataSourceAdapter<unknown>,
    receive: (batch: DataSourceMutationBatch, reason?: string) => void,
    initialLength: number,
    initialRevision: number,
) {
    if (adapter.subscription) return adapter.subscription.stop;
    const { source } = adapter;
    let revision = initialRevision;
    let unsubscribe: (() => void) | undefined;
    const current = {
        length: initialLength,
        stop() {
            if (adapter.subscription === current) {
                adapter.subscription = undefined;
                unsubscribe?.();
            }
        },
    };
    const sync = (batch?: DataSourceMutationBatch) => {
        if (adapter.subscription !== current) return;
        const previousLength = current.length;
        const previousRevision = revision;
        const length = source.getLength();
        const nextRevision = source.getRevision();
        // Item readers, including those called from a reset, use the same bounds as the observer.
        current.length = length;
        revision = nextRevision;
        if (batch) {
            receive(batch, validateDataSourceMutationBatch(revision, length, batch, previousRevision, previousLength));
        } else if (length !== previousLength || revision !== previousRevision) {
            receive(
                { length, operations: [{ type: "reset" }], previousLength, previousRevision, revision },
                "source changed before its subscription became active",
            );
        }
    };
    adapter.subscription = current;
    try {
        unsubscribe = source.subscribe(sync);
        // A source can notify and detach the listener inside subscribe.
        if (adapter.subscription === current) sync();
        else unsubscribe();
        return current.stop;
    } catch (error) {
        current.stop();
        throw error;
    }
}
