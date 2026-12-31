import type { ListProps } from "@/hooks/useViewport";
import type { ListInputs, Viewport } from "./Viewport";

declare const __DEV__: boolean;

type Callback = "keyExtractor" | "getFixedItemSize" | "getItemType" | "overrideItemLayout";
let rebuilds: WeakMap<object, { last: Callback[]; warned: Set<Callback> }> | undefined;

let warned: Set<string> | undefined;

function warn(key: string, message: string) {
    warned ??= new Set();
    if (warned.has(key)) return;
    warned.add(key);
    console.warn(`[legend-list] ${message}`);
}

/** Whether any of these fields differ. */
export function differs<T extends object>(a: T | undefined, b: T, keys: readonly (keyof T)[]) {
    return keys.some((key) => !Object.is(a?.[key], b[key]));
}

export function sameValues(a: unknown[], b: unknown[]) {
    return a.length === b.length && a.every((value, i) => Object.is(value, b[i]));
}

export function layoutSize(value: number, fallback = 0) {
    if (Number.isFinite(value) && value >= 0) return value;
    diagnostics?.size(value, fallback);
    return fallback;
}

export function normalizeProps<P extends { numColumns?: number; estimatedItemSize?: number }>(props: P): P {
    const { numColumns, estimatedItemSize } = props;
    const estimate = estimatedItemSize === undefined ? undefined : layoutSize(estimatedItemSize, 100);
    const invalid = numColumns != null && (!Number.isInteger(numColumns) || numColumns < 1);
    if (diagnostics && invalid) diagnostics.columns(numColumns);
    return invalid || estimate !== estimatedItemSize
        ? { ...props, estimatedItemSize: estimate, numColumns: invalid ? 1 : numColumns }
        : props;
}

type Options<T> = ListProps<T> & {
    className?: string;
    contentContainerClassName?: string;
    renderScrollComponent?: unknown;
    scrollElement?: unknown;
    useWindowScroll?: boolean;
};

export function spansChanged<T>(before: ListInputs<T>, next: ListInputs<T>) {
    return (
        before.data !== next.data ||
        before.overrideItemLayout !== next.overrideItemLayout ||
        before.extraData !== next.extraData
    );
}

