import type { Uint8ArrayBuffer } from 'iso-crypto';
import type * as Ed25519 from '#ed25519';
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { expectTypeOf } from 'expect-type';
import * as fc from 'fast-check';
import { stub, verifyAndRestore } from 'sinon';
import { expect } from '@leyman/expect';
import * as IsoCrypto from 'iso-crypto';
import { IsoCryptoInputError } from 'iso-crypto';
import { afterEach, suite, test } from 'mocha-chain';
import * as BrowserEd25519 from '#internal/iso/ed25519/browser.js';
import * as NodeEd25519 from '#internal/iso/ed25519/node.js';
import { isUsablePoint, isVerified } from '#internal/iso/ed25519/verify.js';

const fromHex = (text: string): Uint8ArrayBuffer => IsoCrypto.decode({ text, encoding: 'hex' });
const toHex = (bytes: Uint8ArrayBuffer): string => IsoCrypto.encode(bytes, 'hex');

/**
 * Test vectors of RFC 8032.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc8032#section-7.1}
 */
const rfc8032 = [
    {
        name: '1',
        privateKey: '9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60',
        publicKey: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a',
        data: '',
        signature:
            'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b',
    },
    {
        name: '2',
        privateKey: '4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb',
        publicKey: '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c',
        data: '72',
        signature:
            '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00',
    },
    {
        name: '3',
        privateKey: 'c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7',
        publicKey: 'fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025',
        data: 'af82',
        signature:
            '6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a',
    },
    {
        name: '1024',
        privateKey: 'f5e5767cf153319517630f226876b86c8160cc583bc013744c6bf255f5cc0ee5',
        publicKey: '278117fc144c72340f67d0f2316e8386ceffbf2b2428c9c51fef7c597f1d426e',
        data: '08b8b2b733424243760fe426a4b54908632110a66c2f6591eabd3345e3e4eb98fa6e264bf09efe12ee50f8f54e9f77b1e355f6c50544e23fb1433ddf73be84d879de7c0046dc4996d9e773f4bc9efe5738829adb26c81b37c93a1b270b20329d658675fc6ea534e0810a4432826bf58c941efb65d57a338bbd2e26640f89ffbc1a858efcb8550ee3a5e1998bd177e93a7363c344fe6b199ee5d02e82d522c4feba15452f80288a821a579116ec6dad2b3b310da903401aa62100ab5d1a36553e06203b33890cc9b832f79ef80560ccb9a39ce767967ed628c6ad573cb116dbefefd75499da96bd68a8a97b928a8bbc103b6621fcde2beca1231d206be6cd9ec7aff6f6c94fcd7204ed3455c68c83f4a41da4af2b74ef5c53f1d8ac70bdcb7ed185ce81bd84359d44254d95629e9855a94a7c1958d1f8ada5d0532ed8a5aa3fb2d17ba70eb6248e594e1a2297acbbb39d502f1a8c6eb6f1ce22b3de1a1f40cc24554119a831a9aad6079cad88425de6bde1a9187ebb6092cf67bf2b13fd65f27088d78b7e883c8759d2c4f5c65adb7553878ad575f9fad878e80a0c9ba63bcbcc2732e69485bbc9c90bfbd62481d9089beccf80cfe2df16a2cf65bd92dd597b0707e0917af48bbb75fed413d238f5555a7a569d80c3414a8d0859dc65a46128bab27af87a71314f318c782b23ebfe808b82b0ce26401d2e22f04d83d1255dc51addd3b75a2b1ae0784504df543af8969be3ea7082ff7fc9888c144da2af58429ec96031dbcad3dad9af0dcbaaaf268cb8fcffead94f3c7ca495e056a9b47acdb751fb73e666c6c655ade8297297d07ad1ba5e43f1bca32301651339e22904cc8c42f58c30c04aafdb038dda0847dd988dcda6f3bfd15c4b4c4525004aa06eeff8ca61783aacec57fb3d1f92b0fe2fd1a85f6724517b65e614ad6808d6f6ee34dff7310fdc82aebfd904b01e1dc54b2927094b2db68d6f903b68401adebf5a7e08d78ff4ef5d63653a65040cf9bfd4aca7984a74d37145986780fc0b16ac451649de6188a7dbdf191f64b5fc5e2ab47b57f7f7276cd419c17a3ca8e1b939ae49e488acba6b965610b5480109c8b17b80e1b7b750dfc7598d5d5011fd2dcc5600a32ef5b52a1ecc820e308aa342721aac0943bf6686b64b2579376504ccc493d97e6aed3fb0f9cd71a43dd497f01f17c0e2cb3797aa2a2f256656168e6c496afc5fb93246f6b1116398a346f1a641f3b041e989f7914f90cc2c7fff357876e506b50d334ba77c225bc307ba537152f3f1610e4eafe595f6d9d90d11faa933a15ef1369546868a7f3a45a96768d40fd9d03412c091c6315cf4fde7cb68606937380db2eaaa707b4c4185c32eddcdd306705e4dc1ffc872eeee475a64dfac86aba41c0618983f8741c5ef68d3a101e8a3b8cac60c905c15fc910840b94c00a0b9d0',
        signature:
            '0aab4c900501b3e24d7cdf4663326a3a87df5e4843b2cbdb67cbf6e460fec350aa5371b1508f9f4528ecea23c436d94b5e8fcd4f681e30a6ac00a9704a188a03',
    },
    {
        name: 'SHA(abc)',
        privateKey: '833fe62409237b9d62ec77587520911e9a759cec1d19755b7da901b96dca3d42',
        publicKey: 'ec172b93ad5e563bf4932c70e1245034c35467ef2efd4d64ebf819683467e2bf',
        data: 'ddaf35a193617abacc417349ae20413112e6fa4e89a97ea20a9eeee64b55d39a2192992a274fc1a836ba3c23a3feebbd454d4423643ce80e2a9ac94fa54ca49f',
        signature:
            'dc2a4459e7369633a52b1bf277839a00201009a3efbf3ecb69bea2186c26b58909351fc9ac90b3ecfdfbc7c66431e0303dca179c138ac17ad9bef1177331a704',
    },
] as const;

