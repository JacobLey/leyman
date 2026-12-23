import type * as Aes from '#internal/iso/aes/types.js';
import type * as Ecc from '#internal/iso/ecc/types.js';
import type * as Ecdh from '#internal/iso/ecdh/types.js';
import type * as Hmac from '#internal/iso/hmac/types.js';
import type { InputText, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import type * as Seal from './types.js';
import { decodeCopy } from '#encode';
import { decompressEccPublicKey } from '#internal/iso/ecc/compression.js';
import { isPublicKeyOnCurve } from '#internal/iso/ecc/validation.js';
import { concatBytes } from '#internal/iso/lib/bytes-length.js';
import { IsoCryptoDecryptionError, ownError, platformError } from '#internal/iso/lib/errors.js';
import { checkOptions, checkParams } from '#internal/iso/lib/options.js';
import { decodeMessage } from '#internal/iso/lib/received-text.js';
import { eccMeta, GCM_TAG_BYTES } from '#internal/iso/lib/size-meta.js';
import { decapsulate, encapsulate, HPKE_CURVE, HPKE_ENCRYPTION, keySchedule } from './hpke.js';

/**
 * @import { IsoCryptoInputError } from '#internal/iso/lib/errors.js'
 */

/**
 * What sealed messages are built on, which each build has its own of.
 */
export interface Primitives {
    readonly aesDecrypt: (typeof Aes)['aesDecrypt'];
    readonly aesEncrypt: (typeof Aes)['aesEncrypt'];
    readonly ecdhParty: (typeof Ecdh)['ecdhParty'];
    readonly generateEccPrivateKey: (typeof Ecc)['generateEccPrivateKey'];
    readonly hmac: (typeof Hmac)['hmac'];
}

/**
 * First byte of a sealed message, which names how the rest is made. Another construction takes another version.
 */
const VERSION = 1;
const VERSION_BYTES = new Uint8Array([VERSION]);
/**
 * Prefix of an uncompressed public key, the only form of HPKE's `enc`.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc9180#section-7.1.1}
 */
const UNCOMPRESSED_KEY_PREFIX = 4;
/**
 * Where the ciphertext starts: after the version, and the ephemeral public key's prefix and two coordinates.
 */
const CIPHERTEXT_OFFSET = VERSION_BYTES.byteLength + 1 + 2 * eccMeta(HPKE_CURVE).bytes;
/**
 * Size of a sealed message of no data.
 */
const MIN_BYTES = CIPHERTEXT_OFFSET + GCM_TAG_BYTES;

/**
 * Read the options as HPKE's `info`: the version, then the caller's. So the version is authenticated with the message,
 * and a message can't be passed off as one of another version.
 *
 * @param options - options the caller passed, or `{}` for none
 * @param name - the function and parameter, as an error names them
 * @returns HPKE's `info`, on memory of its own
 * @throws {IsoCryptoInputError} for options that aren't an object, or `info` that isn't `InputText`
 */
const readInfo = (
    options: { readonly info?: InputText | undefined },
    name: string
): Uint8ArrayBuffer => {
    checkOptions(options, name);
    const { info = '' } = options;
    return concatBytes(VERSION_BYTES, decodeCopy(info));
};

/**
 * Error for a sealed message that can't be one. There is no error of iso-crypto 3's to give in its place.
 *
 * @param message - what is wrong with it
 * @returns error to throw
 */
const notSealed = (message: string): IsoCryptoDecryptionError =>
    ownError(IsoCryptoDecryptionError, `Sealed message ${message}`);

/**
 * Split a sealed message into its parts.
 *
 * The ephemeral public key is checked here rather than by ECDH, whose error for it would be the one for a key of the
 * caller's.
 *
 * @param sealed - sealed message
 * @returns HPKE's `enc`, a point on the curve, and its ciphertext, which ends with the authentication tag
 * @throws {IsoCryptoDecryptionError} for an unknown version, a message shorter than one of no data, or an ephemeral
 * public key that isn't a point
 */
const splitSealed = (
    sealed: Uint8ArrayBuffer
): { enc: Uint8ArrayBuffer; ciphertext: Uint8ArrayBuffer } => {
    const [version = VERSION, prefix] = sealed;
    // Before the length, as another version may have another. An empty message has no version, only the wrong length
    if (version !== VERSION) {
        throw notSealed(
            `has version ${version}, which this version of iso-crypto does not know: it opens version ${VERSION}`
        );
    }
    if (sealed.byteLength < MIN_BYTES) {
        throw notSealed(`must be at least ${MIN_BYTES} bytes, got ${sealed.byteLength}`);
    }
    const enc = sealed.subarray(VERSION_BYTES.byteLength, CIPHERTEXT_OFFSET);
    if (prefix !== UNCOMPRESSED_KEY_PREFIX || !isPublicKeyOnCurve(enc, HPKE_CURVE)) {
        throw notSealed('has an ephemeral public key that is not a point on the curve');
    }
    return { enc, ciphertext: sealed.subarray(CIPHERTEXT_OFFSET) };
};

/**
 * `seal`, on a build's primitives.
 *
 * @param primitives - the build's primitives
 * @param params - parameters of `seal`
 * @param options - options of `seal`, or `{}` for none
 * @returns sealed message
 */
export const sealWith = async (
    { aesEncrypt, ecdhParty, generateEccPrivateKey, hmac }: Primitives,
    params: Parameters<(typeof Seal)['seal']>[0],
    options: NonNullable<Parameters<(typeof Seal)['seal']>[1]>
): Promise<Uint8ArrayBuffer> => {
    const { data, publicKey } = checkParams(params, "seal's params");
    const info = readInfo(options, "seal's options");
    const recipientPublicKey = decompressEccPublicKey(decodeCopy(publicKey), HPKE_CURVE);
    const content = decodeCopy(data);

    const ephemeral = ecdhParty(await generateEccPrivateKey(HPKE_CURVE), HPKE_CURVE);
    const { enc, sharedSecret } = await encapsulate(hmac, ephemeral, recipientPublicKey);
    const { key, nonce } = await keySchedule(hmac, sharedSecret, info);
    const ciphertext = await aesEncrypt({ content, key, iv: nonce }, HPKE_ENCRYPTION);
    return concatBytes(VERSION_BYTES, enc, ciphertext);
};

/**
 * `open`, on a build's primitives.
 *
 * @param primitives - the build's primitives
 * @param params - parameters of `open`
 * @param options - options of `open`, or `{}` for none
 * @returns decrypted data
 */
export const openWith = async (
    { aesDecrypt, ecdhParty, hmac }: Primitives,
    params: Parameters<(typeof Seal)['open']>[0],
    options: NonNullable<Parameters<(typeof Seal)['open']>[1]>
): Promise<Uint8ArrayBuffer> => {
    const { sealed, privateKey } = checkParams(params, "open's params");
    const info = readInfo(options, "open's options");
    // Before the message, so a mistake of the caller's is never taken for a bad message
    const recipient = ecdhParty(privateKey, HPKE_CURVE);
    const { enc, ciphertext } = splitSealed(decodeMessage(sealed));

    const sharedSecret = await decapsulate(hmac, recipient, enc);
    const { key, nonce } = await keySchedule(hmac, sharedSecret, info);
    return aesDecrypt({ key, content: ciphertext, iv: nonce }, HPKE_ENCRYPTION, cause =>
        platformError(
            IsoCryptoDecryptionError,
            'Sealed message failed authentication: the message, private key or info differ from what was sealed',
            cause
        )
    );
};
