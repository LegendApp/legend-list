#!/usr/bin/env node
// Exercise the current checkout with Chromium's trusted wheel and keyboard events.
import { reference } from "../../../benchmarks/independent/build.mjs";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { cpus, loadavg } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const require = createRequire(import.meta.url);
const esbuild = createRequire(require.resolve("tsup"))("esbuild");

const here = dirname(fileURLToPath(import.meta.url));
const { values: args } = parseArgs({
    allowNegative: true,
    options: {
        compare: { type: "boolean" },
        out: { type: "string" },
        only: { type: "string" },
        channel: { type: "string" },
        headed: { type: "boolean" },
        screencast: { type: "boolean", default: true },
    },
});
const repo = resolve(here, "../../..");
const out = args.out ? resolve(args.out) : mkdtempSync(join(tmpdir(), "list-input-"));
mkdirSync(out, { recursive: true });
const only = args.only ? new Set(args.only.split(",")) : undefined;
const playwright = process.env.PLAYWRIGHT_MODULE || "playwright";
const { chromium } = await import(playwright);

const PAGE = `<!doctype html><meta charset="utf-8"><style>
body{margin:0;height:4000px;width:1300px}*{box-sizing:border-box}
#list{position:absolute;left:20px;top:20px}#control{position:absolute;left:700px;top:20px}
</style><main><div id="list"></div><div id="control"></div></main>`;
const VERTICAL = { count: 10000, min: 30, span: 110, estimate: 50, size: 500, cross: 360 };
const HORIZONTAL = { count: 10000, min: 60, span: 100, estimate: 100, size: 600, cross: 120, horizontal: true };

// ---------- analysis of per-frame logs ----------

// Forward progress between two frames, read from content the user is looking at.
function step(prev, cur) {
    for (const id of [prev.anchor, prev.first, ...Object.keys(prev.rows)]) {
        if (id == null) continue;
        const a = prev.rows[id];
        const b = cur.rows[id];
        if (a !== undefined && b !== undefined) return { value: a - b, lost: false };
    }
    return { value: cur.offset - prev.offset, lost: true };
}

// Split a log at marks. A segment's progress runs from its marked frame to the next marked frame.
function segments(log) {
    const starts = [];
    for (let i = 0; i < log.length; i++) if (log[i].marks.length) starts.push(i);
    return starts.map((from, k) => {
        const to = k + 1 < starts.length ? starts[k + 1] : log.length - 1;
        let net = 0;
        let total = 0;
        let lost = 0;
        for (let j = Math.max(1, from + 1); j <= to; j++) {
            const delta = step(log[j - 1], log[j]);
            net += delta.value;
            total += Math.abs(delta.value);
            lost += delta.lost ? 1 : 0;
        }
        // back: content movement against the segment's net direction.
        return { label: log[from].marks.join(","), frames: to - from, net: round(net), back: round((total - Math.abs(net)) / 2), lost };
    });
}

function frameFaults(log) {
    return {
        blank: log.filter((frame) => !frame.covered).length,
        page: Math.max(0, ...log.map((frame) => frame.page)),
    };
}

const round = (value) => Math.round(value * 10) / 10;

// ---------- browser plumbing ----------

let browser;
const results = { started: new Date(), cpu: cpus()[0].model, load: loadavg(), repo, arms: [], checks: [] };

async function openPage(bundle) {
    const context = await browser.newContext({ viewport: { width: 1300, height: 900 }, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
    await page.setContent(PAGE);
    await page.addScriptTag({ content: bundle.text });
    const evaluate = (name, ...rest) => page.evaluate(([n, a]) => window.fixture.api[n](...a), [name, rest]);
    // With --screencast, record the composited frames between start and stop to check blanks in pixels.
    const cast = { frames: [], rect: undefined };
    const cdp = args.screencast ? await context.newCDPSession(page) : undefined;
    cdp?.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
        cast.frames.push({ data, t: metadata.timestamp });
        cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
    });
    const call = async (name, ...rest) => {
        if (cdp && name === "start") {
            cast.frames = [];
            cast.inputAt = undefined;
            cast.rect = await evaluate("rect");
            cast.horizontal = await evaluate("isHorizontal");
            await cdp.send("Page.startScreencast", { format: "png", everyNthFrame: 1, maxWidth: 1300, maxHeight: 900 });
        }
        const result = await evaluate(name, ...rest);
        if (cdp && name === "stop") await cdp.send("Page.stopScreencast");
        return result;
    };
    return { page, context, errors, call, cast };
}

