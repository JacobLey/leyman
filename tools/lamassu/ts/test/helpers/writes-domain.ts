import type { PolicyDocument, RuleDocument } from '#internal/lib/document.js';
import type { MemoryWorld } from '#internal/lib/memory.js';
import { domainDocument } from '#test/helpers/domain.js';
import { domainWorld } from '#test/helpers/world.js';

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
                    after: { keepsVisible: 'envelope' },
                },
                update: {
                    allow: [author(), member(), orgAdmin()],
                    deny: [legalHold(), suspended()],
                },
                delete: { allow: [author()], deny: [legalHold()] },
                ops: {
                    edit: { groups: ['content'], after: { keepsVisible: 'envelope' } },
                    publish: { groups: ['status'], after: { keepsVisible: 'envelope' } },
                    move: { groups: ['placement'], after: { keepsVisible: 'envelope' } },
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
                    boundary: [],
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
                ops: { regrant: { groups: ['access'], after: { keepsVisible: 'entry' } } },
                upsert: { scopedBy: 'documentId' },
            },
        },
    },
} as const satisfies PolicyDocument;

// The ids tests create documents with
const newIds = ['d8', 'd9'];

const statusOf: Readonly<Record<string, string>> = {
    d1: 'draft',
    d2: 'published',
    d3: 'published',
    d4: 'archived',
};

/**
 * Values for the writes domain: the read domain's, each document with a status (`d1` a draft of ada's in `w1`, `d4`
 * archived and on legal hold; `d8` and `d9` free for new documents), and shares: `d1` with bob and `d4` with bob, both granted by ada, and `d3` with cy,
 * granted by bob.
 */
export const writesWorld = {
    facts: domainWorld.facts,
    resources: {
        folder: domainWorld.resources.folder,
        attachment: domainWorld.resources.attachment,
        document: {
            rows: domainWorld.resources.document.rows.map(row => ({
                ...row,
                status: statusOf[row.id]!,
            })),
            // New documents have no share and no hold
            facts: {
                ...domainWorld.resources.document.facts,
                share: [
                    ...domainWorld.resources.document.facts.share,
                    ...newIds.map(id => ({ key: { id }, value: null })),
                ],
                legalHold: [
                    ...domainWorld.resources.document.facts.legalHold,
                    ...newIds.map(id => ({ key: { id }, value: false })),
                ],
            },
        },
        share: {
            rows: [
                {
                    documentId: 'd1',
                    grantee: 'bob',
                    grants: ['envelope'],
                    expiresAt: null,
                    grantedBy: 'ada',
                },
                {
                    documentId: 'd3',
                    grantee: 'cy',
                    grants: ['envelope'],
                    expiresAt: null,
                    grantedBy: 'bob',
                },
                {
                    documentId: 'd4',
                    grantee: 'bob',
                    grants: ['envelope'],
                    expiresAt: 5000,
                    grantedBy: 'ada',
                },
            ],
        },
    },
} satisfies MemoryWorld;
