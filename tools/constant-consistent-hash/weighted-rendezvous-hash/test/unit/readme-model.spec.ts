/* eslint-disable no-bitwise -- The draw is defined by its bit operations and constants */

import type { KeyHash } from 'constant-consistent-hash';
import type { WeightedNode } from 'weighted-rendezvous-hash';
import * as fc from 'fast-check';
import { hashKey } from 'constant-consistent-hash';
import { suite, test } from 'mocha-chain';
import { createRendezvousHash } from 'weighted-rendezvous-hash';

// Checks createRendezvousHash against a model of its README, computed directly: that it rejects exactly the inputs the
// README says it does, and that every key goes to the node with the lowest score. Fixed seeds keep every run the same.

const MAX_SEED = 2 ** 32 - 1;

/**
 * Inputs of `createRendezvousHash`, the keys to look up, and a factor to scale every size by.
 */
interface RendezvousInput {
    readonly nodes: readonly WeightedNode[];
    readonly seed: number;
    readonly keys: readonly string[];
    readonly scale: number;
}

/**
 * Code points at the edges of each UTF-8 length, and surrogates, alone and paired.
 */
const edgeUnits = fc
    .constantFrom(
        0,
        0x7f,
        0x80,
        0x7ff,
        0x800,
        0xd7ff,
        0xd800,
        0xdbff,
        0xdc00,
        0xdfff,
        0xe000,
        0xfffd,
        0xffff,
        0x10000,
        0x10ffff
    )
    // Code points rather than escapes, which formatting would turn into the characters themselves
    .map(code => String.fromCodePoint(code));

/**
 * Any UTF-16 code unit, so lone surrogates and surrogate pairs alike.
 */
const codeUnit = fc.integer({ min: 0, max: 0xffff }).map(code => String.fromCodePoint(code));

/**
 * Keys: any code points, any UTF-16 (lone surrogates included), the edges of UTF-8, and long keys.
 */
const keyArbitrary: fc.Arbitrary<string> = fc.oneof(
    { weight: 4, arbitrary: fc.string({ unit: 'binary' }) },
    { weight: 3, arbitrary: fc.string({ unit: codeUnit }) },
    { weight: 3, arbitrary: fc.string({ unit: edgeUnits }) },
    { weight: 1, arbitrary: fc.string({ unit: 'grapheme', maxLength: 50 }) },
    {
        weight: 1,
        arbitrary: fc
            .tuple(
                fc.string({ unit: fc.oneof(codeUnit, edgeUnits), minLength: 1, maxLength: 8 }),
                fc.integer({ min: 100, max: 4096 })
            )
            .map(([unit, times]) => unit.repeat(times)),
    }
);

/**
 * Valid seeds: the edges of 32 bits, the seeds that zero a word of the hash's initial state, and any 32 bit integer.
 */
const seedArbitrary: fc.Arbitrary<number> = fc.oneof(
    fc.constantFrom(0, 1, 2 ** 31 - 1, 2 ** 31, MAX_SEED - 1, MAX_SEED, 0xdeadbeef, 0x41c6ce57),
    fc.bigInt({ min: 0n, max: BigInt(MAX_SEED) }).map(Number)
);

/**
 * Names that repeat, names that only differ once normalized (`e` and a combining accent, or `é`), which are distinct
 * names, and occasionally lone surrogates, which make the input invalid. A lone surrogate has the same UTF-8 as U+FFFD,
 * which is generated too.
 */
const nameArbitrary: fc.Arbitrary<string> = fc.oneof(
    {
        weight: 10,
        arbitrary: fc
            .constantFrom([], [0x61], [0x62], [0xfffd], [0x6e, 0xfffd], [0xe9], [0x65, 0x301])
            .map(codes => String.fromCodePoint(...codes)),
    },
    { weight: 10, arbitrary: fc.string({ maxLength: 12 }) },
    { weight: 10, arbitrary: fc.string({ unit: 'binary', maxLength: 12 }) },
    {
        weight: 1,
        arbitrary: fc
            .constantFrom([0xd800], [0xdc00], [0x6e, 0xd800], [0xdc00, 0xd800])
            .map(codes => String.fromCodePoint(...codes)),
    }
);

