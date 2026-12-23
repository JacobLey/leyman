import type {
    ChangeMessageVisibilityCommandInput,
    DeleteMessageCommandInput,
    Message,
    ReceiveMessageCommandInput,
    ReceiveMessageCommandOutput,
} from '@aws-sdk/client-sqs';
import type { IdempotencyAttempt, IdempotencyStore } from 'idempotency-keys';
import type { Job, ReceivedJob } from './job.js';
import { setTimeout as delay } from 'node:timers/promises';
import { IdempotencyKeys } from 'idempotency-keys';
import { JobLeaseLostError, WorkerOptionError } from './errors.js';
import { decodeJob, fingerprintBody } from './job.js';
import { toSeconds } from './queue.js';

/**
 * The methods a worker needs from `SQS` of `@aws-sdk/client-sqs`, which fits as is.
 */
export interface WorkerSqs {
    receiveMessage: (
        input: ReceiveMessageCommandInput,
        options?: { abortSignal?: AbortSignal }
    ) => Promise<ReceiveMessageCommandOutput>;
    deleteMessage: (input: DeleteMessageCommandInput) => Promise<unknown>;
    changeMessageVisibility: (input: ChangeMessageVisibilityCommandInput) => Promise<unknown>;
}

/**
 * Runs a job. It may reject to retry the job later. It should stop when `signal` aborts, which happens when a
 * heartbeat finds that another worker may have the job: its visibility couldn't be extended, or its lease couldn't be
 * renewed.
 */
export type JobHandler = (job: ReceivedJob, signal: AbortSignal) => Promise<void>;

export interface WorkerOptions {
    /**
     * The client, with a request timeout (the SDK has none by default): a job's result waits for its heartbeat's
     * calls, so one that never answers would hold up the job, its group and `poll()`.
     */
    readonly sqs: WorkerSqs;
    readonly queueUrl: string;
    /**
     * Where the ids of jobs that ran are kept, such as idempotency-keys' `DynamoDbStore`. It must have the optional
     * `renew`, which every built-in store has. The store is never closed.
     */
    readonly store: IdempotencyStore;
    readonly handle: JobHandler;
    /**
     * How long a job stays hidden from other workers after each heartbeat, rounded up to whole seconds, and so how
     * long a job waits when its worker crashes. The heartbeat runs every third of it, so a slow call to SQS doesn't
     * let the job show. It also renews the job's lease, which lasts two thirds: a heartbeat may come a third late (a
     * slow call, or clocks that differ), and a job whose worker crashed is free by the time SQS delivers it again.
     */
    readonly visibilityTimeoutMs: number;
    /**
     * How long a job's id is remembered, to skip it when it comes again. More than `visibilityTimeoutMs`.
     *
     * @default 86_400_000 (24 hours)
     */
    readonly ttlMs?: number;
    /**
     * How long a job that didn't finish waits before it's delivered again, given its receive count.
     *
     * @default Doubling from 1 second, up to 15 minutes
     */
    readonly retryDelayMs?: (receiveCount: number) => number;
    /**
     * How long a receive waits for a job (long polling), rounded up to whole seconds, up to 20 seconds.
     *
     * @default 20_000
     */
    readonly waitTimeMs?: number;
    /**
     * The most messages one receive takes, up to 10.
     *
     * @default 10
     */
    readonly maxMessages?: number;
    /**
     * How long `run()` waits before it receives again after a receive failed, given how many failed in a row.
     *
     * @default Doubling from 1 second, up to 30 seconds
     */
    readonly receiveRetryDelayMs?: (failures: number) => number;
    /**
     * Called by `run()` with each failure, which it carries on after: a receive that failed (`result` is `null`), or
     * the `error` of a job's `result`.
     */
    readonly onError: (error: unknown, result: JobResult | null) => void;
}

/**
 * What became of a message:
 *
 * - `done`: the job ran, and the message was deleted
 * - `duplicate`: the job had already run, so the message was deleted without running it
 * - `busy`: another delivery of the job is running, so it waits to come again, for at least `visibilityTimeoutMs`
 * - `failed`: the handler rejected, or the job couldn't be claimed (with `error`), so it waits to come again
 * - `reused`: the job's id already ran with another body, so it waits, and ends up in the dead-letter queue
 * - `invalid`: the body isn't a job, so it waits, and ends up in the dead-letter queue
 * - `lost`: the job ran, and the message was deleted if this delivery still held it, but its lease had run out and
 *   another delivery took the job over, or the store couldn't record that it ran (with `error`), so the job may run
 *   twice. On a FIFO queue, the rest of its group is deferred, as that delivery has the group
 * - `deferred`: on a FIFO queue, a job before it in its group didn't finish, so it's left for after that one
 */
