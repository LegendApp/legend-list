import { devChecks } from "@/components/useDevChecks";
import { type ContainerAllocation, createContainerAllocation, type PreparedItems } from "@/core/containerItemMetadata";
import { Platform } from "@/platform/Platform";
import * as slotSignal from "@/state/slotSignals";
import { peek$, type StateContext } from "@/state/state";
import { isSparePoolPending } from "@/utils/getEffectiveDrawDistance";

// A group is a list of compatible requests and the physical slots reserved for
// them. Keep the input order for publication, but pair rows in React child order.
function pool() {
    return {
        cursor: 0,
        free: [] as number[],
        groups: new Map<string | undefined, { rows: ContainerAllocation[]; slots: number[] }>(),
    };
}

export function findAvailableContainers(
    ctx: StateContext,
    needNewContainers: number[],
    startBuffered: number,
    endBuffered: number,
    pendingRemoval?: Set<number>,
    protectedKeys?: Set<string>,
    reverseItemOrder = false,
    pinned?: Set<number>,
    prepared?: PreparedItems,
): ContainerAllocation[] {
    if (!needNewContainers.length) return [];
    const { state } = ctx;
    const { containerSlots, stickyContainerPool, indexByKey, props } = state;
    const { stickyHeaderIndicesSet, recycleItems } = props;
    const normal = pool();
    const sticky = stickyHeaderIndicesSet.size ? pool() : undefined;
    const owner = (i: number) => (sticky && stickyHeaderIndicesSet.has(i) ? sticky : normal);
    const allocations = needNewContainers.map((index) => {
        const row = prepared?.get(index) ?? createContainerAllocation(state, index);
        if (row.itemType !== undefined) row.itemType = String(row.itemType);
        const { groups } = owner(index);
        const group = groups.get(row.itemType);
        if (group) group.rows.push(row);
        else groups.set(row.itemType, { rows: [row], slots: [] });
        return row;
    });

    const numContainers = peek$(ctx, "numContainers");
    const focused = Platform.isWeb ? getFocusedContainerIndex(ctx) : undefined;
    const candidates: { slot: number; distance: number }[] = [];
    const fallback: number[] = [];
    const reserve = (target: typeof normal, slot: number) => {
        const type = containerSlots[slot]?.item?.itemType;
        if (type === undefined) target.free.push(slot);
        else {
            const group = target.groups.get(type);
            if (group && group.slots.length < group.rows.length) group.slots.push(slot);
            else if (target === normal) fallback.push(slot);
        }
    };
    for (let slot = 0; slot < numContainers; slot++) {
        const key = peek$(ctx, slotSignal.key(slot));
        const removed = pendingRemoval?.has(slot);
        const index = key === undefined ? undefined : indexByKey.get(key);
        if (index !== undefined && (protectedKeys?.has(key!) || (slot === focused && !removed))) continue;
        const free = removed || key === undefined;
        if (stickyContainerPool.has(slot)) {
            if (free && sticky) reserve(sticky, slot);
        } else if (free) {
            candidates.push({ distance: removed || !recycleItems ? Infinity : 0, slot });
        } else if (
            index !== undefined &&
            (!recycleItems || !props.hasItemLayoutAnimationInternal) &&
            !pinned?.has(index)
        ) {
            const distance = Math.max(startBuffered - index, index - endBuffered);
            if (distance > 0) candidates.push({ distance, slot });
        }
    }
    // Exact types claim their warmest eligible slots before any cross-type reuse.
    if (normal.groups.size) {
        candidates.sort((a, b) => b.distance - a.distance);
        for (const { slot } of candidates) reserve(normal, slot);
    }

    let next = numContainers;
    let spare = 0;
    for (const row of allocations) {
        const target = owner(row.itemIndex);
        const group = target.groups.get(row.itemType)!;
        // The first N requests already own the N exact matches. Assign any
        // remaining slots in request order, including interleaved item types.
        if (group.rows[group.slots.length] !== row) continue;
        let slot = target.free[target.cursor++] ?? (target === normal ? fallback[spare++] : undefined);
        if (slot === undefined) {
            slot = next++;
            if (target === sticky) stickyContainerPool.add(slot);
        }
        group.slots.push(slot);
    }

    const buffered = (i: number) => i >= startBuffered && i <= endBuffered;
    const compare = (a: ContainerAllocation, b: ContainerAllocation) =>
        Number(buffered(b.itemIndex)) - Number(buffered(a.itemIndex)) ||
        (reverseItemOrder ? b.itemIndex - a.itemIndex : a.itemIndex - b.itemIndex);
    const pair = (target: typeof normal) => {
        for (const { rows, slots } of target.groups.values()) {
            if (rows.length > 1) {
                slots.sort((a, b) => a - b);
                rows.sort(compare);
            }
            for (let i = 0; i < rows.length; i++) {
                rows[i].containerIndex = slots[i];
                pendingRemoval?.delete(slots[i]);
            }
        }
    };
    pair(normal);
    if (sticky) pair(sticky);
    if (devChecks && !isSparePoolPending(state)) {
        const pooled = peek$(ctx, "numContainersPooled") ?? Infinity;
        if (next > pooled) devChecks.poolExhausted(numContainers, pooled, allocations.length, next);
    }
    return allocations;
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
