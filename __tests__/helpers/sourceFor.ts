import { createDataSource } from "@/data-source";

export function sourceFor<T>(rows: readonly T[], key: (item: T) => string = String) {
    return createDataSource({
        getItem: (index) => rows[index],
        getKey: (index) => key(rows[index]),
        getLength: () => rows.length,
    });
}
