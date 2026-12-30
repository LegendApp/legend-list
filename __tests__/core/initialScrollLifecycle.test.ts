import { WorkKey } from "@/core/ScheduledWork";
import { Signal } from "@/state/Signal";
import { afterEach, beforeEach, describe, expect, it, type Mock, mock, spyOn } from "bun:test";
import { getLayoutOffsets, getLayoutValue, rebuildTestLayout } from "../helpers/layoutStore";
import "../setup";

import { evaluateBootstrapInitialScroll } from "../../src/core/bootstrapInitialScroll";
import * as checkFinishedScrollModule from "../../src/core/checkFinishedScroll";
import * as initialScrollModule from "../../src/core/initialScroll";
import {
    handleInitialScrollDataChange,
    handleInitialScrollLayoutReady,
    retargetActiveInitialScrollAtEnd,
} from "../../src/core/initialScrollLifecycle";
import { resetLayoutCachesForDataChange } from "../../src/core/resetLayoutCachesForDataChange";
import { Platform } from "../../src/platform/Platform";
import type { StateContext } from "../../src/state/state";
import { resetInitialRenderState, setInitialRenderState } from "../../src/utils/setInitialRenderState";
import { createMockContext } from "../__mocks__/createMockContext";

describe("initialScrollLifecycle", () => {
    let advanceCurrentInitialScrollSessionSpy: Mock<typeof initialScrollModule.advanceCurrentInitialScrollSession>;
    let checkFinishedScrollSpy: Mock<typeof checkFinishedScrollModule.checkFinishedScroll>;
    let originalRAF: typeof requestAnimationFrame;
    let originalPlatform: typeof Platform.OS;
    let rafCallbacks: FrameRequestCallback[];

    beforeEach(() => {
        rafCallbacks = [];
        originalPlatform = Platform.OS;
        originalRAF = globalThis.requestAnimationFrame;
        globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => {
            rafCallbacks.push(cb);
            return rafCallbacks.length;
        }) as any;
        advanceCurrentInitialScrollSessionSpy = spyOn(
            initialScrollModule,
            "advanceCurrentInitialScrollSession",
        ).mockImplementation(() => true);
        checkFinishedScrollSpy = spyOn(checkFinishedScrollModule, "checkFinishedScroll").mockImplementation(() => {});
    });

    afterEach(() => {
        rafCallbacks = [];
        globalThis.requestAnimationFrame = originalRAF;
        Platform.OS = originalPlatform;
        advanceCurrentInitialScrollSessionSpy.mockRestore();
        checkFinishedScrollSpy.mockRestore();
    });

    for (const didStartFreshData of [false, true]) {
        it(`only cancels previous scroll ownership and end-follow state for a fresh dataset (${didStartFreshData})`, () => {
            const ctx = createMockContext({ isFollowingEnd: true, isScrollActive: true });
            const state = ctx.state;
            const resolve = mock(() => {});
            const cancelCompletion = mock(() => {});
            const oldTarget = { animated: false, index: 3, isInitialScroll: true, offset: 6 };
            state.hasHadNonEmptyData = true;
            state.initialScroll = { index: 3, viewPosition: 1 };
            state.scrollingTo = oldTarget;
            state.scrollRequest = { resolve: resolve };
            state.maintainingScrollAtEnd = "pending-instant";
            state.pendingMaintainScrollAtEnd = true;
            state.userScrollContentSize = 1000;
            state.scheduledWork.register(WorkKey.platformScrollCompletion, cancelCompletion);
            state.endFollowInterrupted = true;
            state.visibleContentAnchor = { key: "reader", offset: 20 };
            state.pendingEndMeasurements = new Set(["tail"]);

            handleInitialScrollDataChange(ctx, {
                dataLength: 25,
                didDataChange: true,
                didStartFreshData,
                initialScrollAtEnd: true,
                latestInitialScroll: { index: 24, kind: "index", viewPosition: 1 },
                stylePaddingEnd: 0,
                useBootstrapInitialScroll: false,
            });

            expect(state.scrollingTo).toBe(didStartFreshData ? undefined : oldTarget);
            expect(state.pendingMaintainScrollAtEnd).toBe(!didStartFreshData);
            expect(state.userScrollContentSize).toBe(didStartFreshData ? undefined : 1000);
            expect(resolve).toHaveBeenCalledTimes(didStartFreshData ? 1 : 0);
            expect(cancelCompletion).toHaveBeenCalledTimes(didStartFreshData ? 1 : 0);
            expect(state.endFollowInterrupted).toBe(!didStartFreshData);
            expect(state.visibleContentAnchor).toEqual(didStartFreshData ? undefined : { key: "reader", offset: 20 });
            expect(state.pendingEndMeasurements).toEqual(didStartFreshData ? undefined : new Set(["tail"]));
            expect(ctx.values.get("isFollowingEnd")).toBe(!didStartFreshData);
            // Releasing the old request must not leave scroll-gated transitions disabled.
            expect(ctx.values.get("isScrollActive")).toBe(!didStartFreshData);
        });
    }

    for (const measured of [false, true]) {
        for (const target of ["end", "unread", "jump"] as const) {
            it(`seeds rapid mid-flight dataset switches from incoming positions (${target}, cached ${measured})`, () => {
                Platform.OS = "web";
                const dataA = Array.from({ length: 151 }, (_, index) => ({ id: `a-${index}` }));
                const dataB = Array.from({ length: 19 }, (_, index) => ({ id: `b-${index}` }));
                const ctx = createMockContext(
                    { footerSize: 0, [Signal.numColumns]: 1, [Signal.stylePaddingTop]: 0 },
                    {
                        hasHadNonEmptyData: true,
                        initialScroll: {
                            bootstrap: { mountFrameCount: 0, passCount: 0, scroll: 1298, seedContentOffset: 1298 },
                            kind: "index",
                        },
                        props: {
                            data: dataB,
                            estimatedItemSize: 86,
                            keyExtractor: (item: { id: string }) => item.id,
                        },
                        scrollLength: 648,
                    },
                );
                const sizeAt = (index: number) => (index % 7 === 0 ? 600 : 86);
                if (measured) {
                    for (const data of [dataA, dataB]) {
                        data.forEach((item, index) => {
                            ctx.state.sizes.set(item.id, sizeAt(index));
                            ctx.state.sizesKnown.set(item.id, sizeAt(index));
                        });
                    }
                }
                rebuildTestLayout(ctx);
                expect(getLayoutOffsets(ctx.state)).toHaveLength(19);

                // Do not run queued frames between switches: each destination supersedes an active bootstrap.
                for (const data of [dataA, dataB, dataA]) {
                    const index =
                        target === "end" ? data.length - 1 : data === dataB ? 10 : target === "unread" ? 75 : 130;
                    ctx.state.props.data = data;
                    handleInitialScrollDataChange(ctx, {
                        dataLength: data.length,
                        didDataChange: true,
                        didStartFreshData: true,
                        initialScrollAtEnd: target === "end",
                        latestInitialScroll: { index, kind: "index", viewPosition: target === "end" ? 1 : 0 },
                        stylePaddingEnd: 0,
                        useBootstrapInitialScroll: true,
                    });
                    const position = Array.from({ length: index }, (_, i) => (measured ? sizeAt(i) : 86)).reduce(
                        (a, b) => a + b,
                        0,
                    );
                    const expectedOffset =
                        target === "end" ? position + (measured ? sizeAt(index) : 86) - 648 : position;
                    expect(getLayoutOffsets(ctx.state)).toHaveLength(data.length);
                    expect(getLayoutValue(ctx.state, "positions", index)).toBe(position);
                    expect(ctx.state.initialScroll?.bootstrap?.scroll).toBe(expectedOffset);
                }

                // Measurements arriving after the last switch must refine the new target, never restore B's offset.
                dataA.forEach((item, index) => {
                    ctx.state.sizes.set(item.id, sizeAt(index) + 60);
                    ctx.state.sizesKnown.set(item.id, sizeAt(index) + 60);
                });
                resetLayoutCachesForDataChange(ctx.state);
                rebuildTestLayout(ctx);
                evaluateBootstrapInitialScroll(ctx);
                const finalTargetIndex = ctx.state.initialScroll!.index!;
                const expected =
                    getLayoutValue(ctx.state, "positions", finalTargetIndex)! +
                    (target === "end" ? sizeAt(finalTargetIndex) + 60 - 648 : 0);
                expect(ctx.state.initialScroll?.bootstrap?.scroll).toBe(expected);
            });
        }
    }

    it("switches from a pending end bootstrap to a fresh offset without inheriting the old viewport", () => {
        const ctx = createMockContext(
            {},
            {
                hasHadNonEmptyData: true,
                initialScroll: {
                    bootstrap: { mountFrameCount: 7, passCount: 2, scroll: 900, seedContentOffset: 900 },
                    index: 24,
                    kind: "end",
                    preserveForBottomPadding: true,
                    viewPosition: 1,
                },
                props: { data: [1, 2, 3] },
            },
        );
        handleInitialScrollDataChange(ctx, {
            dataLength: 3,
            didDataChange: true,
            didStartFreshData: true,
            initialScrollAtEnd: false,
            latestInitialScroll: { contentOffset: 60, index: 0, kind: "offset", viewOffset: 0 },
            stylePaddingEnd: 0,
            useBootstrapInitialScroll: false,
        });
        expect(ctx.state.initialScroll?.bootstrap).toBeUndefined();
        expect(ctx.state.initialScroll?.viewPosition).toBeUndefined();
        expect(ctx.state.initialScroll?.preserveForBottomPadding).toBeUndefined();
        expect(ctx.state.initialScroll?.contentOffset).toBe(60);
    });

    for (const offset of [-116, 0, 250]) {
        it(`reveals fresh data already at offset ${offset} without a native scroll event`, () => {
            advanceCurrentInitialScrollSessionSpy.mockRestore();
            checkFinishedScrollSpy.mockRestore();
            Platform.OS = "ios";
            const data = Array.from({ length: 30 }, (_, index) => ({ id: `item-${index}` }));
            const ctx = createMockContext(
                { readyToRender: true },
                {
                    didContainersLayout: true,
                    didFinishInitialScroll: true,
                    hasHadNonEmptyData: true,
                    hasScrolled: true,
                    initialScroll: { kind: "offset" },
                    lastNativeScroll: offset,
                    props: { contentInset: { top: 116 }, data },
                    queuedInitialLayout: true,
                    scroll: offset,
                    scrollLength: 874,
                    scrollPending: offset,
                },
            );
            const scrollTo = mock(() => {});
            ctx.state.refScroller.current = { getScrollableNode: () => ({}), scrollTo } as any;
            const changeData = (nextData: typeof data, didStartFreshData: boolean) => {
                ctx.state.props.data = nextData;
                handleInitialScrollDataChange(ctx, {
                    dataLength: nextData.length,
                    didDataChange: true,
                    didStartFreshData,
                    initialScrollAtEnd: false,
                    latestInitialScroll: { contentOffset: offset, index: 0, kind: "offset", viewOffset: 0 },
                    stylePaddingEnd: 0,
                    useBootstrapInitialScroll: false,
                });
            };

            try {
                changeData([], false);
                resetInitialRenderState(ctx, { resetInitialScroll: true, resetLayout: true });
                changeData(data, true);
                expect(ctx.values.get("readyToRender")).toBe(false);
                expect(ctx.state.scrollingTo).toBeUndefined();

                ctx.state.queuedInitialLayout = true;
                setInitialRenderState(ctx, { didLayout: true });
                handleInitialScrollLayoutReady(ctx);
                for (const callback of rafCallbacks.splice(0)) callback(16);

                expect(ctx.state.didFinishInitialScroll).toBe(true);
                expect(ctx.values.get("readyToRender")).toBe(true);
                expect(ctx.state.initialScroll).toBeUndefined();
                expect(ctx.state.scrollingTo).toBeUndefined();
                expect(ctx.state.scroll).toBe(offset);
                expect(scrollTo).not.toHaveBeenCalled();
            } finally {
                ctx.state.scheduledWork.dispose();
            }
        });
    }

    it("replays finished offset-only initial scrolls when data arrives after an empty mount", () => {
        const ctx = createMockContext(
            {
                adaptiveRender: "normal",
                readyToRender: true,
            },
            {
                didContainersLayout: true,
                didFinishInitialScroll: true,
                initialScroll: {
                    contentOffset: 250,
                    index: 0,
                    kind: "offset",
                    viewOffset: 0,
                },

                props: {
                    adaptiveRender: {
                        initialMode: "light",
                    },
                    data: Array.from({ length: 5 }, (_, index) => ({ id: `item-${index}` })),
                },
                queuedInitialLayout: true,
            },
        );

        handleInitialScrollDataChange(ctx, {
            dataLength: ctx.state.props.data.length,
            didDataChange: true,
            initialScrollAtEnd: false,
            latestInitialScroll: ctx.state.initialScroll,
            stylePaddingEnd: 0,
            useBootstrapInitialScroll: false,
        });

        expect(ctx.state.didContainersLayout).toBe(true);
        expect(ctx.state.didFinishInitialScroll).toBe(false);
        expect(ctx.values.get("readyToRender")).toBe(false);
        expect(ctx.values.get("adaptiveRender")).toBe("light");
        expect(ctx.state.initialScroll ?? ctx.state.initialScrollAnchor).toMatchObject({
            kind: "offset",
        });
        expect(advanceCurrentInitialScrollSessionSpy).toHaveBeenCalledWith(ctx);
    });

    it("replays layout-ready measured initial scrolls from the lifecycle owner", () => {
        const ctx = createMockContext(
            {},
            {
                initialScroll: {
                    index: 5,
                    kind: "index",
                    viewOffset: 100,
                },
            },
        );

        handleInitialScrollLayoutReady(ctx);
        rafCallbacks.shift()?.(0);

        expect(advanceCurrentInitialScrollSessionSpy).toHaveBeenCalledTimes(2);
        expect(advanceCurrentInitialScrollSessionSpy).toHaveBeenNthCalledWith(
            1,
            ctx,
            expect.objectContaining({ forceScroll: true }),
        );
        expect(advanceCurrentInitialScrollSessionSpy).toHaveBeenNthCalledWith(
            2,
            ctx,
            expect.objectContaining({ forceScroll: true }),
        );
    });

    it("does not schedule a second layout-ready pass for offset-only initial scrolls", () => {
        const ctx = createMockContext(
            {},
            {
                initialScroll: {
                    contentOffset: 250,
                    index: 0,
                    kind: "offset",
                    viewOffset: 0,
                },
            },
        );

        handleInitialScrollLayoutReady(ctx);

        expect(advanceCurrentInitialScrollSessionSpy).toHaveBeenCalledTimes(1);
        expect(advanceCurrentInitialScrollSessionSpy).toHaveBeenCalledWith(
            ctx,
            expect.objectContaining({ forceScroll: true }),
        );
    });

    it("queues aligned completion checks from lifecycle-owned layout handling", () => {
        const ctx = createMockContext(
            {},
            {
                initialScroll: {
                    index: 5,
                    kind: "index",
                    viewOffset: 100,
                },

                scrollingTo: {
                    animated: false,
                    index: 5,
                    isInitialScroll: true,
                    offset: 220,
                    targetOffset: 220,
                    viewOffset: 0,
                } as StateContext["state"]["scrollingTo"],
                scrollPending: 220,
            },
        );

        handleInitialScrollLayoutReady(ctx);
        rafCallbacks.shift()?.(0);

        expect(checkFinishedScrollSpy).toHaveBeenCalledWith(ctx, { onlyIfAligned: true });
    });

    it("retargets unfinished bottom-aligned bootstrap initial scrolls", () => {
        const ctx = createMockContext(
            {},
            {
                didFinishInitialScroll: false,
                initialScroll: {
                    index: 2,
                    kind: "index",
                    viewPosition: 1,
                },

                props: {
                    data: [1, 2, 3],
                },
            },
        );

        expect(retargetActiveInitialScrollAtEnd(ctx)).toBe(true);
        expect(advanceCurrentInitialScrollSessionSpy).toHaveBeenCalledWith(
            ctx,
            expect.objectContaining({ forceScroll: true }),
        );
    });

    it("corrects finished bottom-aligned end anchors after inset changes", () => {
        const data = Array.from({ length: 4 }, (_, index) => ({ id: `item-${index}` }));
        const ctx = createMockContext(
            {
                readyToRender: true,
                totalSize: 400,
            },
            {
                didFinishInitialScroll: true,
                idCache: data.map((item) => item.id),
                indexByKey: new Map(
                    data.map((item, index) => {
                        return [item.id, index];
                    }),
                ),
                initialScrollAnchor: {
                    index: 2,
                    viewOffset: 0,
                    viewPosition: 1,
                } as StateContext["state"]["initialScroll"],
                positions: [0, 100, 200, 300],
                props: {
                    data,
                    estimatedItemSize: 100,
                },
                scroll: 150,
                scrollLength: 100,
                scrollPending: 150,
                sizes: new Map(
                    data.map((item) => {
                        return [item.id, 100];
                    }),
                ),
            },
        );
        ctx.state.refScroller = {
            current: {
                getCurrentScrollOffset: () => ctx.state.scroll,
                getScrollableNode: () => ({}),
                scrollTo: () => {},
            },
        } as StateContext["state"]["refScroller"];

        expect(retargetActiveInitialScrollAtEnd(ctx)).toBe(true);
        rafCallbacks.shift()?.(0);
        ctx.state.scheduledWork.cancel(WorkKey.clearMVCPScrollIgnore);
        expect(advanceCurrentInitialScrollSessionSpy).not.toHaveBeenCalledWith(
            ctx,
            expect.objectContaining({ forceScroll: true }),
        );
        expect(ctx.state.scroll).toBe(200);
        expect(ctx.state.initialScroll ?? ctx.state.initialScrollAnchor).toMatchObject({
            index: 2,
            viewOffset: 0,
            viewPosition: 1,
        });
    });

    it("recomputes initialScrollAtEnd targets from the lifecycle-owned data-change path", () => {
        const data = Array.from({ length: 5 }, (_, index) => ({ id: `item-${index}` }));
        const ctx = createMockContext(
            {
                footerSize: 0,
            },
            {
                initialScroll: {
                    bootstrap: {
                        mountFrameCount: 2,
                        passCount: 4,
                        scroll: 50,
                        seedContentOffset: 50,
                    },
                    contentOffset: undefined,
                    index: 1,
                    kind: "index",
                    viewOffset: 0,
                    viewPosition: 1,
                },

                positions: [0, 50, 100, 150, 200],
                props: {
                    data,
                    estimatedItemSize: 50,
                },
                scrollLength: 100,
            },
        );

        handleInitialScrollDataChange(ctx, {
            dataLength: data.length,
            didDataChange: true,
            initialScrollAtEnd: true,
            latestInitialScroll: ctx.state.initialScroll,
            stylePaddingEnd: 0,
            useBootstrapInitialScroll: true,
        });

        expect((ctx.state.initialScroll ?? ctx.state.initialScrollAnchor)?.contentOffset).toBeUndefined();
        expect((ctx.state.initialScroll ?? ctx.state.initialScrollAnchor)?.index).toBe(4);
        expect((ctx.state.initialScroll ?? ctx.state.initialScrollAnchor)?.viewOffset).toBeCloseTo(0);
        expect((ctx.state.initialScroll ?? ctx.state.initialScrollAnchor)?.viewPosition).toBe(1);
        expect(ctx.state.initialScroll ?? ctx.state.initialScrollAnchor).toMatchObject({
            bootstrap: {
                passCount: 0,
            },
            kind: "index",
        });
    });
});
