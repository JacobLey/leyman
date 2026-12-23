import { types } from 'node:util';

/**
 * Whether an object is of a kind whose content isn't in its properties, so it is lost even when it has some, as an error
 * with a `code`.
 *
 * @param value - object
 * @returns true for a map, a set, an error, or a view of bytes
 */
const isOpaque = (value: object): boolean =>
    types.isMap(value) || types.isSet(value) || Error.isError(value) || ArrayBuffer.isView(value);

/**
 * Whether JSON has everything in the object's own properties: an array, or an object literal, also without a prototype
 * or of another realm.
 *
 * @param value - object
 * @returns false for an instance of a class
 */
const isPlain = (value: object): boolean => {
    if (Array.isArray(value)) {
        return true;
    }
    const prototype: unknown = Object.getPrototypeOf(value);
    return prototype === null || Object.getPrototypeOf(prototype) === null;
};

/**
 * What a value is, when JSON has nothing for it that would read back as the same.
 *
 * An instance of a class is written as its own properties, which is what whoever passes one means. Without any, it is
 * `{}`, whatever it holds: a promise, a blob, or an instance that keeps everything in private fields.
 *
 * @param value - value to write, after its `toJSON`
 * @param isDroppable - whether `undefined` is only left out, as a property is
 * @returns description, or `null` for a value that JSON keeps
 */
const describeLost = (value: unknown, isDroppable: boolean): string | null => {
    if (value === undefined) {
        return isDroppable ? null : 'undefined';
    }
    if (typeof value === 'number') {
        return Number.isFinite(value) ? null : String(value);
    }
    if (typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') {
        return `a ${typeof value}`;
    }
    if (typeof value !== 'object' || value === null || isPlain(value)) {
        return null;
    }
    if (types.isBoxedPrimitive(value)) {
        return describeLost(value.valueOf(), isDroppable);
    }
    return isOpaque(value) || Object.keys(value).length === 0
        ? `an instance of ${value.constructor.name || 'a class'}`
        : null;
};

/**
 * An object as JSON indented by 2 spaces, refusing content that `JSON.stringify` drops or replaces without a word.
 *
 * `toJSON` applies first, and a property that is `undefined` is left out, as JSON has no other way to write one. So is
 * one whose key is a symbol, which is how libraries keep notes on an object that aren't part of it.
 *
 * @param content - object to write
 * @param filePath - file it is for, to name in the error
 * @returns indented text, without a trailing newline
 * @throws {TypeError} naming the first value that would be lost
 */
export const stringifyJson = (content: object, filePath: string): string => {
    // Where each object was last found. It is written depth first, so the last place is the one being written
    const places = new Map<unknown, { readonly holder: unknown; readonly key: string }>();

    const pathTo = (holder: unknown, key: string): string => {
        const place = places.get(holder);
        if (!place) {
            return 'content';
        }
        const path = pathTo(place.holder, place.key);
        if (Array.isArray(holder)) {
            return `${path}[${key}]`;
        }
        return /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/v.test(key)
            ? `${path}.${key}`
            : `${path}[${JSON.stringify(key)}]`;
    };

    // The replacer sees each value once `toJSON` was applied, and exactly those that are written
    return JSON.stringify(
        content,
        function (this: unknown, key: string, value: unknown) {
            const lost = describeLost(value, places.has(this) && !Array.isArray(this));
            if (lost !== null) {
                throw new TypeError(
                    `JSON would lose ${pathTo(this, key)}, which is ${lost}, in the content of ${filePath}. Convert it to what the file should hold, or pass \`JSON.stringify(...)\` as the content to write it regardless`
                );
            }
            if (typeof value === 'object' && value !== null) {
                places.set(value, { holder: this, key });
            }
            return value;
        },
        2
    );
};
