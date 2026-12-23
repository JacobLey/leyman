import type { AwsEmulator } from 'aws-emulator-launch';
import { randomUUID } from 'node:crypto';
import { DynamoDB, waitUntilTableExists } from '@aws-sdk/client-dynamodb';
import { awsClientConfig, AwsEmulatorNotRunError, launchAwsEmulator } from 'aws-emulator-launch';
import { createTableInput } from 'idempotency-keys/dynamodb';
import { before } from 'mocha-chain';

/**
 * How the SDK's waiter polls a new table, in seconds: often, as the emulator makes one active in about 3 s (the
 * waiter's own minimum delay is 20 s), and only so long, so a table that never becomes active fails the run.
 */
const tableWaiter = { minDelay: 0.1, maxDelay: 0.5, maxWaitTime: 30 };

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
                'The DynamoDB tests need aws-emulator on PATH. The devcontainer and the Dagger test container install it: rebuild the devcontainer',
                { cause: error }
            );
        }
        throw error;
    }
};

/**
 * Creates a table, and waits until it is active. Time to Live stays off, as the store never relies on it.
 *
 * @param dynamodb - The client
 * @param table - What to call it
 */
export const createTable = async (dynamodb: DynamoDB, table: string): Promise<void> => {
    await dynamodb.createTable(createTableInput(table));
    await waitUntilTableExists({ client: dynamodb, ...tableWaiter }, { TableName: table });
};

export interface DynamoDbContext {
    readonly dynamodb: DynamoDB;
    readonly table: string;
}

const shared: { context?: DynamoDbContext } = {};

/**
 * An emulator and a table for the suite it's called in, which its tests share, each on identities of its own. The
 * emulator keeps everything in memory, so it starts empty.
 *
 * @returns Fixture, with `dynamodb`, the client, and `table`
 */
// eslint-disable-next-line @typescript-eslint/explicit-module-boundary-types -- mocha-chain's fixture type is inferred
export const withDynamoDb = () => {
    const withEmulator = before(async () => ({ emulator: await startEmulator() }));
    // Authentication stays on, as on AWS: requests are signed with this emulator's keys
    const withClient = withEmulator.before(({ emulator }) => ({
        dynamodb: new DynamoDB(awsClientConfig(emulator)),
    }));
    withClient.after(({ dynamodb }) => {
        dynamodb.destroy();
    });
    withEmulator.after(async ({ emulator }) => {
        await emulator.stop();
    });
    return withClient.before(async ({ dynamodb }) => {
        const table = `idempotency_keys_${randomUUID()}`;
        // The emulator takes about 3 s to make a table active, so a suite whose nested suites need one calls this once
        await createTable(dynamodb, table);
        shared.context = { dynamodb, table };
        return { table };
    });
};

/**
 * The same as {@link withDynamoDb}'s context, for a hook chained from another fixture, in a suite that called it.
 *
 * @returns The client and table
 */
export const dynamoDb = (): DynamoDbContext => shared.context!;
