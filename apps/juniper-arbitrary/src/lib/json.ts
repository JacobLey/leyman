/**
 * Serialize a JSON value so that deep-equal values, whatever their key order, serialize the same.
 *
 * @param value - value to serialize
 * @returns canonical string
 */
export const canonicalJson = (value: unknown): string => {
    if (Array.isArray(value)) {
        return `[${value.map(item => canonicalJson(item)).join(',')}]`;
    }
    if (typeof value === 'object' && value !== null) {
        const entries = Object.entries(value)
            .toSorted(([a], [b]) => (a < b ? -1 : 1))
            .map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`);
        return `{${entries.join(',')}}`;
    }
    return JSON.stringify(value);
};

/**
 * Whether two JSON values are equal, whatever the order of their keys.
 *
 * Reads nothing but own properties, so a property may have any name. Quicker than comparing
 * {@link canonicalJson}, as most values differ early.
 *
 * @param a - JSON value
 * @param b - another JSON value
 * @returns whether they are equal
 */
export const isJsonEqual = (a: unknown, b: unknown): boolean => {
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
        return a === b;
    }
    const entries = Object.entries(a);
    return (
        Array.isArray(a) === Array.isArray(b) &&
        entries.length === Object.keys(b).length &&
        entries.every(
            ([key, child]) =>
                Object.hasOwn(b, key) && isJsonEqual(child, (b as Record<string, unknown>)[key])
        )
    );
};
