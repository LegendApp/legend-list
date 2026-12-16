import type { LegendListRef } from "@legendapp/list/react-native";
import { type Config, generateLayout, mulberry32, type Step } from "../../__tests__/helpers/layoutScenarios";

export type Item = { id: number; size: number };
type Bounds = { id: number; top: number; bottom: number };
type Surface = {
    render(data: Item[], height: number): void;
    resize(item: Item): void;
    list(): LegendListRef;
    scroll(to: number): void;
    offset(): number;
    limit(): number;
    measure(): Promise<Bounds[]> | Bounds[];
    setInset?(size: number): void;
    frame?(): Promise<void>;
    close(): void;
};

export async function runLayout(
    { seed, steps, replay }: { seed: number; steps: number; replay?: Step[] },
    mount: (config: Config) => Surface,
) {
    const scene = generateLayout(seed, steps);
    const { config } = scene;
    const random = mulberry32(scene.sizeSeed);
    let next = 0;
    const make = (n: number) =>
        Array.from({ length: n }, () => ({ id: next++, size: 20 + Math.floor(160 * random()) }));
    let data = make(config.initialCount);
    let height = 400;
    let inset = 0;
    const host = mount(config);
    const frame = host.frame ?? (() => new Promise<void>((done) => requestAnimationFrame(() => done())));
    async function wait(n: number) {
        for (let i = 0; i < n; i++) await frame();
    }
    // Measurements come from the browser or the native row views, independently of the list's layout.
    async function inspect() {
        const end = height - inset;
        const rows = (await host.measure())
            .filter((row) => row.bottom > 1 && row.top < end - 1)
            .sort((a, b) => a.top - b.top);
        const offset = host.offset();
        const { scroll, contentLength } = host.list().getState();
        function fail(issue: string): never {
            throw Error(
                JSON.stringify({
                    height,
                    inset,
                    issue,
                    length: data.length,
                    offset,
                    reported: scroll,
                    rows,
                    total: contentLength,
                }),
            );
        }
        if (Math.abs(scroll - offset) > 1) fail("stale offset");
        if (!data.length) {
            if (rows.length) fail("retained removed rows");
            return;
        }
        if (!rows.length || rows[0]!.top > 1) fail("uncovered top");
        let index = data.findIndex((item) => item.id === rows[0]!.id);
        let bottom = rows[0]!.top;
        for (const row of rows) {
            if (data[index]?.id !== row.id) fail("stale or skipped row");
            if (Math.abs(row.top - bottom) > 1) fail("gap or overlap");
            if (Math.abs(row.bottom - row.top - data[index]!.size) > 1) fail("stale size");
            bottom = row.bottom;
            index++;
        }
        if (bottom < end - 1 && (index < data.length || offset > 1)) fail("uncovered bottom");
    }
    let step = -1;
    const operations = replay ?? scene.steps;
    try {
        host.render(data, height);
        await wait(10);
        await inspect();
        for (step = 0; step < operations.length; step++) {
            const op = operations[step]!;
            const list = host.list();
            const index = "at" in op ? Math.min(data.length - 1, Math.floor(op.at * data.length)) : -1;
            let navigation: Promise<void> | undefined;
            switch (op.t) {
                case "append":
                    data = data.concat(make(op.n));
                    host.render(data, height);
                    break;
                case "prepend":
                    data = make(op.n).concat(data);
                    host.render(data, height);
                    break;
                case "remove":
                    if (data.length) data = [...data.slice(0, index), ...data.slice(index + op.n)];
                    host.render(data, height);
                    break;
                case "replace":
                    data = make(op.n);
                    host.render(data, height);
                    break;
                case "resize":
                    if (data.length) {
                        const item = data[index]!;
                        if (config.fixedSizes) {
                            data = data.slice();
                            data[index] = { ...item, size: op.size };
                            host.render(data, height);
                        } else {
                            item.size = op.size;
                            host.resize(item);
                        }
                    }
                    break;
                case "keyboard": {
                    const size = op.open ? config.keyboard.height : 0;
                    if (config.keyboard.mode === "resize") {
                        height = 400 - size;
                        host.render(data, height);
                    } else {
                        inset = size;
                        host.setInset?.(inset);
                        list.reportContentInset({ bottom: inset });
                    }
                    if (op.follow) host.scroll(host.offset() + size);
                    break;
                }
                case "drag": {
                    const target = op.to * host.limit();
                    for (let i = 4; i > 0; i--) {
                        const from = host.offset();
                        host.scroll(from + (target - from) / i);
                        await frame();
                    }
                    break;
                }
                case "scrollToIndex":
                    if (data.length)
                        navigation = list.scrollToIndex({
                            animated: op.animated,
                            index,
                            viewPosition: op.viewPosition,
                        });
                    break;
                case "scrollToEnd":
                    navigation = list.scrollToEnd({ animated: op.animated });
                    break;
                case "scrollToOffset":
                    navigation = list.scrollToOffset({ animated: op.animated, offset: op.to * host.limit() });
                    break;
                case "wait":
                    await wait(op.frames);
                    break;
            }
            if (navigation) {
                let timeout: ReturnType<typeof setTimeout> | undefined;
                try {
                    await Promise.race([
                        navigation,
                        new Promise<never>((_, reject) => {
                            timeout = setTimeout(() => reject(Error("Navigation did not settle")), 2500);
                        }),
                    ]);
                } finally {
                    clearTimeout(timeout);
                }
            }
            await wait(12);
            await inspect();
        }
    } catch (error) {
        // Record whether an animation or delayed measurement repairs the layout.
        let later: string | undefined;
        await wait(25);
        try {
            await inspect();
        } catch (second) {
            later = (second as Error).message;
        }
        return { config, error: (error as Error).message, later, replay: operations.slice(0, step + 1), seed, step };
    } finally {
        host.close();
    }
}
