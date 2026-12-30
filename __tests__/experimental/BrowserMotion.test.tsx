import * as React from "react";

import { type LegendListRef as Handle, LegendList } from "@/experimental/react";
import { beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { useWebHost } from "../helpers/useWebHost";
import { installFakeClock, mockListContent } from "../helpers/webScrollHarness";

beforeEach(useWebHost);

interface BrowserDriver {
    advance(ms: number): void;
    command(): void;
    count(): number;
    endCalls(): number;
    key(key: string, prevented?: boolean): void;
    offset(): number;
    press(x: number, clientLeft: number): void;
    scroll(y: number): void;
    queuedFrame(y: number): () => void;
    append(): void;
    resize(index: number, height: number): void;
    state(): ReturnType<Handle["getState"]>;
}

// Drive the real host listeners. Browser scroll events and list animation frames
// are separate inputs, just as they are during a keyboard interruption.
function withList(run: (driver: BrowserDriver) => void, columns = 1, follow = true) {
    const clock = installFakeClock();
    const now = spyOn(performance, "now").mockImplementation(() => clock.now + 1000);
    const saved = new Map<string, PropertyDescriptor | undefined>();
    class Key extends Event {
        constructor(
            readonly key: string,
            readonly targetPath: EventTarget[],
        ) {
            super("keydown", { cancelable: true });
        }
        composedPath() {
            return this.targetPath;
        }
    }
    class Element extends EventTarget {
        matches() {
            return false;
        }
    }
    for (const [name, value] of Object.entries({
        getComputedStyle: () => ({ borderLeftWidth: "3px", borderRightWidth: "3px" }),
        HTMLElement: Element,
        KeyboardEvent: Key,
        ResizeObserver: class {
            observe() {}
            disconnect() {}
        },
        WheelEvent: class extends Event {},
    })) {
        saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
        Object.defineProperty(globalThis, name, { configurable: true, value });
    }
    let tree!: ReactTestRenderer;
    function mount() {
        let pending: number | undefined;
        const host = Object.assign(new Element(), {
            clientHeight: 500,
            clientLeft: 0,
            clientWidth: 400,
            firstElementChild: mockListContent(),
            getBoundingClientRect: () => ({ left: 30, top: 10, width: 422 }),
            scrollTo({ behavior, top }: ScrollToOptions) {
                if (behavior === "instant") pending = undefined;
                if (top !== undefined) this.scrollTop = top;
            },
            scrollTop: 0,
        });
        const ref = React.createRef<Handle>();
        let gestures = 0;
        let pages = 0;
        const app = (count: number) => (
            <LegendList
                data={Array.from({ length: count }, (_, i) => i)}
                estimatedItemSize={50}
                keyExtractor={String}
                maintainScrollAtEnd={follow}
                maintainScrollAtEndThreshold={0.1}
                numColumns={columns}
                onEndReached={() => {
                    pages++;
                }}
                onUserScroll={() => gestures++}
                recycleItems
                ref={ref}
                renderItem={({ item }) => <span>{item}</span>}
            />
        );
        act(() => {
            tree = TestRenderer.create(app(100), {
                createNodeMock: ({ props }: { props: { className?: string } }) =>
                    props.className?.startsWith("legend-list-content-container") ? host.firstElementChild : host,
            });
        });
        return {
            advance: (ms: number) => act(() => clock.advance(ms)),
            append: () => act(() => tree.update(app(101))),
            command: () =>
                act(() => {
                    void ref.current!.scrollToIndex({ animated: true, index: 80 });
                }),
            count: () => gestures,
            endCalls: () => pages,
            key: (key: string, prevented = false) =>
                act(() => {
                    const event = new Key(key, [host]);
                    if (prevented) event.preventDefault();
                    host.dispatchEvent(event);
                }),
            offset: () => host.scrollTop,
            press: (x: number, clientLeft: number) =>
                act(() => {
                    host.clientLeft = clientLeft;
                    host.dispatchEvent(Object.assign(new Event("pointerdown"), { button: 0, clientX: x + 30 }));
                    host.dispatchEvent(new Event("pointerup"));
                }),
            queuedFrame: (y: number) => {
                pending = y;
                return () => {
                    if (pending !== undefined) host.scrollTop = pending;
                    pending = undefined;
                };
            },
            resize: (index: number, height: number) =>
                act(() => ref.current!.setItemSize(String(index), { height, width: 300 })),
            scroll: (y: number) =>
                act(() => {
                    host.scrollTop = y;
                    host.dispatchEvent(new Event("scroll"));
                }),
            state: () => ref.current!.getState(),
        };
    }
    try {
        run(mount());
    } finally {
        if (tree) act(() => tree.unmount());
        for (const [name, d] of saved) {
            if (d) Object.defineProperty(globalThis, name, d);
            else Reflect.deleteProperty(globalThis, name);
        }
        now.mockRestore();
        clock.restore();
    }
}

test("PageUp hands the list animation to the reader without a late write", () => {
    withList((d) => {
        d.command();
        d.advance(48);
        const at = d.offset();
        expect(at).toBeGreaterThan(460);
        expect(at).toBeLessThan(4000);
        d.key("PageUp");
        expect(d.count()).toBe(1);
        d.scroll(at - 460);
        d.advance(1200);
        expect(d.offset()).toBe(at - 460);
        expect(d.state().scroll).toBeCloseTo(at - 460);
    });
});

for (const left of [false, true]) {
    test(`only a hit on the ${left ? "left" : "right"} scrollbar interrupts an animated jump`, () => {
        withList((d) => {
            d.command();
            d.advance(48);
            const at = d.offset();
            // A 400px client area, a 16px track and a 3px border on each side.
            const inset = left ? 19 : 3;
            d.press(1, inset);
            d.press(420, inset);
            d.press(left ? 408 : 8, inset);
            expect(d.count()).toBe(0);
            d.press(left ? 8 : 408, inset);
            expect(d.count()).toBe(1);
            d.advance(1200);
            expect(d.offset()).toBe(at);
        });
    });
}

test("a consumed PageUp and an unrelated key leave the animation alone", () => {
    withList((d) => {
        d.command();
        d.advance(48);
        d.key("PageUp", true);
        d.key("a");
        d.advance(1200);
        expect(d.count()).toBe(0);
        expect(d.offset()).toBe(4000);
    });
});

function appendAfterKey(gap: number, returning: boolean) {
    let result!: { before: number; after: number; gestures: number };
    withList((d) => {
        d.scroll(4500);
        d.key("PageUp");
        d.scroll(returning ? 4040 : 4500 - gap);
        if (returning) {
            d.key("End");
            d.scroll(4500 - gap);
        }
        d.advance(500);
        const before = d.offset();
        d.append();
        d.advance(500);
        result = { after: d.offset(), before, gestures: d.count() };
    });
    return result;
}
for (const gap of [0, 26, 50, 51]) {
    describe(`End comes to rest ${gap}px short before an append`, () => {
        let sample: ReturnType<typeof appendAfterKey>;
        beforeAll(() => {
            sample = appendAfterKey(gap, true);
        });
        test("both key events reached the list", () => {
            expect(sample.before).toBe(4500 - gap);
            expect(sample.gestures).toBe(2);
        });
        test("following respects the 50px threshold", () => {
            expect(sample.after).toBe(gap <= 50 ? 4550 : sample.before);
        });
    });
}
test("End takes over a browser scroll before a queued smooth step can reverse the first frame", () => {
    withList((d) => {
        d.scroll(2138);
        d.scroll(1990);
        const present = d.queuedFrame(1777);
        d.key("End");
        d.advance(16);
        const first = d.offset();
        expect(first).toBeGreaterThan(1990);
        present();
        expect(d.offset()).toBe(first);
        d.advance(400);
        expect(d.offset()).toBe(4500);
    });
});

test("Home and End drive the list across unmeasured screens and release on user input", () => {
    withList((d) => {
        d.key("End");
        d.advance(400);
        expect(d.offset()).toBe(4500);
        d.key("Home");
        d.advance(400);
        expect(d.offset()).toBe(0);
        d.key("End");
        d.advance(80);
        const before = d.offset();
        expect(before).toBeGreaterThan(460);
        d.key("PageUp");
        d.scroll(before - 460);
        d.advance(500);
        expect(d.offset()).toBe(before - 460);
    });
});

test("leaving the end deliberately wins even inside the threshold", () => {
    expect(appendAfterKey(26, false)).toEqual({ after: 4474, before: 4474, gestures: 1 });
});

test("a browser scroll owns the offset while measurements arrive and releases it on idle", () => {
    withList((d) => {
        d.scroll(1500);
        d.advance(200);
        d.scroll(1400);
        const initial = d.state().positionAtIndex(28)!;
        d.resize(27, 30);
        expect(d.state().positionAtIndex(28)).toBe(initial - 20);
        expect(d.offset()).toBe(1400);
        d.advance(120);
        d.resize(27, 40);
        expect(d.offset()).toBe(1410);
    });
});

test("a media grid scrollbar jump stays at the measured end after the last rows grow by 125px", () => {
    withList((d) => {
        d.scroll(2000);
        d.resize(98, 175);
        d.resize(99, 150);
        d.advance(1200);
        expect(d.state().contentLength).toBe(2625);
        expect(d.offset()).toBe(2125);
        d.scroll(1500);
        d.append();
        d.advance(500);
        expect(d.offset()).toBe(1500);
    }, 2);
});

test("a list that follows its end still follows a row added just after a scrollbar jump", () => {
    withList((d) => {
        d.scroll(4500);
        d.append();
        d.advance(1200);
        expect(d.offset()).toBe(4550);
    });
});

test("a scrollbar jump to the end does not follow rows that a page adds", () => {
    withList(
        (d) => {
            d.scroll(4500);
            d.resize(99, 150);
            expect(d.offset()).toBe(4600);
            d.append();
            d.advance(1200);
            expect(d.offset()).toBe(4600);
        },
        1,
        false,
    );
});

test("End requests the next page exactly once after the list finishes its own animation", () => {
    withList((d) => {
        d.key("End");
        d.advance(100);
        expect(d.endCalls()).toBe(0);
        d.advance(1000);
        expect(d.offset()).toBe(4500);
        d.advance(1000);
        expect(d.endCalls()).toBe(1);
        d.scroll(4500);
        d.advance(500);
        expect(d.endCalls()).toBe(1);
    });
});

test("reversing a keyboard jump before it settles cancels the deferred page request", () => {
    withList((d) => {
        d.key("End");
        d.advance(300);
        expect(d.offset()).toBe(4500);
        d.key("Home");
        d.advance(1200);
        expect(d.offset()).toBe(0);
        expect(d.endCalls()).toBe(0);
    });
});

// A chat whose last row is a typing indicator, below a reply taller than the viewport.
function withChat(run: (chat: ReturnType<typeof openChat>) => void) {
    const clock = installFakeClock();
    const now = spyOn(performance, "now").mockImplementation(() => clock.now + 1000);
    const observer = Object.getOwnPropertyDescriptor(globalThis, "ResizeObserver");
    Object.defineProperty(globalThis, "ResizeObserver", {
        configurable: true,
        value: class {
            observe() {}
            unobserve() {}
            disconnect() {}
        },
    });
    const chat = openChat(clock);
    try {
        run(chat);
    } finally {
        chat.close();
        now.mockRestore();
        if (observer) Object.defineProperty(globalThis, "ResizeObserver", observer);
        else Reflect.deleteProperty(globalThis, "ResizeObserver");
    }
}

function openChat(clock: ReturnType<typeof installFakeClock>) {
    const heights: Record<string, number> = { new: 100, reply: 800, typing: 30 };
    const host = Object.assign(new EventTarget(), {
        clientHeight: 500,
        clientWidth: 400,
        firstElementChild: mockListContent(),
        scrollTo({ top }: ScrollToOptions) {
            if (top !== undefined) this.scrollTop = top;
        },
        scrollTop: 0,
    });
    const ref = React.createRef<Handle>();
    const app = (data: string[]) => (
        <LegendList
            data={data}
            getFixedItemSize={(key) => heights[key] ?? 50}
            initialScrollAtEnd
            keyExtractor={(key) => key}
            maintainScrollAtEnd={{ animated: true }}
            maintainVisibleContentPosition
            ref={ref}
            renderItem={({ item }) => <span>{item}</span>}
        />
    );
    let tree!: ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(app(["a", "b", "reply", "typing"]), {
            createNodeMock: ({ props }: { props: { className?: string } }) =>
                props.className?.startsWith("legend-list-content-container") ? host.firstElementChild : host,
        });
    });
    return {
        advance: (ms: number) => act(() => clock.advance(ms)),
        close: () => act(() => tree.unmount()),
        offset: () => host.scrollTop,
        show: (data: string[]) => act(() => tree.update(app(data))),
        state: () => ref.current!.getState(),
    };
}

test("slides to a reply that arrives above a typing indicator", () =>
    withChat((chat) => {
        chat.advance(2000);
        expect(chat.offset()).toBe(430);
        chat.show(["a", "b", "reply", "new", "typing"]);
        expect(chat.offset()).toBe(430);
        chat.advance(100);
        expect(chat.offset()).toBeGreaterThan(430);
        expect(chat.offset()).toBeLessThan(530);
        chat.advance(1000);
        expect(chat.offset()).toBe(530);
    }));

test("reports that it follows the end while it slides to a new last row", () =>
    withChat((chat) => {
        chat.advance(2000);
        chat.show(["a", "b", "reply", "typing", "new"]);
        chat.advance(100);
        expect(chat.offset()).toBeLessThan(530);
        expect(chat.state().isFollowingEnd).toBe(true);
        chat.advance(1000);
        expect(chat.offset()).toBe(530);
        expect(chat.state().isFollowingEnd).toBe(true);
    }));
