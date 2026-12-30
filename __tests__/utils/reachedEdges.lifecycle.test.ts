import { Signal } from "@/state/Signal";
import { describe, expect, it } from "bun:test";
import "../setup";

import { updateScroll } from "../../src/core/updateScroll";
import { checkThresholds } from "../../src/utils/checkThresholds";
import { beginReachedEdgeUserScroll, prepareReachedEdgeForNextUserScroll } from "../../src/utils/edgeReachedGate";
import { setDidLayout } from "../../src/utils/setDidLayout";
import { resetInitialRenderState } from "../../src/utils/setInitialRenderState";
import { createMockContext } from "../__mocks__/createMockContext";

function scenario(size = 566, viewport = 474, callbacks = "both", threshold = 0.5) {
    const start: number[] = [];
    const end: number[] = [];
    const ctx = createMockContext(
        { footerSize: 0, headerSize: 0, [Signal.stylePaddingTop]: 0, totalSize: size },
        {
            props: {
                data: size ? Array.from({ length: 15 }, (_, id) => ({ id })) : [],
                onEndReached:
                    callbacks === "both" || callbacks === "end"
                        ? ({ distanceFromEnd }) => end.push(distanceFromEnd)
                        : undefined,
                onEndReachedThreshold: threshold,
                onStartReached:
                    callbacks === "both" || callbacks === "start"
                        ? ({ distanceFromStart }) => start.push(distanceFromStart)
                        : undefined,
                onStartReachedThreshold: threshold,
            },
            queuedInitialLayout: false,
            scroll: 0,
            scrollLength: viewport,
        },
    );
    return { ctx, end, start };
}

