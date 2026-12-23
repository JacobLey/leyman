import type {
    SendMessageBatchCommandInput,
    SendMessageBatchCommandOutput,
    SendMessageBatchRequestEntry,
} from '@aws-sdk/client-sqs';
import type { SendFailure } from './errors.js';
import type { Job } from './job.js';
import { setTimeout as delay } from 'node:timers/promises';
import { MissingGroupError, SendJobsError } from './errors.js';
import { encodeJob } from './job.js';
import { isFifo } from './queue.js';
import { defaultRetryDelayMs } from './worker.js';

/**
 * The method {@link sendJobs} needs from `SQS` of `@aws-sdk/client-sqs`, which fits as is.
 */
export interface SendJobsSqs {
    sendMessageBatch: (
        input: SendMessageBatchCommandInput
    ) => Promise<SendMessageBatchCommandOutput>;
}

export interface SendJobsOptions {
    readonly queueUrl: string;
    /**
     * Attempts for a job SQS fails through no fault of the sender, such as an internal error.
     *
     * @default 3
     */
    readonly maxAttempts?: number;
    /**
     * How long to wait before sending failed jobs again, given the attempts so far: SQS fails them when it is short of
     * capacity, which sending again at once makes worse.
     *
     * @default Doubling from 1 second
     */
    readonly retryDelayMs?: (attempts: number) => number;
}

/**
 * SQS takes at most 10 messages per batch, and at most 1 MiB in all their bodies, which is also the most one message
 * may have: https://docs.aws.amazon.com/AWSSimpleQueueService/latest/APIReference/API_SendMessageBatch.html
 */
const maxBatchSize = 10;
const maxBatchBytes = 1_048_576;
const defaultMaxAttempts = 3;

const encoder = new TextEncoder();
const bodyBytes = ({ MessageBody: body }: SendMessageBatchRequestEntry): number =>
    encoder.encode(body).length;

/**
 * Splits messages into batches SQS takes, in order.
 *
 * @param entries - Messages, none over the limit on its own
 * @returns Batches of at most 10 messages and 1 MiB
 */
const toBatches = (
    entries: readonly SendMessageBatchRequestEntry[]
): SendMessageBatchRequestEntry[][] => {
    const batches: SendMessageBatchRequestEntry[][] = [];
    let batch: SendMessageBatchRequestEntry[] = [];
    let bytes = 0;
    for (const entry of entries) {
        const size = bodyBytes(entry);
        if (batches.length === 0 || batch.length === maxBatchSize || bytes + size > maxBatchBytes) {
            batch = [];
            bytes = 0;
            batches.push(batch);
        }
        batch.push(entry);
        bytes += size;
    }
    return batches;
};

/**
 * Sends jobs in batches of up to 10, and up to 1 MiB. A batch answers `200` even when some of its messages fail, so each
 * failure is read from `Failed`: one that's the sender's fault fails at once, and any other is sent again after
 * `retryDelayMs`, up to `maxAttempts`. A job over 1 MiB on its own fails too (as `MessageTooLong`), without being sent, as
 * SQS would refuse its whole batch.
 *
 * On a FIFO queue, each job is sent in its `group`, deduplicated by its id: SQS drops a job sent again within 5
 * minutes, and answers with the first send's `MessageId`.
 *
 * @param sqs - Client
 * @param options - Queue and attempts
 * @param jobs - Jobs to send
 * @rejects {MissingGroupError} When a job sent to a FIFO queue has no group, before anything is sent
 * @rejects {SendJobsError} When jobs failed, after every other job was sent
 * @rejects {unknown} The client's error, when a whole call fails. Send every job again then: one that was sent is a
 * duplicate, which a worker skips by its id
 */
export const sendJobs = async (
    sqs: SendJobsSqs,
    {
        queueUrl,
        maxAttempts = defaultMaxAttempts,
        retryDelayMs = defaultRetryDelayMs,
    }: SendJobsOptions,
    jobs: readonly Job[]
): Promise<void> => {
    const isFifoQueue = isFifo(queueUrl);
    const entries = jobs.map((job, index): SendMessageBatchRequestEntry => {
        const entry = { Id: String(index), MessageBody: encodeJob(job) };
        if (!isFifoQueue) {
            return entry;
        }
        if (job.group === undefined) {
            throw new MissingGroupError(job.id);
        }
        return { ...entry, MessageGroupId: job.group, MessageDeduplicationId: job.id };
    });

    const failed: SendFailure[] = jobs
        .filter((_job, index) => bodyBytes(entries[index]!) > maxBatchBytes)
        .map(({ id }) => ({ jobId: id, code: 'MessageTooLong', senderFault: true }));
    let pending = entries.filter(entry => bodyBytes(entry) <= maxBatchBytes);
    let attempt = 0;
    while (pending.length > 0) {
        if (attempt > 0) {
            await delay(retryDelayMs(attempt));
        }
        attempt++;
        const retry: SendMessageBatchRequestEntry[] = [];
        for (const batch of toBatches(pending)) {
            const { Failed: batchFailed = [] } = await sqs.sendMessageBatch({
                QueueUrl: queueUrl,
                Entries: batch,
            });
            for (const { Id: id, Code: code, SenderFault: senderFault } of batchFailed) {
                const entry = batch.find(({ Id: entryId }) => entryId === id)!;
                if (senderFault !== true && attempt < maxAttempts) {
                    retry.push(entry);
                } else {
                    failed.push({
                        jobId: jobs[Number(id)]!.id,
                        code: code!,
                        senderFault: senderFault === true,
                    });
                }
            }
        }
        pending = retry;
    }
    if (failed.length > 0) {
        throw new SendJobsError(failed);
    }
};
