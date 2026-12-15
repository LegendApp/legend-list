import { getIndexedData } from "@/core/IndexedData";
import { Platform } from "@/platform/Platform";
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
    const { getItemType } = state.props;
    const hasItemTypes = !!getItemType;
    const shouldAvoidAssignedContainerReuse = state.props.recycleItems && !!state.props.hasItemLayoutAnimationInternal;
    // Recycling a focused web row would move focus onto another item and force the DOM sort
    // to carry every other row past it, so keep that row mounted while its item exists.
    const focusedContainerIndex = Platform.OS === "web" ? getFocusedContainerIndex(ctx) : undefined;

    const data = getIndexedData(state);
    const allocations = new Array<ContainerAllocation>(numNeeded);
    const normalRequests: ContainerAllocation[] = [];
    const stickyRequests: ContainerAllocation[] = [];
    for (let order = 0; order < numNeeded; order++) {
        const itemIndex = needNewContainers[order];
        const itemData = data.getItem(itemIndex);
        const itemType = itemData !== undefined ? getItemType?.(itemData, itemIndex) : undefined;
        const request = {
            containerIndex: -1,
            itemData,
            itemIndex,
            itemType: hasItemTypes ? (itemType !== undefined ? String(itemType) : "") : undefined,
        };
        allocations[order] = request;
        (state.props.stickyHeaderIndicesSet.has(itemIndex) ? stickyRequests : normalRequests).push(request);
    }
    const normalCandidates: AvailableContainer[] = [];
    const stickyCandidates: AvailableContainer[] = [];

    // Pending-removal containers sort first; with recycling enabled, warm normal
    // containers precede empty slots (distance 0) to avoid mounting new row trees. Assigned containers are eligible
    // only outside the buffered range and are ranked farthest-first to avoid stealing
    // a container that may soon re-enter the viewport. Assigned reuse is disabled while
    // recycled layout animations may still need the outgoing view. Sticky containers
    // never leave their dedicated pool, and active or protected containers are excluded.
    for (let containerIndex = 0; containerIndex < numContainers; containerIndex++) {
        const key = peek$(ctx, `containerItemKey${containerIndex}`);
        const isPendingRemoval = !!pendingRemoval?.has(containerIndex);
        const isProtected =
            (key !== undefined && protectedKeys?.has(key) && state.indexByKey.has(key)) ||
            (containerIndex === focusedContainerIndex &&
                !isPendingRemoval &&
                key !== undefined &&
                state.indexByKey.has(key));

        if (isProtected) {
            continue;
        }

        if (stickyContainerPool.has(containerIndex)) {
            if (key === undefined || isPendingRemoval) {
                stickyCandidates.push({ containerIndex, distance: Number.POSITIVE_INFINITY });
            }
        } else if (key === undefined || isPendingRemoval) {
            normalCandidates.push({
                containerIndex,
                distance: isPendingRemoval || !state.props.recycleItems ? Number.POSITIVE_INFINITY : 0,
            });
        } else if (!shouldAvoidAssignedContainerReuse) {
            const index = state.indexByKey.get(key);
            if (index !== undefined && (index < startBuffered || index > endBuffered) && !pinned?.has(index)) {
                const distance = index < startBuffered ? startBuffered - index : index - endBuffered;
                normalCandidates.push({ containerIndex, distance });
            }
        }
    }

    normalCandidates.sort(comparatorByDistance);
    let nextNewContainerIndex = numContainers;

    const assignFromPool = (
        pendingRequests: ContainerAllocation[],
        candidates: AvailableContainer[],
        allowCrossType: boolean,
    ) => {
        if (!pendingRequests.length || !candidates.length) return;
        let first = 0;
        const assignMatching = (
            matches?: (containerType: string | undefined, requestType: string | undefined) => boolean,
        ) => {
            for (const request of pendingRequests) {
                if (first === candidates.length) break;
                if (request.containerIndex >= 0) continue;
                for (let i = first; i < candidates.length; i++) {
                    const { containerIndex } = candidates[i];
                    if (
                        containerIndex < 0 ||
                        (matches && !matches(containerSlots[containerIndex]?.item?.itemType, request.itemType))
                    )
                        continue;
                    request.containerIndex = containerIndex;
                    pendingRemoval?.delete(containerIndex);
                    // Keep distance order without shifting the remaining pool for every match.
                    candidates[i].containerIndex = -1;
                    while (first < candidates.length && candidates[first].containerIndex < 0) first++;
                    break;
                }
            }
        };
        // Run each matching class across the whole batch before moving to the next.
        // Otherwise an early request could retype the exact container needed by a
        // later request. Sticky pools skip the cross-type pass so a mismatched sticky
        // request grows a new type-owned slot instead of retyping an existing one.
        if (hasItemTypes) {
            assignMatching((containerType, requestType) => requestType !== undefined && containerType === requestType);
        }
        assignMatching((containerType) => containerType === undefined);
        if (allowCrossType) {
            assignMatching();
        }
    };

    assignFromPool(normalRequests, normalCandidates, true);
    assignFromPool(stickyRequests, stickyCandidates, false);

    // Grow only after reserving all compatible slots, in the original request order.
    for (const request of allocations) {
        if (request.containerIndex >= 0) continue;
        request.containerIndex = nextNewContainerIndex++;
        if (state.props.stickyHeaderIndicesSet.has(request.itemIndex)) {
            stickyContainerPool.add(request.containerIndex);
        }
    }

    // Pair selected slots with rows in React child order, without crossing types
    // or pools. The original allocations array retains the caller's order.
    if (normalRequests.length > 1 || stickyRequests.length > 1) {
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
        const reorderPool = (pool: ContainerAllocation[]) => {
            if (pool.length < 2) return;
            if (!hasItemTypes) return reorder(pool);
            const groups = new Map<string | undefined, ContainerAllocation[]>();
            for (const request of pool) {
                const group = groups.get(request.itemType);
                if (group) group.push(request);
                else groups.set(request.itemType, [request]);
            }
            for (const group of groups.values()) reorder(group);
        };
        reorderPool(normalRequests);
        reorderPool(stickyRequests);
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
