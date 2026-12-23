import type { IdempotencyNotifier } from 'idempotency-keys';
import { setTimeout } from 'node:timers/promises';
import { expect } from '@leyman/expect';
import {
    computeFingerprint,
    IdempotencyKeysError,
    IdempotencyKeysRenewUnsupportedError,
    IdempotencyKeysResponseError,
} from 'idempotency-keys';
import { ValkeyStore } from 'idempotency-keys/valkey';
import { beforeEach, suite } from 'mocha-chain';
import { advanceValkey } from '#test/helpers/advance.js';
import { createKeys } from '#test/helpers/keys.js';
import { attemptOf } from '#test/helpers/scenario.js';
import { bufferConnection, closeValkey, valkeyContext } from '#test/helpers/valkey.js';

const encoder = new TextEncoder();

const response = {
    status: 201,
    headers: [['Content-Type', 'text/plain']],
    body: encoder.encode('ok'),
} as const;

const request = { scope: 'user_1', operation: 'createNote', key: 'k1' };

/**
 * A notifier that loses every message, as one that is down would.
 */
const lossyNotifier: IdempotencyNotifier = {
    publish: async () => {},
    subscribe: () => () => {},
};

suite('IdempotencyKeys', () => {
    const withStore = beforeEach(valkeyContext).beforeEach(async ({ valkey, prefix }) => ({
        store: new ValkeyStore({ connection: bufferConnection(valkey), prefix }),
        fingerprint: await computeFingerprint({
            method: 'POST',
            target: '/notes',
            headers: [],
            named: [],
            body: '',
        }),
    }));
    withStore.afterEach(closeValkey);

    withStore.test(
        'Replays to a waiting request by polling, when notifications are lost',
        async ({ store, fingerprint }) => {
            const keys = createKeys({ store, notifier: lossyNotifier, waitMs: 5000 });
            const first = attemptOf(await keys.begin({ ...request, fingerprint }));
            const waiting = keys.begin({ ...request, fingerprint });
            // Long enough for the poll interval to have grown
            await setTimeout(400);
            await first.respond(response);
            expect(await waiting).to.have.property('outcome', 'replay');
        }
    );

    withStore.test('Stops waiting once its signal aborts', async ({ store, fingerprint }) => {
        // Aborted during a sleep that would otherwise go on
        const keys = createKeys({ store, waitMs: 3_600_000 });
        await keys.begin({ ...request, fingerprint });
        const reason = new Error('Caller is gone');
        const caller = new AbortController();
        const waiting = keys.begin({ ...request, fingerprint, signal: caller.signal });
        await setTimeout(20);
        caller.abort(reason);
        await expect(waiting).to.be.rejectedWith(reason);
    });

    withStore.test('Claims nothing under a signal that aborted', async ({ store, fingerprint }) => {
        const keys = createKeys({ store });
        const reason = new Error('Caller is gone');
        await expect(
            keys.begin({ ...request, fingerprint, signal: AbortSignal.abort(reason) })
        ).to.be.rejectedWith(reason);
        expect(await keys.begin({ ...request, fingerprint })).to.have.property('outcome', 'run');
    });

    withStore.test('Stores header names in lower case', async ({ store, fingerprint }) => {
        const keys = createKeys({ store });
        const first = attemptOf(await keys.begin({ ...request, fingerprint }));
        await first.respond(response);
        expect(await keys.begin({ ...request, fingerprint }))
            .to.have.nested.property('response.headers')
            .that.deep.equals([['content-type', 'text/plain']]);
    });

    withStore.test(
        'Stores no header a server recomputes for each response',
        async ({ store, fingerprint }) => {
            const keys = createKeys({ store });
            const first = attemptOf(await keys.begin({ ...request, fingerprint }));
            await first.respond({
                ...response,
                headers: [
                    ['Content-Length', '2'],
                    ['Transfer-Encoding', 'chunked'],
                    ['Connection', 'keep-alive'],
                    ['Keep-Alive', 'timeout=5'],
                    ['Idempotent-Replayed', 'true'],
                    ['ETag', '"1"'],
                ],
            });
            expect(await keys.begin({ ...request, fingerprint }))
                .to.have.nested.property('response.headers')
                .that.deep.equals([['etag', '"1"']]);
        }
    );

    for (const status of [1.5, 600]) {
        withStore.test(
            `Rejects a status of ${status}, keeping the key`,
            async ({ store, fingerprint }) => {
                const keys = createKeys({ store, waitMs: 0 });
                const first = attemptOf(await keys.begin({ ...request, fingerprint }));
                await expect(first.respond({ ...response, status })).to.be.rejectedWith(
                    IdempotencyKeysResponseError
                );
                expect(await keys.begin({ ...request, fingerprint })).to.have.property(
                    'outcome',
                    'conflict'
                );
            }
        );
    }

    withStore.test('Stores a status of 599, the highest', async ({ store, fingerprint }) => {
        const keys = createKeys({ store });
        const first = attemptOf(await keys.begin({ ...request, fingerprint }));
        expect(await first.respond({ ...response, status: 599 })).to.equal('stored');
    });

    withStore.test(
        'Says why a response a replay could not send is rejected',
        async ({ store, fingerprint }) => {
            const keys = createKeys({ store });
            const first = attemptOf(await keys.begin({ ...request, fingerprint }));
            await expect(first.respond({ ...response, status: 600 })).to.be.rejectedWith(
                "A response with status 600 can't be replayed: a status must be an integer from 200 to 599"
            );
            await expect(first.respond({ ...response, status: 204 })).to.be.rejectedWith(
                "A response with status 204 can't be replayed: a 204, 205 or 304 must have an empty body"
            );
        }
    );

    withStore.test('Releases nothing once stored', async ({ store, fingerprint }) => {
        const keys = createKeys({ store });
        const first = attemptOf(await keys.begin({ ...request, fingerprint }));
        await first.respond(response);
        expect(await first.release()).to.equal(false);
    });

    withStore.test(
        'Still stores the response when announcing it fails, and says why',
        async ({ store, fingerprint }) => {
            const failure = new Error('Notifier is down');
            const errors: unknown[][] = [];
            const keys = createKeys({
                store,
                notifier: {
                    ...lossyNotifier,
                    publish: async () => {
                        throw failure;
                    },
                },
                onError: (...args) => {
                    errors.push(args);
                },
            });
            const first = attemptOf(await keys.begin({ ...request, fingerprint }));
            expect(await first.respond(response)).to.equal('stored');
            expect(errors).to.deep.equal([[failure, first.identity]]);
        }
    );

    withStore.test(
        'Announces nothing it did not change',
        async ({ valkey, prefix, store, fingerprint }) => {
            let publishes = 0;
            const keys = createKeys({
                store,
                notifier: {
                    ...lossyNotifier,
                    publish: async () => {
                        publishes++;
                    },
                },
                waitMs: 0,
            });
            const crashed = attemptOf(await keys.begin({ ...request, fingerprint }));
            await advanceValkey({ valkey, prefix }, 60_000);
            attemptOf(await keys.begin({ ...request, fingerprint }));
            expect(await crashed.respond(response)).to.equal('lost');
            expect(publishes).to.equal(0);
        }
    );

    withStore.test('Reports no error without a notifier', async ({ store, fingerprint }) => {
        const errors: unknown[] = [];
        const keys = createKeys({
            store,
            onError: error => {
                errors.push(error);
            },
        });
        const first = attemptOf(await keys.begin({ ...request, fingerprint }));
        await first.respond(response);
        expect(errors).to.deep.equal([]);
    });

    withStore.test(
        'Releases though the announcement fails, and reports it',
        async ({ store, fingerprint }) => {
            const failure = new Error('Notifier is down');
            const errors: unknown[] = [];
            const keys = createKeys({
                store,
                notifier: {
                    ...lossyNotifier,
                    publish: async () => {
                        throw failure;
                    },
                },
                onError: (error, identity) => {
                    errors.push([error, identity]);
                },
            });
            const first = attemptOf(await keys.begin({ ...request, fingerprint }));
            expect(await first.release()).to.equal(true);
            expect(errors).to.deep.equal([[failure, first.identity]]);
        }
    );

    withStore.test('Releases by a policy of its own', async ({ store, fingerprint }) => {
        const keys = createKeys({
            store,
            respondPolicy: ({ status }) => (status >= 500 ? 'release' : 'complete'),
        });
        const first = attemptOf(await keys.begin({ ...request, fingerprint }));
        expect(await first.respond({ ...response, status: 503 })).to.equal('released');
        expect(await keys.begin({ ...request, fingerprint })).to.have.property('outcome', 'run');
    });

    withStore.test(
        'Answers lost when a released response comes after a takeover',
        async ({ valkey, prefix, store, fingerprint }) => {
            const keys = createKeys({ store, waitMs: 0 });
            const crashed = attemptOf(await keys.begin({ ...request, fingerprint }));
            await advanceValkey({ valkey, prefix }, 60_000);
            attemptOf(await keys.begin({ ...request, fingerprint }));
            expect(await crashed.respond({ ...response, status: 429 })).to.equal('lost');
        }
    );

    withStore.test(
        'Fails rather than run unprotected when the store fails, and stops listening',
        async ({ fingerprint }) => {
            const failure = new Error('Store is down');
            let subscriptions = 0;
            const keys = createKeys({
                notifier: {
                    publish: async () => {},
                    subscribe: () => {
                        subscriptions++;
                        return () => {
                            subscriptions--;
                        };
                    },
                },
                store: {
                    claim: async () => {
                        throw failure;
                    },
                    complete: async () => {
                        throw failure;
                    },
                    release: async () => {
                        throw failure;
                    },
                },
            });
            await expect(keys.begin({ ...request, fingerprint })).to.be.rejectedWith(failure);
            expect(subscriptions).to.equal(0);
        }
    );

    withStore.test(
        'Frees a key whose claim was written but failed, so the next request runs at once',
        async ({ store, fingerprint }) => {
            const failure = new Error('The connection dropped before the answer');
            let isFirst = true;
            const keys = createKeys({
                store: {
                    claim: async params => {
                        const result = await store.claim(params);
                        if (isFirst) {
                            isFirst = false;
                            throw failure;
                        }
                        return result;
                    },
                    complete: async (identity, token, stored) =>
                        store.complete(identity, token, stored),
                    release: async (identity, token) => store.release(identity, token),
                },
                waitMs: 0,
            });
            await expect(keys.begin({ ...request, fingerprint })).to.be.rejectedWith(failure);
            attemptOf(await keys.begin({ ...request, fingerprint }));
        }
    );

    withStore.test(
        'Leaves the key alone when a claim fails that never held it',
        async ({ store, fingerprint }) => {
            const holding = createKeys({ store });
            const running = attemptOf(await holding.begin({ ...request, fingerprint }));
            const failure = new Error('The connection dropped before the answer');
            const keys = createKeys({
                store: {
                    claim: async params => {
                        await store.claim(params);
                        throw failure;
                    },
                    complete: async (identity, token, stored) =>
                        store.complete(identity, token, stored),
                    release: async (identity, token) => store.release(identity, token),
                },
            });
            await expect(keys.begin({ ...request, fingerprint })).to.be.rejectedWith(failure);
            expect(await running.respond(response)).to.equal('stored');
        }
    );

    withStore.test(
        'Fails with the claim’s error when the store never answers the release',
        async ({ fingerprint }) => {
            const failure = new Error('Store is down');
            const keys = createKeys({
                store: {
                    claim: async () => {
                        throw failure;
                    },
                    complete: async () => false,
                    release: async () => new Promise(() => {}),
                },
            });
            await expect(keys.begin({ ...request, fingerprint })).to.be.rejectedWith(failure);
        }
    );

    withStore.test(
        'Runs one of many requests at once, each claim under a token of its own',
        async ({ store, fingerprint }) => {
            const tokens: string[] = [];
            const keys = createKeys({
                store: {
                    claim: async params => {
                        tokens.push(params.token);
                        return store.claim(params);
                    },
                    complete: async (identity, token, stored) =>
                        store.complete(identity, token, stored),
                    release: async (identity, token) => store.release(identity, token),
                },
                // Long enough that each request claims again, more than once
                waitMs: 300,
            });
            const results = await Promise.all(
                Array.from({ length: 20 }, async () => keys.begin({ ...request, fingerprint }))
            );
            const countOf = (expected: string) =>
                results.filter(({ outcome }) => outcome === expected).length;
            expect({ run: countOf('run'), conflict: countOf('conflict') }).to.deep.equal({
                run: 1,
                conflict: 19,
            });
            expect(tokens.length).to.be.greaterThan(20);
            expect([...new Set(tokens)]).to.deep.equal(tokens);
            for (const token of tokens) {
                expect(token).to.match(/^[0-9a-f]{32}$/v);
            }
        }
    );

    withStore.test(
        'Refuses to renew on a store without renew, leaving the attempt running',
        async ({ store, fingerprint }) => {
            const keys = createKeys({
                store: {
                    claim: async params => store.claim(params),
                    complete: async (identity, token, stored) =>
                        store.complete(identity, token, stored),
                    release: async (identity, token) => store.release(identity, token),
                },
            });
            const attempt = attemptOf(await keys.begin({ ...request, fingerprint }));
            await expect(attempt.renew())
                .to.be.rejectedWith(IdempotencyKeysRenewUnsupportedError)
                .and.eventually.be.an.instanceOf(IdempotencyKeysError)
                .with.property('name', 'IdempotencyKeysRenewUnsupportedError');
            expect(await attempt.respond(response)).to.equal('stored');
        }
    );

    withStore.test('Renews with its leaseMs and ttlMs', async ({ store, fingerprint }) => {
        const renewals: unknown[] = [];
        const keys = createKeys({
            store: {
                claim: async params => store.claim(params),
                complete: async (identity, token, stored) =>
                    store.complete(identity, token, stored),
                release: async (identity, token) => store.release(identity, token),
                renew: async params => {
                    renewals.push(params);
                    return store.renew(params);
                },
            },
            leaseMs: 5000,
            ttlMs: 10_000,
        });
        const attempt = attemptOf(await keys.begin({ ...request, fingerprint }));
        expect(await attempt.renew()).to.equal(true);
        expect(renewals).to.have.lengthOf(1);
        expect(renewals[0]).to.deep.include({
            identity: attempt.identity,
            leaseMs: 5000,
            ttlMs: 10_000,
        });
    });
});
