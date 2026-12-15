declare const __DEV__: boolean;

export const hasProcessEnv = typeof process !== "undefined" && typeof process.env === "object" && !!process.env;

const mode = hasProcessEnv && (process.env.NODE_ENV ?? process.env.MODE);
export const IS_DEV =
    typeof mode === "string" ? mode.toLowerCase() !== "production" : typeof __DEV__ !== "undefined" && __DEV__;
