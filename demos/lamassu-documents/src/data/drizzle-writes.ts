import type { SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { ApplierInput } from 'lamassu';
import type { DrizzleLocks, DrizzleQueries } from '#internal/data/drizzle.js';
import type { DocumentInput, DocumentRow, DocumentsWrite } from '#internal/lib/policy.js';
import { and, eq, getTableColumns, isNull, sql, TransactionRollbackError } from 'drizzle-orm';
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
 * Writes one row of an approval and returns it as written, or null: a create inserts and never updates, so a key that
 * is taken (perhaps by a row the writer can't see) writes nothing; an update or delete holds only while the row is as
 * the gate decided on it; an update that changes nothing writes nothing and reads the row back under that condition.
 *
 * @param tx - the transaction
 * @param write - the approved rows
 * @param index - the row's index among them
 * @returns its statement's rows: the row, or none
 */
const writeOne = async (
    tx: DrizzleQueries,
    write: ApplierInput<DocumentInput>,
    index: number
): Promise<readonly DocumentRow[]> => {
    if (write.kind === 'create') {
        return tx
            .insert(documents)
            .values(storedRow(write.rows[index]!.row) as DocumentRow)
            .onConflictDoNothing({ target: documents.id })
            .returning();
    }
    if (write.kind === 'update') {
        const { set, before } = write.rows[index]!;
        // Drizzle refuses an update with nothing to set
        return Object.keys(set).length === 0
            ? tx.select().from(documents).where(unchanged(before))
            : tx.update(documents).set(storedRow(set)).where(unchanged(before)).returning();
    }
    return tx.delete(documents).where(unchanged(write.rows[index]!.before)).returning();
};

/**
 * Writes each row of an approval, one statement a row, and returns each as written, or null where the row has changed
 * since the gate decided on it (or, for a create, where its key is taken). The gate compares what this returns with
 * what it approved.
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
    const written: (DocumentRow | null)[] = [];
    // One at a time: a transaction's client runs one query at a time, and pg refuses to queue them from 9.0
    for (const index of write.rows.keys()) {
        const [row] = await writeOne(tx, write, index);
        written.push(row ?? null);
    }
    return written;
};

/**
 * Runs a write in a Drizzle transaction, at read committed, which commits once `run` returns, or rolls back if `run`
 * throws or the applier found a conflict (a row changed, or a create's key taken), which `apply` reports as
 * `conflict`. Inside, the app creates the gate from `sources`, decides, and applies through `applier`.
 *
 * The app gives each client of its pool an `error` listener (`pool.on('connect', client => client.on('error', log))`):
 * one whose connection is lost between two of the transaction's queries emits that event, which ends the process when
 * nothing listens, and Drizzle doesn't.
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
): Promise<T> => {
    // What run returned, kept for when the transaction is rolled back on a conflict
    const rolledBack: { kept: { readonly result: T } | null } = { kept: null };
    // What run threw. Drizzle rejects with its rollback's error instead when that fails too, as on a lost connection
    const failed: { by: { readonly error: unknown } | null } = { by: null };
    const runKeepingError: typeof run = async write => {
        try {
            return await run(write);
        } catch (error) {
            failed.by = { error };
            throw error;
        }
    };
    try {
        return await db.transaction(async tx => {
            // Set by the applier, read once run returns
            const applied = { isConflicted: false };
            const result = await runKeepingError({
                sources: drizzleSources(tx, writeLocks),
                applier: async write => {
                    const written = await applyDocuments(tx, write);
                    applied.isConflicted ||= written.includes(null);
                    return written;
                },
                unsafeRawWrite: async (gate, options, statement) =>
                    gate.unsafeRawWrite('document', options, async () => {
                        await setPlan(tx, ['unsafe', options.reason].join(':'));
                        const { rowCount } = await tx.execute(statement);
                        return rowCount;
                    }),
            });
            // A conflict leaves the approval's other rows written: undo them, so all or nothing holds
            if (applied.isConflicted) {
                rolledBack.kept = { result };
                tx.rollback();
            }
            return result;
        });
    } catch (error) {
        if (error instanceof TransactionRollbackError && rolledBack.kept !== null) {
            return rolledBack.kept.result;
        }
        throw failed.by === null ? error : failed.by.error;
    }
};
