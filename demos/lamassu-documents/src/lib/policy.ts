import type { Applier, CandidateFetcher, Gate, Scope, Sources, TypesOfPolicy } from 'lamassu';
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
            // A document's folder is a row of its own, so filing a document there is checked against the folder too
            foreignKeys: ['folderId'],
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
                // The document's workspace, for the org it belongs to: a document's org is its workspace's
                workspace: {
                    key: 'workspaceId',
                    type: { fields: { orgId: 'integer' }, nullable: true },
                    relation: 'key',
                },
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
 *
 * Who may write a document, of those who see it: its author, members of its workspace and admins of its org (or of one
 * above) update it, the rest (sharees, and those who see its folder) only read it. Its author and members may rename
 * it, to anything but a blank title; members may file it in a folder they see; admins may archive it, after which
 * nobody sees it, and delete it. A member creates documents of their own in their workspace, and must see each. A new
 * document belongs to its workspace's org, since its org decides which admins see, archive and delete it, and is sent
 * to no org: no op sends a document, so a create can't either, or a member could put one in another org's list.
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
        const author = $.rule('author', $.eq($.col('createdBy'), $.subject()));
        const member = $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')));
        const orgAdmin = $.rule(
            'orgAdmin',
            $.intersects($.fact('orgAncestors'), $.fact('adminOrgs'))
        );
        const inOwnWorkspace = $.and(
            $.eq($.col('createdBy'), $.subject()),
            $.in($.col('workspaceId'), $.fact('memberWorkspaces'))
        );
        // Unknown, for a workspace that doesn't exist, which denies too
        const otherOrg = $.ne($.col('orgId'), $.field('workspace', 'orgId'));
        const sent = $.not($.isNull($.col('recipientOrgId')));
        return {
            views: {
                envelope: {
                    allow: [
                        author,
                        member,
                        orgAdmin,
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
            writes: {
                // A document the writer can't see is one it can't write: the gate reports it not found
                target: 'envelope',
                references: {
                    folderId: {
                        allow: [$.rule('seesFolder', $.visible('folder.envelope', ['folderId']))],
                    },
                },
                groups: {
                    content: {
                        columns: ['title'],
                        rules: {
                            allow: [author, member],
                            deny: [
                                $.rule('blankTitle', $.eq($.after('title'), ''), {
                                    reason: 'blank-title',
                                }),
                            ],
                        },
                    },
                    filing: { columns: ['folderId'], rules: { allow: [member] } },
                    archive: { columns: ['archivedAt'], rules: { allow: [orgAdmin] } },
                },
                create: {
                    rules: {
                        allow: [$.rule('ownInWorkspace', inOwnWorkspace)],
                        deny: [
                            $.rule('otherOrg', otherOrg, { reason: 'org-not-workspaces' }),
                            $.rule('sent', sent, { reason: 'sent-at-create' }),
                        ],
                    },
                    after: { keepsVisible: 'envelope' },
                },
                update: { allow: [author, member, orgAdmin] },
                delete: { allow: [orgAdmin] },
                ops: {
                    rename: { groups: ['content'], after: { keepsVisible: 'envelope' } },
                    file: { groups: ['filing'], after: { keepsVisible: 'envelope' } },
                    archive: { groups: ['archive'], after: { mayLoseVisibility: 'archived' } },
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
 * A document row in any encoding the gate takes: an integer may be a `bigint` and a timestamp a `Date`. An applier is
 * given the rows it writes as the app handed them in.
 */
export type DocumentInput = DocumentsPolicy['resources']['document']['input'];

/**
 * Newest first, as a page's `order`: by `createdAt` descending, then by id. A cursor of such a page holds the last
 * document's id and `createdAt`.
 */
export const newestFirst = [{ column: 'createdAt', direction: 'desc' }] as const;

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
     * Candidate documents for `gate.page` with `order: newestFirst`, selected by the scope, newest first.
     */
    readonly fetchNewest: CandidateFetcher<
        DocumentsPolicy,
        'document',
        DocumentRow,
        typeof newestFirst
    >;
    /**
     * The number of documents in a scope, for `gate.countExact`.
     */
    readonly countDocuments: (scope: Scope) => Promise<number>;
}

/**
 * What a write's transaction gives the app: sources that lock, an applier, and the one way to write around the gate.
 * Each data module runs a write in a transaction of its own and gives the callback one of these.
 *
 * @template Statement - the arguments of a raw write, in the module's own form of a statement
 */
export interface DocumentsWrite<Statement extends readonly unknown[]> {
    /**
     * The loaders, locking what they read. Make the write's gate from these: a gate keeps each row and fact it loads
     * and never loads it again, so a gate made earlier, on the pool's sources, would decide on what it read unlocked.
     */
    readonly sources: Sources<DocumentsPolicy>;
    /**
     * Writes an approval's rows on the transaction, each only if the row is still as the gate decided on it: a create
     * only inserts, and an update with nothing to set reads the row back. A row it finds changed, or a create's key
     * taken, makes the transaction roll back when the callback returns, so `apply`'s `conflict` writes nothing.
     */
    readonly applier: Applier<DocumentInput>;
    /**
     * Runs a statement that no approval covers, such as a backfill, through `gate.unsafeRawWrite`, so the gate's audit
     * sink records it with its reason. The tripwire lets it through with the reason as the plan.
     *
     * @returns the number of rows the statement changed, as the driver reports it
     */
    readonly unsafeRawWrite: (
        gate: Gate<DocumentsPolicy>,
        options: { readonly reason: string },
        ...statement: Statement
    ) => Promise<number | null>;
}
