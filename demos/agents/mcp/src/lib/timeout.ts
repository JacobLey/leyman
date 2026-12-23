import type { Send } from '@leyman/demo-fetch-middleware';
import { TimeoutError } from 'ky';

export interface AttemptOptions {
    /**
     * How long an attempt may take to respond (its headers).
     */
    readonly timeoutMs: number;
    /**
     * Aborts the attempt too, with its own reason: the caller's.
     */
    readonly signal?: AbortSignal | null | undefined;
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
 * The signals go to `fetch` itself, not on a request made from the one given. Node.js holds a `Request`'s link to the
 * signal it was made with weakly
 * ([undici](https://github.com/nodejs/undici/blob/v8.12.2/lib/web/fetch/request.js#L433-L452)), so once such a
 * request is garbage collected, an abort no longer reaches what is being sent: it would neither time out nor stop.
 *
 * @param options - How long it may take, and the caller's signal
 * @returns Sends an attempt
 */
export const sendAttempt =
    ({ timeoutMs, signal, fetch: send = fetch }: AttemptOptions): Send =>
    async request => {
        const timer = new AbortController();
        const timeout = setTimeout(() => {
            timer.abort(new TimeoutError(request));
        }, timeoutMs);
        try {
            return await send(request, {
                signal: AbortSignal.any([
                    request.signal,
                    timer.signal,
                    ...(signal ? [signal] : []),
                ]),
            });
        } finally {
            clearTimeout(timeout);
        }
    };
