import * as slotSignal from "@/state/slotSignals";
import { peek$, type StateContext } from "@/state/state";

export function sortContainerElements(ctx: StateContext) {
    let parent: HTMLDivElement | null = null;
    const indexByElement = new Map<HTMLElement, number>();
    for (const [containerId, viewRef] of ctx.viewRefs) {
        const element = viewRef.current as HTMLElement | null;
        const index = peek$(ctx, slotSignal.index(containerId));
        if (element && index !== undefined) {
            parent ??= element.parentElement as HTMLDivElement | null;
            indexByElement.set(element, index);
        }
    }
    if (parent) {
        sortDOMElements(parent, indexByElement);
    }
}

export function sortDOMElements(container: HTMLDivElement, indexByElement: Map<HTMLElement, number>) {
    const elements = Array.from(container.children) as HTMLElement[];
    if (elements.length <= 1) return elements;

    const indices = elements.map((element) => indexByElement.get(element) ?? Infinity);
    if (indices.every((value, i) => i === 0 || indices[i - 1] <= value)) return;

    const focusRoot = container.getRootNode() as Document | ShadowRoot;
    const focused = focusRoot.activeElement as HTMLElement | null;
    const anchor =
        focused && focused !== container.ownerDocument.body ? elements.findIndex((el) => el.contains(focused)) : -1;

    // Keep a longest ordered subsequence through the focused row. Moving an editor
    // can scroll its caret even when moveBefore preserves the focus itself.
    const tails: number[] = [];
    const previous: number[] = [];
    const order: number[] = [];
    for (let i = 0; i < elements.length; i++) {
        order.push(i);
        const index = indices[i];
        if (anchor >= 0 && (i < anchor ? index > indices[anchor] : index < indices[anchor])) continue;
        let low = 0,
            high = tails.length;
        while (low < high) {
            const mid = (low + high) >>> 1;
            // Equal indices and unassigned slots retain their original order.
            if (indices[tails[mid]] <= index) low = mid + 1;
            else high = mid;
        }
        previous[i] = tails[low - 1];
        tails[low] = i;
    }

    // Walking backwards gives each move its final sibling without searching ahead.
    order.sort((a, b) => indices[a] - indices[b]);
    let stable = tails[tails.length - 1];
    let next: HTMLElement | null = null;
    for (let i = order.length - 1; i >= 0; i--) {
        const slot = order[i];
        const element = elements[slot];
        if (slot === stable) stable = previous[slot];
        else if (container.isConnected && "moveBefore" in container && typeof container.moveBefore === "function") {
            container.moveBefore(element, next);
        } else container.insertBefore(element, next);
        next = element;
    }
    if (focused && focused !== focusRoot.activeElement && focused.isConnected) {
        focused.focus({ preventScroll: true });
    }
}
