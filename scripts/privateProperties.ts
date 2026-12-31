import type { ListLayout } from "../src/core/LayoutStore";
import type { WorkKey } from "../src/core/ScheduledWork";
import type { Controls } from "../src/experimental/Controls";
import type { Events } from "../src/experimental/Events";
import type { Geometry } from "../src/experimental/Geometry";
import type { Slots } from "../src/experimental/slots";
import type { ListInputs, Row, Viewport } from "../src/experimental/Viewport";
import type { Signal } from "../src/state/Signal";
import type { StateContext } from "../src/state/state";
import type {
    AnchoredEndSpaceConfig,
    LegendListRef,
    LegendListState,
    SynchronousScrollControllerProps,
} from "../src/types.base";
import type { InternalScrollTarget, InternalState, ScrollRequest } from "../src/types.internal";
import type { LegendListProps as NativeProps } from "../src/types.react-native";
import type { LegendListProps as WebProps } from "../src/types.web";

// String enums compile to quoted keys. A mangled read would miss the enum entry.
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
    | Keys<WebProps>
    | keyof typeof WorkKey
    | keyof typeof Signal
    // The external layout-invariant hook calls getDataLength and getContentSize on live state.
    | "indexedData"
    | "nativeContentInset"
    | "contentInsetOverride";

// Property mangling matches names across the entire bundle. Only opt in fields
// owned by the list. Keep public props, getState() keys and dev hook fields stable.
const privateFields = [
    "accessibilityScrollEvent",
    "anchoredEndSpacePendingReady",
    "anchoredEndSpaceReadyAnchorIndex",
    "anchoredEndSpaceReadyAnchorKey",
    "androidContentSize",
    "averageSizes",
    "committedDataLength",
    "containerItemKeys",
    "containerSlots",
    "containerSyncAdjust",
    "dataChangeEpoch",
    "dataChangeKeyExtractorChanged",
    "dataChangeNeedsScrollUpdate",
    "dataSourceChange",
    "dataSourceSpanInvalidationIndex",
    "deferredPublicOnScrollEvent",
    "didColumnsChange",
    "didContainersLayout",
    "didDataChange",
    "didFinishInitialScroll",
    "didFullDrawDistancePrewarm",
    "didLoad",
    "didMeasureHeader",
    "drawDistanceLimit",
    "edgeReachedGate",
    "edgeReachedGateScroll",
    "endFollowInterrupted",
    "endNoBuffer",
    "endReachedSnapshot",
    "firstFullyOnScreenIndex",
    "fixedItemSizeKeys",
    "freshDataTransitionEpoch",
    "handledFreshDataTransitionEpoch",
    "hasEstimatedInitialLayout",
    "hasHadNonEmptyData",
    "hasScrolled",
    "hasViewabilityInteraction",
    "horizontalRTLScrollType",
    "idCache",
    "idsInView",
    "ignoreScrollFromMVCP",
    "ignoreScrollFromMVCPIgnored",
    "initialMountAdjusts",
    "initialScrollAnchor",
    "isDragging",
    "isFirst",
    "isMomentumScrolling",
    "lastFirstVisibleItemCallback",
    "lastLayout",
    "lastNativeScroll",
    "lastNativeScrollTime",
    "lastScrollAdjustForHistory",
    "layoutAdjustmentEpoch",
    "layoutDataChangeEpoch",
    "loadStartTime",
    "maintainingScrollAtEnd",
    "measuringContainersInLayout",
    "mvcpAnchorLock",
    "nativeScrollGeometry",
    "needsOtherAxisSize",
    "pendingDataComparison",
    "pendingDataSourceChange",
    "pendingEndMeasurements",
    "pendingMaintainScrollAtEnd",
    "pendingNativeMVCPAdjust",
    "pendingStartEdgeSeek",
    "previousData",
    "queuedInitialLayout",
    "refScroller",
    "renderRangeProjectionSettleAt",
    "reprocessCurrentScroll",
    "scheduledWork",
    "scrollAdjustHandler",
    "scrollBufferDirection",
    "scrollForNextCalculateItemsInView",
    "scrollHistory",
    "scrollInputRange",
    "scrollLastCalculate",
    "scrollPending",
    "scrollProcessingEnabled",
    "scrollRequest",
    "scrollTargetPinnedRange",
    "scrollTime",
    "sizesKnown",
    "startNoBuffer",
    "startReachedSnapshot",
    "stickyContainerPool",
    "stickyScrollRange",
    "timeoutSetPaddingTop",
    "triggerCalculateItemsInView",
    "userScrollAnchorReset",
    "userScrollContentSize",
    "viewabilityInsetEnd",
    "viewabilityPairs",
    "visibleContentAnchor",
] as const satisfies readonly Exclude<keyof InternalState, Reserved>[];

type InitialScroll = NonNullable<InternalState["initialScroll"]>;
type ScrollKey =
    | keyof ScrollRequest
    | keyof InternalScrollTarget
    | keyof NonNullable<InternalScrollTarget["sourceViewport"]>
    | keyof InitialScroll
    | keyof NonNullable<InitialScroll["completion"]>;

const scrollFields = [
    "awaitingCommit",
    "clampToContentContainerMinSize",
    "isInitialScroll",
    "isScrollToEnd",
    "nativeDispatch",
    "preserveForBottomPadding",
    "preserveForFooterLayout",
    "sourceViewport",
    "supersededOffsets",
] as const satisfies readonly Exclude<ScrollKey, Reserved>[];

const contextFields = [
    "containerVersion",
    "didFlushInitialEstimate",
    "hiddenRowContainerIds",
    "mapViewabilityAmountCallbacks",
    "mapViewabilityAmountValues",
    "mapViewabilityCallbacks",
    "mapViewabilityConfigStates",
    "offsetVersion",
    "pendingContainerIds",
    "pendingEstimateMeasurements",
    "positionListenerOffsets",
    "positionListeners",
    "propEstimatedSize",
    "spanInputs",
] as const satisfies readonly Exclude<keyof StateContext | keyof ListLayout, Reserved>[];

// TypeScript omits private class members from keyof. Keep these and the
// unexported sequence node fields separate, with the same public key check.
const storeFields = [
    "appliedAdjust",
    "assertIndex",
    "getRowCount",
    "getRowEndIndex",
    "getRowStartIndex",
    "knownSizes",
    "lengthValue",
    "packSpans",
    "pendingAdjust",
    "rebuildRows",
    "removeSizes",
    "resizeTail",
    "rowLayout",
    "spanTopology",
    "supersededAdjust",
    "syncRowHeight",
] as const;

const checkedStoreFields: readonly Exclude<(typeof storeFields)[number], Reserved>[] = storeFields;
const fields = [...privateFields, ...scrollFields, ...contextFields, ...checkedStoreFields];
export const mangleProps = new RegExp(`^(${fields.join("|")})$`);

// The independent entries do not expose these fields to the controller or integrations.
// The app probes also read view.geometry and view.leading on the built list.
type ViewportField =
    | keyof Viewport<unknown>
    | keyof Controls<unknown>
    | keyof Events<unknown>
    | keyof Geometry<unknown>
    | keyof Slots<unknown>
    | keyof Row<unknown>
    | keyof ListInputs<unknown>;
// Like storeFields, these are private class members omitted by keyof.
const viewportPrivate = [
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
    "fixedRows",
    "forward",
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
export const experimentalProperties = {
    mangleProps: new RegExp(`^(${[...fields, ...viewportFields].join("|")})$`),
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
