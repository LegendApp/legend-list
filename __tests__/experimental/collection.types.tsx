import { Animated as RN } from "react-native";

import { AnimatedLegendList as Animated } from "@legendapp/list/animated";
import { KeyboardAwareLegendList as Keyboard } from "@legendapp/list/keyboard";
import { createDataSource, useDataSource, useRecyclingEffect, LegendList as Web } from "@legendapp/list/react";
import type { DataSourceMutationBatch, DataSourceOperation } from "@legendapp/list/react-native";
import {
    createDataSource as createNativeSource,
    type DataSource,
    type DataSourceOptions,
    type LegendListDataSource,
    LegendList as Native,
    useRecyclingEffect as useNativeRecyclingEffect,
    useDataSource as useNativeSource,
} from "@legendapp/list/react-native";
import { AnimatedLegendList as Reanimated } from "@legendapp/list/reanimated";

type Row = { id: string };
const readable: LegendListDataSource<Row> = {
    getItem: (index) => ({ id: String(index) }),
    getKey: String,
    getLength: () => 1,
    getRevision: () => 0,
    subscribe: (_listener: (batch: DataSourceMutationBatch) => void) => () => {},
};
export function operations(batch: import("@legendapp/list/react").DataSourceMutationBatch): DataSourceOperation[] {
    return batch.operations;
}
export function useSharedSources(storage: DataSourceOptions<Row>) {
    const fromWeb: DataSource<Row> = createDataSource(storage);
    const fromNative: typeof fromWeb = useNativeSource(storage);
    const shared: import("@legendapp/list/react").DataSource<Row> = createNativeSource(storage);
    return [fromWeb, fromNative, shared];
}
export function CollectionContracts({ rows }: { rows: Row[] }) {
    const source = useDataSource({ getItem: (i) => rows.at(i), getKey: String, getLength: () => rows.length });
    const _inferred: DataSource<Row> = source;
    const _same: LegendListDataSource<Row> = source;
    // @ts-expect-error Arrays belong on the list's data prop.
    createDataSource(rows, { keyExtractor: String });
    // @ts-expect-error Unloaded rows must have stable keys.
    createDataSource<Row>({ getItem: (i) => rows.at(i), getLength: () => rows.length });
    // @ts-expect-error Edits are notifications, not array mutations.
    source.append(rows[0]);
    // @ts-expect-error Operations are internal.
    source.applyChanges([]);
    // @ts-expect-error A source owns its keys.
    createDataSource({ getItem: (i: number) => rows[i], getKey: String, getLength: () => 0, keyExtractor: String });
    // @ts-expect-error Storage reads are required.
    createDataSource<Row>({ getKey: String });
    const _reader = (
        <Web
            dataSource={readable}
            renderItem={({ dataSource, item }) => {
                // @ts-expect-error A handwritten reader does not promise edit methods.
                dataSource.update(0);
                return item?.id;
            }}
        />
    );
    const _native = <Native dataSource={readable} renderItem={({ item }) => item?.id} />;
    // @ts-expect-error A source and an array cannot both own the rows.
    const _mixed = <Native data={rows} dataSource={source} renderItem={() => null} />;
    // @ts-expect-error Like the references, web supports custom scroll hosts only for the wrappers.
    const _host = <Web data={rows} renderItem={() => null} renderScrollComponent={() => null} />;
    return (
        <>
            <Web data={rows} renderItem={({ item }) => item.id} />
            <Native
                data={rows}
                getFixedItemSize={(row) => (row.id ? 22 : undefined)}
                getItemType={(row) => (row.id ? "line" : "group")}
                keyExtractor={(row) => row.id}
                renderItem={({ item }) => item.id}
            />
            <Native
                data={rows}
                renderItem={({ item }) => {
                    // @ts-expect-error An array row has an id, not an arbitrary shape.
                    return item.missing;
                }}
            />
            <Web
                dataSource={source}
                renderItem={({ item, dataSource }) => {
                    const same: typeof source = dataSource;
                    return same && item?.id;
                }}
            />
            <Native
                dataSource={source}
                onScroll={(event) => {
                    event.nativeEvent.contentOffset.y.toFixed();
                    // @ts-expect-error Scroll offsets are numbers.
                    event.nativeEvent.contentOffset.y.toUpperCase();
                }}
                renderItem={({ item, dataSource }) => {
                    const same: DataSource<Row> = dataSource;
                    return same && item?.id;
                }}
            />
            <Native
                dataSource={source}
                renderItem={({ item, dataSource }) => {
                    const same: typeof source = dataSource;
                    return item && same.getLength();
                }}
            />
        </>
    );
}

