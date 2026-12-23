import type { SQS } from '@aws-sdk/client-sqs';
import type { SqsConnection } from '@leyman/demo-webhook-receiver';
import type { IdempotencyKeys } from 'idempotency-keys';
import { randomUUID } from 'node:crypto';
import { expectTypeOf } from 'expect-type';
import {
    createWebhookReceiver,
    signWebhook,
    WebhookSecretError,
} from '@leyman/demo-webhook-receiver';
import { expect } from '@leyman/expect';
import { beforeEach, suite, test } from 'mocha-chain';
import { createQueue, dynamoDbKeys, sqs, useAws } from '#test/helpers/aws.js';

const key = new Uint8Array(32);
key.fill(1);
const secret = `whsec_${key.toBase64()}`;
const now = 1_800_000_000_000;
const timestamp = now / 1000;
const encoder = new TextEncoder();

interface Delivery {
    readonly id: string;
    readonly body?: string;
    readonly timestamp?: number;
    readonly signature?: string;
}

/**
 * A delivery as a sender makes it.
 *
 * @param delivery - Id, and the body, timestamp and signature unless the defaults
 * @returns The request
 */
const deliver = async ({
    id,
    body = '{"type":"invoice.paid"}',
    timestamp: sentAt = timestamp,
    signature,
}: Delivery): Promise<Request> =>
    new Request('https://receiver.test/webhooks', {
        method: 'POST',
        headers: {
            'webhook-id': id,
            'webhook-timestamp': String(sentAt),
            'webhook-signature':
                signature ??
                (await signWebhook({
                    id,
                    timestamp: sentAt,
                    body: encoder.encode(body),
                    secrets: [secret],
                })),
        },
        body,
    });

/**
 * Receives every message in a queue, hiding each for the rest of the test.
 *
 * @param queueUrl - The queue to read
 * @returns Each message's body and attributes
 */
const received = async (queueUrl: string) => {
    const { Messages: messages = [] } = await sqs().receiveMessage({
        QueueUrl: queueUrl,
        MaxNumberOfMessages: 10,
        MessageAttributeNames: ['All'],
        VisibilityTimeout: 60,
    });
    return messages.map(({ Body: body, MessageAttributes: attributes = {} }) => ({
        body,
        id: attributes['webhook-id']?.StringValue,
        source: attributes['webhook-source']?.StringValue,
    }));
};

/**
 * Fails the run on an error no test expects.
 *
 * @param error - What the receiver reported
 */
const unexpected = (error: unknown): void => {
    queueMicrotask(() => {
        throw error;
    });
};

const receiver = (
    queueUrl: string,
    {
        sqsConnection = sqs(),
        idempotencyKeys = dynamoDbKeys(),
        onError = unexpected,
    }: {
        sqsConnection?: SqsConnection;
        idempotencyKeys?: IdempotencyKeys;
        onError?: (error: unknown, webhookId: string) => void;
    } = {}
) =>
    createWebhookReceiver(
        {
            source: 'billing',
            secrets: [secret],
            sqs: sqsConnection,
            idempotencyKeys,
            queueUrl,
            onError,
        },
        { now: () => now }
    );

/**
 * Counts the messages sent.
 *
 * @returns The connection, and how many it was asked to send
 */
const countSends = (): { connection: SqsConnection; sends: () => number } => {
    let sends = 0;
    return {
        connection: {
            sendMessage: async input => {
                sends++;
                return sqs().sendMessage(input);
            },
        },
        sends: () => sends,
    };
};

/**
 * Idempotency keys whose claims are real, and whose other writes fail as if the store went down after claiming.
 *
 * @param error - What it fails with
 * @returns The idempotency keys
 */
const failingAfterClaim = (error: Error): IdempotencyKeys => {
    const keys = dynamoDbKeys();
    const fail = async (): Promise<never> => {
        throw error;
    };
    return {
        begin: async params => {
            const begun = await keys.begin(params);
            return begun.outcome === 'run'
                ? { ...begun, attempt: { ...begun.attempt, respond: fail, release: fail } }
                : begun;
        },
    } satisfies Pick<IdempotencyKeys, 'begin'> as unknown as IdempotencyKeys;
};

