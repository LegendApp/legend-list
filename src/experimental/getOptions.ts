// Several public props take either a boolean or a configuration object.
export function getOptions<T>(value: T) {
    return typeof value === "object" ? value : undefined;
}
