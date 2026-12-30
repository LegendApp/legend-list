import * as React from "react";
import * as RN from "react-native";

import { LegendList } from "@/experimental/react-native";
import { afterEach, expect, jest, test } from "bun:test";
import { act } from "../helpers/testingLibrary";
import TestRenderer from "../helpers/testRenderer";

let host: any;
const ScrollView = React.forwardRef((props: any, ref) => {
    host = props;
    React.useImperativeHandle(ref, () => ({ scrollTo: jest.fn() }));
    return React.createElement("scroll", null, props.children);
});
function renderHost(options: RN.ScrollViewProps) {
    return <ScrollView {...options} />;
}
const system = RN.Platform.OS;
afterEach(() => void Object.assign(RN.Platform, { OS: system }));

type Item = { id: string };
type State = {
    data: Item[];
    label: number;
    recycle: boolean;
    inset: number;
    gate?: Promise<void>;
    slow?: Promise<void>;
};
const items = (prefix: string, count: number) =>
    Array.from({ length: count }, (_, i): Item => ({ id: `${prefix}${i}` }));
function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>((done) => {
        resolve = done;
    });
    return { promise, resolve };
}
function Gate({ wait }: { wait?: Promise<void> }) {
    if (wait) React.use(wait);
    return null;
}

// Every committed row must come from the committed data, drawn by the renderer passed with that data.
function mount(strict: boolean, recycle: boolean) {
    const mixed: string[] = [];
    let set!: React.Dispatch<React.SetStateAction<State>>;
    function App() {
        const [state, update] = React.useState<State>({ data: items("a", 30), inset: 0, label: 0, recycle });
        set = update;
        const known = new Set(state.data.map((item) => item.id));
        return (
            <React.Suspense fallback={React.createElement("wait")}>
                <LegendList
                    contentInset={{ bottom: state.inset }}
                    data={state.data}
                    getFixedItemSize={() => 100}
                    keyExtractor={(item: Item) => item.id}
                    maintainVisibleContentPosition
                    recycleItems={state.recycle}
                    renderItem={({ item }: { item: Item }) => {
                        if (!known.has(item.id)) mixed.push(`${item.id} by ${state.data[0]?.id} ${state.label}`);
                        if (state.slow && item.id === "b2") React.use(state.slow);
                        return React.createElement("cell", { id: item.id, label: state.label });
                    }}
                    renderScrollComponent={renderHost}
                />
                <Gate wait={state.gate} />
            </React.Suspense>
        );
    }
    let tree!: TestRenderer.ReactTestRenderer;
    act(() => {
        tree = TestRenderer.create(
            strict ? (
                <React.StrictMode>
                    <App />
                </React.StrictMode>
            ) : (
                <App />
            ),
            {
                unstable_isConcurrent: true,
            } as never,
        );
    });
    act(() => host.onLayout({ nativeEvent: { layout: { height: 500, width: 300 } } }));
    const cells = () => tree.root.findAll((node) => (node.type as unknown) === "cell").map((node) => node.props);
    return {
        check(prefix: string, label: number) {
            const all = cells();
            for (let i = 0; i < 3; i++) expect(all.map((cell) => cell.id)).toContain(`${prefix}${i}`);
            expect(all.filter((cell) => cell.label !== label || !cell.id.startsWith(prefix))).toEqual([]);
            expect(mixed).toEqual([]);
        },
        set: (next: Partial<State>) => set((last) => ({ ...last, ...next })),
        tree,
    };
}

for (const strict of [false, true])
    for (const recycle of [false, true]) {
        const name = `(strict=${strict}, recycle=${recycle})`;
        test(`an urgent render replaces an unfinished one with new data ${name}`, async () => {
            const { check, set, tree } = mount(strict, recycle);
            const gate = deferred();
            await act(async () => React.startTransition(() => set({ data: items("b", 30), gate: gate.promise })));
            check("a", 0);
            // The transition is still pending. This render never sees its data.
            await act(async () => set({ label: 1 }));
            check("a", 1);
            await act(async () => host.onLayout({ nativeEvent: { layout: { height: 600, width: 200 } } }));
            check("a", 1);
            await act(async () => gate.resolve());
            check("b", 1);
            await act(async () => set({ label: 2 }));
            check("b", 2);
            act(() => tree.unmount());
        });

        test(`data that arrives while the list is hidden is shown when it returns ${name}`, async () => {
            const { check, set, tree } = mount(strict, recycle);
            const gate = deferred();
            await act(async () => set({ data: items("b", 30), gate: gate.promise, label: 1 }));
            await act(async () => set({ data: items("c", 30), label: 2 }));
            await act(async () => gate.resolve());
            check("c", 2);
            act(() => tree.unmount());
        });

        test(`a row that suspends on new data does not leave old rows behind ${name}`, async () => {
            for (const transition of [false, true]) {
                const { check, set, tree } = mount(strict, recycle);
                const slow = deferred();
                const change = () => set({ data: items("b", 30), label: 1, slow: slow.promise });
                await act(async () => (transition ? React.startTransition(change) : change()));
                await act(async () => slow.resolve());
                check("b", 1);
                act(() => tree.unmount());
            }
        });

        test(`a new array, renderer, inset or height reaches every row in one update ${name}`, async () => {
            const { check, set, tree } = mount(strict, recycle);
            await act(async () => set({ data: items("a", 30), label: 1 }));
            check("a", 1);
            await act(async () => set({ inset: 200, label: 2 }));
            check("a", 2);
            await act(async () => {
                // The keyboard opens in the same batch as a new message.
                host.onLayout({ nativeEvent: { layout: { height: 300, width: 300 } } });
                set({ data: items("b", 31), inset: 0, label: 3 });
            });
            check("b", 3);
            await act(async () => host.onLayout({ nativeEvent: { layout: { height: 500, width: 300 } } }));
            check("b", 3);
            await act(async () => set({ data: items("b", 31), label: 4 }));
            check("b", 4);
            await act(async () => set({ data: items("c", 31), label: 5, recycle: !recycle }));
            check("c", 5);
            act(() => tree.unmount());
        });
    }

test("a header renders again only when an edge that moved can be on screen", async () => {
    const { holdsPin } = await import("@/experimental/window.native");
    // Mounted rows cover 4,700 to 6,100. Headers are 40 tall and pin 12 below the top.
    const holds = (top: number, end: number, from: [number, number], size = 40, split = false) =>
        holdsPin(
            {
                endBuffered: 60,
                geometry: { offset: (index: number) => index * 100, size: () => size },
                height: 800,
                inputs: { stickyHeaderConfig: { offset: 12 } },
                leading: 0,
                scroll: 5000,
                split,
                startBuffered: 47,
            } as never,
            { index: 0, top } as never,
            end,
            { distance: from[1] - from[0], release: from[1] - from[0] + 52, start: from[0] - 12 },
        );
    // Estimates move headers on every commit, mostly far above the rows or far below them.
    expect(holds(3000, 4000, [2900, 3900])).toBe(true);
    expect(holds(3000, 7000, [2900, 6900])).toBe(true);
    expect(holds(5200, 5400, [5200, 5400])).toBe(true);
    expect(holds(5210, 7000, [5200, 6900])).toBe(false);
    expect(holds(3000, 5410, [3000, 5400])).toBe(false);
    // The end has left the rows, but the header still shows in the offset until it is released.
    expect(holds(3000, 4655, [3000, 4640])).toBe(false);
    // A taller header is released later, even if it is pushed from the same place.
    expect(holds(3000, 5000, [3000, 5000], 60)).toBe(false);
    expect(holds(3000, 4000, [2900, 3900], 40, true)).toBe(false);
});
