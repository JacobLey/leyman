import type { InputText } from 'iso-crypto';
import { expect } from '@leyman/expect';
import { decode, encode, IsoCryptoInputError } from 'iso-crypto';
import { suite, test } from 'mocha-chain';
import * as BrowserDerive from '#internal/iso/derive/browser.js';
import * as NodeDerive from '#internal/iso/derive/node.js';
import * as BrowserEncrypt from '#internal/iso/encrypt/browser.js';
import * as NodeEncrypt from '#internal/iso/encrypt/node.js';
import * as BrowserHash from '#internal/iso/hash/browser.js';
import * as NodeHash from '#internal/iso/hash/node.js';
import * as BrowserHmac from '#internal/iso/hmac/browser.js';
import * as NodeHmac from '#internal/iso/hmac/node.js';

const builds = {
    Browser: { ...BrowserDerive, ...BrowserEncrypt, ...BrowserHash, ...BrowserHmac },
    Node: { ...NodeDerive, ...NodeEncrypt, ...NodeHash, ...NodeHmac },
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
        secret: { text: 'AwoRGB8mLTQ7QklQV15lbHN6gYiPlp2kq7K5wMfO1dx==', encoding: 'base64' },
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

    test('encode of text with a lone surrogate gives U+FFFD with unsafe-lossy-utf8', () => {
        const input = { text: cutText, encoding: 'unsafe-lossy-utf8' } as const;
        expect(encode(input)).to.equal('Party \u{FFFD}');
        expect(encode(input, 'unsafe-lossy-utf8')).to.equal('Party \u{FFFD}');
        expect(encode(input, 'base64')).to.equal('UGFydHkg77+9');
    });

    test('Base64 reads any padding and leftover bits', () => {
        const read = (text: string): string[] =>
            (['base64', 'base64url'] as const).map(encoding => encode({ text, encoding }, 'hex'));
        for (const [text, bytes] of [
            ['-_-_-_Q=======', 'fbffbffbf4'],
            ['q8F', 'abc1'],
            ['q8F===', 'abc1'],
            ['q 8\nF= =', 'abc1'],
            ['====', ''],
            ['=', ''],
        ] as const) {
            expect(read(text), text).to.deep.equal([bytes, bytes]);
        }
    });
});