export type JobOutcome =
    | 'busy'
    | 'deferred'
    | 'done'
    | 'duplicate'
    | 'failed'
    | 'invalid'
    | 'lost'
    | 'reused';

export interface JobResult {
    readonly messageId: string;
    /**
     * `null` for a message that isn't a job, or one deferred before it was read.
     */
    readonly jobId: string | null;
    readonly outcome: JobOutcome;
    /**
     * What the handler rejected with, or a call to SQS or the store that failed while handling the message. When making
     * a failed job ready to come again fails too, an `AggregateError` of both. A `done` job has one when its message
     * couldn't be deleted: it comes again, as a `duplicate`.
     */
    readonly error?: unknown;
}

export interface Worker {
    /**
     * Receives once, and handles what came, waiting for every job to end. A failure while handling a message is that
     * message's result, and the others go on.
     *
     * It returns once the slowest job ends, so up to 9 finished ones wait for it before the worker receives again. For
     * jobs of very different lengths, run several workers with a small `maxMessages`.
     *
     * @param signal - Stops a receive that's waiting for messages
     * @returns What became of each message, in the order received
     * @rejects {unknown} The client's error, when the receive fails
     */
    poll: (signal?: AbortSignal) => Promise<JobResult[]>;
    /**
     * Polls until `signal` aborts, then lets the jobs it has finish. A failure goes to `onError` and never stops it.
     *
     * @param signal - Stops the worker
     */
    run: (signal: AbortSignal) => Promise<void>;
}

const defaultTtlMs = 86_400_000;
/**
 * The outcomes of a job that ran, by this delivery or another, so its message is deleted.
 */
const finished: ReadonlySet<JobOutcome> = new Set(['done', 'duplicate', 'lost']);

const bothErrors = (first: unknown, second: unknown): AggregateError =>
    new AggregateError([first, second], 'Handling a job failed twice over');

const maxDefaultRetryDelayMs = 900_000;
const firstRetryDelayMs = 1000;
const heartbeatsPerTimeout = 3;
const heartbeatsPerLease = 2;
const maxReceiveRetryDelayMs = 30_000;
const defaultWaitTimeMs = 20_000;
const defaultMaxMessages = 10;
const okStatus = 200;
/**
 * The job ran, as far as idempotency-keys is concerned, which stores a response for each key.
 */
const ranResponse = { status: okStatus, headers: [], body: new Uint8Array() };

/**
 * Doubles from 1 second per delivery, up to 15 minutes.
 *
 * @param receiveCount - Deliveries so far
 * @returns Delay in milliseconds
 */
export const defaultRetryDelayMs = (receiveCount: number): number =>
    Math.min(firstRetryDelayMs * 2 ** (receiveCount - 1), maxDefaultRetryDelayMs);

/**
 * Doubles from 1 second per failed receive, up to 30 seconds.
 *
 * @param failures - Receives that failed in a row
 * @returns Delay in milliseconds
 */
const defaultReceiveRetryDelayMs = (failures: number): number =>
    Math.min(defaultRetryDelayMs(failures), maxReceiveRetryDelayMs);

/**
 * Waits, unless `signal` aborts first.
 *
 * @param ms - How long to wait
 * @param signal - Ends the wait early
 */
const pause = async (ms: number, signal: AbortSignal): Promise<void> => {
    try {
        await delay(ms, undefined, { signal });
    } catch {
        // Only aborting rejects, and the caller checks its signal
    }
};

/**
 * A worker for one queue. SQS delivers each message at least once, so each job's id is claimed through
 * idempotency-keys before it runs: a duplicate delivery of a job that ran is deleted, and one of a job that's running
 * waits.
 *
 * While a job runs, a heartbeat extends its visibility, so a long job isn't delivered again, and renews its lease, so
 * a duplicate delivery can't take it over. A heartbeat that fails at either, or finds the lease lost, stops the job,
 * since another worker may have it. When a worker crashes, its heartbeats stop, and the lease runs out before the
 * message shows again, so the next delivery runs the job. A job that rejects is released, and comes back after
 * `retryDelayMs`, until the queue moves it to its dead-letter queue. On a FIFO queue, jobs of one group run in order,
 * and other groups aren't held up: the heartbeat of a group's running job keeps the jobs after it hidden too, as they
 * were received with it.
 *
 * @param options - Queue, store, handler and timings
 * @returns `poll()` to receive once, and `run()` to receive until stopped
 * @throws {WorkerOptionError} When `ttlMs` isn't more than `visibilityTimeoutMs`, or the store has no `renew`
 */