// Keep development-only messages out of the production entry points.
export const diagnostics = (
    typeof __DEV__ !== "undefined"
        ? __DEV__
        : typeof process !== "undefined" && process.env.NODE_ENV !== "production"
)
    ? {
          columns(numColumns: number) {
              warn("columns", `numColumns must be a positive integer. Received ${numColumns}; using 1 instead.`);
          },
          empty(horizontal?: boolean) {
              warn(
                  "empty",
                  `List ${horizontal ? "width" : "height"} is 0. You may need to set a style or \`flex: \` for the list, because children are absolutely positioned.`,
              );
          },
          observer<T>(p: ListProps<T>, id?: string) {
              if (
                  id === undefined ||
                  id === (p.viewabilityConfig?.id ?? "") ||
                  p.viewabilityConfigCallbackPairs?.some(
                      ({ viewabilityConfig }, i) => (viewabilityConfig.id ?? `pair-${i}`) === id,
                  )
              )
                  return;
              const desc = id ? ` for configId "${id}"` : "";
              warn(
                  `viewability:${id}`,
                  `useViewability${desc} requires a matching viewabilityConfig.id on the owning LegendList. Add an id to viewabilityConfig and pass the same id to useViewability.`,
              );
          },
          props<T>(p: Options<T>, previous?: Options<T>) {
              if (p === previous) return;
              if (p.recycleItems === undefined)
                  warn(
                      "recycle",
                      "recycleItems was not provided, so it defaults to false. Set recycleItems explicitly to true for better performance with recycling-aware rows, or false to preserve remount-on-reuse behavior.",
                  );
              if (p.anchoredEndSpace && (p.numColumns ?? 1) > 1)
                  warn(
                      "anchor",
                      "anchoredEndSpace is only supported when numColumns is 1. Using it with multiple columns may produce incorrect anchored spacing.",
                  );
              if ((p.useWindowScroll || p.scrollElement !== undefined) && p.renderScrollComponent)
                  warn(
                      "external",
                      "useWindowScroll and scrollElement are not supported when renderScrollComponent is provided.",
                  );
              if (
                  /(?:^|\s)(?:[a-z0-9_-]+:)*gap(?:-[xy])?-\S+/.test(
                      `${p.contentContainerClassName ?? ""} ${p.className ?? ""}`,
                  )
              )
                  warn(
                      "gap",
                      "className/contentContainerClassName gap classes are not supported in LegendList because it needs to use exact values internally. Use contentContainerStyle={{ gap: ... }} or columnWrapperStyle instead.",
                  );
              if (previous && p.data) {
                  const changed =
                      p.data !== previous.data ||
                      p.dataVersion !== previous.dataVersion ||
                      p.dataKey !== previous.dataKey;
                  if (changed && !p.keyExtractor)
                      warn(
                          "keys",
                          "Without a keyExtractor, measured sizes stay with their index. Appends keep layout, but inserts, removals, and reorders move content to rows with the wrong size. Pass a keyExtractor that returns a stable unique id.",
                      );
              }
              if (p.viewabilityConfigCallbackPairs) {
                  const ids = new Set([p.viewabilityConfig?.id ?? ""]);
                  let missing = 0;
                  p.viewabilityConfigCallbackPairs.forEach(({ viewabilityConfig }, i) => {
                      const id = viewabilityConfig.id ?? `pair-${i}`;
                      if (ids.has(id) || (viewabilityConfig.id === undefined && ++missing > 1))
                          warn("configs", "Each viewability config must have a unique id when using multiple configs.");
                      ids.add(id);
                  });
              }
          },
          rebuild<T>(view: Viewport<T>, before: ListInputs<T>, length: number, cached: number, reused: boolean) {
              const next = view.inputs;
              const packed =
                  next.overrideItemLayout && (next.numColumns ?? 1) > 1 && (!reused || spansChanged(before, next))
                      ? length
                      : 0;
              // With unchanged data, only callbacks that define the cached result require a scan.
              const recheck = next.getFixedItemSize
                  ? before.getFixedItemSize !== next.getFixedItemSize || before.getItemType !== next.getItemType
                  : before.keyExtractor !== next.keyExtractor;
              if (reused && before.data === next.data && !recheck) cached = 0;
              const count = Math.max(cached, packed);
              if (!length || count < 500) {
                  const state = rebuilds?.get(view);
                  if (state) state.last = [];
                  return;
              }
              rebuilds ??= new WeakMap();
              let state = rebuilds.get(view);
              if (!state) {
                  state = { last: [], warned: new Set() };
                  rebuilds.set(view, state);
              }
              const callbacks: Callback[] = ["keyExtractor", "getFixedItemSize", "getItemType", "overrideItemLayout"];
              const changed = callbacks.filter(
                  (key) =>
                      before[key] && next[key] && before[key] !== next[key] && (key !== "overrideItemLayout" || packed),
              );
              const repeated = changed.filter((key) => state.last.includes(key) && !state.warned.has(key));
              state.last = changed;
              if (!repeated.length) return;
              for (const key of repeated) state.warned.add(key);
              const work = packed >= cached ? `${packed} grid items` : `${cached} cached rows`;
              console.warn(
                  `[legend-list] ${repeated.join(", ")} changed repeatedly. The latest layout checked ${work}. If the behavior is unchanged, move the callback outside the component or use useCallback with its dependencies.`,
              );
          },
          size(value: number, fallback: number) {
              warn(
                  "size",
                  `Item sizes must be finite non-negative numbers. Received ${value}; using ${fallback} instead.`,
              );
          },
          web<T>(p: Options<T>, view: Viewport<T>) {
              const count = view.geometry.length;
              if (
                  count >= 100 &&
                  !p.useWindowScroll &&
                  !p.scrollElement &&
                  view.frame.total > 0 &&
                  view.height >= view.frame.total * 0.9 &&
                  view.frame.rows.length >= count * 0.9
              )
                  warn(
                      "unbounded",
                      "LegendList appears to have an unbounded outer height on web, so virtualization is effectively disabled. Set a bounded height or flex: 1 on the list container, or use useWindowScroll.",
                  );
          },
      }
    : undefined;
