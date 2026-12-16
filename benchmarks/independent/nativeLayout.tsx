import * as React from "react";
import { Platform, ScrollView, Text, View } from "react-native";

import type { LegendList, LegendListRef, SynchronousScrollAdapter } from "@legendapp/list/react-native";
import type { Config } from "../../__tests__/helpers/layoutScenarios";
import { type Item, runLayout } from "./layout";

type Options = {
    List: typeof LegendList;
    first?: number;
    count?: number;
    steps?: number;
    adapter?: SynchronousScrollAdapter;
    report: (message: string) => void;
};
type Input = { data: Item[]; height: number; config: Config; seed: number };
type Row = { view: View; resize: (size: number) => void };

const keyExtractor = (item: Item) => String(item.id);
const size = (item: Item) => item.size;

function measure(view: View) {
    return new Promise<{ y: number; height: number }>((resolve, reject) => {
        const timer = setTimeout(() => reject(Error("Native row did not measure")), 2000);
        view.measureInWindow((_x, y, _width, height) => {
            clearTimeout(timer);
            resolve({ height, y });
        });
    });
}

// Run independently of the timing fixture so view queries never enter the samples.
export function nativeLayout({ List, adapter, first = 1, count = 24, steps = 24, report }: Options) {
    const host = React.createRef<View>();
    const list = React.createRef<LegendListRef>();
    const content = React.createRef<View>();
    const rows = new Map<number, Row>();
    let offset = 0;
    const scrollView = () => list.current!.getNativeScrollRef() as ScrollView;
    function Cell({ item }: { item: Item }) {
        const ref = React.useRef<View>(null);
        const [height, resize] = React.useState(item.size);
        React.useLayoutEffect(() => {
            rows.set(item.id, { resize, view: ref.current! });
            return () => {
                rows.delete(item.id);
            };
        }, [item.id]);
        return (
            <View collapsable={false} ref={ref} style={{ height }} testID={`layout-${item.id}`}>
                <Text>{item.id}</Text>
            </View>
        );
    }
    function renderItem({ item }: { item: Item }) {
        return <Cell item={item} key={`${item.id}-${item.size}`} />;
    }
    async function measureRows() {
        const origin = (await measure(host.current!)).y;
        if (content.current) offset = origin - (await measure(content.current)).y;
        return Promise.all(
            Array.from(rows, async ([id, { view }]) => {
                const { y, height } = await measure(view);
                const top = y - origin;
                return { bottom: top + height, id, top };
            }),
        );
    }
    return function App() {
        const [input, render] = React.useState<Input>();
        const [inset, setInset] = React.useState(0);
        const [status, update] = React.useState("Starting layouts");
        React.useEffect(() => {
            async function run() {
                let failures = 0;
                for (let seed = first; seed < first + count; seed++) {
                    update(`Layout ${seed} · ${failures} failed`);
                    offset = 0;
                    setInset(0);
                    const result = await runLayout({ seed, steps }, (config) => ({
                        close: () => render(undefined),
                        // React Native macOS can fire many animation callbacks before an AppKit paint.
                        frame:
                            Platform.OS === "macos"
                                ? () => new Promise<void>((done) => setTimeout(done, 16))
                                : undefined,
                        limit: () =>
                            Math.max(0, list.current!.getState().contentLength - list.current!.getState().scrollLength),
                        list: () => list.current!,
                        measure: measureRows,
                        offset: () => offset,
                        render: (data, height) => render({ config, data, height, seed }),
                        resize: (item) => rows.get(item.id)?.resize(item.size),
                        scroll: (y) => scrollView().scrollTo({ animated: false, y }),
                        setInset,
                    }));
                    if (result) failures++;
                    report(result ? JSON.stringify(result) : `Layout ${seed} passed`);
                    await new Promise(requestAnimationFrame);
                }
                const summary = `${failures ? "FAIL" : "PASS"} ${count - failures}/${count} layouts, ${steps} steps each`;
                report(summary);
                update(summary);
            }
            run().catch((error) => report(`FAIL ${error}`));
        }, []);
        if (!input) return <Text>{status}</Text>;
        const {
            config: { fixedSizes, keyboard: _keyboard, initialCount: _count, platform: _platform, ...props },
            height: extent,
        } = input;
        return (
            <View style={{ paddingTop: 60 }}>
                <Text>{status}</Text>
                <View collapsable={false} ref={host} style={{ backgroundColor: "#ff00ff", height: extent, width: 320 }}>
                    <List
                        {...props}
                        data={input.data}
                        getFixedItemSize={fixedSizes ? size : undefined}
                        innerViewRef={content as React.RefObject<View>}
                        key={input.seed}
                        keyExtractor={keyExtractor}
                        onScroll={(event) => {
                            offset = event.nativeEvent.contentOffset.y;
                        }}
                        ref={list}
                        renderItem={renderItem}
                        renderScrollComponent={(scroll) => (
                            <ScrollView
                                {...scroll}
                                contentContainerStyle={[scroll.contentContainerStyle, { paddingBottom: inset }]}
                            />
                        )}
                        style={{ height: extent, width: 320 }}
                        synchronous={adapter}
                    />
                </View>
            </View>
        );
    };
}
