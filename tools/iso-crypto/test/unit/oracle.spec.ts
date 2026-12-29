import type { CipherGCM, DecipherGCM } from 'node:crypto';
import type { Context } from 'mocha';
import type { Encryption, HashAlgorithm } from 'iso-crypto';
import type * as Derive from '#derive';
import type * as Ecc from '#ecc';
import type * as Encrypt from '#encrypt';
import type * as Hash from '#hash';
import type * as Hmac from '#hmac';
import {
    createCipheriv,
    createDecipheriv,
    createECDH,
    createHash,
    createHmac,
    ECDH,
    hkdf,
    pbkdf2,
} from 'node:crypto';
import { promisify } from 'node:util';
import { hkdf as nobleHkdf } from '@noble/hashes/hkdf.js';
import { hmac as nobleHmac } from '@noble/hashes/hmac.js';
import { sha1 } from '@noble/hashes/legacy.js';
import { pbkdf2 as noblePbkdf2 } from '@noble/hashes/pbkdf2.js';
import { sha256, sha384, sha512 } from '@noble/hashes/sha2.js';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import {
    compressEccPublicKey,
    decode,
    decompressEccPublicKey,
    encode,
    IsoCryptoInputError,
} from 'iso-crypto';
import { suite, test } from 'mocha-chain';
import * as BrowserDerive from '#internal/iso/derive/browser.js';
import * as NodeDerive from '#internal/iso/derive/node.js';
import * as BrowserEcc from '#internal/iso/ecc/browser.js';
import * as NodeEcc from '#internal/iso/ecc/node.js';
import * as BrowserEncrypt from '#internal/iso/encrypt/browser.js';
import * as NodeEncrypt from '#internal/iso/encrypt/node.js';
import * as BrowserHash from '#internal/iso/hash/browser.js';
import * as NodeHash from '#internal/iso/hash/node.js';
import * as BrowserHmac from '#internal/iso/hmac/browser.js';
import * as NodeHmac from '#internal/iso/hmac/node.js';

// Each build checked against node:crypto, Web Crypto and @noble/hashes, on generated inputs.
// Fixed seeds keep every run the same.
const options = { numRuns: 60, seed: 20_261_129 };

const hashes = [
    { option: { algorithm: 'SHA1' }, node: 'sha1', web: 'SHA-1', noble: sha1 },
    { option: { algorithm: 'SHA2', size: 256 }, node: 'sha256', web: 'SHA-256', noble: sha256 },
    { option: { algorithm: 'SHA2', size: 384 }, node: 'sha384', web: 'SHA-384', noble: sha384 },
    { option: { algorithm: 'SHA2', size: 512 }, node: 'sha512', web: 'SHA-512', noble: sha512 },
] as const satisfies readonly {
    option: HashAlgorithm;
    node: string;
    web: string;
    noble: unknown;
}[];

const encryptions: readonly Encryption[] = [
    { cipher: 'AES', size: 128, mode: 'CBC' },
    { cipher: 'AES', size: 192, mode: 'CBC' },
    { cipher: 'AES', size: 256, mode: 'CBC' },
    { cipher: 'AES', size: 128, mode: 'CTR' },
    { cipher: 'AES', size: 192, mode: 'CTR' },
    { cipher: 'AES', size: 256, mode: 'CTR' },
    { cipher: 'AES', size: 128, mode: 'GCM' },
    { cipher: 'AES', size: 256, mode: 'GCM' },
];

const curves = {
    p256: {
        openssl: 'prime256v1',
        bytes: 32,
        order: 0xffffffff_00000000_ffffffff_ffffffff_bce6faad_a7179e84_f3b9cac2_fc632551n,
    },
    p384: {
        openssl: 'secp384r1',
        bytes: 48,
        order: 0xffffffff_ffffffff_ffffffff_ffffffff_ffffffff_ffffffff_c7634d81_f4372ddf_581a0db2_48b0a77a_ecec196a_ccc52973n,
    },
    p521: {
        openssl: 'secp521r1',
        bytes: 66,
        order: 0x1ff_ffffffff_ffffffff_ffffffff_ffffffff_ffffffff_ffffffff_ffffffff_fffffffa_51868783_bf2f966b_7fcc0148_f709a5d0_3bb5c9b8_899c47ae_bb6fb71e_91386409n,
    },
} as const;
type CurveName = keyof typeof curves;