// Count composited frames whose leading or trailing list edge shows the white page instead of a row.
async function paintedBlanks(context, cast) {
    if (!cast.frames.length) return undefined;
    const page = await context.newPage();
    const { rect, horizontal } = cast;
    const blanks = [];
    for (let i = 0; i < cast.frames.length; i += 25) {
        const batch = cast.frames.slice(i, i + 25).map((frame) => frame.data);
        const flags = await page.evaluate(
            async ({ batch, rect, horizontal }) => {
                const canvas = document.createElement("canvas");
                const ctx2d = canvas.getContext("2d", { willReadFrequently: true });
                const white = (x, y) => {
                    const [r, g, b] = ctx2d.getImageData(Math.round(x), Math.round(y), 1, 1).data;
                    return r >= 250 && g >= 250 && b >= 250;
                };
                const result = [];
                for (const data of batch) {
                    const image = new Image();
                    image.src = `data:image/png;base64,${data}`;
                    await image.decode();
                    canvas.width = image.width;
                    canvas.height = image.height;
                    ctx2d.drawImage(image, 0, 0);
                    const across = [0.5, 0.6, 0.7];
                    const edge = (along) =>
                        across.every((f) =>
                            horizontal
                                ? white(along, rect.top + f * rect.height)
                                : white(rect.left + f * rect.width, along),
                        );
                    const [lead, trail] = horizontal ? [rect.left + 2, rect.right - 3] : [rect.top + 2, rect.bottom - 3];
                    result.push(edge(lead) || edge(trail));
                }
                return result;
            },
            { batch, rect, horizontal },
        );
        flags.forEach((blank, j) => blank && blanks.push(i + j));
    }
    await page.close();
    // Frames painted before the first input belong to the scenario's setup (for example a distant jump).
    const setup = blanks.filter((index) => cast.inputAt && cast.frames[index].t < cast.inputAt);
    const input = blanks.filter((index) => !setup.includes(index));
    return {
        frames: cast.frames.length,
        blank: input.length,
        setupBlank: setup.length,
        first: [...setup.slice(0, 2), ...input.slice(0, 5)],
        inputAt: cast.inputAt,
        times: [cast.frames[0].t, ...blanks.slice(0, 3).map((index) => cast.frames[index].t)],
    };
}

async function centerOf(call, fraction = 0.4) {
    const rect = await call("rect");
    return { x: rect.left + Math.min(rect.width / 2, 40), y: rect.top + rect.height * fraction, rect };
}

async function rowCenter(page, id, selector = "[data-row]") {
    const target = page.locator(`${selector}[data-${selector === "[data-row]" ? "row" : "control"}="${id}"]`);
    const box = await target.boundingBox();
    assert.ok(box, `row ${id} is not rendered`);
    return { x: box.x + Math.min(box.width / 2, 30), y: box.y + box.height / 2 };
}

async function frames(page, count) {
    await page.evaluate(async (n) => {
        for (let i = 0; i < n; i++) await new Promise(requestAnimationFrame);
    }, count);
}

// Expected browser progress for an input, measured on a plain scroller of the same geometry.
async function calibrate(ctx, geometry, input) {
    const rect = await ctx.call("calibrate", geometry);
    await ctx.call("controlPlace", 5000);
    await ctx.call("controlSettle");
    const point = { x: rect.left + 30, y: rect.top + rect.height / 2 };
    await ctx.page.mouse.click(point.x, point.y);
    const before = await ctx.call("controlRead");
    await ctx.page.mouse.move(point.x, point.y);
    await input(ctx.page);
    const after = await ctx.call("controlSettle");
    return after - before;
}

// ---------- scenarios ----------

const scenarios = {};

// A real mouse press in the scrollbar track must take control from a JS animation.
// Force a non-overlay track so the same check also works on machines that hide scrollbars.
for (const rtl of [false, true]) {
    scenarios[rtl ? "scrollbar-interrupt-left" : "scrollbar-interrupt-right"] = async ({ page, call }) => {
        const height = 80;
        const target = 650;
        await call("mount", { ...VERTICAL, fixed: true, count: 800, min: height, span: 1, estimate: height, rtl });
        await page.addStyleTag({ content: `
            #list > * { scrollbar-gutter: stable; direction: ${rtl ? "rtl" : "ltr"}; }
            #list > *::-webkit-scrollbar { display: block; width: 17px; }
            #list > *::-webkit-scrollbar-thumb { background: navy; }
        ` });
        await frames(page, 3);
        const track = await page.evaluate(() => {
            const host = document.querySelector("#list").firstElementChild;
            const { left, top } = host.getBoundingClientRect();
            const width = host.offsetWidth - host.clientWidth;
            return { width, left: host.clientLeft, x: left + width / 2 + (host.clientLeft ? 0 : host.clientWidth), y: top + 7 };
        });
        assert.ok(track.width > 0 && (track.left > 0) === rtl, "expected a visible track on the requested edge");
        await page.mouse.move(track.x, track.y);
        await call("jump", target, true);
        // Wait until the thumb is below the press and the destination is still ahead.
        await page.waitForFunction(() => window.fixture.api.snapshot().offset > 10000, null, { timeout: 3000 });
        await page.evaluate(() => {
            const host = document.querySelector("#list").firstElementChild;
            window.pressOffset = undefined;
            host.addEventListener("pointerdown", (event) => {
                if (event.isTrusted && event.target === host) window.pressOffset = host.scrollTop;
            }, { once: true, capture: true });
        });
        await page.mouse.down();
        let early, held;
        try {
            await frames(page, 2);
            early = await call("snapshot");
            await frames(page, 5);
            held = await call("snapshot");
        } finally {
            await page.mouse.up();
        }
        const press = await page.evaluate(() => window.pressOffset);
        const final = await call("settle", 24);
        const failures = [];
        if (!Number.isFinite(press)) failures.push("the list did not receive a trusted track press");
        else if (press >= (target - 2) * height) failures.push("the track press missed the animation");
        else if (held.offset > press + 2 || final.offset > press + 2)
            failures.push(`animation continued from ${press} to ${early.offset}, then ${held.offset} while held, settled at ${final.offset}`);
        return { failures, log: [early, held, final], track, press, early: early.offset, held: held.offset, final: final.offset };
    };
}

