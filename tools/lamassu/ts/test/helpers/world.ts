import type { MemoryWorld } from '#internal/lib/memory.js';
import type { Principal } from '#internal/lib/principal.js';
import * as fc from 'fast-check';

/**
 * Values for the example domain: org `acme` (under `holding`) with workspaces `w1` and `w2`, a folder in each, and
 * documents by `ada` and `bob`. `d3` is shared with the subject until `t = 2000` (loaders answer for the gate's subject), and `d4` is under a legal
 * hold.
 */
export const domainWorld = {
    facts: {
        memberWorkspaces: ['w1'],
        adminOrgs: [],
        suspended: false,
    },
    resources: {
        folder: {
            rows: [
                { id: 'f1', workspaceId: 'w1', orgId: 'acme', name: 'Plans' },
                { id: 'f2', workspaceId: 'w2', orgId: 'acme', name: 'Board' },
            ],
            facts: {
                orgAncestors: [{ key: { orgId: 'acme' }, value: ['acme', 'holding'] }],
            },
        },
        document: {
            rows: [
                {
                    id: 'd1',
                    folderId: 'f1',
                    workspaceId: 'w1',
                    orgId: 'acme',
                    title: 'Roadmap',
                    body: 'Ship it',
                    createdBy: 'ada',
                    createdAt: 1000,
                    archivedAt: null,
                },
                {
                    id: 'd2',
                    folderId: 'f2',
                    workspaceId: 'w2',
                    orgId: 'acme',
                    title: 'Minutes',
                    body: 'Quiet quarter',
                    createdBy: 'bob',
                    createdAt: 1000,
                    archivedAt: null,
                },
                {
                    id: 'd3',
                    folderId: null,
                    workspaceId: 'w2',
                    orgId: 'acme',
                    title: 'Pitch',
                    body: 'Numbers',
                    createdBy: 'bob',
                    createdAt: 1000,
                    archivedAt: null,
                },
                {
                    id: 'd4',
                    folderId: 'f1',
                    workspaceId: 'w1',
                    orgId: 'acme',
                    title: 'Contract',
                    body: 'Terms',
                    createdBy: 'bob',
                    createdAt: 1000,
                    archivedAt: 1500,
                },
            ],
            facts: {
                share: [
                    { key: { id: 'd1' }, value: null },
                    { key: { id: 'd2' }, value: null },
                    { key: { id: 'd3' }, value: { views: ['envelope', 'body'], expiresAt: 2000 } },
                    { key: { id: 'd4' }, value: null },
                ],
                legalHold: [
                    { key: { id: 'd1' }, value: false },
                    { key: { id: 'd2' }, value: false },
                    { key: { id: 'd3' }, value: false },
                    { key: { id: 'd4' }, value: true },
                ],
                orgAncestors: [{ key: { orgId: 'acme' }, value: ['acme', 'holding'] }],
            },
        },
        attachment: {
            rows: [
                { id: 'a1', documentId: 'd1', filename: 'plan.pdf', malware: false },
                { id: 'a2', documentId: 'd4', filename: 'terms.pdf', malware: false },
                { id: 'a3', documentId: 'd1', filename: 'evil.exe', malware: true },
            ],
        },
    },
} as const satisfies MemoryWorld;

const workspaces = ['w1', 'w2', 'w3'];
const users = ['ada', 'bob', 'cy'];
const viewIds = ['folder.envelope', 'document.envelope', 'document.body', 'attachment.content'];

/**
 * The views of each resource of the example domain.
 */
export const domainViews = {
    folder: ['envelope'],
    document: ['envelope', 'body'],
    attachment: ['content'],
} as const;

/**
 * A resource of the example domain.
 */
export type DomainResource = keyof typeof domainViews;

type Row = Readonly<Record<string, unknown>>;

/**
 * A random world of the example domain: its values, the rows of each resource, and which optional sources it leaves
 * out (a viewer or row fact is left out of `world`; a resource's `load` is listed in `withoutLoad`).
 */
export interface RandomWorld {
    readonly world: MemoryWorld;
    readonly rows: Readonly<Record<DomainResource, readonly Row[]>>;
    readonly withoutLoad: readonly DomainResource[];
}

const optional = <T>(arbitrary: fc.Arbitrary<T>): fc.Arbitrary<T | undefined> =>
    fc.option(arbitrary, { nil: undefined });

const timestamp = fc.integer({ min: 0, max: 3000 });

/**
 * Random worlds of the example domain: every row fact answers every key the rows can ask for, and folders and
 * documents are referenced that may not exist.
 */
