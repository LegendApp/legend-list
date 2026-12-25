// Bundlers inline this and drop the branches for the other host.
// They only inline a constant from a module without imports.
export const isNative = false as boolean;
export const isWeb = true as boolean;
