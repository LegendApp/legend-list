import { Platform } from "@/platform/Platform";
import * as slotSignal from "@/state/slotSignals";
import { peek$, type StateContext } from "@/state/state";
import { IS_DEV } from "@/utils/devEnvironment";

export interface ContainerAllocation {
    containerIndex: number;
    itemData: any;
    itemIndex: number;
    itemType?: string;
}

interface AvailableContainer {
    containerIndex: number;
    distance: number;
}

// Allocate the whole request batch together rather than greedily assigning each item.
// This lets every request claim an exact-type container before earlier requests can
// consume those containers through untyped or cross-type reuse. Normal and sticky
// pools stay separate, and only requests that cannot reuse a candidate grow the pool.
export function findAvailableContainers(
    ctx: StateContext,
    needNewContainers: number[],
    startBuffered: number,
    endBuffered: number,
    pendingRemoval?: Set<number>,
    protectedKeys?: Set<string>,
    reverseItemOrder = false,
    pinned?: Set<number>,
): ContainerAllocation[] {
    const numNeeded = needNewContainers.length;
    if (numNeeded === 0) {
        return [];
    }

    const numContainers = peek$(ctx, "numContainers");
    const state = ctx.state;
    const { containerSlots, stickyContainerPool } = state;
    const { getItemType, stickyHeaderIndicesSet, recycleItems } = state.props;
    const canReuseAssigned = !recycleItems || !state.props.hasItemLayoutAnimationInternal;
    // Recycling a focused web row would move focus onto another item and force the DOM sort
    // to carry every other row past it, so keep that row mounted while its item exists.
    const focusedContainerIndex = Platform.OS === "web" ? getFocusedContainerIndex(ctx) : undefined;

    const data = state.indexedData;
    const allocations = new Array<ContainerAllocation>(numNeeded);
    // Group requests once for both exact matches and React child order.
    const createPool = () => ({
        free: [] as number[],
        groups: new Map<string | undefined, { requests: ContainerAllocation[]; next: number }>(),
        next: 0,
    });
    const normal = createPool();
    const sticky = stickyHeaderIndicesSet.size ? createPool() : undefined;
    const fallback: number[] = [];
    const forIndex = (index: number) => (sticky && stickyHeaderIndicesSet.has(index) ? sticky : normal);
    for (let order = 0; order < numNeeded; order++) {
        const itemIndex = needNewContainers[order];
        const itemData = data.getItem(itemIndex);
        const itemType = itemData !== undefined ? getItemType?.(itemData, itemIndex) : undefined;
        const request = {
            containerIndex: -1,
            itemData,
            itemIndex,
            itemType: getItemType ? (itemType !== undefined ? String(itemType) : "") : undefined,
        };
        allocations[order] = request;
        const { groups } = forIndex(itemIndex);
        const group = groups.get(request.itemType);
        if (group) group.requests.push(request);
        else groups.set(request.itemType, { next: 0, requests: [request] });
    }
    const reserve = (pool: typeof normal, slot: number) => {
        const type = containerSlots[slot]?.item?.itemType;
        if (type === undefined) pool.free.push(slot);
        else {
            const group = pool.groups.get(type);
            if (group && group.next < group.requests.length) group.requests[group.next++].containerIndex = slot;
            else if (pool === normal) fallback.push(slot);
        }
    };

    // Pending-removal containers sort first; with recycling enabled, warm normal
    // containers precede empty slots (distance 0) to avoid mounting new row trees. Assigned containers are eligible
    // only outside the buffered range and are ranked farthest-first to avoid stealing
    // a container that may soon re-enter the viewport. Assigned reuse is disabled while
    // recycled layout animations may still need the outgoing view. Sticky containers
    // never leave their dedicated pool, and active or protected containers are excluded.
    const normalCandidates: AvailableContainer[] = [];
    for (let containerIndex = 0; containerIndex < numContainers; containerIndex++) {
        const key = peek$(ctx, slotSignal.key(containerIndex));
        const isPendingRemoval = !!pendingRemoval?.has(containerIndex);
        if (
            key !== undefined &&
            (protectedKeys?.has(key) || (containerIndex === focusedContainerIndex && !isPendingRemoval)) &&
            state.indexByKey.has(key)
        )
            continue;

        if (stickyContainerPool.has(containerIndex)) {
            if (sticky && (key === undefined || isPendingRemoval)) reserve(sticky, containerIndex);
        } else if (key === undefined || isPendingRemoval) {
            normalCandidates.push({
                containerIndex,
                distance: isPendingRemoval || !recycleItems ? Number.POSITIVE_INFINITY : 0,
            });
        } else if (canReuseAssigned) {
            const index = state.indexByKey.get(key);
            if (index !== undefined && (index < startBuffered || index > endBuffered) && !pinned?.has(index)) {
                const distance = index < startBuffered ? startBuffered - index : index - endBuffered;
                normalCandidates.push({ containerIndex, distance });
            }
        }
    }

    if (normal.groups.size) {
        normalCandidates.sort(comparatorByDistance);
        for (const { containerIndex } of normalCandidates) reserve(normal, containerIndex);
    }

    // Reserve exact types for the entire batch before allowing other reuse.
    // Sticky slots keep their type. Only ordinary slots can be reassigned across types.
    let nextNewContainerIndex = numContainers;
    let nextFallback = 0;
    for (const request of allocations) {
        if (request.containerIndex < 0) {
            const target = forIndex(request.itemIndex);
            const slot = target.free[target.next++] ?? (target === normal ? fallback[nextFallback++] : undefined);
            if (slot === undefined) {
                request.containerIndex = nextNewContainerIndex++;
                if (target === sticky) stickyContainerPool.add(request.containerIndex);
                continue;
            }
            request.containerIndex = slot;
        }
        pendingRemoval?.delete(request.containerIndex);
    }

    // Pair selected slots with rows in React child order, without crossing types
    // or pools. The original allocations array retains the caller's order.
    if (numNeeded > 1) {
        const containerIndices: number[] = [];
        const buffered = (index: number) => index >= startBuffered && index <= endBuffered;
        const compare = (a: ContainerAllocation, b: ContainerAllocation) =>
            Number(buffered(b.itemIndex)) - Number(buffered(a.itemIndex)) ||
            (reverseItemOrder ? b.itemIndex - a.itemIndex : a.itemIndex - b.itemIndex);
        const reorder = (group: ContainerAllocation[]) => {
            if (group.length < 2) return;
            let slotsSorted = true;
            let itemsSorted = true;
            for (let i = 1; i < group.length; i++) {
                if (group[i - 1].containerIndex > group[i].containerIndex) slotsSorted = false;
                if (itemsSorted && compare(group[i - 1], group[i]) > 0) itemsSorted = false;
            }
            if (slotsSorted && itemsSorted) return;
            containerIndices.length = 0;
            for (const request of group) containerIndices.push(request.containerIndex);
            if (!slotsSorted) containerIndices.sort(comparatorByIndex);
            if (!itemsSorted) group.sort(compare);
            for (let i = 0; i < group.length; i++) group[i].containerIndex = containerIndices[i];
        };
        for (const group of normal.groups.values()) reorder(group.requests);
        if (sticky) for (const group of sticky.groups.values()) reorder(group.requests);
    }

    if (IS_DEV) {
        const numContainersPooled = peek$(ctx, "numContainersPooled") ?? Number.POSITIVE_INFINITY;
        if (
            nextNewContainerIndex > numContainersPooled &&
            !needNewContainers.every((index) => state.fixedItemSizeKeys?.has(state.idCache[index]))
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
        }
    }

    return allocations;
}

function comparatorByDistance(a: AvailableContainer, b: AvailableContainer) {
    return b.distance - a.distance;
}

function comparatorByIndex(a: number, b: number) {
    return a - b;
}

function getFocusedContainerIndex(ctx: StateContext) {
    let focused: Element | null | undefined;
    for (const [containerIndex, viewRef] of ctx.viewRefs) {
        const element = viewRef.current as HTMLElement | null;
        if (element) {
            if (focused === undefined) {
                focused = (element.getRootNode() as Document | ShadowRoot).activeElement;
                if (!focused || !element.parentNode?.contains(focused)) return undefined;
            }
            if (element.contains(focused)) return containerIndex;
        }
    }
}
