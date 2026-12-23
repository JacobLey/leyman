// Moves records into the past, as if time had gone by, so no test waits for a lease or a key to run out. A test that
// waited would need a short lease, which a slow machine lets run out early.
import type { Redis } from 'ioredis';
import type { Pool } from 'pg';
import type { DynamoDbContext } from './dynamodb.js';

/**
 * Makes every row of a test's own database older.
 *
 * @param pool - The test's database
 * @param ms - By how long
 */
export const advancePostgres = async (pool: Pool, ms: number): Promise<void> => {
    await pool.query(
        `UPDATE idempotency_keys SET lease_expires_at = lease_expires_at - $1 * interval '1 millisecond',
            expires_at = expires_at - $1 * interval '1 millisecond'`,
        [ms]
    );
};

// A key given an expiry in the past is deleted
const advanceScript = `for _, key in ipairs(redis.call('KEYS', ARGV[1])) do
    if redis.call('HEXISTS', key, 'lease') == 1 then
        redis.call('HINCRBY', key, 'lease', -ARGV[2])
    end
    redis.call('PEXPIRE', key, redis.call('PTTL', key) - ARGV[2])
end`;

/**
 * Makes every record under a prefix older.
 *
 * @param context - Connection, and the test's own prefix
 * @param ms - By how long
 */
export const advanceValkey = async (
    { valkey, prefix }: { readonly valkey: Redis; readonly prefix: string },
    ms: number
): Promise<void> => {
    await valkey.eval(advanceScript, 0, `${prefix}:*`, ms);
};

/**
 * Makes one item older, as tests share the table.
 *
 * @param context - Client and table
 * @param identity - The item's identity
 * @param ms - By how long
 */
export const advanceDynamoDb = async (
    { dynamodb, table }: DynamoDbContext,
    identity: string,
    ms: number
): Promise<void> => {
    const item = { TableName: table, Key: { identity: { B: Buffer.from(identity, 'hex') } } };
    const { Item: attributes } = await dynamodb.getItem({ ...item, ConsistentRead: true });
    // A completed item has no lease
    const times = ['lease_expires_at', 'expires_at'].filter(name => attributes![name]);
    const changes = times.map(name => `${name} = ${name} - :ms`);
    await dynamodb.updateItem({
        ...item,
        UpdateExpression: `SET ${changes.join(', ')}`,
        ExpressionAttributeValues: { ':ms': { N: String(ms) } },
    });
};
