import type { InputText } from 'iso-crypto';
import type * as Derive from '#derive';
import type * as Ecc from '#ecc';
import type * as Encrypt from '#encrypt';
import type * as Hash from '#hash';
import type * as Hmac from '#hmac';
import type * as Random from '#random';
import { runInNewContext } from 'node:vm';
import { expectTypeOf } from 'expect-type';
import { stub, verifyAndRestore } from 'sinon';
import { expect } from '@leyman/expect';
import * as IsoCrypto from 'iso-crypto';
import { IsoCryptoDecryptionError, IsoCryptoError, IsoCryptoInputError } from 'iso-crypto';
import * as Legacy from 'iso-crypto/unsafe-legacy-errors';
import { afterEach, beforeEach, suite, test } from 'mocha-chain';
import * as BrowserDerive from '#internal/iso/derive/browser.js';
import * as NodeDerive from '#internal/iso/derive/node.js';
import * as BrowserEcc from '#internal/iso/ecc/browser.js';
import * as NodeEcc from '#internal/iso/ecc/node.js';
import * as BrowserEd25519 from '#internal/iso/ed25519/browser.js';
import * as NodeEd25519 from '#internal/iso/ed25519/node.js';
import * as BrowserEncrypt from '#internal/iso/encrypt/browser.js';
import * as NodeEncrypt from '#internal/iso/encrypt/node.js';
import * as BrowserHash from '#internal/iso/hash/browser.js';
import * as NodeHash from '#internal/iso/hash/node.js';
import * as BrowserHmac from '#internal/iso/hmac/browser.js';
import * as NodeHmac from '#internal/iso/hmac/node.js';
import { legacyError, ownError } from '#internal/iso/lib/errors.js';
import { unsafeLegacyErrors, unsafeLegacyVerifyHmac } from '#internal/iso/lib/legacy-errors.js';
import * as BrowserRandom from '#internal/iso/random/browser.js';
import * as NodeRandom from '#internal/iso/random/node.js';
import * as BrowserSeal from '#internal/iso/seal/browser.js';
import * as NodeSeal from '#internal/iso/seal/node.js';

/**
 * Functions both builds share, rather than one of each.
 */
const common = {
    compressEccPublicKey: IsoCrypto.compressEccPublicKey,
    decode: IsoCrypto.decode,
    decodeObject: IsoCrypto.decodeObject,
    decompressEccPublicKey: IsoCrypto.decompressEccPublicKey,
    encode: IsoCrypto.encode,
    encodeObject: IsoCrypto.encodeObject,
};

interface Build {
    common: typeof common;
    derive: typeof Derive;
    ecc: typeof Ecc;
    encrypt: typeof Encrypt;
    hash: typeof Hash;
    hmac: typeof Hmac;
    random: typeof Random;
}
type BuildName = 'Browser' | 'Node';

const builds: Readonly<Record<BuildName, Build>> = {
    Browser: {
        common,
        derive: BrowserDerive,
        ecc: BrowserEcc,
        encrypt: BrowserEncrypt,
        hash: BrowserHash,
        hmac: BrowserHmac,
        random: BrowserRandom,
    },
    Node: {
        common,
        derive: NodeDerive,
        ecc: NodeEcc,
        encrypt: NodeEncrypt,
        hash: NodeHash,
        hmac: NodeHmac,
        random: NodeRandom,
    },
};

/**
 * A build whose functions throw iso-crypto 3's errors, as `iso-crypto/unsafe-legacy-errors` does.
 *
 * @param build - build to wrap
 * @returns the same build, with every function wrapped
 */
const legacyBuild = (build: Build): Build =>
    Object.fromEntries(
        Object.entries(build).map(([name, methods]) => [
            name,
            Object.fromEntries(
                Object.entries(methods as Record<string, (...args: never[]) => unknown>).map(
                    ([method, fn]) => [method, unsafeLegacyErrors(fn)]
                )
            ),
        ])
    ) as unknown as Build;

/**
 * An error a failure is expected to have, by class and properties.
 */
interface ErrorMatcher {
    type: abstract new (...args: never[]) => Error;
    properties: Readonly<Record<string, string>>;
}

/**
 * What a build gives for a failure: the platform's error as the cause, which iso-crypto 3 threw, or no cause, when
 * iso-crypto finds the failure itself, and the error iso-crypto 3 threw instead.
 */
type Outcome = { readonly cause: ErrorMatcher } | { readonly legacy: ErrorMatcher };

const platform = (type: ErrorMatcher['type'], properties: ErrorMatcher['properties']): Outcome => ({
    cause: { type, properties },
});
const own = (type: ErrorMatcher['type'], properties: ErrorMatcher['properties']): Outcome => ({
    legacy: { type, properties },
});
const both = (outcome: Outcome): Readonly<Record<BuildName, Outcome>> => ({
    Browser: outcome,
    Node: outcome,
});
const operationError = platform(DOMException, { name: 'OperationError' });

interface Failure {
    name: string;
    error: typeof IsoCryptoDecryptionError | typeof IsoCryptoInputError;
    message: string;
    run: (build: Build) => unknown;
    outcomes: Readonly<Record<BuildName, Outcome>>;
}

const secret = 'Holy Grail';
const gcm = { cipher: 'AES', size: 256, mode: 'GCM' } as const;
const cbc = { cipher: 'AES', size: 256, mode: 'CBC' } as const;
const ctr = { cipher: 'AES', size: 256, mode: 'CTR' } as const;

const p256Order = 0xffffffff_00000000_ffffffff_ffffffff_bce6faad_a7179e84_f3b9cac2_fc632551n;
const p256Key = (key: bigint) =>
    ({ text: key.toString(16).padStart(64, '0'), encoding: 'hex' }) as const;
const privateKey = Uint8Array.from({ length: 32 }, () => 1);
const publicKey = IsoCrypto.generateEccPublicKey(new Uint8Array([7]));
// No point on P-256 has x = 1
const offCurveKey = IsoCrypto.decode({ text: `02${'1'.padStart(64, '0')}`, encoding: 'hex' });
const uncompressedOffCurveKey = IsoCrypto.decode({
    text: `04${'1'.padStart(128, '0')}`,
    encoding: 'hex',
});

const notAPublicKey = 'Public key is not a compressed or uncompressed key for the curve';
const hybridKey =
    'Public key is in hybrid form (prefix 06 or 07), which iso-crypto does not support: give it compressed or ' +
    'uncompressed';
/**
 * `publicKey` in hybrid form: uncompressed, with 06 or 07 for the parity of y in place of the prefix 04.
 *
 * @param parity - parity of y the prefix gives
 * @returns hybrid public key
 */
const hybrid = (parity: 'right' | 'wrong'): Uint8Array<ArrayBuffer> => {
    const key = IsoCrypto.decompressEccPublicKey(publicKey);
    const odd = key.at(-1)! % 2;
    key[0] = 6 + (parity === 'right' ? odd : 1 - odd);
    return key;
};
const hybridPublicKey = hybrid('right');
const wrongParityHybridPublicKey = hybrid('wrong');
const offCurveHybridKey = IsoCrypto.decode({
    text: `06${'1'.padStart(128, '0')}`,
    encoding: 'hex',
});

/**
 * A copy of bytes that claims, with a `byteLength` of its own, to be 64 long, which the platform doesn't read.
 *
 * @param bytes - bytes to copy
 * @returns copy
 */
const withByteLength = (bytes: Uint8Array<ArrayBuffer>) =>
    Object.defineProperty(new Uint8Array(bytes), 'byteLength', { value: 64 });
/**
 * Bytes that claim to be 64 long, which the platform doesn't read.
 */
class ShortBytes extends Uint8Array<ArrayBuffer> {
    public override get byteLength(): number {
        return 64;
    }
}
/**
 * Bytes that claim another buffer than their own, which the platform doesn't read.
 */
class OtherBuffer extends Uint8Array {
    public override get buffer(): ArrayBuffer {
        return new ArrayBuffer(this.length);
    }
}
/**
 * Bytes whose buffer was transferred away, as `postMessage` does.
 *
 * @returns bytes of a detached buffer
 */
const detached = (): Uint8Array<ArrayBuffer> => {
    const bytes = new Uint8Array(4);
    structuredClone(bytes.buffer, { transfer: [bytes.buffer] });
    return bytes;
};

/**
 * An object whose property gives one value the first time it is read, and another every time after, as a getter can.
 *
 * @param properties - the object's other properties
 * @param key - property that changes
 * @param first - value of the first read
 * @param then - value of every read after
 * @returns the object
 */
const changing = (properties: object, key: string, first: unknown, then: unknown): never => {
    let isRead = false;
    return Object.defineProperty({ ...properties }, key, {
        enumerable: true,
        get: () => {
            const value = isRead ? then : first;
            isRead = true;
            return value;
        },
    }) as never;
};

const tamperedGcm = async (build: Build, alter: (encrypted: Uint8Array) => void) => {
    const { encrypted, iv } = await build.encrypt.encrypt(
        { data: 'Rosslyn Chapel', secret },
        { encryption: gcm }
    );
    alter(encrypted);
    return build.encrypt.decrypt({ encrypted, iv, secret }, { encryption: gcm });
};

const gcmFailed =
    'AES-256-GCM content failed authentication: the content, IV, secret or additional data differ from what was ' +
    'encrypted';
const gcmRejected: Readonly<Record<BuildName, Outcome>> = {
    Browser: operationError,
    Node: platform(Error, { message: 'Unsupported state or unable to authenticate data' }),
};
const invalidPrivateKey =
    "Private key is not valid for the p256 curve: it must be from 1 up to the curve's order";
const privateKeyRejected: Readonly<Record<BuildName, Outcome>> = {
    Browser: own(RangeError, { message: 'Private key is not valid for specified curve.' }),
    Node: platform(RangeError, { code: 'ERR_CRYPTO_INVALID_KEYTYPE' }),
};
const publicKeyRejectedByNode = platform(Error, { code: 'ERR_CRYPTO_ECDH_INVALID_PUBLIC_KEY' });

// Messages for an option outside its type, as untyped code or a cast passes it
const invalidHash =
    "Hash must be 'raw', { algorithm: 'SHA1' } or { algorithm: 'SHA2', size: 256, 384 or 512 }";
const invalidHashAlgorithm =
    "Hash must be { algorithm: 'SHA1' } or { algorithm: 'SHA2', size: 256, 384 or 512 }";
const invalidEncryption =
    "Encryption must be { cipher: 'AES', mode: 'CBC' or 'CTR', size: 128, 192 or 256 } " +
    "or { cipher: 'AES', mode: 'GCM', size: 128 or 256 }";
const invalidCurve = "Curve must be 'p256', 'p384' or 'p521'";
const invalidEncoding = "Encoding must be 'base64', 'base64url', 'hex' or 'utf8'";
const invalidInput =
    "Input must be a string, a Uint8Array, { text: string, encoding: 'base64', 'base64url', 'hex' or 'utf8' } " +
    "or { text: Uint8Array, encoding: 'raw' }";
const invalidOption = both(own(TypeError, {}));
const sharedBytes =
    'Input bytes must not be backed by a SharedArrayBuffer, which Web Crypto refuses';
const resizableBytes =
    'Input bytes must not be backed by a resizable ArrayBuffer, which Web Crypto refuses';
