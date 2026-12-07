import type { Context } from 'mocha';
import type { ConsistentHashOptions } from 'constant-consistent-hash';
import { readFile } from 'node:fs/promises';
import { expectTypeOf } from 'expect-type';
import testVectors from '@leyman/constant-consistent-hash-test-vectors/test-vectors.json' with {
    type: 'json',
};
import { expect } from '@leyman/expect';
import { consistentHash, hashKey, SPEC_VERSION } from 'constant-consistent-hash';
import { suite, test } from 'mocha-chain';

const keys = Array.from(
    { length: 1000 },
    (_, i) => `00000000-0000-4000-8000-${i.toString(16).padStart(12, '0')}`
);

const ranges = [1, 2, 7, 100, 2 ** 32 + 1, 2 ** 33, 2 ** 48];

/**
 * Number of keys that changed bucket when range grew by one, but not to the new bucket.
 *
 * @param from - range before growing
 * @param [options] - passed to consistentHash
 * @returns count of keys that moved to an existing bucket
 */
const countDisruptions = (from: number, options?: ConsistentHashOptions): number =>
    keys.filter(key => {
        const before = consistentHash(key, from, options);
        const after = consistentHash(key, from + 1, options);
        return before !== after && after !== from;
    }).length;

suite('consistentHash', () => {
    test('types', () => {
        expectTypeOf(consistentHash).toEqualTypeOf<
            (key: string, range: number, options?: ConsistentHashOptions) => number
        >();
        expectTypeOf(hashKey).toEqualTypeOf<
            (key: string, options?: ConsistentHashOptions) => readonly [number, number]
        >();
    });

    suite('Matches test vectors', () => {
        test('Implements their spec version', () => {
            expect(SPEC_VERSION).to.equal(testVectors.specVersion);
        });

        test('Are of the version in SPEC.md', async () => {
            const spec = await readFile(new URL('../../SPEC.md', import.meta.url), 'utf8');
            const version = /^Version (?<version>\d+\.\d+)$/mv.exec(spec)?.groups?.version;
            expect(version).to.equal(testVectors.specVersion);
        });

        // Shared with every implementation, see SPEC.md
        for (const { description, key, seed, hash, buckets } of testVectors.vectors) {
            test(description, () => {
                expect(hashKey(key, { seed })).to.deep.equal(hash);
                expect(
                    testVectors.ranges.map(range => consistentHash(key, range, { seed }))
                ).to.deep.equal(buckets);
            });
        }
    });

    suite('Matches the Go implementation where the test vectors stop', () => {
        // Computed with the Go implementation, which hashes a string's UTF-8 bytes as they are

        test('Smallest code point of each UTF-8 length, and the first after the surrogates', () => {
            expect(
                ['\u{80}', '\u{800}', '\u{E000}', '\u{10000}'].map(key => hashKey(key))
            ).to.deep.equal([
                [1_234_364_695, 3_995_694_982],
                [4_110_760_560, 353_883_375],
                [1_178_737_783, 1_148_021_097],
                [4_077_789_630, 3_318_647_802],
            ]);
        });

        test('Large ranges that are not a power of 2, where keys land on a second bucket of their block', () => {
            expect(
                [
                    '00000000-0000-4000-8000-000000000000',
                    '00000000-0000-4000-8000-000000000003',
                ].map(key =>
                    [3 * 2 ** 31, 2 ** 47 + 2 ** 46].map(range => consistentHash(key, range))
                )
            ).to.deep.equal([
                [646_540_009, 148_139_004_282_787],
                [5_035_672_727, 194_476_443_345_460],
            ]);
        });
    });

    test('Lone surrogates hash as U+FFFD', () => {
        const pairs = [
            ['a\u{D800}b', 'a�b'],
            ['\u{DC00}', '�'],
            ['\u{DC00}\u{DC00}', '��'],
            ['x\u{D83C}', 'x�'],
            ['\u{D83C}🌍', '�🌍'],
            ['\u{D800}\u{E000}', '�\u{E000}'],
        ] as const;

        expect(pairs.map(([lone]) => hashKey(lone))).to.deep.equal(
            pairs.map(([, replaced]) => hashKey(replaced))
        );
        expect(
            pairs.map(([lone]) => ranges.map(range => consistentHash(lone, range)))
        ).to.deep.equal(
            pairs.map(([, replaced]) => ranges.map(range => consistentHash(replaced, range)))
        );
    });

    test('Returns an integer bucket within range', () => {
        const buckets = ranges.flatMap(range =>
            keys.map(key => consistentHash(key, range) / range)
        );

        expect(buckets.every(ratio => ratio >= 0 && ratio < 1)).to.equal(true);
        expect(
            ranges.every(range =>
                keys.every(key => Number.isSafeInteger(consistentHash(key, range)))
            )
        ).to.equal(true);
    });

    test('Balances keys across buckets', () => {
        const range = 7;
        const total = 70_000;
        const counts = Array.from({ length: range }, () => 0);
        for (let i = 0; i < total; i++) {
            const bucket = consistentHash(`key-${i}`, range);
            counts[bucket] = (counts[bucket] ?? 0) + 1;
        }

        const expected = total / range;
        const chiSquare = counts.reduce(
            (sum, count) => sum + (count - expected) ** 2 / expected,
            0
        );
        // 99.9th percentile of chi-square with 6 degrees of freedom
        expect(chiSquare).to.be.lessThan(22.46);
    });

    suite('Growing the range only moves keys to the new bucket', () => {
        test('Small ranges', function (this: Context) {
            // 400k hashes: a quarter second idle, but CI runs it among other tasks on four CPUs and has hit the default 2s
            this.timeout(10_000);
            expect(
                Array.from({ length: 200 }, (_, i) => countDisruptions(i + 1)).reduce(
                    (a, b) => a + b,
                    0
                )
            ).to.equal(0);
        });

        test('Around 2^32', () => {
            expect(countDisruptions(2 ** 32 - 1) + countDisruptions(2 ** 32)).to.equal(0);
        });

        test('Up to 2^48', () => {
            expect(countDisruptions(2 ** 48 - 1)).to.equal(0);
        });

        test('Seeded', () => {
            expect(
                Array.from({ length: 100 }, (_, i) =>
                    countDisruptions(i + 1, { seed: 123 })
                ).reduce((a, b) => a + b, 0)
            ).to.equal(0);
        });
    });

    test('Moves 1/range of keys when range grows by one', () => {
        const moved = keys.filter(key => consistentHash(key, 9) !== consistentHash(key, 10)).length;

        // Expect 100, standard deviation ~9.5
        expect(moved).to.be.within(70, 130);
    });

    test('Moves almost no keys when a large range grows by one', () => {
        // Each block boundary where positions switch from one random word to two
        const froms = [2 ** 31, 2 ** 32, 2 ** 32 + 2 ** 31, 2 ** 33, 2 ** 47, 2 ** 48 - 1];

        // Expect 1000/range keys to move, so about 0
        expect(
            froms.map(
                from =>
                    keys.filter(key => consistentHash(key, from) !== consistentHash(key, from + 1))
                        .length
            )
        ).to.deep.equal(froms.map(() => 0));
    });

    suite('Seed', () => {
        test('Defaults to 0', () => {
            expect(keys.map(key => consistentHash(key, 100, {}))).to.deep.equal(
                keys.map(key => consistentHash(key, 100, { seed: 0 }))
            );
        });

        test('Selects an independent hash', () => {
            const same = keys.filter(
                key => consistentHash(key, 100) === consistentHash(key, 100, { seed: 1 })
            ).length;

            // Expect 1/100 of keys (10) to match by chance
            expect(same).to.be.lessThan(30);
        });
    });

    suite('Invalid input', () => {
        test('Range must be an integer between 1 and 2^48', () => {
            for (const range of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 48 + 1]) {
                expect(() => consistentHash('key', range)).to.throw(
                    RangeError,
                    `range must be an integer between 1 and 2^48, received ${range}`
                );
            }
        });

        test('Seed must be an integer between 0 and 2^32 - 1', () => {
            for (const seed of [-1, 1.5, Number.NaN, 2 ** 32]) {
                const message = `seed must be an integer between 0 and 2^32 - 1, received ${seed}`;
                expect(() => consistentHash('key', 10, { seed })).to.throw(RangeError, message);
                expect(() => hashKey('key', { seed })).to.throw(RangeError, message);
            }
        });
    });
});
