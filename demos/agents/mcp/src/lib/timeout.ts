import type { Send } from '@leyman/demo-fetch-middleware';
import { TimeoutError } from 'ky';

export interface AttemptOptions {
    /**
     * How long an attempt may take to respond (its headers).
     */
    readonly timeoutMs: number;
    /**
     * What sends the attempt: it must reject with its `signal`'s reason once that aborts, as `fetch` does.
     *
     * @default globalThis.fetch
     */
    readonly fetch?: typeof fetch | undefined;
}

/**
 * Sends one attempt, and gives up on it after `timeoutMs`. It then rejects with Ky's `TimeoutError`, so Ky treats it
 * as one of its own timeouts: `isTimeoutError` recognizes it, and `retry.retryOnTimeout` retries it. The timer starts
 * when it's called, so behind `limitConcurrency` it times only the send, not the wait for a slot, which Ky's own
 * `timeout` (it wraps the whole `fetch` option) would count. See
 * [Ky's timeout](https://github.com/sindresorhus/ky/blob/v2.2.0/source/utils/timeout.ts).
 *
 * The signal goes to `fetch` itself, not on a copy of the request: nothing would keep that copy, and a timeout has to
 * reach what is being sent after garbage was collected too.
 *
 * @param options - How long it may take, and what sends it
 * @returns Sends an attempt
 */
export const sendAttempt =
    ({ timeoutMs, fetch: send = fetch }: AttemptOptions): Send =>
    async request => {
        const timer = new AbortController();
        const timeout = setTimeout(() => {
            timer.abort(new TimeoutError(request));
        }, timeoutMs);
        try {
            return await send(request, {
                signal: AbortSignal.any([request.signal, timer.signal]),
            });
        } finally {
            clearTimeout(timeout);
        }
    };
