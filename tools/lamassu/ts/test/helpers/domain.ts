import type { PolicyDocument } from '#internal/lib/document.js';

/**
 * The example domain every test shares: workspaces inside an org hierarchy, folders and documents in workspaces,
 * documents shared across orgs with an expiry, a legal hold that hides a document's body, and attachments that are
 * visible when their document's body is. A service acting about a subject sees a document's envelope through the
 * subject's org too, but its body only as the author or a member. The share rules test `isNull` first, so a document
 * without a share is definitely not shared rather than unknown.
 */
export const domainDocument = {
    lamassu: '0.3',
    subject: 'string',
    facts: [
        { name: 'memberWorkspaces', type: 'set<string>' },
        { name: 'adminOrgs', type: 'set<string>' },
        { name: 'suspended', type: 'boolean' },
    ],
    resources: {
        folder: {
            key: ['id'],
            columns: { id: 'string', workspaceId: 'string', orgId: 'string', name: 'string' },
            immutable: ['workspaceId', 'orgId'],
            facts: [{ name: 'orgAncestors', key: ['orgId'], type: 'set<string>', relation: 'key' }],
            code: [],
            views: {
                envelope: {
                    columns: ['id', 'workspaceId', 'orgId', 'name'],
                    allow: [
                        {
                            name: 'member',
                            condition: {
                                in: [{ column: 'workspaceId' }, { fact: 'memberWorkspaces' }],
                            },
                            reason: 'not-a-member',
                        },
                        {
                            name: 'orgAdmin',
                            condition: {
                                intersects: [{ fact: 'orgAncestors' }, { fact: 'adminOrgs' }],
                            },
                        },
                    ],
                    deny: [
                        {
                            name: 'suspended',
                            condition: { eq: [{ fact: 'suspended' }, { literal: true }] },
                            reason: 'suspended',
                        },
                    ],
                    boundary: [
                        {
                            name: 'member',
                            condition: {
                                in: [{ column: 'workspaceId' }, { fact: 'memberWorkspaces' }],
                            },
                        },
                    ],
                },
            },
        },
        document: {
            key: ['id'],
            columns: {
                id: 'string',
                folderId: 'string?',
                workspaceId: 'string',
                orgId: 'string',
                title: 'string',
                body: 'string',
                createdBy: 'string',
                createdAt: 'timestamp',
                archivedAt: 'timestamp?',
            },
            immutable: ['workspaceId', 'orgId', 'createdBy', 'createdAt', 'folderId'],
            facts: [
                {
                    name: 'share',
                    key: ['id'],
                    relation: 'keyAndSubject',
                    type: {
                        fields: { views: 'set<string>', expiresAt: 'timestamp?' },
                        nullable: true,
                    },
                },
                { name: 'legalHold', key: ['id'], type: 'boolean', relation: 'key' },
                { name: 'orgAncestors', key: ['orgId'], type: 'set<string>', relation: 'key' },
            ],
            code: [],
            views: {
                envelope: {
                    columns: [
                        'id',
                        'title',
                        'folderId',
                        'workspaceId',
                        'orgId',
                        'createdBy',
                        'createdAt',
                    ],
                    allow: [
                        {
                            name: 'author',
                            condition: { eq: [{ column: 'createdBy' }, { context: 'subject' }] },
                        },
                        {
                            name: 'member',
                            condition: {
                                in: [{ column: 'workspaceId' }, { fact: 'memberWorkspaces' }],
                            },
                            reason: 'not-a-member',
                        },
                        {
                            name: 'shared',
                            condition: {
                                and: [
                                    { not: { isNull: { fact: 'share' } } },
                                    {
                                        in: [
                                            { literal: 'envelope' },
                                            { fact: 'share', field: 'views' },
                                        ],
                                    },
                                    {
                                        or: [
                                            { isNull: { fact: 'share', field: 'expiresAt' } },
                                            {
                                                gt: [
                                                    { fact: 'share', field: 'expiresAt' },
                                                    { context: 'now' },
                                                ],
                                            },
                                        ],
                                    },
                                ],
                            },
                        },
                        {
                            name: 'inVisibleFolder',
                            condition: { visible: { view: 'folder.envelope', via: ['folderId'] } },
                        },
                    ],
                    deny: [
                        {
                            name: 'suspended',
                            condition: { eq: [{ fact: 'suspended' }, { literal: true }] },
                            reason: 'suspended',
                        },
                    ],
                    boundary: [
                        {
                            name: 'author',
                            condition: { eq: [{ column: 'createdBy' }, { context: 'subject' }] },
                        },
                        {
                            name: 'member',
                            condition: {
                                in: [{ column: 'workspaceId' }, { fact: 'memberWorkspaces' }],
                            },
                        },
                        {
                            name: 'orgMember',
                            condition: {
                                intersects: [{ fact: 'orgAncestors' }, { fact: 'adminOrgs' }],
                            },
                        },
                    ],
                },
                body: {
                    columns: ['id', 'body'],
                    allow: [
                        {
                            name: 'author',
                            condition: { eq: [{ column: 'createdBy' }, { context: 'subject' }] },
                        },
                        {
                            name: 'member',
                            condition: {
                                in: [{ column: 'workspaceId' }, { fact: 'memberWorkspaces' }],
                            },
                        },
                        {
                            name: 'orgAdmin',
                            condition: {
                                intersects: [{ fact: 'orgAncestors' }, { fact: 'adminOrgs' }],
                            },
                        },
                        {
                            name: 'shared',
                            condition: {
                                and: [
                                    { not: { isNull: { fact: 'share' } } },
                                    {
                                        in: [
                                            { literal: 'body' },
                                            { fact: 'share', field: 'views' },
                                        ],
                                    },
                                    {
                                        or: [
                                            { isNull: { fact: 'share', field: 'expiresAt' } },
                                            {
                                                gt: [
                                                    { fact: 'share', field: 'expiresAt' },
                                                    { context: 'now' },
                                                ],
                                            },
                                        ],
                                    },
                                ],
                            },
                        },
                    ],
                    deny: [
                        {
                            name: 'legalHold',
                            condition: { eq: [{ fact: 'legalHold' }, { literal: true }] },
                            reason: 'legal-hold',
                        },
                        {
                            name: 'suspended',
                            condition: { eq: [{ fact: 'suspended' }, { literal: true }] },
                            reason: 'suspended',
                        },
                    ],
                    boundary: [
                        {
                            name: 'author',
                            condition: { eq: [{ column: 'createdBy' }, { context: 'subject' }] },
                        },
                        {
                            name: 'member',
                            condition: {
                                in: [{ column: 'workspaceId' }, { fact: 'memberWorkspaces' }],
                            },
                        },
                    ],
                },
            },
        },
        attachment: {
            key: ['id'],
            columns: { id: 'string', documentId: 'string', filename: 'string', malware: 'boolean' },
            immutable: ['documentId'],
            facts: [],
            code: [],
            views: {
                content: {
                    columns: ['id', 'documentId', 'filename'],
                    allow: [
                        {
                            name: 'documentBody',
                            condition: { visible: { view: 'document.body', via: ['documentId'] } },
                        },
                    ],
                    deny: [
                        {
                            name: 'malware',
                            condition: { eq: [{ column: 'malware' }, { literal: true }] },
                            reason: 'malware',
                        },
                    ],
                    boundary: [
                        {
                            name: 'documentBody',
                            condition: { visible: { view: 'document.body', via: ['documentId'] } },
                        },
                    ],
                },
            },
        },
    },
} as const satisfies PolicyDocument;

/**
 * A deep, mutable copy of a document, for tests that change one part of it.
 *
 * @param document - document to copy, the example domain by default
 * @returns a copy that shares nothing with `document`
 */
export const copyDocument = (document: unknown = domainDocument): Record<string, unknown> =>
    structuredClone(document) as Record<string, unknown>;
