import type { ValkeyConnection } from 'idempotency-keys/valkey';
import { randomBytes } from 'node:crypto';
import { expect } from '@leyman/expect';
import { IdempotencyKeysReplyError, ValkeyStore } from 'idempotency-keys/valkey';
import { beforeEach, suite, test } from 'mocha-chain';
import { claimScript, completeScript, releaseScript, renewScript } from '#internal/lib/scripts.js';
import { closeValkey, valkeyContext } from '#test/helpers/valkey.js';
import { vectors } from '#test/helpers/vectors.js';

const encoder = new TextEncoder();
const fingerprint = 'f'.repeat(64);
const response = {
    status: 200,
    headers: [['content-type', 'application/octet-stream']],
    body: Uint8Array.from([0, 255, 128, 10]),
} as const;

suite('ValkeyStore', () => {
    test('Sends the scripts of the test vectors, byte for byte', () => {
        expect({
            claim: claimScript,
            complete: completeScript,
            release: releaseScript,
            renew: renewScript,
        }).to.deep.equal(vectors.valkeyScripts);
    });

    const withContext = beforeEach(valkeyContext).beforeEach(() => ({
        identity: randomBytes(32).toString('hex'),
    }));
    withContext.afterEach(closeValkey);

    const withStore = withContext.beforeEach(({ valkey, prefix }) => {
        const connection: ValkeyConnection = {
            eval: async (...args) => valkey.callBuffer('EVAL', ...args),
        };
        return { store: new ValkeyStore({ connection, prefix }) };
    });

    withStore.test(
        'Writes a running hash, then a completed one, as the spec describes',
        async ({ valkey, prefix, store, identity }) => {
            const key = `${prefix}:${identity}`;
            const [[, now]] = (await valkey.multi().time().exec()) as [[null, [string, string]]];
            await store.claim({
                identity,
                fingerprint,
                token: '1'.repeat(32),
                leaseMs: 60_000,
                ttlMs: 86_400_000,
            });
            const running = await valkey.hgetall(key);
            expect(running).to.have.keys(['fingerprint', 'token', 'lease']);
            expect(running).to.include({ fingerprint, token: '1'.repeat(32) });
            expect(Number(running.lease) - Number(now[0]) * 1000).to.be.within(59_000, 61_000);
            expect(await valkey.pttl(key)).to.be.within(86_000_000, 86_400_000);

            await store.complete(identity, '1'.repeat(32), {
                ...response,
                body: encoder.encode('ok'),
            });
            expect(await valkey.hgetall(key)).to.deep.equal({
                fingerprint,
                status: '200',
                headers: JSON.stringify(response.headers),
                body: 'ok',
            });
        }
    );

    withStore.test(
        'Renews the lease and the expiry, as the spec describes',
        async ({ valkey, prefix, store, identity }) => {
            const key = `${prefix}:${identity}`;
            const token = '1'.repeat(32);
            await store.claim({ identity, fingerprint, token, leaseMs: 1000, ttlMs: 2000 });
            const [[, now]] = (await valkey.multi().time().exec()) as [[null, [string, string]]];
            expect(
                await store.renew({ identity, token, leaseMs: 60_000, ttlMs: 86_400_000 })
            ).to.equal(true);
            const renewed = await valkey.hgetall(key);
            expect(renewed).to.include({ fingerprint, token });
            expect(Number(renewed.lease) - Number(now[0]) * 1000).to.be.within(59_000, 61_000);
            expect(await valkey.pttl(key)).to.be.within(86_000_000, 86_400_000);
            expect(
                await store.renew({ identity, token: '2'.repeat(32), leaseMs: 1, ttlMs: 2 })
            ).to.equal(false);
        }
    );

    withStore.test(
        'Replays a binary body byte for byte through callBuffer',
        async ({ store, identity }) => {
            await store.claim({
                identity,
                fingerprint,
                token: '1'.repeat(32),
                leaseMs: 60_000,
                ttlMs: 86_400_000,
            });
            await store.complete(identity, '1'.repeat(32), response);
            const result = await store.claim({
                identity,
                fingerprint,
                token: '2'.repeat(32),
                leaseMs: 1,
                ttlMs: 2,
            });
            expect(result).to.include({ state: 'completed', fingerprint });
            expect(result)
                .to.have.nested.property('response.body')
                .that.deep.equals(Buffer.from(response.body));
        }
    );

    withContext.test(
        'Rejects an ioredis client itself, whose eval replies with text, as a type error',
        ({ valkey, prefix }) => {
            // @ts-expect-error -- Ioredis's own eval decodes every reply as UTF-8, so it must be wrapped
            expect(new ValkeyStore({ connection: valkey, prefix })).to.be.an.instanceOf(
                ValkeyStore
            );
        }
    );

    withContext.test(
        'Rejects a client that replies with text on its first claim, before any response is stored',
        async ({ valkey, prefix, identity }) => {
            const store = new ValkeyStore({
                // Ioredis's own eval decodes every reply as UTF-8
                connection: { eval: async (...args) => valkey.eval(...args) },
                prefix,
            });
            await expect(
                store.claim({
                    identity,
                    fingerprint,
                    token: '1'.repeat(32),
                    leaseMs: 60_000,
                    ttlMs: 86_400_000,
                })
            ).to.be.rejectedWith(IdempotencyKeysReplyError);
        }
    );

    withContext.test(
        'Prefixes keys with idempotency_keys by default',
        async ({ valkey, identity }) => {
            const store = new ValkeyStore({
                connection: { eval: async (...args) => valkey.callBuffer('EVAL', ...args) },
            });
            // Shared with other tests' default prefix, so it expires soon rather than being deleted after
            await store.claim({
                identity,
                fingerprint,
                token: '1'.repeat(32),
                leaseMs: 1000,
                ttlMs: 2000,
            });
            expect(await valkey.hget(`idempotency_keys:${identity}`, 'token')).to.equal(
                '1'.repeat(32)
            );
        }
    );
});
