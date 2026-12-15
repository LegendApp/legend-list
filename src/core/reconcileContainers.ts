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

function releaseInactiveContainers(
    ctx: StateContext,
    range: ContainerRange,
    remove: (slot: number) => void,
    deferred: DeferredListeners,
) {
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
        if (arrayIdx === -1) {
            state.stickyContainerPool.delete(containerIndex);
            // Pinned rows join the pool without becoming sticky; releasing them must not re-render them.
            if (peek$(ctx, `containerSticky${containerIndex}`)) {
                set$(ctx, `containerSticky${containerIndex}`, false, deferred);
            }
            continue;
        }

        // Keep current and adjacent sticky items, recycle distant ones
        const isRecentSticky = arrayIdx >= currentStickyIdx - 1 && arrayIdx <= currentStickyIdx + 1;
        if (
            isRecentSticky ||
            (state.startBuffered !== null && itemIndex >= state.startBuffered && itemIndex <= state.endBuffered)
        )
            continue;

        // The last header is either active or has yet to reach the viewport.
        const nextPos = getLayoutOffsetForStore(layout, stickyArray[arrayIdx + 1]);
        if (nextPos !== undefined && scroll > nextPos + drawDistance * 2) remove(containerIndex);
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
    if (didDataChange) {
        for (let i = 0; i < numContainers; i++) {
            const itemKey = peek$(ctx, `containerItemKey${i}`);
            if (!keyExtractor || (itemKey !== undefined && !indexByKey.has(itemKey))) {
                remove(i);
            }
        }
    }

    const deferred: DeferredListeners = new Map();
    const syncSticky = (slot: number, index: number) => {
        const sticky = stickyHeaderIndicesSet.has(index);
        const signal = `containerSticky${slot}` as const;
        if (sticky || peek$(ctx, signal)) set$(ctx, signal, sticky, deferred);
        // The pool also protects non-sticky rows pinned by the list or caller.
        if (sticky || pinned.has(index)) state.stickyContainerPool.add(slot);
        else state.stickyContainerPool.delete(slot);
    };
    // An already mounted row can become a header without a new allocation.
    if ((stickyHeadersChanged || (didDataChange && stickyHeaderIndicesSet.size > 0)) && containerItemKeys.size) {
        for (const [key, slot] of containerItemKeys) {
            const index = indexByKey.get(key);
            if (index !== undefined) syncSticky(slot, index);
        }
        if (IsNative) set$(ctx, "stickySettle", (peek$(ctx, "stickySettle") ?? 0) + 1, deferred);
    }
    // Release expired pins before picking slots, so a moving window can
    // reuse them in this pass. The source and destination stay disjoint.
    if (state.stickyContainerPool.size) {
        releaseInactiveContainers(ctx, range, remove, deferred);
    }

    if (startBuffered !== null || pinned.size) {
        const allocationStart = startBuffered ?? 0;
        const allocationEnd = endBuffered ?? -1;
        const needNewContainers: number[] = [];
        for (let i = allocationStart; i <= allocationEnd; i++) {
            const id = idCache[i] ?? getId(state, i);
            if (!containerItemKeys.has(id)) needNewContainers.push(i);
        }
        for (const index of pinned) {
            if (index < 0 || index >= dataLength) continue;
            const id = idCache[index] ?? getId(state, index);
            const slot = containerItemKeys.get(id);
            if (slot !== undefined) state.stickyContainerPool.add(slot);
            else if (id !== undefined && (index < allocationStart || index > allocationEnd))
                needNewContainers.push(index);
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

                syncSticky(containerIndex, i);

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
        !range.forceFullItemPositions &&
        !pendingRemoval &&
        !state.stickyContainerPool.size;
    if (runtime) runtime.containerVersion = runtime.store.offsetVersion;
    state.containerSyncAdjust = canReuse ? scrollAdjustPending : undefined;

    const syncSlot = (i: number) => {
        const assigned = changedContainerIds?.has(i);
        const itemKey = peek$(ctx, `containerItemKey${i}`);

        if (pendingRemoval?.has(i)) {
            if (itemKey !== undefined) {
                containerItemKeys.delete(itemKey);
                markChanged(i);
            }

            getContainerSlot(state, i).item = undefined;

            if (state.stickyContainerPool.delete(i)) {
                set$(ctx, `containerSticky${i}`, false, deferred);
            }

            set$(ctx, `containerItemKey${i}`, undefined, deferred);
            set$(ctx, `containerItemIndex${i}`, undefined, deferred);
            set$(ctx, `containerItemData${i}`, undefined, deferred);
            set$(ctx, `containerPosition${i}`, POSITION_OUT_OF_VIEW, deferred);
            set$(ctx, `containerColumn${i}`, -1, deferred);
            set$(ctx, `containerSpan${i}`, 1, deferred);
        } else {
            const itemIndex = indexByKey.get(itemKey);
            if (itemIndex !== undefined) {
                didChangeIndex ||= peek$(ctx, `containerItemIndex${i}`) !== itemIndex;
                didChangePositions =
                    syncMountedContainer(ctx, i, itemIndex, {
                        assigned,
                        deferred,
                        layout,
                        scrollAdjustPending,
                    }).didChangePosition || didChangePositions;
            }
        }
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
