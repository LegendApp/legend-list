import * as React from "react";

import { transformIndex } from "@/core/transformIndex";
import type { DataSourceOperation, LegendListDataSource } from "@/types.base";
import type { CollectionChange } from "@/types.internal";

interface Options<T> {
    keyExtractor: (item: T) => string;
}

/** Reads rows from storage the caller owns. Indexes and lengths must match the last `applyChanges`. */
export type IndexedOptions<T> = {
    getLength(): number;
    /** Returns `undefined` for a row that is not loaded yet. */
    getItem(index: number): T | undefined;
    /** Optional reverse lookup. Without it, key lookups scan the keys. */
    getIndex?(key: string): number | undefined;
} & (
    | { keyExtractor: (item: T) => string; getKey?: never }
    /** Keys rows without loading them. */
    | { getKey: (index: number) => string; keyExtractor?: never }
);

const inRange = (index: number, count: number, length: number) =>
    Number.isInteger(index) && Number.isInteger(count) && index >= 0 && count >= 0 && index + count <= length;

function checkRange(index: number, count: number, length: number) {
    if (!inRange(index, count, length)) throw new RangeError("Invalid data source range");
}

abstract class Source<T> implements LegendListDataSource<T> {
    private revision = 0;
    private readonly listeners = new Set<(batch: CollectionChange) => void>();
    private pending?: DataSourceOperation[];

    abstract getLength(): number;
    abstract getItem(index: number): T | undefined;
    abstract getKey(index: number): string;
    abstract getIndex(key: string): number | undefined;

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
            length: this.getLength(),
            operations,
            previousLength,
            previousRevision,
            revision: this.revision,
        };
        if (operations[0].type !== "reset") {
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

    protected record(operation: DataSourceOperation, previousLength = this.getLength()) {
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
        const previousLength = this.getLength();
        this.pending = [];
        try {
            edit();
        } finally {
            const operations = this.pending;
            this.pending = undefined;
            if (operations.length) this.publish(previousLength, operations);
        }
    }
}

class Collection<T> extends Source<T> {
    private items: T[];
    private readonly key: Options<T>["keyExtractor"];

    constructor(initial: readonly T[], options: Options<T>) {
        super();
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

class Indexed<T> extends Source<T> {
    private length: number;
    private readonly storage: IndexedOptions<T>;

    constructor(storage: IndexedOptions<T>) {
        super();
        this.storage = storage;
        this.length = storage.getLength();
    }

    /** The length as of the last `applyChanges`. */
    getLength() {
        return this.length;
    }

    getItem(index: number): T | undefined {
        return index >= 0 && index < this.length ? this.storage.getItem(index) : undefined;
    }

    getKey(index: number) {
        checkRange(index, 1, this.length);
        const storage = this.storage;
        return storage.getKey ? storage.getKey(index) : storage.keyExtractor(storage.getItem(index)!);
    }

    getIndex(key: string) {
        if (this.storage.getIndex) {
            const index = this.storage.getIndex(key)!;
            return index >= 0 && index < this.length ? index : undefined;
        }
        for (let i = 0; i < this.length; i++) if (this.getKey(i) === key) return i;
        return undefined;
    }

    /**
     * Publishes edits after the storage has changed. Each operation's indexes refer to the result of the previous one.
     * Operations that do not lead to the storage length publish a reset and then throw.
     */
    applyChanges(operations: readonly DataSourceOperation[]) {
        const actual = this.storage.getLength();
        let length = this.length;
        let valid = true;
        for (const op of operations) {
            if (op.type === "reset") length = actual;
            else if (op.type === "splice") {
                valid &&= inRange(op.index, op.deleteCount, length) && inRange(0, op.insertCount, Infinity);
                length += op.insertCount - op.deleteCount;
            } else if (op.type === "move")
                valid &&= inRange(op.from, op.count, length) && inRange(op.to, op.count, length);
            else valid &&= inRange(op.index, op.count, length);
        }
        valid &&= length === actual;
        this.batch(() => {
            this.length = actual;
            if (!valid) this.record({ type: "reset" });
            else for (const op of operations) this.record(op);
        });
        if (!valid) throw new RangeError("Data source changes do not match its storage");
    }
}

/** A mutable collection that owns its array. */
export type DataSource<T> = Collection<T>;
/** A handle over storage the caller owns. */
export type IndexedDataSource<T> = Indexed<T>;
/** Either data source handle, as accepted by the list's `dataSource` prop. */
export type ListDataSource<T> = DataSource<T> | IndexedDataSource<T>;

function create<T>(source: readonly T[] | Options<T> | IndexedOptions<T>, options?: Options<T>) {
    return Array.isArray(source)
        ? new Collection(source, options!)
        : "getLength" in source
          ? new Indexed(source)
          : new Collection([], source as Options<T>);
}

export function createDataSource<T>(storage: IndexedOptions<T>): IndexedDataSource<T>;
export function createDataSource<T>(options: Options<T>): DataSource<T>;
export function createDataSource<T>(initial: readonly T[], options: Options<T>): DataSource<T>;
export function createDataSource<T>(source: readonly T[] | Options<T> | IndexedOptions<T>, options?: Options<T>) {
    return create(source, options);
}

/** The arguments are captured once. Use replace or applyChanges for later edits. */
export function useDataSource<T>(storage: IndexedOptions<T>): IndexedDataSource<T>;
export function useDataSource<T>(options: Options<T>): DataSource<T>;
export function useDataSource<T>(initial: readonly T[], options: Options<T>): DataSource<T>;
export function useDataSource<T>(source: readonly T[] | Options<T> | IndexedOptions<T>, options?: Options<T>) {
    return React.useState(() => create(source, options))[0];
}
