import { POSITION_OUT_OF_VIEW } from "@/constants";
import { IsNative, IsNewArchitecture } from "@/constants-platform";
import {
    createContainerItemMetadata,
    getContainerSlot,
    resolveContainerItemMetadata,
} from "@/core/containerItemMetadata";
import { getLayoutOffsetForStore } from "@/core/layoutAccessors";
import { scheduleContainerLayout } from "@/core/scheduleContainerLayout";
import { getStickyHeaderPosition } from "@/core/stickyHeaders";
import { syncMountedContainer } from "@/core/syncMountedContainer";
import { Platform } from "@/platform/Platform";
import { type DeferredListeners, peek$, type StateContext, set$ } from "@/state/state";
import { getExpandedContainerPoolSize } from "@/utils/containerPool";
import { findAvailableContainers } from "@/utils/findAvailableContainers";
import { isSparePoolPending } from "@/utils/getEffectiveDrawDistance";
import { getId } from "@/utils/getId";
import { isHorizontalRTL } from "@/utils/rtl";

interface ContainerRange {
    currentStickyIdx: number;
    dataLength: number;
    didDataChange: boolean;
    drawDistance: number;
    forceFullItemPositions?: boolean;
    pinned: Set<number>;
    prevNumContainers: number;
    protectedContainerKeys?: Set<string>;
    reverse: boolean;
    scroll: number;
    scrollAdjustPending: number;
    stickyHeadersChanged: boolean;
}

function releaseDistantHeaders(ctx: StateContext, range: ContainerRange, remove: (slot: number) => void) {
    const { currentStickyIdx, drawDistance, pinned, protectedContainerKeys, scroll } = range;
    const { state } = ctx;
    const layout = state.layoutStoreRuntime?.store;
    const stickyArray = state.props.stickyHeaderIndicesArr;
    for (const containerIndex of state.stickyContainerPool) {
        const itemKey = peek$(ctx, `containerItemKey${containerIndex}`);
        if (itemKey === undefined || protectedContainerKeys?.has(itemKey)) continue;
        const itemIndex = state.indexByKey.get(itemKey);
        if (itemIndex === undefined || pinned.has(itemIndex)) continue;

        const arrayIdx = getStickyHeaderPosition(state, itemIndex);
        if (Math.abs(arrayIdx - currentStickyIdx) <= 1) continue;
        if (state.startBuffered !== null && itemIndex >= state.startBuffered && itemIndex <= state.endBuffered)
            continue;

        // A header covers its section up to the next header. Keep the same margin in both directions.
        const ahead = arrayIdx > currentStickyIdx;
        const edge = getLayoutOffsetForStore(layout, ahead ? itemIndex : stickyArray[arrayIdx + 1]);
        if (edge === undefined) continue;
        const distance = ahead ? edge - scroll - state.scrollLength : scroll - edge;
        if (distance > drawDistance * 2) remove(containerIndex);
    }
}