// Paced trusted wheel ticks. Each tick must move the content under the pointer exactly as a plain
// scroller moves, without reversals or blank edges, while rows above or below are being measured.
for (const [name, cfg, setup, delta, ticks, strict] of [
    ["wheel-down-measuring", { ...VERTICAL }, null, 200, 14, true],
    ["wheel-up-after-jump", { ...VERTICAL }, 5000, -150, 18, true],
    ["wheel-up-after-jump-late-growth", { ...VERTICAL, late: true }, 5000, -150, 18, false],
    ["wheel-up-fixed", { ...VERTICAL, fixed: true }, 5000, -150, 10, true],
    ["rtl-page-wheel-up-after-jump", { ...VERTICAL, pageRtl: true }, 5000, -150, 12, true],
    ["rtl-horizontal-wheel-end", { ...HORIZONTAL, rtl: true }, null, -200, 12, true],
    ["rtl-horizontal-wheel-start-after-jump", { ...HORIZONTAL, rtl: true }, 2000, 150, 12, true],
    ["ltr-horizontal-wheel-start-after-jump", { ...HORIZONTAL }, 2000, -150, 12, true],
]) {
    scenarios[name] = async (ctx) => {
        const horizontal = !!cfg.horizontal;
        const wheel = (page, amount) => (horizontal ? page.mouse.wheel(amount, 0) : page.mouse.wheel(0, amount));
        const expected = await calibrate(ctx, cfg, (page) => wheel(page, delta));
        await ctx.call("mount", cfg);
        const { x, y } = await centerOf(ctx.call, 0.4);
        await ctx.page.mouse.move(x, y);
        await ctx.call("start");
        if (setup != null) {
            await ctx.call("jump", setup, false, 0);
            await frames(ctx.page, 3); // rows around the target are still measuring
        }
        ctx.cast.inputAt = Date.now() / 1000;
        for (let i = 0; i < ticks; i++) {
            await ctx.call("mark", `tick${i}`);
            await wheel(ctx.page, delta);
            await ctx.call("settle", 6);
        }
        await ctx.call("settle");
        const log = await ctx.call("stop");
        const parts = segments(log).filter((s) => s.label.startsWith("tick"));
        const faults = frameFaults(log);
        const progress = parts.map((s) => s.net);
        const misses = parts.filter((s) => Math.abs(s.net - expected) > 1.5);
        const reversals = parts.filter((s) => s.back > 1.5);
        const failures = [];
        if (strict && misses.length) failures.push(`${misses.length}/${parts.length} ticks moved content off ${expected}px`);
        if (reversals.length) failures.push(`${reversals.length} ticks moved back (max ${Math.max(...reversals.map((s) => s.back))}px)`);
        if (faults.blank) failures.push(`${faults.blank} frames with a blank edge`);
        if (faults.page) failures.push(`page scrolled ${faults.page}px`);
        if (!parts.every((s) => Math.sign(s.net) === Math.sign(expected) || s.net === 0))
            failures.push("a tick moved against the wheel");
        return {
            failures,
            expected,
            progress,
            back: parts.map((s) => s.back),
            lostFrames: parts.reduce((n, s) => n + s.lost, 0),
            faults,
            log,
        };
    };
}

// A burst of wheel events inside a few frames. Net movement must equal the sum.
// A few short steps can consume the buffer just before a full wheel tick in either direction.
scenarios["wheel-accelerate-after-reversal"] = async (ctx) => {
    const cfg = { ...VERTICAL, fixed: true, min: 50, span: 1, recycle: true };
    const burst = async (page) => {
        for (let i = 0; i < 8; i++) await page.mouse.wheel(0, 260);
        for (const sign of [-1, 1]) {
            for (const amount of [60, 60, 60, 20, 315]) await page.mouse.wheel(0, sign * amount);
        }
    };
    const expected = await calibrate(ctx, cfg, burst);
    await ctx.call("mount", cfg);
    const { x, y } = await centerOf(ctx.call);
    await ctx.page.mouse.move(x, y);
    await ctx.call("start");
    ctx.cast.inputAt = Date.now() / 1000;
    await burst(ctx.page);
    const { offset } = await ctx.call("settle");
    const log = await ctx.call("stop");
    const faults = frameFaults(log);
    const failures = [];
    if (Math.abs(offset - expected) > 1) failures.push(`moved ${offset}px for ${expected}px of wheel`);
    if (faults.blank) failures.push(`${faults.blank} blank frames`);
    if (faults.page) failures.push(`page scrolled ${faults.page}px`);
    for (const frame of log) {
        if (Object.entries(frame.rows).some(([id, y]) => Math.abs(id * cfg.min - frame.offset - y) > 1)) {
            failures.push(`misplaced row at ${frame.offset}px`);
            break;
        }
    }
    return { failures, expected, offset, faults, log };
};

scenarios["wheel-burst-after-jump"] = async (ctx) => {
    const cfg = { ...VERTICAL };
    const expected = await calibrate(ctx, cfg, async (page) => {
        for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -100);
    });
    await ctx.call("mount", cfg);
    const { x, y } = await centerOf(ctx.call);
    await ctx.page.mouse.move(x, y);
    await ctx.call("start");
    await ctx.call("jump", 6000, false, 0);
    await frames(ctx.page, 2);
    ctx.cast.inputAt = Date.now() / 1000;
    await ctx.call("mark", "burst");
    for (let i = 0; i < 6; i++) await ctx.page.mouse.wheel(0, -100);
    await ctx.call("settle");
    const log = await ctx.call("stop");
    const [burst] = segments(log).filter((s) => s.label === "burst");
    const faults = frameFaults(log);
    const failures = [];
    if (Math.abs(burst.net - expected) > 2) failures.push(`moved ${burst.net}px for ${expected}px of wheel`);
    if (burst.back > 1.5) failures.push(`moved back ${burst.back}px`);
    if (faults.blank) failures.push(`${faults.blank} blank frames`);
    return { failures, expected, net: burst.net, back: burst.back, faults, log };
};

