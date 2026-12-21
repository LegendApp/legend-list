import { createDataSource, type IndexedDataSource, useDataSource } from "@legendapp/list/data-source";
import { LegendList as Web } from "@legendapp/list/react";
import { type LegendListDataSource, LegendList as Native } from "@legendapp/list/react-native";
import type { LegendListDataSource as Readable } from "@/types.base";

type Row = { id: string };
declare const readable: Readable<Row>;
export function CollectionContracts({ rows }: { rows: Row[] }) {
    const source: LegendListDataSource<Row> = useDataSource(rows, { keyExtractor: (row) => row.id });
    const empty = useDataSource<Row>({ keyExtractor: (row) => row.id });
    // Item and key types are inferred from storage reads.
    const indexed = useDataSource({ getItem: (i: number) => rows[i], getKey: String, getLength: () => rows.length });
    const keyed = createDataSource({
        getItem: (i: number) => rows[i],
        getLength: () => 0,
        keyExtractor: (r) => r.id,
    });
    const _inferred: IndexedDataSource<Row> = keyed;
    // @ts-expect-error Unloaded rows need keys independent of their contents.
    createDataSource<Row>({ getItem: (i) => rows.at(i), getLength: () => rows.length, keyExtractor: (r) => r.id });
    // @ts-expect-error Indexed storage changes are described, not performed through array edits.
    indexed.append(rows[0]);
    // @ts-expect-error Collections apply their own edits.
    empty.applyChanges([]);
    // @ts-expect-error A key comes from either the item or the index, not both.
    createDataSource({ getItem: (i: number) => rows[i], getKey: String, getLength: () => 0, keyExtractor: String });
    // @ts-expect-error Storage reads are required.
    createDataSource<Row>({ getKey: String });
    // @ts-expect-error Only factory handles own the edit stream required by the viewport.
    const _invalid = <Web dataSource={readable} renderItem={() => null} />;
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
                dataSource={empty}
                renderItem={({ item, dataSource }) => {
                    const same: typeof empty = dataSource;
                    return same && item?.id;
                }}
            />
            <Native
                dataSource={indexed}
                onScroll={(event) => {
                    event.nativeEvent.contentOffset.y.toFixed();
                    // @ts-expect-error Scroll offsets are numbers.
                    event.nativeEvent.contentOffset.y.toUpperCase();
                }}
                renderItem={({ item, dataSource }) => {
                    const same: IndexedDataSource<Row> = dataSource;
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
