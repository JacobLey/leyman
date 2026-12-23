import type { SQL } from 'drizzle-orm';
import type { NodePgDatabase, NodePgQueryResultHKT } from 'drizzle-orm/node-postgres';
import type { LockStrength, PgDatabase, PgSelect } from 'drizzle-orm/pg-core';
import type { LoaderContext, Sources, Unchecked } from 'lamassu';
import type { PostgresQuery } from 'lamassu/postgres';
import type {
    DocumentRow,
    DocumentsData,
    DocumentsPolicy,
    FolderRow,
} from '#internal/lib/policy.js';
import { and, asc, count, desc, eq, gt, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { unchecked } from 'lamassu';
import { answerEach, rowEach } from '#internal/data/answer.js';
import {
    docShares,
    documents,
    folderClosure,
    folders,
    folderShares,
    legalHolds,
    memberships,
    orgAdmins,
    orgClosure,
    users,
    workspaces,
} from '#internal/data/tables.js';
import { documentsTranslator } from '#internal/data/translator.js';

/**
 * Turns a query or fragment from the translator into Drizzle SQL, to use anywhere Drizzle takes `sql`: the SQL around
 * the placeholders (`strings`) as raw SQL, with each value between as a parameter. The translator's `$n` numbers can't
 * be kept, since Drizzle numbers the parameters of the whole query itself, and `text` can't be split on `$n` either: a
 * bound name may hold a `$`.
 *
 * @param query - SQL from the translator
 * @returns the same SQL for Drizzle
 */
export const fromPostgresQuery = ({ strings, values }: PostgresQuery): SQL =>
    sql.join(
        strings.flatMap((part, index) =>
            index < values.length ? [sql.raw(part), sql.param(values[index])] : [sql.raw(part)]
        )
    );

/**
 * Groups a closure's rows by descendant, as the set each key's relation gives.
 *
 * @param rows - the closure's rows
 * @returns each descendant's ancestors, itself included
 */
const ancestorsById = (
    rows: readonly { readonly id: number; readonly ancestorId: number }[]
): ReadonlyMap<number | null, readonly number[]> =>
    new Map(
        Map.groupBy(rows, row => row.id)
            .entries()
            .map(([id, group]) => [id, group.map(row => row.ancestorId)] as const)
    );

const isKey = (id: number | null): id is number => id !== null;

/**
 * Calls `load` with the subject, unless there is none (an unbounded service), which matches no row.
 *
 * @template V - the value
 * @param subject - the gate's subject
 * @param absent - the value with no subject
 * @param load - loads the value for a subject
 * @returns the value
 */
const forSubject = async <V>(
    subject: LoaderContext<number>['subject'],
    absent: V,
    load: (subject: number) => Promise<V>
): Promise<V> => (subject === null ? absent : load(subject));

/**
 * The scope as a condition on `documents`, for a builder query on that table.
 *
 * @param args - the scope and the translator's options, as `where` takes them
 * @returns the condition
 */
const inScope = (...args: Parameters<typeof documentsTranslator.where>): SQL => {
    const [scope, options] = args;
    return fromPostgresQuery(documentsTranslator.where(scope, { ...options, alias: 'documents' }));
};

/**
 * The lock each loader takes on the rows it reads: none for a read. A write locks the rows its decision rests on
 * (`writeLocks` in `drizzle-writes.ts`).
 */
export interface DrizzleLocks {
    /**
     * For the documents themselves, the rows a write changes.
     */
    readonly target?: LockStrength;
    /**
     * For the rows of the facts that allow: a membership, an admin, a share, the user's own row.
     */
    readonly fact?: LockStrength;
}

/**
 * The database a module queries: the app's, or a transaction of it.
 */
export type DrizzleQueries = PgDatabase<NodePgQueryResultHKT>;

/**
 * Ends a builder query in a lock clause, when there is one.
 *
 * @template Query - the query, made dynamic so `for` keeps its type
 * @param query - a select
 * @param strength - the lock to take on the rows it reads, if any
 * @returns the query, locking
 */
const lockedBy = <Query extends PgSelect>(
    query: Query,
    strength: LockStrength | undefined
): Query => (strength === undefined ? query : query.for(strength));

/**
 * The gate's sources on Drizzle: every loader a builder query, one per batch of keys, taking the lock given. Closures
 * and folders are never locked: they change rarely, and a write reads them as they were when it loaded them. A legal
 * hold's absence can't be locked either; placing a hold locks the document instead.
 *
 * @param db - the app's database, or a transaction's
 * @param locks - the locks to take
 * @returns the sources for the documents policy
 */
export const drizzleSources = (
    db: DrizzleQueries,
    locks: DrizzleLocks
): Sources<DocumentsPolicy> => {
    const workspacesOf = async (subject: number): Promise<number[]> => {
        const query = db
            .select({ id: memberships.workspaceId })
            .from(memberships)
            .where(eq(memberships.userId, subject))
            .$dynamic();
        const rows = await lockedBy(query, locks.fact);
        return rows.map(row => row.id);
    };
    const orgsAdministeredBy = async (subject: number): Promise<number[]> => {
        const query = db
            .select({ id: orgAdmins.orgId })
            .from(orgAdmins)
            .where(eq(orgAdmins.userId, subject))
            .$dynamic();
        const rows = await lockedBy(query, locks.fact);
        return rows.map(row => row.id);
    };
    const foldersSharedWith = async (subject: number, now: number): Promise<number[]> => {
        const unexpired = or(isNull(folderShares.expiresAt), gt(folderShares.expiresAt, now));
        const query = db
            .select({ id: folderShares.folderId })
            .from(folderShares)
            .where(and(eq(folderShares.userId, subject), unexpired))
            .$dynamic();
        const rows = await lockedBy(query, locks.fact);
        return rows.map(row => row.id);
    };
    const isSuspended = async (subject: number): Promise<boolean> => {
        const query = db
            .select({ suspended: users.suspended })
            .from(users)
            .where(eq(users.id, subject))
            .$dynamic();
        const rows = await lockedBy(query, locks.fact);
        return rows.some(row => row.suspended);
    };
    // Each of these gives what its table holds for some ids; the loaders below pair it with the keys asked for
    const orgAncestorsOf = async (
        ids: readonly (number | null)[]
    ): Promise<ReadonlyMap<number | null, readonly number[]>> => {
        const rows = await db
            .select({ id: orgClosure.descendantId, ancestorId: orgClosure.ancestorId })
            .from(orgClosure)
            .where(inArray(orgClosure.descendantId, ids.filter(isKey)));
        return ancestorsById(rows);
    };
    const folderAncestorsOf = async (
        ids: readonly number[]
    ): Promise<ReadonlyMap<number | null, readonly number[]>> => {
        const rows = await db
            .select({ id: folderClosure.descendantId, ancestorId: folderClosure.ancestorId })
            .from(folderClosure)
            .where(inArray(folderClosure.descendantId, ids));
        return ancestorsById(rows);
    };
    type Shares = ReadonlyMap<
        number,
        { readonly views: readonly string[]; readonly expiresAt: number | null }
    >;
    const sharesOf = async (subject: number, ids: readonly number[]): Promise<Shares> => {
        const query = db
            .select({
                id: docShares.documentId,
                views: docShares.views,
                expiresAt: docShares.expiresAt,
            })
            .from(docShares)
            .where(and(eq(docShares.userId, subject), inArray(docShares.documentId, ids)))
            .$dynamic();
        const rows = await lockedBy(query, locks.fact);
        return new Map(rows.map(({ id, views, expiresAt }) => [id, { views, expiresAt }]));
    };
    const legalHoldsOf = async (ids: readonly number[]): Promise<ReadonlyMap<number, boolean>> => {
        const rows = await db
            .select({ id: legalHolds.documentId })
            .from(legalHolds)
            .where(inArray(legalHolds.documentId, ids));
        return new Map(rows.map(row => [row.id, true]));
    };
    const workspacesById = async (
        ids: readonly number[]
    ): Promise<ReadonlyMap<number, { readonly orgId: number }>> => {
        const rows = await db
            .select({ id: workspaces.id, orgId: workspaces.orgId })
            .from(workspaces)
            .where(inArray(workspaces.id, ids));
        return new Map(rows.map(({ id, orgId }) => [id, { orgId }]));
    };
    const foldersById = async (ids: readonly number[]): Promise<readonly FolderRow[]> =>
        db.select().from(folders).where(inArray(folders.id, ids));
    const documentsById = async (ids: readonly number[]): Promise<readonly DocumentRow[]> => {
        // In key order, so two writes of several documents lock them in the same order
        const query = db
            .select()
            .from(documents)
            .where(inArray(documents.id, ids))
            .orderBy(asc(documents.id))
            .$dynamic();
        return lockedBy(query, locks.target);
    };

    return {
        facts: {
            memberWorkspaces: async ({ subject }) => forSubject(subject, [], workspacesOf),
            adminOrgs: async ({ subject }) => forSubject(subject, [], orgsAdministeredBy),
            sharedFolders: async ({ subject, now }) =>
                forSubject(subject, [], async id => foldersSharedWith(id, now)),
            suspended: async ({ subject }) => forSubject(subject, false, isSuspended),
        },
        resources: {
            folder: {
                load: async keys => {
                    const rows = await foldersById(keys.map(key => key.id));
                    return unchecked(rowEach(keys, rows));
                },
                facts: {
                    folderAncestors: async keys => {
                        const found = await folderAncestorsOf(keys.map(key => key.id));
                        return answerEach(keys, key => key.id, found, []);
                    },
                },
            },
            document: {
                load: async keys => {
                    const rows = await documentsById(keys.map(key => key.id));
                    return unchecked(rowEach(keys, rows));
                },
                facts: {
                    orgAncestors: async keys => {
                        const found = await orgAncestorsOf(keys.map(key => key.orgId));
                        return answerEach(keys, key => key.orgId, found, []);
                    },
                    recipientAncestors: async keys => {
                        const found = await orgAncestorsOf(keys.map(key => key.recipientOrgId));
                        return answerEach(keys, key => key.recipientOrgId, found, []);
                    },
                    // Every share of the subject's, expired or not: time is the rule's to judge, where the
                    // translator sees it too
                    share: async (keys, { subject }) => {
                        const found = await forSubject<Shares>(subject, new Map(), async id =>
                            sharesOf(
                                id,
                                keys.map(key => key.id)
                            )
                        );
                        return answerEach(keys, key => key.id, found, null);
                    },
                    legalHold: async keys => {
                        const found = await legalHoldsOf(keys.map(key => key.id));
                        return answerEach(keys, key => key.id, found, false);
                    },
                    workspace: async keys => {
                        const found = await workspacesById(keys.map(key => key.workspaceId));
                        return answerEach(keys, key => key.workspaceId, found, null);
                    },
                },
            },
        },
    };
};

/**
 * The documents data module on Drizzle: loaders written with the query builder, and candidates selected by the
 * translator's `where` fragment inside a builder query. Rows are returned unchecked, so only the gate reads them.
 *
 * `sharedWithMe` is a query the gate has no say over, a join, so it returns only keys, for `gate.fromKeys`.
 *
 * @param db - the app's Drizzle database on node-postgres, whose pool this never ends
 * @returns the sources, fetcher and count for the documents policy, and `sharedWithMe`
 */
export const createDrizzleDocuments = (
    db: NodePgDatabase
): DocumentsData & {
    /**
     * The documents shared with a subject, newest first, as unchecked keys for `gate.fromKeys`, which loads and checks
     * each one. Expired shares, and shares of other views, are the gate's to judge.
     */
    readonly sharedWithMe: (
        subject: number,
        options: { readonly limit: number }
    ) => Promise<readonly Unchecked<{ readonly id: number }>[]>;
} => ({
    sources: drizzleSources(db, {}),
    fetchDocuments: async ({ scope, after, limit }) => {
        const where =
            after === null ? inScope(scope) : and(inScope(scope), gt(documents.id, after.id));
        const rows = await db
            .select()
            .from(documents)
            .where(where)
            .orderBy(asc(documents.id))
            .limit(limit);
        return unchecked(rows);
    },
    fetchNewest: async ({ scope, after, limit }) => {
        // After the last document looked at: older, or as old and after it by id
        const older =
            after === null
                ? undefined
                : or(
                      lt(documents.createdAt, after.createdAt),
                      and(eq(documents.createdAt, after.createdAt), gt(documents.id, after.id))
                  );
        const where = and(inScope(scope), older);
        const rows = await db
            .select()
            .from(documents)
            .where(where)
            .orderBy(desc(documents.createdAt), asc(documents.id))
            .limit(limit);
        return unchecked(rows);
    },
    countDocuments: async scope => {
        const rows = await db
            .select({ count: count() })
            .from(documents)
            .where(inScope(scope, { shape: 'any' }));
        return rows[0]!.count;
    },
    sharedWithMe: async (subject, { limit }) => {
        // A join, whose columns could come from either table: only the document's key leaves this function
        const rows = await db
            .select({ id: documents.id })
            .from(docShares)
            .innerJoin(documents, eq(documents.id, docShares.documentId))
            .where(eq(docShares.userId, subject))
            .orderBy(desc(documents.createdAt), desc(documents.id))
            .limit(limit);
        return unchecked(rows);
    },
});
