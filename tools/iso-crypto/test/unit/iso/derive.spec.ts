import type * as Derive from '#derive';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import * as IsoCrypto from 'iso-crypto';
import { suite, test } from 'mocha-chain';
import * as BrowserDerive from '#internal/iso/derive/browser.js';
import * as NodeDerive from '#internal/iso/derive/node.js';

const hex = (text: string) => ({ text, encoding: 'hex' }) as const;

suite('Derive', () => {
    test('types', () => {
        expectTypeOf<typeof Derive>().toEqualTypeOf(BrowserDerive);
        expectTypeOf<typeof Derive>().toEqualTypeOf(NodeDerive);
        expectTypeOf(IsoCrypto).toExtend<typeof Derive>();

        // Each option only with the algorithm that uses it
        expectTypeOf<{ iterations: number }>().toExtend<IsoCrypto.Pbkdf2Options>();
        expectTypeOf<{ algorithm: 'PBKDF2' }>().not.toExtend<
            IsoCrypto.HkdfOptions | IsoCrypto.Pbkdf2Options
        >();
        expectTypeOf<{ iterations: undefined }>().not.toExtend<IsoCrypto.Pbkdf2Options>();
        expectTypeOf(IsoCrypto.deriveKey).parameter(1).not.toBeNullable();
        expectTypeOf<{ iterations: number; info: string }>().not.toExtend<
            IsoCrypto.HkdfOptions | IsoCrypto.Pbkdf2Options
        >();
        expectTypeOf<{ algorithm: 'HKDF'; info: string }>().toExtend<IsoCrypto.HkdfOptions>();
        expectTypeOf<{ algorithm: 'HKDF'; iterations: number }>().not.toExtend<
            IsoCrypto.HkdfOptions | IsoCrypto.Pbkdf2Options
        >();
    });

    for (const [name, source] of [
        ['Browser', BrowserDerive],
        ['Node', NodeDerive],
    ] as const) {
        suite(name, () => {
            test('PBKDF2 (RFC 7914)', async () => {
                const key = await source.deriveKey(
                    { secret: 'password', salt: 'salt' },
                    { iterations: 1 }
                );
                expect(IsoCrypto.encode(key, 'hex')).to.equal(
                    '120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b'
                );
            });

            test('HKDF (RFC 5869)', async () => {
                const key = await source.deriveKey(
                    {
                        secret: hex('0b'.repeat(22)),
                        salt: hex('000102030405060708090a0b0c'),
                    },
                    { algorithm: 'HKDF', info: hex('f0f1f2f3f4f5f6f7f8f9'), size: 336 }
                );
                expect(IsoCrypto.encode(key, 'hex')).to.equal(
                    '3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865'
                );
            });

            test('HKDF without info (RFC 5869, test case 6)', async () => {
                const key = await source.deriveKey(
                    { secret: hex('0b'.repeat(22)), salt: '' },
                    { algorithm: 'HKDF', hash: { algorithm: 'SHA1' }, size: 336 }
                );
                expect(IsoCrypto.encode(key, 'hex')).to.equal(
                    '0ac1af7002b3d761d1e55298da9d0506b9ae52057220a306e07b6b87e8df21d0ea00033de03984d34918'
                );
            });

            test('HKDF derives at most 255 blocks of its hash', async () => {
                for (const { hash, hashName, maxBits } of [
                    { hash: { algorithm: 'SHA1' }, hashName: 'SHA1', maxBits: 255 * 160 },
                    {
                        hash: { algorithm: 'SHA2', size: 512 },
                        hashName: 'SHA512',
                        maxBits: 255 * 512,
                    },
                ] as const) {
                    const params = { secret: 'secret', salt: 'salt' };
                    const key = await source.deriveKey(params, {
                        hash,
                        algorithm: 'HKDF',
                        size: maxBits,
                    });
                    expect(key).to.have.length(maxBits / 8);
                    await expect(
                        source.deriveKey(params, { hash, algorithm: 'HKDF', size: maxBits + 8 })
                    ).to.be.rejectedWith(
                        IsoCrypto.IsoCryptoInputError,
                        `HKDF with ${hashName} derives at most ${maxBits} bits, got ${maxBits + 8}`
                    );
                }
            });

            test("PBKDF2 derives keys longer than HKDF's limit", async () => {
                const size = 255 * 256 + 8;
                const key = await source.deriveKey(
                    { secret: 'secret', salt: 'salt' },
                    { iterations: 1, size }
                );
                expect(key).to.have.length(size / 8);
            });

            test('PBKDF2 runs at most 2,147,483,647 iterations', async () => {
                await expect(
                    source.deriveKey({ secret: 'secret', salt: 'salt' }, { iterations: 2 ** 31 })
                ).to.be.rejectedWith(
                    IsoCrypto.IsoCryptoInputError,
                    'PBKDF2 iterations must be at most 2147483647, got 2147483648'
                );
            });

            test('An option of undefined is one left out', async () => {
                const params = { secret: 'secret', salt: 'salt' };
                expect(
                    await source.deriveKey(params, { iterations: 1, info: undefined })
                ).to.deep.equal(await source.deriveKey(params, { iterations: 1 }));
                expect(
                    await source.deriveKey(params, {
                        algorithm: 'HKDF',
                        info: undefined,
                        iterations: undefined,
                    })
                ).to.deep.equal(await source.deriveKey(params, { algorithm: 'HKDF' }));
            });

            test('Defaults to a 256 bit key and PBKDF2 with SHA256', async () => {
                const [defaults, explicit] = await Promise.all([
                    source.deriveKey({ secret: 'password', salt: 'salt' }, { iterations: 2 }),
                    NodeDerive.deriveKey(
                        { secret: 'password', salt: 'salt' },
                        {
                            algorithm: 'PBKDF2',
                            hash: { algorithm: 'SHA2', size: 256 },
                            iterations: 2,
                            size: 256,
                        }
                    ),
                ]);
                expect(defaults).to.deep.equal(explicit);
                expect(defaults).to.have.length(32);
            });
        });
    }

    test('Derived keys encrypt with a raw hash', async () => {
        const secret = await IsoCrypto.deriveKey(
            { secret: 'correct horse battery staple', salt: 'salt' },
            { iterations: 1000, hash: { algorithm: 'SHA2', size: 512 } }
        );
        const encryption = { cipher: 'AES', size: 256, mode: 'GCM' } as const;
        const encrypted = await IsoCrypto.encrypt(
            { data: 'data', secret },
            { encryption, hash: 'raw' }
        );
        const decrypted = await IsoCrypto.decrypt(
            { ...encrypted, secret },
            { encryption, hash: 'raw' }
        );
        expect(IsoCrypto.encode(decrypted)).to.equal('data');
    });
});
