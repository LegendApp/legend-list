export function getInitialContainerPoolSize(dataLength: number, numContainers: number, fullWindowCount: number) {
    // Leave room for partial rows and estimate error without mounting extra item content.
    return Math.max(numContainers, Math.min(dataLength, Math.ceil(fullWindowCount * 1.2)));
}

export function getExpandedContainerPoolSize(dataLength: number, numContainers: number) {
    if (dataLength <= 0 || numContainers <= 0) {
        return 0;
    }

    return Math.min(Math.max(dataLength, numContainers), Math.max(numContainers, Math.ceil(numContainers * 1.5)));
}