export const createWorker = ({
    sqs,
    queueUrl,
    store,
    handle,
    visibilityTimeoutMs,
    ttlMs = defaultTtlMs,
    retryDelayMs = defaultRetryDelayMs,
    waitTimeMs = defaultWaitTimeMs,
    maxMessages = defaultMaxMessages,
    receiveRetryDelayMs = defaultReceiveRetryDelayMs,
    onError,
}: WorkerOptions): Worker => {
    if (ttlMs <= visibilityTimeoutMs) {
        throw new WorkerOptionError(
            'ttlMs',
            `${ttlMs} must be more than visibilityTimeoutMs (${visibilityTimeoutMs}), or a job's id is forgotten while it runs`
        );
    }
    if (!store.renew) {
        throw new WorkerOptionError(
            'store',
            'it has no renew, so a heartbeat could not renew a lease'
        );
    }
    const heartbeatMs = visibilityTimeoutMs / heartbeatsPerTimeout;
    const report = (error: unknown): void => {
        onError(error, null);
    };
    // `waitMs: 0`: a delivery of a running job isn't held, it comes back later
    const keys = new IdempotencyKeys({
        store,
        ttlMs,
        leaseMs: Math.ceil(heartbeatMs * heartbeatsPerLease),
        waitMs: 0,
        onError: report,
    });
    type Handled = Pick<JobResult, 'error' | 'outcome'>;
    const scope = queueUrl.slice(queueUrl.lastIndexOf('/') + 1);

    const setVisibility = async (message: Message, ms: number): Promise<void> => {
        await sqs.changeMessageVisibility({
            QueueUrl: queueUrl,
            ReceiptHandle: message.ReceiptHandle,
            VisibilityTimeout: toSeconds(ms),
        });
    };

    /**
     * Runs a job's handler, with a heartbeat that extends the visibility of its message and of `followers`, and renews
     * its lease.
     *
     * @param message - What SQS delivered the job in, which the heartbeat keeps hidden
     * @param followers - On a FIFO queue, the messages after it in its group that this receive took. They were
     * received with it, so their visibility runs out with its own: if it weren't extended too, a long job would leave
     * them out of flight by the time they run, and SQS refuses to change the visibility of a message that isn't in
     * flight (`MessageNotInflight`, https://docs.aws.amazon.com/AWSSimpleQueueService/latest/APIReference/API_ChangeMessageVisibility.html)
     * @param job - The job, as the handler gets it
     * @param attempt - The job's claim on its id
     */
    const runJob = async (
        message: Message,
        followers: readonly Message[],
        job: ReceivedJob,
        attempt: IdempotencyAttempt
    ): Promise<void> => {
        const controller = new AbortController();
        const extend = async (): Promise<void> => {
            const extended = await Promise.allSettled(
                [message, ...followers].map(async held => setVisibility(held, visibilityTimeoutMs))
            );
            const failed = extended.find(result => result.status === 'rejected');
            if (failed) {
                // Visible again, so another worker may receive it: the job stops rather than race it
                controller.abort(failed.reason);
            }
        };
        const renew = async (): Promise<void> => {
            try {
                if (!(await attempt.renew())) {
                    // Taken over by another delivery, which may be running the job
                    controller.abort(new JobLeaseLostError(job.id));
                }
            } catch (error) {
                // Not renewed, so the lease may run out before the next heartbeat: the job stops rather than race
                controller.abort(error);
            }
        };
        // Heartbeats still running, awaited once the handler ends, so a late extension can't land after the visibility
        // the job's outcome sets (a retry delay, or 0 for a deferred job)
        const beating = new Set<Promise<unknown>>();
        const beat = async (): Promise<void> => {
            const beaten = Promise.all([extend(), renew()]);
            beating.add(beaten);
            await beaten;
            beating.delete(beaten);
        };
        // Cleared once the handler ends, which it should soon after its signal aborts
        const heartbeat = setInterval(() => {
            if (controller.signal.aborted) {
                return;
            }
            void beat();
        }, heartbeatMs);
        try {
            await handle(job, controller.signal);
        } finally {
            clearInterval(heartbeat);
            await Promise.all(beating);
        }
    };

    /**
     * Claims a job, and runs it if this delivery is the one to.
     *
     * @param message - What SQS delivered the job in
     * @param followers - The messages after it in its group, which its heartbeat keeps hidden too
     * @param job - What the message holds
     * @param receiveCount - Times SQS has delivered it
     * @returns What became of the job, and what failed
     */
    const claimAndRun = async (
        message: Message,
        followers: readonly Message[],
        job: Omit<Job, 'group'>,
        receiveCount: number
    ): Promise<Handled> => {
        const result = await keys.begin({
            scope,
            operation: 'run',
            key: job.id,
            fingerprint: fingerprintBody(message.Body!),
        });
        if (result.outcome === 'conflict') {
            return { outcome: 'busy' };
        }
        if (result.outcome === 'mismatch') {
            return { outcome: 'reused' };
        }
        if (result.outcome === 'replay') {
            return { outcome: 'duplicate' };
        }
        try {
            await runJob(message, followers, { ...job, receiveCount }, result.attempt);
        } catch (error) {
            const [released] = await Promise.allSettled([result.attempt.release()]);
            return {
                outcome: 'failed',
                // Not released, it's left to its lease, which runs out before the message shows again
                error: released.status === 'rejected' ? bothErrors(error, released.reason) : error,
            };
        }
        // The job ran, so its message is deleted whatever comes of recording it: left there, it would run again
        try {
            const recorded = await result.attempt.respond(ranResponse);
            return { outcome: recorded === 'lost' ? 'lost' : 'done' };
        } catch (error) {
            return { outcome: 'lost', error };
        }
    };

    /**
     * Handles one message.
     *
     * @param message - Message to handle
     * @param followers - The messages after it in its group, which its heartbeat keeps hidden too
     * @returns What became of it. A call that fails is its `error`, so one message never fails the others
     */
    const process = async (message: Message, followers: readonly Message[]): Promise<JobResult> => {
        const receiveCount = Number(message.Attributes!.ApproximateReceiveCount);
        const job = decodeJob(message.Body!);
        let handled: Handled;
        if (job) {
            try {
                handled = await claimAndRun(message, followers, job, receiveCount);
            } catch (error) {
                // Not claimed, as the store failed, so it didn't run
                handled = { outcome: 'failed', error };
            }
        } else {
            handled = { outcome: 'invalid' };
        }
        const result = { messageId: message.MessageId!, jobId: job?.id ?? null, ...handled };
        try {
            await (finished.has(result.outcome)
                ? sqs.deleteMessage({ QueueUrl: queueUrl, ReceiptHandle: message.ReceiptHandle })
                : setVisibility(
                      message,
                      result.outcome === 'busy'
                          ? // Its worker may have crashed: back before that lease runs out, it would only be busy again,
                            // and each delivery counts towards the dead-letter queue
                            Math.max(retryDelayMs(receiveCount), visibilityTimeoutMs)
                          : retryDelayMs(receiveCount)
                  ));
        } catch (error) {
            // It shows again once its visibility runs out
            return {
                ...result,
                error: 'error' in handled ? bothErrors(handled.error, error) : error,
            };
        }
        return result;
    };

    /**
     * Runs a group's messages in order. Once one doesn't finish, or is `lost`, the rest are made visible at once, which
     * on a FIFO queue delivers them only after the one that didn't (a group with a message in flight delivers nothing).
     *
     * @param messages - One group's messages, in the order received
     * @returns What became of each
     */
    const processGroup = async (messages: readonly Message[]): Promise<JobResult[]> => {
        const results: JobResult[] = [];
        for (const [index, message] of messages.entries()) {
            const isBlocked = results.some(
                ({ outcome }) => outcome !== 'done' && outcome !== 'duplicate'
            );
            if (isBlocked) {
                try {
                    await setVisibility(message, 0);
                } catch {
                    // Its receipt handle may be stale, as after a `lost` job, whose group another delivery has: it
                    // shows again once its visibility runs out instead, still after the one before it
                }
                results.push({
                    messageId: message.MessageId!,
                    jobId: null,
                    outcome: 'deferred',
                });
            } else {
                results.push(await process(message, messages.slice(index + 1)));
            }
        }
        return results;
    };

    const poll = async (signal?: AbortSignal): Promise<JobResult[]> => {
        let messages: Message[];
        try {
            ({ Messages: messages = [] } = await sqs.receiveMessage(
                {
                    QueueUrl: queueUrl,
                    MaxNumberOfMessages: maxMessages,
                    WaitTimeSeconds: toSeconds(waitTimeMs),
                    MessageSystemAttributeNames: ['ApproximateReceiveCount', 'MessageGroupId'],
                },
                signal ? { abortSignal: signal } : {}
            ));
        } catch (error) {
            if (signal?.aborted === true) {
                return [];
            }
            throw error;
        }
        // Each message of a standard queue is a group of its own
        const groups = Map.groupBy(
            messages,
            message => message.Attributes?.MessageGroupId ?? message.MessageId
        );
        const groupResults = await Promise.all(
            groups.values().map(async group => processGroup(group))
        );
        const results = groupResults.flat();
        const order = new Map(messages.map((message, index) => [message.MessageId, index]));
        return results.toSorted((a, b) => order.get(a.messageId)! - order.get(b.messageId)!);
    };

    return {
        poll,
        run: async signal => {
            let failures = 0;
            while (!signal.aborted) {
                let results: JobResult[] = [];
                try {
                    results = await poll(signal);
                    failures = 0;
                } catch (error) {
                    failures++;
                    report(error);
                    await pause(receiveRetryDelayMs(failures), signal);
                }
                for (const result of results) {
                    if ('error' in result) {
                        onError(result.error, result);
                    }
                }
            }
        },
    };
};