/**
 * Cases that Ed25519 implementations disagree on: small-order keys and points, points not written the one way RFC 8032
 * writes them, and an S out of range.
 *
 * @see {@link https://github.com/novifinancial/ed25519-speccheck/blob/65519336fda78a3d016e947df6d82848aca0c9da/cases.json}
 */
const speccheck = [
    {
        data: '8c93255d71dcab10e8f379c26200f3c7bd5f09d9bc3068d3ef4edeb4853022b6',
        publicKey: 'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa',
        signature:
            'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a0000000000000000000000000000000000000000000000000000000000000000',
    },
    {
        data: '9bd9f44f4dcc75bd531b56b2cd280b0bb38fc1cd6d1230e14861d861de092e79',
        publicKey: 'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa',
        signature:
            'f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43a5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04',
    },
    {
        data: 'aebf3f2601a0c8c5d39cc7d8911642f740b78168218da8471772b35f9d35b9ab',
        publicKey: 'f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43',
        signature:
            'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa8c4bd45aecaca5b24fb97bc10ac27ac8751a7dfe1baff8b953ec9f5833ca260e',
    },
    {
        data: '9bd9f44f4dcc75bd531b56b2cd280b0bb38fc1cd6d1230e14861d861de092e79',
        publicKey: 'cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d',
        signature:
            '9046a64750444938de19f227bb80485e92b83fdb4b6506c160484c016cc1852f87909e14428a7a1d62e9f22f3d3ad7802db02eb2e688b6c52fcd6648a98bd009',
    },
    {
        data: 'e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec4011eaccd55b53f56c',
        publicKey: 'cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d',
        signature:
            '160a1cb0dc9c0258cd0a7d23e94d8fa878bcb1925f2c64246b2dee1796bed5125ec6bc982a269b723e0668e540911a9a6a58921d6925e434ab10aa7940551a09',
    },
    {
        data: 'e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec4011eaccd55b53f56c',
        publicKey: 'cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d',
        signature:
            '21122a84e0b5fca4052f5b1235c80a537878b38f3142356b2c2384ebad4668b7e40bc836dac0f71076f9abe3a53f9c03c1ceeeddb658d0030494ace586687405',
    },
    {
        data: '85e241a07d148b41e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec40',
        publicKey: '442aad9f089ad9e14647b1ef9099a1ff4798d78589e66f28eca69c11f582a623',
        signature:
            'e96f66be976d82e60150baecff9906684aebb1ef181f67a7189ac78ea23b6c0e547f7690a0e2ddcd04d87dbc3490dc19b3b3052f7ff0538cb68afb369ba3a514',
    },
    {
        data: '85e241a07d148b41e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec40',
        publicKey: '442aad9f089ad9e14647b1ef9099a1ff4798d78589e66f28eca69c11f582a623',
        signature:
            '8ce5b96c8f26d0ab6c47958c9e68b937104cd36e13c33566acd2fe8d38aa19427e71f98a473474f2f13f06f97c20d58cc3f54b8bd0d272f42b695dd7e89a8c22',
    },
    {
        data: '9bedc267423725d473888631ebf45988bad3db83851ee85c85e241a07d148b41',
        publicKey: 'f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43',
        signature:
            'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff03be9678ac102edcd92b0210bb34d7428d12ffc5df5f37e359941266a4e35f0f',
    },
    {
        data: '9bedc267423725d473888631ebf45988bad3db83851ee85c85e241a07d148b41',
        publicKey: 'f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43',
        signature:
            'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffca8c5b64cd208982aa38d4936621a4775aa233aa0505711d8fdcfdaa943d4908',
    },
    {
        data: 'e96b7021eb39c1a163b6da4e3093dcd3f21387da4cc4572be588fafae23c155b',
        publicKey: 'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
        signature:
            'a9d55260f765261eb9b84e106f665e00b867287a761990d7135963ee0a7d59dca5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04',
    },
    {
        data: '39a591f5321bbe07fd5a23dc2f39d025d74526615746727ceefd6e82ae65c06f',
        publicKey: 'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff',
        signature:
            'a9d55260f765261eb9b84e106f665e00b867287a761990d7135963ee0a7d59dca5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04',
    },
] as const;

