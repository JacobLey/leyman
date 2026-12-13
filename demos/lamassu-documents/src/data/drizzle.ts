import type { SQL } from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { LoaderContext, Unchecked } from 'lamassu';
import type { PostgresQuery } from 'lamassu/postgres';
import type { DocumentRow, DocumentsData, FolderRow } from '#internal/lib/policy.js';
import { and, asc, count, desc, eq, gt, inArray, isNull, or, sql } from 'drizzle-orm';
import { unchecked } from 'lamassu';
import { answerEach } from '#internal/data/answer.js';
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
} from '#internal/data/tables.js';
import { documentsTranslator } from '#internal/data/translator.js';

/**
 * Turns a query or fragment from the translator into Drizzle SQL, to use anywhere Drizzle takes `sql`: the text
 * between placeholders as raw SQL, and each `$n` as a parameter holding `values[n - 1]`. The numbers can't be kept,
 * since Drizzle numbers the parameters of the whole query itself. Every `$` followed by digits in the text is a
 * placeholder: the translator puts every value in a parameter, and its only other text is SQL and the names in the
 * bindings, none of which holds a `$`.
 *
 * @param query - SQL from the translator
 * @returns the same SQL for Drizzle
 */
export const fromPostgresQuery = ({ text, values }: PostgresQuery): SQL => {
    // Splitting on a capturing pattern alternates the text with the placeholders' numbers: text, n, text, ..., text
    const parts = text.split(/\$(?<placeholder>\d+)/v);
    return sql.join(
        parts.map((part, index) =>
            index % 2 === 0 ? sql.raw(part) : sql.param(values[Number(part) - 1])
        )
    );
};

/**
 * Groups a closure's rows by descendant, as the set each key's relation gives.
 *
 * @param keys - the keys the gate asked for
 * @param rows - the closure's rows for them
 * @returns each key's ancestors, itself included
 */
const ancestorsOf = (
    keys: readonly (number | null)[],
    rows: readonly { readonly id: number; readonly ancestorId: number }[]
): (readonly number[])[] =>
    answerEach(
        keys,
        Map.groupBy(rows, row => row.id)
            .entries()
            .map(([id, group]) => [id, group.map(row => row.ancestorId)] as const),
        []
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
    subject: LoaderContext['subject'],
    absent: V,
    load: (subject: number) => Promise<V>
): Promise<V> =>
    // Lamassu types a loader's subject as any policy's (`number | string | null`), not as this one's integer
    subject === null ? absent : load(subject as number);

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
} => {
    const workspacesOf = async (subject: number): Promise<number[]> => {
        const rows = await db
            .select({ id: memberships.workspaceId })
            .from(memberships)
            .where(eq(memberships.userId, subject));
        return rows.map(row => row.id);
    };
    const orgsAdministeredBy = async (subject: number): Promise<number[]> => {
        const rows = await db
            .select({ id: orgAdmins.orgId })
            .from(orgAdmins)
            .where(eq(orgAdmins.userId, subject));
        return rows.map(row => row.id);
    };
    const foldersSharedWith = async (subject: number, now: number): Promise<number[]> => {
        const unexpired = or(isNull(folderShares.expiresAt), gt(folderShares.expiresAt, now));
        const rows = await db
            .select({ id: folderShares.folderId })
            .from(folderShares)
            .where(and(eq(folderShares.userId, subject), unexpired));
        return rows.map(row => row.id);
    };
    const isSuspended = async (subject: number): Promise<boolean> => {
        const rows = await db
            .select({ suspended: users.suspended })
            .from(users)
            .where(eq(users.id, subject));
        return rows.some(row => row.suspended);
    };
    const orgAncestors = async (
        keys: readonly (number | null)[]
    ): Promise<(readonly number[])[]> => {
        const rows = await db
            .select({ id: orgClosure.descendantId, ancestorId: orgClosure.ancestorId })
            .from(orgClosure)
            .where(inArray(orgClosure.descendantId, keys.filter(isKey)));
        return ancestorsOf(keys, rows);
    };
    const folderAncestors = async (keys: readonly number[]): Promise<(readonly number[])[]> => {
        const rows = await db
            .select({ id: folderClosure.descendantId, ancestorId: folderClosure.ancestorId })
            .from(folderClosure)
            .where(inArray(folderClosure.descendantId, keys));
        return ancestorsOf(keys, rows);
    };
    const sharesOf = async (
        subject: number,
        keys: readonly number[]
    ): Promise<
        ({ readonly views: readonly string[]; readonly expiresAt: number | null } | null)[]
    > => {
        const rows = await db
            .select({
                id: docShares.documentId,
                views: docShares.views,
                expiresAt: docShares.expiresAt,
            })
            .from(docShares)
            .where(and(eq(docShares.userId, subject), inArray(docShares.documentId, keys)));
        return answerEach(
            keys,
            rows.map(({ id, views, expiresAt }) => [id, { views, expiresAt }]),
            null
        );
    };
    const legalHoldsOf = async (keys: readonly number[]): Promise<boolean[]> => {
        const rows = await db
            .select({ id: legalHolds.documentId })
            .from(legalHolds)
            .where(inArray(legalHolds.documentId, keys));
        return answerEach(
            keys,
            rows.map(row => [row.id, true]),
            false
        );
    };
    const foldersById = async (
        keys: readonly number[]
    ): Promise<readonly (Unchecked<FolderRow> | null)[]> => {
        const rows = await db.select().from(folders).where(inArray(folders.id, keys));
        return unchecked(
            answerEach(
                keys,
                rows.map(row => [row.id, row]),
                null
            )
        );
    };
    const documentsById = async (
        keys: readonly number[]
    ): Promise<readonly (Unchecked<DocumentRow> | null)[]> => {
        const rows = await db.select().from(documents).where(inArray(documents.id, keys));
        return unchecked(
            answerEach(
                keys,
                rows.map(row => [row.id, row]),
                null
            )
        );
    };

    return {
        sources: {
            facts: {
                memberWorkspaces: async ({ subject }) => forSubject(subject, [], workspacesOf),
                adminOrgs: async ({ subject }) => forSubject(subject, [], orgsAdministeredBy),
                sharedFolders: async ({ subject, now }) =>
                    forSubject(subject, [], async id => foldersSharedWith(id, now)),
                suspended: async ({ subject }) => forSubject(subject, false, isSuspended),
            },
            resources: {
                folder: {
                    load: async keys => foldersById(keys.map(key => key.id)),
                    facts: {
                        folderAncestors: async keys => folderAncestors(keys.map(key => key.id)),
                    },
                },
                document: {
                    load: async keys => documentsById(keys.map(key => key.id)),
                    facts: {
                        orgAncestors: async keys => orgAncestors(keys.map(key => key.orgId)),
                        recipientAncestors: async keys =>
                            orgAncestors(keys.map(key => key.recipientOrgId)),
                        // Every share of the subject's, expired or not: time is the rule's to judge, where the
                        // translator sees it too
                        share: async (keys, { subject }) =>
                            forSubject(
                                subject,
                                keys.map(() => null),
                                async id =>
                                    sharesOf(
                                        id,
                                        keys.map(key => key.id)
                                    )
                            ),
                        legalHold: async keys => legalHoldsOf(keys.map(key => key.id)),
                    },
                },
            },
        },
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
    };
};
