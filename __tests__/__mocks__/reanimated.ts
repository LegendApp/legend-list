import type { ComponentType } from "react";

import { mock } from "bun:test";

const createSharedValue = <T>(initial: T) => {
    let current = initial;
    const listeners = new Map<number, (value: T) => void>();
    const write = (next: T) => {
        current = next;
        for (const listener of listeners.values()) listener(next);
    };
    return {
        addListener: (id: number, listener: (value: T) => void) => {
            listeners.set(id, listener);
        },
        get: () => current,
        modify: (modifier?: (value: T) => T) => {
            if (modifier) write(modifier(current));
        },
        removeListener: (id: number) => {
            listeners.delete(id);
        },
        set: (next: T | ((value: T) => T)) => {
            write(typeof next === "function" ? (next as (value: T) => T)(current) : next);
        },
        get value() {
            return current;
        },
        set value(next: T) {
            write(next);
        },
    };
};

const defaults = {
    cancelAnimation: () => {},
    createAnimatedComponent: <T extends ComponentType<any>>(component: T): T => component,
    executeOnUIRuntimeSync: (callback: (...args: any[]) => any) => callback,
    interpolate: (value: number) => value,
    isWorkletFunction: () => false,
    makeMutable: createSharedValue,
    runOnJS: (callback: (...args: any[]) => any) => callback,
    runOnUI: (callback: (...args: any[]) => any) => callback,
    ScrollView: () => null,
    scrollTo: () => {},
    useAnimatedProps: (updater: () => unknown) => updater,
    useAnimatedReaction: () => {},
    useAnimatedRef: () => ({ current: null }),
    useAnimatedScrollHandler: (handler: any) => handler,
    useAnimatedStyle: (updater: () => unknown) => updater(),
    useComposedEventHandler: (handlers: any[]) => handlers[0],
    useDerivedValue: (updater: () => unknown) => ({
        get value() {
            return updater();
        },
    }),
    useHandler: () => ({}),
    useScrollViewOffset: () => createSharedValue(0),
    useSharedValue: createSharedValue,
    View: () => null,
};

export function registerReanimatedModuleMock(overrides: Record<string, unknown> = {}) {
    // Keep all exports used by our integrations present from the first import.
    // Bun cannot reliably add named exports after a partial mock has been loaded.
    const shared = { ...defaults, ...overrides };
    const module = { __esModule: true, ...shared, default: shared };
    mock.module("react-native-reanimated", () => module);
    mock.module("react-native-reanimated/lib/module/index.js", () => module);
}
