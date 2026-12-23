---
# @manual-start frontmatter
description: A job queue on SQS, with retries by visibility timeout, a heartbeat for long jobs, a dead-letter queue and redrive, FIFO order per group, and duplicate deliveries skipped by job id through idempotency-keys on DynamoDB.
# @manual-end frontmatter
---

<!-- @generated-signature v1:822211af94c64097ae4c9d68eb1bf6a3 Generated from demos/sqs-job-queue/README.md by docs/scripts/populate-docs.mjs (nx run @leyman/docs:populate-docs). Edit demos/sqs-job-queue/README.md instead, and the description only here. -->

# SQS job queue

<ProjectHeader />

A job queue on SQS: retries by visibility timeout with a heartbeat for long jobs, a dead-letter queue and redrive, FIFO order per group, and duplicate deliveries skipped through idempotency-keys on DynamoDB.

A job queue lets a service hand work to workers and answer before the work is done. SQS is a good one to build on: it stores messages durably, hides a received message from other workers for a visibility timeout and delivers it again if the worker never deletes it, and moves a message that keeps failing to a dead-letter queue. But it delivers each message at least once, not exactly once, a batch send answers `200` even when some of its messages failed, and a job that runs longer than its visibility timeout is handed to a second worker while the first is still on it.

This demo builds the queue SQS leaves to you: batched sends that read each entry's result, a worker that claims each job's id through [idempotency-keys](/packages/idempotency-keys/) on DynamoDB so a job runs once however many times it arrives, a heartbeat that keeps a long job hidden, FIFO order per group, and redrive from the dead-letter queue once the cause of a failure is fixed. It's plain functions over the SDK's client, as there is nothing to swap.

It's a worked example rather than a package, and isn't published. Tests run against [AWS Emulator](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started.html), started by [aws-emulator-launch](/packages/aws-emulator-launch/).

## Example

A FIFO queue of emails, and a worker that sends each one once:

```ts
declare const sendEmail: (payload: unknown, signal: AbortSignal) => Promise<void>;
declare const signal: AbortSignal;
// ---cut---
import { DynamoDB } from '@aws-sdk/client-dynamodb';
import { SQS } from '@aws-sdk/client-sqs';
import { createJobQueue, createWorker, sendJobs } from '@leyman/demo-sqs-job-queue';
import { DynamoDbStore } from 'idempotency-keys/dynamodb';

const sqs = new SQS();

const queue = await createJobQueue(sqs, {
    name: 'emails',
    fifo: true,
    visibilityTimeoutMs: 30_000,
    // The fifth delivery goes to the dead-letter queue instead
    maxReceiveCount: 4,
});

// The id is the producer's, and the same every time it sends the job
await sendJobs(sqs, { queueUrl: queue.queueUrl }, [
    { id: 'welcome:42', type: 'welcome', payload: { userId: 42 }, group: 'user:42' },
]);

const worker = createWorker({
    sqs,
    queueUrl: queue.queueUrl,
    store: new DynamoDbStore({ connection: new DynamoDB() }),
    handle: async (job, jobSignal) => sendEmail(job.payload, jobSignal),
    // Extended every 10 seconds, however long a job runs
    visibilityTimeoutMs: 30_000,
    onError: (error, result) => {
        console.error(result?.jobId ?? 'receive', error);
    },
});

await worker.run(signal);
```

## How it works

- `createJobQueue()` creates a queue with a dead-letter queue (`maxReceiveCount`), FIFO or standard. A FIFO queue's dead-letter queue is FIFO too, as SQS requires, and dead letters are kept for 14 days, the longest SQS allows.
- `sendJobs()` sends in batches of up to 10 jobs and 1 MiB, SQS's limits. A batch answers `200` even when some messages fail, so each entry in `Failed` is read: a sender fault fails at once, anything else is sent again after `retryDelayMs`, up to `maxAttempts`, and what still failed is thrown together as a `SendJobsError`. On FIFO, the job id is the deduplication id.
- `createWorker()` receives with long polling, and claims each job's id through idempotency-keys' `begin()` (scope the queue, a fixed operation, the fingerprint the SHA-256 of the body). A job that ran is deleted without running again; one still running is left to come back, after at least `visibilityTimeoutMs`. A failed job is released and made visible again after `retryDelayMs`. While a job runs, a heartbeat every third of `visibilityTimeoutMs` extends its visibility and renews its idempotency lease (`attempt.renew()`). A heartbeat that fails at either, or finds the lease taken over (`JobLeaseLostError`), aborts the handler's signal. On FIFO, the heartbeat extends the rest of the job's group too, a group stops at its first job that didn't finish, and other groups go on.
- `redriveDeadLetters()` starts a message move task and waits for it to end.

`poll()` receives once and returns what became of each message (`done`, `duplicate`, `busy`, `failed`, `reused`, `invalid`, `lost` or `deferred`), which is what the tests drive. A call to SQS or the store that fails while handling one message becomes that message's `error`, and the others go on. `run()` polls until its signal aborts, then lets the jobs it has finish. It hands every failure to `onError` and carries on, waiting `receiveRetryDelayMs` after a receive that failed.

`poll()` returns once the slowest of up to 10 jobs ends, so the finished ones wait for it before the worker receives again. That keeps the demo short. When some of your jobs take far longer than others, run several workers with a small `maxMessages`, or keep them on queues of their own.