export const randomWorld: fc.Arbitrary<RandomWorld> = fc
    .record({
        memberWorkspaces: optional(fc.subarray(workspaces)),
        adminOrgs: optional(fc.subarray(['acme', 'beta', 'holding'])),
        suspended: fc.constantFrom(false, false, false, true),
        folders: fc.array(
            fc.record({
                workspaceId: fc.constantFrom(...workspaces),
                orgId: fc.constantFrom('acme', 'beta'),
            }),
            { minLength: 1, maxLength: 3 }
        ),
        documents: fc.array(
            fc.record({
                folderId: fc.option(fc.constantFrom('f1', 'f2', 'f3', 'f4')),
                workspaceId: fc.constantFrom(...workspaces),
                orgId: fc.constantFrom('acme', 'beta'),
                createdBy: fc.constantFrom(...users),
                createdAt: timestamp,
                archivedAt: fc.option(timestamp),
                share: fc.option(
                    fc.record({
                        views: fc.subarray(['envelope', 'body']),
                        expiresAt: fc.option(timestamp),
                    })
                ),
                legalHold: fc.boolean(),
            }),
            { minLength: 1, maxLength: 4 }
        ),
        attachments: fc.array(
            fc.record({
                documentId: fc.constantFrom('d1', 'd2', 'd3', 'd4', 'd5'),
                malware: fc.constantFrom(false, false, true),
            }),
            { minLength: 1, maxLength: 3 }
        ),
        orgAncestors: fc.record({
            acme: fc.subarray(['acme', 'holding']),
            beta: fc.subarray(['beta', 'holding']),
        }),
        hasShare: fc.boolean(),
        hasDocumentOrgAncestors: fc.boolean(),
        hasFolderOrgAncestors: fc.boolean(),
        withoutLoad: fc.subarray(['folder', 'document'] as DomainResource[]),
    })
    .map(random => {
        const folders = random.folders.map((folder, index) => ({
            id: `f${index + 1}`,
            name: `Folder ${index + 1}`,
            ...folder,
        }));
        const documents = random.documents.map(
            ({ share: _share, legalHold: _legalHold, ...document }, index) => ({
                id: `d${index + 1}`,
                title: `Document ${index + 1}`,
                body: `Body ${index + 1}`,
                ...document,
            })
        );
        const attachments = random.attachments.map((attachment, index) => ({
            id: `a${index + 1}`,
            filename: `file${index + 1}.pdf`,
            ...attachment,
        }));
        const orgAncestors = [
            { key: { orgId: 'acme' }, value: random.orgAncestors.acme },
            { key: { orgId: 'beta' }, value: random.orgAncestors.beta },
        ];
        const documentIds = documents.map(({ id }) => ({ id }));
        const world: MemoryWorld = {
            facts: {
                suspended: random.suspended,
                ...(random.memberWorkspaces !== undefined && {
                    memberWorkspaces: random.memberWorkspaces,
                }),
                ...(random.adminOrgs !== undefined && { adminOrgs: random.adminOrgs }),
            },
            resources: {
                folder: {
                    rows: folders,
                    facts: random.hasFolderOrgAncestors ? { orgAncestors } : {},
                },
                document: {
                    rows: documents,
                    facts: {
                        legalHold: random.documents.map(({ legalHold }, index) => ({
                            key: documentIds[index]!,
                            value: legalHold,
                        })),
                        ...(random.hasShare && {
                            share: random.documents.map(({ share }, index) => ({
                                key: documentIds[index]!,
                                value: share,
                            })),
                        }),
                        ...(random.hasDocumentOrgAncestors && { orgAncestors }),
                    },
                },
                attachment: { rows: attachments },
            },
        };
        return {
            world,
            rows: { folder: folders, document: documents, attachment: attachments },
            withoutLoad: random.withoutLoad,
        };
    });

// Often every view, so that rules run, and otherwise any subset of them
const randomScope = fc.oneof(fc.constant(viewIds), fc.subarray(viewIds));

/**
 * Random principals of the example domain: a user, an agent acting for one, a service acting about one, or an
 * unbounded service, each with a random scope.
 */
export const randomPrincipal: fc.Arbitrary<Principal> = fc.oneof(
    fc.record({ kind: fc.constant('user'), id: fc.constantFrom(...users) }),
    fc.record({
        kind: fc.constant('delegated'),
        user: fc.constantFrom(...users),
        agent: fc.constant('assistant'),
        scope: randomScope,
    }),
    fc.record({
        kind: fc.constant('service'),
        name: fc.constant('mailer'),
        about: fc.constantFrom(...users),
        scope: randomScope,
    }),
    fc.record({
        kind: fc.constant('unbounded-service'),
        name: fc.constant('indexer'),
        reason: fc.constant('reindex'),
        scope: randomScope,
    })
);

/**
 * A random request: a resource, which of its rows to hand in (indexes, taken modulo the number of rows, so rows may
 * repeat), and a non-empty list of its views in random order.
 */
export const randomRequest: fc.Arbitrary<{
    readonly resource: DomainResource;
    readonly picks: readonly number[];
    readonly views: readonly string[];
}> = fc.constantFrom<DomainResource>('folder', 'document', 'attachment').chain(resource =>
    fc.record({
        resource: fc.constant(resource),
        picks: fc.array(fc.nat(), { minLength: 1, maxLength: 4 }),
        views: fc.shuffledSubarray([...domainViews[resource]], { minLength: 1 }),
    })
);

/**
 * The rows a random request hands in.
 *
 * @param random - the world, whose rows are picked from
 * @param request - which rows to pick
 * @param request.resource - the resource asked about
 * @param request.picks - indexes of its rows, taken modulo their number
 * @returns the rows, none when the resource has none
 */
export const pickRows = (
    random: RandomWorld,
    request: { readonly resource: DomainResource; readonly picks: readonly number[] }
): readonly Row[] => {
    const rows = random.rows[request.resource];
    return rows.length === 0 ? [] : request.picks.map(pick => rows[pick % rows.length]!);
};