/**
 * Sizes that are valid: small, and the largest, where neighbouring sizes are within a rounding of each other.
 */
const validSizeArbitrary: fc.Arbitrary<number> = fc.oneof(
    fc.constantFrom(
        0,
        1,
        2,
        3,
        2 ** 32,
        2 ** 52 - 1,
        2 ** 52,
        Number.MAX_SAFE_INTEGER - 1,
        Number.MAX_SAFE_INTEGER
    ),
    fc.integer({ min: 0, max: 100 }),
    fc.bigInt({ min: 0n, max: BigInt(Number.MAX_SAFE_INTEGER) }).map(Number)
);

/**
 * Sizes that are not non-negative safe integers, and -0, which is.
 */
const otherSizeArbitrary: fc.Arbitrary<number> = fc.oneof(
    fc.constantFrom(
        -0,
        -1,
        0.5,
        Number.MIN_VALUE,
        -Number.MIN_VALUE,
        2 ** 53,
        Number.MAX_VALUE,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        Number.NaN
    ),
    fc.double()
);

/**
 * Small sets of nodes (empty and single ones included) with any names and sizes, and large sets of valid ones.
 */
const nodesArbitrary: fc.Arbitrary<WeightedNode[]> = fc.oneof(
    {
        weight: 8,
        arbitrary: fc.array(
            fc.record({
                name: nameArbitrary,
                size: fc.oneof(
                    { weight: 12, arbitrary: validSizeArbitrary },
                    { weight: 1, arbitrary: otherSizeArbitrary }
                ),
            }),
            { maxLength: 10 }
        ),
    },
    {
        weight: 1,
        arbitrary: fc
            .array(validSizeArbitrary, { minLength: 100, maxLength: 1000 })
            .map(sizes => sizes.map((size, index) => ({ name: `node-${index}`, size }))),
    }
);

const rendezvousInputArbitrary: fc.Arbitrary<RendezvousInput> = fc.record({
    nodes: nodesArbitrary,
    seed: fc.oneof(
        { weight: 12, arbitrary: seedArbitrary },
        {
            weight: 1,
            arbitrary: fc.constantFrom(-1, 0.5, MAX_SEED + 1, Number.NaN, Number.POSITIVE_INFINITY),
        }
    ),
    keys: fc.array(fc.oneof(fc.string({ unit: 'binary', maxLength: 40 }), keyArbitrary), {
        minLength: 1,
        maxLength: 16,
    }),
    scale: fc.integer({ min: 2, max: 1000 }),
});

/**
 * Why `createRendezvousHash` must reject the input, by its README, if it must.
 *
 * @param input - nodes and options
 * @param input.nodes - nodes as given
 * @param input.seed - seed as given
 * @returns the rule broken, or none
 */
const brokenRule = ({ nodes, seed }: RendezvousInput): string | null => {
    if (!Number.isSafeInteger(seed) || seed < 0 || seed > MAX_SEED) {
        return 'seed out of bounds';
    }
    const names = new Set(nodes.map(node => node.name));
    if (names.size !== nodes.length) {
        return 'names repeat';
    }
    // A lone surrogate would hash the same as U+FFFD
    if (nodes.some(node => !node.name.isWellFormed())) {
        return 'name not well-formed';
    }
    // eslint-disable-next-line unicorn/no-impossible-length-comparison -- `size` is a weight, not a collection size
    if (nodes.some(node => !Number.isSafeInteger(node.size) || node.size < 0)) {
        return 'size out of bounds';
    }
    if (nodes.every(node => node.size === 0)) {
        return 'no positive size';
    }
    return null;
};

/**
 * Lowbias32, as `score.ts` specifies its draw: the same as constant-consistent-hash's spec.
 *
 * @param seed - 32 bit integer
 * @param index - 32 bit integer
 * @returns unsigned 32 bit integer
 */
