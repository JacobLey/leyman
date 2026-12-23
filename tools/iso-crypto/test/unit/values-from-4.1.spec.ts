import type { Curve, Encryption, Hash, InputText } from 'iso-crypto';
import { expect } from '@leyman/expect';
import { decode, encode, IsoCryptoInputError } from 'iso-crypto';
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

const builds = {
    Browser: { ...BrowserDerive, ...BrowserEcc, ...BrowserEncrypt, ...BrowserHash, ...BrowserHmac },
    Node: { ...NodeDerive, ...NodeEcc, ...NodeEncrypt, ...NodeHash, ...NodeHmac },
};

const data = 'This is my message';
// Cut in the middle of the emoji, which leaves half of its surrogate pair
const cutText = 'Party \u{1F389}'.slice(0, 7);

/**
 * What iso-crypto 4.1.0 gave for a secret, all in hex. These values can't change: data in use depends on them.
 */
interface Fixture {
    readonly name: string;
    /**
     * The secret as it was passed to 4.1.0, where it is now refused.
     */
    readonly refused?: InputText;
    /**
     * What reads as 4.1.0 read the secret.
     */
    readonly secret: Exclude<InputText, string | Uint8Array>;
    /**
     * `hash` option it was encrypted with.
     */
    readonly keyHash: 'raw' | undefined;
    readonly encrypted: string;
    readonly iv: string;
    /**
     * The secret decoded, hashed, as the secret of an HMAC of `data`, and in PBKDF2.
     */
    readonly results: readonly string[];
}

const fixtures: readonly Fixture[] = [
    {
        name: 'text after a byte order mark',
        secret: { text: '\u{FEFF}Gr\u{FC}\u{DF}e \u{1F389}', encoding: 'utf8' },
        keyHash: undefined,
        encrypted: 'ca4ccfb553010d313d2f8a0f3bc1f1f9dda8a20ccbb3293d3d015fe374961ea608c5',
        iv: 'e148756a0e957e143721ff7c',
        results: [
            'efbbbf4772c3bcc39f6520f09f8e89',
            '7d0e6956137f58dce759aa1e6e9c2ce8b547333d25cfa0f6a633649b87166df7',
            'fc1b8692688ee57553e2c315c7fc389db7d8414026104c02eac5d17054d848fd',
            '69dd0a7e2dd838907b8bbb15be09d87984f4d5fb2967ddb673904ac0e222f215',
        ],
    },
    {
        name: 'wrapped base64',
        secret: {
            text: 'AwoRGB8mLTQ7QklQV15l\r\nbHN6gYiPlp2kq7K5wMfO1dw=',
            encoding: 'base64url',
        },
        keyHash: 'raw',
        encrypted: '5bc701bc71719f48102a7c569368bf6336fdfaa4514e07f09bdcb6fe9b567b957e77',
        iv: '20535ae5f0a6472197b176f9',
        results: [
            '030a11181f262d343b424950575e656c737a81888f969da4abb2b9c0c7ced5dc',
            'ab5f8b5cb9435354c7b58603592d5faf081e17ceb05f7a7c67f4b666f12ca457',
            'a806716311421f38e5efe43f6fb9c76a5e70474b75ef56c5fa32d53bfb5a6ec7',
            '690659b3b8592530c8cd6ca3608426d06048fee3f64735b19e9f9b3fd529dac9',
        ],
    },
    {
        name: 'text with a lone surrogate',
        refused: cutText,
        secret: { text: cutText, encoding: 'unsafe-lossy-utf8' },
        keyHash: undefined,
        encrypted: 'a9f9dbf411820ca8ec6fb0fad6ac8629291ebbdeaf1b5b31c4e81e10fda51b548842',
        iv: '8c432432d61146299d7ba930',
        results: [
            '506172747920efbfbd',
            '4fa95352ead0e2929ee39007fd4a09f4355a7945bf701026c5e1eddb01f72fb6',
            'ad4c72095b389b89282cc43c9ecd263d1b02864fbb5e7bf54893487569d299cf',
            '3a5fa33d954b8584a3f99a41cd78c2583fb2ca7299f2bf7d0298ef1ff0092e28',
        ],
    },
    {
        // `...1dw=` as `encode` writes it: a leftover bit is set, and there is a second `=`
        name: 'base64 with a leftover bit and too much padding',
        refused: { text: 'AwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dx==', encoding: 'base64' },
        secret: {
            text: 'AwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dx==',
            encoding: 'unsafe-loose-base64',
        },
        keyHash: 'raw',
        encrypted: '7f8d3c7211ffd927a29a1f0f6cd9c088f9f5f30e4d0b65ef164b4baa40eefc1f5208',
        iv: 'f819914fd57e40ba974d3a79',
        results: [
            '030a11181f262d343b424950575e656c737a81888f969da4abb2b9c0c7ced5dc',
            'ab5f8b5cb9435354c7b58603592d5faf081e17ceb05f7a7c67f4b666f12ca457',
            'a806716311421f38e5efe43f6fb9c76a5e70474b75ef56c5fa32d53bfb5a6ec7',
            '690659b3b8592530c8cd6ca3608426d06048fee3f64735b19e9f9b3fd529dac9',
        ],
    },
    {
        name: 'hex of odd length',
        refused: { text: 'abc', encoding: 'hex' },
        secret: { text: 'abc', encoding: 'unsafe-loose-hex' },
        keyHash: undefined,
        encrypted: '523809476ab21a015743773b31db2c59735822fd861cefe30c3190ce8fb0b99a0a4b',
        iv: '74e63a97cbb39d2d2848ace4',
        results: [
            '0abc',
            '1870348e36542f82a2bb6b134f9bda817cbc1f946dda37a0cce5b5221b9f0304',
            'c6711a04b42e2adb9a8551549eedf8a4aad3491aa1706342e4073a53423a25ba',
            '0681aef7db9622fd72e872f287e5d417c599af58104a2cfb60d47ec6b47c8064',
        ],
    },
];

