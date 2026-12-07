import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { isPositive } from '#sign';

suite('isPositive', () => {
    test('Tells positive from negative', () => {
        expect(isPositive(5)).to.equal(true);
        expect(isPositive(-5)).to.equal(false);
    });
});