// Keyboard scrolling immediately after a jump into unmeasured rows. "click" clicks a row, so the browser
// targets the clicked node's scroller while the document keeps focus. "focus" makes the scroller
// focusable, so the same click focuses it and keydown reaches the list.
for (const [name, cfg, keys] of [
    ["keys-after-jump", { ...VERTICAL }, ["ArrowUp", "PageUp", "Shift+Space", "ArrowDown", "PageDown", "Space"]],
    ["keys-after-jump-focused", { ...VERTICAL, focusable: true }, ["ArrowUp", "PageUp", "Shift+Space", "ArrowDown", "PageDown", "Space"]],
    ["keys-after-jump-late-growth", { ...VERTICAL, late: true }, ["ArrowUp", "PageUp", "ArrowDown", "PageDown"]],
    ["rtl-horizontal-keys", { ...HORIZONTAL, rtl: true }, ["ArrowLeft", "ArrowLeft", "ArrowRight", "ArrowRight"]],
    ["rtl-horizontal-keys-focused", { ...HORIZONTAL, rtl: true, focusable: true }, ["ArrowLeft", "ArrowLeft", "ArrowRight", "ArrowRight"]],
    ["ltr-horizontal-keys", { ...HORIZONTAL }, ["ArrowRight", "ArrowRight", "ArrowLeft", "ArrowLeft"]],
]) {
    scenarios[name] = async (ctx) => {
        const expected = {};
        for (const key of new Set(keys)) expected[key] = await calibrate(ctx, cfg, (page) => page.keyboard.press(key));
        await ctx.call("mount", cfg);
        await ctx.call("jump", 5000, false, 0);
        await frames(ctx.page, 2);
        const target = await centerOf(ctx.call, 0.5);
        const start = cfg.horizontal ? { x: target.rect.left + target.rect.width / 2, y: target.y } : target;
        await ctx.page.mouse.click(start.x, start.y);
        const clicked = await ctx.call("snapshot");
        await ctx.call("start");
        for (const key of keys) {
            await ctx.call("mark", `key:${key}`);
            await ctx.page.keyboard.press(key);
            await ctx.call("settle");
        }
        const log = await ctx.call("stop");
        const parts = segments(log).filter((s) => s.label.startsWith("key:"));
        const faults = frameFaults(log);
        const failures = [];
        parts.forEach((s) => {
            const key = s.label.slice(4);
            // Smooth key animations span several frames of subpixel row positions: allow 3 px.
            if (Math.abs(s.net - expected[key]) > 3) failures.push(`${key} moved ${s.net}px, plain scroller ${expected[key]}px`);
            if (s.back > 1.5) failures.push(`${key} moved back ${s.back}px`);
        });
        if (cfg.focusable && !clicked.hostFocused) failures.push(`click focused ${clicked.activeTag}, not the scroller`);
        if (faults.blank) failures.push(`${faults.blank} blank frames`);
        if (faults.page) failures.push(`page scrolled ${faults.page}px`);
        return { failures, expected, progress: parts.map((s) => [s.label, s.net, s.back]), faults, log };
    };
}

// Small deltas between the last large frames of a fast browser scroll must move
// the rows even if the same physical elements still cover the whole viewport.
scenarios["scroll-tail-tracks-offset"] = async (ctx) => {
    await ctx.call("mount", { ...VERTICAL, fixed: true, min: 200, span: 1, estimate: 200 });
    const offsets = [3000, 6010, 6032, 6042, 6054, 6051, 6029];
    const log = await ctx.call("scrollSteps", offsets);
    const failures = [];
    for (const [i, sample] of log.entries()) {
        const id = Math.floor(offsets[i] / 200);
        const expected = 200 * id - offsets[i];
        if (sample.offset !== offsets[i] || !Number.isFinite(sample.rows[id]) || Math.abs(sample.rows[id] - expected) > 1)
            failures.push(`at ${sample.offset}px, row ${id} was at ${sample.rows[id]}px, expected ${expected}px`);
    }
    return { failures, log };
};

// Home/End belong to a nested widget. When the list itself has focus, respect reduced motion.
scenarios["keyboard-owner"] = async (ctx) => {
    const failures = [];
    await ctx.page.emulateMedia({ reducedMotion: "reduce" });
    await ctx.call("mount", { ...VERTICAL, fixed: true });
    await ctx.page.evaluate(() => {
        const row = document.querySelector('[data-row="1"]');
        row.setAttribute("role", "listbox");
        row.tabIndex = 0;
        row.focus();
        window.capturedEnd = false;
        document.addEventListener("keydown", event => {
            window.capturedEnd = event.defaultPrevented;
            event.preventDefault();
        }, { once: true });
    });
    await ctx.page.keyboard.press("End");
    const afterWidget = await ctx.call("settle");
    if (await ctx.page.evaluate(() => window.capturedEnd)) failures.push("the list consumed the widget's End key");
    if (afterWidget.offset) failures.push(`the widget's End moved the list ${afterWidget.offset}px`);
    const point = await centerOf(ctx.call, 0.9);
    await ctx.page.mouse.click(point.x, point.y);
    await ctx.call("start");
    await ctx.page.keyboard.press("End");
    const atEnd = await ctx.call("settle");
    const log = await ctx.call("stop");
    if (atEnd.gap > 1) failures.push(`End stopped ${atEnd.gap}px short`);
    if (log.some(f => f.offset > 1 && f.gap > 1)) failures.push("animated End despite reduced motion");
    return { failures, log };
};

