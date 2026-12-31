import type { Controls } from "../src/core/Controls";
import type { Events } from "../src/core/Events";
import type { Geometry } from "../src/core/Geometry";
import type { Slots } from "../src/core/slots";
import type { ListInputs, Row, Viewport } from "../src/core/Viewport";
import type {
    AnchoredEndSpaceConfig,
    LegendListRef,
    LegendListState,
    SynchronousScrollControllerProps,
} from "../src/types.base";
import type { LegendListProps as NativeProps } from "../src/types.react-native";
import type { LegendListProps as WebProps } from "../src/types.web";

type Keys<T> = T extends unknown ? keyof T : never;
type Reserved =
    | keyof AnchoredEndSpaceConfig
    | keyof LegendListState
    | keyof LegendListRef
    | keyof SynchronousScrollControllerProps
    // The macOS row view reads this prop outside the JS bundle.
    | "blockOffset"
    // useListener receives this field by name at runtime.
    | "notify"
    | Keys<NativeProps>
    | Keys<WebProps>;

type ViewportField =
    | keyof Viewport<unknown>
    | keyof Controls<unknown>
    | keyof Events<unknown>
    | keyof Geometry<unknown>
    | keyof Slots<unknown>
    | keyof Row<unknown>
    | keyof ListInputs<unknown>;
// Private fields are absent from keyof.
const viewportPrivate = [
    "layoutAdjustmentEpoch",
    "scrollHistory",
    "above",
    "checkCells",
    "fitRow",
    "found",
    "indexed",
    "keepTail",
    "setFixed",
    "shared",
    "stale",
    "unknown",
    "unmeasured",
    "allocated",
    "amounts",
    "applyData",
    "blocks",
    "cells",
    "columns",
    "controls",
    "firstVisible",
    "fixedInset",
    "fixedRows",
    "forward",
    "liftHeight",
    "observers",
    "ordered",
    "overlap",
    "packing",
    "pin",
    "positive",
    "prepared",
    "publish",
    "readyIndex",
    "releaseJump",
    "resolveExtent",
    "resolveSpace",
    "restingInset",
    "samples",
    "setPending",
    "shouldFollow",
    "lastFastFlingAt",
    "stride",
    "variable",
    "watchers",
    // Sparse column runs and their checkpoints are private to the masonry entry.
    "checkpoint",
    "lanes",
    "locked",
    "lockedUntil",
    "packedUntil",
    "runs",
    "savedBottom",
    "savedCount",
    "savedRuns",
    // Internal row, motion and render options.
    "anchorFromEnd",
    "byKey",
    "dataRead",
    "epsilon",
    "expires",
    "footerOverlay",
    "fromData",
    "fromEnd",
    "headerOverlay",
    "hostPosition",
    "indexRead",
    "mountedSize",
    "nativeMomentum",
    "outdated",
    "pinStart",
    "refreshJump",
    "reverseOrigin",
    "seedRows",
    "setSeparator",
    "stamp",
    "waitForEndLayout",
    "waitForInitial",
] as const;
const viewportFields = [
    "knownSizes",
    ...viewportPrivate,
    "cancelMeasure",
    "events",
    "history",
    "openedAtEnd",
    "readRow",
    "reconcile",
    "refresh",
    "relocate",
    "resample",
    "reversed",
    "sameSpans",
    "resolveRows",
    "learnGridEnd",
    "holdTotal",
    "adjustments",
    "approach",
    "averages",
    "awaitingOffset",
    "awaitingRows",
    "beforeShift",
    "browserMotion",
    "cross",
    "deferred",
    "detached",
    "drawLimit",
    "elements",
    "endOffset",
    "endWrite",
    "estimate",
    "estimateFromRows",
    "finishJump",
    "confirmingEnd",
    "corrections",
    "destination",
    "fillsFromEnd",
    "keepsRight",
    "needsRows",
    "fitCross",
    "fling",
    "followingEnd",
    "frame",
    "growCross",
    "headers",
    "held",
    "inferCross",
    "initialOffset",
    "inputs",
    "insetEnd",
    "insetStart",
    "insetTop",
    "intent",
    "interacted",
    "intrinsic",
    "jump",
    "landing",
    "lastAt",
    "lastRow",
    "lastStep",
    "matchIndex",
    "measureRows",
    "minOffset",
    "minimum",
    "motion",
    "moving",
    "nativeAnchor",
    "nativeEnd",
    "nativeInset",
    "nativeSize",
    "nativeSticky",
    "nearEnd",
    "needsSize",
    "nextFrame",
    "observed",
    "occluded",
    "outside",
    "pendingKey",
    "pinsFit",
    "queuedEnd",
    "reflow",
    "relativeOffset",
    "released",
    "remember",
    "sample",
    "sampled",
    "sampling",
    "scrollInset",
    "scrollWithin",
    "snapOffsets",
    "spaceReady",
    "startsAtEnd",
    "suppressFollow",
    "trailing",
    "waitForRows",
    "webAnimating",
] as const satisfies readonly Exclude<ViewportField | (typeof viewportPrivate)[number], Reserved>[];
export const viewportProperties = {
    mangleProps: new RegExp(`^(${viewportFields.join("|")})$`),
    // Rename the matching "inputs" in change and "observed" in change checks too.
    mangleQuoted: true,
};

// Keep shared names stable across independently built Reanimated and masonry entries.
export const mangleCache = {
    columns: "_c",
    estimate: "_e",
    estimateFromRows: "_ef",
    lastAt: "_lt",
    layoutAdjustmentEpoch: "_la",
    matchIndex: "_mi",
};
