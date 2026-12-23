import type { InputText, Uint8ArrayBuffer } from '#internal/iso/lib/types.js';

/**
 * @import { IsoCryptoDecryptionError, IsoCryptoInputError } from '#internal/iso/lib/errors.js'
 */

/**
 * Encrypt a message that only the holder of a private key can read, given nothing but their public key.
 *
 * It says nothing about who sent it: anyone with the public key can seal a message, so sign it too, with `signEd25519`,
 * if the receiver needs to know. Nor does it stop a message from
 * being delivered twice.
 *
 * Each message has a key pair of its own, whose private key is dropped once the message is sealed, so not even the
 * sender can open it again.
 *
 * The result is a version byte, `0x01`, then the output of HPKE (RFC 9180) in base mode with DHKEM(P-256, HKDF-SHA256),
 * HKDF-SHA256 and AES-256-GCM: the 65 byte `enc`, then the ciphertext and its 16 byte tag. HPKE's `info` is the version
 * byte followed by the `info` option, and its `aad` is empty.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc9180}
 *
 * @param params - required parameters
 * @param params.data - data to encrypt
 * @param params.publicKey - receiver's public key, on the p256 curve
 * @param [options] - optional
 * @param [options.info] - what the message is for, which the receiver must give too
 * @returns sealed message, 82 bytes longer than the data
 * @rejects {IsoCryptoInputError} for a public key that isn't a compressed or uncompressed key of p256, or isn't a point
 * on it
 */
export declare const seal: (
    params: {
        /**
         * Data to encrypt.
         */
        data: InputText;
        /**
         * Receiver's public key, on the p256 curve, as `generateEccPublicKey` returns it.
         */
        publicKey: InputText;
    },
    options?: {
        /**
         * What the message is for, such as the name and version of a protocol, and an ID both sides know. It is not
         * part of the output, but `open` rejects unless given the same value. Empty by default.
         */
        info?: InputText | undefined;
    }
) => Promise<Uint8ArrayBuffer>;

/**
 * Decrypt a message from `seal`.
 *
 * @param params - required parameters
 * @param params.sealed - sealed message. See output of `seal`
 * @param params.privateKey - receiver's private key, on the p256 curve
 * @param [options] - optional
 * @param [options.info] - the `info` the message was sealed with
 * @returns decrypted data
 * @rejects {IsoCryptoDecryptionError} for anything but a message sealed for this key and `info`, whichever part of it is
 * wrong, and for text that isn't valid in its encoding
 * @rejects {IsoCryptoInputError} for a private key outside the curve's range
 */
export declare const open: (
    params: {
        /**
         * Sealed message. See output of `seal`.
         */
        sealed: InputText;
        /**
         * Receiver's private key, on the p256 curve, whose public key the message was sealed for.
         */
        privateKey: InputText;
    },
    options?: {
        /**
         * The `info` the message was sealed with. Empty by default.
         */
        info?: InputText | undefined;
    }
) => Promise<Uint8ArrayBuffer>;
