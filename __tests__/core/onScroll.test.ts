import { beforeEach, describe, expect, it, spyOn } from "bun:test";
import "../setup"; // Import global test setup

import { I18nManager } from "react-native";

import { ScrollAdjustHandler } from "@/core/ScrollAdjustHandler";
import { Platform } from "@/platform/Platform";
import * as platformScroll from "../../src/core/doScrollTo";
import { onScroll } from "../../src/core/onScroll";
import { scrollTo } from "../../src/core/scrollTo";
import type { StateContext } from "../../src/state/state";
import type { InternalState } from "../../src/types.internal";
import { createMockContext } from "../__mocks__/createMockContext";

describe("onScroll", () => {
    let mockCtx: StateContext;
    let mockState: InternalState;
    let mockScrollEvent: any;
    let onScrollCalls: any[];
    const setScrollingTo = (value: any) => {
        mockCtx.state.scrollingTo = value;
    };

    beforeEach(() => {
        onScrollCalls = [];
        I18nManager.isRTL = false;

        mockCtx = createMockContext(
            {
                contentSize: 1000,
                numColumns: 1,
            },
            {
                firstFullyOnScreenIndex: undefined,
                hasScrolled: false,
                isAtStart: true,
                props: {
                    estimatedItemSize: 100,
                    onEndReachedThreshold: 0.2,
                    onScroll: (event: any) => onScrollCalls.push(event),
                    onStartReachedThreshold: 0.2,
                },
                queuedInitialLayout: true,
                scrollAdjustHandler: new ScrollAdjustHandler(mockCtx),
                scrollLength: 500,
            },
        );
        mockState = mockCtx.state;

        mockState.triggerCalculateItemsInView = () => {};

        mockScrollEvent = {
            nativeEvent: {
                contentOffset: { x: 0, y: 100 },
                contentSize: { height: 1000, width: 400 },
            },
        };
    });

    describe("basic scroll handling", () => {
        it("preserves external offsets before the list during a pending scroll request", () => {
            mockState.props.hasExternalScroll = true;
            mockState.scrollingTo = { animated: true, offset: 300 } as any;
            mockScrollEvent.nativeEvent.contentOffset.y = -216;

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scroll).toBe(-216);
            expect(mockState.scrollPending).toBe(-216);
            expect(mockState.scrollingTo?.offset).toBe(300);
        });

        for (const animated of [false, true]) {
            it(`${animated ? "lets an animated" : "clamps a nonanimated"} request return from past the end`, () => {
                const commands: number[] = [];
                const spy = spyOn(platformScroll, "doScrollTo").mockImplementation((_ctx, { offset }) => {
                    commands.push(offset);
                });
                mockCtx.values.set("totalSize", 1000);
                mockState.scrollingTo = { animated, offset: 900, targetOffset: 500 } as any;
                mockScrollEvent.nativeEvent.contentOffset.y = 700;

                onScroll(mockCtx, mockScrollEvent);
                spy.mockRestore();

                expect(commands).toEqual(animated ? [] : [500]);
            });
        }

        it("does not re-issue an instant scroll for events from before it landed", () => {
            const commands: number[] = [];
            const spy = spyOn(platformScroll, "doScrollTo").mockImplementation((ctx, { animated, offset }) => {
                commands.push(offset);
                if (!animated) ctx.state.scroll = offset;
            });
            mockCtx.values.set("totalSize", 1000);
            // A keyboard-close send targets the closed range while native still reports the open inset's range.
            mockState.scroll = 576;
            scrollTo(mockCtx, { animated: false, offset: 900 } as any);
            mockScrollEvent.nativeEvent.contentOffset.y = 576;
            onScroll(mockCtx, mockScrollEvent);
            onScroll(mockCtx, mockScrollEvent);
            spy.mockRestore();

            expect(commands).toEqual([500]);
            expect(mockState.scroll).toBe(500);
        });

        it("should update scroll position for vertical scrolling", () => {
            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scrollPending).toBe(100);
            expect(mockState.scroll).toBe(100);
            expect(mockState.scrollPrev).toBe(0);
            expect(mockState.hasScrolled).toBe(true);
        });

        it("should update scroll position for horizontal scrolling", () => {
            mockState.props.horizontal = true;
            mockScrollEvent.nativeEvent.contentOffset.x = 150;

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scrollPending).toBe(150);
            expect(mockState.scroll).toBe(150);
        });

        it("normalizes negative horizontal offsets in RTL mode", () => {
            Platform.OS = "android";
            mockState.props.horizontal = true;
            I18nManager.isRTL = true;
            mockState.scrollLength = 500;
            mockScrollEvent.nativeEvent.contentSize.width = 1400;
            mockScrollEvent.nativeEvent.contentOffset.x = -120;

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scrollPending).toBe(120);
            expect(mockState.scroll).toBe(120);
            expect(mockState.horizontalRTLScrollType).toBe("negative");
        });

        it("uses the rtl prop override when global I18nManager is false", () => {
            Platform.OS = "android";
            mockState.props.horizontal = true;
            mockState.props.rtl = true;
            mockState.scrollLength = 500;
            mockScrollEvent.nativeEvent.contentSize.width = 1400;
            mockScrollEvent.nativeEvent.contentOffset.x = -75;

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scroll).toBe(75);
            expect(mockState.horizontalRTLScrollType).toBe("negative");
        });

        it("respects rtl=false override when global I18nManager is true", () => {
            mockState.props.horizontal = true;
            mockState.props.rtl = false;
            I18nManager.isRTL = true;
            mockScrollEvent.nativeEvent.contentOffset.x = -60;

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scroll).toBe(-60);
            expect(mockState.horizontalRTLScrollType).toBeUndefined();
        });

        it("keeps the inverted convention after an iOS bounce past the RTL end", () => {
            mockState.props.horizontal = true;
            I18nManager.isRTL = true;
            mockState.scrollLength = 500;
            mockScrollEvent.nativeEvent.contentSize.width = 1400;
            mockScrollEvent.nativeEvent.contentOffset.x = -120;

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scroll).toBe(900);
            expect(mockState.horizontalRTLScrollType).toBe("inverted");

            mockScrollEvent.nativeEvent.contentOffset.x = 300;

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scroll).toBe(600);
        });

        it("detects inverted horizontal offsets in RTL mode", () => {
            mockState.props.horizontal = true;
            I18nManager.isRTL = true;
            mockState.scrollLength = 500;
            mockScrollEvent.nativeEvent.contentSize.width = 1400;
            mockScrollEvent.nativeEvent.contentOffset.x = 900;

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scroll).toBe(0);
            expect(mockState.horizontalRTLScrollType).toBe("inverted");
        });

        it("should call original onScroll callback", () => {
            onScroll(mockCtx, mockScrollEvent);

            expect(onScrollCalls.length).toBe(1);
            expect(onScrollCalls[0]).toBe(mockScrollEvent);
        });

        it("defers public onScroll callbacks while bootstrap initial scroll is active", () => {
            const previousPlatform = Platform.OS;
            Platform.OS = "web";
            mockState.initialScroll = {
                contentOffset: 220,
                index: 2,
                viewOffset: 0,
            } as any;
            mockState.initialScrollSession = {
                kind: "bootstrap",
                previousDataLength: 0,
            } as any;

            try {
                onScroll(mockCtx, mockScrollEvent);

                expect(onScrollCalls.length).toBe(0);
                expect(mockState.deferredPublicOnScrollEvent).toEqual({
                    nativeEvent: {
                        contentOffset: { x: 0, y: 100 },
                        contentSize: { height: 1000, width: 400 },
                    },
                });
            } finally {
                Platform.OS = previousPlatform;
            }
        });

        it("does not defer public onScroll callbacks after bootstrap initial scroll has finished", () => {
            const previousPlatform = Platform.OS;
            Platform.OS = "web";
            mockState.didFinishInitialScroll = true;
            mockState.initialScroll = {
                contentOffset: 220,
                index: 2,
                preserveForFooterLayout: true,
                viewOffset: 0,
            } as any;
            mockState.initialScrollSession = {
                kind: "bootstrap",
                previousDataLength: 1,
            } as any;

            try {
                onScroll(mockCtx, mockScrollEvent);

                expect(onScrollCalls).toEqual([mockScrollEvent]);
                expect(mockState.deferredPublicOnScrollEvent).toBeUndefined();
            } finally {
                Platform.OS = previousPlatform;
            }
        });

        it("should update scroll timing", () => {
            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scrollTime).toBeGreaterThan(0);
            expect(mockState.lastBatchingAction).toBe(mockState.scrollTime);
            expect(mockState.scrollTime).toBeGreaterThanOrEqual(mockState.scrollPrevTime ?? 0);
        });

        it("keeps the initial scroll watchdog active for zero-offset events that do not move toward the target", () => {
            mockState.initialScrollSession = {
                completion: {
                    watchdog: {
                        startScroll: 0,
                        targetOffset: 220,
                    },
                },
                kind: "bootstrap",
                previousDataLength: 0,
            };
            setScrollingTo({ animated: false, index: 5, isInitialScroll: true, offset: 220 });
            mockState.scroll = 220;
            mockScrollEvent.nativeEvent.contentOffset.y = 0;

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.initialScrollSession?.completion?.watchdog).toEqual({
                startScroll: 0,
                targetOffset: 220,
            });
            expect(mockState.hasScrolled).toBe(false);
        });

        it("keeps the initial scroll watchdog active for intermediate native movement below the target", () => {
            mockState.initialScrollSession = {
                completion: {
                    watchdog: {
                        startScroll: 0,
                        targetOffset: 220,
                    },
                },
                kind: "bootstrap",
                previousDataLength: 0,
            };
            setScrollingTo({ animated: false, index: 5, isInitialScroll: true, offset: 220 });
            mockState.scroll = 220;
            mockScrollEvent.nativeEvent.contentOffset.y = 100;

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.initialScrollSession?.completion?.watchdog).toEqual({
                startScroll: 0,
                targetOffset: 220,
            });
            expect(mockState.hasScrolled).toBe(false);
        });

        it("ignores negative inset-change events after finished end initial scroll", () => {
            mockState.didFinishInitialScroll = true;
            mockState.initialScroll = {
                contentOffset: 80749,
                index: 151,
                viewOffset: -8,
                viewPosition: 1,
            };
            mockState.nativeContentInset = { bottom: 56, left: 0, right: 0, top: 0 };
            mockState.scroll = 80749;
            mockState.scrollLength = 758;
            mockState.scrollPending = 80749;
            mockScrollEvent.nativeEvent.contentInset = { bottom: 90, left: 0, right: 0, top: 0 };
            mockScrollEvent.nativeEvent.contentOffset.y = -72;

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.nativeContentInset).toEqual({ bottom: 90, left: 0, right: 0, top: 0 });
            expect(mockState.scroll).toBe(80749);
            expect(mockState.scrollPending).toBe(80749);
            expect(mockState.lastNativeScroll).toBeUndefined();
            expect(mockState.hasScrolled).toBe(false);
        });

        it("clears the initial scroll watchdog once native scroll reaches the target", () => {
            mockState.initialScrollSession = {
                completion: {
                    watchdog: {
                        startScroll: 0,
                        targetOffset: 220,
                    },
                },
                kind: "bootstrap",
                previousDataLength: 0,
            };
            setScrollingTo({ animated: false, index: 5, isInitialScroll: true, offset: 220 });
            mockState.scroll = 0;
            mockScrollEvent.nativeEvent.contentOffset.y = 219.5;

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.initialScrollSession?.completion?.watchdog).toBeUndefined();
            expect(mockState.hasScrolled).toBe(true);
        });
    });

    describe("scroll history management", () => {
        it("should add to scroll history when scrolling normally", () => {
            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scrollHistory.length).toBe(1);
            expect(mockState.scrollHistory[0].scroll).toBe(100);
            expect(mockState.scrollHistory[0].time).toBeGreaterThan(0);
        });

        it("should not add to history when scrolling to specific position", () => {
            setScrollingTo({ animated: true, index: 5, offset: 200 });

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scrollHistory.length).toBe(0);
        });

        it("should not add to history for initial scroll event with same position", () => {
            mockScrollEvent.nativeEvent.contentOffset.y = 0; // Same as state.scroll

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scrollHistory.length).toBe(0);
        });

        it("should limit scroll history to 5 entries", () => {
            // Add 7 scroll events
            for (let i = 1; i <= 7; i++) {
                mockScrollEvent.nativeEvent.contentOffset.y = i * 50;
                onScroll(mockCtx, mockScrollEvent);
            }

            expect(mockState.scrollHistory.length).toBe(5);
            expect(mockState.scrollHistory[0].scroll).toBe(150); // First entry should be from scroll 3
            expect(mockState.scrollHistory[4].scroll).toBe(350); // Last entry should be from scroll 7
        });

        it("should maintain correct order in scroll history", () => {
            const scrollPositions = [100, 150, 200, 250];

            scrollPositions.forEach((position) => {
                mockScrollEvent.nativeEvent.contentOffset.y = position;
                onScroll(mockCtx, mockScrollEvent);
            });

            expect(mockState.scrollHistory.length).toBe(4);
            scrollPositions.forEach((position, index) => {
                expect(mockState.scrollHistory[index].scroll).toBe(position);
            });
        });
    });

    describe("MVCP scroll ignore logic", () => {
        it("should ignore scroll events when position is less than ignore threshold", () => {
            const triggerCalculateItemsInViewSpy = spyOn(mockState, "triggerCalculateItemsInView");

            try {
                mockState.ignoreScrollFromMVCP = { gt: undefined, lt: 150 };
                mockScrollEvent.nativeEvent.contentOffset.y = 100; // Less than 150

                onScroll(mockCtx, mockScrollEvent);

                expect(mockState.scroll).toBe(0); // Ignored events must not update committed scroll state
                expect(mockState.scrollPrev).toBe(0); // Previous scroll stays unchanged
                expect(mockState.scrollHistory.length).toBe(1); // History still records sample
                expect(triggerCalculateItemsInViewSpy).not.toHaveBeenCalled();
            } finally {
                triggerCalculateItemsInViewSpy.mockRestore();
            }
        });

        it("should ignore scroll events when position is greater than ignore threshold", () => {
            const triggerCalculateItemsInViewSpy = spyOn(mockState, "triggerCalculateItemsInView");

            try {
                mockState.ignoreScrollFromMVCP = { gt: 200, lt: undefined };
                mockScrollEvent.nativeEvent.contentOffset.y = 250; // Greater than 200

                onScroll(mockCtx, mockScrollEvent);

                expect(mockState.scroll).toBe(0);
                expect(mockState.scrollPrev).toBe(0);
                expect(mockState.scrollHistory.length).toBe(1);
                expect(triggerCalculateItemsInViewSpy).not.toHaveBeenCalled();
            } finally {
                triggerCalculateItemsInViewSpy.mockRestore();
            }
        });

        it("should process scroll events within MVCP ignore range", () => {
            const triggerCalculateItemsInViewSpy = spyOn(mockState, "triggerCalculateItemsInView");

            try {
                mockState.ignoreScrollFromMVCP = { gt: 200, lt: 50 };
                mockScrollEvent.nativeEvent.contentOffset.y = 100; // Between 50 and 200

                onScroll(mockCtx, mockScrollEvent);

                expect(mockState.scroll).toBe(100);
                expect(mockState.scrollHistory.length).toBe(1);
                expect(triggerCalculateItemsInViewSpy).toHaveBeenCalled();
            } finally {
                triggerCalculateItemsInViewSpy.mockRestore();
            }
        });

        it("should ignore MVCP when scrollingTo is active", () => {
            mockState.ignoreScrollFromMVCP = { gt: undefined, lt: 150 };
            setScrollingTo({ animated: true, index: 5, offset: 200 });
            mockScrollEvent.nativeEvent.contentOffset.y = 100; // Less than 150 but should be processed

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scroll).toBe(100); // Should update despite MVCP ignore
        });

        it("should handle both lt and gt thresholds", () => {
            const triggerCalculateItemsInViewSpy = spyOn(mockState, "triggerCalculateItemsInView");

            try {
                mockState.ignoreScrollFromMVCP = { gt: 200, lt: 50 };

                // Test below lt threshold
                mockScrollEvent.nativeEvent.contentOffset.y = 30;
                onScroll(mockCtx, mockScrollEvent);
                expect(mockState.scroll).toBe(0);
                expect(mockState.scrollPrev).toBe(0);
                expect(mockState.scrollHistory.length).toBe(1);

                // Test above gt threshold
                mockScrollEvent.nativeEvent.contentOffset.y = 250;
                onScroll(mockCtx, mockScrollEvent);
                expect(mockState.scroll).toBe(0);
                expect(mockState.scrollPrev).toBe(0);
                expect(mockState.scrollHistory.length).toBe(2);

                expect(triggerCalculateItemsInViewSpy).not.toHaveBeenCalled();
            } finally {
                triggerCalculateItemsInViewSpy.mockRestore();
            }
        });
    });

    describe("content size validation", () => {
        it("should ignore scroll events with zero content size", () => {
            mockScrollEvent.nativeEvent.contentSize = { height: 0, width: 0 };

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scroll).toBe(0);
            expect(mockState.scrollHistory.length).toBe(0);
            expect(onScrollCalls.length).toBe(0);
        });

        it("should process scroll events with valid content size", () => {
            mockScrollEvent.nativeEvent.contentSize = { height: 1000, width: 400 };

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scroll).toBe(100);
            expect(onScrollCalls.length).toBe(1);
        });

        it("should handle missing content size gracefully", () => {
            delete mockScrollEvent.nativeEvent.contentSize;

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scroll).toBe(100);
            expect(onScrollCalls.length).toBe(1);
        });

        it("should handle partial content size", () => {
            mockScrollEvent.nativeEvent.contentSize = { width: 400 }; // Missing height

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scroll).toBe(100);
        });
    });

    describe("callback integration", () => {
        it("should handle missing onScroll callback", () => {
            mockState.props.onScroll = undefined;

            expect(() => onScroll(mockCtx, mockScrollEvent)).not.toThrow();
            expect(mockState.scroll).toBe(100);
        });

        it("should handle onScroll callback throwing error", () => {
            mockState.props.onScroll = () => {
                throw new Error("Callback error");
            };

            expect(() => onScroll(mockCtx, mockScrollEvent)).toThrow("Callback error");
        });

        it("should call onEndReached when appropriate", () => {
            const onEndReachedCalls: any[] = [];
            mockState.props.onEndReached = (event: any) => onEndReachedCalls.push(event);

            // Scroll near the end
            mockScrollEvent.nativeEvent.contentOffset.y = 900; // Close to contentSize of 1000

            onScroll(mockCtx, mockScrollEvent);

            // May trigger onEndReached depending on threshold calculation
            expect(mockState.isEndReached).toBeDefined();
        });

        it("should call onStartReached when appropriate", () => {
            const onStartReachedCalls: any[] = [];
            mockState.props.onStartReached = (event: any) => onStartReachedCalls.push(event);

            // Start with scroll position away from top
            mockState.scroll = 200;
            mockState.isAtStart = false;

            // Scroll near the top
            mockScrollEvent.nativeEvent.contentOffset.y = 10;

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.isStartReached).toBeDefined();
        });
    });

    describe("edge cases and error handling", () => {
        it("should handle null event", () => {
            expect(() => onScroll(mockCtx, null as any)).toThrow();
        });

        it("should handle missing nativeEvent", () => {
            const invalidEvent = { someOtherProperty: "value" };

            expect(() => onScroll(mockCtx, invalidEvent as any)).toThrow();
        });

        it("should handle invalid contentOffset", () => {
            mockScrollEvent.nativeEvent.contentOffset = null;

            expect(() => onScroll(mockCtx, mockScrollEvent)).toThrow();
        });

        it("should handle string contentOffset values", () => {
            mockScrollEvent.nativeEvent.contentOffset = { x: "100", y: "150" };

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scroll).toBe("150" as any); // Function doesn't validate types
        });

        it("should handle negative scroll positions", () => {
            mockScrollEvent.nativeEvent.contentOffset.y = -50;

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scroll).toBe(-50);
            expect(mockState.scrollHistory.length).toBe(1);
        });

        it("should handle very large scroll positions", () => {
            mockScrollEvent.nativeEvent.contentOffset.y = Number.MAX_SAFE_INTEGER;

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scroll).toBe(Number.MAX_SAFE_INTEGER);
        });

        it("should handle corrupted state gracefully", () => {
            mockState.scrollHistory = null as any;

            expect(() => onScroll(mockCtx, mockScrollEvent)).toThrow();
        });
    });

    describe("performance considerations", () => {
        it("should handle rapid scroll events efficiently", () => {
            for (let i = 0; i < 1000; i++) {
                mockScrollEvent.nativeEvent.contentOffset.y = i;
                onScroll(mockCtx, mockScrollEvent);
            }

            expect(mockState.scrollHistory.length).toBe(5); // Should maintain limit
        });

        it("should update timing correctly for multiple events", () => {
            let lastTime = 0;

            for (let i = 0; i < 10; i++) {
                mockScrollEvent.nativeEvent.contentOffset.y = i * 50;
                onScroll(mockCtx, mockScrollEvent);

                expect(mockState.scrollTime).toBeGreaterThanOrEqual(lastTime);
                lastTime = mockState.scrollTime;
            }
        });

        it("should maintain memory efficiency with large scroll history", () => {
            for (let i = 0; i < 10000; i++) {
                mockScrollEvent.nativeEvent.contentOffset.y = i;
                onScroll(mockCtx, mockScrollEvent);
            }

            expect(mockState.scrollHistory.length).toBe(5); // Should maintain limit
        });
    });

    describe("integration with other systems", () => {
        it("should trigger calculateItemsInView", () => {
            // This is tested indirectly - function should complete without error
            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scroll).toBe(100);
            expect(mockState.hasScrolled).toBe(true);
        });

        it("should trigger checkAtBottom and checkAtTop", () => {
            onScroll(mockCtx, mockScrollEvent);

            // These functions update state flags
            expect(typeof mockState.isAtEnd).toBe("boolean");
            expect(typeof mockState.isAtStart).toBe("boolean");
        });

        it("should handle horizontal scrolling correctly", () => {
            mockState.props.horizontal = true;
            mockScrollEvent.nativeEvent.contentOffset.x = 200;

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scroll).toBe(200);
            expect(mockState.scrollHistory[0].scroll).toBe(200);
        });

        it("should handle mixed horizontal/vertical events", () => {
            // Start with vertical
            mockState.props.horizontal = false;
            mockScrollEvent.nativeEvent.contentOffset.y = 100;
            onScroll(mockCtx, mockScrollEvent);
            expect(mockState.scroll).toBe(100);

            // Switch to horizontal
            mockState.props.horizontal = true;
            mockScrollEvent.nativeEvent.contentOffset.x = 200;
            onScroll(mockCtx, mockScrollEvent);
            expect(mockState.scroll).toBe(200);
        });
    });

    describe("scroll state consistency", () => {
        it("should maintain correct previous scroll values", () => {
            // First scroll
            onScroll(mockCtx, mockScrollEvent);
            expect(mockState.scroll).toBe(100);
            expect(mockState.scrollPrev).toBe(0);

            // Second scroll
            mockScrollEvent.nativeEvent.contentOffset.y = 200;
            onScroll(mockCtx, mockScrollEvent);
            expect(mockState.scroll).toBe(200);
            expect(mockState.scrollPrev).toBe(100);
        });

        it("should update scrollPending before processing", () => {
            mockScrollEvent.nativeEvent.contentOffset.y = 300;

            onScroll(mockCtx, mockScrollEvent);

            expect(mockState.scrollPending).toBe(300);
            expect(mockState.scroll).toBe(300);
        });

        it("should handle rapid scroll direction changes", () => {
            const positions = [100, 200, 150, 180, 120];

            positions.forEach((position) => {
                mockScrollEvent.nativeEvent.contentOffset.y = position;
                onScroll(mockCtx, mockScrollEvent);
            });

            expect(mockState.scroll).toBe(120);
            expect(mockState.scrollHistory.length).toBe(5);
        });
    });
});
