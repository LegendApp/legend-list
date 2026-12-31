import type * as React from "react";

export interface ContentInsetForScrollOptions {
    /**
     * Move an initial scroll-at-end with this inset while the list is still opening. The inset's owner
     * moves the content itself, but it may start from an offset the list has since left. Only for an
     * owner that moves the content once per inset change.
     */
    keepInitialScrollAtEnd?: boolean;
}

export type TypedForwardRef = <T, P>(
    render: (props: P, ref: React.Ref<T>) => React.ReactElement | null,
) => (props: P & React.RefAttributes<T>) => React.ReactElement | null;

export type TypedMemo = <T extends React.ComponentType<any>>(
    Component: T,
    propsAreEqual?: (
        prevProps: Readonly<React.ComponentProps<T>>,
        nextProps: Readonly<React.ComponentProps<T>>,
    ) => boolean,
) => T & { displayName?: string };
