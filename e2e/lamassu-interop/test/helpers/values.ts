import type { FactType, ValueTypeName } from 'lamassu';
import type { Draw } from '#test/helpers/draw.js';

/**
 * Random values of a policy's types, mostly from a few that often equal each other, so comparisons go both ways.
 */

export type Row = Readonly<Record<string, unknown>>;

export type Scalar = boolean | number | string;

const strings = [
    '',
    'a',
    'b',
    'c',
    'é',
    'e\u{301}',
    '\u{1F600}',
    '\u{FFFD}',
    '\u{E000}',
    '1',
    'null',
    'a\0b',
    '<&>',
    '\u{2028}',
];
const integers = [-1, 10, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER];
const timestamps = [-1, 0, 1, 999, 1000, 1001, 2000, 8.64e15, Number.MAX_SAFE_INTEGER];
const wrongValues = [null, 1.5, 'x', true, [], {}, 2 ** 53, ['a', 1], 1e300];

export const isNullable = (type: ValueTypeName): boolean => type.endsWith('?');

export const isSet = (type: ValueTypeName): boolean => type.startsWith('set<');

/**
 * Removes a type's `?`.
 *
 * @param type - a value's type
 * @returns the type of its values that aren't null
 */
export const baseType = (type: ValueTypeName): string => type.replace('?', '');

/**
 * Draws a value that isn't null nor a set.
 *
 * @param draw - the random source
 * @param type - the value's type, or a set's, for one of its elements
 * @returns the value
 */
export const randomScalar = (draw: Draw, type: ValueTypeName): Scalar => {
    const base = baseType(type);
    if (base === 'boolean') {
        return draw.chance(50);
    }
    if (base === 'timestamp') {
        return draw.pick(timestamps);
    }
    if (base === 'integer' || base === 'set<integer>') {
        return draw.chance(75) ? draw.upTo(3) : draw.pick(integers);
    }
    return draw.pick(draw.chance(75) ? ['a', 'b', 'c'] : strings);
};

/**
 * Draws a value of a column or a fact.
 *
 * @param draw - the random source
 * @param type - what the policy declares it as
 * @param wrong - how often it (or each field of a record) is a value of another type, out of 100
 * @returns what a row or a loader would hold for it
 */
export const randomValue = (draw: Draw, type: FactType, wrong = 0): unknown => {
    if (typeof type === 'object') {
        return type.nullable && draw.chance(25)
            ? null
            : Object.fromEntries(
                  Object.entries(type.fields).map(([field, fieldType]) => [
                      field,
                      randomValue(draw, fieldType, wrong),
                  ])
              );
    }
    if (draw.chance(wrong)) {
        return draw.pick(wrongValues);
    }
    if (isNullable(type) && draw.chance(25)) {
        return null;
    }
    return isSet(type) ? draw.list(3, () => randomScalar(draw, type)) : randomScalar(draw, type);
};

export const randomType = (draw: Draw): ValueTypeName => {
    const base = draw.pick([
        'string',
        'integer',
        'boolean',
        'timestamp',
        'set<string>',
        'set<integer>',
    ] as const);
    return draw.chance(40) ? `${base}?` : base;
};

export const randomFactType = (draw: Draw): FactType =>
    draw.chance(30)
        ? {
              fields: Object.fromEntries(draw.list(3, index => [`f${index}`, randomType(draw)], 1)),
              nullable: draw.chance(60),
          }
        : randomType(draw);
