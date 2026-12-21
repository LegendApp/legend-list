import * as React from "react";

import type { DataSourceMutationBatch, DataSourceOperation, LegendListDataSource } from "@/types.base";

/** Stable reads over storage owned by the caller. Keys must also exist for unloaded rows. */
export type DataSourceOptions<T> = Pick<LegendListDataSource<T>, "getLength" | "getItem" | "getKey" | "getIndex">;

const inRange = (index: number, count: number, length: number) =>
    Number.isSafeInteger(index) && Number.isSafeInteger(count) && index >= 0 && count >= 0 && index + count <= length;

class Source<T> implements LegendListDataSource<T> {
    private revision = 0;
    private readonly listeners = new Set<(batch: DataSourceMutationBatch) => void>();
    private pending?: DataSourceOperation[];
    private length: number;
    private readonly storage: DataSourceOptions<T>;

    constructor(storage: DataSourceOptions<T>) {
        this.storage = storage;
        this.length = storage.getLength();
    }

    getRevision() {
        return this.revision;
    }

    subscribe(listener: (batch: DataSourceMutationBatch) => void) {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    getLength() {
        return this.length;
    }

    getItem(index: number) {
        return inRange(index, 1, this.length) ? this.storage.getItem(index) : undefined;
    }

    getKey(index: number) {
        if (!inRange(index, 1, this.length)) throw new RangeError("Invalid data source index");
        return this.storage.getKey(index);
    }

    getIndex(key: string) {
        if (this.storage.getIndex) {
            const index = this.storage.getIndex(key);
            return index !== undefined && inRange(index, 1, this.length) ? index : undefined;
        }
        for (let i = 0; i < this.length; i++) if (this.getKey(i) === key) return i;
        return undefined;
    }

    /** Notify after inserting rows into the underlying store. */
    insert(index: number, count = 1) {
        this.record({ deleteCount: 0, index, insertCount: count, type: "splice" });
    }

    /** Notify after deleting rows from the underlying store. */
    remove(index: number, count = 1) {
        this.record({ deleteCount: count, index, insertCount: 0, type: "splice" });
    }

    /** The destination index is measured after removing the moved range. */
    move(from: number, to: number, count = 1) {
        this.record({ count, from, to, type: "move" });
    }

    /** The keys must stay the same. Preserve layout only when the sizes are unchanged. */
    update(index: number, count = 1, layout: "invalidate" | "preserve" = "invalidate") {
        this.record({ count, index, layout, type: "update" });
    }

    /** Reconcile the entire store when the changes are unknown. */
    reset() {
        this.record({ type: "reset" });
    }

    /** Publish synchronous notifications together. Each index follows all preceding edits. */
    batch(edit: () => void) {
        if (this.pending) {
            edit();
            return;
        }
        const previousLength = this.length;
        const operations: DataSourceOperation[] = [];
        this.pending = operations;
        try {
            edit();
        } finally {
            this.pending = undefined;
            this.publish(previousLength, operations);
        }
    }

    private record(op: DataSourceOperation) {
        const previousLength = this.length;
        const operations = this.pending ?? [];
        if (op.type === "reset") {
            this.length = this.storage.getLength();
            operations.length = 0;
        } else if (op.type === "splice") {
            this.check(op.index, op.deleteCount);
            if (!Number.isSafeInteger(op.insertCount) || op.insertCount < 0) this.invalid();
            if (!op.deleteCount && !op.insertCount) return;
            this.length += op.insertCount - op.deleteCount;
            // A remove followed by an insert at the same index replaces a range atomically.
            const last = operations[operations.length - 1];
            if (op.insertCount && last?.type === "splice" && last.index === op.index && !last.insertCount) {
                last.insertCount = op.insertCount;
                return;
            }
        } else if (op.type === "move") {
            this.check(op.from, op.count);
            this.check(op.to, op.count);
            if (!op.count || op.from === op.to) return;
        } else {
            this.check(op.index, op.count);
            if (!op.count) return;
        }
        if (operations[0]?.type !== "reset") operations.push(op);
        if (!this.pending) this.publish(previousLength, operations);
    }

    private check(index: number, count: number) {
        if (!inRange(index, count, this.length)) this.invalid();
    }

    private invalid(): never {
        this.reset();
        throw new RangeError("Invalid data source range");
    }

    private publish(previousLength: number, operations: DataSourceOperation[]) {
        const length = this.storage.getLength();
        const mismatch = length !== this.length;
        if (mismatch) {
            this.length = length;
            operations = [{ type: "reset" }];
        }
        if (!operations.length) return;
        const previousRevision = this.revision++;
        const batch = { length, operations, previousLength, previousRevision, revision: this.revision };
        for (const listener of this.listeners) listener(batch);
        if (mismatch) throw new RangeError("Data source changes do not match its storage");
    }
}

// Web and native emit separate declarations. Keep their handles compatible across entry points.
export type DataSource<T> = Pick<Source<T>, keyof Source<T>>;

export function createDataSource<T>(storage: DataSourceOptions<T>): DataSource<T> {
    return new Source(storage);
}

/** Captures the storage callbacks once for the lifetime of the component. */
export function useDataSource<T>(storage: DataSourceOptions<T>): DataSource<T> {
    return React.useState(() => createDataSource(storage))[0];
}
