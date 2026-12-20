import type { ListLayout } from "../src/core/LayoutStore";
import type { WorkKey } from "../src/core/ScheduledWork";
import type { Controls } from "../src/experimental/Controls";
import type { Events } from "../src/experimental/Events";
import type { Geometry } from "../src/experimental/Geometry";
import type { Slots } from "../src/experimental/slots";
import type { ListInputs, Viewport } from "../src/experimental/Viewport";
import type { Signal } from "../src/state/Signal";
import type { StateContext } from "../src/state/state";
import type { LegendListRef, LegendListState, SynchronousScrollControllerProps } from "../src/types.base";
import type { InternalScrollTarget, InternalState, ScrollRequest } from "../src/types.internal";
import type { LegendListProps as NativeProps } from "../src/types.react-native";
import type { LegendListProps as WebProps } from "../src/types.web";

// String enums compile to quoted keys. A mangled read would miss the enum entry.
type Keys<T> = T extends unknown ? keyof T : never;
type Reserved =
    | keyof LegendListState
    | keyof LegendListRef
    | keyof SynchronousScrollControllerProps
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
// Keep discriminants tested with "in" and the public scroll state out of this list.
type ViewportField =
    | keyof Viewport<unknown>
    | keyof Controls<unknown>
    | keyof Events<unknown>
    | keyof Geometry<unknown>
    | keyof Slots<unknown>
    | keyof ListInputs<unknown>;
const viewportFields = [
    "adjustments",
    "awaitingOffset",
    "awaitingRows",
    "browserMotion",
    "cancelWrite",
    "clearWait",
    "deferred",
    "detached",
    "drawLimit",
    "endHeld",
    "endWrite",
    "estimateFromRows",
    "finishJump",
    "fitCross",
    "fling",
    "followingEnd",
    "growCross",
    "hasMeasurements",
    "hostSticky",
    "inferCross",
    "initialOffset",
    "insetEnd",
    "insetStart",
    "insetTop",
    "intent",
    "interacted",
    "intrinsic",
    "landing",
    "lastAt",
    "lastOffset",
    "matchIndex",
    "measureRows",
    "minOffset",
    "nativeAnchor",
    "nativeEnd",
    "nativeInset",
    "nativeOffset",
    "nativeSticky",
    "nativeWrite",
    "nearEnd",
    "needsMeasurement",
    "negativeRTL",
    "nextFrame",
    "observing",
    "occluded",
    "onPhysicalScroll",
    "pendingKey",
    "pinsFit",
    "previousJump",
    "queuedEnd",
    "relativeOffset",
    "released",
    "resolveTarget",
    "sampled",
    "sampling",
    "scrollWithin",
    "snapOffsets",
    "spaceReady",
    "startMotion",
    "startsAtEnd",
    "suppressFollow",
    "waitForRows",
    "webAnimating",
] as const satisfies readonly Exclude<ViewportField, Reserved>[];
export const experimentalMangleProps = new RegExp(`^(${[...fields, ...viewportFields].join("|")})$`);

// Reanimated reads this field across separately built entry points.
export const mangleCache = { layoutAdjustmentEpoch: "_la" };
