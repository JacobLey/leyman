/**
 * Every JSON pointer into a value, including the value itself (`''`).
 *
 * @param value - JSON value
 * @param at - pointer of `value`
 * @returns the pointers, parents first
 */
export const pointers = (value: unknown, at = ''): string[] => {
    if (typeof value !== 'object' || value === null) {
        return [at];
    }
    return [
        at,
        ...Object.entries(value).flatMap(([key, child]) => pointers(child, `${at}/${key}`)),
    ];
};

/**
 * Sets (or with `undefined`, deletes) the value at a JSON pointer, creating nothing on the way.
 *
 * @param document - value to change, in place
 * @param pointer - where
 * @param value - new value, or `undefined` to delete
 * @returns the changed document, or `value` itself for the pointer `''`
 */
export const setAt = (
    document: Record<string, unknown>,
    pointer: string,
    value: unknown
): Record<string, unknown> => {
    if (pointer === '') {
        return value as Record<string, unknown>;
    }
    const parts = pointer.slice(1).split('/');
    const last = parts.pop()!;
    let parent = document;
    for (const part of parts) {
        parent = parent[part] as Record<string, unknown>;
    }
    if (value === undefined) {
        if (Array.isArray(parent)) {
            parent.splice(Number(last), 1);
        } else {
            Reflect.deleteProperty(parent, last);
        }
    } else {
        parent[last] = value;
    }
    return document;
};
