declare const __DEV__: boolean;

export const hasProcessEnv = typeof process !== "undefined" && typeof process.env === "object" && !!process.env;

// Web bundlers can replace NODE_ENV without installing a runtime process object.
function readMode() {
    try {
        return process.env.NODE_ENV ?? (hasProcessEnv ? process.env.MODE : undefined);
    } catch {
        return undefined;
    }
}

const mode = readMode();
export const IS_DEV =
    typeof mode === "string" ? mode.toLowerCase() !== "production" : typeof __DEV__ !== "undefined" && __DEV__;
