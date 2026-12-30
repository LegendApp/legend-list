// Release Fabric checks. Keep the store stable in source mode and replace arrays in data mode.
import React from "react";
import { AppRegistry, Platform, Text, View } from "react-native";
import { synchronousScroll } from "./node_modules/@legendapp/list-synchronous-scroll/src/index.native";
import { createDataSource, LegendList } from "./perf-rewrite";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const height = 480;
const key = (item) => String(item.id);
const fixed = () => 24;

function bounds(node) {
    return new Promise((resolve, reject) => {
        if (!node) return reject(Error("missing row"));
        const timer = setTimeout(() => reject(Error("measurement timeout")), 800);
        node.measureInWindow((x, y, w, h) => {
            clearTimeout(timer);
            resolve({ h, w, y });
        });
    });
}

// Require a settled result across several draws. The native-window probe separately checks intermediate draws.
async function settle(check) {
    let error;
    let stable = 0;
    for (let i = 0; i < 35; i++) {
        await wait(60);
        try {
            await check();
            if (++stable === 4) return;
        } catch (e) {
            stable = 0;
            error = e;
        }
    }
    throw error ?? Error("did not settle");
}

function App() {
    const list = React.useRef(null);
    const root = React.useRef(null);
    const [trial, show] = React.useState();
    const [report, finish] = React.useState();
    React.useEffect(() => {
        const results = [];
        let failures = 0;
        async function run(name, indexed, sync) {
            const chat = name === "chat";
            const code = name === "code";
            const rows = Array.from({ length: code ? 10000 : 120 }, (_, id) => ({
                id,
                size: code ? 24 : chat ? [53, 96, 125, 72][id % 4] : 60,
            }));
            const source = indexed && createDataSource({
                getItem: (i) => rows[i],
                getKey: (i) => key(rows[i]),
                getLength: () => rows.length,
            });
            const views = new Map();
            const label = [name, indexed ? "source" : "data", sync ? "sync" : "fallback"].join(" ");
            const renderItem = ({ item }) => (
                <View
                    collapsable={false}
                    ref={(node) => node ? views.set(item.id, node) : views.delete(item.id)}
                    style={{ height: item.size }}
                >
                    <Text>{item.id}</Text>
                </View>
            );
            const display = () => show({
                label,
                props: {
                    ...(source ? { dataSource: source } : { data: rows.slice(), keyExtractor: key }),
                    estimatedItemSize: code ? 24 : 60,
                    getFixedItemSize: code ? fixed : undefined,
                    initialScrollAtEnd: chat,
                    maintainScrollAtEnd: chat,
                    maintainVisibleContentPosition: true,
                    recycleItems: true,
                    renderItem,
                    synchronous: sync ? synchronousScroll : undefined,
                },
            });
            const check = (id, top, size) => settle(async () => {
                const outer = await bounds(root.current);
                const row = await bounds(views.get(id));
                if (!row.w || Math.abs(row.y - outer.y - top) > 2 || Math.abs(row.h - size) > 1)
                    throw Error("row " + id + " at " + (row.y - outer.y) + " height " + row.h);
            });
            display();
            if (chat) {
                await check(119, height - 72, 72);
                rows.push({ id: 120, size: 80 });
                if (source) source.insert(120);
                else display();
                await check(120, height - 80, 80);
            } else await check(0, 0, rows[0].size);
            const index = code ? 9000 : 60;
            list.current.scrollToIndex({ index, animated: false, viewPosition: 0 });
            await check(index, 0, rows[index].size);
            if (name === "markdown") {
                rows[index] = { id: index, size: 96 };
                rows.splice(index + 1, 0, { id: -1, size: 36 });
                if (source) source.batch(() => {
                    source.update(index);
                    source.insert(index + 1);
                });
                else display();
                await check(index, 0, 96);
                await check(-1, 96, 36);
            } else if (name === "feed") {
                list.current.scrollToOffset({ offset: 0, animated: false });
                await check(0, 0, 60);
            } else {
                rows.unshift({ id: -1, size: code ? 24 : 82 });
                if (source) source.insert(0);
                else display();
                await check(index, 0, rows[index + 1].size);
            }
            results.push(label + " OK");
        }
        async function all() {
            if (__DEV__ || !global.HermesInternal || !synchronousScroll.getController()) {
                finish(["Matrix invalid host"]);
                return;
            }
            for (const name of ["chat", "feed", "markdown", "code"]) {
                for (const sync of [false, true]) {
                    for (const indexed of [false, true]) {
                        try {
                            await run(name, indexed, sync);
                        } catch (e) {
                            failures++;
                            results.push([name, indexed ? "source" : "data", sync ? "sync" : "fallback", String(e)].join(" "));
                        }
                    }
                }
            }
            finish(["Matrix complete " + results.length + "/16 failures=" + failures, ...results]);
        }
        all();
    }, []);
    return (
        <View style={{ paddingTop: 55 }}>
            {report ? report.map((line) => <Text key={line} accessible accessibilityLabel={line}>{line}</Text>) : (
                <>
                    <Text>{trial?.label}</Text>
                    <View ref={root} collapsable={false} style={{ height, width: 320 }}>
                        {trial && <LegendList key={trial.label} {...trial.props} ref={list} />}
                    </View>
                </>
            )}
        </View>
    );
}

AppRegistry.registerComponent(Platform.OS === "android" ? "main" : "Fixture", () => App);
