import type { Client, Pool } from 'pg';
import type { IdempotencyNotifier, IdempotencyStore } from 'idempotency-keys';
import type { DynamoDbContext } from '#test/helpers/dynamodb.js';
import type { ValkeyContext } from '#test/helpers/valkey.js';
import { createHash } from 'node:crypto';
import { expect } from '@leyman/expect';
import { SPEC_VERSION } from 'idempotency-keys';
import { DynamoDbStore } from 'idempotency-keys/dynamodb';
import { PostgresNotifier, PostgresStore } from 'idempotency-keys/postgres';
import { ValkeyNotifier, ValkeyStore } from 'idempotency-keys/valkey';
import { suite, test } from 'mocha-chain';
import { advanceDynamoDb, advancePostgres, advanceValkey } from '#test/helpers/advance.js';
import { withDatabase } from '#test/helpers/database.js';
import { dynamoDb, withDynamoDb } from '#test/helpers/dynamodb.js';
import { createKeys } from '#test/helpers/keys.js';
import { MemoryStore } from '#test/helpers/memory-store.js';
import { runScenario } from '#test/helpers/scenario.js';
import { bufferConnection, closeValkey, valkeyContext } from '#test/helpers/valkey.js';
import { vectors } from '#test/helpers/vectors.js';

type Context = DynamoDbContext & ValkeyContext & { readonly pool: Pool; readonly listener: Client };

/**
 * A store, and how a test makes its records older by some milliseconds.
 */
interface ClockedStore {
    readonly store: IdempotencyStore;
    readonly advance: (ms: number) => Promise<void>;
}

type Notifier = IdempotencyNotifier & { readonly close: () => Promise<void> };

/**
 * The DynamoDB store, whose table every test shares, on identities of this test's own, as the vectors' scenarios reuse
 * keys.
 *
 * @param context - Client and table, and a prefix unique to the test
 * @returns A store that can make its own rows older
 */
const dynamoDbStore = ({ dynamodb, table, prefix }: Context): ClockedStore => {
    const store = new DynamoDbStore({ connection: dynamodb, table });
    const claimed = new Set<string>();
    const own = (identity: string) =>
        createHash('sha256').update(prefix).update(identity).digest('hex');
    return {
        store: {
            claim: async params => {
                const identity = own(params.identity);
                claimed.add(identity);
                return store.claim({ ...params, identity });
            },
            complete: async (identity, token, response) =>
                store.complete(own(identity), token, response),
            release: async (identity, token) => store.release(own(identity), token),
            renew: async params => store.renew({ ...params, identity: own(params.identity) }),
        },
        advance: async ms => {
            await Promise.all(
                [...claimed].map(async identity =>
                    advanceDynamoDb({ dynamodb, table }, identity, ms)
                )
            );
        },
    };
};

const stores: readonly (readonly [string, (context: Context) => ClockedStore])[] = [
    [
        'Memory (the example store)',
        () => {
            let advancedMs = 0;
            return {
                store: new MemoryStore(() => Date.now() + advancedMs),
                advance: async ms => {
                    advancedMs += ms;
                },
            };
        },
    ],
    [
        'Postgres',
        ({ pool }) => ({
            store: new PostgresStore({ client: pool }),
            advance: async ms => advancePostgres(pool, ms),
        }),
    ],
    ['DynamoDB', dynamoDbStore],
    [
        'Valkey',
        ({ valkey, prefix }) => ({
            store: new ValkeyStore({ connection: bufferConnection(valkey), prefix }),
            advance: async ms => advanceValkey({ valkey, prefix }, ms),
        }),
    ],
];

const notifiers: readonly (readonly [
    string,
    (context: Context) => Promise<Notifier | undefined>,
])[] = [
    ['none', async () => {}],
    [
        'Postgres LISTEN/NOTIFY',
        async ({ pool, listener, channel }) =>
            PostgresNotifier.listen({ publisher: pool, listener, channel }),
    ],
    [
        'Valkey pub/sub',
        async ({ valkey, subscriber, channel }) =>
            ValkeyNotifier.listen({ publisher: valkey, subscriber, channel }),
    ],
];

suite('Test vectors', () => {
    // One for every store's suite below: they read it with `dynamoDb`
    withDynamoDb();

    test('Implements their spec version', () => {
        expect(SPEC_VERSION).to.equal(vectors.specVersion);
    });

    for (const [storeName, createStore] of stores) {
        suite(`${storeName} store`, () => {
            const withContext = withDatabase().beforeEach(valkeyContext).beforeEach(dynamoDb);
            withContext.afterEach(closeValkey);

            withContext.test(
                'Claims a record again with the token that holds it, and with no other',
                async context => {
                    const { store } = createStore(context);
                    const claim = async (token: string, fingerprint = 'f'.repeat(64)) =>
                        store.claim({
                            fingerprint,
                            identity: 'a'.repeat(64),
                            token: token.repeat(32),
                            leaseMs: 60_000,
                            ttlMs: 86_400_000,
                        });
                    const running = { state: 'running', fingerprint: 'f'.repeat(64) };

                    expect(await claim('1')).to.deep.equal({ state: 'claimed' });
                    // The same claim, sent again by a client that lost its answer
                    expect(await claim('1')).to.deep.equal({ state: 'claimed' });
                    // Another request, and one with the key on something else
                    expect(await claim('2')).to.deep.equal(running);
                    expect(await claim('3', 'e'.repeat(64))).to.deep.equal(running);

                    const stored = { status: 200, headers: [], body: new Uint8Array() };
                    expect(await store.complete('a'.repeat(64), '1'.repeat(32), stored)).to.equal(
                        true
                    );
                    // It arrives once the request answered: the response stays
                    expect(await claim('1')).to.have.property('state', 'completed');
                }
            );

            withContext.test(
                'Answers running to a claim sent again after another request took over',
                async context => {
                    const { store, advance } = createStore(context);
                    const claim = async (token: string) =>
                        store.claim({
                            identity: 'a'.repeat(64),
                            fingerprint: 'f'.repeat(64),
                            token: token.repeat(32),
                            leaseMs: 60_000,
                            ttlMs: 86_400_000,
                        });
                    await claim('1');
                    await advance(60_000);
                    expect(await claim('2')).to.deep.equal({ state: 'claimed' });

                    expect(await claim('1')).to.deep.equal({
                        state: 'running',
                        fingerprint: 'f'.repeat(64),
                    });
                }
            );

            for (const [notifierName, createNotifier] of notifiers) {
                // A suite of its own, so the notifier closes before the connections it uses
                suite(`${notifierName} notifier`, () => {
                    const withSetup = withContext.beforeEach(async context => ({
                        ...createStore(context),
                        notifier: await createNotifier(context),
                    }));
                    withSetup.afterEach(async ({ notifier }) => {
                        await notifier?.close();
                    });

                    for (const scenario of vectors.scenarios) {
                        withSetup.test(
                            scenario.description,
                            async ({ store, advance, notifier }) => {
                                const keys = createKeys({
                                    ...vectors.defaults,
                                    ...scenario.options,
                                    store,
                                    ...(notifier && { notifier }),
                                });
                                await runScenario(scenario, keys, advance);
                            }
                        );
                    }
                });
            }
        });
    }
});
