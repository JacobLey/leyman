import type { SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { ApplierInput } from 'lamassu';
import type { DrizzleLocks, DrizzleQueries } from '#internal/data/drizzle.js';
import type { DocumentInput, DocumentRow, DocumentsWrite } from '#internal/lib/policy.js';
import { and, eq, getTableColumns, isNull, sql } from 'drizzle-orm';
import { drizzleSources } from '#internal/data/drizzle.js';
import { documents } from '#internal/data/tables.js';

/**
 * A raw write on Drizzle: one `sql` statement, its values bound as parameters.
 */
export type DrizzleStatement = [statement: SQL];

/**
 * The locks of a write, as in `pg-writes.ts`. `FOR UPDATE` on the documents written: a second write of one waits, then
 * decides on the row as the first left it, and so does a legal hold placed by locking the document. `FOR SHARE` on the
 * rows of the facts that allow: a revoke (an `UPDATE` or `DELETE` of one) waits for the write to commit, and a write
 * that loads after a revoke commits doesn't find the row. Not `FOR KEY SHARE`, which lets an `UPDATE` of a column that
 * isn't a key through.
 */
const writeLocks: DrizzleLocks = { target: 'update', fact: 'share' };

const columnNames = Object.keys(getTableColumns(documents)) as (keyof DocumentRow)[];

/**
 * A value as the table definition takes it. The gate takes a timestamp as a `Date` and an integer as a `bigint`, which
 * it has checked is a safe integer; the columns are numbers (`mode: 'number'`), so each is stored as the number the
 * gate read, losing nothing.
 *
 * @param value - a column's value, in any encoding the gate takes
 * @returns the value as the column stores it
 */
const stored = <Value>(value: Value): number | Exclude<Value, bigint | Date> => {
    if (value instanceof Date) {
        return value.getTime();
    }
    return typeof value === 'bigint' ? Number(value) : (value as Exclude<Value, bigint | Date>);
};

/**
 * A row in the encoding the table definition takes.
 *
 * @param row - a row as the app handed it in
 * @returns its columns, as stored
 */
const storedRow = (row: Partial<DocumentInput>): Partial<DocumentRow> =>
    Object.fromEntries(Object.entries(row).map(([name, value]) => [name, stored(value)]));

/**
 * A condition that holds only while a row is as the gate decided on it: every column as it was. Drizzle has no
 * `IS NOT DISTINCT FROM`, so a null column is `IS NULL` and any other `=`, which means the same for a known value.
 *
 * @param before - the row as decided on
 * @returns the condition
 */
const unchanged = (before: DocumentInput): SQL | undefined =>
    and(
        ...columnNames.map(name => {
            const value = stored(before[name]);
            return value === null ? isNull(documents[name]) : eq(documents[name], value);
        })
    );

/**
 * Sets the tripwire's plan, for this transaction only.
 *
 * @param tx - the transaction
 * @param plan - what the transaction writes: an op, or `unsafe:` and a raw write's reason
 */
const setPlan = async (tx: DrizzleQueries, plan: string): Promise<void> => {
    await tx.execute(sql`SELECT set_config('authz.plan', ${plan}, true)`);
};

/**
 * Writes each row of an approval, as one statement a row, and returns each as written, or null where the row has
 * changed since the gate decided on it (or, for a create, where its key is taken). The gate compares what this
 * returns with what it approved.
 *
 * @param tx - the transaction
 * @param write - the approved rows
 * @returns each row written, in order
 */
const applyDocuments = async (
    tx: DrizzleQueries,
    write: ApplierInput<DocumentInput>
): Promise<readonly (DocumentRow | null)[]> => {
    // Named for the op
    await setPlan(tx, [write.resource, write.op].join('.'));
    const one = async (rows: Promise<readonly DocumentRow[]>): Promise<DocumentRow | null> => {
        const [row] = await rows;
        return row ?? null;
    };
    // A transaction's client runs one query at a time, in the order sent
    if (write.kind === 'create') {
        return Promise.all(
            write.rows.map(async ({ row }) =>
                one(
                    tx
                        .insert(documents)
                        .values(storedRow(row) as DocumentRow)
                        .onConflictDoNothing({ target: documents.id })
                        .returning()
                )
            )
        );
    }
    if (write.kind === 'update') {
        return Promise.all(
            write.rows.map(async ({ set, before }) =>
                one(tx.update(documents).set(storedRow(set)).where(unchanged(before)).returning())
            )
        );
    }
    return Promise.all(
        write.rows.map(async ({ before }) =>
            one(tx.delete(documents).where(unchanged(before)).returning())
        )
    );
};

/**
 * Runs a write in a Drizzle transaction, at read committed, which commits once `run` returns, or rolls back if `run`
 * throws. Inside, the app creates the gate from `sources`, decides, and applies through `applier`.
 *
 * @template T - what `run` returns
 * @param db - the app's Drizzle database on node-postgres, whose pool this never ends
 * @param run - decides and applies the write, given the transaction's sources and applier
 * @returns what `run` returned
 * @rejects whatever `run` rejects with, once the transaction is rolled back
 */
export const writeDrizzleDocuments = async <T>(
    db: NodePgDatabase,
    run: (write: DocumentsWrite<DrizzleStatement>) => Promise<T>
): Promise<T> =>
    db.transaction(async tx =>
        run({
            sources: drizzleSources(tx, writeLocks),
            applier: async write => applyDocuments(tx, write),
            unsafeRawWrite: async (gate, options, statement) =>
                gate.unsafeRawWrite('document', options, async () => {
                    await setPlan(tx, ['unsafe', options.reason].join(':'));
                    const { rowCount } = await tx.execute(statement);
                    return rowCount;
                }),
        })
    );
