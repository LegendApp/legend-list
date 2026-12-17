import * as React from "react";

import { transformIndex } from "@/core/transformIndex";
import type { DataSourceOperation, LegendListDataSource } from "@/types.base";
import type { CollectionChange } from "@/types.internal";

interface Options<T> {
    keyExtractor: (item: T) => string;
}

function checkRange(index: number, count: number, length: number) {
    if (!Number.isInteger(index) || !Number.isInteger(count) || index < 0 || count < 0 || index + count > length) {
        throw new RangeError("Invalid data source range");
    }
}

function contentEdits(operations: DataSourceOperation[]) {
    let indices: Set<number> | undefined;
    for (const op of operations) {
        if (op.type !== "update" || op.layout !== "preserve") return;
        indices ??= new Set();
        indices.add(op.index);
    }
    return indices;
}

class Collection<T> implements LegendListDataSource<T> {
    private items: T[];
    private revision = 0;
    private readonly listeners = new Set<(batch: CollectionChange) => void>();
    private pending?: DataSourceOperation[];
    private readonly key: Options<T>["keyExtractor"];

    constructor(initial: readonly T[], options: Options<T>) {
        this.items = initial.slice();
        this.key = options.keyExtractor;
    }

    getLength() {
        return this.items.length;
    }

    getItem(index: number): T | undefined {
        return this.items[index];
    }

    getKey(index: number) {
        return this.key(this.items[index]);
    }

    getIndex(key: string) {
        const index = this.items.findIndex((item) => this.key(item) === key);
        return index < 0 ? undefined : index;
    }

    getRevision() {
        return this.revision;
    }

    subscribe(listener: (batch: CollectionChange) => void) {
        this.listeners.add(listener);
        return () => {
            this.listeners.delete(listener);
        };
    }

    private publish(previousLength: number, operations: DataSourceOperation[]) {
        const previousRevision = this.revision++;
        const batch: CollectionChange = {
            content: contentEdits(operations),
            length: this.items.length,
            operations,
            previousLength,
            previousRevision,
            revision: this.revision,
        };
        if (!batch.content && operations[0].type !== "reset") {
            batch.relocate = (index, purpose) => {
                for (const op of operations) {
                    if (
                        purpose === "render" &&
                        op.type === "update" &&
                        index >= op.index &&
                        index < op.index + op.count
                    )
                        return -1;
                    index = transformIndex(index, op, purpose !== "anchor");
                    if (index < 0) break;
                }
                return index;
            };
        }
        for (const listener of this.listeners) listener(batch);
    }

    private record(operation: DataSourceOperation, previousLength = this.items.length) {
        if (!this.pending) this.publish(previousLength, [operation]);
        else if (operation.type === "reset") this.pending = [operation];
        else if (this.pending[0]?.type !== "reset") this.pending.push(operation);
    }

    /** Group synchronous edits into one list update. Completed edits survive a thrown callback. */
    batch(edit: () => void) {
        if (this.pending) {
            edit();
            return;
        }
        const previousLength = this.items.length;
        this.pending = [];
        try {
            edit();
        } finally {
            const operations = this.pending;
            this.pending = undefined;
            if (operations.length) this.publish(previousLength, operations);
        }
    }

    append(item: T) {
        this.splice(this.items.length, 0, item);
    }

    prepend(items: readonly T[]) {
        if (!items.length) return;
        const previousLength = this.items.length;
        this.items = items.concat(this.items);
        this.record({ deleteCount: 0, index: 0, insertCount: items.length, type: "splice" }, previousLength);
    }

    splice(index: number, deleteCount: number, ...items: T[]) {
        const previousLength = this.items.length;
        checkRange(index, deleteCount, previousLength);
        if (!deleteCount && !items.length) return;
        this.items.splice(index, deleteCount, ...items);
        this.record({ deleteCount, index, insertCount: items.length, type: "splice" }, previousLength);
    }

    remove(index: number, count = 1) {
        this.splice(index, count);
    }

    /** The destination is an index in the collection after removing the moved range. */
    move(from: number, to: number, count = 1) {
        const items = this.items;
        checkRange(from, count, items.length);
        checkRange(to, count, items.length);
        if (!count || from === to) return;
        const moved = items.slice(from, from + count);
        if (from < to) items.copyWithin(from, from + count, to + count);
        else items.copyWithin(to + count, to, from);
        for (let i = 0; i < count; i++) items[to + i] = moved[i];
        this.record({ count, from, to, type: "move" });
    }

    update(index: number, item: T, layout: "invalidate" | "preserve" = "invalidate") {
        checkRange(index, 1, this.items.length);
        if (this.getKey(index) !== this.key(item)) return this.splice(index, 1, item);
        this.items[index] = item;
        this.record({ count: 1, index, layout, type: "update" });
    }

    replace(items: readonly T[]) {
        const previousLength = this.items.length;
        this.items = items.slice();
        this.record({ type: "reset" }, previousLength);
    }
}

export type DataSource<T> = Collection<T>;

export function createDataSource<T>(initial: readonly T[], options: Options<T>): DataSource<T> {
    return new Collection(initial, options);
}

/** Initial items and key extraction are captured once. Use replace to load another snapshot. */
export function useDataSource<T>(initial: readonly T[], options: Options<T>): DataSource<T> {
    return React.useState(() => createDataSource(initial, options))[0];
}
