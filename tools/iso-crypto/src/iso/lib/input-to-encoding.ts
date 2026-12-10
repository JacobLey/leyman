import type { Encoding, InputText, Uint8ArrayBuffer } from './types.js';
import { isUint8Array } from './is-uint8-array.js';

export const inputToEncoding = (
    input: InputText
): { text: string; encoding: Encoding } | { text: Uint8ArrayBuffer; encoding: 'raw' } => {
    if (typeof input === 'string') {
        return {
            text: input,
            encoding: 'utf8',
        };
    }
    if (isUint8Array(input)) {
        return {
            text: input,
            encoding: 'raw',
        };
    }
    return input;
};