// An app feed can reverse a browser-owned smooth scroll with End. Start measuring on
// the first frame after key delivery, before the next animation tick can hide a reversal.
scenarios["keys-smooth-reversal"] = async (ctx) => {
    const failures = [];
    const cfg = { ...VERTICAL, count: 60, estimate: 86, focusable: true, recycle: true };
    await ctx.call("mount", cfg);
    const { x, y } = await centerOf(ctx.call, 0.5);
    await ctx.page.mouse.click(x, y);
    await ctx.call("scrollSteps", [2500]);
    const start = await ctx.call("settle");
    await ctx.call("start");
    await ctx.page.evaluate(() =>
        window.addEventListener("keydown", () => window.fixture.api.mark("reverse"), { capture: true, once: true }),
    );
    await ctx.call("nativeSmooth", 0);
    await ctx.page.waitForTimeout(200);
    await ctx.page.keyboard.press("End");
    await frames(ctx.page, 24);
    const end = await ctx.call("settle");
    const log = await ctx.call("stop");
    const change = log.findIndex((f) => f.marks.includes("reverse"));
    const before = log[change - 1];
    if (!before || before.offset <= 1 || before.offset >= start.offset - 2) failures.push("no ongoing smooth scroll");
    const reversed = segments(log).find((s) => s.label === "reverse");
    if (!reversed || reversed.net < cfg.size || reversed.back > 1) failures.push(`End reversed ${reversed?.back}px`);
    if (Math.abs(end.gap) > 1) failures.push(`End missed by ${end.gap}px`);
    const faults = frameFaults(log);
    if (faults.blank || faults.page) failures.push(`coverage or page movement: ${JSON.stringify(faults)}`);
    return { failures, reversed, faults, log };
};

// End should reveal the last loaded row and request the next page. Loading it shouldn't
// send the reader to the bottom of that new page or consume the next End key.
scenarios["keys-load-page"] = async (ctx) => {
    const failures = [];
    const cfg = { ...VERTICAL, count: 50, estimate: 96, paginate: true, recycle: true };
    await ctx.call("mount", cfg);
    const { x, y } = await centerOf(ctx.call, 0.5);
    await ctx.page.mouse.click(x, y);
    await ctx.call("start");
    const pages = [];
    for (const expected of [1, 2]) {
        await ctx.page.keyboard.press("End");
        await ctx.page.waitForTimeout(800);
        const page = await ctx.call("settle");
        const requests = await ctx.call("pages");
        pages.push({ ...brief(page), requests });
        if (requests !== expected) failures.push(`End #${expected} sent ${requests} requests in total`);
        const row = cfg.count * expected - 1;
        if (page.rows[row] === undefined) failures.push(`End #${expected} lost row ${row}`);
        if (page.gap < cfg.size) failures.push(`End #${expected} did not leave a page below the viewport`);
    }
    const log = await ctx.call("stop");
    const faults = frameFaults(log);
    if (faults.blank) failures.push(`${faults.blank} blank frames`);
    if (faults.page) failures.push(`page scrolled ${faults.page}px`);
    return { failures, pages, faults, log };
};

// End and Home keys while the rows at each end are still measuring.
scenarios["keys-end-home"] = async (ctx) => {
    const failures = [];
    await ctx.call("mount", { ...VERTICAL, late: true });
    const { x, y } = await centerOf(ctx.call, 0.5);
    await ctx.page.mouse.click(x, y);
    await ctx.call("start");
    await ctx.page.keyboard.press("End");
    const end = await ctx.call("settle");
    await ctx.page.waitForTimeout(500);
    const later = await ctx.call("settle");
    await ctx.page.keyboard.press("Home");
    const home = await ctx.call("settle");
    await ctx.page.waitForTimeout(300);
    const homeLater = await ctx.call("settle");
    const log = await ctx.call("stop");
    const faults = frameFaults(log);
    if (Math.abs(end.gap) > 1 || end.last !== VERTICAL.count - 1) failures.push(`End landed ${end.gap}px short, last row ${end.last}`);
    if (Math.abs(later.gap) > 1 || later.last !== VERTICAL.count - 1) failures.push(`End drifted to ${later.gap}px short after 500 ms`);
    if (home.offset !== 0 || home.rows["0"] !== 0) failures.push(`Home landed at ${home.offset}, row 0 at ${home.rows["0"]}`);
    if (homeLater.offset !== 0 || homeLater.rows["0"] !== 0) failures.push(`Home drifted to ${homeLater.offset}`);
    if (faults.blank) failures.push(`${faults.blank} blank frames`);
    if (faults.page) failures.push(`page scrolled ${faults.page}px`);
    return { failures, end: brief(end), later: brief(later), home: brief(home), faults, log };
};

function brief(snapshot) {
    const { rows, ...rest } = snapshot;
    return rest;
}

// Forward and backward content movement after an interrupting input. The first two frames after the
// input are its delivery latency; movement after that is what the user sees the list do.
function afterInput(values, from) {
    let forward = 0;
    let backward = 0;
    for (let j = from + 2; j < values.length; j++) {
        const d = values[j] - values[j - 1];
        if (d > 0) forward += d;
        else backward -= d;
    }
    return { forward: round(forward), backward: round(backward) };
}

// What Chrome does to a plain scroller's smooth scroll for the same interrupting input.
async function calibrateInterrupt(ctx, cfg, interrupt) {
    const rect = await ctx.call("calibrate", cfg);
    await ctx.call("controlPlace", 0);
    await ctx.call("controlSettle");
    const point = { x: rect.left + 30, y: rect.top + rect.height / 2 };
    await ctx.page.mouse.click(point.x, point.y);
    await ctx.call("controlSmooth", 150000);
    let moved = 0;
    for (let i = 0; i < 120 && moved < 1500; i++) {
        await frames(ctx.page, 1);
        moved = await ctx.call("controlRead");
    }
    const trace = ctx.call("controlTrace", 90);
    if (interrupt === "wheel") await ctx.page.mouse.wheel(0, -300);
    else await ctx.page.keyboard.press(interrupt);
    const values = [moved, ...(await trace)];
    return { moved, ...afterInput(values, 0), final: values.at(-1) };
}

