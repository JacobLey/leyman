import type { Random } from '@leyman/seeded-random';
import type { ResourceDocument } from '#internal/lib/document.js';

type Row = Readonly<Record<string, unknown>>;

/**
 * Writes a row in the encodings a driver may return it in: a `bigint` for an integer, a `Date` for a time.
 *
 * @param random - decides which values
 * @param resource - whose row it is
 * @param row - its columns, as rules read them
 * @returns the same row, for the gate to read alike
 */
export const encodeRow = (random: Random, resource: ResourceDocument, row: Row): Row =>
    Object.fromEntries(
        Object.entries(row).map(([column, value]) => {
            if (typeof value !== 'number' || !random.chance(25)) {
                return [column, value];
            }
            // The largest integer is no time a Date can hold
            const isDate =
                resource.columns[column]!.startsWith('timestamp') && Math.abs(value) <= 8.64e15;
            return [column, isDate ? new Date(value) : BigInt(value)];
        })
    );

/**
 * Undoes `encodeRow` in what the gate returns, and writes each value of a set once, as a caller may write one twice.
 *
 * @param value - any part of what a call returned
 * @returns it, as rules read it
 */
export const decode = (value: unknown): unknown => {
    if (typeof value === 'bigint') {
        return Number(value);
    }
    if (value instanceof Date) {
        return value.getTime();
    }
    if (Array.isArray(value)) {
        return [...new Set(value.map(item => decode(item)))];
    }
    return typeof value === 'object' && value !== null
        ? Object.fromEntries(Object.entries(value).map(([name, item]) => [name, decode(item)]))
        : value;
};
