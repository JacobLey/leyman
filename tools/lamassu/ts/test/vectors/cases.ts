import type { MemoryWorld } from '#internal/lib/memory.js';
import type { Principal } from '#internal/lib/principal.js';
import { copyDocument, domainDocument } from '#test/helpers/domain.js';
import { setAt } from '#test/helpers/pointer.js';
import { domainWorld } from '#test/helpers/world.js';

/**
 * One call of a vector case, with what a person checked by hand about its result. The generator computes the full
 * result and fails when it disagrees with `expect`.
 */
export type VectorCall =
    | {
          readonly call: 'explain' | 'fromCopies';
          readonly resource: string;
          readonly rows: readonly Readonly<Record<string, unknown>>[];
          readonly views: readonly string[];
          readonly optional?: readonly string[];
          /**
           * For explain, each verdict as `id view decision decidedBy[:rule] tier`, with `deny?` for a denial on unknowns
           * (`definite: false`); for fromCopies, each row as `id allowed|denied|recheck`.
           */
          readonly expect: readonly string[] | { readonly error: string };
      }
    | {
          readonly call: 'filter' | 'require';
          readonly resource: string;
          readonly rows: readonly Readonly<Record<string, unknown>>[];
          /**
           * The views every returned row must be allowed: the call's `views` option.
           */
          readonly views: readonly string[];
          /**
           * The call's `optional` option.
           */
          readonly optional?: readonly string[];
          /**
           * The ids of the rows returned, or the error kind.
           */
          readonly expect: readonly string[] | { readonly error: string };
      }
    | {
          readonly call: 'read';
          readonly resource: string;
          readonly key: Readonly<Record<string, unknown>>;
          /**
           * The views every returned row must be allowed: the call's `views` option.
           */
          readonly views: readonly string[];
          /**
           * The call's `optional` option.
           */
          readonly optional?: readonly string[];
          /**
           * Whether the row was found.
           */
          readonly expect: boolean | { readonly error: string };
      }
    | {
          readonly call: 'unsafeBypass';
          readonly resource: string;
          readonly rows: readonly Readonly<Record<string, unknown>>[];
          readonly reason: unknown;
          /**
           * The ids of the rows returned, or the error kind.
           */
          readonly expect: readonly string[] | { readonly error: string };
      };

/**
 * A vector case, as written by hand.
 */
export interface VectorCase {
    readonly name: string;
    readonly policy: string;
    readonly world: MemoryWorld;
    readonly principal: Principal;
    readonly now: number;
    readonly calls: readonly VectorCall[];
    /**
     * The load log, when checked by hand.
     */
    readonly log?: readonly unknown[];
    /**
     * The error kind creating the gate fails with.
     */
    readonly createError?: string;
}

const withChange = (
    document: unknown,
    changes: readonly (readonly [string, unknown])[]
): unknown => {
    let copy = copyDocument(document);
    for (const [pointer, value] of changes) {
        copy = setAt(copy, pointer, value);
    }
    return copy;
};

const nullsPolicy = {
    lamassu: '0.1',
    subject: 'integer',
    facts: [],
    resources: {
        item: {
            key: ['id'],
            columns: { id: 'integer', label: 'string?', size: 'integer?', tags: 'set<string>?' },
            immutable: [],
            facts: [],
            code: [],
            views: {
                main: {
                    columns: ['id'],
                    allow: [
                        { name: 'neA', condition: { ne: [{ column: 'label' }, { literal: 'a' }] } },
                        {
                            name: 'notEqA',
                            condition: { not: { eq: [{ column: 'label' }, { literal: 'a' }] } },
                        },
                        { name: 'small', condition: { lt: [{ column: 'size' }, { literal: 3 }] } },
                        {
                            name: 'notSmall',
                            condition: { not: { lt: [{ column: 'size' }, { literal: 3 }] } },
                        },
                        {
                            name: 'tagged',
                            condition: { in: [{ literal: 'x' }, { column: 'tags' }] },
                        },
                        { name: 'noSize', condition: { isNull: { column: 'size' } } },
                        {
                            name: 'mine',
                            condition: { eq: [{ column: 'id' }, { context: 'subject' }] },
                        },
                    ],
                    deny: [],
                    near: [],
                },
            },
        },
    },
};

