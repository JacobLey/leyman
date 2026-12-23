import type { AwsEmulator } from 'aws-emulator-launch';
import type { IdempotencyKeysOptions } from 'idempotency-keys';
import { randomUUID } from 'node:crypto';
import { DynamoDB, waitUntilTableExists } from '@aws-sdk/client-dynamodb';
import { SQS } from '@aws-sdk/client-sqs';
import { awsClientConfig, AwsEmulatorNotRunError, launchAwsEmulator } from 'aws-emulator-launch';
import { IdempotencyKeys } from 'idempotency-keys';
import { createTableInput, DynamoDbStore } from 'idempotency-keys/dynamodb';
import { before } from 'mocha-chain';

// Every call to aws-emulator-launch and every SDK client is built here, so a change to either touches one file

/**
 * Starts AWS Emulator on a free port, which the devcontainer and Dagger's test container install.
 *
 * @returns The running emulator
 * @rejects {Error} When it can't start, saying to rebuild the devcontainer when it isn't installed
 */
const startEmulator = async (): Promise<AwsEmulator> => {
    try {
        return await launchAwsEmulator();
    } catch (error) {
        if (error instanceof AwsEmulatorNotRunError) {
            throw new Error(
                'The tests need aws-emulator on PATH. The devcontainer and the Dagger test container install it: rebuild the devcontainer',
                { cause: error }
            );
        }
        throw error;
    }
};

/**
 * How the SDK's waiter polls a new table, in seconds: often, as the emulator makes one active in about 3 s (the
 * waiter's own minimum delay is 20 s), and only so long, so a table that never becomes active fails the run.
 */
const tableWaiter = { minDelay: 0.1, maxDelay: 0.5, maxWaitTime: 30 };

interface AwsContext {
    readonly sqs: SQS;
    readonly dynamodb: DynamoDB;
    readonly table: string;
}

const shared: { context?: AwsContext } = {};

/**
 * Runs an emulator with a table for the suite it's called in. It keeps everything in memory, so it starts empty; the
 * suite's tests share the table, each on event ids of its own, and create queues of their own.
 */
export const useAws = (): void => {
    const withEmulator = before(async () => ({ emulator: await startEmulator() }));
    // Nothing from the environment or `~/.aws`: requests signed with its own keys, HTTPS trusting only its CA
    const withClients = withEmulator.before(({ emulator }) => ({
        sqs: new SQS(awsClientConfig(emulator)),
        dynamodb: new DynamoDB(awsClientConfig(emulator)),
    }));
    withClients.after(({ sqs, dynamodb }) => {
        sqs.destroy();
        dynamodb.destroy();
    });
    withEmulator.after(async ({ emulator }) => {
        await emulator.stop();
    });
    withClients.before(async ({ sqs, dynamodb }) => {
        const table = `webhook_receiver_${randomUUID()}`;
        await dynamodb.createTable(createTableInput(table));
        // The emulator takes about 3 s to make a table active
        await waitUntilTableExists({ client: dynamodb, ...tableWaiter }, { TableName: table });
        shared.context = { sqs, dynamodb, table };
    });
};

/**
 * The SQS client, in a suite that called {@link useAws}.
 *
 * @returns The client
 */
export const sqs = (): SQS => shared.context!.sqs;

/**
 * Creates a queue with a unique name.
 *
 * @returns Its URL
 */
export const createQueue = async (): Promise<string> => {
    const { QueueUrl: queueUrl } = await sqs().createQueue({
        QueueName: `webhook-receiver-${randomUUID()}`,
    });
    return queueUrl!;
};

/**
 * Idempotency keys on the suite's DynamoDB table.
 *
 * @param options - Durations, as the receiver's README sets them unless given
 * @returns The idempotency keys
 */
export const dynamoDbKeys = (
    options: Partial<Omit<IdempotencyKeysOptions, 'store'>> = {}
): IdempotencyKeys => {
    const { dynamodb, table } = shared.context!;
    return new IdempotencyKeys({
        store: new DynamoDbStore({ connection: dynamodb, table }),
        ttlMs: 7 * 24 * 60 * 60 * 1000,
        leaseMs: 10_000,
        // A failure no test expects fails the run
        onError: error => {
            queueMicrotask(() => {
                throw error;
            });
        },
        ...options,
    });
};
