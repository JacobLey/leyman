// The parts of HPKE (RFC 9180) that sealed messages need: base mode, with one suite. The names are the RFC's.

import type { EcdhParty } from '#internal/iso/ecdh/types.js';
import type * as Hmac from '#internal/iso/hmac/types.js';
import type { Curve, Encryption, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';
import { decode } from '#encode';
import { concatBytes } from '#internal/iso/lib/bytes-length.js';
import { Ciphers, Modes, Sizes } from '#internal/iso/lib/types.js';

/**
 * @import { IsoCryptoInputError } from '#internal/iso/lib/errors.js'
 */

type HmacFunction = (typeof Hmac)['hmac'];

/**
 * HKDF's two steps, each bound to what its result is for.
 */
interface LabeledHkdf {
    readonly labeledExtract: (
        salt: Uint8ArrayBuffer,
        label: string,
        ikm: Uint8ArrayBuffer
    ) => Promise<Uint8ArrayBuffer>;
    readonly labeledExpand: (
        prk: Uint8ArrayBuffer,
        label: string,
        info: Uint8ArrayBuffer,
        bytes: number
    ) => Promise<Uint8ArrayBuffer>;
}

/**
 * Curve of DHKEM(P-256, HKDF-SHA256).
 */
export const HPKE_CURVE: Curve = 'p256';
/**
 * The suite's AEAD, written out rather than taken from the default encryption, which could change.
 */
export const HPKE_ENCRYPTION: Encryption = {
    cipher: Ciphers.AES,
    size: Sizes.KEY_256,
    mode: Modes.GCM,
};

const NO_BYTES = new Uint8Array(0);
/**
 * Output size of HMAC-SHA256, and so the most `labeledExpand` derives.
 */
const HASH_BYTES = 32;
/**
 * Size of the shared secret, and of an AES-256 key. All of the hash's output.
 */
const KEY_BYTES = HASH_BYTES;
const NONCE_BYTES = 12;
/**
 * HKDF's salt when there is none: a hash's length of zeros.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc5869#section-2.2}
 */
const NO_SALT = new Uint8Array(HASH_BYTES);

const MODE_BASE = new Uint8Array([0]);
const VERSION_LABEL = decode('HPKE-v1');

/* eslint-disable @typescript-eslint/no-magic-numbers -- The suite's identifiers, each two bytes */
/**
 * DHKEM(P-256, HKDF-SHA256).
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc9180#section-7.1}
 */
const KEM_ID = new Uint8Array([0x00, 0x10]);
/**
 * HKDF-SHA256.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc9180#section-7.2}
 */
const KDF_ID = new Uint8Array([0x00, 0x01]);
/**
 * AES-256-GCM.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc9180#section-7.3}
 */
const AEAD_ID = new Uint8Array([0x00, 0x02]);
/* eslint-enable @typescript-eslint/no-magic-numbers */

const KEM_SUITE_ID = concatBytes(decode('KEM'), KEM_ID);
const HPKE_SUITE_ID = concatBytes(decode('HPKE'), KEM_ID, KDF_ID, AEAD_ID);

/**
 * RFC 9180's `LabeledExtract` and `LabeledExpand` for one of its two suite IDs, on HMAC-SHA256.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc9180#section-4}
 *
 * @param hmac - the build's HMAC
 * @param suiteId - which part of HPKE the keys are for
 * @returns both functions
 */
const labeledHkdf = (hmac: HmacFunction, suiteId: Uint8ArrayBuffer): LabeledHkdf => ({
    labeledExtract: async (salt, label, ikm) =>
        hmac({ secret: salt, data: concatBytes(VERSION_LABEL, suiteId, decode(label), ikm) }),
    // One block of HKDF, enough for every key here, is an HMAC of the info and the block's number, 1
    // https://www.rfc-editor.org/rfc/rfc5869#section-2.3
    labeledExpand: async (prk, label, info, bytes) => {
        const labeledInfo = [
            // The length, in two bytes
            new Uint8Array([0, bytes]),
            VERSION_LABEL,
            suiteId,
            decode(label),
            info,
        ];
        const block = await hmac({
            secret: prk,
            data: concatBytes(...labeledInfo, new Uint8Array([1])),
        });
        return block.subarray(0, bytes);
    },
});

/**
 * RFC 9180's `ExtractAndExpand`: the KEM's shared secret from ECDH's. Both public keys go in, so the secret is only for
 * this ephemeral key and this receiver.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc9180#section-4.1}
 *
 * @param hmac - the build's HMAC
 * @param dh - ECDH shared secret
 * @param enc - ephemeral public key, uncompressed
 * @param recipientPublicKey - receiver's public key, uncompressed
 * @returns shared secret
 */
const extractAndExpand = async (
    hmac: HmacFunction,
    dh: Uint8ArrayBuffer,
    enc: Uint8ArrayBuffer,
    recipientPublicKey: Uint8ArrayBuffer
): Promise<Uint8ArrayBuffer> => {
    const { labeledExpand, labeledExtract } = labeledHkdf(hmac, KEM_SUITE_ID);
    const prk = await labeledExtract(NO_SALT, 'eae_prk', dh);
    const kemContext = concatBytes(enc, recipientPublicKey);
    return labeledExpand(prk, 'shared_secret', kemContext, KEY_BYTES);
};

/**
 * RFC 9180's `Encap`, the sender's side of the KEM, given the ephemeral key it is to use.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc9180#section-4.1}
 *
 * @param hmac - the build's HMAC
 * @param ephemeral - ephemeral key, never used for another message
 * @param recipientPublicKey - receiver's public key, uncompressed
 * @returns `enc`, which the receiver needs, and the shared secret
 * @rejects {IsoCryptoInputError} for a public key that isn't a point on the curve
 */
export const encapsulate = async (
    hmac: HmacFunction,
    ephemeral: EcdhParty,
    recipientPublicKey: Uint8ArrayBuffer
): Promise<{ enc: Uint8ArrayBuffer; sharedSecret: Uint8ArrayBuffer }> => {
    const enc = ephemeral.getPublicKey('uncompressed');
    const dh = await ephemeral.computeSecret(recipientPublicKey);
    return { enc, sharedSecret: await extractAndExpand(hmac, dh, enc, recipientPublicKey) };
};

/**
 * RFC 9180's `Decap`, the receiver's side of the KEM.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc9180#section-4.1}
 *
 * @param hmac - the build's HMAC
 * @param recipient - receiver's key
 * @param enc - ephemeral public key, uncompressed, already found to be a point on the curve
 * @returns the shared secret
 */
export const decapsulate = async (
    hmac: HmacFunction,
    recipient: EcdhParty,
    enc: Uint8ArrayBuffer
): Promise<Uint8ArrayBuffer> => {
    const dh = await recipient.computeSecret(enc);
    return extractAndExpand(hmac, dh, enc, recipient.getPublicKey('uncompressed'));
};

/**
 * RFC 9180's `KeySchedule` in base mode, which has no pre-shared key. Its nonce for the first message, the only one
 * here, is the base nonce as it is.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc9180#section-5.1}
 *
 * @param hmac - the build's HMAC
 * @param sharedSecret - the KEM's shared secret
 * @param info - HPKE's `info`
 * @returns AES key and nonce, for one message
 */
export const keySchedule = async (
    hmac: HmacFunction,
    sharedSecret: Uint8ArrayBuffer,
    info: Uint8ArrayBuffer
): Promise<{ key: Uint8ArrayBuffer; nonce: Uint8ArrayBuffer }> => {
    const { labeledExpand, labeledExtract } = labeledHkdf(hmac, HPKE_SUITE_ID);
    const [pskIdHash, infoHash, secret] = await Promise.all([
        labeledExtract(NO_SALT, 'psk_id_hash', NO_BYTES),
        labeledExtract(NO_SALT, 'info_hash', info),
        labeledExtract(sharedSecret, 'secret', NO_BYTES),
    ]);
    const context = concatBytes(MODE_BASE, pskIdHash, infoHash);
    const [key, nonce] = await Promise.all([
        labeledExpand(secret, 'key', context, KEY_BYTES),
        labeledExpand(secret, 'base_nonce', context, NONCE_BYTES),
    ]);
    return { key, nonce };
};
