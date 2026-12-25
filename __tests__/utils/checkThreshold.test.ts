import { describe, expect, it } from "bun:test";
import "../setup";

import { checkThreshold } from "../../src/utils/checkThreshold";
import { createMockContext } from "../__mocks__/createMockContext";

function setup() {
    const calls: number[] = [];
    const ctx = createMockContext(
        {},
        {
            isEndReached: null,
            props: {
                data: [0, 1, 2, 3, 4],
                onEndReached: ({ distanceFromEnd }) => calls.push(distanceFromEnd),
            },
            scrollLength: 100,
            totalSize: 500,
        },
    );
    const { state } = ctx;
    const check = (distance: number, contentSize = 500) => {
        state.scroll = contentSize - state.scrollLength - distance;
        checkThreshold(ctx, "end", distance, 50, undefined, contentSize);
    };
    return { calls, check, state };
}

describe("checkThreshold", () => {
    it("only consults the source revision for a delivery or a change in extent", () => {
        let revision = 1;
        let reads = 0;
        const calls: number[] = [];
        const ctx = createMockContext(
            {},
            {
                props: {
                    dataSource: {
                        getItem: (index) => index,
                        getKey: String,
                        getLength: () => 10,
                        getRevision: () => {
                            reads++;
                            return revision;
                        },
                        subscribe: () => () => {},
                    },
                    onEndReached: () => calls.push(revision),
                },
                scrollLength: 100,
            },
        );
        reads = 0;
        const check = (size: number) => checkThreshold(ctx, "end", 0, 50, undefined, size);
        check(500);
        revision++;
        check(500);
        expect(reads).toBe(1);
        expect(calls).toEqual([1]);
        check(600);
        expect(reads).toBe(2);
        expect(calls).toEqual([1, 2]);
        check(700);
        expect(calls).toEqual([1, 2]);
    });

    it("retains the last dispatched snapshot when changed content is suppressed", () => {
        const { state, check, calls } = setup();
        check(10);
        const snapshot = state.endReachedSnapshot;
        state.props.data = [0, 1, 2, 3, 4, 5, 6];
        state.props.onEndReached = undefined;
        check(10);
        expect(state.isEndReached).toBe(true);
        expect(state.endReachedSnapshot).toBe(snapshot);
        expect(snapshot?.dataLength).toBe(5);
        expect(calls).toEqual([10]);
    });

    it("retains the stored content length inside the hysteresis band", () => {
        const { state, check, calls } = setup();
        check(10);
        const snapshot = state.endReachedSnapshot;
        check(51);
        expect(state.isEndReached).toBe(false);
        expect(state.endReachedSnapshot).toBe(snapshot);
        expect(calls).toEqual([10]);
    });

    it("retries a suppressed callback without recording a reached snapshot", () => {
        const { state, check, calls } = setup();
        state.edgeReachedGate = "closed";
        check(10);
        expect(state.isEndReached).toBe(false);
        expect(state.endReachedSnapshot).toBeUndefined();
        expect(calls).toEqual([]);
        state.edgeReachedGate = undefined;
        check(10);
        expect(state.isEndReached).toBe(true);
        expect(calls).toEqual([10]);
    });

    for (const distance of [10, 200, -200]) {
        it(`checks an initially unknown reached state at distance ${distance}`, () => {
            const { state, check, calls } = setup();
            expect(state.isEndReached).toBeNull();
            check(distance);
            expect(calls).toEqual(distance === 10 ? [10] : []);
            expect(state.isEndReached).toBe(distance === 10);
            expect(!!state.endReachedSnapshot).toBe(distance === 10);
        });
    }

    it("publishes the snapshot and reached flag together before invoking user code", () => {
        const { state, check } = setup();
        state.isEndReached = false;
        let observed = false;
        state.props.onEndReached = ({ distanceFromEnd }) => {
            expect(distanceFromEnd).toBe(20);
            expect(state.isEndReached).toBe(true);
            expect(state.endReachedSnapshot).toMatchObject({ dataLength: 5, isRequestPending: true, scroll: 380 });
            observed = true;
        };
        check(20);
        expect(observed).toBe(true);
        expect(state.endReachedSnapshot?.isRequestPending).toBe(false);
    });

    it("resets when moving beyond hysteresis distance", () => {
        const { state, check, calls } = setup();
        check(20);
        check(200);
        expect(calls).toEqual([20]);
        expect(state.isEndReached).toBe(false);
        expect(state.endReachedSnapshot).toBeUndefined();
    });

    it("fires again and stores the dispatched data length when it changes", () => {
        const { state, check, calls } = setup();
        check(20);
        state.props.data = [0, 1, 2, 3, 4, 5, 6];
        check(30);
        expect(calls).toEqual([20, 30]);
        expect(state.endReachedSnapshot).toMatchObject({
            contentSize: 500,
            data: state.props.data,
            dataLength: 7,
            scroll: 370,
        });
    });

    it("does not re-fire within threshold when nothing changes", () => {
        const { state, check, calls } = setup();
        check(10);
        const snapshot = state.endReachedSnapshot;
        check(15);
        expect(calls).toEqual([10]);
        expect(state.endReachedSnapshot).toBe(snapshot);
    });

    it("does not dispatch or keep a snapshot while data is empty", () => {
        const { state, check, calls } = setup();
        check(0);
        state.props.data = [];
        check(0, 50);
        expect(calls).toEqual([0]);
        expect(state.isEndReached).toBe(false);
        expect(state.endReachedSnapshot).toBeUndefined();
    });
});