// An ethical wall: a memo's body is hidden from anyone who can see its matter, `clean` is allowed only to those who
// can't, and `home` is denied outside the viewer's home org. Each is where an unknown must deny, never allow.
const wallsPolicy = {
    lamassu: '0.1',
    subject: 'string',
    facts: [
        { name: 'memberOrgs', type: 'set<string>' },
        { name: 'homeOrg', type: 'string?' },
    ],
    resources: {
        matter: {
            key: ['id'],
            columns: { id: 'string', orgId: 'string' },
            immutable: [],
            facts: [],
            code: [],
            views: {
                record: {
                    columns: ['id', 'orgId'],
                    allow: [
                        {
                            name: 'member',
                            condition: { in: [{ column: 'orgId' }, { fact: 'memberOrgs' }] },
                        },
                    ],
                    deny: [],
                    near: [],
                },
            },
        },
        memo: {
            key: ['id'],
            columns: { id: 'string', matterId: 'string?', orgId: 'string', body: 'string' },
            immutable: ['matterId'],
            facts: [],
            code: [],
            views: {
                body: {
                    columns: ['id', 'body'],
                    allow: [{ name: 'anyone', condition: { const: true } }],
                    deny: [
                        {
                            name: 'walled',
                            condition: { visible: { view: 'matter.record', via: ['matterId'] } },
                            reason: 'ethical-wall',
                        },
                    ],
                    near: [],
                },
                clean: {
                    columns: ['id'],
                    allow: [
                        {
                            name: 'outsideWall',
                            condition: {
                                not: { visible: { view: 'matter.record', via: ['matterId'] } },
                            },
                        },
                    ],
                    deny: [],
                    near: [],
                },
                home: {
                    columns: ['id'],
                    allow: [{ name: 'anyone', condition: { const: true } }],
                    deny: [
                        {
                            name: 'foreign',
                            condition: { ne: [{ column: 'orgId' }, { fact: 'homeOrg' }] },
                        },
                    ],
                    near: [],
                },
            },
        },
    },
};

/**
 * Every policy the cases use, by id.
 */
export const policies: Readonly<Record<string, unknown>> = {
    domain: domainDocument,
    // The body is visible to whoever may see the envelope: a delegation to another view of the same row
    selfDelegation: withChange(domainDocument, [
        [
            '/resources/document/views/body/allow',
            [
                {
                    name: 'envelope',
                    condition: { visible: { view: 'document.envelope', via: ['id'] } },
                },
            ],
        ],
    ]),
    nulls: nullsPolicy,
    walls: wallsPolicy,
};

const documents = domainWorld.resources.document.rows;
const attachments = domainWorld.resources.attachment.rows;
const ada: Principal = { kind: 'user', id: 'ada' };
const memos = [
    { id: 'm1', matterId: 'x1', orgId: 'o1', body: 'Strategy' },
    { id: 'm2', matterId: null, orgId: 'o2', body: 'Lunch' },
];
const wallsWorld: MemoryWorld = {
    facts: { memberOrgs: ['o1'], homeOrg: 'o1' },
    resources: { matter: { rows: [{ id: 'x1', orgId: 'o1' }] }, memo: {} },
};
const agentOf = (scope: readonly string[]): Principal => ({
    kind: 'delegated',
    user: 'ada',
    agent: 'assistant',
    scope,
});
const both = { views: ['envelope'], optional: ['body'] } as const;

const worldWith = (changes: readonly (readonly [string, unknown])[]): MemoryWorld =>
    withChange(domainWorld, changes) as MemoryWorld;

const worldWithout = (world: MemoryWorld, pointer: string): MemoryWorld =>
    withChange(world, [[pointer, undefined]]) as MemoryWorld;

/**
 * The hand-written cases.
 */
