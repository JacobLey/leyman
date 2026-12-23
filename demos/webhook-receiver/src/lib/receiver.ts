/* eslint-disable @typescript-eslint/naming-convention -- SQS names its request fields in PascalCase */
import type { IdempotencyKeys } from 'idempotency-keys';
import type { WebhookRefusal } from '#internal/lib/signature.js';
import { computeFingerprint } from 'idempotency-keys';
import { parseWebhookSecret, verifyWebhook, WebhookSecretError } from '#internal/lib/signature.js';

/**
 * What the receiver sends to `SendMessage`: the fields it sets.
 */
export interface SqsSendMessageInput {
    QueueUrl: string;
    MessageBody: string;
    MessageAttributes: Record<string, { DataType: 'String'; StringValue: string }>;
}

/**
 * The part of an SQS client the receiver uses. The SDK's `SQS` fits as is.
 */
export interface SqsConnection {
    sendMessage: (input: SqsSendMessageInput) => Promise<unknown>;
}

export interface WebhookReceiverParams {
    /**
     * Who sends to this endpoint, such as `billing-provider`: the scope of its event ids, so two senders' ids never
     * collide.
     */
    readonly source: string;
    /**
     * Each secret (`whsec_...`) to accept: the old and the new one while rotating. At least one.
     */
    readonly secrets: readonly string[];
    /**
     * Where event ids are kept. Keep them about 7 days (`ttlMs`): senders retry for about 3.
     */
    readonly idempotencyKeys: IdempotencyKeys;
    /**
     * Client to send events with. The receiver never closes it.
     */
    readonly sqs: SqsConnection;
    /**
     * The queue that workers read events from. One set to take less than SQS's most (`MaximumMessageSize`) refuses a
     * larger event every time, which is answered `503`.
     */
    readonly queueUrl: string;
    /**
     * Called with a failure its delivery's answer doesn't tell the sender of, and the event's id: SQS failing, answered
     * `503`, or the store failing to record an answer that was sent anyway. Required, so neither is ever silent.
     */
    readonly onError: (error: unknown, webhookId: string) => void;
}

export interface WebhookReceiverOptions {
    /**
     * The current time, in milliseconds since the epoch.
     *
     * @default Date.now
     */
    readonly now?: () => number;
    /**
     * How far a delivery's timestamp may be from `now`, either way.
     *
     * @default 300_000
     */
    readonly toleranceMs?: number;
}

const accepted = 202;
const badRequest = 400;
const unauthorized = 401;
const conflict = 409;
const mismatch = 422;
const unavailable = 503;

