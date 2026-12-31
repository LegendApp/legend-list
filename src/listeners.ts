export type LegendListListenerType = keyof ListenerTypeValueMap;

export type ListenerTypeValueMap = {
    activeStickyIndex: number;
    anchoredEndSpaceSize: number;
    footerSize: number;
    headerSize: number;
    isFollowingEnd: boolean;
    isAtEnd: boolean;
    isAtStart: boolean;
    isNearEnd: boolean;
    isNearStart: boolean;
    isWithinMaintainScrollAtEndThreshold: boolean;
    lastItemKeys: string[];
    lastPositionUpdate: number;
    numContainers: number;
    numContainersPooled: number;
    otherAxisSize: number;
    readyToRender: boolean;
    snapToOffsets: number[];
    totalSize: number;
    adaptiveRender: "normal" | "light";
};
