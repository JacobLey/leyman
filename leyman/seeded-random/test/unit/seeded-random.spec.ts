import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import { Random } from '@leyman/seeded-random';
import { suite, test } from 'mocha-chain';

const letters = ['a', 'b', 'c', 'd', 'e'] as const;

const numbersOf = (seed: number, limit: number, count: number): number[] => {
    const random = new Random(seed);
    return Array.from({ length: count }, () => random.below(limit));
};

suite('Random', () => {
    test('Makes the same choices for a seed on every run', () => {
        // Specs choose their seeds for what they reach, so another sequence is a change to each of them
        expect(numbersOf(0, 1000, 8)).to.deep.equal([601, 891, 967, 189, 514, 398, 262, 743]);
    });

    test('Makes other choices for the next seed', () => {
        const firsts = Array.from({ length: 100 }, (_, seed) => numbersOf(seed, 1000, 1)[0]);
        const distinct = new Set(firsts);
        expect(distinct.size).to.be.greaterThan(90);
    });

    test('Chooses every integer below a limit about as often', () => {
        const counts = Map.groupBy(numbersOf(1, 10, 10_000), number => number);
        expect(
            counts
                .keys()
                .toArray()
                .toSorted((a, b) => a - b)
        ).to.deep.equal([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
        for (const { length } of counts.values()) {
            expect(length).to.be.within(900, 1100);
        }
    });

    test('Takes a chance as a percentage', () => {
        const random = new Random(1);
        const happened = (percent: number): number =>
            Array.from({ length: 10_000 }, () => random.chance(percent)).filter(Boolean).length;
        expect(happened(0)).to.equal(0);
        expect(happened(100)).to.equal(10_000);
        expect(happened(30)).to.be.within(2800, 3200);
    });

    test('Picks any of a list', () => {
        const random = new Random(1);
        const picked = Array.from({ length: 100 }, () => random.pick(letters));
        expectTypeOf(picked).toEqualTypeOf<(typeof letters)[number][]>();
        expect(new Set(picked)).to.deep.equal(new Set(letters));
    });

    test('Chooses some of a list, in its order', () => {
        const random = new Random(1);
        const chosen = Array.from({ length: 200 }, () => random.some(letters, 50));
        for (const some of chosen) {
            expect(some).to.deep.equal(letters.filter(letter => some.includes(letter)));
        }
        // Every subset of five
        const subsets = new Set(chosen.map(some => some.join('')));
        expect(subsets.size).to.equal(32);
    });

    test('Shuffles a copy of a list into any order', () => {
        const random = new Random(1);
        const items = ['a', 'b', 'c'] as const;
        const orders = new Set(Array.from({ length: 100 }, () => random.shuffle(items).join('')));
        expect(orders).to.deep.equal(new Set(['abc', 'acb', 'bac', 'bca', 'cab', 'cba']));
        expect(items).to.deep.equal(['a', 'b', 'c']);
    });

    test('Makes several things, from the fewest to the most', () => {
        const random = new Random(1);
        const made = Array.from({ length: 100 }, () => random.several(1, 3, index => index * 2));
        expect(new Set(made.map(list => list.join(' ')))).to.deep.equal(
            new Set(['0', '0 2', '0 2 4'])
        );
    });
});
