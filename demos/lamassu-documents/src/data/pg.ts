import type { CustomTypesConfig, Pool, QueryResultRow } from 'pg';
import type { DocumentRow, DocumentsData, FolderRow } from '#internal/lib/policy.js';
import { types } from 'pg';
import { unchecked } from 'lamassu';
import { answerEach } from '#internal/data/answer.js';
import { documentsTranslator } from '#internal/data/translator.js';

// Pg reads a bigint as a string, since it can exceed a JavaScript number. The bigints here are times in milliseconds
// and counts, well within one, and the gate compares numbers. Set per query, so the app's pool keeps its own parsers.
const readBigintAsNumber: CustomTypesConfig = {
    getTypeParser: (id, format) => {
        const parser: unknown =
            id === types.builtins.INT8 ? Number : types.getTypeParser(id, format);
        return parser;
    },
};

const documentColumns = [
    'id',
    'workspace_id AS "workspaceId"',
    'org_id AS "orgId"',
    'recipient_org_id AS "recipientOrgId"',
    'folder_id AS "folderId"',
    'created_by AS "createdBy"',
    'created_at AS "createdAt"',
    'archived_at AS "archivedAt"',
    'title',
].join(', ');

/**
 * The documents data module on the pg driver: every loader a plain parameterized query, one per batch of keys, and
 * candidates from the translator's `page` query. Rows are returned unchecked, so only the gate reads them.
 *
 * @param pool - the app's pool, which this never ends
 * @returns the sources, fetcher and count for the documents policy
 */
export const createPgDocuments = (pool: Pool): DocumentsData => {
    const query = async <Row extends QueryResultRow>(
        text: string,
        values: readonly unknown[]
    ): Promise<Row[]> => {
        const { rows } = await pool.query<Row>({
            text,
            values: [...values],
            types: readBigintAsNumber,
        });
        return rows;
    };
    const ids = async (text: string, values: readonly unknown[]): Promise<number[]> => {
        const rows = await query<{ id: number }>(text, values);
        return rows.map(row => row.id);
    };
    // A closure table holds each row with every ancestor, itself included: the set the relation gives for a key
    const ancestors =
        (text: string) =>
        async (keys: readonly (number | null)[]): Promise<readonly (readonly number[])[]> => {
            const rows = await query<{ id: number; ancestors: number[] }>(text, [keys]);
            return answerEach(
                keys,
                rows.map(row => [row.id, row.ancestors]),
                []
            );
        };
    const orgAncestors = ancestors(
        'SELECT descendant_id AS id, array_agg(ancestor_id) AS ancestors FROM org_closure WHERE descendant_id = ANY($1) GROUP BY descendant_id'
    );
    const folderAncestors = ancestors(
        'SELECT descendant_id AS id, array_agg(ancestor_id) AS ancestors FROM folder_closure WHERE descendant_id = ANY($1) GROUP BY descendant_id'
    );

    return {
        sources: {
            facts: {
                memberWorkspaces: async ({ subject }) =>
                    ids('SELECT workspace_id AS id FROM memberships WHERE user_id = $1', [subject]),
                adminOrgs: async ({ subject }) =>
                    ids('SELECT org_id AS id FROM org_admins WHERE user_id = $1', [subject]),
                sharedFolders: async ({ subject, now }) =>
                    ids(
                        'SELECT folder_id AS id FROM folder_shares WHERE user_id = $1 AND (expires_at IS NULL OR expires_at > $2)',
                        [subject, now]
                    ),
                // No row, as for an unbounded service's null subject, is not suspended
                suspended: async ({ subject }) => {
                    const [user] = await query<{ suspended: boolean }>(
                        'SELECT suspended FROM users WHERE id = $1',
                        [subject]
                    );
                    return user?.suspended ?? false;
                },
            },
            resources: {
                folder: {
                    load: async keys => {
                        const rows = await query<FolderRow>(
                            'SELECT id, workspace_id AS "workspaceId" FROM folders WHERE id = ANY($1)',
                            [keys.map(key => key.id)]
                        );
                        return unchecked(
                            answerEach(
                                keys.map(key => key.id),
                                rows.map(row => [row.id, row]),
                                null
                            )
                        );
                    },
                    facts: {
                        folderAncestors: async keys => folderAncestors(keys.map(key => key.id)),
                    },
                },
                document: {
                    load: async keys => {
                        const rows = await query<DocumentRow>(
                            `SELECT ${documentColumns} FROM documents WHERE id = ANY($1)`,
                            [keys.map(key => key.id)]
                        );
                        return unchecked(
                            answerEach(
                                keys.map(key => key.id),
                                rows.map(row => [row.id, row]),
                                null
                            )
                        );
                    },
                    facts: {
                        orgAncestors: async keys => orgAncestors(keys.map(key => key.orgId)),
                        recipientAncestors: async keys =>
                            orgAncestors(keys.map(key => key.recipientOrgId)),
                        // Every share of the subject's, expired or not: time is the rule's to judge, where the
                        // translator sees it too
                        share: async (keys, { subject }) => {
                            const rows = await query<{
                                id: number;
                                views: string[];
                                expiresAt: number | null;
                            }>(
                                'SELECT document_id AS id, views, expires_at AS "expiresAt" FROM doc_shares WHERE user_id = $1 AND document_id = ANY($2)',
                                [subject, keys.map(key => key.id)]
                            );
                            return answerEach(
                                keys.map(key => key.id),
                                rows.map(({ id, views, expiresAt }) => [id, { views, expiresAt }]),
                                null
                            );
                        },
                        legalHold: async keys => {
                            const rows = await query<{ id: number }>(
                                'SELECT document_id AS id FROM legal_holds WHERE document_id = ANY($1)',
                                [keys.map(key => key.id)]
                            );
                            return answerEach(
                                keys.map(key => key.id),
                                rows.map(row => [row.id, true]),
                                false
                            );
                        },
                    },
                },
            },
        },
        fetchDocuments: async ({ scope, after, limit }) => {
            const page = documentsTranslator.page(scope, { after, limit });
            return unchecked(await query<DocumentRow>(page.text, page.values));
        },
        countDocuments: async scope => {
            const count = documentsTranslator.count(scope);
            const rows = await query<{ count: number }>(count.text, count.values);
            return rows[0]!.count;
        },
    };
};