suite('createWebhookReceiver', () => {
    useAws();

    test('The SDK client fits the connection as is', () => {
        expectTypeOf<SQS>().toExtend<SqsConnection>();
    });

    for (const [name, secrets] of [
        ['a malformed secret', ['secret']],
        ['no secret', []],
    ] as const) {
        test(`Throws for ${name}`, () => {
            expect(() =>
                createWebhookReceiver({
                    source: 'billing',
                    idempotencyKeys: dynamoDbKeys(),
                    sqs: sqs(),
                    queueUrl: 'unused',
                    onError: unexpected,
                    secrets,
                })
            ).to.throw(WebhookSecretError);
        });
    }

    suite('Each test on a queue of its own', () => {
        const withQueue = beforeEach(async () => ({
            queueUrl: await createQueue(),
            id: `msg_${randomUUID()}`,
        }));

        withQueue.test('Sends a delivery to SQS and answers 202', async ({ queueUrl, id }) => {
            const response = await receiver(queueUrl)(await deliver({ id }));
            expect(response.status).to.equal(202);
            expect(await received(queueUrl)).to.deep.equal([
                { body: '{"type":"invoice.paid"}', source: 'billing', id },
            ]);
        });

        withQueue.test(
            'Checks the timestamp against the current time by default',
            async ({ queueUrl, id }) => {
                const handle = createWebhookReceiver({
                    source: 'billing',
                    secrets: [secret],
                    idempotencyKeys: dynamoDbKeys(),
                    sqs: sqs(),
                    onError: unexpected,
                    queueUrl,
                });
                const response = await handle(
                    await deliver({ id, timestamp: Math.floor(Date.now() / 1000) })
                );
                expect(response.status).to.equal(202);
            }
        );

        withQueue.test('Answers 400 to a delivery without headers', async ({ queueUrl }) => {
            const response = await receiver(queueUrl)(
                new Request('https://receiver.test/webhooks', { method: 'POST', body: '{}' })
            );
            expect(response.status).to.equal(400);
            expect(await received(queueUrl)).to.deep.equal([]);
        });

        withQueue.test('Answers 401 to a stale delivery', async ({ queueUrl, id }) => {
            const response = await receiver(queueUrl)(
                await deliver({ id, timestamp: timestamp - 301 })
            );
            expect(response.status).to.equal(401);
            expect(await received(queueUrl)).to.deep.equal([]);
        });

        withQueue.test(
            'Answers 401 to a bad signature, without claiming its id',
            async ({ queueUrl, id }) => {
                const handle = receiver(queueUrl);
                const forged = await handle(await deliver({ id, signature: 'v1,AAAA' }));
                expect(forged.status).to.equal(401);
                // A claimed id would replay instead of sending
                const genuine = await handle(await deliver({ id }));
                expect(genuine.status).to.equal(202);
                expect(await received(queueUrl)).to.have.length(1);
            }
        );

        withQueue.test(
            'Replays a retry of a sent event, without sending it again',
            async ({ queueUrl, id }) => {
                const handle = receiver(queueUrl);
                await handle(await deliver({ id }));
                // A retry carries a new timestamp and signature
                const retry = await handle(await deliver({ id, timestamp: timestamp + 60 }));
                expect(retry.status).to.equal(202);
                expect(await received(queueUrl)).to.have.length(1);
            }
        );

        withQueue.test('Answers 422 to the same id with another body', async ({ queueUrl, id }) => {
            const handle = receiver(queueUrl);
            await handle(await deliver({ id }));
            const response = await handle(await deliver({ id, body: '{"type":"other"}' }));
            expect(response.status).to.equal(422);
        });

        withQueue.test(
            'Answers 503 when SQS refuses, and sends the retry',
            async ({ queueUrl, id }) => {
                const idempotencyKeys = dynamoDbKeys();
                // A queue that doesn't exist: SendMessage fails with QueueDoesNotExist
                const reported: unknown[] = [];
                const failed = await receiver(`${queueUrl}-missing`, {
                    idempotencyKeys,
                    onError: (error, webhookId) => {
                        reported.push([(error as Error).name, webhookId]);
                    },
                })(await deliver({ id }));
                expect(failed.status).to.equal(503);
                expect(reported).to.deep.equal([['QueueDoesNotExist', id]]);
                const retry = await receiver(queueUrl, { idempotencyKeys })(await deliver({ id }));
                expect(retry.status).to.equal(202);
                expect(await received(queueUrl)).to.have.length(1);
            }
        );

        withQueue.test(
            'Answers 422 to a body SQS refuses, and replays it to the retry without sending',
            async ({ queueUrl, id }) => {
                // SQS allows only some Unicode characters in a body, and refuses others (here U+FFFF) as the
                // sender's fault: https://docs.aws.amazon.com/AWSSimpleQueueService/latest/APIReference/API_SendMessage.html
                const { connection, sends } = countSends();
                const handle = receiver(queueUrl, { sqsConnection: connection });
                const body = '{"type":"\u{FFFF}"}';

                const refused = await handle(await deliver({ id, body }));
                const retry = await handle(await deliver({ id, body, timestamp: timestamp + 60 }));

                expect([refused.status, retry.status]).to.deep.equal([422, 422]);
                expect(sends()).to.equal(1);
                expect(await received(queueUrl)).to.deep.equal([]);
            }
        );

        for (const [name, body] of [
            ['an empty body', ''],
            ['a body over 1 MiB', 'x'.repeat(1024 * 1024)],
        ] as const) {
            withQueue.test(
                `Answers 422 to ${name}, and to its retry, without sending`,
                async ({ queueUrl, id }) => {
                    const { connection, sends } = countSends();
                    const handle = receiver(queueUrl, { sqsConnection: connection });

                    const refused = await handle(await deliver({ id, body }));
                    const retry = await handle(
                        await deliver({ id, body, timestamp: timestamp + 60 })
                    );

                    expect([refused.status, retry.status]).to.deep.equal([422, 422]);
                    expect(sends()).to.equal(0);
                }
            );
        }

        withQueue.test('Sends the largest body SQS takes', async ({ queueUrl, id }) => {
            // The attributes count too: their names, types and values
            const attributes = `webhook-idString${id}webhook-sourceStringbilling`;
            const body = 'x'.repeat(1024 * 1024 - attributes.length);

            const response = await receiver(queueUrl)(await deliver({ id, body }));

            expect(response.status).to.equal(202);
        });

        withQueue.test(
            'Answers 202 and reports it when the store fails after sending',
            async ({ queueUrl, id }) => {
                const down = new Error('Store down');
                const reported: unknown[] = [];

                const response = await receiver(queueUrl, {
                    idempotencyKeys: failingAfterClaim(down),
                    onError: (...failure) => {
                        reported.push(failure);
                    },
                })(await deliver({ id }));

                // Anything but a 2xx, and the sender would send it again
                expect(response.status).to.equal(202);
                expect(reported).to.deep.equal([[down, id]]);
                expect(await received(queueUrl)).to.have.length(1);
            }
        );

        withQueue.test(
            'Answers 503 and reports both when SQS and then the store fail',
            async ({ queueUrl, id }) => {
                const down = new Error('Store down');
                const reported: unknown[] = [];

                const response = await receiver(`${queueUrl}-missing`, {
                    idempotencyKeys: failingAfterClaim(down),
                    onError: error => {
                        reported.push((error as Error).name === 'Error' ? error : 'sqs');
                    },
                })(await deliver({ id }));

                expect(response.status).to.equal(503);
                expect(reported).to.deep.equal(['sqs', down]);
            }
        );

        withQueue.test(
            'Answers 409 to a duplicate while the first is sending, then replays',
            async ({ queueUrl, id }) => {
                // Holds the first delivery inside SendMessage, so the duplicate arrives while it runs
                const sending = Promise.withResolvers<undefined>();
                const proceed = Promise.withResolvers<undefined>();
                const gated: SqsConnection = {
                    sendMessage: async input => {
                        sending.resolve(undefined);
                        await proceed.promise;
                        return sqs().sendMessage(input);
                    },
                };
                // No wait, so the duplicate answers at once instead of waiting for the first
                const handle = receiver(queueUrl, {
                    sqsConnection: gated,
                    idempotencyKeys: dynamoDbKeys({ waitMs: 0 }),
                });

                const first = handle(await deliver({ id }));
                await sending.promise;
                const duplicate = await handle(await deliver({ id }));
                proceed.resolve(undefined);

                expect(duplicate.status).to.equal(409);
                const firstResponse = await first;
                expect(firstResponse.status).to.equal(202);
                const retry = await handle(await deliver({ id }));
                expect(retry.status).to.equal(202);
                expect(await received(queueUrl)).to.have.length(1);
            }
        );
    });
});
