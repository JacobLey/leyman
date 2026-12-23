import type { Uint8ArrayBuffer } from 'iso-crypto';
import type * as Seal from '#seal';
import { createCipheriv } from 'node:crypto';
import { Aes256Gcm, CipherSuite, DhkemP256HkdfSha256, HkdfSha256 } from '@hpke/core';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import * as IsoCrypto from 'iso-crypto';
import { IsoCryptoDecryptionError, IsoCryptoInputError } from 'iso-crypto';
import { suite, test } from 'mocha-chain';
import * as BrowserEcdh from '#internal/iso/ecdh/browser.js';
import * as NodeEcdh from '#internal/iso/ecdh/node.js';
import * as BrowserHmac from '#internal/iso/hmac/browser.js';
import * as NodeHmac from '#internal/iso/hmac/node.js';
import * as BrowserSeal from '#internal/iso/seal/browser.js';
import { decapsulate, encapsulate, keySchedule } from '#internal/iso/seal/hpke.js';
import * as NodeSeal from '#internal/iso/seal/node.js';

const fromHex = (text: string): Uint8ArrayBuffer => IsoCrypto.decode({ text, encoding: 'hex' });
const toHex = (bytes: Uint8ArrayBuffer): string => IsoCrypto.encode(bytes, 'hex');

/**
 * The first encryption of the CFRG's official test vector for base mode with DHKEM(P-256, HKDF-SHA256), HKDF-SHA256 and
 * AES-256-GCM.
 *
 * @see {@link https://github.com/cfrg/draft-irtf-cfrg-hpke/blob/5f503c564da00b0687b3de75f1dfbdfc4079ad31/test-vectors.json}
 */
const vector = {
    info: '4f6465206f6e2061204772656369616e2055726e',
    recipientPrivateKey: '317f915db7bc629c48fe765587897e01e282d3e8445f79f27f65d031a88082b2',
    ephemeralPrivateKey: '90345e3a1d116c1dd39ae76d95ab858c142223a63e44f8f85318cfa91a84858e',
    recipientPublicKey:
        '04abc7e49a4c6b3566d77d0304addc6ed0e98512ffccf505e6a8e3eb25c685136f853148544876de76c0f2ef99cdc3a05ccf5ded7860c7c021238f9e2073d2356c',
    enc: '04c06b4f6bebc7bb495cb797ab753f911aff80aefb86fd8b6fcc35525f3ab5f03e0b21bd31a86c6048af3cb2d98e0d3bf01da5cc4c39ff5370d331a4f1f7d5a4e0',
    sharedSecret: '48893fecd82f7c3456af6a42d8f56325d21e08c10fa81299986aaff54cde7b49',
    key: 'ee16802a936d5f544771131900ee6973d0551de9e852ece2ef34bf0d5f9e1d1d',
    nonce: '9bc50980832a7b4b58c40161',
    aad: '436f756e742d30',
    data: '4265617574792069732074727574682c20747275746820626561757479',
    ciphertext:
        '58c61a45059d0c5704560e9d88b564a8b63f1364b8d1fcb3c4c6ddc1d291742465e902cd216f8908da49f8f96f',
};

const builds = [
    ['Browser', BrowserSeal],
    ['Node', NodeSeal],
] as const;

// An HPKE implementation that shares nothing with this one
const suiteOfOthers = new CipherSuite({
    kem: new DhkemP256HkdfSha256(),
    kdf: new HkdfSha256(),
    aead: new Aes256Gcm(),
});

const bob = fromHex(vector.recipientPrivateKey);
const bobPublic = IsoCrypto.generateEccPublicKey(bob);
const bobUncompressed = fromHex(vector.recipientPublicKey);
const data = 'Hello, would you like a cup of tea?';
const options = { info: 'chat v1' };

const failedAuthentication =
    'Sealed message failed authentication: the message, private key or info differ from what was sealed';
const notAPoint = 'Sealed message has an ephemeral public key that is not a point on the curve';

