declare const __DEV__: boolean;

function isDevelopment() {
    if (typeof process !== "undefined" && typeof process.env === "object" && process.env) {
        const mode = process.env.NODE_ENV ?? process.env.MODE;
        // Metro can fold the literal comparison before the case-insensitive fallback.
        if (mode === "production") return false;
        if (typeof mode === "string") return mode.toLowerCase() !== "production";
    }
    return typeof __DEV__ !== "undefined" && __DEV__;
}

export const IS_DEV = isDevelopment();