describe("reached edges lifecycle", () => {
    for (const edge of ["start", "end"] as const) {
        it(`retains a pending gesture when the ${edge} callback is temporarily absent`, () => {
            const { ctx, start, end } = scenario(566, 474, "both", 0.1);
            const position = (offset: number) => (edge === "end" ? offset : 92 - offset);
            ctx.state.scroll = position(0);
            setDidLayout(ctx);
            prepareReachedEdgeForNextUserScroll(ctx);
            updateScroll(ctx, position(20), true, { fromNativeScrollEvent: true });
            const startCallback = ctx.state.props.onStartReached;
            const endCallback = ctx.state.props.onEndReached;
            if (edge === "start") ctx.state.props.onStartReached = undefined;
            else ctx.state.props.onEndReached = undefined;
            updateScroll(ctx, position(60), true, { fromNativeScrollEvent: true });
            expect(ctx.state.edgeReachedGate).toBe("prepared");
            const calls = edge === "end" ? end : start;
            expect(calls).toEqual([]);
            ctx.state.props.onStartReached = startCallback;
            ctx.state.props.onEndReached = endCallback;
            updateScroll(ctx, position(61), true, { fromNativeScrollEvent: true });
            expect(calls).toEqual([31]);
            expect(ctx.state.edgeReachedGate).toBe("closed");
        });

        it(`allows a gesture to reverse toward ${edge} before delivering a callback`, () => {
            const { ctx, start, end } = scenario(1000, 474, "both", 0.1);
            const position = (offset: number) => (edge === "start" ? offset : 526 - offset);
            ctx.state.scroll = position(0);
            setDidLayout(ctx);
            prepareReachedEdgeForNextUserScroll(ctx);
            updateScroll(ctx, position(100), true, { fromNativeScrollEvent: true });
            const calls = edge === "start" ? start : end;
            expect(calls).toEqual([0]);
            updateScroll(ctx, position(40), true, { fromNativeScrollEvent: true });
            updateScroll(ctx, position(0), true, { fromNativeScrollEvent: true });
            expect(calls).toEqual([0, 40]);
            expect(edge === "start" ? end : start).toEqual([]);
        });
    }
    for (const edge of ["start", "end"] as const) {
        it(`preserves pending ${edge} eligibility across programmatic threshold checks`, () => {
            const { ctx, start, end } = scenario(566, 474, "both", 0.1);
            const position = (offset: number) => (edge === "end" ? offset : 92 - offset);
            ctx.state.scroll = position(0);
            setDidLayout(ctx);
            const calls = edge === "end" ? end : start;
            prepareReachedEdgeForNextUserScroll(ctx);
            updateScroll(ctx, position(20), true, { fromNativeScrollEvent: true });
            expect(ctx.state.edgeReachedGate).toBe("prepared");
            updateScroll(ctx, position(60), true);
            checkThresholds(ctx);
            expect(calls).toEqual([]);
            updateScroll(ctx, position(61), true, { fromNativeScrollEvent: true });
            expect(calls).toEqual([31]);
            expect(ctx.state.edgeReachedGate).toBe("closed");
            updateScroll(ctx, position(92), true, { fromNativeScrollEvent: true });
            checkThresholds(ctx);
            expect(calls).toEqual([31]);
        });
    }
    for (const steps of [1, 2, 4, 16]) {
        it(`reaches the end with ${steps} events in one short-list gesture`, () => {
            const { ctx, end } = scenario(566, 474, "both", 0.1);
            setDidLayout(ctx);
            prepareReachedEdgeForNextUserScroll(ctx);
            for (let i = 1; i <= steps; i++) {
                updateScroll(ctx, (92 * i) / steps, true, { fromNativeScrollEvent: true });
            }
            expect(end).toHaveLength(1);
            expect(end[0]).toBeGreaterThanOrEqual(0);
            expect(end[0]).toBeLessThanOrEqual(47.4);
        });
    }

    for (const edge of ["start", "end"] as const) {
        it(`retains ${edge} data admission after motion inside hysteresis and idle layout`, () => {
            const { ctx, start, end } = scenario(2168, 480, edge, 0.1);
            if (edge === "start") ctx.state.scroll = 30;
            setDidLayout(ctx);
            updateScroll(ctx, edge === "start" ? 30 : 1658, true, { fromNativeScrollEvent: true });
            const calls = edge === "start" ? start : end;
            expect(calls).toEqual([30]);

            updateScroll(ctx, edge === "start" ? 53 : 1635, true, { fromNativeScrollEvent: true });
            expect(calls).toEqual([30]);
            if (edge === "start") ctx.state.scrollLength = 100;
            else ctx.values.set("footerSize", 216);
            checkThresholds(ctx);
            expect(calls).toEqual([30]);

            ctx.state.props.data = ctx.state.props.data.slice(0, -1);
            ctx.state.totalSize -= 40;
            if (edge === "start") ctx.state.scrollLength = 600;
            else ctx.values.set("footerSize", 0);
            checkThresholds(ctx);
            expect(calls).toEqual([30, edge === "start" ? 53 : 13]);
        });
    }

    for (const [replaceData, residualScroll] of [
        [false, 0],
        [false, 10],
        [true, 0],
        [true, 10],
    ] as const) {
        it(`keeps stationary layout from retrying the start (new array: ${replaceData}, residual: ${residualScroll})`, () => {
            const { ctx, start } = scenario(2168, 480, "start", 0.1);
            ctx.state.scroll = 30;
            setDidLayout(ctx);
            checkThresholds(ctx);
            expect(start).toEqual([30]);
            updateScroll(ctx, 30 - residualScroll, true, { fromNativeScrollEvent: true });
            expect(start).toEqual([30]);

            for (let pass = 0; pass < 3; pass++) {
                ctx.state.scrollLength = 100;
                checkThresholds(ctx);
                if (replaceData) ctx.state.props.data = [...ctx.state.props.data];
                ctx.state.scrollLength = 480;
                checkThresholds(ctx);
                expect(start).toEqual([30]);
            }

            prepareReachedEdgeForNextUserScroll(ctx);
            updateScroll(ctx, 8, true, { fromNativeScrollEvent: true });
            expect(start).toEqual([30, 8]);
            ctx.state.props.data = [...ctx.state.props.data, { id: 99 }];
            ctx.state.totalSize += 16;
            checkThresholds(ctx);
            expect(start).toEqual([30, 8, 8]);
        });

        it(`keeps a loading footer from retrying an empty page while idle (new array: ${replaceData}, residual: ${residualScroll})`, () => {
            const { ctx, end } = scenario(2168, 480, "end", 0.1);
            setDidLayout(ctx);
            updateScroll(ctx, 1658, true, { fromNativeScrollEvent: true });
            expect(end).toEqual([30]);
            updateScroll(ctx, 1658 + residualScroll, true, { fromNativeScrollEvent: true });
            expect(end).toEqual([30]);

            for (let page = 0; page < 3; page++) {
                ctx.values.set("footerSize", 216);
                checkThresholds(ctx);
                if (replaceData) ctx.state.props.data = [...ctx.state.props.data];
                ctx.values.set("footerSize", 0);
                checkThresholds(ctx);
                checkThresholds(ctx);
                expect(end).toEqual([30]);
            }

            prepareReachedEdgeForNextUserScroll(ctx);
            updateScroll(ctx, 1680, true, { fromNativeScrollEvent: true });
            expect(end).toEqual([30, 8]);
            checkThresholds(ctx);
            expect(end).toEqual([30, 8]);

            ctx.state.props.data = [...ctx.state.props.data, { id: 99 }];
            ctx.state.totalSize += 16;
            checkThresholds(ctx);
            expect(end).toEqual([30, 8, 24]);
        });
    }

    it("retries the end when a later gesture starts inside the end window", () => {
        const { ctx, end } = scenario(566, 474, "both", 0.1);
        setDidLayout(ctx);
        prepareReachedEdgeForNextUserScroll(ctx);
        updateScroll(ctx, 20, true, { fromNativeScrollEvent: true });
        updateScroll(ctx, 80, true, { fromNativeScrollEvent: true });
        // The first gesture already delivered this content length at distance 12.
        prepareReachedEdgeForNextUserScroll(ctx);
        updateScroll(ctx, 92, true, { fromNativeScrollEvent: true });
        expect(end).toEqual([12, 0]);
    });

    for (const edge of ["start", "end"] as const) {
        for (const response of [false, true]) {
            it(`consumes a ${edge} data re-arm unless a later empty response arrived (${response})`, () => {
                const { ctx, start, end } = scenario(128, 800, edge);
                const calls = edge === "start" ? start : end;
                const delta = edge === "start" ? -1 : 1;
                setDidLayout(ctx);
                ctx.state.props.data = [...ctx.state.props.data, { id: 99 }];
                checkThresholds(ctx);
                expect(calls).toHaveLength(2);
                if (response) ctx.state.props.data = [...ctx.state.props.data];
                prepareReachedEdgeForNextUserScroll(ctx);
                checkThresholds(ctx, beginReachedEdgeUserScroll(ctx, delta));
                checkThresholds(ctx, beginReachedEdgeUserScroll(ctx, delta));
                expect(calls).toHaveLength(response ? 3 : 2);
                prepareReachedEdgeForNextUserScroll(ctx);
                checkThresholds(ctx, beginReachedEdgeUserScroll(ctx, delta));
                checkThresholds(ctx, beginReachedEdgeUserScroll(ctx, delta));
                expect(calls).toHaveLength(response ? 4 : 3);
            });
        }
    }

    for (const edge of ["start", "end"] as const) {
        it(`can reverse after consuming the ${edge} data re-arm`, () => {
            const { ctx, start, end } = scenario(128, 800, "both");
            setDidLayout(ctx);
            ctx.state.props.data = [...ctx.state.props.data, { id: 99 }];
            checkThresholds(ctx);
            prepareReachedEdgeForNextUserScroll(ctx);
            checkThresholds(ctx, beginReachedEdgeUserScroll(ctx, edge === "start" ? -1 : 1));
            checkThresholds(ctx, beginReachedEdgeUserScroll(ctx, edge === "start" ? -1 : 1));
            expect([start.length, end.length]).toEqual([2, 2]);
            // The opposite edge also has a delivered data re-arm to consume.
            checkThresholds(ctx, beginReachedEdgeUserScroll(ctx, edge === "start" ? 1 : -1));
            expect([start.length, end.length]).toEqual([2, 2]);
            checkThresholds(ctx, beginReachedEdgeUserScroll(ctx, edge === "start" ? -1 : 1));
            expect([start.length, end.length]).toEqual([2, 2]);
            // A subsequent gesture can retry either edge.
            prepareReachedEdgeForNextUserScroll(ctx);
            checkThresholds(ctx, beginReachedEdgeUserScroll(ctx, edge === "start" ? 1 : -1));
            expect([start.length, end.length]).toEqual(edge === "start" ? [2, 3] : [3, 2]);
        });
    }

    for (const edge of ["start", "end"] as const) {
        it(`retains opposite-edge retry after consuming ${edge}`, () => {
            const { ctx, start, end } = scenario(128, 800, "both");
            setDidLayout(ctx);
            ctx.state.props.data = [...ctx.state.props.data, { id: 99 }];
            checkThresholds(ctx);
            prepareReachedEdgeForNextUserScroll(ctx);
            checkThresholds(ctx, beginReachedEdgeUserScroll(ctx, edge === "start" ? 1 : -1));
            prepareReachedEdgeForNextUserScroll(ctx);
            checkThresholds(ctx, beginReachedEdgeUserScroll(ctx, edge === "start" ? -1 : 1));
            expect([start.length, end.length]).toEqual([2, 2]);
            checkThresholds(ctx, beginReachedEdgeUserScroll(ctx, edge === "start" ? 1 : -1));
            expect([start.length, end.length]).toEqual(edge === "start" ? [2, 3] : [3, 2]);
        });
    }

    for (const horizontal of [false, true]) {
        it(`accounts for headers, footers, padding, and insets (horizontal: ${horizontal})`, () => {
            const { ctx, end } = scenario(500, 474, "end", 0.1);
            ctx.state.props.horizontal = horizontal;
            ctx.values.set("headerSize", 20);
            ctx.values.set("footerSize", 30);
            ctx.state.props.contentInset = { bottom: 100, left: 0, right: 100, top: 0 };
            if (horizontal) {
                ctx.state.props.stylePaddingLeft = 10;
                ctx.state.props.stylePaddingRight = 6;
            } else {
                ctx.values.set(Signal.stylePaddingTop, 10);
                ctx.state.props.stylePaddingBottom = 6;
            }
            setDidLayout(ctx);
            expect(end).toEqual([]);
            updateScroll(ctx, 92, true, { fromNativeScrollEvent: true });
            expect(end).toEqual([]);
            updateScroll(ctx, 192, true, { fromNativeScrollEvent: true });
            expect(end).toEqual([0]);
        });
    }

    it("checks an expanded threshold without requiring a new gesture when no callback has fired", () => {
        const { ctx, end } = scenario(1000, 474, "end", 0.1);
        setDidLayout(ctx);
        ctx.state.props.onEndReachedThreshold = 2;
        checkThresholds(ctx);
        checkThresholds(ctx);
        expect(end).toEqual([526]);
    });

    it("does not let MVCP adjustment events consume prepared gesture eligibility", () => {
        const { ctx, start, end } = scenario(566, 474, "both", 0.1);
        setDidLayout(ctx);
        prepareReachedEdgeForNextUserScroll(ctx);
        ctx.state.lastScrollAdjustForHistory = 0;
        ctx.state.scrollAdjustHandler.getAdjust = () => 20;
        updateScroll(ctx, 20, true, { fromNativeScrollEvent: true });
        expect(ctx.state.edgeReachedGate).toBe("prepared");
        expect(start).toHaveLength(1);
        expect(end).toHaveLength(0);
        updateScroll(ctx, 80, true, { fromNativeScrollEvent: true });
        expect(end).toHaveLength(1);
    });

    it("keeps a closed gate through direction reversal after notification", () => {
        const { ctx, start, end } = scenario(566, 474, "both", 0.1);
        setDidLayout(ctx);
        prepareReachedEdgeForNextUserScroll(ctx);
        updateScroll(ctx, 80, true, { fromNativeScrollEvent: true });
        updateScroll(ctx, 10, true, { fromNativeScrollEvent: true });
        updateScroll(ctx, 80, true, { fromNativeScrollEvent: true });
        expect(start).toHaveLength(1);
        expect(end).toHaveLength(1);
    });

    for (const edge of ["start", "end"] as const) {
        it(`keeps the new scroll position when the ${edge} callback immediately leaves its window`, () => {
            const { ctx } = scenario(2400, 400, edge);
            const atEdge = edge === "start" ? 0 : 2000;
            let count = 0;
            ctx.state.queuedInitialLayout = true;
            ctx.state.scroll = atEdge;
            ctx.state.props[edge === "start" ? "onStartReached" : "onEndReached"] = () => {
                if (++count === 1) {
                    ctx.state.scrollingTo = { animated: false, offset: 1000 };
                    ctx.state.scroll = 1000;
                    checkThresholds(ctx);
                    ctx.state.scrollingTo = undefined;
                }
            };

            checkThresholds(ctx);
            expect(count).toBe(1);
            expect(edge === "start" ? ctx.state.isStartReached : ctx.state.isEndReached).toBe(false);
            ctx.state.scroll = atEdge;
            checkThresholds(ctx);
            expect(count).toBe(2);
        });
    }

    it("does not redispatch recursively when a callback synchronously rechecks thresholds", () => {
        const { ctx, start, end } = scenario();
        ctx.state.props.onEndReached = ({ distanceFromEnd }) => {
            end.push(distanceFromEnd);
            checkThresholds(ctx);
        };
        setDidLayout(ctx);
        checkThresholds(ctx);
        expect(start).toEqual([0]);
        expect(end).toEqual([92]);
    });

    for (const edge of ["start", "end"] as const) {
        for (const outcome of ["synchronous", "resolve", "reject", "throw"] as const) {
            it(`defers recursive ${edge} paging while its callback inserts a loading row (${outcome})`, async () => {
                const { ctx } = scenario(566, 474, edge);
                let calls = 0;
                let resolve!: () => void;
                let reject!: () => void;
                const pending = new Promise<void>((onResolve, onReject) => {
                    resolve = onResolve;
                    reject = () => onReject(new Error("request failed"));
                });
                ctx.state.props[edge === "start" ? "onStartReached" : "onEndReached"] = () => {
                    calls++;
                    if (calls === 1) {
                        ctx.state.props.data = [{ id: -1 }, ...ctx.state.props.data];
                        checkThresholds(ctx);
                        if (outcome === "throw") throw new Error("request failed");
                        return outcome === "synchronous" ? undefined : pending;
                    }
                };
                ctx.state.reprocessCurrentScroll = () => checkThresholds(ctx);
                try {
                    if (outcome === "throw") expect(() => setDidLayout(ctx)).toThrow("request failed");
                    else setDidLayout(ctx);
                    expect(calls).toBe(1);
                    if (outcome === "resolve" || outcome === "reject") {
                        checkThresholds(ctx);
                        expect(calls).toBe(1);
                        if (outcome === "resolve") resolve();
                        else reject();
                        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
                    } else {
                        checkThresholds(ctx);
                    }
                    expect(calls).toBe(2);
                } finally {
                    ctx.state.scheduledWork.dispose();
                }
            });
        }
    }

    for (const edge of ["start", "end"] as const) {
        it(`delivers ${edge} when a new gesture enters the window after its first scroll event`, () => {
            const { ctx, start, end } = scenario(566, 474, "both", 0.1);
            ctx.state.scroll = edge === "end" ? 0 : 92;
            setDidLayout(ctx);
            const calls = edge === "end" ? end : start;
            expect(calls).toEqual([]);
            prepareReachedEdgeForNextUserScroll(ctx);
            updateScroll(ctx, edge === "end" ? 20 : 72, true, { fromNativeScrollEvent: true });
            expect(calls).toEqual([]);
            updateScroll(ctx, edge === "end" ? 92 : 0, true, { fromNativeScrollEvent: true });
            expect(calls).toEqual([0]);
        });

        it(`does not consume prepared ${edge} intent for same-offset or programmatic events`, () => {
            const { ctx, start, end } = scenario(566, 474, "both", 0.1);
            const initialScroll = edge === "end" ? 0 : 92;
            ctx.state.scroll = initialScroll;
            setDidLayout(ctx);
            prepareReachedEdgeForNextUserScroll(ctx);
            updateScroll(ctx, initialScroll, true, { fromNativeScrollEvent: true });
            updateScroll(ctx, edge === "end" ? 1 : 91, true);
            expect(start).toHaveLength(edge === "start" ? 0 : 1);
            expect(end).toHaveLength(edge === "end" ? 0 : 1);
            expect(ctx.state.edgeReachedGate).toBe("prepared");
            updateScroll(ctx, edge === "end" ? 92 : 0, true, { fromNativeScrollEvent: true });
            expect(start).toHaveLength(1);
            expect(end).toHaveLength(1);
        });

        it(`uses the latest ${edge} callback for gestures and changed data, not replacement alone`, () => {
            const { ctx, start, end } = scenario(566, 474, edge);
            setDidLayout(ctx);
            const latest: number[] = [];
            if (edge === "start")
                ctx.state.props.onStartReached = ({ distanceFromStart }) => latest.push(distanceFromStart);
            else ctx.state.props.onEndReached = ({ distanceFromEnd }) => latest.push(distanceFromEnd);
            checkThresholds(ctx);
            expect(latest).toEqual([]);
            prepareReachedEdgeForNextUserScroll(ctx);
            checkThresholds(ctx, beginReachedEdgeUserScroll(ctx, edge === "start" ? -1 : 1));
            expect(latest).toEqual([edge === "start" ? 0 : 92]);
            ctx.state.totalSize += 15;
            checkThresholds(ctx);
            expect(latest).toEqual([edge === "start" ? 0 : 92]);
            ctx.state.props.data = [...ctx.state.props.data, { id: 15 }];
            checkThresholds(ctx);
            expect(latest).toEqual([edge === "start" ? 0 : 92, edge === "start" ? 0 : 107]);
            expect(start).toEqual(edge === "start" ? [0] : []);
            expect(end).toEqual(edge === "end" ? [92] : []);
        });
    }
    for (const edge of ["start", "end"] as const) {
        it(`honors exact threshold and hysteresis boundaries at ${edge}`, () => {
            const { ctx, start, end } = scenario(1000, 200, edge, 0.5);
            const setDistance = (distance: number) => {
                ctx.state.scroll = edge === "start" ? distance : 800 - distance;
            };
            const calls = edge === "start" ? start : end;
            setDistance(100.01);
            setDidLayout(ctx);
            expect(calls).toEqual([]);
            setDistance(100);
            checkThresholds(ctx);
            expect(calls).toEqual([100]);
            setDistance(129.99);
            checkThresholds(ctx);
            setDistance(100);
            checkThresholds(ctx);
            expect(calls).toEqual([100]);
            setDistance(130);
            checkThresholds(ctx);
            setDistance(100);
            checkThresholds(ctx);
            expect(calls).toEqual([100, 100]);
        });
    }

    for (const threshold of [0, -1]) {
        it(`does not enter a disabled threshold on scrollable content: ${threshold}`, () => {
            const { ctx, start, end } = scenario(566, 474, "both", threshold);
            setDidLayout(ctx);
            ctx.state.scroll = 92;
            checkThresholds(ctx);
            expect(start).toEqual([]);
            expect(end).toEqual([]);
        });
    }

    it("rearms a suppressed opposite edge on the next gesture with asymmetric thresholds", () => {
        const { ctx, start, end } = scenario();
        ctx.state.props.onStartReachedThreshold = 0.1;
        ctx.state.props.onEndReachedThreshold = 0.05;
        setDidLayout(ctx);
        expect(start).toEqual([0]);
        ctx.state.scroll = 92;
        checkThresholds(ctx);
        expect(end).toEqual([]);
        expect(ctx.state.isEndReached).toBe(false);
        prepareReachedEdgeForNextUserScroll(ctx);
        checkThresholds(ctx, beginReachedEdgeUserScroll(ctx, 1));
        checkThresholds(ctx);
        expect(end).toEqual([0]);
    });

    for (const resetLayout of [false, true]) {
        it(`resets edge notifications only for fresh layout, resetLayout: ${resetLayout}`, () => {
            const { ctx, start, end } = scenario();
            setDidLayout(ctx);
            resetInitialRenderState(ctx, { resetInitialScroll: true, resetLayout });
            if (resetLayout) {
                expect(ctx.state.edgeReachedGate).toBeUndefined();
                expect(ctx.state.startReachedSnapshot).toBeUndefined();
                expect(ctx.state.endReachedSnapshot).toBeUndefined();
                checkThresholds(ctx);
                expect(start).toHaveLength(1);
                expect(end).toHaveLength(1);
            }
            setDidLayout(ctx);
            checkThresholds(ctx);
            expect(start).toHaveLength(resetLayout ? 2 : 1);
            expect(end).toHaveLength(resetLayout ? 2 : 1);
        });
    }
    for (const size of [0, 100, 474, 566, 987, 3000]) {
        for (const callbacks of ["none", "start", "end", "both"]) {
            it(`initial layout: content ${size}, callbacks ${callbacks}`, () => {
                const { ctx, start, end } = scenario(size, 474, callbacks);
                checkThresholds(ctx);
                checkThresholds(ctx);
                expect(start).toEqual([]);
                expect(end).toEqual([]);
                expect(ctx.state.edgeReachedGate).toBeUndefined();

                setDidLayout(ctx);
                checkThresholds(ctx);
                checkThresholds(ctx);
                // Empty data dispatches neither edge.
                expect(start).toEqual(size > 0 && (callbacks === "start" || callbacks === "both") ? [0] : []);
                expect(end).toEqual(
                    size > 0 && size <= 711 && (callbacks === "end" || callbacks === "both") ? [size - 474] : [],
                );
            });
        }
    }

    for (const layoutFirst of [false, true]) {
        it(`waits for layout and initial scroll, layout first: ${layoutFirst}`, () => {
            const { ctx, start, end } = scenario();
            ctx.state.initialScroll = { index: 14, viewPosition: 1 };
            checkThresholds(ctx);
            if (layoutFirst) setDidLayout(ctx);
            else ctx.state.didFinishInitialScroll = true;
            checkThresholds(ctx);
            expect(start).toEqual([]);
            expect(end).toEqual([]);
            ctx.state.scroll = 92;
            if (layoutFirst) ctx.state.didFinishInitialScroll = true;
            else setDidLayout(ctx);
            checkThresholds(ctx);
            checkThresholds(ctx);
            expect(start).toEqual([92]);
            expect(end).toEqual([0]);
        });
    }

    for (const edge of ["start", "end"] as const) {
        it(`allows a ${edge} callback registered after layout`, () => {
            const { ctx } = scenario(566, 474, "none");
            setDidLayout(ctx);
            const calls: number[] = [];
            if (edge === "start")
                ctx.state.props.onStartReached = ({ distanceFromStart }) => calls.push(distanceFromStart);
            else ctx.state.props.onEndReached = ({ distanceFromEnd }) => calls.push(distanceFromEnd);
            checkThresholds(ctx);
            checkThresholds(ctx);
            expect(calls).toEqual([edge === "start" ? 0 : 92]);
        });

        it(`retries only ${edge} once per explicit gesture with overlapping windows`, () => {
            const { ctx, start, end } = scenario();
            setDidLayout(ctx);
            for (let i = 0; i < 3; i++) {
                prepareReachedEdgeForNextUserScroll(ctx);
                const allowed = beginReachedEdgeUserScroll(ctx, edge === "start" ? -1 : 1);
                checkThresholds(ctx, allowed);
                checkThresholds(ctx);
                checkThresholds(ctx, beginReachedEdgeUserScroll(ctx, edge === "start" ? -1 : 1));
            }
            expect(start).toHaveLength(edge === "start" ? 4 : 1);
            expect(end).toHaveLength(edge === "end" ? 4 : 1);
        });
    }

    it("delivers the first end notification when an empty list receives data", () => {
        const { ctx, end } = scenario(0, 474, "end");
        setDidLayout(ctx);
        expect(end).toEqual([]);
        ctx.state.props.data = [{ id: 1 }];
        ctx.state.totalSize = 100;
        checkThresholds(ctx);
        checkThresholds(ctx);
        expect(end).toEqual([-374]);
    });

    for (const change of ["append", "prepend", "shrink", "resize", "inset"] as const) {
        it(`reports ${change} once only if data length changes within overlapping windows`, () => {
            const { ctx, start, end } = scenario();
            setDidLayout(ctx);
            if (change === "append" || change === "prepend") {
                ctx.state.props.data =
                    change === "prepend"
                        ? [{ id: 15 }, ...ctx.state.props.data]
                        : [...ctx.state.props.data, { id: 15 }];
                ctx.state.totalSize += 50;
                if (change === "prepend") ctx.state.scroll += 50;
            } else if (change === "shrink") ctx.state.totalSize = 100;
            else if (change === "resize") ctx.state.scrollLength = 600;
            else ctx.state.props.contentInset = { bottom: 100, left: 0, right: 0, top: 0 };
            checkThresholds(ctx);
            checkThresholds(ctx);
            const dataChanged = change === "append" || change === "prepend";
            expect(start).toEqual(dataChanged ? [0, change === "prepend" ? 50 : 0] : [0]);
            expect(end).toEqual(dataChanged ? [92, change === "append" ? 142 : 92] : [92]);
        });
    }

    for (const change of ["shrink", "resize"]) {
        it(`delivers a previously unreached end after ${change}`, () => {
            const { ctx, end } = scenario(1000, 474, "end");
            setDidLayout(ctx);
            expect(end).toEqual([]);
            if (change === "shrink") ctx.state.totalSize = 566;
            else ctx.state.scrollLength = 800;
            checkThresholds(ctx);
            checkThresholds(ctx);
            expect(end).toEqual([change === "shrink" ? 92 : 200]);
        });
    }

    for (const viewport of [314, 474]) {
        for (const threshold of [0.1, 0.5, 2]) {
            it(`short grid end-only: viewport ${viewport}, threshold ${threshold}`, () => {
                const { ctx, end } = scenario(566, viewport, "end", threshold);
                setDidLayout(ctx);
                const initialDistance = 566 - viewport;
                const expectedDistance = initialDistance <= threshold * viewport ? initialDistance : 0;
                ctx.state.scroll = initialDistance;
                checkThresholds(ctx);
                checkThresholds(ctx);
                expect(end).toEqual([expectedDistance]);
            });
        }
    }
});
