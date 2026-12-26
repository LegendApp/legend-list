export function getInitialContainerPoolSize(
    dataLength: number,
    numContainers: number,
    fullWindowCount: number,
    stickyIndices: readonly number[] = [],
) {
    // Leave room for partial rows and estimate error without mounting extra item content.
    const windowCount = Math.ceil(fullWindowCount * 1.2);
    // Sticky headers never reuse a normal row's slot, so they need slots of their own.
    const stickyCount = getMaxMountedStickyCount(dataLength, windowCount, stickyIndices);
    return Math.max(numContainers, Math.min(dataLength, windowCount + stickyCount));
}

// The most headers one window can hold, plus the active header pinned from above it.
function getMaxMountedStickyCount(dataLength: number, windowCount: number, stickyIndices: readonly number[]) {
    const indices = [...new Set(stickyIndices)]
        .filter((index) => index >= 0 && index < dataLength)
        .sort((a, b) => a - b);
    let first = 0;
    let inWindow = 0;
    for (let last = 0; last < indices.length; last++) {
        while (indices[last] - indices[first] >= windowCount) first++;
        inWindow = Math.max(inWindow, last - first + 1);
    }
    return Math.min(indices.length, inWindow + 1);
}

export function getExpandedContainerPoolSize(dataLength: number, numContainers: number) {
    if (dataLength <= 0 || numContainers <= 0) {
        return 0;
    }

    return Math.min(Math.max(dataLength, numContainers), Math.max(numContainers, Math.ceil(numContainers * 1.5)));
}
