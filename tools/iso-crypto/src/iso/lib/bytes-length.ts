import type { Uint8ArrayBuffer } from './types.js';

/**
 * Extend an Uint8Array to be _at least_ `bytes` long.
 * Prepends 0 to beginning as necessary.
 *
 * @param arr - byte array
 * @param bytes - desired min length
 * @returns properly sized array.
 */
export const padBytes = (arr: Uint8ArrayBuffer, bytes: number): Uint8ArrayBuffer => {
    if (arr.byteLength >= bytes) {
        return arr;
    }

    const output = new Uint8Array(bytes);
    output.set(arr, bytes - arr.length);
    return output;
};

/**
 * Restrict an Uint8Array to be _at most_ `bytes` long.
 * Strips bytes from beginning as necessary.
 *
 * @param arr - byte array
 * @param bytes - desired max length
 * @returns properly sized array.
 */
export const trimBytes = (arr: Uint8ArrayBuffer, bytes: number): Uint8ArrayBuffer =>
    arr.byteLength <= bytes ? arr : arr.slice(arr.length - bytes);

/**
 * Restrict an Uint8Array to be _exactly_ `bytes` long.
 * Prepends and strips bytes from beginning as necessary.
 *
 * @param arr - byte array
 * @param bytes - desired length
 * @returns properly sized array.
 */
export const fixBytes = (arr: Uint8ArrayBuffer, bytes: number): Uint8ArrayBuffer =>
    padBytes(trimBytes(arr, bytes), bytes);

/**
 * Join byte arrays into one.
 *
 * @param parts - byte arrays, in order
 * @returns bytes of every part, on memory of their own
 */
export const concatBytes = (...parts: readonly Uint8ArrayBuffer[]): Uint8ArrayBuffer => {
    const joined = new Uint8Array(parts.reduce((length, part) => length + part.byteLength, 0));
    let offset = 0;
    for (const part of parts) {
        joined.set(part, offset);
        offset += part.byteLength;
    }
    return joined;
};
