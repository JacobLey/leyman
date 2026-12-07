/**
 * Hooks chained from hooks that fail, run by `failed-hook.spec.ts` in its own Mocha process.
 *
 * A hook that must not run throws, so that it shows up among the failures. The last suite checks which of the
 * other hooks ran, as Mocha runs suites in order.
 */
import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, suite, test } from 'mocha-chain';

const ran: string[] = [];
const mustNotRun = (): never => {
    throw new Error('Chained from a hook that failed, so must not run');
};

suite('before fails', () => {
    const withA = before('a', () => ({ a: 1 }));
    const withB = withA.before('b', () => {
        throw new Error('<before failed>');
    });
    const withC = before('c, skipped', () => ({ c: 1 }));
    // eslint-disable-next-line sonarjs/assertions-in-tests -- Never runs, as a hook before it fails
    test('skipped', () => {});

    after('unchained', () => {
        ran.push('before fails: unchained');
    });
    withA.after('from a', ({ a }) => {
        ran.push(`before fails: from a ${a}`);
    });
    withB.after('from b', mustNotRun).after('from from b', mustNotRun);
    withC.after('from c', mustNotRun);
});

suite('beforeEach fails', () => {
    const withA = beforeEach('a', () => ({ a: 1 }));
    const withB = withA.beforeEach('b', () => {
        throw new Error('<beforeEach failed>');
    });
    const withC = beforeEach('c, skipped', () => ({ c: 1 }));
    // eslint-disable-next-line sonarjs/assertions-in-tests -- Never runs, as a hook before it fails
    test('skipped', () => {});

    afterEach('unchained', () => {
        ran.push('beforeEach fails: unchained');
    });
    withA.afterEach('from a', ({ a }) => {
        ran.push(`beforeEach fails: from a ${a}`);
    });
    withB.afterEach('from b', mustNotRun).afterEach('from from b', mustNotRun);
    withC.afterEach('from c', mustNotRun);
});

suite('before of a parent suite fails', () => {
    before('parent', () => {
        throw new Error('<parent before failed>');
    });
    const handles: { inner?: ReturnType<typeof after> } = {};

    suite('inner, skipped', () => {
        handles.inner = after('inner', () => ({ closed: true }));
        // eslint-disable-next-line sonarjs/assertions-in-tests -- Never runs, as a hook before it fails
        test('skipped', () => {});
    });

    handles.inner?.after('from inner', mustNotRun);
    after('unchained', () => {
        ran.push('before of a parent suite fails: unchained');
    });
});

suite('Check', () => {
    test('ran', () => {
        assert.deepEqual(ran, [
            'before fails: unchained',
            'before fails: from a 1',
            'beforeEach fails: unchained',
            'beforeEach fails: from a 1',
            'before of a parent suite fails: unchained',
        ]);
    });
});