/**
 * The field's prime.
 */
const p = 2n ** 255n - 19n;

/**
 * Encode a point as RFC 8032 does, from a y that may be out of range.
 *
 * @param y - y coordinate
 * @param signBit - sign of x
 * @returns 32 bytes, little-endian, with the sign as the highest bit
 */
const encodePoint = (y: bigint, signBit: bigint): Uint8ArrayBuffer =>
    fromHex((y + signBit * 2n ** 255n).toString(16).padStart(64, '0')).toReversed();

/**
 * The two y of the points of order 8. The first is that of the key of the speccheck's cases 0 and 1.
 */
const order8 = [
    0x7a03ac92_77fdc74e_c6cc392c_fa53202a_0f67100d_760b3cba_4fd84d3d_706a17c7n,
    0x05fc536d_880238b1_3933c6d3_05acdfd5_f098eff2_89f4c345_b027b2c2_8f95e826n,
];
const smallOrderPoints = [0n, 1n, p - 1n, ...order8].flatMap(y =>
    [0n, 1n].map(signBit => encodePoint(y, signBit))
);
// Every y from p up that fits in 255 bits, each another way to write a y below 19
const nonCanonicalPoints = Array.from({ length: 19 }, (_, i) => p + BigInt(i)).flatMap(y =>
    [0n, 1n].map(signBit => encodePoint(y, signBit))
);
// No point has y = 2
const offCurve = encodePoint(2n, 0n);

const [, { data, privateKey, publicKey, signature }] = rfc8032;
const signed = {
    data: fromHex(data),
    publicKey: fromHex(publicKey),
    signature: fromHex(signature),
};