// Only a full range calculation changes slot ownership. Publish each slot's
// key, item, type and position together before flushing deferred listeners.
export function reconcileContainers(ctx: StateContext, range: ContainerRange) {
    const { state } = ctx;
    const {
        dataLength,
        didDataChange,
        pinned,
        prevNumContainers,
        protectedContainerKeys,
        scrollAdjustPending,
        stickyHeadersChanged,
    } = range;
    const {
        containerItemKeys,
        idCache,
        indexByKey,
        props: { keyExtractor, stickyHeaderIndicesSet },
        stickyContainerPool,
        startBuffered,
        endBuffered,
    } = state;
    const layout = state.layoutStoreRuntime?.store;
    let changedContainerIds: Set<number> | undefined;
    const markChanged = (slot: number) => {
        changedContainerIds ??= new Set();
        changedContainerIds.add(slot);
        // Reject late native measurements even if a slot returns to the same key.
        getContainerSlot(state, slot).generation++;
    };

    let numContainers = prevNumContainers;
    let pendingRemoval: Set<number> | undefined;
    const remove = (slot: number) => {
        pendingRemoval ??= new Set();
        pendingRemoval.add(slot);
    };
    const deferred: DeferredListeners = new Map();
    if (didDataChange || stickyHeadersChanged) {
        // Reclassify retained keys. A removed header can still supply the next header's slot.
        if (!stickyHeaderIndicesSet.size) stickyContainerPool.clear();
        for (let i = 0; i < numContainers; i++) {
            const key = peek$(ctx, `containerItemKey${i}`);
            if (key === undefined) continue;
            const index = indexByKey.get(key);
            if (didDataChange && (!keyExtractor || index === undefined)) remove(i);
            else if (stickyHeaderIndicesSet.size) {
                if (index !== undefined && stickyHeaderIndicesSet.has(index)) stickyContainerPool.add(i);
                else stickyContainerPool.delete(i);
            }
        }
        if (IsNative && containerItemKeys.size && (stickyHeadersChanged || stickyHeaderIndicesSet.size)) {
            set$(ctx, "stickySettle", (peek$(ctx, "stickySettle") ?? 0) + 1, deferred);
        }
    }
    if (stickyContainerPool.size) releaseDistantHeaders(ctx, range, remove);

    if (startBuffered !== null || pinned.size) {
        const allocationStart = startBuffered ?? 0;
        const allocationEnd = endBuffered ?? -1;
        const needNewContainers: number[] = [];
        for (let i = allocationStart; i <= allocationEnd; i++) {
            const id = idCache[i] ?? getId(state, i);
            if (!containerItemKeys.has(id)) needNewContainers.push(i);
        }
        for (const index of pinned) {
            if (index < 0 || index >= dataLength || (index >= allocationStart && index <= allocationEnd)) continue;
            const id = idCache[index] ?? getId(state, index);
            if (id !== undefined && !containerItemKeys.has(id)) needNewContainers.push(index);
        }

        if (needNewContainers.length > 0) {
            const availableContainerAllocations = findAvailableContainers(
                ctx,
                needNewContainers,
                allocationStart,
                allocationEnd,
                pendingRemoval,
                protectedContainerKeys,
                range.reverse,
                pinned,
            );
            for (const allocation of availableContainerAllocations) {
                const { containerIndex, itemData, itemIndex: i, itemType } = allocation;
                const id = idCache[i] ?? getId(state, i);

                const oldKey = peek$(ctx, `containerItemKey${containerIndex}`);
                // Publish coherent assignment metadata before reactive signals can render the container.
                // The allocated type also seeds fixed-size resolution without calling getItemType again.
                getContainerSlot(state, containerIndex).item = createContainerItemMetadata(
                    state,
                    i,
                    itemData,
                    itemType,
                );

                if (oldKey !== id) {
                    if (oldKey !== undefined) containerItemKeys.delete(oldKey);
                    markChanged(containerIndex);
                    // Dynamic rows can measure without painting at a recycled position.
                    if (state.props.hideItemsUntilMeasured) {
                        const isLayoutReady =
                            state.sizesKnown.has(id) ||
                            resolveContainerItemMetadata(state, containerIndex, i, itemData).fixedItemSize !==
                                undefined;
                        set$(ctx, `containerLayoutReady${containerIndex}`, isLayoutReady, deferred);
                    }
                }

                // Container subscriptions can render synchronously when the key is published.
                // Make the reverse lookup available first so getRenderedItem can resolve it.
                indexByKey.set(id, i);
                set$(ctx, `containerItemKey${containerIndex}`, id, deferred);
                set$(ctx, `containerItemIndex${containerIndex}`, i, deferred);
                set$(ctx, `containerItemData${containerIndex}`, itemData, deferred);

                containerItemKeys.set(id, containerIndex);
                state.userScrollAnchorReset?.keys.add(id);

                if (containerIndex >= numContainers) {
                    numContainers = containerIndex + 1;
                }
            }

            if (numContainers !== prevNumContainers) {
                set$(ctx, "numContainers", numContainers);
                if (numContainers > peek$(ctx, "numContainersPooled")) {
                    set$(
                        ctx,
                        "numContainersPooled",
                        isSparePoolPending(state)
                            ? numContainers
                            : getExpandedContainerPoolSize(dataLength, numContainers),
                    );
                }
            }
        }

        if (state.userScrollAnchorReset?.keys.size === 0) {
            state.userScrollAnchorReset = undefined;
        }
    }

    // Allocation consumed any slots it reused. Empty header slots stay available to later headers.
    if (pendingRemoval) {
        for (const i of pendingRemoval) {
            const itemKey = peek$(ctx, `containerItemKey${i}`);
            if (itemKey !== undefined) {
                containerItemKeys.delete(itemKey);
                markChanged(i);
            }
            getContainerSlot(state, i).item = undefined;
            set$(ctx, `containerItemKey${i}`, undefined, deferred);
            set$(ctx, `containerItemIndex${i}`, undefined, deferred);
            set$(ctx, `containerItemData${i}`, undefined, deferred);
            set$(ctx, `containerPosition${i}`, POSITION_OUT_OF_VIEW, deferred);
            set$(ctx, `containerColumn${i}`, -1, deferred);
            set$(ctx, `containerSpan${i}`, 1, deferred);
        }
    }

    let didChangePositions = false;
    let didChangeIndex = false;
    // The store advances its version when offsets or grid topology change.
    // Mirrored positions also depend on the physical width and individual item sizes.
    const runtime = state.layoutStoreRuntime;
    const canReuse = runtime && !isHorizontalRTL(state);
    const syncOnlyChanged =
        canReuse &&
        runtime.containerVersion === runtime.store.offsetVersion &&
        state.containerSyncAdjust === scrollAdjustPending &&
        !didDataChange &&
        !state.didDataChange &&
        !range.forceFullItemPositions;
    if (runtime) runtime.containerVersion = runtime.store.offsetVersion;
    state.containerSyncAdjust = canReuse ? scrollAdjustPending : undefined;

    const syncSlot = (i: number) => {
        const itemIndex = indexByKey.get(peek$(ctx, `containerItemKey${i}`));
        if (itemIndex === undefined) return;
        didChangeIndex ||= peek$(ctx, `containerItemIndex${i}`) !== itemIndex;
        didChangePositions =
            syncMountedContainer(ctx, i, itemIndex, {
                assigned: changedContainerIds?.has(i),
                deferred,
                layout,
                scrollAdjustPending,
            }).didChangePosition || didChangePositions;
    };
    if (syncOnlyChanged) {
        if (changedContainerIds) for (const id of changedContainerIds) syncSlot(id);
    } else {
        for (let i = 0; i < numContainers; i++) syncSlot(i);
    }

    for (const [listener, value] of deferred) {
        listener(value);
    }

    if (changedContainerIds && (IsNewArchitecture || Platform.OS === "web")) {
        scheduleContainerLayout(ctx, changedContainerIds);
    } else if (Platform.OS === "web" && didChangeIndex) {
        // Retained rows changed order; wake the coordinator to sort DOM order without remeasuring.
        set$(ctx, "containerLayoutEpoch", (peek$(ctx, "containerLayoutEpoch") ?? 0) + 1);
    }

    if (Platform.OS === "web" && didChangePositions) {
        set$(ctx, "lastPositionUpdate", Date.now());
    }
}
