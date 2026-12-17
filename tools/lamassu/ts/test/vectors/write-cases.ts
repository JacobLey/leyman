import type { Principal } from '#internal/lib/principal.js';
import type { VectorCase } from '#test/vectors/cases.js';
import { copyDocument } from '#test/helpers/domain.js';
import { setAt } from '#test/helpers/pointer.js';
import { writesDocument, writesWorld } from '#test/helpers/writes-domain.js';

/**
 * The write vectors (SPEC.md section 14): cases on the writes domain (`test/helpers/writes-domain.ts`), and policies
 * whose writes fail checking. Each case is one gate, and a gate is spent once it applies a write, so a case applies at
 * most one approval, last.
 */

type Row = Readonly<Record<string, unknown>>;

const changed = (document: unknown, changes: readonly (readonly [string, unknown])[]): unknown => {
    let copy = copyDocument(document);
    for (const [pointer, value] of changes) {
        copy = setAt(copy, pointer, value);
    }
    return copy;
};

const d1: Row = writesWorld.resources.document.rows[0]!;
const d3: Row = writesWorld.resources.document.rows[2]!;
const ada: Principal = { kind: 'user', id: 'ada' };

/**
 * A new draft of ada's in the folder f1 of her workspace, with the changes given.
 *
 * @param id - its id
 * @param changes - columns to set otherwise
 * @returns the row
 */
const newDocument = (id: string, changes: Row = {}): Row => ({
    id,
    folderId: 'f1',
    workspaceId: 'w1',
    orgId: 'acme',
    title: 'Notes',
    body: 'Draft',
    createdBy: 'ada',
    createdAt: 1000,
    archivedAt: null,
    status: 'draft',
    ...changes,
});

const shareOf = (documentId: string, grantee: string, grants: readonly string[]): Row => ({
    documentId,
    grantee,
    grants,
    expiresAt: null,
    grantedBy: 'ada',
});

const edit = (id: string, patch: Row, views: readonly string[] = []) => ({
    call: 'authorize' as const,
    resource: 'document',
    request: { op: 'edit', key: { id }, patch, views },
});

