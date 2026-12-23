/**
 * The equality of `const`, `enum` and `uniqueItems`, in place of Ajv's.
 *
 * Ajv compares with fast-deep-equal, which reads `constructor`, `valueOf` and `toString` from the values themselves, and
 * calls the last two. JSON may have properties by those names: for `[{ "valueOf": 1 }, { "valueOf": 1 }]` it throws a
 * `TypeError`, and it takes equal objects with an object under `constructor` as different. This reads them from the
 * prototype instead. It also compares objects without a prototype, or from another realm, by their properties, and
 * otherwise answers the same.
 *
 * Nothing here is imported from Ajv, so `juniper-validator/standalone` can load it.
 *
 * Once Ajv is fixed, `ajv.ts` stops registering it (see the marker there), but it stays: generated modules import it.
 *
 * @see https://github.com/ajv-validator/ajv/issues/2624
 *
 * @see https://github.com/epoberezkin/fast-deep-equal/blob/d807ffc5013e710deb1c63d463a03f729bcd144d/src/index.jst
 */

/**
 * Whether an object is one JSON could hold: a literal's prototype (any realm's `Object.prototype`), or none.
 *
 * @param prototype - the object's prototype
 * @returns whether it is
 */
const isPlain = (prototype: object | null): boolean =>
    prototype === null || Object.getPrototypeOf(prototype) === null;

/**
 * Whether two instances of a class that has its own `valueOf` or `toString` are equal by it, as two `Date`s of the same
 * time are.
 *
 * @param a - instance
 * @param b - another instance of the same class
 * @param prototype - their prototype
 * @returns whether they are, or `null` when the class has neither
 */
const isPrimitiveEqual = (a: object, b: object, prototype: object): boolean | null => {
    for (const method of ['valueOf', 'toString'] as const) {
        const convert = Reflect.get(prototype, method) as (this: object) => unknown;
        if (convert !== Object.prototype[method]) {
            return convert.call(a) === convert.call(b);
        }
    }
    return null;
};

/**
 * Whether two arrays have equal items.
 *
 * @param a - array
 * @param b - another array
 * @returns whether they do
 */
const areItemsEqual = (a: readonly unknown[], b: readonly unknown[]): boolean => {
    if (a.length !== b.length) {
        return false;
    }
    // Not `every`, which skips the holes of a sparse array
    for (const [index, item] of a.entries()) {
        // eslint-disable-next-line @typescript-eslint/no-use-before-define -- isDeepEqual and areItemsEqual recurse into each other
        if (!isDeepEqual(item, b[index])) {
            return false;
        }
    }
    return true;
};

/**
 * Whether two values are equal: primitives by value (`NaN` equals itself), arrays by their items, and objects by their
 * own properties in any order.
 *
 * @param a - value
 * @param b - another value
 * @returns whether they are equal
 */
export const isDeepEqual = (a: unknown, b: unknown): boolean => {
    if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) {
        return a === b || (Number.isNaN(a) && Number.isNaN(b));
    }
    if (a === b) {
        return true;
    }
    if (Array.isArray(a) || Array.isArray(b)) {
        return Array.isArray(a) && Array.isArray(b) && areItemsEqual(a, b);
    }
    const prototype = Object.getPrototypeOf(a) as object | null;
    const other = Object.getPrototypeOf(b) as object | null;
    if (!isPlain(prototype) || !isPlain(other)) {
        if (prototype !== other) {
            return false;
        }
        const isEqual = isPrimitiveEqual(a, b, prototype!);
        if (isEqual !== null) {
            return isEqual;
        }
    }
    const keys = Object.keys(a);
    return (
        keys.length === Object.keys(b).length &&
        keys.every(
            key =>
                Object.hasOwn(b, key) &&
                isDeepEqual(
                    (a as Record<string, unknown>)[key],
                    (b as Record<string, unknown>)[key]
                )
        )
    );
};
