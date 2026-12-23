import type { Client } from 'pg';
import type { RelayOptions, RelayResult } from './relay.js';
import { maxBatch, relayOnce } from './relay.js';

/**
 * The channel `outbox_ring()` in `schema.sql` notifies.
 */
const channel = 'outbox';

const defaultPollMs = 5000;

/**
 * Options for {@link startRelay}.
 */
export interface StartRelayOptions extends RelayOptions {
    /**
     * A connected client of its own, which the relay `LISTEN`s on. The caller ends it, after closing the relay. If its
     * connection fails, that goes to `onError` rather than crashing the process, and polling still delivers. The relay
     * doesn't reconnect: start another with a new client to have the doorbell back.
     */
    readonly listener: Client;
    /**
     * How often to look for rows without a ring: lost rings, expired leases and retries that came due.
     *
     * @default 5000
     */
    readonly pollMs?: number;
    /**
     * Called with each drain that fails, e.g. on a network error, whose rows come back when their lease expires, and
     * when the listener's connection fails. Required, so a relay that keeps failing is never silent.
     */
    readonly onError: (error: unknown) => void;
}

/**
 * A running relay.
 */
export interface Relay extends AsyncDisposable {
    /**
     * Stops waking, and waits for the batch being sent, if any, to be recorded. Other rows wait for the next relay.
     */
    readonly close: () => Promise<void>;
}

/**
 * Starts relaying: once now, again on each ring of the doorbell, and every `pollMs` as the fallback. Each wake drains
 * the outbox, passing until one claims fewer than 10 rows. Wakes during a drain run one more drain after it, so a row
 * committed mid-drain isn't left for the next poll.
 *
 * Several relays can run against one outbox: claims never overlap.
 *
 * @param options - Outbox, client, bus and listener
 * @returns Relay, to close
 */
export const startRelay = async ({
    listener,
    pollMs = defaultPollMs,
    onError,
    ...relayOptions
}: StartRelayOptions): Promise<Relay> => {
    let running: Promise<void> | null = null;
    // Set by every wake, and cleared by the drain it starts: one that arrives mid-drain makes the loop drain again
    let hasPendingWake = false;
    const closing = new AbortController();

    const drain = async (): Promise<void> => {
        let result: RelayResult;
        do {
            result = await relayOnce(relayOptions);
        } while (
            !closing.signal.aborted &&
            result.sent.length + result.retried.length + result.parked.length === maxBatch
        );
    };
    const wake = (): void => {
        hasPendingWake = true;
        running ??= (async () => {
            while (hasPendingWake && !closing.signal.aborted) {
                hasPendingWake = false;
                try {
                    await drain();
                } catch (error) {
                    onError(error);
                }
            }
            running = null;
        })();
    };

    const onNotification = ({ channel: notified }: { readonly channel: string }): void => {
        if (notified === channel) {
            wake();
        }
    };
    // Never removed: until the caller ends the client, its connection can still fail
    listener.on('error', onError);
    listener.on('notification', onNotification);
    await listener.query(`LISTEN ${channel}`);
    const timer = setInterval(wake, pollMs);
    wake();

    const close = async (): Promise<void> => {
        closing.abort();
        clearInterval(timer);
        listener.off('notification', onNotification);
        await running;
    };
    return { close, [Symbol.asyncDispose]: close };
};