// Animated scrollToIndex or a browser smooth scroll, interrupted by trusted input in the other direction.
// The list must stop moving toward its target and apply the input wherever Chrome does so for a plain scroller.
for (const [name, interrupt, mode] of [
    ["smooth-jump-wheel-interrupt", "wheel", "jump"],
    ["smooth-jump-key-interrupt", "PageUp", "jump"],
    ["smooth-native-wheel-interrupt", "wheel", "native"],
    ["smooth-native-key-interrupt", "PageUp", "native"],
]) {
    scenarios[name] = async (ctx) => {
        const cfg = { ...VERTICAL, late: true, focusable: true };
        const browserBaseline = await calibrateInterrupt(ctx, cfg, interrupt);
        await ctx.call("mount", cfg);
        const { x, y } = await centerOf(ctx.call, 0.5);
        await ctx.page.mouse.click(x, y); // focuses the scroller before the animation starts
        await ctx.call("settle");
        await ctx.call("start");
        if (mode === "jump") await ctx.call("jump", 3000, true, 0);
        else await ctx.call("nativeSmooth", 150000);
        // Interrupt once the animation is clearly underway.
        let moved = 0;
        for (let i = 0; i < 120 && moved < 1500; i++) {
            await frames(ctx.page, 1);
            moved = (await ctx.call("snapshot")).offset;
        }
        await ctx.call("mark", "interrupt");
        const at = await ctx.call("snapshot");
        if (interrupt === "wheel") await ctx.page.mouse.wheel(0, -300);
        else await ctx.page.keyboard.press(interrupt);
        await frames(ctx.page, 90);
        const settled = await ctx.call("settle");
        await ctx.page.waitForTimeout(600);
        const later = await ctx.call("settle");
        const log = await ctx.call("stop");
        const start = log.findIndex((f) => f.marks.includes("interrupt"));
        // Cumulative visual progress from the interrupt onward.
        const values = [0];
        for (let j = start + 1; j < log.length; j++) values.push(values.at(-1) + step(log[j - 1], log[j]).value);
        const seen = afterInput(values, 0);
        const faults = frameFaults(log);
        const failures = [];
        const cancels = browserBaseline.forward <= 2 && browserBaseline.backward >= 100;
        if (moved < 1500) failures.push(`animation moved only ${moved}px before the interrupt`);
        if (cancels && seen.forward > 2) failures.push(`kept moving toward the target ${seen.forward}px after the input`);
        if (cancels && seen.backward < 100) failures.push(`input moved content only ${seen.backward}px back`);
        // A short trace can also mean a list write cancelled Chrome's own animation.
        if (mode === "native" && Math.abs(browserBaseline.final - 150000) <= 1 && Math.abs(settled.offset - browserBaseline.final) > 1)
            failures.push(`browser smooth scroll stopped at ${settled.offset}px, plain scroller at ${browserBaseline.final}px`);
        if (cancels && settled.first >= 2900 && mode === "jump") failures.push(`reached the target anyway (row ${settled.first})`);
        if (Math.abs(later.offset - settled.offset) > 1) failures.push(`moved ${later.offset - settled.offset}px after settling`);
        if (faults.blank) failures.push(`${faults.blank} blank frames`);
        if (faults.page) failures.push(`page scrolled ${faults.page}px`);
        return {
            failures,
            browserBaseline,
            movedBeforeInterrupt: moved,
            at: brief(at),
            ...seen,
            settled: brief(settled),
            promise: mode === "jump" ? await ctx.call("jumpState") : undefined,
            faults,
            log,
        };
    };
}

// An uninterrupted animated jump into unmeasured, late-growing rows lands exactly without reversing.
scenarios["smooth-jump-landing"] = async (ctx) => {
    await ctx.call("mount", { ...VERTICAL, late: true });
    await ctx.call("start");
    await ctx.call("jump", 1500, true, 0);
    for (let i = 0; i < 300 && (await ctx.call("jumpState")) === "pending"; i++) await frames(ctx.page, 1);
    const landed = await ctx.call("settle");
    await ctx.page.waitForTimeout(500);
    const later = await ctx.call("settle");
    const log = await ctx.call("stop");
    let backward = 0;
    for (let j = 1; j < log.length; j++) backward += Math.max(0, -step(log[j - 1], log[j]).value);
    const faults = frameFaults(log);
    const failures = [];
    if ((await ctx.call("jumpState")) !== "resolved") failures.push(`promise ${await ctx.call("jumpState")}`);
    if (landed.first !== 1500 || Math.abs(landed.rows["1500"]) > 1)
        failures.push(`landed on row ${landed.first} at ${landed.rows[String(landed.first)]}px, row 1500 at ${landed.rows["1500"]}`);
    if (later.first !== 1500 || Math.abs(later.rows["1500"]) > 1) failures.push(`drifted to row ${later.first}`);
    if (backward > 2) failures.push(`content moved backward ${round(backward)}px during the animation`);
    if (faults.blank) failures.push(`${faults.blank} blank frames`);
    return { failures, landed: brief(landed), backward: round(backward), faults, log };
};

