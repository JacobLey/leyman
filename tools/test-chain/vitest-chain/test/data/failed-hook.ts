/**
 * Hooks chained from hooks that fail, run by `failed-hook.spec.ts` in its own Vitest process.
 *
 * A hook that must not run throws, so that it shows up among the failures. The last suite checks which of the
 * other hooks ran, as Vitest runs suites in order.
 */
import { expect } from 'vitest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, test } from 'vitest-chain';

const ran: string[] = [];
const mustNotRun = (): never => {
    throw new Error('Chained from a hook that failed, so must not run');
};

describe('beforeAll fails', () => {
    const withA = beforeAll(() => ({ a: 1 }));
    const withB = withA.beforeAll(() => {
        throw new Error('<beforeAll failed>');
    });
    // Skipped, as Vitest stops at the first failed `beforeAll` hook
    const withC = beforeAll(() => ({ c: 1 }));
    // eslint-disable-next-line sonarjs/assertions-in-tests -- Never runs, as a hook before it fails
    test('skipped', () => {});

    afterAll(() => {
        ran.push('beforeAll fails: unchained');
    });
    withA.afterAll(({ a }) => {
        ran.push(`beforeAll fails: from a ${a}`);
    });
    withB.afterAll(mustNotRun).afterAll(mustNotRun);
    withC.afterAll(mustNotRun);
});

describe('beforeEach fails', () => {
    const withA = beforeEach(() => ({ a: 1 }));
    const withB = withA.beforeEach(() => {
        throw new Error('<beforeEach failed>');
    });
    // Skipped, as Vitest stops at the first failed `beforeEach` hook
    const withC = beforeEach(() => ({ c: 1 }));
    // eslint-disable-next-line sonarjs/assertions-in-tests -- Never runs, as a hook before it fails
    test('fails', () => {});

    afterEach(() => {
        ran.push('beforeEach fails: unchained');
    });
    withA.afterEach(({ a }) => {
        ran.push(`beforeEach fails: from a ${a}`);
    });
    withB.afterEach(mustNotRun).afterEach(mustNotRun);
    withC.afterEach(mustNotRun);
});

describe('Check', () => {
    test('ran', () => {
        expect(ran).toEqual([
            'beforeAll fails: unchained',
            'beforeAll fails: from a 1',
            'beforeEach fails: unchained',
            'beforeEach fails: from a 1',
        ]);
    });
});
