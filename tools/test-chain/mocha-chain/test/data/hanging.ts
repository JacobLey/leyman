/**
 * Tests and a hook that Mocha gives up on, run by `abandoned.spec.ts` in a worker that then loads another file.
 */
import { before, suite, test } from 'mocha-chain';

suite('Hanging', () => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Declares (but never calls) done, so Mocha waits for it
    test('done test', (_done: () => void) => {});

    test('async test', async () => new Promise<void>(() => {}));

    suite('Hook', () => {
        before(async () => new Promise<void>(() => {}));

        test('skipped', () => {});
    });
});