const refusalStatus: Readonly<Record<WebhookRefusal, number>> = {
    'missing-header': badRequest,
    malformed: badRequest,
    signature: unauthorized,
    stale: unauthorized,
    future: unauthorized,
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

// Over the body and its attributes' names, types and values
// https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/quotas-messages.html
const maxMessageBytes = 1_048_576;

/**
 * Whether a message is one SQS takes by its size: not empty, and at most 1 MiB. SQS refuses others with the error it
 * has for any wrong parameter, a misconfigured queue's included, so they're told apart before sending.
 *
 * @param message - What would be sent
 * @returns `false` for a body that no retry could send
 */
const isSendableSize = ({
    MessageBody: body,
    MessageAttributes: attributes,
}: SqsSendMessageInput): boolean => {
    const parts = Object.entries(attributes).flatMap(
        ([name, { DataType: type, StringValue: value }]) => [name, type, value]
    );
    return body !== '' && encoder.encode([body, ...parts].join('')).length <= maxMessageBytes;
};

/**
 * Whether SQS refused the body itself, which it does the same way on every retry: it allows only some Unicode
 * characters ([SendMessage](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/APIReference/API_SendMessage.html)).
 *
 * @param error - What `sendMessage` rejected with
 * @returns `true` for the SDK's `InvalidMessageContents`
 */
const isRefusedBody = (error: unknown): boolean =>
    Error.isError(error) && error.name === 'InvalidMessageContents';

/**
 * The fixed operation every event is claimed under, within its sender's scope.
 */
const operation = 'webhook';

/**
 * Creates a fetch handler receiving Standard Webhooks deliveries: it checks the signature and timestamp, claims the
 * event id so a duplicate delivery sends nothing, sends the body to SQS, and answers `202`.
 *
 * - `400`/`401`: missing headers, or a bad signature or timestamp. Nothing is claimed.
 * - `202`: sent now, or a duplicate of an event already sent (replayed, not sent again).
 * - `409`: the same event is being handled right now; the sender's retry replays.
 * - `422`: the same id with another body, or a body SQS can't carry (empty, over 1 MiB, or `InvalidMessageContents`):
 *   sender bugs. Stored for a body SQS can't carry, so the sender's retries replay it without calling SQS again.
 * - `503`: SQS failed otherwise. The id is released, so the sender's retry sends it.
 *
 * It rejects when the store fails to claim the id, with nothing sent. A store that fails later changes no answer: the
 * event is on the queue, or isn't, whatever could be recorded, and `onError` gets the failure.
 *
 * @param params - Sender, secrets, idempotency keys, SQS client, queue, and where failures go
 * @param options - Clock and tolerance
 * @returns The handler
 * @throws {WebhookSecretError} For a malformed secret, or none
 */
export const createWebhookReceiver = (
    { source, secrets, idempotencyKeys, sqs, queueUrl, onError }: WebhookReceiverParams,
    { now = Date.now, ...verifyOptions }: WebhookReceiverOptions = {}
): ((request: Request) => Promise<Response>) => {
    // Fails at start-up, rather than on the first delivery
    if (secrets.length === 0) {
        throw new WebhookSecretError('Without a secret, every delivery would be refused');
    }
    for (const secret of secrets) {
        parseWebhookSecret(secret);
    }

    return async request => {
        // Read once, as bytes: the signature covers the body exactly as sent
        const body = new Uint8Array(await request.arrayBuffer());
        const verified = await verifyWebhook(
            { headers: request.headers, body, secrets },
            { ...verifyOptions, now: now() }
        );
        if (!verified.valid) {
            return new Response(verified.reason, { status: refusalStatus[verified.reason] });
        }

        // Over the body only: a retry has a new timestamp and signature, but the same id and body
        const fingerprint = await computeFingerprint({
            method: 'POST',
            target: '/',
            headers: [],
            named: [],
            body,
        });
        // Claimed after verifying, so an unsigned request can't take an id, and before sending, so a concurrent
        // duplicate sends nothing
        const begun = await idempotencyKeys.begin({
            scope: source,
            key: verified.id,
            fingerprint,
            operation,
        });
        if (begun.outcome === 'replay') {
            return new Response(null, { status: begun.response.status });
        }
        if (begun.outcome !== 'run') {
            return new Response(null, {
                status: begun.outcome === 'conflict' ? conflict : mismatch,
            });
        }

        const { attempt } = begun;

        // Whatever the store does, the answer says what became of the event
        const settle = async (
            status: number,
            record: () => Promise<unknown>
        ): Promise<Response> => {
            try {
                await record();
            } catch (error) {
                onError(error, verified.id);
            }
            return new Response(null, { status });
        };
        const answer = async (status: number): Promise<Response> =>
            settle(status, async () =>
                attempt.respond({ status, headers: [], body: new Uint8Array() })
            );

        const message: SqsSendMessageInput = {
            QueueUrl: queueUrl,
            MessageBody: decoder.decode(body),
            // A crash after sending but before the response is stored sends again on the retry: workers dedupe on these
            MessageAttributes: {
                'webhook-id': { DataType: 'String', StringValue: verified.id },
                'webhook-source': { DataType: 'String', StringValue: source },
            },
        };
        // Every retry carries the same body, so the answer is stored: the retries replay it rather than fail again
        if (!isSendableSize(message)) {
            return answer(mismatch);
        }
        try {
            await sqs.sendMessage(message);
        } catch (error) {
            if (isRefusedBody(error)) {
                return answer(mismatch);
            }
            onError(error, verified.id);
            // A stored answer would drop the sender's retry, and the event with it
            return settle(unavailable, async () => attempt.release());
        }
        return answer(accepted);
    };
};
