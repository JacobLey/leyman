/**
 * Lookups in the Unicode tables of `idna-tables.ts`, each decoded the first time it's used.
 */
import * as tables from './idna-tables.js';

const base64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const vlqBase = 32;

/**
 * Decode base64 VLQ: five bits per digit, least significant first, with 32 added to every digit but a number's last.
 *
 * @param text - encoded numbers
 * @returns non-negative integers
 */
const decodeVlq = (text: string): number[] => {
    const numbers: number[] = [];
    let value = 0;
    let scale = 1;
    for (const char of text) {
        const digit = base64.indexOf(char);
        value += (digit % vlqBase) * scale;
        if (digit >= vlqBase) {
            scale *= vlqBase;
        } else {
            numbers.push(value);
            value = 0;
            scale = 1;
        }
    }
    return numbers;
};

/**
 * Undo zigzag encoding, which writes 0, -1, 1, -2... as 0, 1, 2, 3...
 *
 * @param number - zigzag encoded integer
 * @returns the integer
 */
const unzigzag = (number: number): number => (number % 2 === 0 ? 1 : -1) * Math.ceil(number / 2);

/**
 * A value built the first time it's asked for.
 *
 * @param build - builds the value
 * @returns the value
 */
const lazy = <T>(build: () => T): (() => T) => {
    let value: T | undefined;
    return () => {
        value ??= build();
        return value;
    };
};

/**
 * The index of the last start at or before a code point.
 *
 * @param starts - ascending code points
 * @param codePoint - code point to find
 * @returns index into `starts`, or -1 when every start is after `codePoint`
 */
const findStart = (starts: Uint32Array, codePoint: number): number => {
    let low = 0;
    let high = starts.length - 1;
    while (low <= high) {
        const middle = Math.floor((low + high) / 2);
        if (starts[middle]! <= codePoint) {
            low = middle + 1;
        } else {
            high = middle - 1;
        }
    }
    return high;
};

/**
 * A lookup in a table of ranges, which it decodes on its first call.
 *
 * @param table - generated table
 * @param table.values - each possible value
 * @param table.ranges - encoded ranges, the first starting at 0
 * @returns value of a character
 */
const rangeLookup = <V extends string>(table: {
    readonly values: readonly V[];
    readonly ranges: string;
}): ((char: string) => V) => {
    const decoded = lazy(() => {
        const numbers = decodeVlq(table.ranges);
        const { length } = table.values;
        const starts = new Uint32Array(numbers.length);
        const values: V[] = [];
        let start = 0;
        for (const [i, number] of numbers.entries()) {
            start += Math.floor(number / length);
            starts[i] = start;
            values.push(table.values[number % length]!);
        }
        return { starts, values };
    });
    return char => {
        const { starts, values } = decoded();
        return values[findStart(starts, char.codePointAt(0)!)]!;
    };
};

/**
 * RFC 5892's derived property of a character.
 */
export const derivedProperty = rangeLookup(tables.derivedProperty);

// The lookups below only hold a character's own value where `derivedProperty` is PVALID, CONTEXTJ or CONTEXTO, so
// they are for characters already checked to be allowed.

/**
 * Bidi_Class of an allowed character.
 */
export const bidiClass = rangeLookup(tables.bidiClass);

/**
 * Joining_Type of an allowed character: D, L, R or T, or U for any other.
 */
export const joiningType = rangeLookup(tables.joiningType);

/**
 * Whether an allowed character is a combining mark (General_Category M), and whether it's a virama
 * (Canonical_Combining_Class 9).
 */
export const combiningMark = rangeLookup(tables.combiningMark);

/**
 * Script of an allowed character, as RFC 5892's contextual rules group it.
 */
export const script = rangeLookup(tables.script);

// The kinds of record in the mapping table, a header's remainder by `kindCount`
const ignored = 0;
const alternate = 2;
const sequence = 3;
const kindCount = 4;

/**
 * The decoded mapping table (see `scripts/generate-idna-tables.mjs` for its encoding): ranges of code points that are
 * removed, offset by a delta (each one, or every other one), or replaced by a string.
 */
const mappingTable = lazy(() => {
    const numbers = decodeVlq(tables.mapping);
    let position = 0;
    const read = (): number => {
        const number = numbers[position]!;
        position += 1;
        return number;
    };
    const starts: number[] = [];
    const ends: number[] = [];
    const strides: number[] = [];
    const replacements: (number | string)[] = [];
    let previousEnd = -1;
    let previousDelta = 0;
    let previousTarget = 0;
    while (position < numbers.length) {
        const start = previousEnd + 1 + read();
        const header = read();
        const kind = header % kindCount;
        const count = Math.floor(header / kindCount) + 1;
        const stride = kind === alternate ? 2 : 1;
        let end = start;
        if (kind === ignored) {
            end = start + count - 1;
            replacements.push('');
        } else if (kind === sequence) {
            const codePoints: number[] = [];
            for (let i = 0; i < count; i++) {
                codePoints.push((codePoints.at(-1) ?? previousTarget) + unzigzag(read()));
            }
            previousTarget = codePoints[0]!;
            replacements.push(String.fromCodePoint(...codePoints));
        } else {
            end = start + stride * (count - 1);
            previousDelta += unzigzag(read());
            replacements.push(previousDelta);
        }
        starts.push(start);
        ends.push(end);
        strides.push(stride);
        previousEnd = end;
    }
    return {
        starts: Uint32Array.from(starts),
        ends,
        strides,
        replacements,
    };
});

/**
 * UTS #46's mapping step: replace each `mapped` code point with its mapping and remove each `ignored` one. Every
 * other code point is kept, as Nontransitional Processing does.
 *
 * @see {@link https://www.unicode.org/reports/tr46/#Processing}
 *
 * @param text - domain name
 * @returns mapped domain name
 */
export const mapCodePoints = (text: string): string => {
    const { starts, ends, strides, replacements } = mappingTable();
    let mapped = '';
    for (const char of text) {
        const codePoint = char.codePointAt(0)!;
        const index = findStart(starts, codePoint);
        const replacement = replacements[index];
        if (
            replacement === undefined ||
            codePoint > ends[index]! ||
            (codePoint - starts[index]!) % strides[index]! !== 0
        ) {
            mapped += char;
        } else {
            mapped +=
                typeof replacement === 'string'
                    ? replacement
                    : String.fromCodePoint(codePoint + replacement);
        }
    }
    return mapped;
};