const detachedBytes =
    'Input bytes must not be backed by a detached ArrayBuffer, which has no bytes left to read';

const loneSurrogate =
    'Text has a lone surrogate, which has no UTF-8. To read it as iso-crypto 4 did, with U+FFFD in its place, pass ' +
    "{ text, encoding: 'unsafe-lossy-utf8' }";
const notUtf8 =
    "Bytes are not valid UTF-8. Encode raw bytes as 'hex' or 'base64', or as 'unsafe-lossy-utf8' for text with U+FFFD " +
    'in place of what is not valid, as iso-crypto 4 gave';

const looseBase64 =
    'Text is not valid base64 or base64url: it has the wrong padding, or bits left over after its last byte that are ' +
    "not zero. To read it as iso-crypto 4 did, pass { text, encoding: 'unsafe-loose-base64' }";

const looseHex =
    'Hex text has an odd number of characters, so part of it is missing. To read it as iso-crypto 4 did, with a 0 ' +
    "before it, pass { text, encoding: 'unsafe-loose-hex' }";

const noIterations =
    'PBKDF2 needs iterations, and the same number each time you derive the key. 600_000 gives the keys iso-crypto 4 ' +
    'derived without a number';
const infoWithPbkdf2 = 'info is only for HKDF: PBKDF2 does not use it, so leave it out';
const iterationsWithHkdf = 'iterations is only for PBKDF2: HKDF does not use it, so leave it out';
const emptySecret =
    'The secret must not be empty. To use an empty one as iso-crypto 4 did, pass the option unsafeEmptySecret: true.';
const shortKey =
    'AES-256-CTR needs a 32 byte key, got 1. Derive one with `deriveKey`, or hash the secret. To fit the key as ' +
    'iso-crypto 4 did, pass the option unsafeFitKey: true.';
const shortHash =
    'AES-256-CBC needs a 32 byte key, but the hash is only 20 bytes. Use a longer hash. To fit the key as iso-crypto ' +
    '4 did, pass the option unsafeFitKey: true.';
const fitWithGcm =
    'unsafeFitKey is only for AES-CBC and AES-CTR: AES-GCM always needs a key of its own size';

/**
 * Every kind of failure, and what each build throws for it.
 */
