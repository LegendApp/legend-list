import { Geometry } from "@/experimental/Geometry";

declare const UNIFORM: boolean;
declare const INCREMENTAL: boolean;
declare const BATCH: boolean;
declare const RESERVE: boolean;

type Row = { index: number; top: number };
type Intent = { index: number; within: number } | "end" | number;
type Change = { sizes?: readonly [number, number][]; height?: number; header?: number; intent?: Intent };

// Fixed-size specialization requires an explicit uniform pitch, not a sampled estimate.
class Uniform {
    constructor(
        readonly length: number,
        readonly pitch: number,
    ) {}
    get total() {
        return this.length * this.pitch;
    }
    at(y: number) {
        return Math.min(this.length, Math.floor(y / this.pitch));
    }
    offset(index: number) {
        return index * this.pitch;
    }
    measure() {
        throw Error("uniform rows cannot be measured");
    }
}

export class Engine {
    readonly store;
    rows: Row[] = [];
    scroll = 0;
    header = 0;
    height = 600;
    writes = 0;
    built = 0;
    private intent: Intent = 0;
    constructor(
        data: number[],
        estimate: number,
        readonly buffer: number,
    ) {
        this.store = UNIFORM ? new Uniform(data.length, estimate) : new Geometry({ data, estimatedItemSize: estimate });
    }
    get total() {
        return this.header + this.store.total;
    }
    // One call represents a host delivery. Never combine events across a user gesture.
    apply({ sizes, height, header, intent }: Change) {
        const store = this.store;
        if (intent !== undefined) this.intent = intent;
        else if (typeof this.intent === "number" && this.scroll >= this.header) {
            const local = this.scroll - this.header;
            let index = store.at(local);
            // Preserve the next visible row if more than ten pixels are cut off.
            if (
                index + 1 < store.length &&
                local - store.offset(index) > 10 &&
                store.offset(index + 1) < local + this.height
            )
                index++;

            this.intent = { index, within: this.scroll - this.header - store.offset(index) };
        }
        if (header !== undefined) this.header = header;
        if (height !== undefined) this.height = height;
        if (sizes)
            for (const [index, size] of sizes) {
                store.measure(index, size);
                if (!BATCH) this.commit(true);
            }
        if (BATCH || !sizes?.length) this.commit(!!sizes?.length);
    }
    private commit(measured: boolean) {
        const { store, height, intent, header, buffer, rows } = this;
        const end = Math.max(0, this.total - height);
        const target =
            intent === "end"
                ? end
                : typeof intent === "number"
                  ? intent
                  : header + store.offset(intent.index) + intent.within;
        this.scroll = Math.max(0, Math.min(end, target));
        const local = this.scroll - header;
        // Keep a complete draw distance on both sides until an edge actually needs refilling.
        if (RESERVE && !measured && rows.length) {
            const margin = buffer * 0.75;
            const firstRow = rows[0];
            const lastRow = rows[rows.length - 1];
            if (
                (firstRow.index === 0 || firstRow.top <= local - margin) &&
                (lastRow.index === store.length - 1 || store.offset(lastRow.index + 1) >= local + height + margin)
            )
                return;
        }
        const first = store.at(Math.max(0, local - buffer));
        const last = Math.min(store.length - 1, store.at(Math.max(0, local + height + buffer)));
        const start = rows[0]?.index;
        const stop = rows.at(-1)?.index;
        if (!measured && start === first && stop === last) return;
        this.writes++;
        const make = (index: number) => {
            this.built++;
            return { index, top: store.offset(index) };
        };
        if (INCREMENTAL && !measured && start !== undefined && stop !== undefined && first <= stop && last >= start) {
            const next: Row[] = [];
            for (let i = first; i < start; i++) next.push(make(i));
            for (let i = Math.max(start, first); i <= Math.min(stop, last); i++) next.push(rows[i - start]);
            for (let i = stop + 1; i <= last; i++) next.push(make(i));
            this.rows = next;
        } else {
            const next: Row[] = [];
            for (let i = first; i <= last; i++) next.push(make(i));
            this.rows = next;
        }
    }
}