suite('Seal', () => {
    test('types', () => {
        expectTypeOf<typeof Seal>().toEqualTypeOf(BrowserSeal);
        expectTypeOf<typeof Seal>().toEqualTypeOf(NodeSeal);
        expectTypeOf(IsoCrypto).toExtend<typeof Seal>();
    });

    suite("HPKE's official vector", () => {
        for (const [name, { ecdhParty }, { hmac }] of [
            ['Browser', BrowserEcdh, BrowserHmac],
            ['Node', NodeEcdh, NodeHmac],
        ] as const) {
            test(`${name} encapsulates the shared secret`, async () => {
                const ephemeral = ecdhParty(fromHex(vector.ephemeralPrivateKey), 'p256');
                const { enc, sharedSecret } = await encapsulate(hmac, ephemeral, bobUncompressed);
                expect(toHex(enc)).to.equal(vector.enc);
                expect(toHex(sharedSecret)).to.equal(vector.sharedSecret);
            });

            test(`${name} decapsulates the shared secret`, async () => {
                const sharedSecret = await decapsulate(
                    hmac,
                    ecdhParty(bob, 'p256'),
                    fromHex(vector.enc)
                );
                expect(toHex(sharedSecret)).to.equal(vector.sharedSecret);
            });

            test(`${name} derives the key and nonce, which give the ciphertext`, async () => {
                const { key, nonce } = await keySchedule(
                    hmac,
                    fromHex(vector.sharedSecret),
                    fromHex(vector.info)
                );
                expect(toHex(key)).to.equal(vector.key);
                expect(toHex(nonce)).to.equal(vector.nonce);

                // With node:crypto, as `seal` has no `aad`
                const cipher = createCipheriv('aes-256-gcm', key, nonce);
                cipher.setAAD(fromHex(vector.aad));
                const ciphertext = Buffer.concat([
                    cipher.update(fromHex(vector.data)),
                    cipher.final(),
                    cipher.getAuthTag(),
                ]);
                expect(ciphertext.toString('hex')).to.equal(vector.ciphertext);
            });
        }
    });

    for (const [name, { open, seal }] of builds) {
        suite(name, () => {
            suite('With another HPKE implementation', () => {
                // What another language passes as HPKE's `info`: the version, then the `info` option
                const hpkeInfo = new Uint8Array([1, ...IsoCrypto.decode(options.info)]);

                test('Seals what it opens', async () => {
                    const sealed = await seal({ data, publicKey: bobPublic }, options);
                    const opened = await suiteOfOthers.open(
                        {
                            recipientKey: await suiteOfOthers.kem.deserializePrivateKey(bob),
                            enc: sealed.slice(1, 66),
                            info: hpkeInfo,
                        },
                        sealed.slice(66)
                    );
                    expect(sealed[0]).to.equal(1);
                    expect(IsoCrypto.encode(new Uint8Array(opened))).to.equal(data);
                });

                const sealElsewhere = async (info: Uint8ArrayBuffer): Promise<Uint8ArrayBuffer> => {
                    const { enc, ct } = await suiteOfOthers.seal(
                        {
                            recipientPublicKey:
                                await suiteOfOthers.kem.deserializePublicKey(bobUncompressed),
                            info,
                        },
                        IsoCrypto.decode(data)
                    );
                    return new Uint8Array([1, ...new Uint8Array(enc), ...new Uint8Array(ct)]);
                };

                test('Opens what it seals', async () => {
                    const sealed = await sealElsewhere(hpkeInfo);
                    const opened = await open({ sealed, privateKey: bob }, options);
                    expect(IsoCrypto.encode(opened)).to.equal(data);
                });

                test("Refuses what it seals without the version in HPKE's info", async () => {
                    const sealed = await sealElsewhere(hpkeInfo.slice(1));
                    await expect(open({ sealed, privateKey: bob }, options)).to.be.rejectedWith(
                        IsoCryptoDecryptionError,
                        failedAuthentication
                    );
                });
            });

            for (const [otherName, other] of builds) {
                test(`Opens what the ${otherName} build seals`, async () => {
                    const sealed = await other.seal({ data, publicKey: bobPublic }, options);
                    const opened = await open({ sealed, privateKey: bob }, options);
                    expect(IsoCrypto.encode(opened)).to.equal(data);
                });
            }

            test('Seals for a compressed or an uncompressed public key', async () => {
                const opened = await Promise.all(
                    [bobPublic, bobUncompressed].map(async publicKey =>
                        open({ sealed: await seal({ data, publicKey }), privateKey: bob })
                    )
                );
                expect(opened.map(bytes => IsoCrypto.encode(bytes))).to.deep.equal([data, data]);
            });

            test('Is 82 bytes longer than the data, which may be empty', async () => {
                const sealed = await seal({ data: '', publicKey: bobPublic });
                expect(sealed.byteLength).to.equal(82);
                const opened = await open({ sealed, privateKey: bob });
                expect(opened.byteLength).to.equal(0);

                const longer = await seal({ data: new Uint8Array(1000), publicKey: bobPublic });
                expect(longer.byteLength).to.equal(1082);
            });

            test('Never seals the same data the same way', async () => {
                const [first, second] = await Promise.all([
                    seal({ data, publicKey: bobPublic }),
                    seal({ data, publicKey: bobPublic }),
                ]);
                // A new ephemeral key, and so a new key and nonce
                expect(toHex(first.subarray(1, 66))).not.to.equal(toHex(second.subarray(1, 66)));
                expect(toHex(first.subarray(66))).not.to.equal(toHex(second.subarray(66)));
            });

            test('Takes text in any encoding', async () => {
                const sealed = await seal(
                    {
                        data: { text: toHex(IsoCrypto.decode(data)), encoding: 'hex' },
                        publicKey: { text: toHex(bobPublic), encoding: 'hex' },
                    },
                    { info: { text: toHex(IsoCrypto.decode(options.info)), encoding: 'hex' } }
                );
                const opened = await open(
                    {
                        sealed: {
                            text: IsoCrypto.encode(sealed, 'base64url'),
                            encoding: 'base64url',
                        },
                        privateKey: { text: toHex(bob), encoding: 'hex' },
                    },
                    options
                );
                expect(IsoCrypto.encode(opened)).to.equal(data);
            });

            test('Refuses a message with any byte changed', async () => {
                const sealed = await seal({ data, publicKey: bobPublic }, options);
                for (const [index, byte] of sealed.entries()) {
                    await expect(
                        open(
                            {
                                sealed: sealed.with(index, byte ^ 1),
                                privateKey: bob,
                            },
                            options
                        ),
                        `byte ${index}`
                    ).to.be.rejectedWith(IsoCryptoDecryptionError);
                }
            });

            test('Refuses a message cut anywhere, or with a byte added', async () => {
                const sealed = await seal({ data, publicKey: bobPublic }, options);
                for (const length of sealed.keys()) {
                    await expect(
                        open({ sealed: sealed.subarray(0, length), privateKey: bob }, options),
                        `${length} bytes`
                    ).to.be.rejectedWith(IsoCryptoDecryptionError);
                }
                await expect(
                    open({ sealed: new Uint8Array([...sealed, 0]), privateKey: bob }, options)
                ).to.be.rejectedWith(IsoCryptoDecryptionError);
            });

            test('Refuses another private key', async () => {
                const sealed = await seal({ data, publicKey: bobPublic });
                const eve = await IsoCrypto.generateEccPrivateKey();
                await expect(open({ sealed, privateKey: eve })).to.be.rejectedWith(
                    IsoCryptoDecryptionError,
                    failedAuthentication
                );
            });

            test('Refuses another info, or none', async () => {
                const sealed = await seal({ data, publicKey: bobPublic }, options);
                for (const other of [undefined, {}, { info: '' }, { info: 'chat v2' }]) {
                    await expect(open({ sealed, privateKey: bob }, other)).to.be.rejectedWith(
                        IsoCryptoDecryptionError,
                        failedAuthentication
                    );
                }
            });

            test('Takes no info for an empty one', async () => {
                const sealed = await seal({ data, publicKey: bobPublic }, { info: undefined });
                const opened = await open({ sealed, privateKey: bob }, { info: '' });
                expect(IsoCrypto.encode(opened)).to.equal(data);
            });
        });
    }

    suite('Errors', () => {
        interface Failure {
            readonly name: string;
            readonly error: typeof IsoCryptoDecryptionError | typeof IsoCryptoInputError;
            readonly message: string;
            readonly run: (build: typeof Seal) => Promise<unknown>;
        }
        const openFailure = (
            name: string,
            message: string,
            alter: (sealed: Uint8ArrayBuffer) => Uint8ArrayBuffer
        ): Failure => ({
            name,
            message,
            error: IsoCryptoDecryptionError,
            run: async ({ open, seal }) => {
                const sealed = await seal({ data, publicKey: bobPublic });
                return open({ sealed: alter(sealed), privateKey: bob });
            },
        });
        const sealFailure = (
            name: string,
            message: string,
            publicKey: Uint8ArrayBuffer
        ): Failure => ({
            name,
            message,
            error: IsoCryptoInputError,
            run: async ({ seal }) => seal({ data, publicKey }),
        });
        const x = bobPublic.subarray(1);
        // The curve's order is odd, so no point (x, 0) is on it
        const offCurve = new Uint8Array([4, ...x, ...new Uint8Array(32)]);
        // An `info` that isn't `InputText`, as untyped code can pass it
        const nullInfo = { info: null as never };
        const invalidInput = 'Input must be a string, a Uint8Array';

        const failures: readonly Failure[] = [
            openFailure(
                'an empty message',
                'Sealed message must be at least 82 bytes, got 0',
                () => new Uint8Array(0)
            ),
            openFailure(
                'a message shorter than one of no data',
                'Sealed message must be at least 82 bytes, got 81',
                sealed => sealed.subarray(0, 81)
            ),
            openFailure(
                'an unknown version',
                'Sealed message has version 2, which this version of iso-crypto does not know: it opens version 1',
                sealed => sealed.with(0, 2)
            ),
            openFailure(
                'an unknown version, however short',
                'Sealed message has version 0, which this version of iso-crypto does not know: it opens version 1',
                () => new Uint8Array(1)
            ),
            openFailure('an ephemeral key off the curve', notAPoint, sealed => {
                const altered = new Uint8Array(sealed);
                altered.set(offCurve, 1);
                return altered;
            }),
            openFailure('an ephemeral key in hybrid form', notAPoint, sealed =>
                sealed.with(1, 6 + (sealed[65]! % 2))
            ),
            openFailure('an altered tag', failedAuthentication, sealed =>
                sealed.with(sealed.length - 1, sealed.at(-1)! ^ 1)
            ),
            {
                name: 'a private key out of range, whatever the message',
                error: IsoCryptoInputError,
                message:
                    "Private key is not valid for the p256 curve: it must be from 1 up to the curve's order",
                run: async ({ open }) =>
                    open({ sealed: new Uint8Array(0), privateKey: new Uint8Array(32) }),
            },
            {
                name: 'info of null to open with',
                error: IsoCryptoInputError,
                message: invalidInput,
                run: async ({ open }) =>
                    open({ sealed: new Uint8Array(0), privateKey: bob }, nullInfo),
            },
            {
                name: 'a message that is not InputText',
                error: IsoCryptoInputError,
                message: invalidInput,
                run: async ({ open }) => open({ sealed: null as never, privateKey: bob }),
            },
            {
                name: 'params of null to open with',
                error: IsoCryptoInputError,
                message: "open's params must be an object",
                run: async ({ open }) => open(null as never),
            },
            {
                name: 'options of null to open with',
                error: IsoCryptoInputError,
                message: "open's options must be an object or undefined",
                run: async ({ open }) =>
                    open({ sealed: new Uint8Array(0), privateKey: bob }, null as never),
            },
            {
                name: 'params of null to seal with',
                error: IsoCryptoInputError,
                message: "seal's params must be an object",
                run: async ({ seal }) => seal(null as never),
            },
            {
                name: 'options of null to seal with',
                error: IsoCryptoInputError,
                message: "seal's options must be an object or undefined",
                run: async ({ seal }) => seal({ data, publicKey: bobPublic }, null as never),
            },
            {
                name: 'info of null to seal with',
                error: IsoCryptoInputError,
                message: invalidInput,
                run: async ({ seal }) => seal({ data, publicKey: bobPublic }, nullInfo),
            },
            sealFailure(
                'an uncompressed public key off the curve',
                'Public key is not a point on the curve',
                offCurve
            ),
            sealFailure(
                'a compressed public key off the curve',
                'Public key is not a point on the curve',
                // No point on P-256 has x = 1
                fromHex(`02${'1'.padStart(64, '0')}`)
            ),
            sealFailure(
                'a public key of p384',
                'Public key is not a compressed or uncompressed key for the curve',
                IsoCrypto.generateEccPublicKey(new Uint8Array([7]), 'p384')
            ),
            sealFailure(
                'a public key in hybrid form',
                'Public key is in hybrid form',
                bobUncompressed.with(0, 6 + (bobUncompressed.at(-1)! % 2))
            ),
        ];

        for (const { name, error, message, run } of failures) {
            test(`Both builds throw the same ${error.name} for ${name}`, async () => {
                const [browser, node] = (await Promise.all([
                    expect(run(BrowserSeal)).to.be.rejectedWith(error, message),
                    expect(run(NodeSeal)).to.be.rejectedWith(error, message),
                ])) as [Error, Error];
                expect(browser.message).to.equal(node.message);
            });
        }

        test("Gives the platform's error as the cause where it refused the message", async () => {
            for (const { open, seal } of [BrowserSeal, NodeSeal]) {
                const sealed = await seal({ data, publicKey: bobPublic });
                await expect(open({ sealed, privateKey: new Uint8Array([7]) }))
                    .to.be.rejectedWith(IsoCryptoDecryptionError)
                    .and.eventually.have.property('cause')
                    .that.is.instanceOf(Error);
            }
        });
    });
});