export const cases: readonly VectorCase[] = [
    {
        name: 'A member sees their workspace, a share and their own documents, loading facts tier by tier',
        policy: 'domain',
        world: domainWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'filter',
                resource: 'document',
                rows: documents,
                ...both,
                expect: ['d1', 'd3', 'd4'],
            },
        ],
        log: [
            { fact: 'memberWorkspaces' },
            { fact: 'adminOrgs' },
            { fact: 'suspended' },
            { resource: 'document', fact: 'share', keys: [{ id: 'd2' }, { id: 'd3' }] },
            { resource: 'document', fact: 'orgAncestors', keys: [{ orgId: 'acme' }] },
            {
                resource: 'document',
                fact: 'legalHold',
                keys: [{ id: 'd1' }, { id: 'd3' }, { id: 'd4' }],
            },
            { resource: 'folder', keys: [{ id: 'f2' }] },
            { resource: 'folder', fact: 'orgAncestors', keys: [{ orgId: 'acme' }] },
        ],
    },
    {
        name: 'A row no allow rule can hold is decided before a fact only deny rules read, even one first by name',
        policy: 'domain',
        world: domainWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'filter',
                resource: 'document',
                rows: documents.slice(1, 3),
                views: ['body'],
                expect: ['d3'],
            },
        ],
        // The legal hold sorts before orgAncestors and share, and is declared before orgAncestors, but loads after
        // both, and only for d3: d2's last allow rule, orgAdmin, is false once orgAncestors loads
        log: [
            { fact: 'memberWorkspaces' },
            { fact: 'adminOrgs' },
            { fact: 'suspended' },
            { resource: 'document', fact: 'share', keys: [{ id: 'd2' }, { id: 'd3' }] },
            { resource: 'document', fact: 'orgAncestors', keys: [{ orgId: 'acme' }] },
            { resource: 'document', fact: 'legalHold', keys: [{ id: 'd3' }] },
        ],
    },
    {
        name: 'A second call is answered from the memo',
        policy: 'domain',
        world: domainWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'filter',
                resource: 'document',
                rows: documents.slice(0, 2),
                views: ['envelope'],
                expect: ['d1'],
            },
            {
                call: 'filter',
                resource: 'document',
                rows: documents.slice(0, 2),
                views: ['envelope'],
                expect: ['d1'],
            },
        ],
        log: [
            { fact: 'memberWorkspaces' },
            { fact: 'suspended' },
            { resource: 'document', fact: 'share', keys: [{ id: 'd2' }] },
            { resource: 'folder', keys: [{ id: 'f2' }] },
            { fact: 'adminOrgs' },
            { resource: 'folder', fact: 'orgAncestors', keys: [{ orgId: 'acme' }] },
        ],
    },
    {
        name: 'A deny rule overrides every allow rule',
        policy: 'domain',
        world: worldWith([['/facts/suspended', true]]),
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'filter',
                resource: 'document',
                rows: documents,
                views: ['envelope'],
                expect: [],
            },
            {
                call: 'explain',
                resource: 'document',
                rows: documents.slice(0, 1),
                views: ['envelope'],
                expect: ['d1 envelope deny deny:suspended 3'],
            },
        ],
    },
    {
        name: 'An expired share no longer allows',
        policy: 'domain',
        world: domainWorld,
        principal: ada,
        now: 2000,
        calls: [
            {
                call: 'filter',
                resource: 'document',
                rows: documents,
                views: ['envelope'],
                expect: ['d1', 'd4'],
            },
        ],
    },
    {
        name: 'A share without an expiry allows at any time',
        policy: 'domain',
        world: worldWith([['/resources/document/facts/share/2/value/expiresAt', null]]),
        principal: ada,
        now: 9_000_000_000_000,
        calls: [
            {
                call: 'filter',
                resource: 'document',
                rows: documents,
                views: ['envelope'],
                expect: ['d1', 'd3', 'd4'],
            },
        ],
    },
    {
        name: "An allow rule whose fact has no source is unknown, so it doesn't hold",
        policy: 'domain',
        world: worldWith([['/resources/document/facts/share', undefined]]),
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'explain',
                resource: 'document',
                rows: documents.slice(2, 3),
                views: ['envelope'],
                expect: ['d3 envelope deny? no-allow 1'],
            },
        ],
    },
    {
        name: 'A loader that leaves a key unanswered fails closed',
        policy: 'domain',
        world: worldWith([['/resources/document/facts/legalHold/2', undefined]]),
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'filter',
                resource: 'document',
                rows: documents,
                views: ['body'],
                expect: { error: 'loader' },
            },
        ],
    },
    {
        name: 'A gate without a source a deny rule reads refuses to start',
        policy: 'domain',
        world: worldWith([['/resources/document/facts/legalHold', undefined]]),
        principal: ada,
        now: 1000,
        calls: [],
        createError: 'usage',
    },
    {
        name: 'A legal hold hides the body, with its reason',
        policy: 'domain',
        world: domainWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'explain',
                resource: 'document',
                rows: documents,
                views: ['envelope', 'body'],
                expect: [
                    'd1 envelope allow allow:author 3',
                    'd1 body allow allow:author 6',
                    'd2 envelope deny no-allow 7',
                    'd2 body deny no-allow 5',
                    'd3 envelope allow allow:shared 4',
                    'd3 body allow allow:shared 6',
                    'd4 envelope allow allow:member 3',
                    'd4 body deny deny:legalHold 6',
                ],
            },
        ],
    },
    {
        name: 'Reading a row that is denied looks the same as reading one that does not exist',
        policy: 'domain',
        world: domainWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'read',
                resource: 'document',
                key: { id: 'd2' },
                views: ['envelope'],
                expect: false,
            },
            {
                call: 'read',
                resource: 'document',
                key: { id: 'd9' },
                views: ['envelope'],
                expect: false,
            },
            { call: 'read', resource: 'document', key: { id: 'd1' }, ...both, expect: true },
        ],
    },
    {
        name: 'require fails with the verdict of each denied row',
        policy: 'domain',
        world: domainWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'require',
                resource: 'document',
                rows: documents.slice(0, 2),
                views: ['envelope'],
                expect: { error: 'denied' },
            },
            {
                call: 'require',
                resource: 'document',
                rows: documents.slice(0, 1),
                ...both,
                expect: ['d1'],
            },
        ],
    },
    {
        name: "A delegated principal gets the user's rights within its scope, at every hop",
        policy: 'domain',
        world: worldWith([['/facts/memberWorkspaces', []]]),
        principal: {
            kind: 'delegated',
            user: 'ada',
            agent: 'assistant',
            scope: ['document.envelope', 'document.body'],
        },
        now: 1000,
        calls: [
            {
                call: 'explain',
                resource: 'document',
                rows: documents.slice(0, 2),
                views: ['envelope'],
                expect: ['d1 envelope allow allow:author 3', 'd2 envelope deny? no-allow 4'],
            },
            {
                call: 'filter',
                resource: 'attachment',
                rows: attachments,
                views: ['content'],
                expect: [],
            },
        ],
    },
    {
        name: 'A service acting about a subject uses near rules, and deny rules still apply',
        policy: 'domain',
        world: domainWorld,
        principal: {
            kind: 'service',
            name: 'digest',
            about: 'bob',
            scope: ['document.envelope', 'document.body'],
        },
        now: 1000,
        calls: [
            {
                call: 'explain',
                resource: 'document',
                rows: documents,
                views: ['body'],
                expect: [
                    'd1 body allow near:member 6',
                    'd2 body allow near:author 6',
                    'd3 body allow near:author 6',
                    'd4 body deny deny:legalHold 6',
                ],
            },
        ],
    },
    {
        name: 'An unbounded service sees every view in scope unless a deny rule holds, and is audited',
        policy: 'domain',
        world: domainWorld,
        principal: {
            kind: 'unbounded-service',
            name: 'indexer',
            reason: 'search index',
            scope: ['document.body'],
        },
        now: 1000,
        calls: [
            {
                call: 'filter',
                resource: 'document',
                rows: documents,
                views: ['body'],
                expect: ['d1', 'd2', 'd3'],
            },
            {
                call: 'filter',
                resource: 'document',
                rows: documents,
                views: ['envelope'],
                expect: [],
            },
        ],
    },
    {
        name: "An attachment is visible when its document's body is",
        policy: 'domain',
        world: domainWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'filter',
                resource: 'attachment',
                rows: attachments,
                views: ['content'],
                expect: ['a1'],
            },
        ],
    },
    {
        name: 'Copies are decided by copy-safe rules alone',
        policy: 'domain',
        world: domainWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'fromCopies',
                resource: 'document',
                rows: documents,
                views: ['envelope', 'body'],
                expect: ['d1 allowed', 'd2 denied', 'd3 allowed', 'd4 denied'],
            },
            {
                call: 'fromCopies',
                resource: 'attachment',
                rows: attachments,
                views: ['content'],
                expect: ['a1 recheck', 'a2 denied', 'a3 recheck'],
            },
            {
                call: 'fromCopies',
                resource: 'document',
                rows: documents,
                views: ['envelope'],
                optional: ['body'],
                expect: ['d1 allowed', 'd2 denied', 'd3 allowed', 'd4 allowed'],
            },
            {
                call: 'explain',
                resource: 'document',
                rows: [documents[3]],
                views: ['envelope'],
                optional: ['body'],
                expect: ['d4 envelope allow allow:member 3', 'd4 body deny deny:legalHold 6'],
            },
        ],
    },
    {
        name: 'A bypass returns the rows unchecked once audited, and needs a reason',
        policy: 'domain',
        world: domainWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'unsafeBypass',
                resource: 'document',
                rows: [documents[1], documents[3]],
                reason: 'migration',
                expect: ['d2', 'd4'],
            },
            {
                call: 'unsafeBypass',
                resource: 'document',
                rows: [documents[1]],
                reason: ' ',
                expect: { error: 'usage' },
            },
            {
                call: 'unsafeBypass',
                resource: 'document',
                rows: [{ title: 'no key' }],
                reason: 'migration',
                expect: { error: 'row' },
            },
        ],
        log: [],
    },
    {
        name: 'A delegation to another view of the same row uses the row at hand',
        policy: 'selfDelegation',
        world: domainWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'explain',
                resource: 'document',
                rows: documents,
                views: ['body'],
                expect: [
                    'd1 body allow allow:envelope 7',
                    'd2 body deny no-allow 7',
                    'd3 body allow allow:envelope 7',
                    'd4 body deny deny:legalHold 6',
                ],
            },
        ],
    },
    {
        name: 'A comparison with null is unknown, so it never allows, and isNull is the only test for null',
        policy: 'nulls',
        world: {},
        principal: { kind: 'user', id: 1 },
        now: 0,
        calls: [
            {
                call: 'explain',
                resource: 'item',
                rows: [
                    { id: 1, label: null, size: null, tags: null },
                    { id: 2, label: 'a', size: 5, tags: ['x'] },
                ],
                views: ['main'],
                expect: ['1 main allow allow:noSize 0', '2 main allow allow:notSmall 0'],
            },
        ],
    },
    {
        name: 'A deny rule that delegates holds when the view it delegates to is allowed',
        policy: 'walls',
        world: wallsWorld,
        principal: ada,
        now: 0,
        calls: [
            {
                call: 'explain',
                resource: 'memo',
                rows: memos,
                views: ['body', 'clean'],
                expect: [
                    'm1 body deny deny:walled 2',
                    'm1 clean deny no-allow 2',
                    // A null via value is definitely not visible, at every tier
                    'm2 body allow allow:anyone 0',
                    'm2 clean allow allow:outsideWall 0',
                ],
            },
        ],
    },
    {
        name: 'An agent whose scope lacks the view a deny rule delegates to is denied, not let through',
        policy: 'walls',
        world: wallsWorld,
        principal: agentOf(['memo.body', 'memo.clean']),
        now: 0,
        calls: [
            {
                call: 'explain',
                resource: 'memo',
                rows: memos,
                views: ['body', 'clean'],
                expect: [
                    'm1 body deny? deny:walled 0',
                    'm1 clean deny? no-allow 0',
                    'm2 body allow allow:anyone 0',
                    'm2 clean allow allow:outsideWall 0',
                ],
            },
        ],
        // A view outside scope is unknown without a load
        log: [],
    },
    {
        name: 'A missing optional source makes a delegated view unknown, so a deny rule reading it holds',
        policy: 'walls',
        world: worldWithout(wallsWorld, '/facts/memberOrgs'),
        principal: ada,
        now: 0,
        calls: [
            {
                call: 'filter',
                resource: 'memo',
                rows: memos,
                views: ['body'],
                expect: ['m2'],
            },
            {
                call: 'explain',
                resource: 'memo',
                rows: memos.slice(0, 1),
                views: ['body', 'clean'],
                expect: ['m1 body deny? deny:walled 2', 'm1 clean deny? no-allow 2'],
            },
        ],
    },
    {
        name: 'A deny rule with a null operand holds',
        policy: 'walls',
        world: { ...wallsWorld, facts: { memberOrgs: [], homeOrg: null } },
        principal: ada,
        now: 0,
        calls: [
            {
                call: 'explain',
                resource: 'memo',
                rows: memos,
                views: ['home'],
                expect: ['m1 home deny? deny:foreign 1', 'm2 home deny? deny:foreign 1'],
            },
        ],
    },
    {
        name: 'A deny rule with known operands holds only when its condition is true',
        policy: 'walls',
        world: wallsWorld,
        principal: ada,
        now: 0,
        calls: [
            {
                call: 'filter',
                resource: 'memo',
                rows: memos,
                views: ['home'],
                expect: ['m1'],
            },
        ],
    },
];

