import type {
    PutEventsCommandInput,
    PutEventsCommandOutput,
    PutEventsRequestEntry,
} from '@aws-sdk/client-eventbridge';
import type { Pool } from 'pg';
import type { ClaimedRow, Failure } from './claim.js';
import { claim, markSent, park, retryLater } from './claim.js';

/**
 * The one EventBridge call the relay makes. The SDK's `EventBridge` client fits, as does a wrapper around it, which has
 * to pass the signal on: the SDK has no timeout of its own, so without it one hung call stops the relay.
 */
export interface PutEventsClient {
    readonly putEvents: (
        input: PutEventsCommandInput,
        options: { readonly abortSignal: AbortSignal }
    ) => Promise<PutEventsCommandOutput>;
}

/**
 * The most entries `PutEvents` takes in one call: more fail the whole request. `schema.sql` caps a row's size so that
 * this many always fit in one request.
 */
export const maxBatch = 10;

/**
 * The entry error codes worth retrying, as AWS classifies them: every other code (`MalformedDetail`,
 * `InvalidArgument`, `NotAuthorizedForSourceException`, ...) fails the same way again.
 * https://docs.aws.amazon.com/eventbridge/latest/APIReference/API_PutEventsResultEntry.html
 */
export const retryableCodes: ReadonlySet<string> = new Set([
    'InternalFailure',
    'ThrottlingException',
]);

const firstRetryDelayMs = 1000;
const maxRetryDelayMs = 300_000;
const defaultLeaseMs = 30_000;
const defaultMaxFailures = 10;
// The rest of the lease is for recording the outcome
const sendShareOfLease = 0.75;

/**
 * How long a row waits after its `failures`th retryable failure: up to a second, doubling up to 5 minutes. Half of it
 * is random, so rows throttled together don't all come back together.
 *
 * @param failures - Failures so far, this one included
 * @param random - A number from 0 up to 1
 * @returns Delay in milliseconds
 */
export const retryDelayMs = (failures: number, random: number): number =>
    Math.min(firstRetryDelayMs * 2 ** (failures - 1), maxRetryDelayMs) * ((1 + random) / 2);

/**
 * The `PutEvents` entry for a row. `outboxId` is added to an object detail, so consumers can drop the duplicates
 * that at-least-once delivery sends. EventBridge stamps a new event `id` on every call, so neither that nor a FIFO
 * queue's content-based deduplication recognizes a resend.
 *
 * A detail that isn't an object (only a writer other than `enqueue` stores one) is sent as it is, and EventBridge
 * refuses it as `MalformedDetail`.
 *
 * @param row - Claimed row
 * @param busName - Where it goes
 * @returns Entry for `PutEvents`
 */
export const toEntry = (row: ClaimedRow, busName: string): PutEventsRequestEntry => ({
    EventBusName: busName,
    Source: row.source,
    DetailType: row.detailType,
    Detail: JSON.stringify(
        typeof row.detail === 'object' && row.detail !== null && !Array.isArray(row.detail)
            ? { ...row.detail, outboxId: row.id }
            : row.detail
    ),
});

/**
 * Options for {@link relayOnce}.
 */
export interface RelayOptions {
    /**
     * Where the outbox is.
     */
    readonly pool: Pool;
    /**
     * Sends the events.
     */
    readonly eventBridge: PutEventsClient;
    /**
     * Event bus to send to. EventBridge drops events for a bus that doesn't exist without reporting a failure.
     */
    readonly busName: string;
    /**
     * How long a claim lasts. `PutEvents`, SDK retries included, is aborted after three quarters of it, so no other relay
     * claims the rows while they're being sent.
     *
     * @default 30000
     */
    readonly leaseMs?: number;
    /**
     * Failures with a retryable code after which a row is parked instead. A call that fails as a whole isn't one.
     *
     * @default 10
     */
    readonly maxFailures?: number;
}

/**
 * What one pass did, by outbox id.
 */
export interface RelayResult {
    readonly sent: readonly string[];
    readonly retried: readonly string[];
    readonly parked: readonly string[];
}

/**
 * Claims up to 10 rows, sends them in one `PutEvents` call, and records each entry's outcome: sent, retried after a
 * delay (retryable codes), or parked (any other code).
 *
 * If the call itself fails (network, a whole-request error, no answer in time), or returns a result count other than
 * the entries sent, it rejects and records nothing: the rows come back when their lease expires.
 *
 * @param options - Outbox, client and bus
 * @returns Outbox ids by outcome. Fewer than 10 in all means the outbox was drained when it ran.
 * @rejects {Error} When `PutEvents` fails or returns a result count other than the entries sent, recording nothing
 */
export const relayOnce = async ({
    pool,
    eventBridge,
    busName,
    leaseMs = defaultLeaseMs,
    maxFailures = defaultMaxFailures,
}: RelayOptions): Promise<RelayResult> => {
    const rows = await claim(pool, { limit: maxBatch, leaseMs });
    if (rows.length === 0) {
        return { sent: [], retried: [], parked: [] };
    }
    const { Entries: results = [] } = await eventBridge.putEvents(
        { Entries: rows.map(row => toEntry(row, busName)) },
        { abortSignal: AbortSignal.timeout(Math.floor(leaseMs * sendShareOfLease)) }
    );
    // Results line up with entries by position, so without one each it's unknown which rows were sent
    if (results.length !== rows.length) {
        throw new Error(
            `PutEvents returned ${results.length} results for ${rows.length} entries: recording nothing`
        );
    }

    const sent: string[] = [];
    const retries: (Failure & { delayMs: number })[] = [];
    const parked: Failure[] = [];
    for (const [index, row] of rows.entries()) {
        const code = results[index]!.ErrorCode;
        if (code === undefined) {
            sent.push(row.id);
        } else if (retryableCodes.has(code) && row.failures + 1 < maxFailures) {
            const delayMs = retryDelayMs(row.failures + 1, Math.random());
            retries.push({ code, delayMs, id: row.id });
        } else {
            parked.push({ code, id: row.id });
        }
    }
    await Promise.all([markSent(pool, sent), retryLater(pool, retries), park(pool, parked)]);
    return { sent, retried: retries.map(({ id }) => id), parked: parked.map(({ id }) => id) };
};
