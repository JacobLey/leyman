import { isTimeoutError } from 'ky';
import sinon from 'sinon';
import { expect } from '@leyman/expect';
import { afterEach, beforeEach, suite } from 'mocha-chain';
import { sendAttempt } from '#internal/lib/timeout.js';

/**
 * A `fetch` that never answers, and rejects with its signal's reason once aborted.
 *
 * @param _input - What it's sent
 * @param init - With the signal
 * @returns Never resolves
 */
const hangingFetch: typeof fetch = async (_input, init) =>
    new Promise((_resolve, reject) => {
        const signal = init!.signal!;
        signal.addEventListener('abort', () => {
            reject(signal.reason as Error);
        });
    });

suite('sendAttempt', () => {
    // Only the timer it sets: streams and promises still run as they do
    const withClock = beforeEach(() => ({
        clock: sinon.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }),
    }));
    afterEach(() => {
        sinon.restore();
    });

    withClock.test(
        "Rejects with Ky's TimeoutError, for the request, once the send takes too long",
        async ({ clock }) => {
            const timed = sendAttempt({ timeoutMs: 1000, fetch: hangingFetch });

            const sent = timed(new Request('http://example.test/slow'));
            const rejected = expect(sent).to.be.rejected;
            await clock.tickAsync(1000);

            const error: unknown = await rejected;
            expect(isTimeoutError(error)).to.equal(true);
            expect((error as { request: Request }).request.url).to.equal(
                'http://example.test/slow'
            );
        }
    );

    withClock.test(
        'Answers with a response that comes in time, and stops timing',
        async ({ clock }) => {
            const answer = Promise.withResolvers<Response>();
            let signal: AbortSignal | null = null;
            const timed = sendAttempt({
                timeoutMs: 1000,
                fetch: async (_input, init) => {
                    signal = init!.signal!;
                    return answer.promise;
                },
            });

            const sent = timed(new Request('http://example.test'));
            await clock.tickAsync(999);
            answer.resolve(new Response('in time'));
            const response = await sent;

            expect(await response.text()).to.equal('in time');
            expect(clock.countTimers()).to.equal(0);
            expect(signal!.aborted).to.equal(false);
        }
    );

    for (const [name, attempt] of [
        [
            "its caller's signal",
            async (signal: AbortSignal) =>
                sendAttempt({ signal, timeoutMs: 1000, fetch: hangingFetch })(
                    new Request('http://example.test')
                ),
        ],
        [
            "its request's signal",
            async (signal: AbortSignal) =>
                sendAttempt({ timeoutMs: 1000, fetch: hangingFetch })(
                    new Request('http://example.test', { signal })
                ),
        ],
    ] as const) {
        withClock.test(`Rejects with the reason ${name} aborts with`, async ({ clock }) => {
            const controller = new AbortController();
            const reason = new Error('Cancelled');

            const sent = attempt(controller.signal);
            controller.abort(reason);

            await expect(sent).to.be.rejectedWith(reason);
            expect(clock.countTimers()).to.equal(0);
        });
    }
});