const builds = [
    {
        name: 'Browser',
        derive: BrowserDerive,
        ecc: BrowserEcc,
        encrypt: BrowserEncrypt,
        hash: BrowserHash,
        hmac: BrowserHmac,
    },
    {
        name: 'Node',
        derive: NodeDerive,
        ecc: NodeEcc,
        encrypt: NodeEncrypt,
        hash: NodeHash,
        hmac: NodeHmac,
    },
] as const satisfies readonly {
    name: string;
    derive: typeof Derive;
    ecc: typeof Ecc;
    encrypt: typeof Encrypt;
    hash: typeof Hash;
    hmac: typeof Hmac;
}[];

const hkdfAsync = promisify(hkdf);
const pbkdf2Async = promisify(pbkdf2);

const hex = (bytes: Uint8Array): string => Buffer.from(bytes).toString('hex');

/**
 * Bytes of a length biased towards hash and cipher block boundaries.
 */
const bytes = fc
    .oneof(
        fc.integer({ min: 0, max: 200 }),
        fc.constantFrom(15, 16, 17, 55, 56, 63, 64, 65, 111, 112, 127, 128, 129),
        fc.integer({ min: 201, max: 3000 })
    )
    .chain(length => fc.uint8Array({ minLength: length, maxLength: length }));

/**
 * The key `encrypt` makes of a secret: its last bytes, or, with `unsafeFitKey`, 0s before it when it is short.
 *
 * @param secret - the hash of what was passed as the secret
 * @param encryption - algorithm whose key size to fit
 * @returns AES key
 */
const fitKey = (secret: Uint8Array, encryption: Encryption): Uint8Array => {
    const length = encryption.size / 8;
    const key = new Uint8Array(length);
    const trimmed = secret.subarray(Math.max(0, secret.length - length));
    key.set(trimmed, length - trimmed.length);
    return key;
};

const cipherName = (encryption: Encryption): string =>
    `aes-${encryption.size}-${encryption.mode.toLowerCase()}`;

const oracleEncrypt = (
    encryption: Encryption,
    key: Uint8Array,
    iv: Uint8Array,
    data: Uint8Array
): Uint8Array => {
    const cipher = createCipheriv(cipherName(encryption), key, iv);
    const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
    return new Uint8Array(
        encryption.mode === 'GCM'
            ? Buffer.concat([encrypted, (cipher as CipherGCM).getAuthTag()])
            : encrypted
    );
};

const oracleDecrypt = (
    encryption: Encryption,
    key: Uint8Array,
    iv: Uint8Array,
    encrypted: Uint8Array
): Uint8Array => {
    const decipher = createDecipheriv(cipherName(encryption), key, iv);
    let content = encrypted;
    if (encryption.mode === 'GCM') {
        (decipher as DecipherGCM).setAuthTag(encrypted.subarray(-16));
        content = encrypted.subarray(0, -16);
    }
    return new Uint8Array(Buffer.concat([decipher.update(content), decipher.final()]));
};

/**
 * A private key as big-endian bytes of the curve's length.
 *
 * @param key - private key, as an integer
 * @param curve - curve whose byte length to pad to
 * @returns big-endian bytes
 */
const keyBytes = (key: bigint, curve: CurveName) =>
    decode({ text: key.toString(16).padStart(curves[curve].bytes * 2, '0'), encoding: 'hex' });

/**
 * Private keys anywhere in `[1, n)`, and near its ends, and with leading zero bytes.
 */
const privateKey = fc
    .tuple(
        fc.constantFrom(...(Object.keys(curves) as CurveName[])),
        fc.bigInt({ min: 0n, max: 2n ** 528n }),
        fc.constantFrom('anywhere', 'small', 'near order', 'leading zeros')
    )
    .map(([curve, random, kind]) => {
        const { order } = curves[curve];
        const key = {
            anywhere: 1n + (random % (order - 1n)),
            small: 1n + (random % 0xffffn),
            'near order': order - 1n - (random % 0xffffn),
            'leading zeros': 1n + (random % (order >> 64n)),
        }[kind];
        return { curve, key };
    });

