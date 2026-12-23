import type { Pool, PoolClient } from 'pg';
import { IdempotencyKeys } from 'idempotency-keys';
import { PostgresStore } from 'idempotency-keys/postgres';

export interface TransactionOptions {
    readonly pool: Pool;
    /**
     * Who is calling.
     */
    readonly scope: string;
    /**
     * How long a duplicate waits for the first request, as Postgres writes a duration.
     */
    readonly lockTimeout?: string;
}

/**
 * Handles a request in one transaction, which holds its claim, the handler's writes and its stored response, so they
 * are committed together or not at all: the example of the docs' "One transaction with your writes".
 *
 * @param request - Request to handle
 * @param options - Pool, caller, and how long a duplicate waits
 * @param run - Handles the request, writing through the transaction's client
 * @returns `run`'s response, or a replay
 */
export const handleInTransaction = async (
    request: Request,
    { pool, scope, lockTimeout = '10s' }: TransactionOptions,
    run: (request: Request, client: PoolClient) => Promise<Response>
): Promise<Response> => {
    const client = await pool.connect();
    let isDone = false;
    try {
        await client.query('BEGIN');
        // A duplicate waits on the first request's row, in Postgres, so this bounds its wait
        await client.query("SELECT set_config('lock_timeout', $1, true)", [lockTimeout]);
        const keys = new IdempotencyKeys({
            store: new PostgresStore({ client }),
            // The response couldn't be stored, so the request fails and nothing is committed
            onError: error => {
                throw error;
            },
        });
        const response = await keys.handle(request, { scope }, async req => run(req, client));
        // A failure leaves nothing behind, its key included, so a retry runs again
        const didFail = response.status === 429 || response.status >= 500;
        await client.query(didFail ? 'ROLLBACK' : 'COMMIT');
        isDone = true;
        return response;
    } finally {
        // Closes the connection of a request that threw, which rolls its transaction back
        client.release(!isDone);
    }
};
