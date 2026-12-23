import type { RandomVerdicts } from '#test/lib/random-verdicts.js';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { compareRandom } from '#test/lib/random-verdicts.js';

/**
 * How many schemas to try, whose seeds are the numbers from 0, and documents for each.
 */
const schemaCount = 60;
const documentCount = 40;

suite('Random schemas', () => {
    test('xenever and xmllint accept the same documents', async () => {
        const verdicts: RandomVerdicts[] = [];
        for (let seed = 0; seed < schemaCount; seed++) {
            verdicts.push(await compareRandom(seed, documentCount));
        }
        expect(verdicts.flatMap(({ disagreements }) => disagreements)).to.deep.equal([]);
        // Documents that are nearly all valid, or all invalid, would show little.
        const least = (schemaCount * documentCount) / 4;
        expect(verdicts.reduce((sum, { valid }) => sum + valid, 0)).to.be.greaterThan(least);
        expect(verdicts.reduce((sum, { invalid }) => sum + invalid, 0)).to.be.greaterThan(least);
    }).timeout(120_000);
});
