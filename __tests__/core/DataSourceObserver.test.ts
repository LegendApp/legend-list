import { describe, expect, it, mock } from "bun:test";
import "../setup";

import { observeDataSource } from "../../src/core/DataSourceObserver";
import { DataSourceAdapter } from "../../src/core/IndexedData";
import type { DataSourceMutationBatch, LegendListDataSource } from "../../src/types.base";

function createObserver(
    source: LegendListDataSource<number>,
    length = source.getLength(),
    revision = source.getRevision(),
) {
    const adapter = new DataSourceAdapter(source);
    const receive = mock((_batch: DataSourceMutationBatch, _reason?: string) => {});
    return {
        receive,
        start: () => observeDataSource(adapter, receive, length, revision),
        stop: () => adapter.subscription?.stop(),
    };
}

function createMutableSource(initialLength = 3) {
    let length = initialLength;
    let revision = 0;
    let listener: ((batch: DataSourceMutationBatch) => void) | undefined;
    const unsubscribe = mock(() => {});
    const source: LegendListDataSource<number> = {
        getItem: (index) => index,
        getKey: (index) => `item-${index}`,
        getLength: () => length,
        getRevision: () => revision,
        subscribe: (nextListener) => {
            listener = nextListener;
            return unsubscribe;
        },
    };

    return {
        emit(batch: DataSourceMutationBatch) {
            length = batch.length;
            revision = batch.revision;
            listener?.(batch);
        },
        source,
        unsubscribe,
    };
}

describe("DataSourceObserver", () => {
    it("forwards valid sequential mutation batches", () => {
        const mutable = createMutableSource();
        const observer = createObserver(mutable.source);
        observer.start();

        const batch: DataSourceMutationBatch = {
            length: 4,
            operations: [{ deleteCount: 0, index: 1, insertCount: 1, type: "splice" }],
            previousLength: 3,
            previousRevision: 0,
            revision: 1,
        };
        mutable.emit(batch);

        expect(observer.receive).toHaveBeenCalledWith(batch, undefined);
    });

    it("validates each operation against the length produced by earlier splices", () => {
        for (const invalidAfterShrink of [false, true]) {
            const mutable = createMutableSource(3);
            const observer = createObserver(mutable.source);
            observer.start();
            const batch: DataSourceMutationBatch = {
                length: 3,
                operations: [
                    { deleteCount: 0, index: 3, insertCount: 2, type: "splice" },
                    { count: 1, from: 4, to: 0, type: "move" },
                    { deleteCount: 2, index: 3, insertCount: 0, type: "splice" },
                    { count: 1, index: invalidAfterShrink ? 3 : 2, layout: "preserve", type: "update" },
                ],
                previousLength: 3,
                previousRevision: 0,
                revision: 1,
            };
            mutable.emit(batch);
            if (invalidAfterShrink) {
                expect(observer.receive.mock.calls[0]?.[1]).toBe("update range is invalid");
            } else {
                expect(observer.receive).toHaveBeenCalledWith(batch, undefined);
            }
            observer.stop();
        }
    });

    it("uses the reset callback when a revision is missed", () => {
        const mutable = createMutableSource();
        const observer = createObserver(mutable.source);
        observer.start();

        const batch: DataSourceMutationBatch = {
            length: 4,
            operations: [{ deleteCount: 0, index: 3, insertCount: 1, type: "splice" }],
            previousLength: 3,
            previousRevision: 4,
            revision: 5,
        };
        mutable.emit(batch);

        expect(observer.receive.mock.calls[0]?.[1]).toBe("revision sequence is invalid");
    });

    it("uses the reset callback when the source changes before subscription starts", () => {
        const mutable = createMutableSource();
        const observer = createObserver(mutable.source, 2, -1);

        observer.start();

        expect(observer.receive.mock.calls[0]?.[1]).toBe("source changed before its subscription became active");
        expect(observer.receive.mock.calls[0]?.[0].operations).toEqual([{ type: "reset" }]);
    });

    it("rejects contradictory operation lengths and ranges", () => {
        const mutable = createMutableSource();
        const observer = createObserver(mutable.source);
        observer.start();

        mutable.emit({
            length: 4,
            operations: [{ deleteCount: 1, index: 3, insertCount: 1, type: "splice" }],
            previousLength: 3,
            previousRevision: 0,
            revision: 1,
        });

        expect(observer.receive.mock.calls[0]?.[1]).toBe("splice range is invalid");
    });

    it("allows reset only as a standalone operation", () => {
        const mutable = createMutableSource();
        const observer = createObserver(mutable.source);
        observer.start();

        mutable.emit({
            length: 3,
            operations: [{ type: "reset" }, { count: 1, index: 0, layout: "preserve", type: "update" }],
            previousLength: 3,
            previousRevision: 0,
            revision: 1,
        });

        expect(observer.receive.mock.calls[0]?.[1]).toBe("reset must be the only operation in a batch");
    });

    it("unsubscribes exactly once", () => {
        const mutable = createMutableSource();
        const observer = createObserver(mutable.source);
        const stop = observer.start();

        stop();
        observer.stop();

        expect(mutable.unsubscribe).toHaveBeenCalledTimes(1);
    });
});

