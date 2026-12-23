import type { Pool, PoolClient } from 'pg';
import type { ApplierInput } from 'lamassu';
import type { Locks, Query } from '#internal/data/pg.js';
import type { DocumentInput, DocumentRow, DocumentsWrite } from '#internal/lib/policy.js';
import { documentColumns, pgSources, queryOn } from '#internal/data/pg.js';

/**
 * A raw write on the pg driver: SQL and its parameters.
 */
export type PgStatement = [text: string, values: readonly unknown[]];

/**
 * The lock clauses of a write. `FOR UPDATE` on the documents written: a second write of one waits, then decides on the
 * row as the first left it, and so does a legal hold placed by locking the document. `FOR SHARE` on the rows of the
 * facts that allow: a revoke (an `UPDATE` or `DELETE` of one) waits for the write to commit, and a write that loads
 * after a revoke commits doesn't find the row. Not `FOR KEY SHARE`, which lets an `UPDATE` of a column that isn't a key
 * through.
 */
const writeLocks: Locks = { target: ' FOR UPDATE', fact: ' FOR SHARE' };

/**
 * Each column of a document row, by the policy's name.
 */
const sqlColumns: Readonly<Record<keyof DocumentRow, string>> = {
    id: 'id',
    workspaceId: 'workspace_id',
    orgId: 'org_id',
    recipientOrgId: 'recipient_org_id',
    folderId: 'folder_id',
    createdBy: 'created_by',
    createdAt: 'created_at',
    archivedAt: 'archived_at',
    title: 'title',
};
const columnNames = Object.keys(sqlColumns) as (keyof DocumentRow)[];
const insertColumns = columnNames.map(name => sqlColumns[name]).join(', ');
const insertValues = columnNames.map((_name, at) => `$${at + 1}`).join(', ');

/**
 * A value as a query parameter. A timestamp handed in as a `Date` is stored as its milliseconds, as the loaders read
 * it; a `bigint` the driver sends as it is.
 *
 * @param value - a column's value, in any encoding the gate takes
 * @returns the value as the column stores it
 */
const parameter = (value: unknown): unknown => (value instanceof Date ? value.getTime() : value);

/**
 * A condition that holds only while a row is as the gate decided on it: every column, null included, as it was. The key
 * is matched with `=`, which the primary key's index serves; `IS NOT DISTINCT FROM`, which treats nulls as equal, is
 * for the other columns, and no btree index serves it.
 *
 * @param before - the row as decided on
 * @param first - the number of the condition's first parameter
 * @returns the condition and its values
 */
const unchanged = (
    before: DocumentInput,
    first: number
): { readonly sql: string; readonly values: readonly unknown[] } => ({
    sql: columnNames
        .map(
            (name, at) =>
                `${sqlColumns[name]} ${name === 'id' ? '=' : 'IS NOT DISTINCT FROM'} $${first + at}`
        )
        .join(' AND '),
    values: columnNames.map(name => parameter(before[name])),
});

/**
 * The statement that writes one row of an approval and returns it as written: a create inserts and never updates, so a
 * key that is taken (perhaps by a row the writer can't see) writes nothing; an update or delete holds only while the
 * row is as the gate decided on it; an update that changes nothing writes nothing and reads the row back under the
 * same condition.
 *
 * @param write - the approval's rows
 * @returns each row's statement, returning the row, in order
 */
const statementsOf = (
    write: ApplierInput<DocumentInput>
): readonly { readonly text: string; readonly values: readonly unknown[] }[] => {
    if (write.kind === 'create') {
        return write.rows.map(({ row }) => ({
            text: `INSERT INTO documents (${insertColumns}) VALUES (${insertValues}) ON CONFLICT (id) DO NOTHING RETURNING ${documentColumns}`,
            values: columnNames.map(name => parameter(row[name])),
        }));
    }
    if (write.kind === 'update') {
        return write.rows.map(({ set, before }) => {
            const changes = Object.entries(set);
            if (changes.length === 0) {
                const condition = unchanged(before, 1);
                return {
                    text: `SELECT ${documentColumns} FROM documents WHERE ${condition.sql}`,
                    values: condition.values,
                };
            }
            const condition = unchanged(before, changes.length + 1);
            const assignments = changes
                .map(([name], at) => `${sqlColumns[name as keyof DocumentRow]} = $${at + 1}`)
                .join(', ');
            return {
                text: `UPDATE documents SET ${assignments} WHERE ${condition.sql} RETURNING ${documentColumns}`,
                values: [...changes.map(([, value]) => parameter(value)), ...condition.values],
            };
        });
    }
    return write.rows.map(({ before }) => {
        const condition = unchanged(before, 1);
        return {
            text: `DELETE FROM documents WHERE ${condition.sql} RETURNING ${documentColumns}`,
            values: condition.values,
        };
    });
};