export const writeCases: readonly VectorCase[] = [
    {
        name: 'A member creates a draft in a folder they see, gets it back, and the gate is spent',
        policy: 'writes',
        world: writesWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'authorize',
                resource: 'document',
                request: {
                    op: 'create',
                    row: newDocument('d9'),
                    views: ['envelope'],
                    optional: ['body'],
                },
                expect: 'approved create d9',
            },
            { call: 'apply', returns: [newDocument('d9')], expect: 'ok' },
            {
                call: 'filter',
                resource: 'document',
                rows: [d1],
                views: ['envelope'],
                expect: { error: 'usage' },
            },
            { call: 'apply', returns: [newDocument('d9')], expect: { error: 'usage' } },
        ],
    },
    {
        name: 'A create is checked whole: its rule set, each reference, the view it must still read, and the views asked for',
        policy: 'writes',
        world: writesWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'authorize',
                resource: 'document',
                request: {
                    op: 'create',
                    row: newDocument('d9', {
                        folderId: 'f2',
                        workspaceId: 'w2',
                        createdBy: 'bob',
                    }),
                    views: ['envelope'],
                },
                expect: [
                    'forbidden',
                    'create deny:asSomeoneElse',
                    'reference:folderId no-allow',
                    'after:envelope no-allow',
                    'view:envelope no-allow',
                ],
            },
            {
                call: 'authorize',
                resource: 'document',
                request: {
                    op: 'create',
                    row: newDocument('d9', { folderId: null, status: 'published' }),
                    views: [],
                },
                expect: ['forbidden', 'create deny:notDraft'],
            },
            {
                call: 'authorize',
                resource: 'document',
                request: { op: 'create', row: newDocument('d9', { title: 5 }), views: [] },
                expect: 'invalid title',
            },
            {
                call: 'authorize',
                resource: 'document',
                request: { op: 'create', row: newDocument('d9', { color: 'red' }), views: [] },
                expect: 'invalid color',
            },
            {
                call: 'authorize',
                resource: 'document',
                request: { op: 'create', row: newDocument('d9'), views: [], key: { id: 'd9' } },
                expect: { error: 'usage' },
            },
            {
                call: 'authorize',
                resource: 'folder',
                request: { op: 'create', row: {}, views: [] },
                expect: { error: 'usage' },
            },
        ],
    },
    {
        name: 'Updates run their op rule set, then each group they change, references, and the view they must still read',
        policy: 'writes',
        world: writesWorld,
        principal: ada,
        now: 1000,
        calls: [
            { ...edit('d1', { title: 'Plan' }), expect: 'approved edit d1' },
            // D4 is archived and on legal hold
            {
                ...edit('d4', { title: 'Plan' }),
                expect: ['forbidden', 'update deny:legalHold', 'group:content deny:archived'],
            },
            // Ada can't target d2, so it is not found
            { ...edit('d2', { title: 'Plan' }), expect: 'not-found' },
            { ...edit('d9', { title: 'Plan' }), expect: 'not-found' },
            // Setting a column to its value changes no group
            {
                ...edit('d4', { title: 'Contract' }),
                expect: ['forbidden', 'update deny:legalHold'],
            },
            { ...edit('d1', { status: 'published' }), expect: 'invalid status' },
            { ...edit('d1', { id: 'd7' }), expect: 'invalid id' },
            { ...edit('d1', { title: null }), expect: 'invalid title' },
            {
                call: 'authorize',
                resource: 'document',
                request: { op: 'edit', key: { id: 'd1', title: 'x' }, patch: {}, views: [] },
                expect: { error: 'usage' },
            },
            {
                call: 'authorize',
                resource: 'document',
                request: {
                    op: 'publish',
                    key: { id: 'd1' },
                    patch: { status: 'published' },
                    views: [],
                },
                expect: 'approved publish d1',
            },
            {
                call: 'authorize',
                resource: 'document',
                request: {
                    op: 'publish',
                    key: { id: 'd1' },
                    patch: { status: 'archived' },
                    views: [],
                },
                expect: ['forbidden', 'transition:status no-transition'],
            },
            {
                call: 'authorize',
                resource: 'document',
                request: { op: 'move', key: { id: 'd1' }, patch: { folderId: 'f2' }, views: [] },
                expect: ['forbidden', 'reference:folderId no-allow'],
            },
            {
                call: 'authorize',
                resource: 'document',
                request: { op: 'handOff', key: { id: 'd1' }, patch: { folderId: null }, views: [] },
                expect: 'approved handOff d1',
            },
            {
                call: 'authorize',
                resource: 'document',
                request: { op: 'delete', key: { id: 'd1' } },
                expect: 'approved delete d1',
            },
            {
                call: 'authorize',
                resource: 'document',
                // Nothing could allow it, so its deny rules aren't loaded
                request: { op: 'delete', key: { id: 'd4' } },
                expect: ['forbidden', 'delete no-allow'],
            },
            {
                call: 'authorize',
                resource: 'document',
                request: { op: 'delete', key: { id: 'd4' }, views: [] },
                expect: { error: 'usage' },
            },
        ],
    },
    {
        name: 'An applied update hands the applier only the columns it changes, and returns the views asked for',
        policy: 'writes',
        world: writesWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                ...edit('d1', { title: 'Plan', body: 'Ship it' }, ['envelope']),
                expect: 'approved edit d1',
            },
            { call: 'apply', returns: [{ ...d1, title: 'Plan' }], expect: 'ok' },
        ],
    },
    {
        name: 'An applier that finds the row changed reports a conflict',
        policy: 'writes',
        world: writesWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'authorize',
                resource: 'document',
                request: { op: 'delete', key: { id: 'd1' } },
                expect: 'approved delete d1',
            },
            { call: 'apply', returns: [null], expect: 'conflict' },
        ],
    },
    {
        name: 'An applier that writes something other than the approval fails',
        policy: 'writes',
        world: writesWorld,
        principal: ada,
        now: 1000,
        calls: [
            { ...edit('d1', { title: 'Plan' }), expect: 'approved edit d1' },
            { call: 'apply', returns: [{ ...d1, title: 'Other' }], expect: { error: 'apply' } },
            { call: 'apply', returns: [], expect: { error: 'usage' } },
        ],
    },
    {
        name: 'An applier that returns too few rows fails',
        policy: 'writes',
        world: writesWorld,
        principal: ada,
        now: 1000,
        calls: [
            { ...edit('d1', { title: 'Plan' }), expect: 'approved edit d1' },
            { call: 'apply', returns: [], expect: { error: 'apply' } },
        ],
    },
    {
        name: 'A write of many rows approves all or nothing, or only those permitted, as the caller says',
        policy: 'writes',
        world: writesWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'authorizeMany',
                resource: 'document',
                request: {
                    op: 'edit',
                    keys: [{ id: 'd1' }, { id: 'd4' }],
                    patch: { title: 'Plan' },
                    views: [],
                    mode: 'all-or-nothing',
                },
                expect: ['forbidden', 'update deny:legalHold', 'group:content deny:archived'],
            },
            {
                call: 'authorizeMany',
                resource: 'document',
                request: {
                    op: 'edit',
                    keys: [{ id: 'd1' }, { id: 'd2' }],
                    patch: { title: 'Plan' },
                    views: [],
                    mode: 'all-or-nothing',
                },
                expect: 'not-found',
            },
            {
                call: 'authorizeMany',
                resource: 'document',
                request: {
                    op: 'edit',
                    keys: [{ id: 'd1' }, { id: 'd2' }, { id: 'd4' }],
                    patch: { title: 'Plan' },
                    views: [],
                    mode: 'permitted-only',
                },
                expect: 'approved edit d1, denied 2',
            },
            {
                call: 'authorizeMany',
                resource: 'document',
                request: {
                    op: 'create',
                    rows: [newDocument('d8'), newDocument('d9', { title: 5 })],
                    views: [],
                    mode: 'all-or-nothing',
                },
                expect: 'invalid title at 1',
            },
            {
                call: 'authorizeMany',
                resource: 'document',
                request: {
                    op: 'create',
                    rows: [newDocument('d9'), newDocument('d9')],
                    views: [],
                    mode: 'all-or-nothing',
                },
                expect: { error: 'usage' },
            },
            {
                call: 'authorizeMany',
                resource: 'document',
                request: { op: 'delete', keys: [{ id: 'd1' }] },
                expect: { error: 'usage' },
            },
            {
                call: 'authorizeMany',
                resource: 'document',
                request: {
                    op: 'create',
                    rows: [newDocument('d8'), newDocument('d9')],
                    views: ['envelope'],
                    mode: 'all-or-nothing',
                },
                expect: 'approved create d8 d9, denied 0',
            },
            { call: 'apply', returns: [newDocument('d8'), newDocument('d9')], expect: 'ok' },
        ],
    },
    {
        name: 'An upsert checks the reference it is scoped by first, then creates or updates',
        policy: 'writes',
        world: writesWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'authorize',
                resource: 'share',
                request: {
                    op: 'upsert',
                    row: shareOf('d1', 'cy', ['envelope']),
                    onConflict: { op: 'regrant', patch: { grants: ['envelope'] } },
                    views: [],
                },
                expect: 'approved create d1/cy',
            },
            {
                call: 'authorize',
                resource: 'share',
                request: {
                    op: 'upsert',
                    row: shareOf('d1', 'bob', ['envelope']),
                    onConflict: { op: 'regrant', patch: { grants: ['envelope', 'body'] } },
                    views: ['entry'],
                },
                expect: 'approved regrant d1/bob',
            },
            // Ada can't see d2, so whether it is shared with anyone isn't hers to learn
            {
                call: 'authorize',
                resource: 'share',
                request: {
                    op: 'upsert',
                    row: shareOf('d2', 'cy', ['envelope']),
                    onConflict: { op: 'regrant', patch: {} },
                    views: [],
                },
                expect: ['forbidden', 'reference:documentId no-allow'],
            },
            // Ada sees d3 through its share, but the share with cy is bob's
            {
                call: 'authorize',
                resource: 'share',
                request: {
                    op: 'upsert',
                    row: shareOf('d3', 'cy', ['envelope']),
                    onConflict: { op: 'regrant', patch: {} },
                    views: [],
                },
                expect: ['forbidden', 'target no-allow'],
            },
            {
                call: 'authorize',
                resource: 'share',
                request: {
                    op: 'upsert',
                    row: shareOf('d1', 'cy', ['envelope']),
                    onConflict: { op: 'delete' },
                    views: [],
                },
                expect: { error: 'usage' },
            },
            {
                call: 'authorize',
                resource: 'document',
                request: {
                    op: 'upsert',
                    row: newDocument('d9'),
                    onConflict: { op: 'edit', patch: {} },
                    views: [],
                },
                expect: { error: 'usage' },
            },
        ],
    },
    {
        name: 'A delegated principal writes only the ops in its scope, and reads back only the views in it',
        policy: 'writes',
        world: writesWorld,
        principal: {
            kind: 'delegated',
            user: 'ada',
            agent: 'assistant',
            scope: ['document.envelope', 'document.publish', 'folder.envelope'],
        },
        now: 1000,
        calls: [
            {
                ...edit('d1', { title: 'Plan' }),
                expect: ['forbidden', 'update outside-scope?', 'group:content outside-scope?'],
            },
            {
                call: 'authorize',
                resource: 'document',
                request: {
                    op: 'publish',
                    key: { id: 'd1' },
                    patch: { status: 'published' },
                    views: ['body'],
                },
                expect: ['forbidden', 'view:body outside-scope?'],
            },
            {
                call: 'authorize',
                resource: 'document',
                request: {
                    op: 'publish',
                    key: { id: 'd1' },
                    patch: { status: 'published' },
                    views: ['envelope'],
                    optional: ['body'],
                },
                expect: 'approved publish d1',
            },
        ],
    },
    {
        name: "A service writing about a user plays the user's allow rules, not the boundary rules its reads play",
        policy: 'writes',
        // Cy is a member of no workspace, but an admin of the org; d3's share with cy has expired
        world: {
            ...writesWorld,
            facts: { memberWorkspaces: [], adminOrgs: ['acme'], suspended: false },
        },
        principal: {
            kind: 'service',
            name: 'importer',
            about: 'cy',
            scope: ['document.envelope', 'document.edit', 'folder.envelope'],
        },
        now: 3000,
        calls: [
            // A boundary rule (an org member) lets the service read d3 about cy
            {
                call: 'filter',
                resource: 'document',
                rows: [d3],
                views: ['envelope'],
                expect: ['d3'],
            },
            // But cy's own allow rules don't, so the write doesn't find it
            { ...edit('d3', { title: 'Plan' }), expect: 'not-found' },
            // Cy may target d1 through its folder, and update it as an org admin, but not change its content
            { ...edit('d1', { title: 'Plan' }), expect: ['forbidden', 'group:content no-allow'] },
        ],
    },
    {
        name: 'An unbounded service writes unless a deny rule holds, and only along the transition table',
        policy: 'writes',
        world: writesWorld,
        principal: {
            kind: 'unbounded-service',
            name: 'archiver',
            reason: 'archives published documents',
            scope: ['document.envelope', 'document.publish'],
        },
        now: 1000,
        calls: [
            {
                call: 'authorize',
                resource: 'document',
                request: {
                    op: 'publish',
                    key: { id: 'd2' },
                    patch: { status: 'archived' },
                    views: [],
                },
                expect: 'approved publish d2',
            },
            {
                call: 'authorize',
                resource: 'document',
                request: {
                    op: 'publish',
                    key: { id: 'd4' },
                    patch: { status: 'draft' },
                    views: [],
                },
                expect: ['forbidden', 'update deny:legalHold', 'transition:status no-transition'],
            },
        ],
    },
    {
        name: 'A raw write is audited and spends the gate, and needs a reason',
        policy: 'writes',
        world: writesWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'unsafeRawWrite',
                resource: 'document',
                reason: ' ',
                value: 1,
                expect: { error: 'usage' },
            },
            {
                call: 'unsafeRawWrite',
                resource: 'document',
                reason: 'backfill',
                value: 3,
                expect: 3,
            },
            {
                call: 'unsafeRawWrite',
                resource: 'document',
                reason: 'backfill',
                value: 4,
                expect: { error: 'usage' },
            },
            { ...edit('d1', { title: 'Plan' }), expect: { error: 'usage' } },
        ],
        log: [],
    },
    {
        name: 'A move decides leaving on the row as it is, then entering on the row as it is left',
        policy: 'writes',
        // D2 is shared with ada, so she can target it
        world: {
            ...writesWorld,
            resources: {
                ...writesWorld.resources,
                document: {
                    ...writesWorld.resources.document,
                    facts: {
                        ...writesWorld.resources.document.facts,
                        share: writesWorld.resources.document.facts.share.map(share =>
                            share.key.id === 'd2'
                                ? { ...share, value: { views: ['envelope'], expiresAt: null } }
                                : share
                        ),
                    },
                },
            },
        },
        principal: ada,
        now: 1000,
        calls: [
            // Out of a folder she sees, into none: no reference to check
            {
                call: 'authorize',
                resource: 'document',
                request: { op: 'move', key: { id: 'd1' }, patch: { folderId: null }, views: [] },
                expect: 'approved move d1',
            },
            // D3 is in no folder, so she may take it out; it is in w2, so she may not put it anywhere
            {
                call: 'authorize',
                resource: 'document',
                request: { op: 'move', key: { id: 'd3' }, patch: { folderId: 'f1' }, views: [] },
                expect: ['forbidden', 'update no-allow', 'enter:placement no-allow'],
            },
            // D2 is in f2, which she can't see, so she may not take it out either
            {
                call: 'authorize',
                resource: 'document',
                request: { op: 'move', key: { id: 'd2' }, patch: { folderId: 'f1' }, views: [] },
                expect: [
                    'forbidden',
                    'update no-allow',
                    'leave:placement no-allow',
                    'enter:placement no-allow',
                ],
            },
        ],
    },
    {
        name: 'An update that changes nothing is approved, and its applier gets nothing to set',
        policy: 'writes',
        world: writesWorld,
        principal: ada,
        now: 1000,
        calls: [
            { ...edit('d1', { title: 'Roadmap' }), expect: 'approved edit d1' },
            { call: 'apply', returns: [d1], expect: 'ok' },
        ],
    },
    {
        name: 'A set column changes by its elements, and an upsert can be denied on its update',
        policy: 'writes',
        world: writesWorld,
        // Bob holds the share of d1 that ada granted him, so he can target it, but not change its grants
        principal: { kind: 'user', id: 'bob' },
        now: 1000,
        calls: [
            {
                call: 'authorize',
                resource: 'share',
                request: {
                    op: 'regrant',
                    key: { documentId: 'd1', grantee: 'bob' },
                    patch: { grants: ['body', 'envelope'] },
                    views: [],
                },
                expect: ['forbidden', 'group:access no-allow'],
            },
            {
                call: 'authorize',
                resource: 'share',
                request: {
                    op: 'upsert',
                    row: shareOf('d1', 'bob', ['envelope']),
                    onConflict: { op: 'regrant', patch: { grants: ['envelope', 'body'] } },
                    views: [],
                },
                expect: ['forbidden', 'group:access no-allow'],
            },
            // The same elements, once a duplicate is dropped: nothing changes, so the group isn't decided
            {
                call: 'authorize',
                resource: 'share',
                request: {
                    op: 'regrant',
                    key: { documentId: 'd1', grantee: 'bob' },
                    patch: { grants: ['envelope', 'envelope'] },
                    views: [],
                },
                expect: 'approved regrant d1/bob',
            },
            {
                call: 'apply',
                returns: [writesWorld.resources.share.rows[0]],
                expect: 'ok',
            },
        ],
    },
    {
        name: 'Creates of many rows approve only those permitted, when the caller asks',
        policy: 'writes',
        world: writesWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'authorizeMany',
                resource: 'document',
                request: {
                    op: 'create',
                    rows: [newDocument('d8'), newDocument('d9', { createdBy: 'bob' })],
                    views: ['envelope'],
                    mode: 'permitted-only',
                },
                expect: 'approved create d8, denied 1',
            },
            { call: 'apply', returns: [newDocument('d8')], expect: 'ok' },
        ],
    },
    {
        name: 'A service writes what the user it writes about may, and gets back what it may read',
        policy: 'writes',
        world: writesWorld,
        principal: {
            kind: 'service',
            name: 'importer',
            about: 'ada',
            scope: ['document.envelope', 'document.edit', 'folder.envelope'],
        },
        now: 1000,
        calls: [
            { ...edit('d1', { title: 'Plan' }, ['envelope']), expect: 'approved edit d1' },
            { call: 'apply', returns: [{ ...d1, title: 'Plan' }], expect: 'ok' },
        ],
    },
];

