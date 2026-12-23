import type {
    Encoding,
    InputEncoding,
    InputText,
    OutputEncoding,
    Uint8ArrayBuffer,
} from './iso/lib/types.js';
import { decodeCopy, encode } from '#encode';
import { checkInputEncoding, checkOutputEncoding, checkParams } from './iso/lib/options.js';
import { defaultEncoding } from './iso/lib/types.js';

/**
 * @import { IsoCryptoInputError } from './iso/lib/errors.js'
 */

export { encode, type Encoding, type InputEncoding, type OutputEncoding };

/**
 * Decodes the incoming text to a Uint8Array.
 *
 * Encoding of text is inferred as UTF-8 if not otherwise specified.
 *
 * @param input - text to decode, or bytes to copy
 * @returns decoded, on memory of its own
 * @throws {IsoCryptoInputError} for input that isn't `InputText`, UTF-8 text with a lone surrogate, hex text with
 * characters other than 0-9 and a-f (in either case), or text that isn't valid base64 or base64url
 */
export const decode = (input: InputText): Uint8ArrayBuffer => decodeCopy(input);

/**
 * An object whose every property is `Value`.
 * Constrained by its own keys rather than `Record<string, Value>`, so an `interface` (which has no
 * implicit index signature) is accepted as well as a `type` alias. Optional properties stay optional.
 *
 * @template T - object type
 * @template Value - type of each property
 */
type PropertiesOf<T, Value> = { [K in keyof T]?: Value };

type Replace<To, T> = {
    [k in keyof T]: To;
};
type Encoded<T extends PropertiesOf<T, string>> = Replace<Uint8ArrayBuffer, T>;
type Decoded<T extends PropertiesOf<T, Uint8ArrayBuffer>> = Replace<string, T>;

/**
 * Decode every attribute in an object.
 *
 * Convenience method when de-serializing encoded input (e.g. hex encoded text from JSON).
 *
 * @param obj - map of key to string
 * @param [encoding] - encoding of strings, defaults to UTF-8
 * @returns same interface as input, with Uint8Array
 * @throws {IsoCryptoInputError} for an `obj` that isn't an object, an encoding other than `base64`, `base64url`, `hex`,
 * `utf8`, `unsafe-lossy-utf8`, `unsafe-loose-base64` or `unsafe-loose-hex`, even when the object is empty, or a value
 * `decode` refuses
 */
export const decodeObject = <T extends PropertiesOf<T, string>>(
    obj: T,
    encoding: InputEncoding = defaultEncoding
): Encoded<T> => {
    checkParams(obj, "decodeObject's obj");
    checkInputEncoding(encoding);
    // An optional property is absent rather than `undefined`, so every value present is text
    const entries = Object.entries(obj as Readonly<Record<string, string>>);
    // `fromEntries` defines each property, where assigning a `__proto__` key would set the prototype
    return Object.fromEntries(
        entries.map(([key, text]) => [key, decode({ text, encoding })])
    ) as Encoded<T>;
};

/**
 * Encode every attribute in an object.
 *
 * Convenience method when serializing decoded content (e.g. hex encoding prior to `JSON.stringify`).
 *
 * @param obj - map of key to Uint8Array
 * @param [encoding] - encoding to use, defaults to UTF-8
 * @returns same interface as input, with strings
 * @throws {IsoCryptoInputError} for an `obj` that isn't an object, an encoding other than `base64`, `base64url`, `hex`,
 * `utf8` or `unsafe-lossy-utf8`, even when the object is empty, or a value `encode` refuses
 */
export const encodeObject = <T extends PropertiesOf<T, Uint8ArrayBuffer>>(
    obj: T,
    encoding: OutputEncoding = defaultEncoding
): Decoded<T> => {
    checkParams(obj, "encodeObject's obj");
    checkOutputEncoding(encoding);
    // An optional property is absent rather than `undefined`, so every value present is bytes
    const entries = Object.entries(obj as Readonly<Record<string, Uint8ArrayBuffer>>);
    // See `decodeObject`
    return Object.fromEntries(
        entries.map(([key, bytes]) => [key, encode(bytes, encoding)])
    ) as Decoded<T>;
};
