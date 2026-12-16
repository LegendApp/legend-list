import * as React from "react";
import type { ScrollViewProps } from "react-native";

import { LegendList } from "@/experimental/LegendList.native";
import type { LegendListRef } from "@/types.base";
import { expect, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer, { type ReactTestRenderer } from "../helpers/testRenderer";
import { installFakeClock } from "../helpers/webScrollHarness";

function setup() {
    const ref = React.createRef<LegendListRef>();
    let surface!: ScrollViewProps;
    const commands: { animated: boolean; y: number }[] = [];
    let tree!: ReactTestRenderer;
    const Host = React.forwardRef((props: ScrollViewProps, forwarded) => {
        surface = props;
        React.useImperativeHandle(forwarded, () => ({ scrollTo: (p: (typeof commands)[number]) => commands.push(p) }));
        return null;
    });
    const blocked = new Promise<never>(() => {});
    function Pending(): never {
        throw blocked;
    }
    let append!: () => void;
    const initial = Array.from({ length: 20 }, (_, index) => index);
    function App({ follow = false }) {
        const [data, setData] = React.useState(initial);
        append = () => setData((items) => [...items, items.length]);
        return (
            <LegendList
                data={data}
                estimatedItemSize={50}
                getFixedItemSize={() => 50}
                keyExtractor={String}
                maintainScrollAtEnd={follow ? { animated: true } : false}
                ref={ref}
                renderItem={() => null}
                renderScrollComponent={(props) => <Host {...props} />}
            />
        );
    }
    const app = (hidden = false, follow = false) => (
        <React.Suspense fallback={null}>
            <App follow={follow} />
            {hidden && <Pending />}
        </React.Suspense>
    );
    act(() => {
        tree = TestRenderer.create(app());
    });
    const list = ref.current!;
    return {
        append: () => append(),
        commands,
        layout: () => act(() => surface.onLayout!({ nativeEvent: { layout: { height: 300, width: 300 } } } as never)),
        list,
        render: (hidden = false, follow = false) => act(() => tree.update(app(hidden, follow))),
        scroll: (y: number) => act(() => surface.onScroll!({ nativeEvent: { contentOffset: { x: 0, y } } } as never)),
        unmount: () => act(() => tree.unmount()),
    };
}

test("uses the latest committed data when appending and scrolling to the end in the same batch", async () => {
    const clock = installFakeClock();
    const host = setup();
    const moves: Promise<void>[] = [];
    try {
        host.layout();
        act(() => {
            for (let n = 0; n < 2; n++) {
                host.append();
                moves.push(host.list.scrollToEnd({ animated: false }));
            }
        });
        expect(host.commands).toEqual([{ animated: false, y: 800 }]);
        host.scroll(800);
        act(() => clock.tick());
        await Promise.all(moves);
        expect(host.list.getState().scroll).toBe(800);
    } finally {
        host.unmount();
        clock.restore();
    }
});

for (const queued of [true, false]) {
    test(`settles navigation while hidden without replay on reconnect (before layout: ${queued})`, async () => {
        const clock = installFakeClock();
        const host = setup();
        try {
            if (!queued) host.layout();
            let settled = 0;
            const done = () => {
                settled++;
            };
            act(() => {
                void host.list.scrollToIndex({ animated: true, index: 5 }).then(done);
            });
            host.render(true);
            await Promise.resolve();
            expect(settled).toBe(1);
            act(() => {
                void host.list.scrollToEnd().then(done);
                void host.list.scrollToOffset({ animated: false, offset: 400 }).then(done);
                void host.list.scrollToKey({ key: "19" }).then(done);
                void host.list.scrollToIndex({ index: 18 }).then(done);
            });
            await Promise.resolve();
            expect(settled).toBe(5);
            host.render(false);
            host.layout();
            act(() => clock.advance(1200));
            expect(host.commands).toEqual([]);
            expect(host.list.getState().scroll).toBe(0);
        } finally {
            host.unmount();
            clock.restore();
        }
    });
}

test("keeps animated appends when a native end jump is still awaiting its last frame", async () => {
    const clock = installFakeClock();
    const host = setup();
    try {
        host.render(false, true);
        host.layout();
        let done = false;
        act(() => {
            void host.list.scrollToEnd({ animated: false }).then(() => {
                done = true;
            });
        });
        host.scroll(700);
        act(() => host.append());
        act(() => clock.tick());
        await Promise.resolve();
        expect(done).toBe(true);
        expect(host.commands.at(-1)).toEqual({ animated: true, y: 750 });
    } finally {
        host.unmount();
        clock.restore();
    }
});

test("mounts the tail first without moving a list that already fits", () => {
    for (const late of [false, true]) {
        let tree!: ReactTestRenderer;
        const ref = React.createRef<LegendListRef>();
        const order: number[] = [];
        const app = (items: number[]) => (
            <LegendList
                data={items}
                drawDistance={0}
                estimatedItemSize={100}
                estimatedListSize={{ height: 200, width: 320 }}
                getFixedItemSize={() => 100}
                initialScrollAtEnd
                ref={ref}
                renderItem={({ item }) => {
                    order.push(item);
                    return null;
                }}
                showImmediately
            />
        );
        act(() => {
            tree = TestRenderer.create(app(late ? [] : [0, 1]));
        });
        try {
            if (late) act(() => tree.update(app([0, 1])));
            expect(order.slice(0, 2)).toEqual([1, 0]);
            const state = ref.current!.getState();
            expect([state.scroll, state.positionAtIndex(0), state.positionAtIndex(1)]).toEqual([0, 0, 100]);
        } finally {
            act(() => tree.unmount());
        }
    }
});
