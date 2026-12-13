import type { PolicyDocument, RuleDocument } from '#internal/lib/document.js';
import { domainDocument } from '#test/helpers/domain.js';

const member = (): RuleDocument => ({
    name: 'member',
    condition: { in: [{ column: 'workspaceId' }, { fact: 'memberWorkspaces' }] },
    reason: 'not-a-member',
});
const author = (): RuleDocument => ({
    name: 'author',
    condition: { eq: [{ column: 'createdBy' }, { context: 'subject' }] },
});
const orgAdmin = (): RuleDocument => ({
    name: 'orgAdmin',
    condition: { intersects: [{ fact: 'orgAncestors' }, { fact: 'adminOrgs' }] },
});
const suspended = (): RuleDocument => ({
    name: 'suspended',
    condition: { eq: [{ fact: 'suspended' }, { literal: true }] },
    reason: 'suspended',
});
const legalHold = (): RuleDocument => ({
    name: 'legalHold',
    condition: { eq: [{ fact: 'legalHold' }, { literal: true }] },
    reason: 'legal-hold',
});
const seesFolder = (): RuleDocument => ({
    name: 'seesFolder',
    condition: {
        or: [
            { isNull: { column: 'folderId' } },
            { visible: { view: 'folder.envelope', via: ['folderId'] } },
        ],
    },
});
/**
 * A share grants at most what the granter holds: every view it lists, the granter can see on the document.
 *
 * @param views - the column (`column`) or the value after the update (`after`) holding the share's views
 * @returns the rule
 */
const ceiling = (views: 'after' | 'column'): RuleDocument => {
    const operand = views === 'after' ? { after: 'grants' } : { column: 'grants' };
    return {
        name: 'ceiling',
        condition: {
            and: [
                { visible: { view: 'document.envelope', via: ['documentId'] } },
                {
                    or: [
                        { not: { in: [{ literal: 'body' }, operand] } },
                        { visible: { view: 'document.body', via: ['documentId'] } },
                    ],
                },
            ],
        },
        reason: 'beyond-your-access',
    };
};

const { document } = domainDocument.resources;

/**
 * The example domain with writes, for every write test: the read domain, where a document's folder and status may
 * change and it may be shared.
 *
 * - Documents are created as drafts by a member, as themselves, in a folder they can see (the folder reference).
 * - `edit` changes the title and body (frozen once archived); `publish` moves the status through its transitions
 *   (draft to published, published to archived or back to draft, never out of archived); `move` files it in another
 *   folder the writer can see and must still read the document; `handOff` does the same, but may lose sight of it.
 * - Every update needs the writer to be the author, a member or an org admin, unless suspended or the document is on
 *   legal hold; a delete, the author, unless on legal hold.
 * - A share (document, grantee) grants envelope or body: the granter must hold every view it grants (the ceiling, the
 *   reference rule of `documentId`), on create, upsert and when `regrant` changes its views.
 */
export const writesDocument = {
    ...domainDocument,
    resources: {
        folder: domainDocument.resources.folder,
        attachment: domainDocument.resources.attachment,
        document: {
            ...document,
            columns: { ...document.columns, status: 'string' },
            immutable: ['workspaceId', 'orgId', 'createdBy', 'createdAt'],
            writes: {
                target: 'envelope',
                references: { folderId: { allow: [seesFolder()], deny: [] } },
                groups: {
                    content: {
                        columns: ['title', 'body', 'archivedAt'],
                        rules: {
                            allow: [author(), member()],
                            deny: [
                                {
                                    name: 'archived',
                                    condition: {
                                        eq: [{ column: 'status' }, { literal: 'archived' }],
                                    },
                                    reason: 'archived',
                                },
                            ],
                        },
                    },
                    placement: {
                        columns: ['folderId'],
                        leave: { allow: [seesFolder()], deny: [] },
                        enter: { allow: [member()], deny: [] },
                    },
                    status: {
                        columns: ['status'],
                        transitions: [
                            {
                                from: 'draft',
                                to: 'published',
                                rules: { allow: [author(), orgAdmin()], deny: [] },
                            },
                            {
                                from: 'published',
                                to: 'archived',
                                rules: { allow: [author(), orgAdmin()], deny: [] },
                            },
                            {
                                from: 'published',
                                to: 'draft',
                                rules: { allow: [author()], deny: [] },
                            },
                        ],
                    },
                },
                create: {
                    rules: {
                        allow: [member()],
                        deny: [
                            {
                                name: 'asSomeoneElse',
                                condition: {
                                    ne: [{ column: 'createdBy' }, { context: 'subject' }],
                                },
                            },
                            {
                                name: 'notDraft',
                                condition: { ne: [{ column: 'status' }, { literal: 'draft' }] },
                            },
                        ],
                    },
                    after: { mustRead: 'envelope' },
                },
                update: {
                    allow: [author(), member(), orgAdmin()],
                    deny: [legalHold(), suspended()],
                },
                delete: { allow: [author()], deny: [legalHold()] },
                ops: {
                    edit: { groups: ['content'], after: { mustRead: 'envelope' } },
                    publish: { groups: ['status'], after: { mustRead: 'envelope' } },
                    move: { groups: ['placement'], after: { mustRead: 'envelope' } },
                    handOff: {
                        groups: ['placement'],
                        after: { mayLoseVisibility: 'filing it where the writer may not see it' },
                    },
                },
            },
        },
        share: {
            key: ['documentId', 'grantee'],
            columns: {
                documentId: 'string',
                grantee: 'string',
                grants: 'set<string>',
                expiresAt: 'timestamp?',
                grantedBy: 'string',
            },
            immutable: ['grantedBy'],
            facts: [],
            code: [],
            views: {
                entry: {
                    columns: ['documentId', 'grantee', 'grants', 'expiresAt', 'grantedBy'],
                    allow: [
                        {
                            name: 'granter',
                            condition: { eq: [{ column: 'grantedBy' }, { context: 'subject' }] },
                        },
                        {
                            name: 'grantee',
                            condition: { eq: [{ column: 'grantee' }, { context: 'subject' }] },
                        },
                    ],
                    deny: [],
                    near: [],
                },
            },
            writes: {
                target: 'entry',
                references: { documentId: { allow: [ceiling('column')], deny: [] } },
                groups: {
                    access: {
                        columns: ['grants', 'expiresAt'],
                        rules: {
                            allow: [
                                {
                                    name: 'granter',
                                    condition: {
                                        eq: [{ column: 'grantedBy' }, { context: 'subject' }],
                                    },
                                },
                            ],
                            deny: [
                                {
                                    ...ceiling('after'),
                                    condition: { not: ceiling('after').condition },
                                },
                            ],
                        },
                    },
                },
                create: {
                    rules: {
                        allow: [
                            {
                                name: 'anyone',
                                condition: { const: true },
                            },
                        ],
                        deny: [
                            {
                                name: 'asSomeoneElse',
                                condition: {
                                    ne: [{ column: 'grantedBy' }, { context: 'subject' }],
                                },
                            },
                        ],
                    },
                    after: { mayLoseVisibility: "a granter needn't see the share they make" },
                },
                update: { allow: [{ name: 'anyone', condition: { const: true } }], deny: [] },
                delete: {
                    allow: [
                        {
                            name: 'granter',
                            condition: { eq: [{ column: 'grantedBy' }, { context: 'subject' }] },
                        },
                    ],
                    deny: [],
                },
                ops: { regrant: { groups: ['access'], after: { mustRead: 'entry' } } },
                upsert: { scopedBy: 'documentId' },
            },
        },
    },
} as const satisfies PolicyDocument;