## What was learned

- SQS delivers at least once, so jobs are keyed by an id the producer assigns, never `MessageId`: a producer's retry sends a new message, and on AWS, a redrive gives each message a new `MessageId` too.
- FIFO deduplication lasts 5 minutes, and only for one queue; the idempotency key lasts `ttlMs` (24 hours by default), which covers standard queues and late retries.
- The heartbeat renews the idempotency lease as well as SQS visibility, so the lease only covers the time between heartbeats, plus a slow call and clock drift between workers, not the longest job. A worker that crashes stops renewing, so its job is taken over a visibility timeout later rather than a longest job later.
- The lease has to run out before the message shows again. If it lasts longer, a crashed worker's job comes back to be found `busy`, several times over with a short retry delay, and each of those deliveries counts towards `maxReceiveCount`: the job reaches the dead-letter queue without having been retried once. So the lease isn't an option of its own. It is two thirds of `visibilityTimeoutMs`, which is two heartbeats, and a `busy` message waits at least the whole timeout.
- A job that ran is deleted even when the store then fails to record it. Left there, it would certainly run again; deleted, it only runs again if the producer sent it twice. It counts as `lost`.
- A renewal that finds the job's token gone means another delivery took the job over, after a heartbeat ran so late that the lease ran out, so the worker stops the job. One that fails stops it too: the lease may run out before the next heartbeat.
- The worker waits for a job's heartbeat calls before it reports the job, so its SQS client needs a request timeout (the SDK has none by default): a call that never answers would otherwise hold up the job and its group.
- A heartbeat that fails stops the job, since another worker may have it by then. But the worker doesn't count on a heartbeat noticing that it lost the message: the emulator accepts an expired receipt handle (below), and AWS only documents that the latest handle is the one to use. The lease is what keeps two runs apart.
- On FIFO, a receive takes the rest of a group with its head, so the jobs after a failing head are received, and deferred, as often as it is. Their receive counts climb with its own, and they go to the dead-letter queue with it without having run, as SQS counts every receive towards `maxReceiveCount` ([dead-letter queues](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html)). Once the cause is fixed, a redrive brings the group back in order.
- For the same reason, the heartbeat of a group's running job extends the visibility of the jobs after it too. Otherwise a job that ran past the visibility timeout would leave them out of flight by the time they ran, and SQS refuses to change the visibility of a message that isn't in flight (`MessageNotInflight`, [ChangeMessageVisibility](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/APIReference/API_ChangeMessageVisibility.html)). The emulator accepts such a stale receipt handle (below), so the tests record the calls instead.
- A heartbeat still running when the handler ends is waited for, so its extension can't land after the visibility the job's outcome sets, which would hide a failed job for the whole visibility timeout rather than its retry delay.
- A job can run to its end and still find, as it records that it ran, that its lease ran out and another delivery took it over. Its message is deleted (if this delivery still holds it), as the job ran, but the outcome is `lost` rather than `done`, since that delivery may be running the job too, and on FIFO the rest of its group is deferred, as that delivery has the group.
- A job id reused with another body (`reused`) and a body that isn't a job (`invalid`) can never succeed, so they are left to reach the dead-letter queue rather than deleted, where someone can look at them.
- The emulator can't fail a message on its side or fail a move task, and a lease can't be taken over without waiting it out, so those paths (a renewal or a response that finds the job taken over), and a renewal that fails, are tested through thin fakes, labeled as such.

## Where the emulator differs from AWS

Probed on AWS Emulator 1.0.290. The tests don't assert any of these, and the code doesn't rely on them:

- A redriven message keeps its `MessageId` and its receive count. On AWS it comes back as a new message, with a new `MessageId` and its receive count starting at 1. So deduplicate on the job id, and know that a backoff counted from `receiveCount` restarts after a redrive on AWS.
- A FIFO dead-letter copy keeps the producer's deduplication id; on AWS it takes the original `MessageId`. A move task over messages sent straight to the dead-letter queue completes; on AWS it fails.
- A batch over the size limit is refused with HTTP 413 and an empty body, not `BatchRequestTooLong`.
- An expired receipt handle still works: `ChangeMessageVisibility` returns `200`, and once another worker has received the message, extends that worker's visibility, and a delete with it deletes.

## Not covered

- Lambda's event source mapping, which receives and deletes for you, with its own batching and partial batch responses.
- Fan-out through SNS, or EventBridge in front of the queue.
- Payloads over SQS's 1 MiB limit, stored in S3 with a pointer in the message.
- High-throughput FIFO, and the partitioning it brings.
- Alarms on the dead-letter queue's depth or the age of the oldest message.
- IAM policies and encryption with KMS.

## Testing

Each test process starts its own emulator through aws-emulator-launch, creates one DynamoDB table for job ids, and gives each test queues of its own, so tests never see each other's messages. Every launcher call and SDK client is made in [`test/helpers/aws.ts`](https://github.com/JacobLey/leyman/blob/main/demos/sqs-job-queue/test/helpers/aws.ts), from the emulator's values alone, so a developer's AWS settings can't change a test. Tests drive the worker one `poll()` at a time with a `retryDelayMs` of 0 by default, so a retried job is visible again at once rather than after a delay. The heartbeat's interval is the only timer faked.
