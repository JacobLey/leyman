import type { DocumentRow } from '@leyman/demo-lamassu-documents';
import type { RelationRow } from 'lamassu/testing';

/**
 * The time every gate and loader runs at, in milliseconds. Shares expire an hour either side of it, or exactly at it.
 */
export const NOW = 1_800_000_000_000;
const HOUR = 3_600_000;

/**
 * Orgs by id, each with its parent: 1 above 2 above 3, 4 above 5, and 6 alone. Each org has one workspace, with the
 * org's id.
 */
const orgs = new Map<number, number | null>([
    [1, null],
    [2, 1],
    [3, 2],
    [4, null],
    [5, 4],
    [6, null],
]);

/**
 * The users, by name.
 */
export const users = {
    // A member of workspace 2, with a share of document 3
    ada: 1,
    // An admin of org 1, and so of 2 and 3
    bob: 2,
    // Shares of documents in workspace 6: active, expired, expiring now, for another view, or of an archived one
    cy: 3,
    // A share of folder 42, so 43 below it too, and an expired share of folder 61
    dee: 4,
    // Suspended, though a member of workspace 2, an admin of org 1 and holding a share
    eve: 5,
    // An admin of org 5, which documents 10 and 17 were sent to
    fay: 6,
    // The author of most documents, with no other rights
    gus: 7,
    // A share of folder 21 that expires exactly now, so nothing
    hal: 8,
} as const;

/**
 * Suspended users.
 */
export const suspended: ReadonlySet<number> = new Set([users.eve]);

/**
 * Each user's workspaces.
 */
export const memberships: readonly (readonly [user: number, workspace: number])[] = [
    [users.ada, 2],
    [users.eve, 2],
];

/**
 * The orgs each user administers.
 */
export const orgAdmins: readonly (readonly [user: number, org: number])[] = [
    [users.bob, 1],
    [users.eve, 1],
    [users.fay, 5],
];

/**
 * Folders by id, each with its workspace and parent.
 */
export const folders = new Map<
    number,
    { readonly workspaceId: number; readonly parentId: number | null }
>([
    [21, { workspaceId: 2, parentId: null }],
    [22, { workspaceId: 2, parentId: 21 }],
    [23, { workspaceId: 2, parentId: 22 }],
    [41, { workspaceId: 4, parentId: null }],
    [42, { workspaceId: 4, parentId: 41 }],
    [43, { workspaceId: 4, parentId: 42 }],
    [61, { workspaceId: 6, parentId: null }],
]);

/**
 * Folders shared with a user, until `expiresAt` (or for good).
 */
export const folderShares: readonly {
    readonly folderId: number;
    readonly userId: number;
    readonly expiresAt: number | null;
}[] = [
    { folderId: 42, userId: users.dee, expiresAt: null },
    { folderId: 61, userId: users.dee, expiresAt: NOW - HOUR },
    { folderId: 21, userId: users.hal, expiresAt: NOW },
];

interface DocumentSeed {
    readonly id: number;
    readonly workspaceId: number;
    readonly recipientOrgId?: number;
    readonly folderId?: number;
    readonly createdBy: number;
    readonly isArchived?: boolean;
    readonly title: string;
}

