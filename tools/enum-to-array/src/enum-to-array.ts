/**
 * A key as `Object.entries` reports it: numeric keys (`{ 1: 'a' }`, `Record<number, T>`) come back as strings, and
 * symbol keys are skipped.
 *
 * @template Key - a key of the input type
 */
type EntryKey<Key> = Key extends string ? Key : Key extends number ? `${Key}` : never;

/**
 * Union of the `{ key, value }` pairs `Object.entries` can return for `Enum`.
 * Literal keys (enums, `as const` objects, interfaces) give one member per key, and an index signature
 * (`Record<string, number>`) gives its key and value types.
 * `-?` keeps an optional property's absence out of the union: an absent property has no entry at all.
 *
 * @template Enum - the input type
 */
type Entry<Enum extends object> = {
    [Key in keyof Enum]-?: Key extends symbol ? never : { key: EntryKey<Key>; value: Enum[Key] };
}[keyof Enum];

/**
 * A type with no keys at all (an enum with no members) can only give `[]`.
 *
 * @template Enum - the input type
 * @template Item - what the list holds when `Enum` has keys
 */
type ListOf<Enum extends object, Item> = [keyof Enum] extends [never] ? [] : Item[];

/**
 * List key-value pairs of enum, in order that they occur.
 *
 * @example
 * enum MyEnum {
 *    FOO = 'BAR',
 *    ABC = 123,
 * }
 * console.log(enumToArray(MyEnum));
 * // [{ key: 'FOO', value: 'BAR' }, { key: 'ABC', value: 123 }]
 *
 * @param enumDict - enum variable
 * @returns list of key+value
 */
export const enumToArray = <Enum extends object>(enumDict: Enum): ListOf<Enum, Entry<Enum>> => {
    const knownValues: {
        value: unknown;
        key: string;
    }[] = [];

    const entries = enumDict as Record<string, unknown>;
    for (const [key, value] of Object.entries(entries)) {
        // Non-string members get a reverse mapping (`{ FOO: 0, 0: 'FOO' }`),
        // identified by pointing back at a member whose stringified value is that key.
        const isReverseMapping =
            typeof value === 'string' &&
            Object.hasOwn(entries, value) &&
            typeof entries[value] !== 'string' &&
            String(entries[value]) === key;
        if (!isReverseMapping) {
            knownValues.push({ key, value });
        }
    }

    return knownValues as ListOf<Enum, Entry<Enum>>;
};

/**
 * List only values of enum, in order that they are provided.
 * Light wrapper around `enumToArray`.
 *
 * Optionally return unique list of values by passing `{ unique: true }`
 * as second parameter.
 * Unique sets will be "in order" with exception of duplicate values are omitted.
 *
 * @example
 * enum MyEnum {
 *    FOO = 'BAR',
 *    ABC = 123,
 *    DUP = FOO,
 * }
 * console.log(enumToValues(MyEnum));
 * // ['BAR', 123, 'BAR']
 * console.log(enumToValues(MyEnum, { unique: true }));
 * // ['BAR', 123]
 *
 * @param enumDict - enum variable
 * @param [options] - optional
 * @param [options.unique] - Dedupe values in enums, defaults to false
 * @returns list of enum values
 */
export const enumToValues = <Enum extends object>(
    enumDict: Enum,
    {
        unique = false,
    }: {
        /**
         * Dedupe values in enums.
         */
        unique?: boolean;
    } = {}
): ListOf<Enum, Entry<Enum>['value']> => {
    const arr = enumToArray(enumDict).map(v => v.value);

    return (unique ? [...new Set(arr)] : arr) as ListOf<Enum, Entry<Enum>['value']>;
};

/**
 * List only keys of enum, in order that they are provided.
 * Light wrapper around `enumToArray`.
 *
 * @example
 * enum MyEnum {
 *    FOO = 'BAR',
 *    ABC = 123,
 * }
 * console.log(enumToKeys(MyEnum));
 * // ['FOO', 'ABC']
 *
 * @param enumDict - enum variable
 * @returns list of enum keys
 */
export const enumToKeys = <Enum extends object>(enumDict: Enum): ListOf<Enum, Entry<Enum>['key']> =>
    enumToArray(enumDict).map(v => v.key) as ListOf<Enum, Entry<Enum>['key']>;