/**
 * What iso-crypto 4.1.0 encrypted `data` to with a secret that now takes an option, in hex.
 */
interface OptionFixture {
    readonly name: string;
    readonly secret: InputText;
    readonly options: { readonly encryption?: Encryption; readonly hash?: Hash };
    /**
     * What to add to the options to use the secret as 4.1.0 did.
     */
    readonly optIn: Readonly<Record<string, true>>;
    readonly encrypted: string;
    readonly iv: string;
}

const optionFixtures: readonly OptionFixture[] = [
    {
        name: 'AES-256-CBC and a raw key of 1 byte',
        secret: new Uint8Array([7]),
        options: { encryption: { cipher: 'AES', size: 256, mode: 'CBC' }, hash: 'raw' },
        optIn: { unsafeFitKey: true },
        encrypted: 'b62c01a151e4c796857840459984c2970285590f72a49a4bb1f829b92ec1d68d',
        iv: 'fc557490ccdaf7fdd921cd124dbc29a2',
    },
    {
        name: 'AES-256-CBC and a raw key of 40 bytes',
        secret: Uint8Array.from({ length: 40 }, (_, i) => i),
        options: { encryption: { cipher: 'AES', size: 256, mode: 'CBC' }, hash: 'raw' },
        optIn: { unsafeFitKey: true },
        encrypted: 'bd0703e24cd2787829b92c1f8241eef8819fe2eb7eb11b28c19ef26aa7ceec73',
        iv: '0e945dead2bb473a1a7491de836415d8',
    },
    {
        name: 'AES-256-CBC and a SHA1 hash',
        secret: 'secret',
        options: {
            encryption: { cipher: 'AES', size: 256, mode: 'CBC' },
            hash: { algorithm: 'SHA1' },
        },
        optIn: { unsafeFitKey: true },
        encrypted: 'af449ed4f23cf69605100c726892db87e8871c9b481a60f2bbf9b5a774d87cfd',
        iv: 'e0c25b6ccc517aef59b258eb747e68ec',
    },
    {
        name: 'AES-256-CTR and a raw key of 1 byte',
        secret: new Uint8Array([7]),
        options: { encryption: { cipher: 'AES', size: 256, mode: 'CTR' }, hash: 'raw' },
        optIn: { unsafeFitKey: true },
        encrypted: '60b7fd642ed646d94f59557d28d3c2efc151',
        iv: '6377bc6780a79428a0d46aecd566c8db',
    },
    {
        name: 'AES-256-CTR and a raw key of 40 bytes',
        secret: Uint8Array.from({ length: 40 }, (_, i) => i),
        options: { encryption: { cipher: 'AES', size: 256, mode: 'CTR' }, hash: 'raw' },
        optIn: { unsafeFitKey: true },
        encrypted: '78dc59afe4c928941ca9805905d7b7d02e72',
        iv: '26d1aa41fb334a435dbe475a9178b42c',
    },
    {
        name: 'AES-256-CTR and a SHA1 hash',
        secret: 'secret',
        options: {
            encryption: { cipher: 'AES', size: 256, mode: 'CTR' },
            hash: { algorithm: 'SHA1' },
        },
        optIn: { unsafeFitKey: true },
        encrypted: '0979bb7aa351b2e9a27ed928daecc137dc47',
        iv: 'd909c938b61f5ac7873f8e86117f5233',
    },
    {
        name: 'an empty secret',
        secret: '',
        options: {},
        optIn: { unsafeEmptySecret: true },
        encrypted: 'e256b7b9f16e3507b66311aa60c80d3bb4768cde3cc9081d61d6de4a642a332cfbc0',
        iv: '6170c9ce4d4c20b72b71b3fc',
    },
    {
        name: 'AES-256-CTR and an empty raw key',
        secret: '',
        options: { encryption: { cipher: 'AES', size: 256, mode: 'CTR' }, hash: 'raw' },
        optIn: { unsafeEmptySecret: true, unsafeFitKey: true },
        encrypted: 'ba6477ad1643afef225b72f79edc15e18cd2',
        iv: '7e02f8706f2d931b4e42a76213756658',
    },
];