/**
 * Writes each row of an approval, one statement a row, and returns each as written, or null where the row has changed
 * since the gate decided on it (or, for a create, where its key is taken). The gate compares what this returns with
 * what it approved.
 *
 * @param query - the transaction's queries
 * @param write - the approved rows
 * @returns each row written, in order
 */
const applyDocuments = async (
    query: Query,
    write: ApplierInput<DocumentInput>
): Promise<readonly (DocumentRow | null)[]> => {
    // The tripwire's plan: transaction-local, and named for the op
    await query("SELECT set_config('authz.plan', $1, true)", [`${write.resource}.${write.op}`]);
    const written: (DocumentRow | null)[] = [];
    // One at a time: a client runs one query at a time, and pg refuses to queue them from 9.0
    for (const statement of statementsOf(write)) {
        const [row] = await query<DocumentRow>(statement.text, statement.values);
        written.push(row ?? null);
    }
    return written;
};

/**
 * What a checked-out client does with an `error` event, which it emits when its connection is lost between two queries:
 * nothing. With no listener the event would end the process, and the write learns of the loss anyway, from its next
 * query, or from its `COMMIT`.
 */
const ignoreLostConnection = (): void => {};

/**
 * Runs a write in a transaction of its own, at read committed, and commits it once `run` returns, or rolls it back if
 * `run` throws or the applier found a conflict (a row changed, or a create's key taken), which `apply` reports as
 * `conflict`. Inside, the app creates the gate from `sources`, decides, and applies through `applier`.
 *
 * @template T - what `run` returns
 * @param pool - the app's pool, which this never ends. A connection lost during a write fails that write only
 * @param run - decides and applies the write, given the transaction's sources and applier
 * @returns what `run` returned
 * @rejects whatever `run` rejects with, once the transaction is rolled back
 */
export const writePgDocuments = async <T>(
    pool: Pool,
    run: (write: DocumentsWrite<PgStatement>) => Promise<T>
): Promise<T> => {
    const client: PoolClient = await pool.connect();
    client.on('error', ignoreLostConnection);
    const query = queryOn(client);
    // Whether the client may still be in the transaction, so must not go back to the pool
    const open = { isLeft: false };
    const transaction = async (): Promise<T> => {
        await client.query('BEGIN');
        // Set by the applier, read once run returns
        const applied = { isConflicted: false };
        try {
            const result = await run({
                sources: pgSources(query, writeLocks),
                applier: async write => {
                    const written = await applyDocuments(query, write);
                    applied.isConflicted ||= written.includes(null);
                    return written;
                },
                unsafeRawWrite: async (gate, options, text, values) =>
                    gate.unsafeRawWrite('document', options, async () => {
                        await query("SELECT set_config('authz.plan', $1, true)", [
                            `unsafe:${options.reason}`,
                        ]);
                        const { rowCount } = await client.query({ text, values: [...values] });
                        return rowCount;
                    }),
            });
            // A conflict leaves the approval's other rows written: undo them, so all or nothing holds
            await client.query(applied.isConflicted ? 'ROLLBACK' : 'COMMIT');
            return result;
        } catch (error) {
            try {
                await client.query('ROLLBACK');
            } catch {
                // On a lost connection, which Postgres rolls back itself. The first error says what went wrong
                open.isLeft = true;
            }
            throw error;
        }
    };
    try {
        return await transaction();
    } finally {
        client.off('error', ignoreLostConnection);
        client.release(open.isLeft);
    }
};
