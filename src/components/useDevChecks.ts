import { useEffect } from "react";

import { getDataLength } from "@/core/IndexedData";
import { Platform } from "@/platform/Platform";
import { listen$, peek$, type StateContext } from "@/state/state";
import { hasProcessEnv, IS_DEV } from "@/utils/devEnvironment";
import { warnDevOnce } from "@/utils/helpers";

const WEB_UNBOUNDED_HEIGHT_MIN_DATA_LENGTH = 100;
const WEB_UNBOUNDED_HEIGHT_RATIO = 0.9;

type DevHookGlobal = typeof globalThis & {
    __LEGEND_LIST_DEV_HOOK__?: (ctx: StateContext) => (() => void) | undefined;
};

type LegendListDevProps = {
    anchoredEndSpace?: unknown;
    numColumns?: number;
    recycleItems?: boolean;
    scrollElement?: HTMLElement | null;
    renderScrollComponent?: unknown;
    useWindowScroll?: boolean;
};

function useDevChecks(ctx: StateContext, props: LegendListDevProps) {
    const { anchoredEndSpace, numColumns, renderScrollComponent, scrollElement, useWindowScroll } = props;
    if (props.recycleItems === undefined) {
        warnDevOnce(
            "recycleItems-omitted",
            "recycleItems was not provided, so it defaults to false. Set recycleItems explicitly to true for better performance with recycling-aware rows, or false to preserve remount-on-reuse behavior.",
        );
    }
    const hasAnchoredEndSpace = !!anchoredEndSpace;
    // Lets dev tooling (layout invariant checks in tests and example apps) observe mounted lists.
    useEffect(() => (globalThis as DevHookGlobal).__LEGEND_LIST_DEV_HOOK__?.(ctx), [ctx]);

    useEffect(() => {
        if (hasAnchoredEndSpace && (numColumns ?? 1) > 1) {
            warnDevOnce(
                "anchoredEndSpaceNumColumns",
                "anchoredEndSpace is only supported when numColumns is 1. Using it with multiple columns may produce incorrect anchored spacing.",
            );
        }

        if ((useWindowScroll || scrollElement !== undefined) && renderScrollComponent) {
            warnDevOnce(
                "useWindowScrollRenderScrollComponent",
                "useWindowScroll and scrollElement are not supported when renderScrollComponent is provided.",
            );
        }
    }, [hasAnchoredEndSpace, numColumns, renderScrollComponent, scrollElement, useWindowScroll]);

    useEffect(() => {
        const { state } = ctx;
        if (!Platform.isWeb || state.props.hasExternalScroll) return;
        const dataLength = getDataLength(state);
        if (dataLength < WEB_UNBOUNDED_HEIGHT_MIN_DATA_LENGTH) return;

        const warnIfUnboundedOuterSize = () => {
            if (!peek$(ctx, "readyToRender")) return;
            const scrollLength = ctx.state.scrollLength;
            const totalSize = peek$(ctx, "totalSize") || 0;
            const numContainers = peek$(ctx, "numContainers") || 0;
            if (
                totalSize > 0 &&
                scrollLength >= totalSize * WEB_UNBOUNDED_HEIGHT_RATIO &&
                numContainers >= Math.ceil(dataLength * WEB_UNBOUNDED_HEIGHT_RATIO)
            ) {
                warnDevOnce(
                    "webUnboundedOuterSize",
                    "LegendList appears to have an unbounded outer height on web, so virtualization is effectively disabled. Set a bounded height or flex: 1 on the list container, or use useWindowScroll.",
                );
            }
        };

        warnIfUnboundedOuterSize();

        const unsubscribe = (["numContainers", "readyToRender", "totalSize"] as const).map((name) =>
            listen$(ctx, name, warnIfUnboundedOuterSize),
        );
        return () => {
            for (const unsub of unsubscribe) unsub();
        };
    }, [ctx]);
}

