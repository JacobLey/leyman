/**
 * Allows string literals in place of enum.
 *
 * @template E - either entire enum or single value
 */
type EnumToString<E extends string> = `${E}`;
/**
 * Allows number literals in place of enum.
 *
 * @template E - either entire enum or single value
 */
type EnumToNumber<E extends number> = `${E}` extends `${infer N extends number}` ? N : never;

export enum Ciphers {
    AES = 'AES',
}
export enum Modes {
    CBC = 'CBC',
    CTR = 'CTR',
    GCM = 'GCM',
}
export enum Sizes {
    KEY_128 = 128,
    KEY_160 = 160,
    /**
     * @deprecated as an AES key size. Chromium-based browsers do not support 192-bit AES keys,
     * so it only works on Node.js, Firefox and Safari. Use 128 or 256 bits.
     */
    KEY_192 = 192,
    KEY_256 = 256,
    KEY_384 = 384,
    KEY_512 = 512,
}

/**
 * AES key sizes. 192 bits is deprecated, as Chromium-based browsers do not support it.
 */
type AesSize = EnumToNumber<
    | Sizes.KEY_128
    // eslint-disable-next-line @typescript-eslint/no-deprecated -- still accepted, so existing data stays readable
    | Sizes.KEY_192
    | Sizes.KEY_256
>;

export type Encryption =
    | {
          cipher: EnumToString<Ciphers.AES>;
          // Only key sizes every browser supports
          size: EnumToNumber<Sizes.KEY_128 | Sizes.KEY_256>;
          mode: EnumToString<Modes.GCM>;
      }
    | {
          cipher: EnumToString<Ciphers.AES>;
          size: AesSize;
          mode: EnumToString<Modes.CBC>;
      }
    | {
          cipher: EnumToString<Ciphers.AES>;
          size: AesSize;
          mode: EnumToString<Modes.CTR>;
      };
/**
 * AES-256-GCM, which detects tampering.
 */
export const defaultEncryption: Encryption = {
    cipher: Ciphers.AES,
    size: Sizes.KEY_256,
    mode: Modes.GCM,
};
/**
 * AES-256-CTR, the default encryption before iso-crypto 3. It does not detect tampering: altered data
 * decrypts to garbage instead of throwing.
 *
 * Pass as the `encryption` option to decrypt data that was encrypted with the old default.
 *
 * @example
 * await decrypt({ encrypted, iv, secret }, { encryption: unsafeLegacyEncryption });
 */
export const unsafeLegacyEncryption: Encryption = Object.freeze({
    cipher: Ciphers.AES,
    size: Sizes.KEY_256,
    mode: Modes.CTR,
});

export enum Algorithms {
    SHA1 = 'SHA1',
    SHA2 = 'SHA2',
    RAW = 'raw',
}
export type HashAlgorithm =
    | {
          algorithm: EnumToString<Algorithms.SHA1>;
          size?: EnumToNumber<Sizes.KEY_160>;
      }
    | {
          algorithm: EnumToString<Algorithms.SHA2>;
          size: EnumToNumber<Sizes.KEY_256 | Sizes.KEY_384 | Sizes.KEY_512>;
      };

export type Hash = EnumToString<Algorithms.RAW> | HashAlgorithm;
export const defaultHash: HashAlgorithm = {
    algorithm: Algorithms.SHA2,
    size: Sizes.KEY_256,
};

export type Encoding = 'base64' | 'base64url' | 'hex' | 'utf8';
export type Encodings = 'raw' | Encoding;
/**
 * Encodings `encode` writes.
 *
 * `unsafe-lossy-utf8` is UTF-8 with U+FFFD in place of bytes that aren't valid, where `utf8` refuses them. So different
 * bytes can give the same text, which doesn't decode to either.
 */
export type OutputEncoding = 'unsafe-lossy-utf8' | Encoding;
/**
 * Encodings of text passed in.
 *
 * `unsafe-lossy-utf8` reads a lone surrogate as U+FFFD, where `utf8` refuses it. `unsafe-loose-base64` is base64 or
 * base64url with any padding, whose leftover bits are ignored, where `base64` and `base64url` refuse both. `unsafe-loose-hex` is
 * hex of any length, where `hex` refuses an odd one: it reads `abc` as `0abc`. With each, different text can be the same
 * bytes.
 */
export type InputEncoding = 'unsafe-loose-base64' | 'unsafe-loose-hex' | OutputEncoding;

export const defaultEncoding: Encoding = 'utf8';

export type Curve = 'p256' | 'p384' | 'p521';
export const defaultCurve: Curve = 'p256';

/**
 * Bytes backed by an `ArrayBuffer`, never a `SharedArrayBuffer`, which Web Crypto refuses.
 * Every output is one, and so is anything derived from it, like `subarray()`, so outputs pass back in as inputs.
 */
export type Uint8ArrayBuffer = Uint8Array<ArrayBuffer>;

export type InputText =
    | string
    | Uint8ArrayBuffer
    | {
          text: string;
          encoding: InputEncoding;
      }
    | {
          text: Uint8ArrayBuffer;
          encoding: 'raw';
      };