export function useRowEffects(deps: readonly unknown[]) {
    useRecyclingEffect(() => {});
    useRecyclingEffect(() => {}, []);
    useNativeRecyclingEffect(({ prevIndex }) => {
        if (prevIndex !== undefined) prevIndex.toFixed();
        return () => {};
    }, deps);
    // @ts-expect-error Dependencies must be a list.
    useNativeRecyclingEffect(() => {}, 1);
}

export function listenerContracts(
    web: import("@legendapp/list/react").LegendListRef,
    native: import("@legendapp/list/react-native").LegendListRef,
) {
    web.getState().listen("totalSize", (size) => size.toFixed());
    native.getState().listen("isFollowingEnd", (following) => !following);
    // @ts-expect-error Container pool bookkeeping is private.
    native.getState().listen("numContainersPooled", () => {});
    // @ts-expect-error Container count is not a viewport signal.
    web.getState().listen("numContainers", () => {});
    native.getState().listen("lastItemKeys", (keys: string[]) => keys[0]);
    web.getState().listen("lastItemKeys", (keys) => keys.map((key) => key.toUpperCase()));
    // @ts-expect-error Subscribe to the relevant row via listenToPosition.
    web.getState().listen("lastPositionUpdate", () => {});
}

export function WrapperContracts({ source }: { source: DataSource<Row> }) {
    const opacity = new RN.Value(1);
    // @ts-expect-error Web sources supply their own keys.
    const _webKeys = <Web dataSource={source} keyExtractor={String} renderItem={() => null} />;
    // @ts-expect-error Identity belongs to the source.
    const _keys = <Reanimated dataSource={source} keyExtractor={String} renderItem={() => null} />;
    const _raw = <Animated dataSource={readable} renderItem={() => null} />;
    // @ts-expect-error The array and the source are exclusive even through Animated.
    const _mixed = <Animated data={[]} dataSource={source} renderItem={() => null} />;
    return (
        <>
            <Keyboard dataSource={source} renderItem={({ item }) => item?.id} />
            <Animated
                data={[{ id: "a" }]}
                renderItem={({ item }) => {
                    // @ts-expect-error Arrays retain their row type.
                    item.missing;
                    return item.id;
                }}
                style={{ opacity }}
            />
            <Animated
                dataSource={source}
                onFirstVisibleItemChanged={({ item }) => {
                    // @ts-expect-error An indexed item may still be unloaded.
                    item.id;
                    return item?.id;
                }}
                renderItem={({ dataSource, item }) => {
                    dataSource.update(0);
                    // @ts-expect-error A source cannot edit the underlying store.
                    dataSource.append({ id: "a" });
                    return item?.id;
                }}
                style={{ opacity }}
            />
            <Reanimated
                dataSource={source}
                renderItem={({ dataSource, item }) => {
                    dataSource.update(0);
                    // @ts-expect-error Preserve row inference through the wrapper.
                    item?.missing;
                    return item?.id;
                }}
            />
            <Keyboard<Row>
                dataSource={source}
                keyboardOffset={20}
                renderItem={({ dataSource, item }) => {
                    dataSource.update(0);
                    return item?.id;
                }}
            />
        </>
    );
}