it("resubscribes once and reconciles mutations missed while stopped", () => {
    let revision = 0;
    let length = 3;
    const listeners = new Set<(notification: DataSourceMutationBatch) => void>();
    const source: LegendListDataSource<number> = {
        getItem: (index) => index,
        getKey: (index) => String(index),
        getLength: () => length,
        getRevision: () => revision,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
    };
    const observer = createObserver(source);
    const stop = observer.start();
    observer.start();
    expect(listeners.size).toBe(1);
    stop();
    expect(listeners.size).toBe(0);
    revision = 1;
    length = 4;
    observer.start();
    expect(listeners.size).toBe(1);
    expect(observer.receive).toHaveBeenCalledTimes(1);
    expect(observer.receive.mock.calls[0]?.[1]).toBe("source changed before its subscription became active");
    revision = 2;
    length = 5;
    const batch: DataSourceMutationBatch = {
        length,
        operations: [{ deleteCount: 0, index: 4, insertCount: 1, type: "splice" }],
        previousLength: 4,
        previousRevision: 1,
        revision,
    };
    for (const listener of listeners) listener(batch);
    expect(observer.receive).toHaveBeenCalledWith(batch, undefined);
    expect(observer.receive).toHaveBeenCalledTimes(2);
    observer.stop();
    expect(listeners.size).toBe(0);
});

it("accepts a synchronous subscription emission without a duplicate reset", () => {
    let revision = 0;
    const unsubscribe = mock(() => {});
    const source: LegendListDataSource<number> = {
        getItem: (index) => index,
        getKey: (index) => String(index),
        getLength: () => 3,
        getRevision: () => revision,
        subscribe: (listener) => {
            revision = 1;
            listener({
                length: 3,
                operations: [{ count: 1, index: 0, layout: "preserve", type: "update" }],
                previousLength: 3,
                previousRevision: 0,
                revision,
            });
            return unsubscribe;
        },
    };
    const observer = createObserver(source);
    observer.start();
    expect(observer.receive).toHaveBeenCalledTimes(1);
    expect(observer.receive.mock.calls[0]?.[1]).toBeUndefined();

    observer.stop();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it("ignores deliveries captured by a previous subscription after restart", () => {
    const listeners: ((batch: DataSourceMutationBatch) => void)[] = [];
    const source = createMutableSource().source;
    source.subscribe = (next) => {
        listeners.push(next);
        return () => {};
    };
    const observer = createObserver(source);
    const stop = observer.start();
    stop();
    observer.start();
    listeners[0]({
        length: 4,
        operations: [{ deleteCount: 0, index: 0, insertCount: 1, type: "splice" }],
        previousLength: 3,
        previousRevision: 0,
        revision: 1,
    });
    expect(observer.receive).not.toHaveBeenCalled();
    observer.stop();
});

it("shares validated bounds with item reads and drops them after cleanup", () => {
    const mutable = createMutableSource();
    const length = mock(mutable.source.getLength);
    mutable.source.getLength = length;
    const adapter = new DataSourceAdapter(mutable.source);
    const sizes: number[] = [];
    const stop = observeDataSource(adapter, () => sizes.push(adapter.getLength()), 3, 0);
    length.mockClear();
    for (let i = 0; i < 20; i++) {
        expect(adapter.getItem(2)).toBe(2);
        expect(adapter.getItem(3)).toBeUndefined();
        expect(adapter.getLength()).toBe(3);
    }
    expect(length).not.toHaveBeenCalled();
    mutable.emit({
        length: 4,
        operations: [{ deleteCount: 0, index: 3, insertCount: 1, type: "splice" }],
        previousLength: 3,
        previousRevision: 0,
        revision: 1,
    });
    expect(adapter.getItem(3)).toBe(3);
    mutable.emit({ length: 1, operations: [{ type: "reset" }], previousLength: 4, previousRevision: 4, revision: 5 });
    expect(adapter.getItem(2)).toBeUndefined();
    expect(sizes).toEqual([4, 1]);
    expect(length).toHaveBeenCalledTimes(2);
    stop();
    mutable.emit({ length: 9, operations: [{ type: "reset" }], previousLength: 1, previousRevision: 5, revision: 6 });
    expect(adapter.getLength()).toBe(9);
    expect(sizes).toEqual([4, 1]);
});

it("allows a synchronous delivery to detach before subscribe returns", () => {
    const mutable = createMutableSource();
    const unsubscribe = mock(() => {});
    const subscribe = mutable.source.subscribe;
    mutable.source.subscribe = (listener) => {
        subscribe(listener);
        mutable.emit({
            length: 2,
            operations: [{ type: "reset" }],
            previousLength: 3,
            previousRevision: 0,
            revision: 1,
        });
        return unsubscribe;
    };
    const adapter = new DataSourceAdapter(mutable.source);
    const stop = observeDataSource(adapter, () => adapter.subscription!.stop(), 3, 0);
    stop();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(adapter.subscription).toBeUndefined();
});

it("can reconnect after source setup throws", () => {
    const mutable = createMutableSource();
    const subscribe = mutable.source.subscribe;
    mutable.source.subscribe = () => {
        throw new Error("setup failed");
    };
    const adapter = new DataSourceAdapter(mutable.source);
    const receive = mock(() => {});
    expect(() => observeDataSource(adapter, receive, 3, 0)).toThrow("setup failed");
    mutable.source.subscribe = subscribe;
    const stop = observeDataSource(adapter, receive, 3, 0);
    mutable.emit({ length: 4, operations: [{ type: "reset" }], previousLength: 3, previousRevision: 0, revision: 1 });
    expect(receive).toHaveBeenCalledTimes(1);
    stop();
});