const documentSeeds: readonly DocumentSeed[] = [
    { id: 1, workspaceId: 1, createdBy: users.gus, title: 'Org charter' },
    { id: 2, workspaceId: 2, folderId: 21, createdBy: users.ada, title: 'Team plan' },
    { id: 3, workspaceId: 3, createdBy: users.gus, title: 'Sub-team budget' },
    {
        id: 4,
        workspaceId: 2,
        folderId: 23,
        createdBy: users.gus,
        isArchived: true,
        title: 'Old roadmap',
    },
    { id: 5, workspaceId: 2, folderId: 22, createdBy: users.gus, title: 'Contract under hold' },
    { id: 6, workspaceId: 4, folderId: 41, createdBy: users.gus, title: 'Board notes' },
    { id: 7, workspaceId: 4, folderId: 42, createdBy: users.gus, title: 'Design review' },
    { id: 8, workspaceId: 4, folderId: 43, createdBy: users.gus, title: 'Design appendix' },
    { id: 9, workspaceId: 5, createdBy: users.gus, title: 'Branch report' },
    {
        id: 10,
        workspaceId: 6,
        recipientOrgId: 5,
        folderId: 61,
        createdBy: users.gus,
        title: 'Invoice to branch',
    },
    {
        id: 11,
        workspaceId: 6,
        recipientOrgId: 3,
        createdBy: users.gus,
        title: 'Invoice to sub-team',
    },
    { id: 12, workspaceId: 6, createdBy: users.gus, title: 'Shared for good' },
    { id: 13, workspaceId: 6, createdBy: users.gus, title: 'Shared for an hour' },
    { id: 14, workspaceId: 6, createdBy: users.gus, title: 'Share expired' },
    { id: 15, workspaceId: 6, createdBy: users.gus, title: 'Shared for the body only' },
    { id: 16, workspaceId: 6, createdBy: users.gus, title: 'Share expiring now' },
    {
        id: 17,
        workspaceId: 6,
        recipientOrgId: 5,
        createdBy: users.gus,
        title: 'Invoice under hold',
    },
    {
        id: 18,
        workspaceId: 1,
        createdBy: users.gus,
        isArchived: true,
        title: 'Archived and shared',
    },
];

/**
 * Every document, as the gate reads it. Each workspace belongs to the org with its id, and later ids are newer.
 */
export const documentRows: readonly DocumentRow[] = documentSeeds.map(seed => ({
    id: seed.id,
    workspaceId: seed.workspaceId,
    orgId: seed.workspaceId,
    recipientOrgId: seed.recipientOrgId ?? null,
    folderId: seed.folderId ?? null,
    createdBy: seed.createdBy,
    createdAt: NOW - (100 - seed.id) * HOUR,
    archivedAt: seed.isArchived === true ? NOW - HOUR : null,
    title: seed.title,
}));

/**
 * Documents shared with a user for some views, until `expiresAt` (or for good).
 */
export const docShares: readonly {
    readonly documentId: number;
    readonly userId: number;
    readonly views: readonly string[];
    readonly expiresAt: number | null;
}[] = [
    { documentId: 3, userId: users.ada, views: ['envelope'], expiresAt: null },
    { documentId: 12, userId: users.cy, views: ['envelope', 'body'], expiresAt: null },
    { documentId: 13, userId: users.cy, views: ['envelope'], expiresAt: NOW + HOUR },
    { documentId: 14, userId: users.cy, views: ['envelope'], expiresAt: NOW - HOUR },
    { documentId: 15, userId: users.cy, views: ['body'], expiresAt: null },
    { documentId: 16, userId: users.cy, views: ['envelope'], expiresAt: NOW },
    { documentId: 18, userId: users.cy, views: ['envelope'], expiresAt: null },
    { documentId: 12, userId: users.eve, views: ['envelope'], expiresAt: null },
];

/**
 * Documents under a legal hold.
 */
export const legalHolds: ReadonlySet<number> = new Set([5, 17]);

/**
 * Each row of a tree with every row above it, itself included, as a closure table holds them.
 *
 * @param parents - each row's parent
 * @returns `[ancestor, descendant, depth]` for each pair, the depth 0 for a row and itself
 */
const closureOf = (
    parents: ReadonlyMap<number, number | null>
): (readonly [ancestor: number, descendant: number, depth: number])[] =>
    parents
        .keys()
        .flatMap(id => {
            const pairs: (readonly [number, number, number])[] = [];
            for (
                let ancestor: number | null = id;
                ancestor !== null;
                ancestor = parents.get(ancestor) ?? null
            ) {
                pairs.push([ancestor, id, pairs.length]);
            }
            return pairs;
        })
        .toArray();

