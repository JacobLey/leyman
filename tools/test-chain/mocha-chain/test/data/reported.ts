/**
 * What Mocha reports about hooks and tests by itself, run by `reported.spec.ts` in its own Mocha process.
 */
import { beforeEach, suite, test } from 'mocha-chain';

const insertUser = () => {
    throw new Error('<ERROR>');
};

test('Still to be written');

suite('Named hook', () => {
    const withUser = beforeEach(() => ({ user: '<USER>' }));
    withUser.test('Chained, still to be written');
    withUser.beforeEach(insertUser);
    withUser.test('skipped', () => {});
});