/**
 * What iso-crypto 4.1.0 encrypted `data` to for the public key of 8, with the private key 7, in hex. CBC and CTR use
 * the shared secret as the key, which is longer than it for most of these.
 */
const eccFixtures: readonly {
    readonly curve: Curve;
    readonly encryption: Encryption;
    readonly encrypted: string;
    readonly iv: string;
}[] = [
    {
        curve: 'p256',
        encryption: { cipher: 'AES', size: 256, mode: 'CBC' },
        encrypted: 'f5ac756f06be10c174791e98b68ad96216af6799cedc6ee60a29d471a22f3271',
        iv: '47fdfc943af52944e915b022941c72a6',
    },
    {
        curve: 'p256',
        encryption: { cipher: 'AES', size: 128, mode: 'CTR' },
        encrypted: 'a59f2b398a3301c6cc681501ea368ba73c48',
        iv: 'e17080673d5ee5c40c0210de1905fd35',
    },
    {
        curve: 'p384',
        encryption: { cipher: 'AES', size: 256, mode: 'CBC' },
        encrypted: 'e4b720caa9ffac84c02dd78b7973a50df1a1cac215bf12b82ef63309788cdf73',
        iv: 'aadb3a9718a9b2af1188eea83f1cdc6d',
    },
    {
        curve: 'p384',
        encryption: { cipher: 'AES', size: 128, mode: 'CTR' },
        encrypted: 'f613b694f4ffb3cc330a2b3142cc23bcb76b',
        iv: 'c041e58b2ea8380452ea3c4b52a54f2a',
    },
    {
        curve: 'p521',
        encryption: { cipher: 'AES', size: 256, mode: 'CBC' },
        encrypted: '90516b7c935fd3b2a30093aaf2b8a9fae633e61f07d1e203eb5d243e34e27af4',
        iv: '3c998fac6938ff026385b6d189f87362',
    },
    {
        curve: 'p521',
        encryption: { cipher: 'AES', size: 128, mode: 'CTR' },
        encrypted: '40a8468a8e93e9eac02afa5f86dd359a5407',
        iv: 'a199a25942b7c0fb9531bbdfbd24ace3',
    },
];

const hex = (text: string) => ({ text, encoding: 'hex' }) as const;

