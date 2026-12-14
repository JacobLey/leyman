import type { Pool, PoolClient } from 'pg';
import type { Applier, ApplierInput, Gate, Sources } from 'lamassu';
import type { Locks, Query } from '#internal/data/pg.js';
import type { DocumentInput, DocumentRow, DocumentsPolicy } from '#internal/lib/policy.js';
import { documentColumns, pgSources, queryOn } from '#internal/data/pg.js';

/**
 * What a write's transaction gives the app: sources that lock, an applier, and the one way to write around the gate.
 */
export interface DocumentsWrite {
    /**
     * The loaders, locking what they read. Make the write's gate from these: a gate keeps each row and fact it loads
     * and never loads it again, so a gate made earlier, on the pool's sources, would decide on what it read unlocked.
     */
    readonly sources: Sources<DocumentsPolicy>;
    /**
     * Writes an approval's rows on the transaction, each only if the row is still as the gate decided on it.
     */
    readonly applier: Applier<DocumentInput>;
    /**
     * Runs SQL that no approval covers, such as a backfill, through `gate.unsafeRawWrite`, so the gate's audit sink
     * records it with its reason. The tripwire lets it through with the reason as the plan.
     *
     * @returns the number of rows the statement changed, as pg reports it
     */
    readonly unsafeRawWrite: (
        gate: Gate<DocumentsPolicy>,
        options: { readonly reason: string },
        text: string,
        values: readonly unknown[]
    ) => Promise<number | null>;
}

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
 * A condition that holds only while a row is as the gate decided on it: every column, null included, as it was.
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
        .map((name, at) => `${sqlColumns[name]} IS NOT DISTINCT FROM $${first + at}`)
        .join(' AND '),
    values: columnNames.map(name => parameter(before[name])),
});

/**
 * Writes each row of an approval, as one statement a row, and returns each as written, or null where the row has
 * changed since the gate decided on it (or, for a create, where its key is taken). The gate compares what this
 * returns with what it approved.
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
    const one = async (text: string, values: readonly unknown[]): Promise<DocumentRow | null> => {
        const [row] = await query<DocumentRow>(`${text} RETURNING ${documentColumns}`, values);
        return row ?? null;
    };
    // A pg client runs one query at a time, in the order sent
    if (write.kind === 'create') {
        return Promise.all(
            write.rows.map(async ({ row }) =>
                one(
                    `INSERT INTO documents (${insertColumns}) VALUES (${insertValues}) ON CONFLICT (id) DO NOTHING`,
                    columnNames.map(name => parameter(row[name]))
                )
            )
        );
    }
    if (write.kind === 'update') {
        return Promise.all(
            write.rows.map(async ({ set, before }) => {
                const changes = Object.entries(set);
                const condition = unchanged(before, changes.length + 1);
                const assignments = changes
                    .map(([name], at) => `${sqlColumns[name as keyof DocumentRow]} = $${at + 1}`)
                    .join(', ');
                return one(`UPDATE documents SET ${assignments} WHERE ${condition.sql}`, [
                    ...changes.map(([, value]) => parameter(value)),
                    ...condition.values,
                ]);
            })
        );
    }
    return Promise.all(
        write.rows.map(async ({ before }) => {
            const condition = unchanged(before, 1);
            return one(`DELETE FROM documents WHERE ${condition.sql}`, condition.values);
        })
    );
};

/**
 * Runs a write in a transaction of its own, at read committed, and commits it once `run` returns, or rolls it back if
 * `run` throws. Inside, the app creates the gate from `sources`, decides, and applies through `applier`.
 *
 * @template T - what `run` returns
 * @param pool - the app's pool, which this never ends
 * @param run - decides and applies the write, given the transaction's sources and applier
 * @returns what `run` returned
 * @rejects whatever `run` rejects with, once the transaction is rolled back
 */
export const writePgDocuments = async <T>(
    pool: Pool,
    run: (write: DocumentsWrite) => Promise<T>
): Promise<T> => {
    const client: PoolClient = await pool.connect();
    const query = queryOn(client);
    const transaction = async (): Promise<T> => {
        await client.query('BEGIN');
        try {
            const result = await run({
                sources: pgSources(query, writeLocks),
                applier: async write => applyDocuments(query, write),
                unsafeRawWrite: async (gate, options, text, values) =>
                    gate.unsafeRawWrite('document', options, async () => {
                        await query("SELECT set_config('authz.plan', $1, true)", [
                            `unsafe:${options.reason}`,
                        ]);
                        const { rowCount } = await client.query({ text, values: [...values] });
                        return rowCount;
                    }),
            });
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        }
    };
    try {
        return await transaction();
    } finally {
        client.release();
    }
};
