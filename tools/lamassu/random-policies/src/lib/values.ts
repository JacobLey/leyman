/* eslint-disable @typescript-eslint/no-magic-numbers -- The values themselves, and how often each is drawn, out of 100 */
import type { Random } from '@leyman/seeded-random';
import type { BaseTypeName, FactType, ScalarTypeName, ValueTypeName } from './document.js';

type Scalar = boolean | number | string;

type SetLiteral = readonly number[] | readonly string[];

/* eslint-disable unicorn/no-magic-escape-sequences -- Samples of awkward text, each used only here */
/**
 * Values that one implementation could confuse with another, or order otherwise: those a key made by joining strings
 * would mix up, text that UTF-8 and UTF-16 sort apart, that escapes in JSON or that normalizes to another, and the ends
 * of what integers and dates may hold.
 */
const pools = {
    boolean: [true, false],
    integer: [0, 1, 2, 3, -1, 10, Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER],
    string: [
        '',
        '1',
        'a',
        'b',
        'a,b',
        '"',
        'null',
        'é',
        'e\u{301}',
        '\u{1F600}',
        '\u{FFFD}',
        '\u{E000}',
        'a\0b',
        '<&>',
        '\u{2028}',
    ],
    timestamp: [0, 1, -1, 999, 1000, 1001, 2000, 8.64e15, Number.MAX_SAFE_INTEGER],
} as const satisfies Record<ScalarTypeName, readonly Scalar[]>;
/* eslint-enable unicorn/no-magic-escape-sequences */

/**
 * How many values of a type one policy and its worlds have. Few, so that rows often hold the literals of rules, the keys
 * of each other and the subject, and so that a world can answer every key there is.
 */
const valuesPerType = 4;

export const isNullable = (type: ValueTypeName): boolean => type.endsWith('?');

/**
 * Removes a type's `?`.
 *
 * @param type - a value's type
 * @returns the type of its values that aren't null
 */
export const baseOf = (type: ValueTypeName): BaseTypeName => type.replace('?', '') as BaseTypeName;

/**
 * Finds what a set's elements are.
 *
 * @param type - any type but a nullable one
 * @returns the elements' type, or `null` for a scalar
 */
export const elementOf = (type: BaseTypeName): 'integer' | 'string' | null => {
    if (type === 'set<integer>') {
        return 'integer';
    }
    return type === 'set<string>' ? 'string' : null;
};

/**
 * The values that one policy and its worlds are made of.
 */
export class Values {
    readonly #random: Random;
    readonly #scalars: Readonly<Record<ScalarTypeName, readonly Scalar[]>>;

    public constructor(random: Random) {
        const few = <T>(pool: readonly T[]): T[] => random.shuffle(pool).slice(0, valuesPerType);
        this.#random = random;
        this.#scalars = {
            boolean: pools.boolean,
            integer: few(pools.integer),
            string: few(pools.string),
            timestamp: few(pools.timestamp),
        };
    }

    public scalars(type: ScalarTypeName): readonly Scalar[] {
        return this.#scalars[type];
    }

    public literal(type: BaseTypeName): Scalar | SetLiteral {
        const element = elementOf(type);
        return element === null
            ? this.#random.pick(this.#scalars[type as ScalarTypeName])
            : (this.#random.some(this.#scalars[element], 40) as unknown as SetLiteral);
    }

    /**
     * What a row or a loader holds.
     *
     * @param type - a column's or a fact's
     * @returns a value: null a quarter of the time when it may be, and a set in any order, now and then with one twice
     */
    public value(type: FactType): unknown {
        const random = this.#random;
        if (typeof type === 'object') {
            return type.nullable && random.chance(25)
                ? null
                : Object.fromEntries(
                      Object.entries(type.fields).map(([field, fieldType]) => [
                          field,
                          this.value(fieldType),
                      ])
                  );
        }
        if (isNullable(type) && random.chance(25)) {
            return null;
        }
        const base = baseOf(type);
        const element = elementOf(base);
        return element === null
            ? this.literal(base)
            : random.several(0, 3, () => this.literal(element));
    }
}
