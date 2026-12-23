/**
 * Declares hooks and tests, run by `abandoned.spec.ts` in a worker that ran `hanging.ts` or `thrown-later.ts` before.
 */
import { expect } from '@leyman/expect';
import { before, suite, test } from 'mocha-chain';

suite('Next file', () => {
    before(() => ({ a: 1 })).test('passes', ({ a }) => {
        expect(a).to.equal(1);
    });

    test('rejects a test declared inside it', () => {
        expect(() => test('inner', () => {})).to.throw(Error, 'Cannot create new');
    });
});