function scheduleViewabilityConfigWarning(ctx: StateContext, configId?: string) {
    let cancelled = false;
    Promise.resolve().then(() => {
        if (cancelled || !ctx.state) return;
        const pairs = ctx.state.viewabilityConfigCallbackPairs;
        const name = configId === undefined ? "useViewabilityAmount" : "useViewability";
        if (!pairs?.length) {
            warnDevOnce(
                `${name}-missing-viewability-config`,
                `${name} requires viewability to be configured on the owning LegendList. Add viewabilityConfig with a visibility threshold.`,
            );
        } else if (configId !== undefined && !pairs.some((pair) => pair.viewabilityConfig.id === configId)) {
            const description = configId ? ` for configId "${configId}"` : "";
            warnDevOnce(
                `useViewability-missing-viewability-config-${configId}`,
                `useViewability${description} requires a matching viewabilityConfig.id on the owning LegendList. Add an id to viewabilityConfig and pass the same id to useViewability.`,
            );
        }
    });
    return () => {
        cancelled = true;
    };
}

declare const __DEV__: boolean;

// Keep the build flags next to the checks so production bundlers can discard their dependencies.
export const devChecks =
    IS_DEV &&
    (Platform.isWeb || hasProcessEnv
        ? process.env.NODE_ENV !== "production"
        : typeof __DEV__ !== "undefined" && __DEV__)
        ? {
              bootstrapAborted() {
                  console.warn("LegendList bootstrap initial scroll aborted after exceeding convergence bounds.");
              },
              changedKeyExtractor() {
                  warnDevOnce(
                      "keyExtractor-identity-changed",
                      "keyExtractor changed identity without a data change. Pass a stable keyExtractor because item identity is only recomputed during data changes.",
                  );
              },
              duplicateConfig() {
                  warnDevOnce(
                      "viewability-duplicate-config-id",
                      "Each viewability config must have a unique id when using multiple configs.",
                  );
              },
              gapClasses(contentContainerClassName?: string, scrollViewClassNameProp?: string) {
                  if (
                      /(?:^|\s)(?:[a-z0-9_-]+:)*gap(?:-[xy])?-(?:\[[^\]]+\]|[^\s]+)/.test(
                          `${contentContainerClassName ?? ""} ${scrollViewClassNameProp ?? ""}`,
                      )
                  ) {
                      warnDevOnce(
                          "className-gap",
                          "className/contentContainerClassName gap classes are not supported in LegendList because it needs to use exact values internally. Use contentContainerStyle={{ gap: ... }} or columnWrapperStyle instead.",
                      );
                  }
              },
              invalidColumns(numColumns: number) {
                  warnDevOnce(
                      "invalid-numColumns",
                      `numColumns must be a positive integer. Received ${numColumns}; using 1 instead.`,
                  );
              },
              invalidLayoutSize(size: number, fallback: number) {
                  warnDevOnce(
                      "invalid-layout-size",
                      `Item sizes must be finite non-negative numbers. Received ${size}; using ${fallback} instead.`,
                  );
              },
              missingKeyExtractor() {
                  warnDevOnce(
                      "keyExtractor",
                      "Without a keyExtractor, measured sizes stay with their index. Appends keep layout, but inserts, removals, and reorders move content to rows with the wrong size. Pass a keyExtractor that returns a stable unique id.",
                  );
              },
              poolExhausted(
                  numContainers: number,
                  numContainersPooled: number,
                  numNeeded: number,
                  nextNewContainerIndex: number,
              ) {
                  console.warn(
                      "[legend-list] No unused container available, so creating one on demand. This can be a minor performance issue and is likely caused by the estimatedItemSize being too large. Consider decreasing estimatedItemSize.",
                      {
                          debugInfo: {
                              numContainers,
                              numContainersPooled,
                              numNeeded,
                              stillNeeded: nextNewContainerIndex - numContainers,
                          },
                      },
                  );
              },
              resetDataSource(invalid: boolean, reset: string) {
                  warnDevOnce(
                      invalid ? "data-source-safe-reset" : "data-source-key-reset",
                      `Resetting data-source state because ${reset}.`,
                  );
              },
              scheduleViewabilityConfigWarning,
              useDevChecks,
              zeroLength(horizontal?: boolean) {
                  warnDevOnce(
                      "height0",
                      `List ${
                          horizontal ? "width" : "height"
                      } is 0. You may need to set a style or \`flex: \` for the list, because children are absolutely positioned.`,
                  );
              },
          }
        : undefined;
