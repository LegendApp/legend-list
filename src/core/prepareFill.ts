import { calculateItemsInView, type PreparedRange } from "@/core/calculateItemsInView";
import { allocateInitialContainerPool } from "@/core/doInitialAllocateContainers";
import { resolveInitialScrollOffset } from "@/core/initialScroll";
import { ScheduledWork } from "@/core/ScheduledWork";
import { updateItemPositions } from "@/core/updateItemPositions";
import { type ListenerType, notifyPosition$, peek$, type StateContext, type useListState } from "@/state/state";
import type { InternalState } from "@/types.internal";

export function createPreparedFill(committed: ReturnType<typeof useListState>) {
    const ctx = committed.context.live;
    let base = { ...ctx.state };
    const baseValues = new Map(ctx.values);
    const state: InternalState = {
        ...base,
        columnSpans: [],
        columns: [],
        containerItemGenerations: base.containerItemGenerations.slice(),
        containerItemKeys: new Map(base.containerItemKeys),
        containerItemMetadata: new Map(),
        fixedItemSizeKeys: new Set(base.fixedItemSizeKeys),
        idCache: [],
        indexByKey: new Map(),
        positions: [],
        sizes: new Map(base.sizes),
        sizesKnown: new Map(base.sizesKnown),
        stickyContainerPool: new Set(base.stickyContainerPool),
        userScrollAnchorReset: base.userScrollAnchorReset
            ? { ...base.userScrollAnchorReset, keys: new Set(base.userScrollAnchorReset.keys) }
            : undefined,
    };
    const draft: StateContext = {
        ...ctx,
        listeners: new Map(),
        pendingContainerIds: undefined,
        positionListeners: new Map(),
        state,
        values: new Map(baseValues),
    };
    const context = { live: ctx, render: draft };
    let pendingSignals: ListenerType[] | undefined;
    let finishPending = true;
    let allocationOnly: Partial<InternalState>;
    let range: PreparedRange | undefined;

    return {
        allocate(initialScroll: InternalState["initialScroll"]) {
            // The stock range uses the incoming target, while the live session is still
            // owned by the committed list. No scroll or lifecycle work runs in this pass.
            allocationOnly = {
                didContainersLayout: false,
                didFinishInitialScroll: !initialScroll,
                initialScroll,
                initialScrollSession: initialScroll && {
                    kind: initialScroll.contentOffset === undefined ? "bootstrap" : "offset",
                    previousDataLength: 0,
                },
                scheduledWork: new ScheduledWork(),
                scrollingTo: undefined,
                scrollTargetPinnedRange: undefined,
                timeoutSetPaddingTop: undefined,
            };
            Object.assign(state, allocationOnly);
            updateItemPositions(draft, true);
            const preparedScroll = initialScroll ? resolveInitialScrollOffset(draft, initialScroll) : state.scroll;
            allocateInitialContainerPool(draft);
            range = calculateItemsInView(draft, { dataChanged: true, preparedScroll, reusePositions: true });
        },
        context,
        finish(callback: () => void) {
            if (!finishPending) return;
            finishPending = false;
            callback();
        },
        notify() {
            const changedSignals = pendingSignals;
            if (!changedSignals) return;
            pendingSignals = undefined;
            for (const key of changedSignals) {
                const value = ctx.values.get(key);
                ctx.listeners.get(key)?.forEach((listener) => listener(value));
            }
            for (const key of ctx.positionListeners.keys()) {
                const index = ctx.state.indexByKey.get(key);
                if (index !== undefined) notifyPosition$(ctx, key, ctx.state.positions[index]);
            }
        },
        publish() {
            // Transfer allocation outputs without replacing the owner or stale runtime fields.
            ctx.columnWrapperStyle = draft.columnWrapperStyle;
            const liveState: Partial<Record<keyof InternalState, unknown>> = ctx.state;
            for (const field of Object.keys(state) as (keyof InternalState)[]) {
                if (!(field in allocationOnly) && state[field] !== base[field]) {
                    liveState[field] = state[field];
                }
            }
            const changedSignals: ListenerType[] = [];
            pendingSignals = changedSignals;
            for (const [key, value] of draft.values) {
                if (baseValues.get(key) !== value) {
                    if (key === "activeStickyIndex") {
                        ctx.state.stickyIndexBeforePreparedFill ??= peek$(ctx, key);
                    }
                    ctx.values.set(key, key === "containerLayoutEpoch" ? peek$(ctx, key) + 1 : value);
                    changedSignals.push(key);
                }
            }
            if (draft.pendingContainerIds && ctx.pendingContainerIds !== null) {
                ctx.pendingContainerIds ??= new Set();
                for (const id of draft.pendingContainerIds) ctx.pendingContainerIds.add(id);
            }
            // Keep the provider value stable after publication and release the render snapshot.
            context.render = ctx;
            committed.context = context;
            base = ctx.state;
            baseValues.clear();
        },
        takeRange() {
            const preparedRange = range;
            range = undefined;
            return preparedRange;
        },
    };
}