const failures: readonly Failure[] = [
    {
        name: 'Text with a lone surrogate',
        error: IsoCryptoInputError,
        message: loneSurrogate,
        run: build => build.common.decode({ text: 'a\u{D800}b', encoding: 'utf8' }),
        outcomes: both(own(TypeError, { message: loneSurrogate })),
    },
    {
        name: 'A secret with a lone surrogate',
        error: IsoCryptoInputError,
        message: loneSurrogate,
        run: async build => build.encrypt.encrypt({ data: 'data', secret: `${secret}\u{DC00}` }),
        outcomes: both(own(TypeError, { message: loneSurrogate })),
    },
    {
        name: 'Bytes that are not UTF-8',
        error: IsoCryptoInputError,
        message: notUtf8,
        run: build => build.common.encode(new Uint8Array([97, 255])),
        outcomes: both(own(TypeError, { message: notUtf8 })),
    },
    {
        name: 'Bytes that are not UTF-8, given as hex',
        error: IsoCryptoInputError,
        message: notUtf8,
        run: build => build.common.encode({ text: 'ff', encoding: 'hex' }, 'utf8'),
        outcomes: both(own(TypeError, { message: notUtf8 })),
    },
    {
        name: 'Bytes that are not UTF-8, in an object',
        error: IsoCryptoInputError,
        message: notUtf8,
        // The first two bytes of a character of three
        run: build => build.common.encodeObject({ key: new Uint8Array([0xe2, 0x82]) }),
        outcomes: both(own(TypeError, { message: notUtf8 })),
    },
    {
        name: 'Hex text with characters other than 0-9 and a-f',
        error: IsoCryptoInputError,
        message: 'Hex text contains characters other than 0-9 and a-f',
        run: async build => build.hash.hash({ text: 'zz', encoding: 'hex' }),
        outcomes: both(own(TypeError, {})),
    },
    {
        name: 'Text that is not base64',
        error: IsoCryptoInputError,
        message: 'Text is not valid base64 or base64url',
        run: async build => build.hash.hash({ text: 'a', encoding: 'base64' }),
        outcomes: both(platform(DOMException, { name: 'InvalidCharacterError' })),
    },
    {
        name: 'Base64 with too much padding',
        error: IsoCryptoInputError,
        message: looseBase64,
        run: build => build.common.decode({ text: 'q8E==', encoding: 'base64' }),
        outcomes: both(own(TypeError, { message: looseBase64 })),
    },
    {
        name: 'A base64 secret with leftover bits',
        error: IsoCryptoInputError,
        message: looseBase64,
        run: async build =>
            build.hmac.hmac({ data: 'data', secret: { text: 'q8F=', encoding: 'base64' } }),
        outcomes: both(own(TypeError, { message: looseBase64 })),
    },
    {
        name: 'Text that is not base64, read loosely',
        error: IsoCryptoInputError,
        message: 'Text is not valid base64 or base64url',
        run: async build => build.hash.hash({ text: 'a', encoding: 'unsafe-loose-base64' }),
        outcomes: both(platform(DOMException, { name: 'InvalidCharacterError' })),
    },
    {
        name: 'Hex of odd length',
        error: IsoCryptoInputError,
        message: looseHex,
        run: async build =>
            build.hmac.hmac({ data: 'data', secret: { text: 'abc', encoding: 'hex' } }),
        outcomes: both(own(TypeError, { message: looseHex })),
    },
    {
        name: 'Loose hex to encode with',
        error: IsoCryptoInputError,
        message: invalidEncoding,
        run: build => build.common.encode('data', 'unsafe-loose-hex' as never),
        outcomes: invalidOption,
    },
    {
        name: 'Loose base64 to encode with',
        error: IsoCryptoInputError,
        message: invalidEncoding,
        run: build => build.common.encode('data', 'unsafe-loose-base64' as never),
        outcomes: invalidOption,
    },
    {
        name: 'Loose base64 to encode an empty object with',
        error: IsoCryptoInputError,
        message: invalidEncoding,
        run: build => build.common.encodeObject({}, 'unsafe-loose-base64' as never),
        outcomes: invalidOption,
    },
    {
        name: 'A raw key too short for CTR',
        error: IsoCryptoInputError,
        message: shortKey,
        run: async build =>
            build.encrypt.encrypt(
                { data: 'data', secret: new Uint8Array([1]) },
                { encryption: ctr, hash: 'raw' }
            ),
        outcomes: both(own(RangeError, { message: shortKey })),
    },
    {
        name: 'A hash too short for CBC',
        error: IsoCryptoInputError,
        message: shortHash,
        run: async build =>
            build.encrypt.decrypt(
                { encrypted: new Uint8Array(16), iv: new Uint8Array(16), secret },
                { encryption: cbc, hash: { algorithm: 'SHA1' } }
            ),
        outcomes: both(own(RangeError, { message: shortHash })),
    },
    {
        name: 'unsafeFitKey with GCM',
        error: IsoCryptoInputError,
        message: fitWithGcm,
        run: async build => build.encrypt.encrypt({ data: 'data', secret }, { unsafeFitKey: true }),
        outcomes: both(own(TypeError, { message: fitWithGcm })),
    },
    {
        name: 'unsafeFitKey that is not a boolean',
        error: IsoCryptoInputError,
        message: 'unsafeFitKey must be a boolean or undefined',
        run: async build =>
            build.encrypt.encrypt(
                { data: 'data', secret },
                { encryption: ctr, unsafeFitKey: 'false' as never }
            ),
        outcomes: invalidOption,
    },
    {
        name: 'Additional data outside GCM',
        error: IsoCryptoInputError,
        message: 'AES-CBC does not authenticate additional data, only GCM does',
        run: async build =>
            build.encrypt.encrypt(
                { data: 'data', secret },
                { encryption: cbc, additionalData: 'id' }
            ),
        outcomes: both(own(TypeError, {})),
    },
    {
        name: 'A key size that is not a multiple of 8',
        error: IsoCryptoInputError,
        message: 'Key size must be a positive multiple of 8 bits, got 12',
        run: async build =>
            build.derive.deriveKey({ secret, salt: 'salt' }, { iterations: 1, size: 12 }),
        outcomes: both(own(RangeError, {})),
    },
    {
        name: 'No PBKDF2 iterations',
        error: IsoCryptoInputError,
        message: 'PBKDF2 iterations must be a positive integer, got 0',
        run: async build => build.derive.deriveKey({ secret, salt: 'salt' }, { iterations: 0 }),
        outcomes: both(own(RangeError, {})),
    },
    {
        name: 'More PBKDF2 iterations than node:crypto runs',
        error: IsoCryptoInputError,
        message: 'PBKDF2 iterations must be at most 2147483647, got 2147483648',
        run: async build =>
            build.derive.deriveKey({ secret, salt: 'salt' }, { iterations: 2 ** 31 }),
        outcomes: both(own(RangeError, {})),
    },
    {
        name: 'An HKDF key longer than 255 blocks of its hash',
        error: IsoCryptoInputError,
        message: 'HKDF with SHA256 derives at most 65280 bits, got 65288',
        run: async build =>
            build.derive.deriveKey({ secret, salt: 'salt' }, { algorithm: 'HKDF', size: 65_288 }),
        outcomes: both(own(RangeError, {})),
    },
    {
        name: 'A negative number of random bytes',
        error: IsoCryptoInputError,
        message: 'Random byte count must be a whole number from 0 to 2147483647, got -1',
        run: async build => build.random.randomBytes(-1),
        outcomes: both(own(RangeError, {})),
    },
    {
        name: 'A fraction of a random byte',
        error: IsoCryptoInputError,
        message: 'Random byte count must be a whole number from 0 to 2147483647, got 4.5',
        run: async build => build.random.randomBytes(4.5),
        outcomes: both(own(RangeError, {})),
    },
    {
        name: 'A hash shorter than the GCM key',
        error: IsoCryptoInputError,
        message:
            'AES-256-GCM needs a 32 byte key, but the hash is only 20 bytes. Use a longer hash.',
        run: async build =>
            build.encrypt.encrypt(
                { data: 'data', secret },
                { encryption: gcm, hash: { algorithm: 'SHA1' } }
            ),
        outcomes: both(own(RangeError, {})),
    },
    {
        name: 'A CBC IV of the wrong size',
        error: IsoCryptoDecryptionError,
        message: 'AES-256-CBC needs a 16 byte IV, got 8',
        run: async build =>
            build.encrypt.decrypt(
                { encrypted: new Uint8Array(16), iv: new Uint8Array(8), secret },
                { encryption: cbc }
            ),
        outcomes: {
            Browser: operationError,
            Node: platform(TypeError, { code: 'ERR_CRYPTO_INVALID_IV' }),
        },
    },
    {
        name: 'A CTR IV of the wrong size',
        error: IsoCryptoDecryptionError,
        message: 'AES-256-CTR needs a 16 byte IV, got 12',
        run: async build =>
            build.encrypt.decrypt(
                { encrypted: new Uint8Array(16), iv: new Uint8Array(12), secret },
                { encryption: ctr }
            ),
        outcomes: {
            Browser: operationError,
            Node: platform(TypeError, { code: 'ERR_CRYPTO_INVALID_IV' }),
        },
    },
    {
        name: 'Encrypted hex with other characters',
        error: IsoCryptoDecryptionError,
        message: 'Hex text contains characters other than 0-9 and a-f',
        run: async build =>
            build.encrypt.decrypt({ secret, encrypted: { text: 'zz', encoding: 'hex' }, iv: '' }),
        outcomes: both(own(TypeError, {})),
    },
    {
        name: 'Encrypted hex of odd length, for ECC',
        error: IsoCryptoDecryptionError,
        message: looseHex,
        run: async build =>
            build.ecc.eccDecrypt({
                privateKey,
                publicKey,
                encrypted: { text: 'abc', encoding: 'hex' },
                iv: new Uint8Array(12),
            }),
        outcomes: both(own(TypeError, { message: looseHex })),
    },
    {
        name: 'An IV that is not base64',
        error: IsoCryptoDecryptionError,
        message: 'Text is not valid base64 or base64url',
        run: async build =>
            build.encrypt.decrypt({
                secret,
                encrypted: new Uint8Array(32),
                iv: { text: '?', encoding: 'base64' },
            }),
        outcomes: both(platform(DOMException, { name: 'InvalidCharacterError' })),
    },
    {
        name: 'An encrypted message that is not text, with an unknown encoding',
        error: IsoCryptoInputError,
        message: invalidInput,
        run: async build =>
            build.encrypt.decrypt({
                secret,
                encrypted: { text: '00', encoding: 'binary' } as never,
                iv: new Uint8Array(12),
            }),
        outcomes: invalidOption,
    },
    {
        name: 'A private key out of range, with an encrypted message that is not hex',
        error: IsoCryptoInputError,
        message: invalidPrivateKey,
        run: async build =>
            build.ecc.eccDecrypt({
                publicKey,
                privateKey: new Uint8Array(32),
                encrypted: { text: 'zz', encoding: 'hex' },
                iv: new Uint8Array(12),
            }),
        outcomes: privateKeyRejected,
    },
    {
        name: 'An empty GCM IV',
        error: IsoCryptoDecryptionError,
        message: 'AES-256-GCM needs an IV of at least 1 byte, got 0',
        run: async build =>
            build.encrypt.decrypt(
                { encrypted: new Uint8Array(32), iv: new Uint8Array(0), secret },
                { encryption: gcm }
            ),
        outcomes: {
            Browser: operationError,
            Node: platform(TypeError, { code: 'ERR_CRYPTO_INVALID_IV' }),
        },
    },
    {
        name: 'A raw GCM key of the wrong size',
        error: IsoCryptoInputError,
        message:
            'AES-256-GCM needs a 32 byte key, got 16. Derive one with `deriveKey`, or hash the secret.',
        run: async build =>
            build.encrypt.encrypt(
                { data: 'data', secret: new Uint8Array(16) },
                { encryption: gcm, hash: 'raw' }
            ),
        outcomes: both(own(RangeError, {})),
    },
    {
        name: 'An empty secret for encryption',
        error: IsoCryptoInputError,
        message: emptySecret,
        run: async build => build.encrypt.encrypt({ data: 'data', secret: '' }),
        outcomes: both(own(RangeError, { message: emptySecret })),
    },
    {
        name: 'An empty secret for decryption',
        error: IsoCryptoInputError,
        message: emptySecret,
        run: async build =>
            build.encrypt.decrypt({
                encrypted: new Uint8Array(32),
                iv: new Uint8Array(12),
                secret: '',
            }),
        outcomes: both(own(RangeError, { message: emptySecret })),
    },
    {
        name: 'An empty secret for key derivation',
        error: IsoCryptoInputError,
        message: emptySecret,
        run: async build => build.derive.deriveKey({ secret: '', salt: 'salt' }, { iterations: 1 }),
        outcomes: both(own(RangeError, { message: emptySecret })),
    },
    {
        name: 'unsafeEmptySecret that is not a boolean',
        error: IsoCryptoInputError,
        message: 'unsafeEmptySecret must be a boolean or undefined',
        run: async build =>
            build.derive.deriveKey({ secret, salt: 'salt' }, {
                iterations: 1,
                unsafeEmptySecret: null,
            } as never),
        outcomes: invalidOption,
    },
    {
        name: 'An empty HMAC secret',
        error: IsoCryptoInputError,
        message: 'HMAC secret must not be empty',
        run: async build => build.hmac.verifyHmac({ data: 'data', secret: '', signature: '' }),
        outcomes: both(own(RangeError, {})),
    },
    {
        name: 'A private key of 0',
        error: IsoCryptoInputError,
        message: invalidPrivateKey,
        run: async build => build.ecc.generateEccPublicKey(p256Key(0n)),
        outcomes: privateKeyRejected,
    },
    {
        name: "A private key of the curve's order",
        error: IsoCryptoInputError,
        message: invalidPrivateKey,
        run: async build =>
            build.ecc.eccEncrypt({ data: 'data', privateKey: p256Key(p256Order), publicKey }),
        outcomes: privateKeyRejected,
    },
    {
        name: 'A compressed public key off the curve',
        error: IsoCryptoInputError,
        message: 'Public key is not a point on the curve',
        run: async build =>
            build.ecc.eccEncrypt({ privateKey, data: 'data', publicKey: offCurveKey }),
        outcomes: {
            Browser: own(Error, { message: 'Public key is not a point on the curve' }),
            Node: publicKeyRejectedByNode,
        },
    },
    {
        name: 'A public key with an unknown prefix',
        error: IsoCryptoInputError,
        message: notAPublicKey,
        run: async build =>
            build.ecc.eccDecrypt({
                privateKey,
                encrypted: new Uint8Array(32),
                iv: new Uint8Array(12),
                publicKey: offCurveKey.with(0, 5),
            }),
        outcomes: both(own(Error, { message: notAPublicKey })),
    },
    {
        name: 'An uncompressed public key off the curve',
        error: IsoCryptoInputError,
        message: 'Public key is not a point on the curve',
        run: async build =>
            build.ecc.eccEncrypt({ privateKey, data: 'data', publicKey: uncompressedOffCurveKey }),
        outcomes: {
            // Checked by iso-crypto before Web Crypto sees the key
            Browser: own(DOMException, {
                name: 'DataError',
                message: 'Public key is not a point on the curve',
            }),
            Node: publicKeyRejectedByNode,
        },
    },
    {
        name: 'A public key with the uncompressed prefix and the wrong length',
        error: IsoCryptoInputError,
        message: notAPublicKey,
        run: async build =>
            build.ecc.eccEncrypt({
                privateKey,
                data: 'data',
                publicKey: new Uint8Array([4, ...new Uint8Array(40)]),
            }),
        outcomes: both(own(Error, { message: notAPublicKey })),
    },
    {
        name: 'A public key of another curve',
        error: IsoCryptoInputError,
        // A p384 key has neither length a p256 key has
        message: notAPublicKey,
        run: async build =>
            build.ecc.eccEncrypt({
                privateKey,
                data: 'data',
                publicKey: IsoCrypto.generateEccPublicKey(new Uint8Array([7]), 'p384'),
            }),
        outcomes: both(own(Error, { message: notAPublicKey })),
    },
    {
        name: 'A public key of the uncompressed length with an unknown prefix, to compress',
        error: IsoCryptoInputError,
        message: notAPublicKey,
        run: build =>
            build.common.compressEccPublicKey(
                IsoCrypto.decompressEccPublicKey(publicKey).with(0, 0)
            ),
        outcomes: both(own(Error, { message: notAPublicKey })),
    },
    {
        name: 'A public key of the uncompressed length with an unknown prefix, to decompress',
        error: IsoCryptoInputError,
        message: notAPublicKey,
        run: build =>
            build.common.decompressEccPublicKey(
                IsoCrypto.decompressEccPublicKey(publicKey).with(0, 5)
            ),
        outcomes: both(own(Error, { message: notAPublicKey })),
    },
    {
        name: 'A public key of the uncompressed length with an unknown prefix, for ECDH',
        error: IsoCryptoInputError,
        message: notAPublicKey,
        run: async build =>
            build.ecc.eccEncrypt({
                privateKey,
                data: 'data',
                publicKey: IsoCrypto.decompressEccPublicKey(publicKey).with(0, 255),
            }),
        outcomes: both(own(Error, { message: notAPublicKey })),
    },
    {
        name: 'A public key of the compressed length with the hybrid prefix, to compress',
        error: IsoCryptoInputError,
        message: notAPublicKey,
        run: build => build.common.compressEccPublicKey(Uint8Array.from({ length: 33 }, () => 6)),
        outcomes: both(own(Error, { message: notAPublicKey })),
    },
    ...(['compressEccPublicKey', 'decompressEccPublicKey'] as const).map(
        (name): Failure => ({
            name: `An uncompressed public key with a damaged last byte, to ${name}`,
            error: IsoCryptoInputError,
            message: 'Public key is not a point on the curve',
            run: build => {
                const damaged = IsoCrypto.decompressEccPublicKey(publicKey);
                // The same parity, so it would compress to the original key
                damaged[64]! ^= 2;
                return build.common[name](damaged);
            },
            outcomes: both(own(Error, { message: 'Public key is not a point on the curve' })),
        })
    ),
    {
        name: 'A public key of neither length, to compress',
        error: IsoCryptoInputError,
        message: notAPublicKey,
        run: build => build.common.compressEccPublicKey(new Uint8Array(70)),
        outcomes: both(own(Error, { message: notAPublicKey })),
    },
    {
        name: 'A public key of neither length, to decompress',
        error: IsoCryptoInputError,
        message: notAPublicKey,
        run: build => build.common.decompressEccPublicKey(new Uint8Array(70)),
        outcomes: both(own(Error, { message: notAPublicKey })),
    },
    {
        name: 'An unknown hash name',
        error: IsoCryptoInputError,
        message: invalidHash,
        run: async build => build.hash.hash('data', { algorithm: 'MD5' } as never),
        outcomes: invalidOption,
    },
    {
        name: 'A SHA2 size that is not supported',
        error: IsoCryptoInputError,
        message: invalidHash,
        run: async build => build.hash.hash('data', { algorithm: 'SHA2', size: 224 } as never),
        outcomes: invalidOption,
    },
    {
        name: 'A SHA1 size other than 160',
        error: IsoCryptoInputError,
        message: invalidHash,
        run: async build => build.hash.hash('data', { algorithm: 'SHA1', size: 256 } as never),
        outcomes: invalidOption,
    },
    {
        name: 'An unknown hash name with a SHA2 size',
        error: IsoCryptoInputError,
        message: invalidHash,
        run: async build => build.hash.hash('data', { algorithm: 'SHA3', size: 256 } as never),
        outcomes: invalidOption,
    },
    {
        name: 'A hash of null',
        error: IsoCryptoInputError,
        message: invalidHash,
        run: async build => build.hash.hash('data', null as never),
        outcomes: invalidOption,
    },
    {
        name: 'A hash that is not an object',
        error: IsoCryptoInputError,
        message: invalidHash,
        run: async build => build.hash.hash('data', 'sha256' as never),
        outcomes: invalidOption,
    },
    {
        name: 'An HMAC hash of raw',
        error: IsoCryptoInputError,
        message: invalidHashAlgorithm,
        run: async build => build.hmac.hmac({ data: 'data', secret }, { hash: 'raw' as never }),
        outcomes: invalidOption,
    },
    {
        name: 'An unknown HMAC hash name to verify with',
        error: IsoCryptoInputError,
        message: invalidHashAlgorithm,
        run: async build =>
            build.hmac.verifyHmac(
                { secret, data: 'data', signature: '' },
                { hash: { algorithm: 'MD5' } as never }
            ),
        outcomes: invalidOption,
    },
    {
        name: 'An unknown key derivation hash name',
        error: IsoCryptoInputError,
        message: invalidHashAlgorithm,
        run: async build =>
            build.derive.deriveKey(
                { secret, salt: 'salt' },
                { algorithm: 'HKDF', hash: { algorithm: 'MD5' } as never }
            ),
        outcomes: invalidOption,
    },
    {
        name: 'A key derivation hash of null',
        error: IsoCryptoInputError,
        message: invalidHashAlgorithm,
        run: async build =>
            build.derive.deriveKey(
                { secret, salt: 'salt' },
                { hash: null as never, iterations: 1 }
            ),
        outcomes: invalidOption,
    },
    {
        name: 'HKDF info of null',
        error: IsoCryptoInputError,
        message: invalidInput,
        run: async build =>
            build.derive.deriveKey(
                { secret, salt: 'salt' },
                { algorithm: 'HKDF', info: null as never }
            ),
        outcomes: invalidOption,
    },
    {
        name: 'An unknown key derivation algorithm',
        error: IsoCryptoInputError,
        message: "Key derivation algorithm must be 'PBKDF2' or 'HKDF'",
        run: async build =>
            build.derive.deriveKey({ secret, salt: 'salt' }, { algorithm: 'scrypt' as never }),
        outcomes: invalidOption,
    },
    {
        name: 'Key derivation info with PBKDF2',
        error: IsoCryptoInputError,
        message: infoWithPbkdf2,
        run: async build =>
            build.derive.deriveKey({ secret, salt: 'salt' }, {
                info: 'a',
                iterations: 1,
            } as never),
        outcomes: both(own(TypeError, { message: infoWithPbkdf2 })),
    },
    {
        name: 'Key derivation info of null, with PBKDF2',
        error: IsoCryptoInputError,
        message: infoWithPbkdf2,
        run: async build =>
            build.derive.deriveKey({ secret, salt: 'salt' }, {
                info: null,
                iterations: 1,
            } as never),
        outcomes: invalidOption,
    },
    {
        name: 'Key derivation iterations with HKDF',
        error: IsoCryptoInputError,
        message: iterationsWithHkdf,
        run: async build =>
            build.derive.deriveKey({ secret, salt: 'salt' }, {
                algorithm: 'HKDF',
                iterations: 600_000,
            } as never),
        outcomes: both(own(TypeError, { message: iterationsWithHkdf })),
    },
    {
        name: 'Key derivation iterations of null, with HKDF',
        error: IsoCryptoInputError,
        message: iterationsWithHkdf,
        run: async build =>
            build.derive.deriveKey({ secret, salt: 'salt' }, {
                algorithm: 'HKDF',
                iterations: null,
            } as never),
        outcomes: invalidOption,
    },
    {
        name: 'Key derivation size of null, with HKDF',
        error: IsoCryptoInputError,
        message: 'Key size must be a positive multiple of 8 bits, got a value of type object',
        run: async build =>
            build.derive.deriveKey(
                { secret, salt: 'salt' },
                { algorithm: 'HKDF', size: null as never }
            ),
        outcomes: both(own(RangeError, {})),
    },
    {
        name: 'A key size that is not a number',
        error: IsoCryptoInputError,
        message: 'Key size must be a positive multiple of 8 bits, got a value of type string',
        run: async build =>
            build.derive.deriveKey(
                { secret, salt: 'salt' },
                { iterations: 1, size: '256' as never }
            ),
        outcomes: both(own(RangeError, {})),
    },
    {
        name: 'Key derivation without options',
        error: IsoCryptoInputError,
        message: noIterations,
        run: async build => build.derive.deriveKey({ secret, salt: 'salt' }, undefined as never),
        outcomes: both(own(TypeError, { message: noIterations })),
    },
    {
        name: 'PBKDF2 without iterations',
        error: IsoCryptoInputError,
        message: noIterations,
        run: async build =>
            build.derive.deriveKey({ secret, salt: 'salt' }, {
                algorithm: 'PBKDF2',
                iterations: undefined,
            } as never),
        outcomes: both(own(TypeError, { message: noIterations })),
    },
    {
        name: 'PBKDF2 iterations of null',
        error: IsoCryptoInputError,
        message: 'PBKDF2 iterations must be a positive integer, got a value of type object',
        run: async build =>
            build.derive.deriveKey({ secret, salt: 'salt' }, { iterations: null as never }),
        outcomes: both(own(RangeError, {})),
    },
    {
        name: 'PBKDF2 iterations that are not a number',
        error: IsoCryptoInputError,
        message: 'PBKDF2 iterations must be a positive integer, got a value of type bigint',
        run: async build =>
            build.derive.deriveKey({ secret, salt: 'salt' }, { iterations: 1000n as never }),
        outcomes: both(own(RangeError, {})),
    },
    {
        name: 'A number of random bytes that is not a number',
        error: IsoCryptoInputError,
        message:
            'Random byte count must be a whole number from 0 to 2147483647, got a value of type string',
        run: async build => build.random.randomBytes('16' as never),
        outcomes: both(own(RangeError, {})),
    },
    {
        name: 'An unknown encryption mode',
        error: IsoCryptoInputError,
        message: invalidEncryption,
        run: async build =>
            build.encrypt.encrypt(
                { data: 'data', secret },
                { encryption: { cipher: 'AES', size: 256, mode: 'ECB' } as never }
            ),
        outcomes: invalidOption,
    },
    {
        name: 'A 192-bit GCM key',
        error: IsoCryptoInputError,
        message: invalidEncryption,
        run: async build =>
            build.encrypt.encrypt(
                { data: 'data', secret },
                { encryption: { cipher: 'AES', size: 192, mode: 'GCM' } as never }
            ),
        outcomes: invalidOption,
    },
    {
        name: 'An unknown cipher',
        error: IsoCryptoInputError,
        message: invalidEncryption,
        run: async build =>
            build.encrypt.decrypt(
                { encrypted: new Uint8Array(16), iv: new Uint8Array(16), secret },
                { encryption: { cipher: 'DES', size: 256, mode: 'CBC' } as never }
            ),
        outcomes: invalidOption,
    },
    {
        name: 'An unknown hash name to fit an encryption key',
        error: IsoCryptoInputError,
        message: invalidHash,
        run: async build =>
            build.encrypt.decrypt(
                { encrypted: new Uint8Array(32), iv: new Uint8Array(12), secret },
                { hash: { algorithm: 'MD5' } as never }
            ),
        outcomes: invalidOption,
    },
    {
        name: 'An unknown curve to generate a private key on',
        error: IsoCryptoInputError,
        message: invalidCurve,
        run: async build => build.ecc.generateEccPrivateKey('secp256k1' as never),
        outcomes: invalidOption,
    },
    {
        name: 'An unknown curve to generate a public key on',
        error: IsoCryptoInputError,
        message: invalidCurve,
        run: async build => build.ecc.generateEccPublicKey(privateKey, 'p224' as never),
        outcomes: invalidOption,
    },
    {
        name: 'An unknown curve to encrypt on',
        error: IsoCryptoInputError,
        message: invalidCurve,
        run: async build =>
            build.ecc.eccEncrypt(
                { data: 'data', privateKey, publicKey },
                { curve: 'P-256' as never }
            ),
        outcomes: invalidOption,
    },
    {
        name: 'An unknown ECDH encryption',
        error: IsoCryptoInputError,
        message: invalidEncryption,
        run: async build =>
            build.ecc.eccDecrypt(
                { privateKey, publicKey, encrypted: new Uint8Array(16), iv: new Uint8Array(16) },
                { encryption: { cipher: 'AES', size: 512, mode: 'CTR' } as never }
            ),
        outcomes: invalidOption,
    },
    {
        name: 'An unknown curve to decrypt on',
        error: IsoCryptoInputError,
        message: invalidCurve,
        run: async build =>
            build.ecc.eccDecrypt(
                { privateKey, publicKey, encrypted: new Uint8Array(16), iv: new Uint8Array(16) },
                { curve: 'P-256' as never }
            ),
        outcomes: invalidOption,
    },
    {
        name: 'An ECDH encryption of null',
        error: IsoCryptoInputError,
        message: invalidEncryption,
        run: async build =>
            build.ecc.eccEncrypt(
                { data: 'data', privateKey, publicKey },
                { encryption: null as never }
            ),
        outcomes: invalidOption,
    },
    {
        name: 'An ECDH encryption of null to decrypt with',
        error: IsoCryptoInputError,
        message: invalidEncryption,
        run: async build =>
            build.ecc.eccDecrypt(
                { privateKey, publicKey, encrypted: new Uint8Array(16), iv: new Uint8Array(16) },
                { encryption: null as never }
            ),
        outcomes: invalidOption,
    },
    {
        name: 'A curve that only converts to a known name',
        error: IsoCryptoInputError,
        message: invalidCurve,
        run: async build => build.ecc.generateEccPrivateKey(['p256'] as never),
        outcomes: invalidOption,
    },
    {
        name: 'An unknown curve to compress a public key for',
        error: IsoCryptoInputError,
        message: invalidCurve,
        run: build => build.common.compressEccPublicKey(publicKey, 'p999' as never),
        outcomes: invalidOption,
    },
    {
        name: 'An unknown curve to decompress a public key for',
        error: IsoCryptoInputError,
        message: invalidCurve,
        run: build => build.common.decompressEccPublicKey(publicKey, {} as never),
        outcomes: invalidOption,
    },
    {
        name: 'An unknown encoding to encode with',
        error: IsoCryptoInputError,
        message: invalidEncoding,
        run: build => build.common.encode('data', 'binary' as never),
        outcomes: invalidOption,
    },
    {
        name: 'An unknown encoding to encode an empty object with',
        error: IsoCryptoInputError,
        message: invalidEncoding,
        run: build => build.common.encodeObject({}, 'raw' as never),
        outcomes: invalidOption,
    },
    {
        name: 'An unknown encoding to decode an empty object with',
        error: IsoCryptoInputError,
        message: invalidEncoding,
        run: build => build.common.decodeObject({}, 'latin1' as never),
        outcomes: invalidOption,
    },
    {
        name: 'Text with an unknown encoding',
        error: IsoCryptoInputError,
        message: invalidInput,
        run: async build => build.hash.hash({ text: 'data', encoding: 'latin1' } as never),
        outcomes: invalidOption,
    },
    {
        name: 'Text that is not a string, with an encoding',
        error: IsoCryptoInputError,
        message: invalidInput,
        run: build => build.common.decode({ text: 123, encoding: 'hex' } as never),
        outcomes: invalidOption,
    },
    {
        name: 'Text with the raw encoding',
        error: IsoCryptoInputError,
        message: invalidInput,
        run: build => build.common.decode({ text: 'data', encoding: 'raw' } as never),
        outcomes: invalidOption,
    },
    {
        name: 'Input that is not text',
        error: IsoCryptoInputError,
        message: invalidInput,
        run: async build => build.hmac.hmac({ data: 123 as never, secret }),
        outcomes: invalidOption,
    },
    {
        name: 'Input of null',
        error: IsoCryptoInputError,
        message: invalidInput,
        run: build => build.common.decode(null as never),
        outcomes: invalidOption,
    },
    {
        name: 'Params of null',
        error: IsoCryptoInputError,
        message: "encrypt's params must be an object",
        run: async build => build.encrypt.encrypt(null as never),
        outcomes: invalidOption,
    },
    {
        name: 'Params of undefined',
        error: IsoCryptoInputError,
        message: "decrypt's params must be an object",
        run: async build => build.encrypt.decrypt(undefined as never),
        outcomes: invalidOption,
    },
    {
        name: 'Options of null',
        error: IsoCryptoInputError,
        message: "encrypt's options must be an object or undefined",
        run: async build => build.encrypt.encrypt({ data: 'data', secret }, null as never),
        outcomes: invalidOption,
    },
    {
        name: 'Options of null to decrypt',
        error: IsoCryptoInputError,
        message: "decrypt's options must be an object or undefined",
        run: async build =>
            build.encrypt.decrypt(
                { encrypted: new Uint8Array(32), iv: new Uint8Array(12), secret },
                null as never
            ),
        outcomes: invalidOption,
    },
    {
        name: 'ECDH params of null',
        error: IsoCryptoInputError,
        message: "eccDecrypt's params must be an object",
        run: async build => build.ecc.eccDecrypt(null as never),
        outcomes: invalidOption,
    },
    {
        name: 'ECDH params that are not an object',
        error: IsoCryptoInputError,
        message: "eccEncrypt's params must be an object",
        run: async build => build.ecc.eccEncrypt('data' as never),
        outcomes: invalidOption,
    },
    {
        name: 'ECDH options of null',
        error: IsoCryptoInputError,
        message: "eccEncrypt's options must be an object or undefined",
        run: async build =>
            build.ecc.eccEncrypt({ data: 'data', privateKey, publicKey }, null as never),
        outcomes: invalidOption,
    },
    {
        name: 'ECDH options of null to decrypt',
        error: IsoCryptoInputError,
        message: "eccDecrypt's options must be an object or undefined",
        run: async build =>
            build.ecc.eccDecrypt(
                { privateKey, publicKey, encrypted: new Uint8Array(32), iv: new Uint8Array(12) },
                null as never
            ),
        outcomes: invalidOption,
    },
    {
        name: 'HMAC params of null',
        error: IsoCryptoInputError,
        message: "hmac's params must be an object",
        run: async build => build.hmac.hmac(null as never),
        outcomes: invalidOption,
    },
    {
        name: 'HMAC options of null',
        error: IsoCryptoInputError,
        message: "hmac's options must be an object or undefined",
        run: async build => build.hmac.hmac({ data: 'data', secret }, null as never),
        outcomes: invalidOption,
    },
    {
        name: 'HMAC params of null to verify',
        error: IsoCryptoInputError,
        message: "verifyHmac's params must be an object",
        run: async build => build.hmac.verifyHmac(null as never),
        outcomes: invalidOption,
    },
    {
        name: 'HMAC options of null to verify',
        error: IsoCryptoInputError,
        message: "verifyHmac's options must be an object or undefined",
        run: async build =>
            build.hmac.verifyHmac({ secret, data: 'data', signature: '' }, null as never),
        outcomes: invalidOption,
    },
    {
        name: 'Key derivation params of null',
        error: IsoCryptoInputError,
        message: "deriveKey's params must be an object",
        run: async build => build.derive.deriveKey(null as never, { iterations: 1 }),
        outcomes: invalidOption,
    },
    {
        name: 'Key derivation options of null',
        error: IsoCryptoInputError,
        message: "deriveKey's options must be an object or undefined",
        run: async build => build.derive.deriveKey({ secret, salt: 'salt' }, null as never),
        outcomes: invalidOption,
    },
    {
        name: 'Key derivation options that are not an object',
        error: IsoCryptoInputError,
        message: "deriveKey's options must be an object or undefined",
        run: async build => build.derive.deriveKey({ secret, salt: 'salt' }, 'HKDF' as never),
        outcomes: invalidOption,
    },
    {
        name: 'An object to decode of null',
        error: IsoCryptoInputError,
        message: "decodeObject's obj must be an object",
        run: build => build.common.decodeObject(null as never),
        outcomes: invalidOption,
    },
    {
        name: 'Options of an array',
        error: IsoCryptoInputError,
        message: "encrypt's options must be an object or undefined",
        run: async build => build.encrypt.encrypt({ data: 'data', secret }, [] as never),
        outcomes: invalidOption,
    },
    {
        name: 'Params of an array of another realm',
        error: IsoCryptoInputError,
        message: "hmac's params must be an object",
        run: async build => build.hmac.hmac(runInNewContext('["data", "secret"]') as never),
        outcomes: invalidOption,
    },
    {
        name: 'An object to decode of an array',
        error: IsoCryptoInputError,
        message: "decodeObject's obj must be an object",
        run: build => build.common.decodeObject(['aa'] as never, 'hex'),
        outcomes: invalidOption,
    },
    {
        name: 'An object to encode of an array',
        error: IsoCryptoInputError,
        message: "encodeObject's obj must be an object",
        run: build => build.common.encodeObject([new Uint8Array(1)] as never, 'hex'),
        outcomes: invalidOption,
    },
    {
        name: 'Key derivation options of a proxy of an array',
        error: IsoCryptoInputError,
        message: "deriveKey's options must be an object or undefined",
        run: async build =>
            build.derive.deriveKey({ secret, salt: 'salt' }, new Proxy([], {}) as never),
        outcomes: invalidOption,
    },
    {
        name: 'An object to encode of undefined',
        error: IsoCryptoInputError,
        message: "encodeObject's obj must be an object",
        run: build => build.common.encodeObject(undefined as never, 'hex'),
        outcomes: invalidOption,
    },
    {
        name: 'Bytes backed by a SharedArrayBuffer',
        error: IsoCryptoInputError,
        message: sharedBytes,
        run: async build => build.hash.hash(new Uint8Array(new SharedArrayBuffer(4)) as never),
        outcomes: invalidOption,
    },
    {
        name: 'Raw bytes backed by a SharedArrayBuffer',
        error: IsoCryptoInputError,
        message: sharedBytes,
        run: async build =>
            build.encrypt.encrypt({
                data: { text: new Uint8Array(new SharedArrayBuffer(4)), encoding: 'raw' } as never,
                secret,
            }),
        outcomes: invalidOption,
    },
    {
        name: 'Bytes of another realm backed by a SharedArrayBuffer',
        error: IsoCryptoInputError,
        message: sharedBytes,
        run: async build =>
            build.hash.hash(
                runInNewContext(
                    'new Uint8Array(new SharedArrayBuffer(4))'
                ) as Uint8Array<ArrayBuffer>
            ),
        outcomes: invalidOption,
    },
    {
        name: 'Bytes of a Uint8ClampedArray',
        error: IsoCryptoInputError,
        message: invalidInput,
        run: build => build.common.encode(new Uint8ClampedArray(4) as never),
        outcomes: invalidOption,
    },
    {
        name: 'An object that names itself a Uint8Array',
        error: IsoCryptoInputError,
        message: invalidInput,
        run: build =>
            build.common.decode({ [Symbol.toStringTag]: 'Uint8Array', length: 0 } as never),
        outcomes: invalidOption,
    },
    {
        name: 'Bytes backed by a SharedArrayBuffer of another realm',
        error: IsoCryptoInputError,
        message: sharedBytes,
        run: build =>
            build.common.encode(
                new Uint8Array(
                    runInNewContext('new SharedArrayBuffer(4)') as SharedArrayBuffer
                ) as never
            ),
        outcomes: invalidOption,
    },
    {
        name: 'Bytes backed by a SharedArrayBuffer that names itself an ArrayBuffer',
        error: IsoCryptoInputError,
        message: sharedBytes,
        run: async build => {
            const buffer = new SharedArrayBuffer(4);
            Object.defineProperty(buffer, Symbol.toStringTag, { value: 'ArrayBuffer' });
            return build.hash.hash(new Uint8Array(buffer) as never);
        },
        outcomes: invalidOption,
    },
    {
        name: 'Bytes backed by a SharedArrayBuffer, with a buffer property of their own',
        error: IsoCryptoInputError,
        message: sharedBytes,
        run: build => {
            const bytes = new Uint8Array(new SharedArrayBuffer(4));
            Object.defineProperty(bytes, 'buffer', { value: new ArrayBuffer(4) });
            return build.common.encode(bytes as never, 'hex');
        },
        outcomes: invalidOption,
    },
    {
        name: 'Bytes backed by a SharedArrayBuffer, of a subclass with a buffer getter',
        error: IsoCryptoInputError,
        message: sharedBytes,
        run: async build => build.hash.hash(new OtherBuffer(new SharedArrayBuffer(4) as never)),
        outcomes: invalidOption,
    },
    {
        name: 'Bytes backed by a resizable ArrayBuffer',
        error: IsoCryptoInputError,
        message: resizableBytes,
        run: async build =>
            build.hash.hash(new Uint8Array(new ArrayBuffer(4, { maxByteLength: 8 }))),
        outcomes: invalidOption,
    },
    {
        name: 'A secret of fixed length backed by a resizable ArrayBuffer',
        error: IsoCryptoInputError,
        message: resizableBytes,
        run: async build =>
            build.hmac.hmac({
                data: 'data',
                secret: new Uint8Array(new ArrayBuffer(8, { maxByteLength: 16 }), 0, 4),
            }),
        outcomes: invalidOption,
    },
    {
        name: 'Bytes backed by a resizable ArrayBuffer of another realm',
        error: IsoCryptoInputError,
        message: resizableBytes,
        run: build =>
            build.common.encode(
                runInNewContext(
                    'new Uint8Array(new ArrayBuffer(4, { maxByteLength: 8 }))'
                ) as Uint8Array<ArrayBuffer>,
                'hex'
            ),
        outcomes: invalidOption,
    },
    {
        name: 'Bytes backed by a detached ArrayBuffer',
        error: IsoCryptoInputError,
        message: detachedBytes,
        run: async build => build.hash.hash(detached()),
        outcomes: invalidOption,
    },
    {
        name: 'Bytes to encode backed by a detached ArrayBuffer',
        error: IsoCryptoInputError,
        message: detachedBytes,
        run: build => build.common.encode({ text: detached(), encoding: 'raw' }, 'hex'),
        outcomes: invalidOption,
    },
    {
        name: 'A public key in hybrid form',
        error: IsoCryptoInputError,
        message: hybridKey,
        run: async build =>
            build.ecc.eccEncrypt({ privateKey, data: 'data', publicKey: hybridPublicKey }),
        outcomes: both(own(Error, {})),
    },
    {
        name: 'A public key in hybrid form, with the wrong parity',
        error: IsoCryptoInputError,
        message: hybridKey,
        run: async build =>
            build.ecc.eccDecrypt({
                privateKey,
                publicKey: wrongParityHybridPublicKey,
                encrypted: new Uint8Array(32),
                iv: new Uint8Array(12),
            }),
        outcomes: both(own(Error, {})),
    },
    {
        name: 'A public key in hybrid form that is not a point on the curve',
        error: IsoCryptoInputError,
        message: hybridKey,
        run: async build =>
            build.ecc.eccEncrypt({ privateKey, data: 'data', publicKey: offCurveHybridKey }),
        outcomes: both(own(Error, {})),
    },
    {
        name: 'A public key in hybrid form to compress',
        error: IsoCryptoInputError,
        message: hybridKey,
        run: build => build.common.compressEccPublicKey(hybridPublicKey),
        outcomes: both(own(Error, {})),
    },
    {
        name: 'A public key in hybrid form to decompress',
        error: IsoCryptoInputError,
        message: hybridKey,
        run: build => build.common.decompressEccPublicKey(hybridPublicKey),
        outcomes: both(own(Error, {})),
    },
    {
        name: 'A public key in hybrid form, with a byteLength of its own',
        error: IsoCryptoInputError,
        message: hybridKey,
        run: async build =>
            build.ecc.eccEncrypt({
                privateKey,
                data: 'data',
                publicKey: withByteLength(hybridPublicKey),
            }),
        outcomes: both(own(Error, {})),
    },
    {
        name: 'A public key in hybrid form to compress, with a byteLength of its own',
        error: IsoCryptoInputError,
        message: hybridKey,
        run: build => build.common.compressEccPublicKey(withByteLength(hybridPublicKey)),
        outcomes: both(own(Error, {})),
    },
    {
        name: 'A public key in hybrid form to decompress, with a byteLength of its own',
        error: IsoCryptoInputError,
        message: hybridKey,
        run: build => build.common.decompressEccPublicKey(withByteLength(hybridPublicKey)),
        outcomes: both(own(Error, {})),
    },
    {
        name: 'A public key in hybrid form, of a subclass with a byteLength getter',
        error: IsoCryptoInputError,
        message: hybridKey,
        run: async build =>
            build.ecc.eccDecrypt({
                privateKey,
                publicKey: ShortBytes.from(hybridPublicKey),
                encrypted: new Uint8Array(32),
                iv: new Uint8Array(12),
            }),
        outcomes: both(own(Error, {})),
    },
    {
        name: 'An uncompressed public key off the curve, with a byteLength of its own',
        error: IsoCryptoInputError,
        message: 'Public key is not a point on the curve',
        run: async build =>
            build.ecc.eccEncrypt({
                privateKey,
                data: 'data',
                publicKey: withByteLength(uncompressedOffCurveKey),
            }),
        outcomes: {
            // Checked by iso-crypto before Web Crypto sees the key
            Browser: own(DOMException, {
                name: 'DataError',
                message: 'Public key is not a point on the curve',
            }),
            Node: publicKeyRejectedByNode,
        },
    },
    {
        name: 'Tampered GCM content',
        error: IsoCryptoDecryptionError,
        message: gcmFailed,
        run: async build =>
            tamperedGcm(build, encrypted => {
                encrypted[0]! ^= 1;
            }),
        outcomes: gcmRejected,
    },
    {
        name: 'A tampered GCM tag',
        error: IsoCryptoDecryptionError,
        message: gcmFailed,
        run: async build =>
            tamperedGcm(build, encrypted => {
                encrypted[encrypted.length - 1]! ^= 1;
            }),
        outcomes: gcmRejected,
    },
    {
        name: 'The wrong GCM secret',
        error: IsoCryptoDecryptionError,
        message: gcmFailed,
        run: async build => {
            const encrypted = await build.encrypt.encrypt(
                { data: 'Rosslyn Chapel', secret },
                { encryption: gcm }
            );
            return build.encrypt.decrypt(
                { ...encrypted, secret: 'Wrong secret' },
                { encryption: gcm }
            );
        },
        outcomes: gcmRejected,
    },
    {
        name: 'Other additional data',
        error: IsoCryptoDecryptionError,
        message: gcmFailed,
        run: async build => {
            const encrypted = await build.encrypt.encrypt(
                { data: 'Balance: 100', secret },
                { encryption: gcm, additionalData: 'account-1' }
            );
            return build.encrypt.decrypt(
                { ...encrypted, secret },
                { encryption: gcm, additionalData: 'account-2' }
            );
        },
        outcomes: gcmRejected,
    },
    {
        name: 'The wrong ECDH key',
        error: IsoCryptoDecryptionError,
        message: gcmFailed,
        run: async build => {
            const encrypted = await build.ecc.eccEncrypt({ data: 'data', privateKey, publicKey });
            return build.ecc.eccDecrypt({ ...encrypted, privateKey });
        },
        // Both decrypt with `#encrypt`, which is the Node.js build here. The browser e2e tests check the browser's.
        outcomes: both(gcmRejected.Node),
    },
    {
        name: 'GCM content shorter than its tag',
        error: IsoCryptoDecryptionError,
        message: 'AES-GCM content is shorter than its 16 byte authentication tag',
        run: async build =>
            build.encrypt.decrypt(
                { encrypted: new Uint8Array(15), iv: new Uint8Array(12), secret },
                { encryption: gcm }
            ),
        outcomes: both(own(DOMException, { name: 'OperationError' })),
    },
    {
        name: 'CBC content with invalid padding',
        error: IsoCryptoDecryptionError,
        message:
            'AES-256-CBC content has invalid padding: the content or secret differ from what was encrypted',
        run: async build =>
            build.encrypt.decrypt(
                { encrypted: new Uint8Array(16), iv: new Uint8Array(16), secret },
                { encryption: cbc }
            ),
        outcomes: {
            Browser: operationError,
            Node: platform(Error, { code: 'ERR_OSSL_BAD_DECRYPT' }),
        },
    },
    {
        name: 'CBC content that is not whole blocks',
        error: IsoCryptoDecryptionError,
        message: 'AES-256-CBC content must be whole 16 byte blocks, got 17 bytes',
        run: async build =>
            build.encrypt.decrypt(
                { encrypted: new Uint8Array(17), iv: new Uint8Array(16), secret },
                { encryption: cbc }
            ),
        outcomes: {
            Browser: operationError,
            Node: platform(Error, { code: 'ERR_OSSL_WRONG_FINAL_BLOCK_LENGTH' }),
        },
    },
    {
        name: 'Empty CBC content',
        error: IsoCryptoDecryptionError,
        message: 'AES-256-CBC content must be whole 16 byte blocks, got 0 bytes',
        run: async build =>
            build.encrypt.decrypt(
                { encrypted: new Uint8Array(0), iv: new Uint8Array(16), secret },
                { encryption: cbc }
            ),
        outcomes: {
            Browser: operationError,
            Node: platform(Error, { code: 'ERR_OSSL_WRONG_FINAL_BLOCK_LENGTH' }),
        },
    },
];

