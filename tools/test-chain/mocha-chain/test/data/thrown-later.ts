/**
 * `done` tests that throw after they returned, run by `abandoned.spec.ts` in a worker that then loads another file.
 */
import type { Context } from 'mocha';
import { suite, test } from 'mocha-chain';

suite('Thrown later', () => {
    let attempts = 0;

    // eslint-disable-next-line @typescript-eslint/no-unused-vars -- Declares (but never calls) done, so Mocha waits for it
    test('every time', (_done: () => void) => {
        setImmediate(() => {
            throw new Error('<thrown later>');
        });
    });

    test('until retried', function (this: Context, done: () => void) {
        this.retries(1);
        attempts += 1;
        setImmediate(() => {
            if (attempts === 1) {
                throw new Error('<thrown later>');
            }
            done();
        });
    });
});
