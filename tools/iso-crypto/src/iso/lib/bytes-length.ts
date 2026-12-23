import type { Uint8ArrayBuffer } from './types.js';
import { decode } from '#encode';

const HEX_RADIX = 16;
const HEX_PER_BYTE = 2;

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
 * A number as big-endian bytes, such as a coordinate of a point.
 *
 * @param value - number that fits in `bytes`, not negative
 * @param bytes - length to give it, with 0s before it as necessary
 * @returns bytes of that length
 */
export const bigIntToBytes = (value: bigint, bytes: number): Uint8ArrayBuffer =>
    decode({
        text: value.toString(HEX_RADIX).padStart(bytes * HEX_PER_BYTE, '0'),
        encoding: 'hex',
    });

/**
 * Bytes `node:crypto` made, as iso-crypto returns them: a plain `Uint8Array`, where `node:crypto` gives a `Buffer`, on
 * memory of its own, where a `Buffer` can be a view of a pool that others share.
 *
 * @see {@link https://nodejs.org/api/buffer.html#static-method-bufferallocunsafesize} (`Buffer`'s pool)
 *
 * @param bytes - bytes nothing else uses
 * @returns the bytes, only copied when their memory holds anything else
 */
export const ownBytes = (bytes: Uint8ArrayBuffer): Uint8ArrayBuffer =>
    bytes.byteLength === bytes.buffer.byteLength
        ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        : new Uint8Array(bytes);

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
