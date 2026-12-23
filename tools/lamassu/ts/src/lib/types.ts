import type { FactType, ScalarTypeName, ValueTypeName } from '#internal/lib/document.js';
import { isWellFormed } from '#internal/lib/text.js';

/**
 * A type, parsed from its name.
 */
export type TypeInfo =
    | {
          readonly kind: 'record';
          readonly fields: ReadonlyMap<string, TypeInfo>;
          readonly nullable: boolean;
      }
    | { readonly kind: 'scalar'; readonly scalar: ScalarTypeName; readonly nullable: boolean }
    | { readonly kind: 'set'; readonly element: 'integer' | 'string'; readonly nullable: boolean };

/**
 * A value as rules see it: sets are `Set`s (duplicates dropped), and record facts objects of such values.
 */
export type RuntimeValue =
    | boolean
    | number
    | string
    | ReadonlySet<number | string>
    | { readonly [field: string]: RuntimeValue }
    | null;

/**
 * Parses a column or field type name (`timestamp?`, `set<string>`).
 *
 * @param name - type name, with a trailing `?` when nullable
 * @returns the parsed type
 */
export const parseValueType = (name: ValueTypeName): TypeInfo => {
    const isNullable = name.endsWith('?');
    const base = isNullable ? name.slice(0, -1) : name;
    if (base === 'set<string>' || base === 'set<integer>') {
        return {
            kind: 'set',
            element: base === 'set<string>' ? 'string' : 'integer',
            nullable: isNullable,
        };
    }
    return { kind: 'scalar', scalar: base as ScalarTypeName, nullable: isNullable };
};

/**
 * Parses a fact's type: a value type, or a record of them.
 *
 * @param type - fact type, a value type name or a record declaration
 * @returns the parsed type
 */
export const parseFactType = (type: FactType): TypeInfo =>
    typeof type === 'string'
        ? parseValueType(type)
        : {
              kind: 'record',
              fields: new Map(
                  Object.entries(type.fields).map(([name, field]) => [name, parseValueType(field)])
              ),
              nullable: type.nullable,
          };

/**
 * Names a type the way policy documents write it, for error messages.
 *
 * @param type - parsed type
 * @returns its name
 */
export const typeName = (type: TypeInfo): string => {
    const suffix = type.nullable ? '?' : '';
    if (type.kind === 'scalar') {
        return `${type.scalar}${suffix}`;
    }
    if (type.kind === 'set') {
        return `set<${type.element}>${suffix}`;
    }
    return `record${suffix}`;
};

const isDate = (value: unknown): value is Date => value instanceof Date;

const isSafeBigInt = (value: bigint): boolean =>
    value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER);

/**
 * Describes a value handed in, for an error about it.
 *
 * @param value - any value
 * @returns its kind, and what it holds when that can be written
 */
export const describeValue = (value: unknown): string => {
    if (value === undefined) {
        return 'missing';
    }
    if (typeof value === 'number' && !Number.isSafeInteger(value)) {
        return `${value}, not a safe integer`;
    }
    if (typeof value === 'bigint') {
        return `bigint ${value}${isSafeBigInt(value) ? '' : ', not a safe integer'}`;
    }
    if (isDate(value)) {
        return Number.isNaN(value.getTime()) ? 'an invalid Date' : `Date ${value.toISOString()}`;
    }
    const kind = Array.isArray(value) ? 'an array' : typeof value;
    try {
        return `${kind} ${(JSON.stringify(value) as string | undefined) ?? ''}`.trim();
    } catch {
        // A value JSON can't write (a bigint inside, a cycle) is named by its kind alone
        return kind;
    }
};

/**
 * Writes a name handed in that the policy doesn't have, for an error about it.
 *
 * @param name - what was given as a name: untyped code can hand in anything
 * @returns the name in quotes, or what it is when it isn't a string
 */
export const quoteName = (name: unknown): string =>
    typeof name === 'string' ? JSON.stringify(name) : describeValue(name);

