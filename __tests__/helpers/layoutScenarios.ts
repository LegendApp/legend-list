// Keep the native event harness and browser runs on the same deterministic inputs.
export type Config = {
    drawDistance: number;
    estimatedItemSize: number;
    fixedSizes: boolean;
    initialCount: number;
    initialScrollAtEnd: boolean;
    keyboard: { height: number; mode: "inset" | "resize" };
    maintainScrollAtEnd: boolean | { animated?: boolean; on?: { dataAppend?: boolean } };
    maintainVisibleContentPosition: boolean;
    platform: "ios" | "android" | "web";
    recycleItems: boolean;
};

export type Step =
    | { t: "append" | "prepend"; n: number }
    | { t: "remove"; at: number; n: number }
    | { t: "replace"; n: number }
    | { t: "resize"; at: number; size: number }
    | { t: "keyboard"; open: boolean; follow: boolean }
    | { t: "drag"; to: number }
    | { t: "scrollToIndex"; animated: boolean; at: number; viewPosition: number }
    | { t: "scrollToEnd"; animated: boolean }
    | { t: "scrollToOffset"; animated: boolean; to: number }
    | { t: "wait"; frames: number };

export function mulberry32(seed: number) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function generateLayout(seed: number, stepCount: number) {
    const random = mulberry32(seed);
    const int = (min: number, max: number) => min + Math.floor(random() * (max - min + 1));
    const pick = <T>(values: readonly T[]) => values[Math.floor(random() * values.length)]!;
    const frac = () => Math.round(random() * 1000) / 1000;
    const config: Config = {
        drawDistance: pick([0, 50, 250]),
        estimatedItemSize: pick([40, 80, 120]),
        fixedSizes: random() < 0.15,
        initialCount: pick([0, 3, 12, 40]),
        initialScrollAtEnd: random() < 0.4,
        // An app avoids the keyboard one way: by insetting the list or by resizing it.
        keyboard: { height: pick([180, 260]), mode: pick(["inset", "resize"] as const) },
        maintainScrollAtEnd: pick([false, true, { animated: true }, { on: { dataAppend: true } }] as const),
        maintainVisibleContentPosition: random() < 0.7,
        platform: pick(["ios", "android", "web"] as const),
        recycleItems: random() < 0.5,
    };
    const steps: Step[] = [];
    for (let i = 0; i < stepCount; i++) {
        const animated = random() < 0.5;
        const roll = random();
        steps.push(
            roll < 0.14
                ? { n: int(1, 5), t: "append" }
                : roll < 0.24
                  ? { n: int(1, 6), t: "prepend" }
                  : roll < 0.29
                    ? { at: frac(), n: int(1, 3), t: "remove" }
                    : roll < 0.33
                      ? { n: pick([0, 2, 15, 50]), t: "replace" }
                      : roll < 0.46
                        ? { at: frac(), size: int(20, 260), t: "resize" }
                        : roll < 0.56
                          ? { follow: random() < 0.5, open: random() < 0.6, t: "keyboard" }
                          : roll < 0.7
                            ? { t: "drag", to: frac() }
                            : roll < 0.79
                              ? { animated, at: frac(), t: "scrollToIndex", viewPosition: pick([0, 0.5, 1]) }
                              : roll < 0.87
                                ? { animated, t: "scrollToEnd" }
                                : roll < 0.93
                                  ? { animated, t: "scrollToOffset", to: frac() }
                                  : { frames: int(1, 30), t: "wait" },
        );
    }
    return { config, sizeSeed: int(1, 1 << 30), steps };
}