const mix32 = (seed: number, index: number): number => {
    let x = (seed + Math.imul(index + 1, 0x9e3779b9)) >>> 0;
    x ^= x >>> 16;
    x = Math.imul(x, 0x7feb352d);
    x ^= x >>> 15;
    x = Math.imul(x, 0x846ca68b);
    x ^= x >>> 16;
    return x >>> 0;
};

/**
 * The score of a node for a key, as `score.ts` documents it: an exponential draw over its size, lowest wins.
 *
 * @param key - `hashKey` of the key
 * @param name - `hashKey` of the node's name
 * @param size - positive size of the node
 * @returns positive score
 */
const score = (key: KeyHash, name: KeyHash, size: number): number => {
    const hi = mix32(mix32(key[0], name[0]) ^ key[1], name[1]);
    const lo = mix32(hi ^ name[0], key[0]);
    const draw = hi * 2 ** 21 + (lo >>> 11);
    return -Math.log((draw + 1) / 2 ** 53) / size;
};

/**
 * Checks `createRendezvousHash` against its README: that it rejects exactly the inputs the README says it does, and
 * that every key goes to the node with the lowest score (ties to the first name). Also that it only depends on the set
 * of nodes and their proportions: scaling every size, and reversing their order, keeps every key on its node.
 *
 * @param input - nodes, seed, keys to look up and a factor to scale sizes by
 * @throws {Error} when it disagrees
 */
const checkRendezvous = (input: RendezvousInput): void => {
    const { nodes, seed, keys, scale } = input;
    const rule = brokenRule(input);
    let hash: ReturnType<typeof createRendezvousHash>;
    try {
        hash = createRendezvousHash(nodes, { seed });
    } catch (error) {
        if (rule !== null && error instanceof RangeError) {
            return;
        }
        throw error;
    }
    if (rule !== null) {
        throw new Error(`Accepted an input it must reject (${rule})`);
    }

    // Sorted by name, as `<` compares strings: by UTF-16 code unit
    const sized = nodes
        .filter(node => node.size > 0)
        // eslint-disable-next-line unicorn/prefer-simple-sort-comparator -- Names are strings, which do not subtract
        .toSorted((a, b) => (a.name < b.name ? -1 : 1));
    if (
        hash.nodes.length !== sized.length ||
        hash.nodes.some((node, index) => node !== sized[index])
    ) {
        throw new Error('nodes are not the nodes of positive size, sorted by name');
    }

    const nameHashes = sized.map(node => hashKey(node.name, { seed }));
    const largest = Math.max(...sized.map(node => node.size));
    const scaled =
        largest * scale <= Number.MAX_SAFE_INTEGER
            ? createRendezvousHash(
                  nodes.map(node => ({ ...node, size: node.size * scale })).toReversed(),
                  { seed }
              )
            : null;

    for (const key of keys) {
        const keyHash = hashKey(key, { seed });
        let expected = sized[0]!;
        let lowest = Number.POSITIVE_INFINITY;
        for (const [index, node] of sized.entries()) {
            const nodeScore = score(keyHash, nameHashes[index]!, node.size);
            // Ties to the first name, as nodes are sorted
            if (nodeScore >= lowest) {
                continue;
            }

            expected = node;
            lowest = nodeScore;
        }
        const found = hash.get(key);
        if (found !== expected) {
            throw new Error(
                `Assigned ${JSON.stringify(key)} to ${JSON.stringify(found.name)}, not ${JSON.stringify(expected.name)}`
            );
        }
        const foundScaled = scaled?.get(key).name ?? expected.name;
        if (foundScaled !== expected.name) {
            throw new Error(
                `Assigned ${JSON.stringify(key)} to ${JSON.stringify(foundScaled)} with sizes scaled by ${scale}, not ${JSON.stringify(expected.name)}`
            );
        }
    }
};

suite('README model', () => {
    test('Assigns keys and rejects inputs as its README says', () => {
        for (const seed of [1, 2]) {
            fc.assert(fc.property(rendezvousInputArbitrary, checkRendezvous), {
                numRuns: 300,
                seed,
            });
        }
    });
});