/**
 * Policies that fail checking, with where.
 */
export const invalidPolicies: readonly {
    readonly name: string;
    readonly policy: unknown;
    readonly path: string;
    readonly kind: 'meaning' | 'shape';
}[] = [
    {
        name: 'Another version',
        policy: withChange(domainDocument, [['/lamassu', '1.0']]),
        kind: 'shape',
        path: '/lamassu',
    },
    {
        name: 'A rule with two operators',
        policy: withChange(domainDocument, [
            ['/resources/folder/views/envelope/near/0/condition/const', true],
        ]),
        kind: 'shape',
        path: '/resources/folder/views/envelope/near/0/condition',
    },
    {
        name: 'A float literal',
        policy: withChange(domainDocument, [
            [
                '/resources/folder/views/envelope/near/0/condition',
                { eq: [{ column: 'id' }, { literal: 1.5 }] },
            ],
        ]),
        kind: 'shape',
        path: '/resources/folder/views/envelope/near/0/condition/eq/1/literal',
    },
    {
        name: 'An unknown column',
        policy: withChange(domainDocument, [
            [
                '/resources/folder/views/envelope/near/0/condition',
                { isNull: { column: 'parentId' } },
            ],
        ]),
        kind: 'meaning',
        path: '/resources/folder/views/envelope/near/0/condition/isNull/column',
    },
    {
        name: 'Ordering strings',
        policy: withChange(domainDocument, [
            [
                '/resources/folder/views/envelope/near/0/condition',
                { lt: [{ column: 'id' }, { column: 'name' }] },
            ],
        ]),
        kind: 'meaning',
        path: '/resources/folder/views/envelope/near/0/condition/lt',
    },
    {
        name: 'isNull of a value that is never null',
        policy: withChange(domainDocument, [
            ['/resources/folder/views/envelope/near/0/condition', { isNull: { column: 'id' } }],
        ]),
        kind: 'meaning',
        path: '/resources/folder/views/envelope/near/0/condition/isNull',
    },
    {
        name: 'A view without the key',
        policy: withChange(domainDocument, [
            ['/resources/folder/views/envelope/columns', ['name']],
        ]),
        kind: 'meaning',
        path: '/resources/folder/views/envelope/columns',
    },
    {
        name: 'A delegation cycle',
        policy: withChange(domainDocument, [
            [
                '/resources/folder/views/envelope/near/0/condition',
                { visible: { view: 'document.envelope', via: ['id'] } },
            ],
        ]),
        kind: 'meaning',
        // Resources are walked in code-unit order, so the cycle is reported at document, not folder
        path: '/resources/document/views/envelope',
    },
    {
        name: 'A code rule without an implementation',
        policy: withChange(domainDocument, [
            ['/resources/folder/code/0', { name: 'x', columns: [], facts: [] }],
        ]),
        kind: 'meaning',
        path: '/resources/folder/code/0',
    },
];