/**
 * Every org's ancestors, itself included, as `org_closure` holds them.
 */
export const orgClosure = closureOf(orgs);

/**
 * Every folder's ancestors, itself included, as `folder_closure` holds them.
 */
export const folderClosure = closureOf(
    new Map([...folders].map(([id, folder]) => [id, folder.parentId]))
);

/**
 * The rows of each relational fact's relation, in the policy's terms, for `checkRelation`.
 */
export const relationRows = {
    folderAncestors: folderClosure.map(
        ([ancestor, descendant]): RelationRow => ({ key: { id: descendant }, element: ancestor })
    ),
    orgAncestors: orgClosure.map(
        ([ancestor, descendant]): RelationRow => ({ key: { orgId: descendant }, element: ancestor })
    ),
    recipientAncestors: orgClosure.map(
        ([ancestor, descendant]): RelationRow => ({
            key: { recipientOrgId: descendant },
            element: ancestor,
        })
    ),
    share: docShares.map(
        (share): RelationRow => ({
            key: { id: share.documentId },
            subject: share.userId,
            fields: { views: share.views, expiresAt: share.expiresAt },
        })
    ),
    legalHold: [...legalHolds].map((id): RelationRow => ({ key: { id } })),
    workspace: orgs
        .keys()
        .map((id): RelationRow => ({ key: { workspaceId: id }, fields: { orgId: id } }))
        .toArray(),
};

/**
 * Writes a value as an SQL literal: a string quoted, an array as `text[]`, anything else as JavaScript writes it.
 *
 * @param value - a string, a list of strings, a number, a boolean or `null`, as the seed holds
 * @returns the value as SQL
 */
const literal = (value: unknown): string => {
    if (Array.isArray(value)) {
        return `ARRAY[${value.map(item => literal(item)).join(', ')}]::text[]`;
    }
    return typeof value === 'string' ? `'${value.replaceAll("'", "''")}'` : String(value);
};

/**
 * Writes rows as one `INSERT`, with every value a literal.
 *
 * @param table - where the rows go
 * @param rows - each row's values, in the table's column order
 * @returns the statement
 */
const insert = (table: string, rows: readonly (readonly unknown[])[]): string => {
    const tuples = rows.map(row => `(${row.map(value => literal(value)).join(', ')})`);
    return `INSERT INTO ${table} VALUES ${tuples.join(', ')};`;
};

/**
 * The seed as SQL, run after `schema.sql` in the template every test clones.
 */
export const seedSql = [
    // Seeding writes documents outside any gate, so it names itself as the plan for its session
    "SET authz.plan = 'unsafe:seed';",
    insert(
        'orgs',
        [...orgs].map(([id, parent]) => [id, parent])
    ),
    insert('org_closure', orgClosure),
    insert(
        'workspaces',
        orgs
            .keys()
            .map(id => [id, id])
            .toArray()
    ),
    insert(
        'users',
        Object.values(users).map(id => [id, suspended.has(id)])
    ),
    insert('memberships', memberships),
    insert('org_admins', orgAdmins),
    insert(
        'folders',
        [...folders].map(([id, folder]) => [id, folder.workspaceId, folder.parentId])
    ),
    insert(
        'folder_closure',
        folderClosure.map(([ancestor, descendant]) => [ancestor, descendant])
    ),
    insert(
        'folder_shares',
        folderShares.map(share => [share.folderId, share.userId, share.expiresAt])
    ),
    insert(
        'documents',
        documentRows.map(row => [
            row.id,
            row.workspaceId,
            row.orgId,
            row.recipientOrgId,
            row.folderId,
            row.createdBy,
            row.createdAt,
            row.archivedAt,
            row.title,
        ])
    ),
    insert(
        'doc_shares',
        docShares.map(share => [share.documentId, share.userId, share.views, share.expiresAt])
    ),
    insert(
        'legal_holds',
        [...legalHolds].map(id => [id])
    ),
].join('\n');