// A browser smooth scroll past never-mounted, varied rows paints each row where it touches its neighbors.
// Positive seams are gaps, negative ones overlaps, both measured after the list's ResizeObserver delivery.
scenarios["smooth-native-seams"] = async (ctx) => {
    await ctx.call("mount", VERTICAL);
    const result = await ctx.call("seams", 8000, 90);
    const settled = await ctx.call("settle");
    const failures = [];
    if (result.frames < 80) failures.push(`sampled rows in only ${result.frames} frames`);
    if (Math.abs(settled.offset - 8000) > 1) failures.push(`smooth scroll stopped at ${round(settled.offset)}px`);
    if (result.seams.length)
        failures.push(`${result.seams.length} seams over 2px, first ${result.seams.slice(0, 4).map(([k, rows, d]) => `frame ${k} ${rows} ${d}px`).join(", ")}`);
    return { failures, worst: result.worst, seams: result.seams, settled: brief(settled), log: [] };
};

// A focused input must never appear to move to another row while its row scrolls away and back.
scenarios["focus-recycled-input"] = async (ctx) => {
    await ctx.call("mount", { ...VERTICAL, controls: "input", recycle: true });
    const point = await rowCenter(ctx.page, 2, "[data-control]");
    await ctx.page.mouse.click(point.x, point.y);
    await ctx.page.keyboard.type("x");
    const typed = await ctx.page.evaluate(() => document.activeElement?.value ?? null);
    const list = await centerOf(ctx.call, 0.5);
    await ctx.page.mouse.move(list.x + 200, list.y); // over the row, outside the input
    await ctx.call("start");
    for (let i = 0; i < 25; i++) {
        await ctx.page.mouse.wheel(0, 300);
        await frames(ctx.page, 2);
    }
    const away = await ctx.call("settle");
    for (let i = 0; i < 25; i++) {
        await ctx.page.mouse.wheel(0, -300);
        await frames(ctx.page, 2);
    }
    const back = await ctx.call("settle");
    const log = await ctx.call("stop");
    const wrong = log.filter((f) => f.active !== null && f.active !== 2);
    const value = await ctx.page.evaluate(() => document.activeElement?.value ?? null);
    const failures = [];
    if (wrong.length) failures.push(`focus showed on row ${wrong[0].active} in ${wrong.length} frames`);
    if (back.active === 2 && value !== typed) failures.push(`focused input shows "${value}", typed "${typed}"`);
    if (frameFaults(log).page) failures.push("page scrolled");
    return { failures, away: brief(away), back: brief(back), typed, value, faults: frameFaults(log), log };
};

// Tab moves focus row by row. Each focused control must end fully inside the viewport.
scenarios["focus-tab-visible"] = async (ctx) => {
    await ctx.call("mount", { ...VERTICAL, controls: "button", late: true });
    const point = await rowCenter(ctx.page, 0, "[data-control]");
    await ctx.page.mouse.click(point.x, point.y);
    const failures = [];
    const steps = [];
    await ctx.call("start");
    for (const [key, expect] of [
        ...Array.from({ length: 16 }, (_, i) => ["Tab", i + 1]),
        ...Array.from({ length: 6 }, (_, i) => ["Shift+Tab", 15 - i]),
    ]) {
        await ctx.page.keyboard.press(key);
        await ctx.call("settle");
        const state = await ctx.page.evaluate(() => {
            const active = document.activeElement;
            const row = active?.closest("[data-row]");
            const frame = window.fixture.api.rect();
            const rect = active?.getBoundingClientRect();
            return {
                row: row ? Number(row.dataset.row) : null,
                visible: !!rect && rect.top >= frame.top - 0.5 && rect.bottom <= frame.bottom + 0.5,
            };
        });
        steps.push([key, state.row, state.visible]);
        if (state.row !== expect) failures.push(`${key} focused row ${state.row}, expected ${expect}`);
        else if (!state.visible) failures.push(`${key} left row ${expect}'s button outside the viewport`);
    }
    const log = await ctx.call("stop");
    if (frameFaults(log).blank) failures.push(`${frameFaults(log).blank} blank frames`);
    if (frameFaults(log).page) failures.push("page scrolled");
    return { failures: failures.slice(0, 6), failureCount: failures.length, steps, faults: frameFaults(log), log };
};

