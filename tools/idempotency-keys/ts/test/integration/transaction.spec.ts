import type { Pool, PoolClient } from 'pg';
import pDefer from 'p-defer';
import { expect } from '@leyman/expect';
import { suite } from 'mocha-chain';
import { withDatabase } from '#test/helpers/database.js';
import { handleInTransaction } from '#test/helpers/transaction.js';

const scope = 'user_1';

const order = (): Request =>
    new Request('http://localhost/orders', {
        method: 'POST',
        headers: { 'idempotency-key': 'k1' },
        body: '{"item":"book"}',
    });

const insertOrder = async (_request: Request, client: PoolClient): Promise<Response> => {
    const { rows } = await client.query('INSERT INTO orders DEFAULT VALUES RETURNING id');
    return Response.json(rows[0], { status: 201 });
};

const countOrders = async (pool: Pool): Promise<number> => {
    const { rows } = await pool.query('SELECT count(*)::int AS count FROM orders');
    return (rows[0] as { count: number }).count;
};

suite('One transaction for the claim, the writes and the response', () => {
    const withOrders = withDatabase().beforeEach(async ({ pool }) => {
        await pool.query('CREATE TABLE orders (id int GENERATED ALWAYS AS IDENTITY PRIMARY KEY)');
    });

    withOrders.test('Commits an order once, and replays its response', async ({ pool }) => {
        const first = await handleInTransaction(order(), { pool, scope }, insertOrder);
        const retry = await handleInTransaction(order(), { pool, scope }, insertOrder);

        expect([first.status, retry.status]).to.deep.equal([201, 201]);
        expect(await retry.json()).to.deep.equal(await first.json());
        expect(retry.headers.get('idempotent-replayed')).to.equal('true');
        expect(await countOrders(pool)).to.equal(1);
    });

    withOrders.test(
        'Runs a retry at once when the first died after its write, leaving one order',
        async ({ pool }) => {
            const died = handleInTransaction(
                order(),
                { pool, scope },
                async (request, client): Promise<Response> => {
                    await insertOrder(request, client);
                    // As when the process dies: its connection closes, and nothing after this line happens
                    throw new Error('Process died');
                }
            );
            await expect(died).to.be.rejectedWith('Process died');

            const retry = await handleInTransaction(order(), { pool, scope }, insertOrder);

            expect(retry.status).to.equal(201);
            expect(retry.headers.has('idempotent-replayed')).to.equal(false);
            expect(await countOrders(pool)).to.equal(1);
        }
    );

    withOrders.test(
        'Runs one of two requests at once, and replays its response to the other',
        async ({ pool }) => {
            const inserted = pDefer<void>();
            const commit = pDefer<void>();
            const first = handleInTransaction(order(), { pool, scope }, async (request, client) => {
                const response = await insertOrder(request, client);
                inserted.resolve();
                await commit.promise;
                return response;
            });
            await inserted.promise;
            const duplicate = handleInTransaction(order(), { pool, scope }, insertOrder);
            commit.resolve();

            const responses = await Promise.all([first, duplicate]);

            expect(
                responses.map(({ headers }) => headers.get('idempotent-replayed'))
            ).to.deep.equal([null, 'true']);
            expect(await countOrders(pool)).to.equal(1);
        }
    );

    withOrders.test('Fails a duplicate whose wait runs out', async ({ pool }) => {
        await handleInTransaction(order(), { pool, scope }, async (request, client) => {
            await expect(
                handleInTransaction(order(), { pool, scope, lockTimeout: '20ms' }, insertOrder)
            )
                // Lock_not_available
                .to.be.rejected.and.eventually.have.property('code', '55P03');
            return insertOrder(request, client);
        });

        expect(await countOrders(pool)).to.equal(1);
    });

    withOrders.test('Leaves nothing of a request that failed', async ({ pool }) => {
        const failed = await handleInTransaction(
            order(),
            { pool, scope },
            async (request, client) => {
                await insertOrder(request, client);
                return new Response(null, { status: 503 });
            }
        );
        expect(failed.status).to.equal(503);
        expect(await countOrders(pool)).to.equal(0);

        const retry = await handleInTransaction(order(), { pool, scope }, insertOrder);

        expect(retry.status).to.equal(201);
        expect(await countOrders(pool)).to.equal(1);
    });

    withOrders.test(
        'Fails a request whose response cannot be stored, rather than answer for a write that is rolled back',
        async ({ pool }) => {
            await expect(
                handleInTransaction(order(), { pool, scope }, async (request, client) => {
                    const response = await insertOrder(request, client);
                    // A statement whose failure the handler swallows still aborts its transaction
                    await expect(client.query('SELECT 1 / 0')).to.be.rejectedWith(
                        'division by zero'
                    );
                    return response;
                })
            ).to.be.rejectedWith('current transaction is aborted');

            expect(await countOrders(pool)).to.equal(0);
        }
    );
});
