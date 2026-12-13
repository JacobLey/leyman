import type { FactType, ScalarTypeName, ValueTypeName } from '#internal/lib/document.js';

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

const describe = (value: unknown): string => {
    if (value === undefined) {
        return 'missing';
    }
    if (typeof value === 'number' && !Number.isSafeInteger(value)) {
        return `${value}, not a safe integer`;
    }
    return `${Array.isArray(value) ? 'an array' : typeof value} ${(JSON.stringify(value) as string | undefined) ?? ''}`.trim();
};

const isScalarMatch = (scalar: ScalarTypeName, value: unknown): boolean => {
    if (scalar === 'string') {
        return typeof value === 'string';
    }
    if (scalar === 'boolean') {
        return typeof value === 'boolean';
    }
    return Number.isSafeInteger(value);
};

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
 * what rules read. Timestamps are integer milliseconds since the epoch; a float is refused, so every language compares
 * the same numbers.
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
        return isScalarMatch(type.scalar, value)
            ? { value: value as boolean | number | string, raw: value }
            : fail(`must be ${typeName(type)}, got ${describe(value)}`);
    }
    if (type.kind === 'set') {
        if (!Array.isArray(value)) {
            return fail(`must be an array of ${type.element}s, got ${describe(value)}`);
        }
        const items = [...(value as readonly unknown[])];
        return items.every(item => isScalarMatch(type.element, item))
            ? {
                  value: new Set(items as readonly (number | string)[]),
                  raw: Object.freeze(items),
              }
            : fail(`must be an array of ${type.element}s, got ${describe(items)}`);
    }
    if (typeof value !== 'object' || Array.isArray(value)) {
        return fail(`must be an object, got ${describe(value)}`);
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