/**
 * Reads a scalar handed in as the value rules compare. Besides the values of SPEC.md section 4, this binding takes a
 * `bigint` in the safe-integer range for an integer or a timestamp, and a valid `Date` for a timestamp (its epoch
 * milliseconds): what Prisma, Drizzle and `pg` return for `bigint` and `timestamptz` columns.
 *
 * @param scalar - the declared scalar type
 * @param value - value handed in
 * @returns the value rules read, or `undefined` when it isn't of the type
 */
const scalarOf = (
    scalar: ScalarTypeName,
    value: unknown
): boolean | number | string | undefined => {
    if (scalar === 'string') {
        // A lone surrogate has no UTF-8 encoding: languages would read it apart (SPEC.md section 4)
        return typeof value === 'string' && isWellFormed(value) ? value : undefined;
    }
    if (scalar === 'boolean') {
        return typeof value === 'boolean' ? value : undefined;
    }
    if (Number.isSafeInteger(value)) {
        return value as number;
    }
    if (typeof value === 'bigint') {
        return isSafeBigInt(value) ? Number(value) : undefined;
    }
    if (scalar === 'timestamp' && isDate(value)) {
        const time = value.getTime();
        return Number.isNaN(time) ? undefined : time;
    }
    return undefined;
};

/**
 * Copies a scalar handed in, so the gate's copy can't be changed through the caller's: a `Date` is the one mutable one.
 * A `Date` is copied from the time rules read (its `getTime()`), not from the object again, so a subclass that answers
 * `getTime()` with another time than it holds is returned as decided.
 *
 * @param value - a scalar that matched its type
 * @param read - the value rules read from it
 * @returns the same value, or a new `Date` at the time read
 */
const copyScalar = (value: unknown, read: boolean | number | string): unknown =>
    isDate(value) ? new Date(read as number) : value;

/**
 * A value as the gate holds it once checked: what rules read, and a copy of the value as handed in, which code rules
 * and returned rows get. The copy is the gate's own (arrays and records copied, frozen), so changing the object the
 * value came from afterwards changes neither.
 */
export interface CheckedValue {
    readonly value: RuntimeValue;
    readonly raw: unknown;
}

/**
 * Checks a value handed in (a column, a loaded fact) against its declared type, reading it once, and converts it to
 * what rules read. Timestamps are integer milliseconds since the epoch (or a `Date`, read as those); a float is refused,
 * so every language compares the same numbers.
 *
 * @param type - declared type
 * @param value - value handed in
 * @param fail - throws the caller's error, with a message saying what's wrong
 * @returns the value rules read, and the gate's copy of the value as handed in
 */
export const checkValue = (
    type: TypeInfo,
    value: unknown,
    fail: (message: string) => never
): CheckedValue => {
    if (value === null) {
        return type.nullable
            ? { value: null, raw: null }
            : fail(`is null, but ${typeName(type)} isn't nullable`);
    }
    if (type.kind === 'scalar') {
        const scalar = scalarOf(type.scalar, value);
        return scalar === undefined
            ? fail(`must be ${typeName(type)}, got ${describeValue(value)}`)
            : { value: scalar, raw: copyScalar(value, scalar) };
    }
    if (type.kind === 'set') {
        if (!Array.isArray(value)) {
            return fail(`must be an array of ${type.element}s, got ${describeValue(value)}`);
        }
        const items = [...(value as readonly unknown[])];
        const elements = items.map(item => scalarOf(type.element, item));
        return elements.includes(undefined)
            ? fail(`must be an array of ${type.element}s, got ${describeValue(items)}`)
            : {
                  value: new Set(elements as readonly (number | string)[]),
                  raw: Object.freeze(items),
              };
    }
    if (typeof value !== 'object' || Array.isArray(value)) {
        return fail(`must be an object, got ${describeValue(value)}`);
    }
    const record = value as Readonly<Record<string, unknown>>;
    const out: Record<string, RuntimeValue> = {};
    const raw: Record<string, unknown> = {};
    for (const [field, fieldType] of type.fields) {
        const checked = checkValue(
            fieldType,
            Object.hasOwn(record, field) ? record[field] : undefined,
            message => fail(`field ${field} ${message}`)
        );
        out[field] = checked.value;
        raw[field] = checked.raw;
    }
    return { value: out, raw: Object.freeze(raw) };
};