suite('Ed25519', () => {
    test('types', () => {
        expectTypeOf<typeof Ed25519>().toEqualTypeOf(BrowserEd25519);
        expectTypeOf<typeof Ed25519>().toEqualTypeOf(NodeEd25519);
        expectTypeOf(IsoCrypto).toExtend<typeof Ed25519>();
    });

    for (const [name, source] of [
        ['Browser', BrowserEd25519],
        ['Node', NodeEd25519],
    ] as const) {
        suite(name, () => {
            for (const vector of rfc8032) {
                test(`RFC 8032 test ${vector.name}`, async () => {
                    const key = fromHex(vector.privateKey);
                    const content = fromHex(vector.data);
                    expect(toHex(await source.generateEd25519PublicKey(key))).to.equal(
                        vector.publicKey
                    );
                    // The same bytes every time on Node.js, where both builds run here, but not on every platform
                    expect(
                        toHex(await source.signEd25519({ data: content, privateKey: key }))
                    ).to.equal(vector.signature);
                    expect(
                        await source.verifyEd25519({
                            data: content,
                            publicKey: fromHex(vector.publicKey),
                            signature: fromHex(vector.signature),
                        })
                    ).to.equal(true);
                });
            }

            test('Agrees with node:crypto on generated inputs', async () => {
                const bytes = (length: number) =>
                    fc.uint8Array({ minLength: length, maxLength: length });
                await fc.assert(
                    fc.asyncProperty(
                        bytes(32),
                        fc.uint8Array({ maxLength: 200 }),
                        async (seed, generated) => {
                            const key = new Uint8Array(seed);
                            const content = new Uint8Array(generated);
                            const nodeKey = createPrivateKey({
                                key: Buffer.concat([
                                    Buffer.from('302e020100300506032b657004220420', 'hex'),
                                    key,
                                ]),
                                format: 'der',
                                type: 'pkcs8',
                            });
                            const nodePublicKey = createPublicKey(nodeKey);

                            const derived = await source.generateEd25519PublicKey(key);
                            expect(IsoCrypto.encode(derived, 'base64url')).to.equal(
                                nodePublicKey.export({ format: 'jwk' }).x
                            );
                            const ours = await source.signEd25519({
                                data: content,
                                privateKey: key,
                            });
                            expect(verify(null, content, nodePublicKey, ours)).to.equal(true);
                            const theirs = new Uint8Array(sign(null, content, nodeKey));
                            const params = { publicKey: derived, signature: theirs };
                            expect(
                                await source.verifyEd25519({ ...params, data: content })
                            ).to.equal(true);
                            expect(
                                await source.verifyEd25519({
                                    ...params,
                                    data: new Uint8Array([...content, 0]),
                                })
                            ).to.equal(false);
                        }
                    ),
                    { numRuns: 60, seed: 20_261_223 }
                );
            });

            test('Generates a new private key each time', async () => {
                const keys = await Promise.all([
                    source.generateEd25519PrivateKey(),
                    source.generateEd25519PrivateKey(),
                ]);
                expect(keys.map(({ byteLength }) => byteLength)).to.deep.equal([32, 32]);
                expect(toHex(keys[0])).not.to.equal(toHex(keys[1]));
            });

            test('Takes text in any encoding', async () => {
                const text = await source.signEd25519({
                    data: 'text',
                    privateKey: { text: privateKey, encoding: 'hex' },
                });
                expect(
                    await source.verifyEd25519({
                        data: { text: '74657874', encoding: 'hex' },
                        publicKey: { text: publicKey, encoding: 'hex' },
                        signature: {
                            text: IsoCrypto.encode(text, 'base64'),
                            encoding: 'base64',
                        },
                    })
                ).to.equal(true);
            });

            test('Refuses a signature with any byte changed', async () => {
                for (const [index, byte] of signed.signature.entries()) {
                    const altered = signed.signature.with(index, byte ^ 1);
                    expect(
                        await source.verifyEd25519({ ...signed, signature: altered }),
                        `byte ${index}`
                    ).to.equal(false);
                }
            });

            test('Refuses a signature of any other length', async () => {
                for (const length of [0, 1, 32, 63, 65, 128]) {
                    const resized = new Uint8Array(length);
                    resized.set(signed.signature.subarray(0, length));
                    expect(
                        await source.verifyEd25519({ ...signed, signature: resized }),
                        `${length} bytes`
                    ).to.equal(false);
                }
            });

            test("Refuses another key's signature", async () => {
                const other = fromHex(rfc8032[2].publicKey);
                expect(await source.verifyEd25519({ ...signed, publicKey: other })).to.equal(false);
            });

            test('Refuses every signature for a key that is no point on the curve', async () => {
                expect(await source.verifyEd25519({ ...signed, publicKey: offCurve })).to.equal(
                    false
                );
            });

            test('Refuses every signature for a small-order or non-canonical key, or R', async () => {
                for (const point of [...smallOrderPoints, ...nonCanonicalPoints]) {
                    const withPoint = new Uint8Array(signed.signature);
                    withPoint.set(point);
                    expect(
                        await Promise.all([
                            source.verifyEd25519({ ...signed, publicKey: point }),
                            source.verifyEd25519({ ...signed, signature: withPoint }),
                        ]),
                        toHex(point)
                    ).to.deep.equal([false, false]);
                }
            });

            test('Accepts only case 3 of the speccheck', async () => {
                const answers = await Promise.all(
                    speccheck.map(async params =>
                        source.verifyEd25519({
                            data: fromHex(params.data),
                            publicKey: fromHex(params.publicKey),
                            signature: fromHex(params.signature),
                        })
                    )
                );
                expect(answers.map(isValid => (isValid ? 'T' : 'f')).join('')).to.equal(
                    'fffTffffffff'
                );
            });
        });
    }

    suite('Checks before the platform', () => {
        // A platform that accepts everything it sees, as Node.js refuses these points itself and so can't show that
        // the check does
        const isAccepted = stub<unknown[], Promise<boolean>>().resolves(true);

        afterEach(() => {
            isAccepted.resetHistory();
        });

        test('Passes on what a signer makes', async () => {
            expect(await isVerified(isAccepted, signed)).to.equal(true);
            expect(isAccepted.calledOnceWithExactly(signed)).to.equal(true);
        });

        test('Refuses a small-order or non-canonical key', async () => {
            for (const point of [...smallOrderPoints, ...nonCanonicalPoints]) {
                expect(
                    await isVerified(isAccepted, { ...signed, publicKey: point }),
                    toHex(point)
                ).to.equal(false);
            }
            expect(isAccepted.called).to.equal(false);
        });

        test('Refuses a small-order or non-canonical R', async () => {
            for (const point of [...smallOrderPoints, ...nonCanonicalPoints]) {
                const withPoint = new Uint8Array(signed.signature);
                withPoint.set(point);
                expect(
                    await isVerified(isAccepted, { ...signed, signature: withPoint }),
                    toHex(point)
                ).to.equal(false);
            }
            expect(isAccepted.called).to.equal(false);
        });

        test('Leaves every other point to the platform', () => {
            const others = [2n, 3n, 18n, 19n, p - 2n, ...order8.map(y => y + 1n)].flatMap(y => [
                encodePoint(y, 0n),
                encodePoint(y, 1n),
            ]);
            for (const point of others) {
                expect(isUsablePoint(point), toHex(point)).to.equal(true);
            }
        });
    });

    suite('Errors', () => {
        afterEach(() => {
            verifyAndRestore();
        });

        const short = new Uint8Array(31);
        const long = new Uint8Array(33);
        const failures: readonly (readonly [
            name: string,
            message: string,
            run: (source: typeof Ed25519) => Promise<unknown>,
        ])[] = [
            [
                'a private key too short to sign with',
                'Ed25519 private key must be 32 bytes, got 31',
                async source => source.signEd25519({ data: 'data', privateKey: short }),
            ],
            [
                'a private key too long for its public key',
                'Ed25519 private key must be 32 bytes, got 33',
                async source => source.generateEd25519PublicKey(long),
            ],
            [
                'a public key too short, whatever the signature',
                'Ed25519 public key must be 32 bytes, got 31',
                async source =>
                    source.verifyEd25519({ data: 'data', publicKey: short, signature: '' }),
            ],
            [
                'a public key too long',
                'Ed25519 public key must be 32 bytes, got 33',
                async source => source.verifyEd25519({ ...signed, publicKey: long }),
            ],
            [
                'params of null to sign with',
                "signEd25519's params must be an object",
                async source => source.signEd25519(null as never),
            ],
            [
                'params of null to verify with',
                "verifyEd25519's params must be an object",
                async source => source.verifyEd25519(null as never),
            ],
            [
                'data of null to sign',
                'Input must be a string',
                async source =>
                    source.signEd25519({ data: null as never, privateKey: fromHex(privateKey) }),
            ],
            [
                'a signature that is not InputText',
                'Input must be a string',
                async source => source.verifyEd25519({ ...signed, signature: null as never }),
            ],
        ];

        for (const [name, message, run] of failures) {
            test(`Both builds throw the same IsoCryptoInputError for ${name}`, async () => {
                const [browser, node] = (await Promise.all([
                    expect(run(BrowserEd25519)).to.be.rejectedWith(IsoCryptoInputError, message),
                    expect(run(NodeEd25519)).to.be.rejectedWith(IsoCryptoInputError, message),
                ])) as [Error, Error];
                expect(browser.message).to.equal(node.message);
            });
        }

        test('A browser without Ed25519 is an IsoCryptoInputError', async () => {
            const notSupported = new DOMException('Unrecognized name.', 'NotSupportedError');
            stub(crypto.subtle, 'importKey').rejects(notSupported);

            for (const result of [
                BrowserEd25519.generateEd25519PublicKey(fromHex(privateKey)),
                BrowserEd25519.signEd25519({ data: 'data', privateKey: fromHex(privateKey) }),
                BrowserEd25519.verifyEd25519(signed),
            ]) {
                await expect(result)
                    .to.be.rejectedWith(
                        IsoCryptoInputError,
                        "Ed25519 is not supported by this platform's Web Crypto"
                    )
                    .and.eventually.have.property('cause', notSupported);
            }
        });
    });
});
