import type * as Encrypt from '#encrypt';
import { createCipheriv } from 'node:crypto';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import * as IsoCrypto from 'iso-crypto';
import { before, suite, test } from 'mocha-chain';
import * as BrowserEncrypt from '#internal/iso/encrypt/browser.js';
import * as NodeEncrypt from '#internal/iso/encrypt/node.js';

suite('Encrypt', () => {
    test('types', () => {
        expectTypeOf<typeof Encrypt>().toEqualTypeOf(BrowserEncrypt);
        expectTypeOf<typeof Encrypt>().toEqualTypeOf(NodeEncrypt);
        expectTypeOf(IsoCrypto).toExtend<typeof Encrypt>();
        // GCM only allows key sizes every browser supports
        expectTypeOf<{
            cipher: 'AES';
            size: 192;
            mode: 'GCM';
        }>().not.toExtend<IsoCrypto.Encryption>();
        expectTypeOf<{ cipher: 'AES'; size: 192; mode: 'CTR' }>().toExtend<IsoCrypto.Encryption>();
        expectTypeOf(IsoCrypto.unsafeLegacyEncryption).toEqualTypeOf<IsoCrypto.Encryption>();
    });

    interface SourceEncrypt {
        source: typeof Encrypt;
    }
    interface SourceTargetEncrypt extends SourceEncrypt {
        target: typeof Encrypt;
    }

    const successTest = async ({ source, target }: SourceTargetEncrypt) => {
        for (const encryption of [
            {
                cipher: 'AES',
                size: 128,
                mode: 'CBC',
            },
            {
                cipher: 'AES',
                size: 192,
                mode: 'CBC',
            },
            {
                cipher: 'AES',
                size: 256,
                mode: 'CBC',
            },
            {
                cipher: 'AES',
                size: 128,
                mode: 'CTR',
            },
            {
                cipher: 'AES',
                size: 192,
                mode: 'CTR',
            },
            {
                cipher: 'AES',
                size: 256,
                mode: 'CTR',
            },
            {
                cipher: 'AES',
                size: 128,
                mode: 'GCM',
            },
            {
                cipher: 'AES',
                size: 256,
                mode: 'GCM',
            },
            undefined,
            null,
        ] as const) {
            const data = 'This is my super secret data to encrypt';
            const secret = 'This is my super duper secret key';

            const options = encryption === null ? undefined : { encryption };

            const encrypted = await source.encrypt(
                {
                    data,
                    secret,
                },
                options
            );

            const decrypted = await target.decrypt(
                {
                    ...encrypted,
                    secret,
                },
                options
            );

            expect(IsoCrypto.encode(decrypted)).to.equal(data);
        }
    };

    const decryptTest = async ({ source }: SourceEncrypt) => {
        for (const { encryption, hash, iv, secret, encrypted, output, ...rest } of [
            {
                output: 'Leonardo Da Vinci, The Mona Lisa',
                secret: 'O, Draconian devil! Oh, lame saint!',
                encryption: { cipher: 'AES', size: 192, mode: 'CTR' },
                hash: { algorithm: 'SHA2', size: 384 },
                encrypted: '5525b239904a6ab41d7b1f041da96f8be655650179c8d953f52a301e3905ee9f',
                iv: '5b69237c4128b17c53387bf07b3d073f',
            },
            {
                output: 'Madonna on the Rocks',
                secret: 'So Dark the Con of Man',
                encryption: { cipher: 'AES', size: 256, mode: 'CBC' },
                // Shorter than the key
                hash: { algorithm: 'SHA1', size: 160 },
                unsafeFitKey: true,
                encrypted: '2bc1108106011c5fbe0015dfc6737c14e3b33038856b07a1f0490eb64e8fbbae',
                iv: '5fe63b2f7cca6145497d00cc368cca2b',
            },
            {
                output:
                    'The legend writ, the stain affected. The key in Silence undetected. ' +
                    "Fifty-five in iron pen, Mr. Matlack can't offend.",
                secret: 'The secret lies with Charlotte',
                encryption: { cipher: 'AES', size: 128, mode: 'CTR' },
                hash: { algorithm: 'SHA2', size: 512 },
                encrypted:
                    '9fce8e343c0842255d438661923dbc90996927ab4b8ed4902aa79e6a241fa664eda327166fe0a65fb1f4a' +
                    'fcd75d0e9798f7ad6a0872b13870984d20669cc034cf06654502cae4ed82a1692069fbe82a00a2eb098bd609fbf8' +
                    'd3e61baf86ffa738ff2adc78e2bd39ab4f0cd97bfe14646a5dfbe767b',
                iv: 'a7ad6006cd4984e685a6238eccad5502',
            },
            {
                output: 'Heere at the Wall.',
                secret:
                    'The vision to see the treasured past comes as the timely shadow crosses ' +
                    'in front of the house of Pass and Stow.',
                encryption: { cipher: 'AES', size: 192, mode: 'CBC' },
                hash: 'raw',
                unsafeFitKey: true,
                encrypted: 'cca33059a64e376493d855321b352616466d23c726fff6be7cd9cd6dec4a9dd2',
                iv: '2be4b60e9b83352a31ca278a4eae5e42',
            },
            {
                output: 'The Last Supper',
                secret: 'Opus Dei',
                encryption: { cipher: 'AES', size: 128, mode: 'GCM' },
                hash: { algorithm: 'SHA2', size: 256 },
                encrypted: 'c1a3501d16b1301f6b8f098973ca232aee0a103e3c52fa5dec61069904b36a',
                iv: '2211e15b3538484597b85ec5',
            },
        ] as const) {
            const decrypted = await source.decrypt(
                {
                    encrypted: { text: encrypted, encoding: 'hex' },
                    iv: { text: iv, encoding: 'hex' },
                    secret,
                },
                { encryption, hash, ...rest }
            );
            expect(IsoCrypto.encode(decrypted)).to.equal(output);
        }
    };

    const additionalDataTest = async ({ source, target }: SourceTargetEncrypt) => {
        const encryption = { cipher: 'AES', size: 256, mode: 'GCM' } as const;
        const data = 'Balance: 100';
        const secret = 'Bank vault';

        const encrypted = await source.encrypt(
            { data, secret },
            { encryption, additionalData: 'account-1' }
        );
        // Not part of the output
        expect(encrypted.encrypted).to.have.length(data.length + 16);

        const textEncoder = new TextEncoder();
        for (const additionalData of [
            'account-1',
            { text: '6163636f756e742d31', encoding: 'hex' },
            textEncoder.encode('account-1'),
        ] as const) {
            const decrypted = await target.decrypt(
                { ...encrypted, secret },
                { encryption, additionalData }
            );
            expect(IsoCrypto.encode(decrypted)).to.equal(data);
        }

        // Rejects different or missing additional data
        await expect(
            target.decrypt({ ...encrypted, secret }, { encryption, additionalData: 'account-2' })
        ).to.be.rejectedWith(Error);
        await expect(target.decrypt({ ...encrypted, secret }, { encryption })).to.be.rejectedWith(
            Error
        );
        const withoutAdditionalData = await source.encrypt({ data, secret }, { encryption });
        await expect(
            target.decrypt(
                { ...withoutAdditionalData, secret },
                { encryption, additionalData: 'account-1' }
            )
        ).to.be.rejectedWith(Error);

        // Only GCM authenticates it
        for (const mode of ['CBC', 'CTR'] as const) {
            const options = {
                encryption: { cipher: 'AES', size: 256, mode },
                additionalData: 'account-1',
            } as const;
            await expect(source.encrypt({ data, secret }, options)).to.be.rejectedWith(
                IsoCrypto.IsoCryptoInputError,
                `AES-${mode} does not authenticate additional data, only GCM does`
            );
            await expect(
                target.decrypt({ encrypted: '00', iv: '00', secret }, options)
            ).to.be.rejectedWith(
                IsoCrypto.IsoCryptoInputError,
                `AES-${mode} does not authenticate additional data, only GCM does`
            );
        }
    };

    const tamperTest = async ({ source, target }: SourceTargetEncrypt) => {
        const encryption = { cipher: 'AES', size: 256, mode: 'GCM' } as const;
        const secret = 'Holy Grail';
        const encrypted = await source.encrypt({ data: 'Rosslyn Chapel', secret }, { encryption });
        expect(encrypted.iv).to.have.length(12);
        // 14 bytes of content + 16 byte authentication tag
        expect(encrypted.encrypted).to.have.length(30);

        const altered = new Uint8Array(encrypted.encrypted);
        altered[0] = altered[0] === 0 ? 1 : 0;
        await expect(
            target.decrypt({ ...encrypted, encrypted: altered, secret }, { encryption })
        ).to.be.rejectedWith(Error);
        await expect(
            target.decrypt({ ...encrypted, secret: 'Wrong secret' }, { encryption })
        ).to.be.rejectedWith(Error);

        // Only the full 16 byte tag authenticates, not a truncated one
        const empty = await source.encrypt({ data: '', secret }, { encryption });
        expect(empty.encrypted).to.have.length(16);
        for (const length of [0, 4, 8, 12, 15]) {
            await expect(
                target.decrypt(
                    { ...empty, encrypted: empty.encrypted.slice(0, length), secret },
                    { encryption }
                )
            ).to.be.rejectedWith(
                IsoCrypto.IsoCryptoDecryptionError,
                'shorter than its 16 byte authentication tag'
            );
        }
    };

    const legacyTest = async ({ source }: SourceEncrypt) => {
        // Encrypted with the default before iso-crypto 3 (AES-256-CTR, SHA256 secret)
        const legacy = {
            encrypted: {
                text: 'f3372dafb8df1f291adb1289f16fd7e6a5c595832dc0486e65ce4c4eee',
                encoding: 'hex',
            },
            iv: { text: 'ecde51db0d9f786c435d8fe569046bff', encoding: 'hex' },
            secret: 'Old default secret',
        } as const;

        const decrypted = await source.decrypt(legacy, {
            encryption: IsoCrypto.unsafeLegacyEncryption,
        });
        expect(IsoCrypto.encode(decrypted)).to.equal('Encrypted before iso-crypto 3');

        // The default is now AES-256-GCM, which rejects it rather than returning garbage
        await expect(source.decrypt(legacy)).to.be.rejectedWith(Error);

        const encrypted = await source.encrypt({ data: 'New data', secret: 'New secret' });
        expect(encrypted.iv).to.have.length(12);
        const decryptedNew = await source.decrypt(
            { ...encrypted, secret: 'New secret' },
            { encryption: { cipher: 'AES', size: 256, mode: 'GCM' } }
        );
        expect(IsoCrypto.encode(decryptedNew)).to.equal('New data');
    };

    const keyLengthTest = async ({ source }: SourceEncrypt) => {
        const data = 'Mind the gap';
        const gcm256 = { cipher: 'AES', size: 256, mode: 'GCM' } as const;

        const roundTrip = async (
            secret: string | Uint8Array<ArrayBuffer>,
            options: Parameters<typeof source.encrypt>[1]
        ): Promise<string> => {
            const encrypted = await source.encrypt({ data, secret }, options);
            return IsoCrypto.encode(await source.decrypt({ ...encrypted, secret }, options));
        };

        // A raw key has to be exactly the key size
        expect(
            await roundTrip(
                Uint8Array.from({ length: 32 }, () => 1),
                { encryption: gcm256, hash: 'raw' }
            )
        ).to.equal(data);
        const shortKey = Uint8Array.from({ length: 16 }, () => 1);
        const longKey = Uint8Array.from({ length: 33 }, () => 1);
        for (const secret of [shortKey, longKey]) {
            await expect(
                source.encrypt({ data, secret }, { encryption: gcm256, hash: 'raw' })
            ).to.be.rejectedWith(
                IsoCrypto.IsoCryptoInputError,
                `AES-256-GCM needs a 32 byte key, got ${secret.length}`
            );
            await expect(
                source.decrypt(
                    { encrypted: new Uint8Array(32), iv: new Uint8Array(12), secret },
                    { encryption: gcm256, hash: 'raw' }
                )
            ).to.be.rejectedWith(
                IsoCrypto.IsoCryptoInputError,
                `AES-256-GCM needs a 32 byte key, got ${secret.length}`
            );
        }

        // ...and a hash at least that long
        await expect(
            source.encrypt(
                { data, secret: 'Short hash' },
                { encryption: gcm256, hash: { algorithm: 'SHA1' } }
            )
        ).to.be.rejectedWith(IsoCrypto.IsoCryptoInputError, 'the hash is only 20 bytes');
        expect(
            await roundTrip('Long enough hash', {
                encryption: { cipher: 'AES', size: 128, mode: 'GCM' },
                hash: { algorithm: 'SHA1' },
            })
        ).to.equal(data);

        // CBC and CTR follow the same rule, and take a key of any size with `unsafeFitKey`
        for (const mode of ['CBC', 'CTR'] as const) {
            const encryption = { cipher: 'AES', size: 256, mode } as const;
            const rightKey = Uint8Array.from({ length: 32 }, () => 1);
            expect(await roundTrip(rightKey, { encryption, hash: 'raw' })).to.equal(data);
            for (const secret of [new Uint8Array([1]), shortKey, longKey]) {
                const message =
                    `AES-256-${mode} needs a 32 byte key, got ${secret.length}. Derive one with \`deriveKey\`, or ` +
                    'hash the secret. To fit the key as iso-crypto 4 did, pass the option unsafeFitKey: true.';
                for (const unsafeFitKey of [undefined, false]) {
                    const options = { encryption, unsafeFitKey, hash: 'raw' } as const;
                    await expect(source.encrypt({ data, secret }, options)).to.be.rejectedWith(
                        IsoCrypto.IsoCryptoInputError,
                        message
                    );
                    await expect(
                        source.decrypt(
                            { encrypted: new Uint8Array(32), iv: new Uint8Array(16), secret },
                            options
                        )
                    ).to.be.rejectedWith(IsoCrypto.IsoCryptoInputError, message);
                }
                expect(
                    await roundTrip(secret, { encryption, hash: 'raw', unsafeFitKey: true })
                ).to.equal(data);
            }

            const sha1 = { encryption, hash: { algorithm: 'SHA1' } } as const;
            await expect(source.encrypt({ data, secret: 'x' }, sha1)).to.be.rejectedWith(
                IsoCrypto.IsoCryptoInputError,
                `AES-256-${mode} needs a 32 byte key, but the hash is only 20 bytes. Use a longer hash. ` +
                    'To fit the key as iso-crypto 4 did, pass the option unsafeFitKey: true.'
            );
            expect(await roundTrip('x', { ...sha1, unsafeFitKey: true })).to.equal(data);
            expect(
                await roundTrip('x', { ...sha1, encryption: { cipher: 'AES', size: 128, mode } })
            ).to.equal(data);
        }
    };

    const counterTest = async ({ source }: SourceEncrypt) => {
        const data = 'The counter overflows into the high bits of the block';
        for (const size of [128, 192, 256] as const) {
            const secret = Uint8Array.from({ length: size / 8 }, () => 7);
            // Low 64 bits of the counter block are all ones, so the second block carries into the high bits
            const iv = new Uint8Array(16);
            iv.fill(0xff, 8);
            const cipher = createCipheriv(`aes-${size}-ctr`, secret, iv);
            const encrypted = new Uint8Array([...cipher.update(data), ...cipher.final()]);

            const decrypted = await source.decrypt(
                { encrypted, iv, secret },
                { encryption: { size, cipher: 'AES', mode: 'CTR' }, hash: 'raw' }
            );
            expect(IsoCrypto.encode(decrypted)).to.equal(data);
        }
    };

    suite('From Browser', () => {
        const browserSource = before(() => ({
            source: BrowserEncrypt,
        }));

        suite('To Browser', () => {
            browserSource
                .before(() => ({
                    target: BrowserEncrypt,
                }))
                .test('success', successTest);
            browserSource
                .before(() => ({
                    target: BrowserEncrypt,
                }))
                .test('GCM detects tampering', tamperTest);
            browserSource
                .before(() => ({
                    target: BrowserEncrypt,
                }))
                .test('additional data', additionalDataTest);
        });

        suite('To Node', () => {
            browserSource
                .before(() => ({
                    target: NodeEncrypt,
                }))
                .test('success', successTest);
            browserSource
                .before(() => ({
                    target: NodeEncrypt,
                }))
                .test('GCM detects tampering', tamperTest);
            browserSource
                .before(() => ({
                    target: NodeEncrypt,
                }))
                .test('additional data', additionalDataTest);
        });

        browserSource.test('decrypt', decryptTest);
        browserSource.test('CTR counter carries across all 128 bits', counterTest);
        browserSource.test('key length', keyLengthTest);
        browserSource.test('legacy default', legacyTest);
    });

    suite('From Node', () => {
        const nodeSource = before(() => ({
            source: NodeEncrypt,
        }));

        suite('To Browser', () => {
            nodeSource
                .before(() => ({
                    target: BrowserEncrypt,
                }))
                .test('success', successTest);
            nodeSource
                .before(() => ({
                    target: BrowserEncrypt,
                }))
                .test('GCM detects tampering', tamperTest);
            nodeSource
                .before(() => ({
                    target: BrowserEncrypt,
                }))
                .test('additional data', additionalDataTest);
        });

        suite('To Node', () => {
            nodeSource
                .before(() => ({
                    target: NodeEncrypt,
                }))
                .test('success', successTest);
            nodeSource
                .before(() => ({
                    target: NodeEncrypt,
                }))
                .test('GCM detects tampering', tamperTest);
            nodeSource
                .before(() => ({
                    target: NodeEncrypt,
                }))
                .test('additional data', additionalDataTest);
        });

        nodeSource.test('decrypt', decryptTest);
        nodeSource.test('CTR counter carries across all 128 bits', counterTest);
        nodeSource.test('key length', keyLengthTest);
        nodeSource.test('legacy default', legacyTest);
    });
});
