import { resolveIndexedData } from "@/core/IndexedData";
import { ScheduledWork } from "../../src/core/ScheduledWork";
import type { MaintainScrollAtEndOptions } from "../../src/types.base";
import type { InternalState } from "../../src/types.internal";
import { normalizeMaintainScrollAtEnd } from "../../src/utils/normalizeMaintainScrollAtEnd";
import { normalizeMaintainVisibleContentPosition } from "../../src/utils/normalizeMaintainVisibleContentPosition";
import { setLayoutValues } from "../helpers/layoutStore";

export const DEFAULT_CONTENT_INSET = { bottom: 0, left: 0, right: 0, top: 0 };

type MockStatePropsOverrides = Partial<Omit<InternalState["props"], "maintainScrollAtEnd">> & {
    maintainScrollAtEnd?: boolean | MaintainScrollAtEndOptions;
};

export type MockState = InternalState;

export function createMockState({
    positions,
    ...overrides
}: Partial<Omit<InternalState, "props"> & { props: MockStatePropsOverrides; positions: number[] }> = {}): MockState {
    const state = {
        anchoredEndSpaceSize: undefined,
        averageSizes: {},
        // Core calculateItemsInView properties
        containerItemKeys: new Map(),
        containerSlots: [],
        contentInsetOverride: undefined,
        dataChangeEpoch: 0,
        dataChangeKeyExtractorChanged: false,
        dataChangeNeedsScrollUpdate: false,
        didLoad: false,
        // Required by Pick types from dependencies
        endBuffered: 0,
        endNoBuffer: 0,
        endReachedSnapshot: undefined,
        firstFullyOnScreenIndex: 0,
        hasHadNonEmptyData: false,
        idCache: [],
        idsInView: [],
        ignoreScrollFromMVCP: undefined,
        ignoreScrollFromMVCPIgnored: false,
        indexByKey: new Map(),
        initialScroll: undefined,

        isAtEnd: false,
        isAtStart: false,
        isEndReached: null,
        isNearEnd: false,
        isNearStart: false,
        isStartReached: null,
        isWithinMaintainScrollAtEndThreshold: false,
        lastBatchingAction: 0,
        lastLayout: undefined,
        // Required by CheckAtBottom and SetDidLayout
        loadStartTime: Date.now(),
        maintainingScrollAtEnd: undefined,
        nativeContentInset: undefined,
        nativeMarginTop: 0,
        needsOtherAxisSize: false,
        otherAxisSize: undefined,
        pendingDataComparison: undefined,
        pendingMaintainScrollAtEnd: false,
        pendingNativeMVCPAdjust: undefined,
        queuedCalculateItemsInView: undefined,
        queuedInitialLayout: false,
        refScroller: { current: null } as InternalState["refScroller"],
        reprocessCurrentScroll: () => {},
        scheduledWork: new ScheduledWork(),
        scroll: 0,
        scrollAdjustHandler: {
            commitPendingAdjust: () => {},
            getAdjust: () => 0,
            getUnsupersededPendingAdjust: () => 0,
            requestAdjust: () => {}, // Mock scroll adjust handler
            setMounted: () => {},
            supersedePendingAdjust: () => {},
        },
        scrollForNextCalculateItemsInView: undefined,
        scrollHistory: [],
        // Required by PrepareMVCP
        scrollLength: 300,
        scrollPending: 0,
        scrollTime: 0,
        sizes: new Map(),
        sizesKnown: new Map(),
        startBuffered: 0,
        startBufferedId: undefined,
        startNoBuffer: 0,
        startReachedSnapshot: undefined,
        // Sticky container setup (empty by default)
        stickyContainerPool: new Set(),
        totalSize: 1000,
        triggerCalculateItemsInView: () => {},
        viewabilityConfigCallbackPairs: undefined,
        ...overrides,
        props: {
            adaptiveRender: undefined,
            alignItemsAtEnd: false,
            alignItemsAtEndPaddingEnabled: false,
            alwaysRender: undefined,
            alwaysRenderIndicesSet: new Set<number>(),
            anchoredEndSpace: undefined,
            anchoredEndSpaceOwner: "list",
            contentInset: { ...DEFAULT_CONTENT_INSET },
            contentInsetEndAdjustment: undefined,
            data: [],
            dataKey: undefined,
            dataVersion: undefined,
            drawDistance: 100,
            estimatedItemSize: undefined,
            getFixedItemSize: undefined,
            getItemType: undefined,
            hasReliableKeyExtractor: true,
            horizontal: false,
            initialScroll: undefined,
            itemsAreEqual: undefined,
            keyExtractor: (_: any, index: number) => `item_${index}`,
            maintainScrollAtEnd: undefined,
            maintainScrollAtEndThreshold: 0.1,
            maintainVisibleContentPosition: normalizeMaintainVisibleContentPosition(undefined),
            numColumns: 1,
            onEndReached: undefined,
            onEndReachedThreshold: 0.1,
            onFirstVisibleItemChanged: undefined,
            onItemSizeChanged: undefined,
            onLoad: undefined,
            onScroll: undefined,
            onStartReached: undefined,
            onStartReachedThreshold: 0.1,
            overrideItemLayout: undefined,
            recycleItems: false,
            renderItem: undefined,
            rtl: undefined,
            snapToIndices: undefined,
            stickyHeaderIndicesArr: [],
            // Provide empty sticky indices for tests by default
            stickyHeaderIndicesSet: new Set<number>(),
            stylePaddingBottom: undefined,
            stylePaddingLeft: undefined,
            stylePaddingRight: undefined,
            stylePaddingTop: 0,
            useWindowScroll: false,
            viewabilityConfig: undefined,
            ...(overrides.props ?? {}),
        },
    } as unknown as InternalState & Record<string, unknown>;

    // Tests change props directly. Mirror the adapter selection performed by LegendList on commit.
    let indexedData = overrides.indexedData;
    const empty: never[] = [];
    Object.defineProperty(state, "indexedData", {
        configurable: true,
        enumerable: true,
        get() {
            const { data, dataSource, keyExtractor } = state.props;
            indexedData = resolveIndexedData(indexedData, data ?? empty, dataSource, keyExtractor);
            return indexedData;
        },
        set(value) {
            indexedData = value;
        },
    });

    const props = state.props as InternalState["props"] & { maintainScrollAtEnd?: unknown };
    let maintainScrollAtEnd = normalizeMaintainScrollAtEnd(
        props.maintainScrollAtEnd as boolean | MaintainScrollAtEndOptions | undefined,
    );

    Object.defineProperty(props, "maintainScrollAtEnd", {
        configurable: true,
        enumerable: true,
        get: () => maintainScrollAtEnd,
        set: (value) => {
            maintainScrollAtEnd = normalizeMaintainScrollAtEnd(
                value as boolean | MaintainScrollAtEndOptions | undefined,
            );
        },
    });

    if (positions?.length) {
        setLayoutValues(state as InternalState, "positions", positions);
    }

    return state as MockState;
}