const writes = '/resources/document/writes';

/**
 * Policies whose writes fail checking (SPEC.md section 14.1), with where.
 */
export const invalidWritePolicies: readonly {
    readonly name: string;
    readonly policy: unknown;
    readonly path: string;
    readonly kind: 'meaning' | 'shape';
}[] = [
    {
        name: 'Writes without ops',
        policy: changed(writesDocument, [[`${writes}/ops`, undefined]]),
        kind: 'shape',
        path: writes,
    },
    {
        name: 'A transition table without transitions',
        policy: changed(writesDocument, [[`${writes}/groups/status/transitions`, []]]),
        kind: 'shape',
        path: `${writes}/groups/status/transitions`,
    },
    {
        name: 'A blank reason to lose sight of a row',
        policy: changed(writesDocument, [[`${writes}/ops/handOff/after/mayLoseVisibility`, ' ']]),
        kind: 'shape',
        path: `${writes}/ops/handOff/after/mayLoseVisibility`,
    },
    {
        name: 'A target that is not a view',
        policy: changed(writesDocument, [[`${writes}/target`, 'cover']]),
        kind: 'meaning',
        path: `${writes}/target`,
    },
    {
        name: 'A reference on a set',
        policy: changed(writesDocument, [
            ['/resources/share/writes/references/grants', { allow: [], deny: [] }],
        ]),
        kind: 'meaning',
        path: '/resources/share/writes/references/grants',
    },
    {
        name: 'A group changing an immutable column',
        policy: changed(writesDocument, [[`${writes}/groups/content/columns/3`, 'createdBy']]),
        kind: 'meaning',
        path: `${writes}/groups/content/columns/3`,
    },
    {
        name: 'A column in two groups, reported at the later group by name',
        policy: changed(writesDocument, [[`${writes}/groups/placement/columns/1`, 'title']]),
        kind: 'meaning',
        path: `${writes}/groups/placement/columns/1`,
    },
    {
        name: 'A column in no group',
        policy: changed(writesDocument, [[`${writes}/groups/content/columns/2`, undefined]]),
        kind: 'meaning',
        path: `${writes}/groups`,
    },
    {
        name: 'A transition table over two columns',
        policy: changed(writesDocument, [
            [`${writes}/groups/placement`, undefined],
            [`${writes}/ops/move/groups/0`, 'status'],
            [`${writes}/ops/handOff/groups/0`, 'status'],
            [`${writes}/groups/status/columns/1`, 'folderId'],
        ]),
        kind: 'meaning',
        path: `${writes}/groups/status/columns`,
    },
    {
        name: 'A transition table over a nullable column',
        policy: changed(writesDocument, [
            [`${writes}/groups/content/columns/2`, undefined],
            [
                `${writes}/groups/archive`,
                {
                    columns: ['archivedAt'],
                    transitions: [{ from: 1, to: 2, rules: { allow: [], deny: [] } }],
                },
            ],
        ]),
        kind: 'meaning',
        path: `${writes}/groups/archive/columns/0`,
    },
    {
        name: 'A transition from a value of another type',
        policy: changed(writesDocument, [[`${writes}/groups/status/transitions/1/from`, 1]]),
        kind: 'meaning',
        path: `${writes}/groups/status/transitions/1/from`,
    },
    {
        name: 'A transition that changes nothing',
        policy: changed(writesDocument, [
            [`${writes}/groups/status/transitions/2/to`, 'published'],
        ]),
        kind: 'meaning',
        path: `${writes}/groups/status/transitions/2`,
    },
    {
        name: 'A transition listed twice',
        policy: changed(writesDocument, [[`${writes}/groups/status/transitions/2/to`, 'archived']]),
        kind: 'meaning',
        path: `${writes}/groups/status/transitions/2`,
    },
    {
        name: 'An op named create',
        policy: changed(writesDocument, [
            [`${writes}/ops/create`, { groups: ['content'], after: { keepsVisible: 'envelope' } }],
        ]),
        kind: 'meaning',
        path: `${writes}/ops/create`,
    },
    {
        name: 'An op named like a view',
        policy: changed(writesDocument, [
            [`${writes}/ops/body`, { groups: ['content'], after: { keepsVisible: 'envelope' } }],
        ]),
        kind: 'meaning',
        path: `${writes}/ops/body`,
    },
    {
        name: 'An op changing a group that is not declared',
        policy: changed(writesDocument, [[`${writes}/ops/edit/groups/1`, 'tags']]),
        kind: 'meaning',
        path: `${writes}/ops/edit/groups/1`,
    },
    {
        name: 'An op that must read a view that is not declared',
        policy: changed(writesDocument, [[`${writes}/ops/edit/after/keepsVisible`, 'cover']]),
        kind: 'meaning',
        path: `${writes}/ops/edit/after/keepsVisible`,
    },
    {
        name: 'A view named delete on a written resource',
        policy: changed(writesDocument, [
            [
                '/resources/document/views/delete',
                { columns: ['id'], allow: [], deny: [], boundary: [] },
            ],
        ]),
        kind: 'meaning',
        path: writes,
    },
    {
        name: 'An upsert scoped by a column that is not a key column',
        policy: changed(writesDocument, [['/resources/share/writes/upsert/scopedBy', 'grantedBy']]),
        kind: 'meaning',
        path: '/resources/share/writes/upsert/scopedBy',
    },
    {
        name: 'An upsert scoped by a key column with no reference rules',
        policy: changed(writesDocument, [['/resources/share/writes/upsert/scopedBy', 'grantee']]),
        kind: 'meaning',
        path: '/resources/share/writes/upsert/scopedBy',
    },
    {
        name: 'Two deny rules of one rule set with one name',
        policy: changed(writesDocument, [
            [`${writes}/delete/deny/1`, { name: 'legalHold', condition: { const: false } }],
        ]),
        kind: 'meaning',
        path: `${writes}/delete/deny/1/name`,
    },
    {
        name: 'A create rule reading a value after an update',
        policy: changed(writesDocument, [
            [`${writes}/create/rules/deny/1/condition/ne/0`, { after: 'status' }],
        ]),
        kind: 'meaning',
        path: `${writes}/create/rules/deny/1/condition/ne/0`,
    },
    {
        name: 'An update rule reading a column after it that does not exist',
        policy: changed(writesDocument, [
            [`${writes}/update/deny/1/condition/eq/0`, { after: 'color' }],
        ]),
        kind: 'meaning',
        path: `${writes}/update/deny/1/condition/eq/0/after`,
    },
    {
        name: 'A write rule that does not type-check',
        policy: changed(writesDocument, [
            [`${writes}/delete/allow/0/condition/eq/1`, { literal: 1 }],
        ]),
        kind: 'meaning',
        path: `${writes}/delete/allow/0/condition/eq`,
    },
];

export { writesDocument };