// Following the end: appends and growth keep the last row at the bottom until the user leaves the end.
for (const [name, late] of [["follow-end", false], ["follow-end-late-growth", true]]) scenarios[name] = async (ctx) => {
    const cfg = { ...VERTICAL, count: 300, late, follow: true };
    const failures = [];
    const phases = {};
    const mounted = await ctx.call("mount", cfg);
    if (Math.abs(mounted.gap) > 1) failures.push(`initial end ${mounted.gap}px short`);
    const { x, y } = await centerOf(ctx.call, 0.5);
    await ctx.page.mouse.move(x, y);
    await ctx.call("start");
    const gaps = async (label, action, count, check) => {
        const values = [];
        for (let i = 0; i < count; i++) {
            await action(i);
            await frames(ctx.page, 3);
            values.push((await ctx.call("snapshot")).gap);
        }
        const settled = await ctx.call("settle");
        values.push(settled.gap);
        phases[label] = values.map(round);
        const bad = values.filter((gap) => !check(gap));
        if (bad.length) failures.push(`${label}: ${bad.length}/${values.length} samples off (${round(bad[0])}px)`);
        return settled;
    };
    await gaps("append at end", () => ctx.call("append", 1), 10, (gap) => Math.abs(gap) <= 1);
    await gaps("grow last row", () => ctx.call("growLast"), 8, (gap) => Math.abs(gap) <= 1);
    // Wheel away from the end, then appends must not pull the list back or move the content.
    await ctx.page.mouse.wheel(0, -400);
    const away = await ctx.call("settle");
    await ctx.call("mark", "appends-away");
    await gaps("append after wheel up", () => ctx.call("append", 1), 8, (gap) => gap >= 300);
    await ctx.call("mark", "end-key");
    // Return with the End key, then follow again.
    await ctx.page.mouse.click(x, y);
    await ctx.page.keyboard.press("End");
    const returned = await ctx.call("settle");
    if (Math.abs(returned.gap) > 1) failures.push(`End returned ${returned.gap}px short`);
    await gaps("append after End", () => ctx.call("append", 1), 8, (gap) => Math.abs(gap) <= 1);
    await ctx.page.keyboard.press("PageUp");
    await ctx.call("settle");
    await ctx.call("mark", "appends-paged");
    await gaps("append after PageUp", () => ctx.call("append", 1), 6, (gap) => gap >= 200);
    await ctx.call("mark", "done");
    // Race: wheel up and append in the same frames. Leaving the end must win.
    await ctx.page.keyboard.press("End");
    await ctx.call("settle");
    for (let i = 0; i < 5; i++) {
        await Promise.all([ctx.page.mouse.wheel(0, -60), ctx.call("append", 1)]);
        await frames(ctx.page, 1);
    }
    const raced = await ctx.call("settle");
    phases.race = round(raced.gap);
    if (raced.gap < 200) failures.push(`wheel up during appends kept following (${round(raced.gap)}px from end)`);
    const log = await ctx.call("stop");
    for (const s of segments(log).filter((s) => s.label === "appends-away" || s.label === "appends-paged")) {
        if (Math.abs(s.net) > 1 || s.back > 1) failures.push(`${s.label}: content moved ${s.net}px (${s.back}px back)`);
    }
    const faults = frameFaults(log);
    if (faults.blank) failures.push(`${faults.blank} blank frames`);
    if (faults.page) failures.push("page scrolled");
    return { failures, phases, away: brief(away), returned: brief(returned), faults, log };
};

// ---------- run ----------
const baseline = args.compare ? reference() : undefined;

try {
    for (const name of only ?? []) assert.ok(Object.hasOwn(scenarios, name), "Unknown scenario " + name);
    browser = await chromium.launch({ channel: args.channel, headless: !args.headed });
    results.browser = `${args.channel ?? "chromium"} ${browser.version()}`;
    results.playwright = playwright;
    const fixture = join(here, "fixture.tsx");
    for (const name of args.compare ? ["sync", "rewrite"] : ["rewrite"]) {
        const entry = join(name === "sync" ? baseline.directory : repo, "src/react.ts");
        const react = join(repo, "example-web/node_modules");
        const { outputFiles, metafile } = await esbuild.build({
            entryPoints: [fixture],
            bundle: true, minify: true, write: false, metafile: true, jsx: "automatic",
            target: "es2020", format: "iife", globalName: "fixture",
            define: { __DEV__: "false", "process.env.NODE_ENV": '"production"' },
            alias: {
                "@legendapp/list/react": entry,
                react: join(react, "react"),
                "react-dom": join(react, "react-dom"),
            },
        });
        assert.ok(Object.keys(metafile.inputs).some(path => resolve(path) === entry), entry);
        const bundle = { text: outputFiles[0].text };
        const arm = { name, entry, sha256: createHash("sha256").update(bundle.text).digest("hex") };
        results.arms.push(arm);
        for (const [name, scenario] of Object.entries(scenarios)) {
            if (only && !only.has(name)) continue;
            const ctx = await openPage(bundle);
            let record;
            try {
                const { log, ...detail } = await scenario(ctx);
                const painted = await paintedBlanks(ctx.context, ctx.cast);
                if (painted) {
                    detail.painted = painted;
                    // Pixels decide blank-edge failures when they were recorded.
                    detail.failures = detail.failures.filter((f) => !/blank (frames|edge)/.test(f));
                    if (painted.blank) detail.failures.push(`${painted.blank}/${painted.frames} painted frames with a blank edge`);
                    if (ctx.cast.frames.length) {
                        mkdirSync(join(out, "frames"), { recursive: true });
                        for (const index of painted.first)
                            writeFileSync(join(out, "frames", `${arm.name}-${name}-${index}.png`), Buffer.from(ctx.cast.frames[index].data, "base64"));
                    }
                }
                const trusted = await ctx.call("trusted");
                if (trusted.untrusted) detail.failures.push(`${trusted.untrusted} untrusted input events`);
                if (ctx.errors.length) detail.failures.push(`page errors: ${ctx.errors.slice(0, 2).join(" | ")}`);
                record = { arm: arm.name, name, pass: !detail.failures.length, trusted, ...detail };
                writeFileSync(join(out, `${arm.name}-${name}.frames.json`), JSON.stringify(log));
            } catch (error) {
                record = { arm: arm.name, name, pass: false, failures: [`threw: ${error.message.split("\n")[0]}`] };
            } finally {
                await ctx.context.close();
            }
            results.checks.push(record);
            console.log(`${record.pass ? "PASS" : "FAIL"} ${arm.name} ${name}${record.pass ? "" : " — " + record.failures.join("; ")}`);
        }
    }
} finally {
    baseline?.dispose();
    await browser?.close();
    results.finished = new Date();
    writeFileSync(join(out, "input-results.json"), JSON.stringify(results, null, 1));
}
const failed = results.checks.filter((check) => !check.pass);
console.log(`${results.checks.length - failed.length}/${results.checks.length} passed; results in ${join(out, "input-results.json")}`);
process.exit(failed.length ? 1 : 0);
