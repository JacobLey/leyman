import type * as Random from '#random';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import * as IsoCrypto from 'iso-crypto';
import { before, suite, test } from 'mocha-chain';
import * as BrowserRandom from '#internal/iso/random/browser.js';
import * as NodeRandom from '#internal/iso/random/node.js';

suite('Random', () => {
    test('types', () => {
        expectTypeOf<typeof Random>().toEqualTypeOf(BrowserRandom);
        expectTypeOf<typeof Random>().toEqualTypeOf(NodeRandom);
        expectTypeOf(IsoCrypto).toExtend<typeof Random>();
    });

    suite('randomBytes', () => {
        const randomTest = async ({ random }: { random: typeof NodeRandom }) => {
            // Includes sizes beyond the 65,536 byte limit of a single `getRandomValues` call
            for (const size of [0, 1, 10, 32, 100, 1234, 65_536, 100_000]) {
                const bytes = await random.randomBytes(size);
                expect(bytes.length).to.equal(size);
                expect(bytes).to.be.an.instanceOf(Uint8Array);
            }
        };

        const fillTest = async ({ random }: { random: typeof NodeRandom }) => {
            const chunk = 65_536;
            const bytes = await random.randomBytes(2 * chunk + 32);
            // 32 random bytes are all 0 with a chance of 2^-256
            for (const start of [0, chunk, 2 * chunk]) {
                expect(bytes.subarray(start, start + 32).some(byte => byte !== 0)).to.equal(true);
            }
        };

        const outOfRangeTest = async ({ random }: { random: typeof NodeRandom }) => {
            for (const size of [
                -1,
                0.5,
                1.5,
                16.000001,
                Number.NaN,
                Number.POSITIVE_INFINITY,
                2 ** 31,
            ]) {
                await expect(random.randomBytes(size)).to.be.rejectedWith(
                    IsoCrypto.IsoCryptoInputError,
                    `Random byte count must be a whole number from 0 to 2147483647, got ${size}`
                );
            }
        };

        suite('browser', () => {
            const withRandom = before(() => ({
                random: BrowserRandom,
            }));
            withRandom.test('success', randomTest);
            withRandom.test(
                'fills every byte, past the limit of one getRandomValues call',
                fillTest
            );
            withRandom.test('rejects a size that is out of range or a fraction', outOfRangeTest);
        });

        suite('node', () => {
            const withRandom = before(() => ({
                random: NodeRandom,
            }));
            withRandom.test('success', randomTest);
            withRandom.test(
                'fills every byte, past the limit of one getRandomValues call',
                fillTest
            );
            withRandom.test('rejects a size that is out of range or a fraction', outOfRangeTest);
        });
    });
});
