import type * as Derive from '#derive';
import type * as Ecc from '#ecc';
import type * as Encrypt from '#encrypt';
import type * as Hash from '#hash';
import type * as Hmac from '#hmac';
import type * as Random from '#random';
import { expectTypeOf } from 'expect-type';
import { stub, verifyAndRestore } from 'sinon';
import { expect } from '@leyman/expect';
import * as IsoCrypto from 'iso-crypto';
import { IsoCryptoDecryptionError, IsoCryptoError, IsoCryptoInputError } from 'iso-crypto';
import * as Legacy from 'iso-crypto/unsafe-legacy-errors';
import { afterEach, suite, test } from 'mocha-chain';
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
import { legacyError, ownError } from '#internal/iso/lib/errors.js';
import { unsafeLegacyErrors } from '#internal/iso/lib/legacy-errors.js';
import * as BrowserRandom from '#internal/iso/random/browser.js';
import * as NodeRandom from '#internal/iso/random/node.js';

interface Build {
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
        derive: BrowserDerive,
        ecc: BrowserEcc,
        encrypt: BrowserEncrypt,
        hash: BrowserHash,
        hmac: BrowserHmac,
        random: BrowserRandom,
    },
    Node: {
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

/**
 * Every kind of failure, and what each build throws for it.
 */
const failures: readonly Failure[] = [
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
        run: async build => build.derive.deriveKey({ secret, salt: 'salt' }, { size: 12 }),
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
        message: 'Random byte count must be from 0 to 2147483647, got -1',
        run: async build => build.random.randomBytes(-1),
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
        error: IsoCryptoInputError,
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
        error: IsoCryptoInputError,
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
        name: 'An empty GCM IV',
        error: IsoCryptoInputError,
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
        message: 'Public key is not a compressed or uncompressed key for the curve',
        run: async build =>
            build.ecc.eccDecrypt({
                privateKey,
                encrypted: new Uint8Array(32),
                iv: new Uint8Array(12),
                publicKey: offCurveKey.with(0, 5),
            }),
        outcomes: {
            Browser: own(Error, {
                message: 'Public key is not a compressed or uncompressed key for the curve',
            }),
            Node: publicKeyRejectedByNode,
        },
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
        name: 'A public key of another curve',
        error: IsoCryptoInputError,
        // A p384 key has neither length a p256 key has
        message: 'Public key is not a compressed or uncompressed key for the curve',
        run: async build =>
            build.ecc.eccEncrypt({
                privateKey,
                data: 'data',
                publicKey: IsoCrypto.generateEccPublicKey(new Uint8Array([7]), 'p384'),
            }),
        outcomes: {
            Browser: platform(DOMException, { name: 'DataError' }),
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

    suite('In the browser', () => {
        afterEach(() => {
            verifyAndRestore();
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

        test('Wraps every function, and nothing else', () => {
            const isFunction = ([, value]: [string, unknown]) =>
                typeof value === 'function' && !Object.hasOwn(value, 'prototype');
            const functions = Object.entries(IsoCrypto).filter(entry => isFunction(entry));
            const others = Object.entries(IsoCrypto).filter(entry => !isFunction(entry));

            expect(
                functions.filter(([name, fn]) => Reflect.get(Legacy, name) === fn)
            ).to.deep.equal([]);
            expect(
                others.filter(([name, value]) => Reflect.get(Legacy, name) !== value)
            ).to.deep.equal([]);
            expect(Legacy.IsoCryptoInputError).to.equal(IsoCryptoInputError);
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
