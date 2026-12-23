import type { Uint8ArrayBuffer } from '#internal/iso/lib/types.js';

/**
 * Bytes as `iso-crypto/unsafe-buffer-outputs` returns them: a `Buffer` on Node.js, and as they are in the browser,
 * which has none.
 *
 * @param bytes - output of iso-crypto
 * @returns the same bytes, on the same memory
 */
export declare const toBufferOutput: (bytes: Uint8ArrayBuffer) => Uint8ArrayBuffer;
