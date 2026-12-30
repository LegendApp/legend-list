export type SpanArray = Uint8Array | Uint16Array | Float64Array;
export type SpanInput = ArrayLike<number | undefined>;

export function spanArrayType(columns: number) {
    return columns < 256 ? Uint8Array : columns < 65536 ? Uint16Array : Float64Array;
}

export function normalizeSpan(span: number | undefined, columns: number) {
    return span !== undefined && Number.isFinite(span) ? Math.max(1, Math.min(columns, Math.round(span))) : 1;
}

// Uniform grids never allocate this index. For a span change, resume at the
// preceding row because a shrinking first cell can now fit on that row.
export class PackedRows {
    first: number[] = [];
    row: Uint32Array;
    column: SpanArray;
    span: SpanArray;

    constructor(length: number, columns: number, buffer?: SpanArray) {
        const Width = spanArrayType(columns);
        this.row = new Uint32Array(length);
        this.column = new Width(length);
        this.span = buffer ?? new Width(length);
    }

    pack(columns: number, input: SpanInput | ((index: number) => number | undefined), from = 0) {
        const { first, row, column, span } = this;
        const start = first[from] ?? 0;
        first.length = from;
        let used = columns;
        for (let i = start; i < row.length; i++) {
            const width = normalizeSpan(typeof input === "function" ? input(i) : input[i], columns);
            if (used + width > columns) {
                first.push(i);
                used = 0;
            }
            row[i] = first.length - 1;
            column[i] = used;
            span[i] = width;
            used += width;
        }
    }
}
