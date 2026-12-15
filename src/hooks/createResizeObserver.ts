import { getObservedBox, observedBoxes } from "@/core/containerLayoutBaseline";
import { batchItemSizeUpdates } from "@/core/updateItemSizes";

let globalResizeObserver: ResizeObserver | null = null;

function getGlobalResizeObserver(): ResizeObserver {
    if (!globalResizeObserver) {
        globalResizeObserver = new ResizeObserver((entries) => {
            // One delivery can contain rows from several lists. Grouping all callbacks
            // here lets updateItemSizes flush once per list instead of once per entry.
            batchItemSizeUpdates(() => {
                for (const entry of entries) {
                    const box = observedBoxes.get(entry.target);
                    if (box) for (const callback of box.callbacks) callback(entry);
                }
            });
        });
    }
    return globalResizeObserver;
}

export function createResizeObserver(
    element: Element | null,
    callback: (entry: ResizeObserverEntry) => void,
): () => void {
    if (typeof ResizeObserver === "undefined" || !element) {
        // Tests and native environments without a DOM don't expose ResizeObserver.
        return () => {};
    }

    const box = getObservedBox(element);
    if (!box.observer) {
        box.observer = getGlobalResizeObserver();
        box.observer.observe(element, { box: "border-box" });
    }
    box.callbacks.add(callback);
    return () => {
        if (box.callbacks.delete(callback) && !box.callbacks.size) {
            observedBoxes.delete(element);
            box.observer?.unobserve(element);
        }
    };
}
