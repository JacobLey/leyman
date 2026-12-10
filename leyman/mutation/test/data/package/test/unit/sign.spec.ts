import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { isPositive } from '#sign';

suite('isPositive', () => {
    test('Tells positive from negative', () => {
        expect(isPositive(5)).to.equal(true);
        expect(isPositive(-5)).to.equal(false);
    });

    test('Runs with LEYMAN_MUTATION set', () => {
        // eslint-disable-next-line n/no-process-env -- What leyman-mutation sets for the tests it runs
        expect(process.env.LEYMAN_MUTATION).to.equal('1');
    });
});