/**
 * Runs a failure, so a synchronous throw rejects too.
 *
 * @param failure - failure to run
 * @param build - build to run it on
 * @returns a promise that rejects with the error
 */
const attempt = async (failure: Failure, build: Build): Promise<unknown> => failure.run(build);

const expectError = (error: unknown, { type, properties }: ErrorMatcher): void => {
    expect(error).to.be.instanceOf(type).and.to.include(properties);
    expect(error).not.to.be.instanceOf(IsoCryptoError);
};

suite('Errors', () => {
    for (const failure of failures) {
        suite(failure.name, () => {
            for (const buildName of ['Browser', 'Node'] as const) {
                const build = builds[buildName];
                const outcome = failure.outcomes[buildName];

                test(`${buildName} throws ${failure.error.name}`, async () => {
                    const error: unknown = await expect(attempt(failure, build)).to.be.rejectedWith(
                        failure.error,
                        failure.message
                    );
                    expect(error).to.be.instanceOf(IsoCryptoError);
                    expect(error).to.include({
                        name: failure.error.name,
                        message: failure.message,
                    });
                });

                if ('cause' in outcome) {
                    test(`${buildName} gives the platform's error as the cause`, async () => {
                        const error = (await expect(attempt(failure, build)).to.be
                            .rejected) as Error;
                        expectError(error.cause, outcome.cause);
                    });

                    test(`${buildName} throws the platform's error with unsafe-legacy-errors`, async () => {
                        const error: unknown = await expect(attempt(failure, legacyBuild(build))).to
                            .be.rejected;
                        expectError(error, outcome.cause);
                    });
                } else {
                    test(`${buildName} gives no cause`, async () => {
                        const error: unknown = await expect(attempt(failure, build)).to.be.rejected;
                        expect(error).not.to.have.property('cause');
                    });

                    test(`${buildName} throws iso-crypto 3's error with unsafe-legacy-errors`, async () => {
                        const error: unknown = await expect(attempt(failure, legacyBuild(build))).to
                            .be.rejected;
                        expectError(error, outcome.legacy);
                    });
                }
            }

            test('Node.js and the browser throw the same error', async () => {
                const [browser, node] = (await Promise.all([
                    expect(attempt(failure, builds.Browser)).to.be.rejected,
                    expect(attempt(failure, builds.Node)).to.be.rejected,
                ])) as [Error, Error];
                expect([browser.constructor, browser.message]).to.deep.equal([
                    node.constructor,
                    node.message,
                ]);
            });
        });
    }

    suite('An option outside its type', () => {
        test('Throws synchronously from a function that returns a value', () => {
            expect(() => IsoCrypto.encode('data', 'binary' as never)).to.throw(
                IsoCryptoInputError,
                invalidEncoding
            );
            expect(() => IsoCrypto.decode(null as never)).to.throw(
                IsoCryptoInputError,
                invalidInput
            );
            for (const build of Object.values(builds)) {
                expect(() => build.ecc.generateEccPublicKey(privateKey, 'p224' as never)).to.throw(
                    IsoCryptoInputError,
                    invalidCurve
                );
            }
            expect(() => Legacy.encode('data', 'binary' as never)).to.throw(
                TypeError,
                invalidEncoding
            );
        });

        test('Rejects, without throwing, from a function that returns a promise', async () => {
            for (const build of Object.values(builds)) {
                const result = build.hash.hash('data', { algorithm: 'MD5' } as never);
                await expect(result).to.be.rejectedWith(IsoCryptoInputError, invalidHash);
            }
        });

        test('Takes options of undefined as no options', async () => {
            for (const build of Object.values(builds)) {
                const encrypted = await build.encrypt.encrypt({ data: 'data', secret }, undefined);
                const decrypted = await build.encrypt.decrypt({ ...encrypted, secret }, undefined);
                const fromEcc = await build.ecc.eccEncrypt(
                    { data: 'data', privateKey, publicKey },
                    undefined
                );
                const decryptedEcc = await build.ecc.eccDecrypt(
                    // The receiver's private key, whose public key `publicKey` is
                    { ...fromEcc, privateKey: new Uint8Array([7]) },
                    undefined
                );
                const signature = await build.hmac.hmac({ data: 'data', secret }, undefined);
                const isVerified = await build.hmac.verifyHmac(
                    { data: 'data', secret, signature },
                    undefined
                );
                const derived = await build.derive.deriveKey(
                    { secret: 'password', salt: 'salt' },
                    { algorithm: 'HKDF', hash: undefined, size: undefined }
                );
                expect([
                    IsoCrypto.encode(decrypted),
                    IsoCrypto.encode(decryptedEcc),
                    IsoCrypto.encode(signature, 'hex'),
                    isVerified,
                    IsoCrypto.encode(derived, 'hex'),
                ]).to.deep.equal([
                    'data',
                    'data',
                    IsoCrypto.encode(await build.hmac.hmac({ data: 'data', secret }), 'hex'),
                    true,
                    IsoCrypto.encode(
                        await build.derive.deriveKey(
                            { secret: 'password', salt: 'salt' },
                            { algorithm: 'HKDF' }
                        ),
                        'hex'
                    ),
                ]);
            }
        });

        test('Reads bytes of another realm', async () => {
            // A `Uint8Array` of a `node:vm` context, as of an iframe in a browser
            const foreignUint8Array = runInNewContext('Uint8Array') as Uint8ArrayConstructor;
            const foreign = (bytes: readonly number[]) => foreignUint8Array.from(bytes);
            expect(foreign([1])).not.to.be.instanceOf(Uint8Array);
            expect(IsoCrypto.encode(foreign([1, 2, 3]), 'hex')).to.equal('010203');
            expect(
                IsoCrypto.encode(
                    IsoCrypto.decode({ text: foreign([4, 5]), encoding: 'raw' }),
                    'hex'
                )
            ).to.equal('0405');
            for (const build of Object.values(builds)) {
                expect(IsoCrypto.encode(await build.hash.hash(foreign([1, 2, 3])), 'hex')).to.equal(
                    // SHA256 of 01 02 03
                    '039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81'
                );
                const encrypted = await build.encrypt.encrypt({
                    data: foreign([6, 7]),
                    secret: foreign([8]),
                });
                const decrypted = await build.encrypt.decrypt({
                    encrypted: foreign([...encrypted.encrypted]),
                    iv: foreign([...encrypted.iv]),
                    secret: new Uint8Array([8]),
                });
                expect(IsoCrypto.encode(decrypted, 'hex')).to.equal('0607');
                expect(
                    IsoCrypto.encode(
                        build.ecc.generateEccPublicKey({ text: foreign([7]), encoding: 'raw' }),
                        'hex'
                    )
                ).to.equal(IsoCrypto.encode(publicKey, 'hex'));
            }
        });

        test('Accepts bytes backed by an ArrayBuffer of another realm', async () => {
            const bytes = new Uint8Array(runInNewContext('new ArrayBuffer(2)') as ArrayBuffer);
            const hashes = await Promise.all(
                Object.values(builds).map(async build =>
                    IsoCrypto.encode(await build.hash.hash(bytes), 'hex')
                )
            );
            // SHA256 of two zero bytes
            const expected = '96a296d224f285c67bee93c30f8a309157f0daa35dc5b87e410b78630a09cfc7';
            expect(hashes).to.deep.equal([expected, expected]);
        });

        test('Accepts bytes backed by an ArrayBuffer that names itself a SharedArrayBuffer', async () => {
            const buffer = new ArrayBuffer(2);
            Object.defineProperty(buffer, Symbol.toStringTag, { value: 'SharedArrayBuffer' });
            const bytes = new Uint8Array(buffer);
            expect(Object.prototype.toString.call(buffer)).to.equal('[object SharedArrayBuffer]');
            const hashes = await Promise.all(
                Object.values(builds).map(async build =>
                    IsoCrypto.encode(await build.hash.hash(bytes), 'hex')
                )
            );
            // SHA256 of two zero bytes
            const expected = '96a296d224f285c67bee93c30f8a309157f0daa35dc5b87e410b78630a09cfc7';
            expect(hashes).to.deep.equal([expected, expected]);
            expect(IsoCrypto.encode(bytes, 'hex')).to.equal('0000');
        });

        test('Reads bytes by their internal slots, not their properties', async () => {
            const bytes = Object.defineProperties(new Uint8Array([1, 2, 3]), {
                buffer: { value: new ArrayBuffer(8) },
                byteLength: { value: 1 },
                byteOffset: { value: 2 },
            });
            const decoded = IsoCrypto.decode(bytes);
            expect(Object.getOwnPropertyNames(decoded)).to.deep.equal(['0', '1', '2']);
            expect([
                decoded.byteLength,
                decoded.byteOffset,
                decoded.buffer.byteLength,
            ]).to.deep.equal([3, 0, 3]);
            expect(IsoCrypto.encode(decoded, 'hex')).to.equal('010203');
            for (const build of Object.values(builds)) {
                expect(IsoCrypto.encode(await build.hash.hash(bytes), 'hex')).to.equal(
                    // SHA256 of 01 02 03
                    '039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81'
                );
            }
        });

        test('Reads each property of an input or option once', async () => {
            const bytes = new Uint8Array([1, 2]);
            const shared = new Uint8Array(new SharedArrayBuffer(2));
            expect(
                IsoCrypto.encode(
                    IsoCrypto.decode(changing({ encoding: 'raw' }, 'text', bytes, 'text')),
                    'hex'
                )
            ).to.equal('0102');
            expect(
                IsoCrypto.encode(
                    IsoCrypto.decode(changing({ text: '0102' }, 'encoding', 'hex', 'raw')),
                    'hex'
                )
            ).to.equal('0102');
            for (const build of Object.values(builds)) {
                const sha256 = IsoCrypto.encode(await build.hash.hash(bytes), 'hex');
                expect(
                    IsoCrypto.encode(
                        await build.hash.hash(changing({ encoding: 'raw' }, 'text', bytes, shared)),
                        'hex'
                    )
                ).to.equal(sha256);
                expect(
                    IsoCrypto.encode(
                        await build.hash.hash(
                            bytes,
                            changing({ algorithm: 'SHA2' }, 'size', 256, 512)
                        ),
                        'hex'
                    )
                ).to.equal(sha256);
                const signature = await build.hmac.hmac(
                    { data: bytes, secret },
                    { hash: changing({ algorithm: 'SHA2' }, 'size', 256, 512) }
                );
                expect(signature.byteLength).to.equal(32);

                const encrypted = await build.encrypt.encrypt(
                    { data: bytes, secret },
                    { encryption: changing({ cipher: 'AES', size: 256 }, 'mode', 'CBC', 'GCM') }
                );
                const decrypted = await build.encrypt.decrypt(
                    { ...encrypted, secret },
                    { encryption: cbc }
                );
                expect(IsoCrypto.encode(decrypted, 'hex')).to.equal('0102');

                const derived = await build.derive.deriveKey(
                    { secret, salt: 'salt' },
                    changing({ iterations: 1 }, 'algorithm', 'PBKDF2', 'HKDF')
                );
                expect(IsoCrypto.encode(derived, 'hex')).to.equal(
                    IsoCrypto.encode(
                        await build.derive.deriveKey({ secret, salt: 'salt' }, { iterations: 1 }),
                        'hex'
                    )
                );
                const derivedByDefault = await build.derive.deriveKey(
                    { secret, salt: 'salt' },
                    changing({ iterations: 1 }, 'algorithm', undefined, 'ECDH')
                );
                expect(derivedByDefault).to.deep.equal(derived);
            }
        });

        test('Accepts every value of its type', async () => {
            for (const build of Object.values(builds)) {
                const hashes = await Promise.all(
                    (
                        [
                            'raw',
                            { algorithm: 'SHA1' },
                            { algorithm: 'SHA1', size: 160 },
                            { algorithm: 'SHA2', size: 256 },
                            { algorithm: 'SHA2', size: 384 },
                            { algorithm: 'SHA2', size: 512 },
                        ] as const
                    ).map(async algorithm => build.hash.hash('data', algorithm))
                );
                expect(hashes.map(({ byteLength }) => byteLength)).to.deep.equal([
                    4, 20, 20, 32, 48, 64,
                ]);
                const publicKeys = (['p256', 'p384', 'p521'] as const).map(curve =>
                    build.ecc.generateEccPublicKey(new Uint8Array([7]), curve)
                );
                expect(publicKeys.map(({ byteLength }) => byteLength)).to.deep.equal([33, 49, 67]);
            }
            const decoded = (['base64', 'base64url', 'hex', 'utf8'] as const).map(encoding =>
                IsoCrypto.decode({ text: IsoCrypto.encode('data', encoding), encoding })
            );
            expect(decoded.map(bytes => IsoCrypto.encode(bytes))).to.deep.equal(
                Array.from({ length: 4 }, () => 'data')
            );
            expect(IsoCrypto.decode({ text: new Uint8Array(1), encoding: 'raw' })).to.deep.equal(
                new Uint8Array(1)
            );
        });
    });

    suite('In the browser', () => {
        afterEach(() => {
            verifyAndRestore();
        });

        test('A public key Web Crypto refuses is not a point on the curve', async () => {
            // Every key that reaches Web Crypto was already found on the curve, so its refusal is faked
            const refused = new DOMException('Invalid key', 'DataError');
            const importKey = stub(crypto.subtle, 'importKey').callThrough();
            importKey.withArgs('raw').rejects(refused);

            await expect(BrowserEcc.eccEncrypt({ data: 'data', privateKey, publicKey }))
                .to.be.rejectedWith(IsoCryptoInputError)
                .and.eventually.include({
                    message: 'Public key is not a point on the curve',
                    cause: refused,
                });
        });

        test('An AES key size Web Crypto does not support', async () => {
            // Chromium-based browsers don't support 192-bit keys
            const notSupported = new DOMException(
                '192-bit AES keys are not supported',
                'NotSupportedError'
            );
            stub(crypto.subtle, 'importKey').rejects(notSupported);
            const encryption = { cipher: 'AES', size: 192, mode: 'CBC' } as const;

            await expect(BrowserEncrypt.encrypt({ data: 'data', secret }, { encryption }))
                .to.be.rejectedWith(
                    IsoCryptoInputError,
                    "AES-192-CBC is not supported by this platform's Web Crypto"
                )
                .and.eventually.have.property('cause', notSupported);
            await expect(
                BrowserEncrypt.decrypt(
                    { encrypted: new Uint8Array(16), iv: new Uint8Array(16), secret },
                    { encryption }
                )
            )
                .to.be.rejectedWith(IsoCryptoInputError)
                .and.eventually.have.property('cause', notSupported);
            await expect(
                unsafeLegacyErrors(BrowserEncrypt.encrypt)({ data: 'data', secret }, { encryption })
            ).to.be.rejectedWith(notSupported);
        });
    });

    suite('In a browser page without a secure context', () => {
        // Only `crypto.subtle` is missing there, not `crypto.getRandomValues`
        beforeEach(() => {
            Object.defineProperty(crypto, 'subtle', { configurable: true, value: undefined });
        });

        afterEach(() => {
            Reflect.deleteProperty(crypto, 'subtle');
        });

        const raw = { hash: 'raw' } as const;
        const key = new Uint8Array(32);
        const encrypted = new Uint8Array(16);
        const iv = new Uint8Array(12);
        const calls: readonly (readonly [
            name: string,
            call: (build: Build) => Promise<unknown>,
        ])[] = [
            ['decrypt', async ({ encrypt }) => encrypt.decrypt({ encrypted, iv, secret })],
            [
                'decrypt with a raw key',
                async ({ encrypt }) => encrypt.decrypt({ encrypted, iv, secret: key }, raw),
            ],
            [
                'deriveKey with HKDF',
                async ({ derive }) =>
                    derive.deriveKey({ secret, salt: 'salt' }, { algorithm: 'HKDF' }),
            ],
            [
                'deriveKey with PBKDF2',
                async ({ derive }) => derive.deriveKey({ secret, salt: 'salt' }, { iterations: 1 }),
            ],
            [
                'eccDecrypt',
                async ({ ecc }) => ecc.eccDecrypt({ encrypted, iv, privateKey, publicKey }),
            ],
            [
                'eccEncrypt',
                async ({ ecc }) => ecc.eccEncrypt({ data: 'data', privateKey, publicKey }),
            ],
            ['encrypt', async ({ encrypt }) => encrypt.encrypt({ data: 'data', secret })],
            [
                'encrypt with a raw key',
                async ({ encrypt }) => encrypt.encrypt({ data: 'data', secret: key }, raw),
            ],
            ['generateEccPrivateKey', async ({ ecc }) => ecc.generateEccPrivateKey()],
            ['hash', async build => build.hash.hash('data')],
            ['hmac', async build => build.hmac.hmac({ data: 'data', secret })],
            [
                'verifyHmac',
                async build =>
                    build.hmac.verifyHmac({ data: 'data', signature: 'signature', secret }),
            ],
        ];

        for (const [name, call] of calls) {
            test(`${name} says what is missing`, async () => {
                const message =
                    'This page has no `crypto.subtle`: browsers only provide it in a secure context, such as HTTPS or localhost';
                await expect(call(builds.Browser))
                    .to.be.rejectedWith(IsoCryptoInputError)
                    .and.eventually.have.property('message', message);
                await expect(call(legacyBuild(builds.Browser))).to.be.rejectedWith(
                    TypeError,
                    message
                );
            });
        }

        test('Signing and verifying with Ed25519 say what is missing', async () => {
            const publicKeyEd25519 = await NodeEd25519.generateEd25519PublicKey(privateKey);
            const signature = await NodeEd25519.signEd25519({ data: 'data', privateKey });
            for (const result of [
                BrowserEd25519.generateEd25519PublicKey(privateKey),
                BrowserEd25519.signEd25519({ data: 'data', privateKey }),
                BrowserEd25519.verifyEd25519({
                    data: 'data',
                    publicKey: publicKeyEd25519,
                    signature,
                }),
            ]) {
                await expect(result).to.be.rejectedWith(
                    IsoCryptoInputError,
                    'This page has no `crypto.subtle`'
                );
            }
        });

        test('seal and open say what is missing', async () => {
            const { generateEccPublicKey } = BrowserEcc;
            const sealed = await NodeSeal.seal({
                data: 'data',
                publicKey: generateEccPublicKey(privateKey),
            });
            for (const result of [
                BrowserSeal.seal({ data: 'data', publicKey }),
                BrowserSeal.open({ sealed, privateKey }),
            ]) {
                await expect(result).to.be.rejectedWith(
                    IsoCryptoInputError,
                    'This page has no `crypto.subtle`'
                );
            }
        });

        test('Everything else works', async () => {
            expect(await BrowserRandom.randomBytes(4)).to.have.length(4);
            expect(BrowserEcc.generateEccPublicKey(privateKey)).to.have.length(33);
        });
    });

    suite('Signatures that are not valid text', () => {
        const invalidCharacter = {
            type: DOMException,
            properties: { name: 'InvalidCharacterError' },
        };
        const thrownByIso3: readonly (readonly [signature: InputText, error: ErrorMatcher])[] = [
            [
                { text: 'zz', encoding: 'hex' },
                { type: TypeError, properties: {} },
            ],
            [
                { text: 'zz', encoding: 'unsafe-loose-hex' },
                { type: TypeError, properties: {} },
            ],
            [{ text: '!', encoding: 'base64' }, invalidCharacter],
            [{ text: 'a', encoding: 'base64url' }, invalidCharacter],
        ];
        // As bytes that aren't the signature
        const readByIso3: readonly InputText[] = [
            { text: 'abc', encoding: 'hex' },
            { text: 'q8E==', encoding: 'base64' },
            { text: 'q8F', encoding: 'base64url' },
            'a\u{D800}',
            '',
            new Uint8Array(3),
        ];

        for (const buildName of ['Browser', 'Node'] as const) {
            const { verifyHmac } = builds[buildName].hmac;
            const { verifyEd25519 } = buildName === 'Node' ? NodeEd25519 : BrowserEd25519;

            test(`${buildName} resolves false`, async () => {
                const ed25519Key = await NodeEd25519.generateEd25519PublicKey(privateKey);
                for (const signature of [...thrownByIso3.map(([text]) => text), ...readByIso3]) {
                    const name = JSON.stringify(signature);
                    expect(await verifyHmac({ data: 'data', secret, signature }), name).to.equal(
                        false
                    );
                    expect(
                        await verifyEd25519({ data: 'data', publicKey: ed25519Key, signature }),
                        name
                    ).to.equal(false);
                }
            });

            test(`${buildName} throws iso-crypto 3's error with unsafe-legacy-errors, where it threw`, async () => {
                const isLegacyVerified = unsafeLegacyVerifyHmac(verifyHmac);
                for (const [signature, legacy] of thrownByIso3) {
                    expectError(
                        await expect(isLegacyVerified({ data: 'data', secret, signature })).to.be
                            .rejected,
                        legacy
                    );
                }
                for (const signature of readByIso3) {
                    expect(
                        await isLegacyVerified({ data: 'data', secret, signature }),
                        JSON.stringify(signature)
                    ).to.equal(false);
                }

                const signature = await builds[buildName].hmac.hmac({ data: 'data', secret });
                expect(await isLegacyVerified({ data: 'data', secret, signature })).to.equal(true);
            });

            test(`${buildName} resolves false for a text of a valid signature that is not strictly valid`, async () => {
                const signature = await builds[buildName].hmac.hmac({ data: 'data', secret });
                const text = IsoCrypto.encode(signature, 'base64');
                const isSignature = async (input: InputText): Promise<boolean> =>
                    verifyHmac({ secret, data: 'data', signature: input });
                expect(await isSignature({ text, encoding: 'base64' })).to.equal(true);
                expect(await isSignature({ text: `${text}=`, encoding: 'base64' })).to.equal(false);
                expect(
                    await isSignature({ text: `${text}=`, encoding: 'unsafe-loose-base64' })
                ).to.equal(true);
            });
        }

        test('An error that is not about the text is thrown as it is', async () => {
            const outOfMemory = new RangeError('Out of memory');
            const encode = stub(TextEncoder.prototype, 'encode').throws(outOfMemory);
            const result = NodeEd25519.verifyEd25519({
                data: new Uint8Array(1),
                publicKey: new Uint8Array(32),
                signature: 'a',
            });
            encode.restore();
            await expect(result).to.be.rejectedWith(outOfMemory);
        });
    });

    suite('Classes', () => {
        test('Each is an IsoCryptoError, and an Error', () => {
            const errors = [
                new IsoCryptoDecryptionError('Failed'),
                new IsoCryptoInputError('Failed'),
            ];
            for (const error of errors) {
                expect(error).to.be.instanceOf(IsoCryptoError).and.to.be.instanceOf(Error);
            }
            expect(errors.map(({ name }) => name)).to.deep.equal([
                'IsoCryptoDecryptionError',
                'IsoCryptoInputError',
            ]);
        });

        test('Each is not the other', () => {
            expect(new IsoCryptoDecryptionError('Failed')).not.to.be.instanceOf(
                IsoCryptoInputError
            );
            expect(new IsoCryptoInputError('Failed')).not.to.be.instanceOf(
                IsoCryptoDecryptionError
            );
            expect(new Error('Failed')).not.to.be.instanceOf(IsoCryptoError);
        });
    });

    suite('unsafe-legacy-errors', () => {
        test('Has the same API', () => {
            // Export by export, as two module namespaces never compare equal as a whole
            expectTypeOf<keyof typeof Legacy>().toEqualTypeOf<keyof typeof IsoCrypto>();
            expectTypeOf<{ [K in keyof typeof IsoCrypto]: (typeof Legacy)[K] }>().toEqualTypeOf<{
                [K in keyof typeof IsoCrypto]: (typeof IsoCrypto)[K];
            }>();
            expectTypeOf<Legacy.InputText>().toEqualTypeOf<IsoCrypto.InputText>();
            expectTypeOf<Legacy.Encryption>().toEqualTypeOf<IsoCrypto.Encryption>();
            expect(Object.keys(Legacy)).to.deep.equal(Object.keys(IsoCrypto));
        });

        test('Wraps every function iso-crypto 3 had, and nothing else', () => {
            const isFunction = ([, value]: [string, unknown]) =>
                typeof value === 'function' && !Object.hasOwn(value, 'prototype');
            const functions = Object.entries(IsoCrypto).filter(entry => isFunction(entry));
            const others = Object.entries(IsoCrypto).filter(entry => !isFunction(entry));

            // Functions added since, whose failures iso-crypto 3 had no errors for
            expect(
                functions
                    .filter(([name, fn]) => Reflect.get(Legacy, name) === fn)
                    .map(([name]) => name)
            ).to.deep.equal([
                'generateEd25519PrivateKey',
                'generateEd25519PublicKey',
                'open',
                'seal',
                'signEd25519',
                'verifyEd25519',
            ]);
            expect(
                others.filter(([name, value]) => Reflect.get(Legacy, name) !== value)
            ).to.deep.equal([]);
            expect(Legacy.IsoCryptoInputError).to.equal(IsoCryptoInputError);
        });

        test("Throws an IsoCryptoError from a function iso-crypto 3 didn't have", async () => {
            const params = { privateKey, sealed: new Uint8Array(82) };
            await expect(Legacy.open(params)).to.be.rejectedWith(IsoCryptoDecryptionError);
            await expect(Legacy.seal({ data: 'data', publicKey: offCurveKey })).to.be.rejectedWith(
                IsoCryptoInputError
            );
            await expect(
                Legacy.signEd25519({ data: 'data', privateKey: new Uint8Array(31) })
            ).to.be.rejectedWith(IsoCryptoInputError);
            // An error with none of iso-crypto 3's to give in its place
            await expect(unsafeLegacyErrors(IsoCrypto.open)(params)).to.be.rejectedWith(
                IsoCryptoDecryptionError
            );
        });

        test("Builds iso-crypto 3's error only when it throws it", () => {
            const legacy = stub<[string], Error>().callsFake(message => new RangeError(message));
            const error = ownError(IsoCryptoInputError, 'Failed', legacy);
            expect(legacy.called).to.equal(false);

            expect(legacyError(error)).to.be.instanceOf(RangeError).and.to.include({
                message: 'Failed',
            });
            expect(legacy.calledOnceWithExactly('Failed')).to.equal(true);
        });

        test('Returns what the function returns', async () => {
            expect(Legacy.encode(Legacy.decode('text'))).to.equal('text');
            expect(Legacy.encode(await Legacy.hash('text'), 'hex')).to.equal(
                IsoCrypto.encode(await IsoCrypto.hash('text'), 'hex')
            );
        });

        test('Throws a synchronous error synchronously', () => {
            expect(() => Legacy.decode({ text: 'zz', encoding: 'hex' })).to.throw(
                TypeError,
                'Hex text contains characters other than 0-9 and a-f'
            );
        });

        test('Leaves any other error as it is', async () => {
            const notIsoCrypto = new Error('Not from iso-crypto');
            const fail = async (): Promise<never> => {
                throw notIsoCrypto;
            };
            await expect(unsafeLegacyErrors(fail)()).to.be.rejectedWith(notIsoCrypto);
        });
    });
});
