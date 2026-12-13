import type { CandidateFetcher, Scope, Sources, TypesOfPolicy } from 'lamassu';
import { buildPolicy, defineSchema } from 'lamassu';

/**
 * The documents domain: who the subject belongs to (viewer facts, loaded once per request), and folders and documents
 * with the row facts their rules read. Every row fact is relational, read from a table on its key (and on the subject,
 * for a share), so each rule can also be written as SQL.
 */
export const documentsSchema = defineSchema({
    subject: 'integer',
    facts: {
        memberWorkspaces: 'set<integer>',
        adminOrgs: 'set<integer>',
        // Folders shared with the subject and not expired: a viewer fact may apply time itself, since the scope reads
        // the value the gate loaded
        sharedFolders: 'set<integer>',
        suspended: 'boolean',
    },
    resources: {
        folder: {
            key: 'id',
            columns: { id: 'integer', workspaceId: 'integer' },
            immutable: ['workspaceId'],
            facts: {
                // The folder and every folder above it
                folderAncestors: { key: 'id', type: 'set<integer>', relation: 'key' },
            },
            views: { envelope: ['id', 'workspaceId'] },
        },
        document: {
            key: 'id',
            columns: {
                id: 'integer',
                workspaceId: 'integer',
                orgId: 'integer',
                recipientOrgId: 'integer?',
                folderId: 'integer?',
                createdBy: 'integer',
                createdAt: 'timestamp',
                archivedAt: 'timestamp?',
                title: 'string',
            },
            immutable: ['workspaceId', 'orgId', 'recipientOrgId', 'createdBy', 'createdAt'],
            facts: {
                // The document's org and every org above it
                orgAncestors: { key: 'orgId', type: 'set<integer>', relation: 'key' },
                // The same for the org the document was sent to, if any
                recipientAncestors: {
                    key: 'recipientOrgId',
                    type: 'set<integer>',
                    relation: 'key',
                },
                // The subject's share of the document: the views it grants and when it expires
                share: {
                    key: 'id',
                    type: {
                        fields: { views: 'set<string>', expiresAt: 'timestamp?' },
                        nullable: true,
                    },
                    relation: 'keyAndSubject',
                },
                legalHold: { key: 'id', type: 'boolean', relation: 'key' },
            },
            views: {
                envelope: [
                    'id',
                    'title',
                    'workspaceId',
                    'orgId',
                    'recipientOrgId',
                    'folderId',
                    'createdBy',
                    'createdAt',
                ],
            },
        },
    },
});

/**
 * Who may see a folder or a document's envelope. A folder: members of its workspace, and anyone it (or a folder above
 * it) is shared with. A document: its author, members of its workspace, admins of its org or of the org it was sent to
 * (or of any org above either), anyone it is shared with for the envelope until the share expires, and anyone who may
 * see its folder. Nobody sees an archived document or one under a legal hold, and a suspended user sees nothing.
 */
export const documentsPolicy = buildPolicy(documentsSchema, {
    folder: $ => ({
        views: {
            envelope: {
                allow: [
                    $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces'))),
                    $.rule(
                        'sharedFolder',
                        $.intersects($.fact('folderAncestors'), $.fact('sharedFolders'))
                    ),
                ],
                deny: [$.rule('suspended', $.is($.fact('suspended')), { reason: 'suspended' })],
            },
        },
    }),
    document: $ => {
        // `isNull` first, so a document with no share is definitely not shared rather than unknown
        const withShare = $.not($.isNull($.fact('share')));
        const forEnvelope = $.in('envelope', $.field('share', 'views'));
        const expiresAt = $.field('share', 'expiresAt');
        const unexpired = $.or($.isNull(expiresAt), $.gt(expiresAt, $.now()));
        const archived = $.not($.isNull($.col('archivedAt')));
        return {
            views: {
                envelope: {
                    allow: [
                        $.rule('author', $.eq($.col('createdBy'), $.subject())),
                        $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces'))),
                        $.rule(
                            'orgAdmin',
                            $.intersects($.fact('orgAncestors'), $.fact('adminOrgs'))
                        ),
                        $.rule(
                            'recipientAdmin',
                            $.intersects($.fact('recipientAncestors'), $.fact('adminOrgs'))
                        ),
                        $.rule('shared', $.and(withShare, forEnvelope, unexpired)),
                        $.rule('inVisibleFolder', $.visible('folder.envelope', ['folderId'])),
                    ],
                    deny: [
                        $.rule('suspended', $.is($.fact('suspended')), { reason: 'suspended' }),
                        $.rule('archived', archived, { reason: 'archived' }),
                        $.rule('legalHold', $.is($.fact('legalHold')), { reason: 'legal-hold' }),
                    ],
                },
            },
        };
    },
});

/**
 * The policy's types, for loaders, fetchers and gates.
 */
export type DocumentsPolicy = TypesOfPolicy<typeof documentsPolicy>;

/**
 * A folder row, with the policy's column names.
 */
export type FolderRow = DocumentsPolicy['resources']['folder']['row'];

/**
 * A document row, with the policy's column names.
 */
export type DocumentRow = DocumentsPolicy['resources']['document']['row'];

/**
 * What a data module gives the app for the documents policy. Nothing in it holds a principal: each loader gets the
 * subject and `now` from the gate that calls it, so one module serves every request, and each request makes its own
 * gate from `sources`.
 */
export interface DocumentsData {
    /**
     * Viewer facts, row facts, and folders and documents by key, as `createGate` takes them.
     */
    readonly sources: Sources<DocumentsPolicy>;
    /**
     * Candidate documents for `gate.page` and `gate.countVisible`, selected by the scope, in key order.
     */
    readonly fetchDocuments: CandidateFetcher<DocumentsPolicy, 'document', DocumentRow>;
    /**
     * The number of documents in a scope, for `gate.countExact`.
     */
    readonly countDocuments: (scope: Scope) => Promise<number>;
}
