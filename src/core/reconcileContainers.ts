import { POSITION_OUT_OF_VIEW } from "@/constants";
import { getContainerSlot, type PreparedItems } from "@/core/containerItemMetadata";
import { getLayoutOffsetForStore } from "@/core/layoutAccessors";
import { scheduleContainerLayout } from "@/core/scheduleContainerLayout";
import { getStickyHeaderPosition } from "@/core/stickyHeaders";
import { syncMountedContainer } from "@/core/syncMountedContainer";
import { Platform } from "@/platform/Platform";
import { Signal } from "@/state/Signal";
import * as slotSignal from "@/state/slotSignals";
import { type DeferredListeners, peek$, type StateContext, set$ } from "@/state/state";
import { getExpandedContainerPoolSize } from "@/utils/containerPool";
import { findAvailableContainers } from "@/utils/findAvailableContainers";
import { getId } from "@/utils/getId";
import { resolveFixedItemSize } from "@/utils/layoutMeasurement";
import { isHorizontalRTL } from "@/utils/rtl";

interface ContainerRange {
    canDeferBuffer: boolean;
    nativeStart?: number;
    currentStickyIdx: number;
    dataLength: number;
    didDataChange: boolean;
    drawDistance: number;
    forceFullItemPositions?: boolean;
    pinned: Set<number>;
    prepared?: PreparedItems;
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
    const layout = state.layout;
    const stickyArray = state.props.stickyHeaderIndicesArr;
    for (const containerIndex of state.stickyContainerPool) {
        const itemKey = peek$(ctx, slotSignal.key(containerIndex));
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

// Missing rows are ordered. Trim the furthest offscreen requests first,
// keeping every visible row even when the viewport alone exceeds the budget.
function prioritizeVisibleRows(ctx: StateContext, missing: number[], range: ContainerRange) {
    const { state } = ctx;
    const budget = ctx.pendingBufferFill ? 0 : 2;
    if (missing.length <= budget) return;
    let { startNoBuffer: start, endNoBuffer: end } = state;
    if (start === null || end === null) return;
    // Fabric may still show the old position while applying a size correction.
    const { nativeStart } = range;
    if (nativeStart !== undefined && nativeStart !== range.scroll) {
        const native = state.layout?.findIndexRangeAtOffsets(nativeStart, nativeStart + state.scrollLength);
        if (!native) return;
        start = Math.min(start, native.start);
        end = Math.max(end, native.end);
    }
    let first = 0;
    let last = missing.length - 1;
    while (last - first + 1 > budget) {
        const before = start - missing[first];
        const after = missing[last] - end;
        if (before <= 0 && after <= 0) break;
        if (before >= after) state.startBuffered = missing[first++] + 1;
        else state.endBuffered = missing[last--] - 1;
    }
    if (!first && last === missing.length - 1) return;
    missing.length = last + 1;
    if (first) missing.splice(0, first);
    state.scrollForNextCalculateItemsInView = undefined;
    ctx.pendingBufferFill = true;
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
    const layout = state.layout;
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
            const key = peek$(ctx, slotSignal.key(i));
            if (key === undefined) continue;
            const index = indexByKey.get(key);
            if (didDataChange && (!keyExtractor || index === undefined)) remove(i);
            else if (stickyHeaderIndicesSet.size) {
                if (index !== undefined && stickyHeaderIndicesSet.has(index)) stickyContainerPool.add(i);
                else stickyContainerPool.delete(i);
            }
        }
        if (!Platform.isWeb && containerItemKeys.size && (stickyHeadersChanged || stickyHeaderIndicesSet.size)) {
            set$(ctx, Signal.stickySettle, (peek$(ctx, Signal.stickySettle) ?? 0) + 1, deferred);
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

        if (
            !Platform.isWeb &&
            range.canDeferBuffer &&
            needNewContainers.length &&
            (state.isDragging || state.isMomentumScrolling) &&
            state.didFullDrawDistancePrewarm &&
            !didDataChange &&
            !state.scrollingTo &&
            !pinned.size &&
            !stickyHeaderIndicesSet.size &&
            state.props.numColumns === 1
        ) {
            prioritizeVisibleRows(ctx, needNewContainers, range);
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
                range.prepared,
            );
            for (const allocation of availableContainerAllocations) {
                const { containerIndex, itemData, itemIndex: i } = allocation;
                const id = idCache[i] ?? getId(state, i);

                const oldKey = peek$(ctx, slotSignal.key(containerIndex));
                getContainerSlot(state, containerIndex).item = allocation;

                if (oldKey !== id) {
                    if (oldKey !== undefined) containerItemKeys.delete(oldKey);
                    markChanged(containerIndex);
                    // Dynamic rows can measure without painting at a recycled position.
                    if (state.props.hideItemsUntilMeasured) {
                        const isLayoutReady =
                            state.sizesKnown.has(id) ||
                            resolveFixedItemSize(state, i, itemData, allocation) !== undefined;
                        set$(ctx, slotSignal.layoutReady(containerIndex), isLayoutReady, deferred);
                    }
                }

                // Container subscriptions can render synchronously when the key is published.
                // Make the reverse lookup available first so getRenderedItem can resolve it.
                indexByKey.set(id, i);
                set$(ctx, slotSignal.key(containerIndex), id, deferred);
                set$(ctx, slotSignal.index(containerIndex), i, deferred);
                set$(ctx, slotSignal.data(containerIndex), itemData, deferred);

                containerItemKeys.set(id, containerIndex);
                state.userScrollAnchorReset?.keys.add(id);

                if (containerIndex >= numContainers) {
                    numContainers = containerIndex + 1;
                }
            }

            if (numContainers !== prevNumContainers) {
                set$(ctx, "numContainers", numContainers);
                if (numContainers > peek$(ctx, "numContainersPooled")) {
                    set$(ctx, "numContainersPooled", getExpandedContainerPoolSize(dataLength, numContainers));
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
    const canReuse = layout && !isHorizontalRTL(state);
    const syncOnlyChanged =
        canReuse &&
        layout.containerVersion === layout.offsetVersion &&
        state.containerSyncAdjust === scrollAdjustPending &&
        !didDataChange &&
        !state.didDataChange &&
        !range.forceFullItemPositions;
    if (layout) layout.containerVersion = layout.offsetVersion;
    state.containerSyncAdjust = canReuse ? scrollAdjustPending : undefined;

    const syncSlot = (i: number) => {
        const key = peek$(ctx, slotSignal.key(i));
        if (key === undefined || pendingRemoval?.has(i)) return;
        const itemIndex = indexByKey.get(key);
        // A full cache clear may only rebuild a smaller buffered range.
        if (itemIndex === undefined) {
            remove(i);
            return;
        }
        didChangeIndex ||= peek$(ctx, slotSignal.index(i)) !== itemIndex;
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

    // Allocation consumed any slots it reused. Empty header slots stay available to later headers.
    if (pendingRemoval) {
        for (const i of pendingRemoval) {
            const itemKey = peek$(ctx, slotSignal.key(i));
            if (itemKey !== undefined) {
                containerItemKeys.delete(itemKey);
                markChanged(i);
            }
            getContainerSlot(state, i).item = undefined;
            set$(ctx, slotSignal.key(i), undefined, deferred);
            set$(ctx, slotSignal.index(i), undefined, deferred);
            set$(ctx, slotSignal.data(i), undefined, deferred);
            set$(ctx, slotSignal.position(i), POSITION_OUT_OF_VIEW, deferred);
            set$(ctx, slotSignal.column(i), -1, deferred);
            set$(ctx, slotSignal.span(i), 1, deferred);
        }
    }

    deferred.forEach((value, listener) => listener(value));

    if (changedContainerIds) {
        scheduleContainerLayout(ctx, changedContainerIds);
    } else if (Platform.isWeb && didChangeIndex) {
        // Retained rows changed order; wake the coordinator to sort DOM order without remeasuring.
        set$(ctx, Signal.containerLayoutEpoch, (peek$(ctx, Signal.containerLayoutEpoch) ?? 0) + 1);
    }

    if (Platform.isWeb && didChangePositions) {
        set$(ctx, "lastPositionUpdate", Date.now());
    }
}