suite('Oracle', () => {
    test('Encodings match Buffer', async () => {
        await fc.assert(
            fc.asyncProperty(bytes, fc.string({ unit: 'binary', maxLength: 40 }), (data, text) => {
                const buffer = Buffer.from(data);
                for (const encoding of ['hex', 'base64', 'base64url'] as const) {
                    expect(encode(data, encoding)).to.equal(buffer.toString(encoding));
                    expect(hex(decode({ text: buffer.toString(encoding), encoding }))).to.equal(
                        hex(data)
                    );
                }
                expect(encode(data, 'unsafe-lossy-utf8')).to.equal(buffer.toString('utf8'));
                expect(encode(new Uint8Array(Buffer.from(text)))).to.equal(text);
                expect(hex(decode(text))).to.equal(Buffer.from(text).toString('hex'));
            }),
            options
        );
    });

    for (const build of builds) {
        suite(build.name, () => {
            test('hash', async function (this: Context) {
                this.timeout(10_000);
                await fc.assert(
                    fc.asyncProperty(bytes, async data => {
                        for (const { option, node, web, noble } of hashes) {
                            const hashed = hex(await build.hash.hash(data, option));
                            expect(hashed).to.equal(createHash(node).update(data).digest('hex'));
                            expect(hashed).to.equal(hex(noble(data)));
                            expect(hashed).to.equal(
                                hex(new Uint8Array(await crypto.subtle.digest(web, data)))
                            );
                        }
                    }),
                    options
                );
            });

            test('hmac and verifyHmac', async function (this: Context) {
                this.timeout(10_000);
                await fc.assert(
                    fc.asyncProperty(
                        bytes,
                        fc.uint8Array({ minLength: 1, maxLength: 200 }),
                        fc.nat(),
                        async (data, secret, flip) => {
                            for (const { option, node, noble } of hashes) {
                                const signature = await build.hmac.hmac(
                                    { data, secret },
                                    { hash: option }
                                );
                                const expected = createHmac(node, secret).update(data).digest();
                                expect(hex(signature)).to.equal(expected.toString('hex'));
                                expect(hex(signature)).to.equal(
                                    hex(nobleHmac(noble, secret, data))
                                );

                                const isVerified = async (candidate: Uint8Array<ArrayBuffer>) =>
                                    build.hmac.verifyHmac(
                                        { data, secret, signature: candidate },
                                        { hash: option }
                                    );
                                expect(await isVerified(new Uint8Array(expected))).to.equal(true);
                                const flipped = new Uint8Array(expected);
                                flipped[flip % flipped.length]! ^= 1 << (flip % 8);
                                expect(await isVerified(flipped)).to.equal(false);
                                expect(
                                    await isVerified(
                                        new Uint8Array(expected.subarray(0, flip % expected.length))
                                    )
                                ).to.equal(false);
                                expect(
                                    await isVerified(new Uint8Array([...expected, flip % 256]))
                                ).to.equal(false);
                            }
                        }
                    ),
                    options
                );
            });

            test('Bytes backed by a SharedArrayBuffer throw, which node:crypto hashes and Web Crypto refuses', async () => {
                await fc.assert(
                    fc.asyncProperty(bytes, async data => {
                        const shared = new Uint8Array(new SharedArrayBuffer(data.length));
                        shared.set(data);
                        expect(createHash('sha256').update(shared).digest('hex')).to.equal(
                            createHash('sha256').update(data).digest('hex')
                        );
                        await expect(
                            crypto.subtle.digest('SHA-256', shared as never)
                        ).to.be.rejectedWith(TypeError);
                        await expect(build.hash.hash(shared as never))
                            .to.be.rejectedWith(IsoCryptoInputError)
                            .and.eventually.have.property(
                                'message',
                                'Input bytes must not be backed by a SharedArrayBuffer, which Web Crypto refuses'
                            );
                    }),
                    { ...options, numRuns: 10 }
                );
            });

            test('PBKDF2', async function (this: Context) {
                this.timeout(10_000);
                await fc.assert(
                    fc.asyncProperty(
                        fc.uint8Array({ maxLength: 150 }),
                        fc.uint8Array({ maxLength: 40 }),
                        fc.integer({ min: 1, max: 20 }),
                        fc.integer({ min: 1, max: 200 }),
                        fc.constantFrom(...hashes),
                        async (secret, salt, iterations, length, { option, node, noble }) => {
                            const key = await build.derive.deriveKey(
                                { secret, salt },
                                {
                                    iterations,
                                    hash: option,
                                    size: length * 8,
                                    unsafeEmptySecret: secret.length === 0,
                                }
                            );
                            const expected = await pbkdf2Async(
                                secret,
                                salt,
                                iterations,
                                length,
                                node
                            );
                            expect(hex(key)).to.equal(expected.toString('hex'));
                            expect(hex(key)).to.equal(
                                hex(
                                    noblePbkdf2(noble, secret, salt, {
                                        c: iterations,
                                        dkLen: length,
                                    })
                                )
                            );
                        }
                    ),
                    options
                );
            });

            test('HKDF', async function (this: Context) {
                this.timeout(10_000);
                await fc.assert(
                    fc.asyncProperty(
                        fc.uint8Array({ maxLength: 150 }),
                        fc.uint8Array({ maxLength: 150 }),
                        fc.uint8Array({ maxLength: 300 }),
                        fc.constantFrom(...hashes),
                        fc.double({ min: 0, max: 1, noNaN: true }),
                        async (secret, salt, info, { option, node, noble }, fraction) => {
                            // Up to the most HKDF derives, 255 blocks of the hash
                            const blockBytes = noble.outputLen;
                            const length = Math.max(1, Math.round(fraction * 255 * blockBytes));
                            const key = await build.derive.deriveKey(
                                { secret, salt },
                                {
                                    info,
                                    algorithm: 'HKDF',
                                    hash: option,
                                    size: length * 8,
                                    unsafeEmptySecret: secret.length === 0,
                                }
                            );
                            expect(hex(key)).to.equal(
                                hex(
                                    new Uint8Array(
                                        await hkdfAsync(node, secret, salt, info, length)
                                    )
                                )
                            );
                            expect(hex(key)).to.equal(
                                hex(nobleHkdf(noble, secret, salt, info, length))
                            );
                        }
                    ),
                    options
                );
            });

            test('Key sizes that are not a positive multiple of 8 throw', async () => {
                for (const size of [0, 12, -8, 4.5, Number.NaN]) {
                    for (const algorithm of [{ iterations: 1 }, { algorithm: 'HKDF' }] as const) {
                        await expect(
                            build.derive.deriveKey(
                                { secret: 'secret', salt: 'salt' },
                                { ...algorithm, size }
                            )
                        ).to.be.rejectedWith(
                            IsoCryptoInputError,
                            `Key size must be a positive multiple of 8 bits, got ${size}`
                        );
                    }
                }
            });

            test('PBKDF2 iterations that are not a positive integer throw', async () => {
                for (const iterations of [0, -1, 1.5, Number.POSITIVE_INFINITY]) {
                    await expect(
                        build.derive.deriveKey({ secret: 'secret', salt: 'salt' }, { iterations })
                    ).to.be.rejectedWith(
                        IsoCryptoInputError,
                        `PBKDF2 iterations must be a positive integer, got ${iterations}`
                    );
                }
            });

            test('encrypt and decrypt', async function (this: Context) {
                this.timeout(10_000);
                await fc.assert(
                    fc.asyncProperty(
                        bytes,
                        fc.uint8Array({ maxLength: 80 }),
                        fc.constantFrom(...encryptions),
                        fc.constantFrom(...hashes),
                        fc.constantFrom(0x00, 0x7f, 0xfe, 0xff),
                        async (data, secret, encryption, { option, node }, ivByte) => {
                            const hashed = createHash(node).update(secret).digest();
                            const key = fitKey(hashed, encryption);
                            const isShort = hashed.length < key.length;
                            const settings = {
                                encryption,
                                hash: option,
                                unsafeEmptySecret: secret.length === 0,
                                unsafeFitKey: isShort,
                            };
                            if (isShort) {
                                await expect(
                                    build.encrypt.encrypt(
                                        { data, secret },
                                        { ...settings, unsafeFitKey: false }
                                    )
                                ).to.be.rejectedWith(IsoCryptoInputError);
                                if (encryption.mode === 'GCM') {
                                    return;
                                }
                            }

                            const encrypted = await build.encrypt.encrypt(
                                { data, secret },
                                settings
                            );
                            expect(
                                hex(
                                    oracleDecrypt(
                                        encryption,
                                        key,
                                        encrypted.iv,
                                        encrypted.encrypted
                                    )
                                )
                            ).to.equal(hex(data));

                            // A chosen IV: a counter that is all 1s wraps around within the content
                            const iv = new Uint8Array(encryption.mode === 'GCM' ? 12 : 16);
                            iv.fill(ivByte);
                            const oracleEncrypted = oracleEncrypt(encryption, key, iv, data);
                            const decrypted = await build.encrypt.decrypt(
                                { encrypted: new Uint8Array(oracleEncrypted), iv, secret },
                                settings
                            );
                            expect(hex(decrypted)).to.equal(hex(data));
                        }
                    ),
                    options
                );
            });

            test('ECC public keys', async () => {
                await fc.assert(
                    fc.asyncProperty(privateKey, ({ curve, key }) => {
                        const ecdh = createECDH(curves[curve].openssl);
                        ecdh.setPrivateKey(keyBytes(key, curve));
                        const compressed = ecdh.getPublicKey(null, 'compressed');
                        expect(
                            hex(build.ecc.generateEccPublicKey(keyBytes(key, curve), curve))
                        ).to.equal(compressed.toString('hex'));
                        // Without its leading zero bytes, as `node:crypto` returns a private key
                        const stripped = ecdh.getPrivateKey();
                        expect(
                            hex(build.ecc.generateEccPublicKey(new Uint8Array(stripped), curve))
                        ).to.equal(compressed.toString('hex'));
                    }),
                    options
                );
            });

            test('ECC public keys in hybrid form throw, which node:crypto accepts', async () => {
                await fc.assert(
                    fc.asyncProperty(privateKey, async ({ curve, key }) => {
                        const ecdh = createECDH(curves[curve].openssl);
                        ecdh.setPrivateKey(keyBytes(key, curve));
                        const hybrid = new Uint8Array(ecdh.getPublicKey(null, 'hybrid'));
                        const peer = createECDH(curves[curve].openssl);
                        peer.generateKeys();
                        // node:crypto takes it as the uncompressed key
                        expect(hex(peer.computeSecret(hybrid))).to.equal(
                            hex(peer.computeSecret(ecdh.getPublicKey()))
                        );
                        const message =
                            'Public key is in hybrid form (prefix 06 or 07), which iso-crypto does not support: ' +
                            'give it compressed or uncompressed';
                        await expect(
                            build.ecc.eccEncrypt(
                                {
                                    data: 'data',
                                    privateKey: new Uint8Array(peer.getPrivateKey()),
                                    publicKey: hybrid,
                                },
                                { curve }
                            )
                        )
                            .to.be.rejectedWith(IsoCryptoInputError)
                            .and.eventually.have.property('message', message);
                        for (const convert of [compressEccPublicKey, decompressEccPublicKey]) {
                            expect(() => convert(hybrid, curve))
                                .to.throw(IsoCryptoInputError)
                                .with.property('message', message);
                        }
                    }),
                    { ...options, numRuns: 20 }
                );
            });

            test('ECC private keys outside [1, n) throw', async () => {
                for (const [curve, { bytes: length, order }] of Object.entries(curves) as [
                    CurveName,
                    (typeof curves)[CurveName],
                ][]) {
                    const peer = build.ecc.generateEccPublicKey(new Uint8Array([7]), curve);
                    for (const key of [0n, order, order + 1n, 2n ** BigInt(length * 8) - 1n]) {
                        expect(() =>
                            build.ecc.generateEccPublicKey(keyBytes(key, curve), curve)
                        ).to.throw(
                            IsoCryptoInputError,
                            `Private key is not valid for the ${curve} curve`
                        );
                        await expect(
                            build.ecc.eccEncrypt(
                                { data: 'data', privateKey: keyBytes(key, curve), publicKey: peer },
                                { curve }
                            )
                        ).to.be.rejectedWith(
                            IsoCryptoInputError,
                            `Private key is not valid for the ${curve} curve`
                        );
                    }
                    expect(() => build.ecc.generateEccPublicKey(new Uint8Array(0), curve)).to.throw(
                        IsoCryptoInputError,
                        `Private key is not valid for the ${curve} curve`
                    );
                }
            });

            test('eccEncrypt agrees with node:crypto ECDH', async function (this: Context) {
                this.timeout(10_000);
                await fc.assert(
                    fc.asyncProperty(
                        privateKey,
                        fc.constantFrom(...encryptions),
                        fc.uint8Array({ maxLength: 100 }),
                        async ({ curve, key }, encryption, data) => {
                            const peer = createECDH(curves[curve].openssl);
                            peer.generateKeys();
                            const ecdh = createECDH(curves[curve].openssl);
                            ecdh.setPrivateKey(keyBytes(key, curve));
                            const shared = new Uint8Array(peer.computeSecret(ecdh.getPublicKey()));

                            const encrypted = await build.ecc.eccEncrypt(
                                {
                                    data,
                                    privateKey: keyBytes(key, curve),
                                    publicKey: new Uint8Array(
                                        peer.getPublicKey(null, 'compressed')
                                    ),
                                },
                                { curve, encryption }
                            );
                            expect(hex(encrypted.publicKey)).to.equal(
                                ecdh.getPublicKey(null, 'compressed').toString('hex')
                            );
                            const aesKey =
                                encryption.mode === 'GCM'
                                    ? new Uint8Array(
                                          await hkdfAsync(
                                              'sha256',
                                              shared,
                                              new Uint8Array(0),
                                              `iso-crypto ECDH ${curve} AES-${encryption.size}-GCM`,
                                              encryption.size / 8
                                          )
                                      )
                                    : fitKey(shared, encryption);
                            expect(
                                hex(
                                    oracleDecrypt(
                                        encryption,
                                        aesKey,
                                        encrypted.iv,
                                        encrypted.encrypted
                                    )
                                )
                            ).to.equal(hex(data));
                        }
                    ),
                    { ...options, numRuns: 20 }
                );
            });
        });
    }

    test('Compressing and decompressing ECC public keys, whole or damaged', async () => {
        const convert = (key: Uint8Array, curve: CurveName, form: 'compressed' | 'uncompressed') =>
            // Typed as text too, for the encoding it isn't given
            hex(
                new Uint8Array(
                    ECDH.convertKey(
                        key,
                        curves[curve].openssl,
                        undefined,
                        undefined,
                        form
                    ) as Buffer
                )
            );
        const attempt = (convertKey: () => string): string => {
            try {
                return convertKey();
            } catch {
                return 'refused';
            }
        };
        await fc.assert(
            fc.asyncProperty(
                privateKey,
                fc.nat(),
                fc.integer({ min: 0, max: 255 }),
                ({ curve, key }, index, damage) => {
                    const ecdh = createECDH(curves[curve].openssl);
                    ecdh.setPrivateKey(keyBytes(key, curve));
                    const publicKey = new Uint8Array(ecdh.getPublicKey());
                    // Any byte but the prefix, or none
                    publicKey[1 + (index % (publicKey.length - 1))]! ^= damage;
                    for (const [form, run] of [
                        ['compressed', compressEccPublicKey],
                        ['uncompressed', decompressEccPublicKey],
                    ] as const) {
                        expect(attempt(() => hex(run(publicKey, curve)))).to.equal(
                            attempt(() => convert(publicKey, curve, form))
                        );
                    }
                }
            ),
            options
        );
    });
});