suite('Values from iso-crypto 4.1.0', () => {
    for (const [buildName, build] of Object.entries(builds)) {
        for (const { name, refused, secret, keyHash, encrypted, iv, results } of fixtures) {
            test(`${buildName} decrypts what it encrypted with ${name}`, async () => {
                const decrypted = await build.decrypt(
                    { encrypted: hex(encrypted), iv: hex(iv), secret },
                    { hash: keyHash }
                );
                expect(encode(decrypted)).to.equal(data);
            });

            test(`${buildName} decodes, hashes, signs and derives the same from ${name}`, async () => {
                const actual = await Promise.all([
                    build.hash(secret),
                    build.hmac({ data, secret }),
                    build.deriveKey({ secret, salt: 'salt' }, { iterations: 1 }),
                ]);
                expect(
                    [decode(secret), ...actual].map(bytes => encode(bytes, 'hex'))
                ).to.deep.equal(results);
            });

            if (refused !== undefined) {
                test(`${buildName} refuses ${name}, and names the encoding to pass`, async () => {
                    await Promise.all(
                        [
                            build.decrypt(
                                { encrypted: hex(encrypted), iv: hex(iv), secret: refused },
                                { hash: keyHash }
                            ),
                            build.encrypt({ data, secret: refused }, { hash: keyHash }),
                            build.hash(refused),
                            build.hmac({ data, secret: refused }),
                            build.deriveKey({ secret: refused, salt: 'salt' }, { iterations: 1 }),
                        ].map(async result => {
                            await expect(result).to.be.rejectedWith(
                                IsoCryptoInputError,
                                `'${secret.encoding}'`
                            );
                        })
                    );
                });
            }
        }
    }

    for (const [buildName, build] of Object.entries(builds)) {
        for (const { name, secret, options, optIn, encrypted, iv } of optionFixtures) {
            const params = { encrypted: hex(encrypted), iv: hex(iv), secret };

            test(`${buildName} decrypts ${name} with ${Object.keys(optIn).join(' and ')}`, async () => {
                const decrypted = await build.decrypt(params, { ...options, ...optIn });
                expect(encode(decrypted)).to.equal(data);
            });

            test(`${buildName} refuses ${name}, and names each option to pass`, async () => {
                // Each on its own is still refused, for want of the other
                for (const missing of Object.keys(optIn)) {
                    const others = { ...options, ...optIn, [missing]: undefined };
                    const message = `${missing}: true`;
                    await expect(build.decrypt(params, others)).to.be.rejectedWith(
                        IsoCryptoInputError,
                        message
                    );
                    await expect(build.encrypt({ data, secret }, others)).to.be.rejectedWith(
                        IsoCryptoInputError,
                        message
                    );
                }
            });
        }

        for (const [name, options, key] of [
            [
                'PBKDF2',
                { iterations: 1 },
                'f135c27993baf98773c5cdb40a5706ce6a345cde61b000a67858650cd6a324d7',
            ],
            [
                'HKDF',
                { algorithm: 'HKDF' },
                '3575f53d43a910da7c16d7ec27dce663b83bb193d183b5eb3c3bdab69e35efed',
            ],
        ] as const) {
            test(`${buildName} derives a key from an empty secret with ${name} only with unsafeEmptySecret`, async () => {
                for (const secret of [
                    '',
                    new Uint8Array(0),
                    { text: '', encoding: 'hex' },
                ] as const) {
                    const params = { secret, salt: 'salt' };
                    expect(
                        encode(
                            await build.deriveKey(params, { ...options, unsafeEmptySecret: true }),
                            'hex'
                        )
                    ).to.equal(key);
                    for (const unsafeEmptySecret of [undefined, false]) {
                        await expect(
                            build.deriveKey(params, { ...options, unsafeEmptySecret })
                        ).to.be.rejectedWith(IsoCryptoInputError, 'unsafeEmptySecret: true');
                    }
                }
            });
        }

        test(`${buildName} derives the key of 4.1.0's default with 600,000 iterations`, async () => {
            const params = { secret: 'password', salt: 'salt' };
            const derived = await build.deriveKey(params, { iterations: 600_000 });
            expect(encode(derived, 'hex')).to.equal(
                '669cfe52482116fda1aa2cbe409b2f56c8e4563752b7a28f6eaab614ee005178'
            );
        });

        for (const { curve, encryption, encrypted, iv } of eccFixtures) {
            test(`${buildName} eccDecrypt reads AES-${encryption.size}-${encryption.mode} of ${curve} without an option`, async () => {
                const decrypted = await build.eccDecrypt(
                    {
                        encrypted: hex(encrypted),
                        iv: hex(iv),
                        privateKey: new Uint8Array([8]),
                        publicKey: build.generateEccPublicKey(new Uint8Array([7]), curve),
                    },
                    { curve, encryption }
                );
                expect(encode(decrypted)).to.equal(data);
            });
        }
    }

    test('encode of text with a lone surrogate gives U+FFFD with unsafe-lossy-utf8', () => {
        const input = { text: cutText, encoding: 'unsafe-lossy-utf8' } as const;
        expect(encode(input)).to.equal('Party \u{FFFD}');
        expect(encode(input, 'unsafe-lossy-utf8')).to.equal('Party \u{FFFD}');
        expect(encode(input, 'base64')).to.equal('UGFydHkg77+9');
    });
});
