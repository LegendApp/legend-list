import { useDataSource } from "@legendapp/list/data-source";
import { LegendList as Web } from "@legendapp/list/react";
import { type LegendListDataSource, LegendList as Native } from "@legendapp/list/react-native";
import type { LegendListDataSource as Readable } from "@/types.base";

type Row = { id: string };
declare const readable: Readable<Row>;
export function CollectionContracts({ rows }: { rows: Row[] }) {
    const source: LegendListDataSource<Row> = useDataSource(rows, { keyExtractor: (row) => row.id });
    // @ts-expect-error Only a collection owns the edit stream required by the viewport.
    const _invalid = <Web dataSource={readable} renderItem={() => null} />;
    // @ts-expect-error A source and an array cannot both own the rows.
    const _mixed = <Native data={rows} dataSource={source} renderItem={() => null} />;
    // @ts-expect-error Like the references, web supports custom scroll hosts only for the wrappers.
    const _host = <Web data={rows} renderItem={() => null} renderScrollComponent={() => null} />;
    return (
        <>
            <Web data={rows} renderItem={({ item }) => item.id} />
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
    // @ts-expect-error Use useIsLastItem in the row.
    native.getState().listen("lastItemKeys", () => {});
    // @ts-expect-error Subscribe to the relevant row via listenToPosition.
    web.getState().listen("lastPositionUpdate", () => {});
}
