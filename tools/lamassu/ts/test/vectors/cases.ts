import type { MemoryWorld } from '#internal/lib/memory.js';
import type { Principal } from '#internal/lib/principal.js';
import { copyDocument, domainDocument } from '#test/helpers/domain.js';
import { setAt } from '#test/helpers/pointer.js';
import { domainWorld } from '#test/helpers/world.js';
import { invalidWritePolicies, writeCases, writesDocument } from '#test/vectors/write-cases.js';

/**
 * What a paging call's fetcher does, with the fixed meanings of SPEC.md section 11: the world's rows of the resource,
 * in the world's order, are the fetcher's order.
 */
export type FetchBehavior = 'keys' | 'overfull' | 'repeat' | 'rows';

/**
 * A row that changes between a walk's fetches, as a concurrent update would change it: from the fetcher's `fetch`-th
 * call on (counting from 1), the row whose key columns equal `key` holds `set`'s values and comes last in the world's
 * order (SPEC.md section 11).
 */
export interface FetchMove {
    readonly fetch: number;
    readonly key: Readonly<Record<string, unknown>>;
    readonly set: Readonly<Record<string, unknown>>;
}

/**
 * One call of a vector case, with what a person checked by hand about its result. The generator computes the full
 * result and fails when it disagrees with `expect`.
 */
export type VectorCall =
    | {
          readonly call: 'apply';
          /**
           * What the applier returns. The call applies the case's last approval.
           */
          readonly returns: unknown;
          /**
           * `ok` or `conflict`, or the error kind.
           */
          readonly expect: 'conflict' | 'ok' | { readonly error: string };
      }
    | {
          readonly call: 'authorize' | 'authorizeMany';
          readonly resource: string;
          readonly request: unknown;
          /**
           * `approved <op> <keys>` (each key's values joined by `/`; for `authorizeMany`, then `, denied <count>`),
           * `not-found`, `invalid <column>` (then ` at <index>` for a row of `authorizeMany`), or `forbidden` and each
           * verdict as `check decidedBy[:rule]`, with `?` for a denial on unknowns; or the error kind.
           */
          readonly expect: string | readonly string[] | { readonly error: string };
      }
    | {
          readonly call: 'countExact';
          readonly resource: string;
          readonly views: readonly string[];
          /**
           * What the call's `count` function returns.
           */
          readonly count: unknown;
          /**
           * The count returned, or the error kind.
           */
          readonly expect: number | { readonly error: string };
      }
    | {
          readonly call: 'countVisible';
          readonly resource: string;
          readonly views: readonly string[];
          readonly fetch: FetchBehavior;
          readonly moves?: readonly FetchMove[];
          readonly after?: unknown;
          /**
           * Given only to test that a count refuses one.
           */
          readonly order?: unknown;
          readonly batchSize: unknown;
          readonly maxFetches: unknown;
          /**
           * The count and the next cursor, or the error kind.
           */
          readonly expect:
              | { readonly count: number; readonly nextCursor: unknown }
              | { readonly error: string };
      }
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
          readonly call: 'fromKeys';
          readonly resource: string;
          readonly keys: readonly unknown[];
          readonly views: readonly string[];
          readonly optional?: readonly string[];
          /**
           * The call's `mode`; left out to test that it is required.
           */
          readonly mode?: 'filter' | 'require';
          /**
           * The ids of the rows returned, or the error kind (`denied` in `require` mode).
           */
          readonly expect: readonly string[] | { readonly error: string };
      }
    | {
          readonly call: 'page';
          readonly resource: string;
          readonly views: readonly string[];
          readonly optional?: readonly string[];
          readonly fetch: FetchBehavior;
          readonly moves?: readonly FetchMove[];
          readonly limit: unknown;
          readonly after?: unknown;
          readonly order?: unknown;
          readonly batchSize?: unknown;
          readonly maxFetches: unknown;
          /**
           * The ids of the visible rows and the next cursor, or the error kind.
           */
          readonly expect:
              | { readonly error: string }
              | { readonly visible: readonly string[]; readonly nextCursor: unknown };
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
          readonly call: 'scope';
          readonly resource: string;
          readonly views: readonly string[];
          /**
           * The scope written out: `exact` or `widened`, then each branch, then the filter (see `renderScope`).
           */
          readonly expect: string | { readonly error: string };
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
      }
    | {
          readonly call: 'unsafeRawWrite' | 'unsafeUncheckedAggregate';
          readonly resource: string;
          readonly reason: unknown;
          /**
           * What the call's `run` (or `write`) function returns.
           */
          readonly value: unknown;
          /**
           * The value returned, or the error kind.
           */
          readonly expect: unknown;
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
    lamassu: '0.3',
    subject: 'integer',
    // No case gives limit a source, so a comparison with it is unknown, and with a null too
    facts: [{ name: 'limit', type: 'integer' }],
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
                        {
                            name: 'underLimit',
                            condition: { lt: [{ column: 'size' }, { fact: 'limit' }] },
                        },
                    ],
                    deny: [],
                    boundary: [],
                },
            },
        },
    },
};

// Integer sets: a column, a viewer fact and a literal, each handed in unsorted and with a duplicate somewhere
const setsPolicy = {
    lamassu: '0.3',
    subject: 'integer',
    facts: [{ name: 'myLevels', type: 'set<integer>' }],
    resources: {
        item: {
            key: ['id'],
            columns: { id: 'integer', levels: 'set<integer>', ranks: 'set<integer>' },
            immutable: [],
            facts: [],
            code: [],
            views: {
                main: {
                    columns: ['id', 'levels'],
                    allow: [
                        {
                            name: 'levelThree',
                            condition: { in: [{ literal: 3 }, { column: 'levels' }] },
                        },
                        {
                            name: 'sharedLevel',
                            condition: {
                                intersects: [{ column: 'levels' }, { fact: 'myLevels' }],
                            },
                        },
                    ],
                    deny: [
                        {
                            name: 'topRank',
                            condition: { intersects: [{ column: 'ranks' }, { literal: [2, 1] }] },
                        },
                    ],
                    boundary: [],
                },
            },
        },
    },
};

// An ethical wall: a memo's body is hidden from anyone who can see its matter, `clean` is allowed only to those who
// can't, and `home` is denied outside the viewer's home org. Each is where an unknown must deny, never allow.
const wallsPolicy = {
    lamassu: '0.3',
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
                    boundary: [],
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
                    boundary: [],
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
                    boundary: [],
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
                    boundary: [],
                },
            },
        },
    },
};

// Room bookings: a slot has a composite key (room, day), opens and closes at instants, and is frozen by a row fact
// keyed by the same two columns; a booking's detail is visible when its slot is open, through both key columns.
// Boundaries are inclusive at the opening (`le`) and exclusive at the closing (`gt`); a freeze holds from its instant
// on (`ge`), and a null freeze is no freeze because the deny rule tests isNull first.
const calendarPolicy = {
    lamassu: '0.3',
    subject: 'string',
    facts: [],
    resources: {
        slot: {
            key: ['roomId', 'day'],
            columns: {
                roomId: 'string',
                day: 'integer',
                opensAt: 'timestamp',
                closesAt: 'timestamp',
            },
            immutable: ['roomId', 'day'],
            facts: [{ name: 'frozenAt', key: ['roomId', 'day'], type: 'timestamp?' }],
            code: [],
            views: {
                open: {
                    columns: ['roomId', 'day', 'opensAt', 'closesAt'],
                    allow: [
                        {
                            name: 'inHours',
                            condition: {
                                and: [
                                    { le: [{ column: 'opensAt' }, { context: 'now' }] },
                                    { gt: [{ column: 'closesAt' }, { context: 'now' }] },
                                ],
                            },
                        },
                    ],
                    deny: [
                        {
                            name: 'frozen',
                            condition: {
                                and: [
                                    { not: { isNull: { fact: 'frozenAt' } } },
                                    { ge: [{ context: 'now' }, { fact: 'frozenAt' }] },
                                ],
                            },
                            reason: 'frozen',
                        },
                    ],
                    boundary: [],
                },
            },
        },
        booking: {
            key: ['id'],
            columns: { id: 'integer', roomId: 'string', day: 'integer', guest: 'string' },
            immutable: ['roomId', 'day'],
            facts: [],
            code: [],
            views: {
                detail: {
                    columns: ['id', 'guest'],
                    allow: [
                        {
                            name: 'slotOpen',
                            condition: { visible: { view: 'slot.open', via: ['roomId', 'day'] } },
                        },
                    ],
                    deny: [],
                    boundary: [],
                },
            },
        },
    },
};

// A note's body is hidden while its secret can be read. Each secret's read view is decided in the note's delegation,
// denied on unknowns, and then settles: s1 becomes definite through a deny rule, s2 because every allow rule is
// false, and S3 and s4 stay unknown. `title` is read by no rule.
const settlePolicy = {
    lamassu: '0.3',
    subject: 'string',
    facts: [],
    resources: {
        secret: {
            key: ['id'],
            columns: { id: 'string', title: 'string', level: 'integer?' },
            immutable: [],
            facts: [
                { name: 'hint', key: ['id'], type: 'boolean?' },
                { name: 'vetted', key: ['id'], type: 'boolean' },
                { name: 'locked', key: ['id'], type: 'boolean' },
            ],
            code: [],
            views: {
                read: {
                    columns: ['id', 'title'],
                    allow: [
                        {
                            name: 'hinted',
                            condition: { eq: [{ fact: 'hint' }, { literal: true }] },
                        },
                        {
                            name: 'vetted',
                            condition: { eq: [{ fact: 'vetted' }, { literal: true }] },
                        },
                    ],
                    deny: [
                        {
                            name: 'high',
                            condition: { gt: [{ column: 'level' }, { literal: 3 }] },
                            reason: 'classified',
                        },
                        {
                            name: 'locked',
                            condition: { eq: [{ fact: 'locked' }, { literal: true }] },
                            reason: 'locked',
                        },
                    ],
                    boundary: [],
                },
            },
        },
        note: {
            key: ['id'],
            columns: { id: 'string', secretId: 'string' },
            immutable: ['secretId'],
            facts: [],
            code: [],
            views: {
                body: {
                    columns: ['id'],
                    allow: [{ name: 'anyone', condition: { const: true } }],
                    deny: [
                        {
                            name: 'readsSecret',
                            condition: { visible: { view: 'secret.read', via: ['secretId'] } },
                        },
                    ],
                    boundary: [],
                },
            },
        },
    },
};

const codeRule = (name: string, columns: readonly string[], facts: readonly string[] = []) => ({
    name,
    columns,
    facts,
});

// Tickets decided by code rules with the fixed meanings of SPEC.md section 11, and comments that delegate to them
const codePolicy = {
    lamassu: '0.3',
    subject: 'string',
    facts: [{ name: 'vip', type: 'boolean' }],
    resources: {
        ticket: {
            key: ['id'],
            columns: { id: 'string', number: 'integer', size: 'integer?' },
            immutable: ['id', 'number'],
            facts: [],
            code: [
                codeRule('numberEven', ['number']),
                codeRule('sizeEven', ['size']),
                codeRule('boom', []),
                codeRule('isVip', [], ['vip']),
            ],
            views: {
                summary: {
                    columns: ['id', 'size'],
                    allow: [{ name: 'evenTicket', condition: { code: 'numberEven' } }],
                    deny: [{ name: 'oddSize', condition: { not: { code: 'sizeEven' } } }],
                    boundary: [],
                },
                risky: {
                    columns: ['id'],
                    allow: [{ name: 'explodes', condition: { code: 'boom' } }],
                    deny: [{ name: 'oddSize', condition: { not: { code: 'sizeEven' } } }],
                    boundary: [],
                },
                vipOnly: {
                    columns: ['id'],
                    allow: [{ name: 'forVip', condition: { code: 'isVip' } }],
                    deny: [],
                    boundary: [],
                },
            },
        },
        comment: {
            key: ['id'],
            columns: { id: 'string', ticketId: 'string' },
            immutable: [],
            facts: [],
            code: [],
            views: {
                text: {
                    columns: ['id'],
                    allow: [
                        {
                            name: 'onTicket',
                            condition: { visible: { view: 'ticket.summary', via: ['ticketId'] } },
                        },
                    ],
                    deny: [],
                    boundary: [],
                },
            },
        },
    },
};

const anyone = [{ name: 'anyone', condition: { const: true } }];
const via = (view: string) => ({ visible: { view, via: ['id'] } });
const plainView = (
    allow: readonly unknown[],
    deny: readonly unknown[] = [],
    boundary: readonly unknown[] = []
) => ({
    columns: ['id'],
    allow,
    deny,
    boundary,
});
const plainResource = (views: Readonly<Record<string, unknown>>) => ({
    key: ['id'],
    columns: { id: 'string' },
    immutable: [],
    facts: [],
    code: [],
    views,
});

// Only for its description: delegation edges are listed by source view, each view's targets in order of first
// appearance (deny, allow, boundary rules; each rule's delegations in tier order), not in the order a walk meets them
const edgesPolicy = {
    lamassu: '0.3',
    subject: 'string',
    facts: [],
    resources: {
        hub: plainResource({
            x: plainView(
                [{ name: 'self', condition: via('hub.y') }],
                [{ name: 'wall', condition: via('leaf.q') }]
            ),
            y: plainView(
                [{ name: 'either', condition: { or: [via('leaf.q'), via('spoke.z')] } }],
                [],
                [{ name: 'nearP', condition: via('leaf.p') }]
            ),
        }),
        leaf: plainResource({ p: plainView(anyone), q: plainView(anyone) }),
        spoke: plainResource({ z: plainView([{ name: 'viaLeaf', condition: via('leaf.p') }]) }),
    },
};

/**
 * What a code rule of the vectors does: SPEC.md section 11 fixes the meaning of each.
 */
export type CodeBehavior = 'even' | 'fact' | 'throw';

/**
 * Code rule behaviors by resource, then by code rule name.
 */
export type CodeMap = Readonly<Record<string, Readonly<Record<string, CodeBehavior>>>>;

/**
 * The code rules of each policy that has any, by policy id.
 */
export const codeRules: Readonly<Record<string, CodeMap>> = {
    code: { ticket: { numberEven: 'even', sizeEven: 'even', boom: 'throw', isVip: 'fact' } },
};

/**
 * Every policy the cases use, by id.
 */

/**
 * A view of a file that is denied when its two locks compare as given: held by someone, and held by the subject.
 *
 * @param operator - how a denied file's locks compare
 * @returns the view's document
 */
const lockedFile = (operator: 'eq' | 'ne') => ({
    columns: ['id'],
    allow: [{ name: 'anyone', condition: { const: true } }],
    deny: [
        {
            name: 'locks',
            condition: { [operator]: [{ fact: 'locked' }, { fact: 'lockedByMe' }] },
        },
    ],
    boundary: [],
});

/**
 * Row facts read from relations (SPEC.md, "Relational facts"), keyed by a nullable column and by the subject, beside
 * one that declares no relation, so its rule widens the scope.
 */
const relationsPolicy = {
    lamassu: '0.3',
    subject: 'integer',
    facts: [{ name: 'kinds', type: 'set<string>' }],
    resources: {
        org: {
            key: ['id'],
            columns: { id: 'integer', open: 'boolean' },
            immutable: [],
            facts: [],
            code: [],
            views: {
                main: {
                    columns: ['id'],
                    allow: [
                        {
                            name: 'open',
                            condition: { eq: [{ column: 'open' }, { literal: true }] },
                        },
                    ],
                    deny: [],
                    boundary: [],
                },
            },
        },
        doc: {
            key: ['id'],
            columns: { id: 'integer', orgId: 'integer?', ownerId: 'integer', kind: 'string?' },
            immutable: [],
            facts: [
                { name: 'orgAncestors', key: ['orgId'], type: 'set<integer>', relation: 'key' },
                {
                    name: 'grant',
                    key: ['id'],
                    type: { fields: { until: 'timestamp?' }, nullable: true },
                    relation: 'keyAndSubject',
                },
                { name: 'held', key: ['orgId'], type: 'boolean', relation: 'key' },
                { name: 'score', key: ['id'], type: 'integer' },
            ],
            code: [],
            views: {
                main: {
                    columns: ['id', 'kind'],
                    allow: [
                        {
                            name: 'owner',
                            condition: { eq: [{ column: 'ownerId' }, { context: 'subject' }] },
                        },
                        {
                            name: 'kind',
                            condition: { in: [{ column: 'kind' }, { fact: 'kinds' }] },
                        },
                        {
                            name: 'inOrg',
                            condition: { in: [{ literal: 1 }, { fact: 'orgAncestors' }] },
                        },
                        {
                            name: 'granted',
                            condition: {
                                and: [
                                    { not: { isNull: { fact: 'grant' } } },
                                    {
                                        or: [
                                            { isNull: { fact: 'grant', field: 'until' } },
                                            {
                                                gt: [
                                                    { fact: 'grant', field: 'until' },
                                                    { context: 'now' },
                                                ],
                                            },
                                        ],
                                    },
                                ],
                            },
                        },
                        {
                            name: 'openOrg',
                            condition: { visible: { view: 'org.main', via: ['orgId'] } },
                        },
                    ],
                    deny: [
                        { name: 'held', condition: { eq: [{ fact: 'held' }, { literal: true }] } },
                    ],
                    boundary: [
                        {
                            name: 'owner',
                            condition: { eq: [{ column: 'ownerId' }, { context: 'subject' }] },
                        },
                        { name: 'scored', condition: { gt: [{ fact: 'score' }, { literal: 5 }] } },
                    ],
                },
            },
        },
        // Two booleans, one of them matched on the subject, compared in a deny rule
        file: {
            key: ['id'],
            columns: { id: 'integer' },
            immutable: [],
            facts: [
                { name: 'locked', key: ['id'], type: 'boolean', relation: 'key' },
                { name: 'lockedByMe', key: ['id'], type: 'boolean', relation: 'keyAndSubject' },
            ],
            code: [],
            views: {
                writable: lockedFile('ne'),
                released: lockedFile('eq'),
            },
        },
    },
};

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
    sets: setsPolicy,
    walls: wallsPolicy,
    calendar: calendarPolicy,
    settle: settlePolicy,
    code: codePolicy,
    edges: edgesPolicy,
    relations: relationsPolicy,
    writes: writesDocument,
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

const slots = [
    { roomId: 'r1', day: 1, opensAt: 1000, closesAt: 2000 },
    { roomId: 'r1', day: 2, opensAt: 1000, closesAt: 2000 },
    { roomId: 'r2', day: 1, opensAt: 1500, closesAt: 3000 },
];
const calendarWorld: MemoryWorld = {
    resources: {
        slot: {
            rows: slots,
            facts: {
                frozenAt: [
                    { key: { roomId: 'r1', day: 1 }, value: null },
                    { key: { roomId: 'r1', day: 2 }, value: 1500 },
                    { key: { roomId: 'r2', day: 1 }, value: 2500 },
                ],
            },
        },
    },
};
const bookings = [
    { id: 1, roomId: 'r1', day: 1, guest: 'Ada' },
    { id: 2, roomId: 'r1', day: 2, guest: 'Bob' },
    { id: 3, roomId: 'r2', day: 1, guest: 'Cy' },
    { id: 4, roomId: 'r9', day: 1, guest: 'Dee' },
];

const secrets = [
    { id: 's1', title: 'Atlas', level: 1 },
    { id: 's2', title: 'Borealis', level: null },
    { id: 's3', title: 'Cygnus', level: null },
    { id: 's4', title: 'Draco', level: null },
];
const bySecret = (values: readonly unknown[]) =>
    secrets.map(({ id }, index) => ({ key: { id }, value: values[index] }));
const settleWorld: MemoryWorld = {
    resources: {
        secret: {
            rows: secrets,
            facts: {
                hint: bySecret([null, false, true, null]),
                vetted: bySecret([false, false, false, false]),
                locked: bySecret([true, false, false, false]),
            },
        },
    },
};
const notes = ['s1', 's2', 's3', 's4', 's9'].map((secretId, index) => ({
    id: `n${index + 1}`,
    secretId,
}));

const tickets = [
    { id: 't1', number: 1, size: 2 },
    { id: 't2', number: 2, size: 4 },
    { id: 't3', number: 4, size: 3 },
];
const comments = [
    { id: 'c1', ticketId: 't2' },
    { id: 'c2', ticketId: 't2' },
    { id: 'c3', ticketId: 't1' },
];

const worldWith = (changes: readonly (readonly [string, unknown])[]): MemoryWorld =>
    withChange(domainWorld, changes) as MemoryWorld;

const worldWithout = (world: MemoryWorld, pointer: string): MemoryWorld =>
    withChange(world, [[pointer, undefined]]) as MemoryWorld;

/**
 * The hand-written cases.
 */

const relationDocs = [
    { id: 1, orgId: 1, ownerId: 7, kind: 'a' },
    { id: 2, orgId: null, ownerId: 8, kind: null },
    { id: 3, orgId: 2, ownerId: 8, kind: 'b' },
];

const files = [{ id: 1 }, { id: 2 }, { id: 3 }];

const relationsWorld = {
    facts: { kinds: ['b'] },
    resources: {
        org: {
            rows: [
                { id: 1, open: false },
                { id: 2, open: true },
            ],
        },
        doc: {
            rows: relationDocs,
            facts: {
                orgAncestors: [
                    { key: { orgId: 1 }, value: [1] },
                    { key: { orgId: 2 }, value: [2] },
                ],
                grant: [
                    { key: { id: 1 }, value: null },
                    { key: { id: 2 }, value: { until: 2000 } },
                    { key: { id: 3 }, value: null },
                ],
                held: [
                    { key: { orgId: 1 }, value: false },
                    { key: { orgId: 2 }, value: false },
                ],
                score: [
                    { key: { id: 1 }, value: 1 },
                    { key: { id: 2 }, value: 9 },
                    { key: { id: 3 }, value: 1 },
                ],
            },
        },
        file: {
            rows: files,
            facts: {
                locked: [
                    { key: { id: 1 }, value: false },
                    { key: { id: 2 }, value: true },
                    { key: { id: 3 }, value: true },
                ],
                lockedByMe: [
                    { key: { id: 1 }, value: false },
                    { key: { id: 2 }, value: false },
                    { key: { id: 3 }, value: true },
                ],
            },
        },
    },
} as const;

const relationCases: readonly VectorCase[] = [
    {
        name: 'A relational fact keyed by a null column has its absent value, never asked of the loader',
        policy: 'relations',
        world: relationsWorld,
        principal: { kind: 'user', id: 9 },
        now: 1000,
        calls: [
            {
                call: 'explain',
                resource: 'doc',
                rows: relationDocs,
                views: ['main'],
                expect: [
                    '1 main allow allow:inOrg 5',
                    '2 main allow allow:granted 5',
                    '3 main allow allow:kind 5',
                ],
            },
        ],
        // Doc 2's orgId is null: orgAncestors is empty and held is false for it, without a load
        log: [
            { fact: 'kinds' },
            { resource: 'doc', fact: 'orgAncestors', keys: [{ orgId: 1 }, { orgId: 2 }] },
            { resource: 'doc', fact: 'grant', keys: [{ id: 1 }, { id: 2 }, { id: 3 }] },
            { resource: 'doc', fact: 'held', keys: [{ orgId: 1 }, { orgId: 2 }] },
            { resource: 'org', keys: [{ id: 1 }, { id: 2 }] },
        ],
    },
    {
        name: 'An unbounded service never asks for a fact matched on the subject, which it has none of',
        policy: 'relations',
        world: relationsWorld,
        principal: {
            kind: 'unbounded-service',
            name: 'indexer',
            reason: 'reindex',
            scope: ['doc.main', 'org.main'],
        },
        now: 1000,
        calls: [
            {
                call: 'explain',
                resource: 'doc',
                rows: relationDocs,
                views: ['main'],
                optional: [],
                expect: [
                    '1 main allow unbounded-service 5',
                    '2 main allow unbounded-service 5',
                    '3 main allow unbounded-service 5',
                ],
            },
            {
                call: 'scope',
                resource: 'doc',
                views: ['main'],
                expect: 'exact: true; no held[true]',
            },
        ],
        log: [{ resource: 'doc', fact: 'held', keys: [{ orgId: 1 }, { orgId: 2 }] }],
    },
    {
        name: "A user's scope reads relations, the delegated view, and widens at the fact with no relation",
        policy: 'relations',
        world: relationsWorld,
        principal: { kind: 'user', id: 9 },
        now: 1000,
        calls: [
            {
                call: 'scope',
                resource: 'doc',
                views: ['main'],
                expect: 'exact: ownerId = 9 | kind in ["b"] | some orgAncestors[@ = 1] | some grant[(@.until is null or @.until > 1000)] | orgId in org.main[open = true]; no held[true]',
            },
        ],
        log: [{ fact: 'kinds' }],
    },
    {
        name: "A service's scope reads its boundary rules, and widens at a fact with no relation",
        policy: 'relations',
        world: relationsWorld,
        principal: { kind: 'service', name: 'mailer', about: 8, scope: ['doc.main'] },
        now: 1000,
        calls: [
            {
                call: 'scope',
                resource: 'doc',
                views: ['main'],
                expect: 'widened: true; no held[true]',
            },
        ],
        log: [],
    },
    {
        name: "A scope with a delegation outside the principal's scope, and a missing viewer fact",
        policy: 'relations',
        world: { ...relationsWorld, facts: {} },
        principal: { kind: 'delegated', user: 9, agent: 'assistant', scope: ['doc.main'] },
        now: 3000,
        calls: [
            {
                call: 'scope',
                resource: 'doc',
                views: ['main'],
                expect: 'exact: ownerId = 9 | some orgAncestors[@ = 1] | some grant[(@.until is null or @.until > 3000)]; no held[true]',
            },
            { call: 'scope', resource: 'org', views: ['main'], expect: 'exact: nothing; false' },
        ],
        log: [],
    },
    {
        name: 'A boolean fact compared with one matched on the subject, which an unbounded service has none of',
        policy: 'relations',
        world: relationsWorld,
        principal: {
            kind: 'unbounded-service',
            name: 'indexer',
            reason: 'reindex',
            scope: ['file.writable', 'file.released'],
        },
        now: 1000,
        calls: [
            // The fact lockedByMe is false for every file, so the comparison reads locked alone, whichever way it goes
            {
                call: 'scope',
                resource: 'file',
                views: ['writable'],
                expect: 'exact: true; no locked[true]',
            },
            {
                call: 'scope',
                resource: 'file',
                views: ['released'],
                expect: 'exact: true; some locked[true]',
            },
            {
                call: 'explain',
                resource: 'file',
                rows: files,
                views: ['writable', 'released'],
                optional: [],
                expect: [
                    '1 writable allow unbounded-service 2',
                    '1 released deny deny:locks 2',
                    '2 writable deny deny:locks 2',
                    '2 released allow unbounded-service 2',
                    '3 writable deny deny:locks 2',
                    '3 released allow unbounded-service 2',
                ],
            },
        ],
        log: [{ resource: 'file', fact: 'locked', keys: [{ id: 1 }, { id: 2 }, { id: 3 }] }],
    },
    {
        name: "A user's scope widens where two row facts are compared, since both can match a row",
        policy: 'relations',
        world: relationsWorld,
        principal: { kind: 'user', id: 9 },
        now: 1000,
        calls: [
            {
                call: 'scope',
                resource: 'file',
                views: ['writable'],
                expect: 'widened: true; true',
            },
        ],
        log: [],
    },
];

const envelope = { resource: 'document', views: ['envelope'] } as const;

// Pages and counts (SPEC.md section 7.7) over a fetcher of the world's rows: ada sees d1, d3 and d4
const pagingCases: readonly VectorCase[] = [
    {
        name: 'Pages and counts over a fetcher, with plain cursors',
        policy: 'domain',
        world: domainWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                limit: 2,
                maxFetches: 5,
                expect: { visible: ['d1', 'd3'], nextCursor: { id: 'd3' } },
            },
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                limit: 2,
                after: { id: 'd3' },
                maxFetches: 5,
                expect: { visible: ['d4'], nextCursor: null },
            },
            {
                ...envelope,
                call: 'page',
                fetch: 'keys',
                limit: 2,
                maxFetches: 5,
                expect: { visible: ['d1', 'd3'], nextCursor: { id: 'd3' } },
            },
            // The fetches run out before the page is full: a short page with a cursor
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                limit: 3,
                batchSize: 1,
                maxFetches: 2,
                expect: { visible: ['d1'], nextCursor: { id: 'd2' } },
            },
            {
                ...envelope,
                call: 'countVisible',
                fetch: 'rows',
                batchSize: 3,
                maxFetches: 5,
                expect: { count: 3, nextCursor: null },
            },
            {
                ...envelope,
                call: 'countVisible',
                fetch: 'keys',
                batchSize: 1,
                maxFetches: 2,
                expect: { count: 1, nextCursor: { id: 'd2' } },
            },
            // A count goes on past a candidate it doesn't count: one that starts on d2, one whose first batch ends on
            // it, and one whose fetches run out on it
            {
                ...envelope,
                call: 'countVisible',
                fetch: 'rows',
                after: { id: 'd1' },
                batchSize: 3,
                maxFetches: 5,
                expect: { count: 2, nextCursor: null },
            },
            {
                ...envelope,
                call: 'countVisible',
                fetch: 'rows',
                batchSize: 2,
                maxFetches: 5,
                expect: { count: 3, nextCursor: null },
            },
            {
                ...envelope,
                call: 'countVisible',
                fetch: 'rows',
                batchSize: 2,
                maxFetches: 1,
                expect: { count: 1, nextCursor: { id: 'd2' } },
            },
            {
                ...envelope,
                call: 'countVisible',
                fetch: 'keys',
                after: { id: 'd1' },
                batchSize: 1,
                maxFetches: 3,
                expect: { count: 2, nextCursor: { id: 'd4' } },
            },
            // A fetcher that hands back a key again, or more than asked for, is a loader error
            {
                ...envelope,
                call: 'page',
                fetch: 'repeat',
                limit: 2,
                maxFetches: 5,
                expect: { error: 'loader' },
            },
            {
                ...envelope,
                call: 'page',
                fetch: 'overfull',
                limit: 1,
                maxFetches: 5,
                expect: { error: 'loader' },
            },
            // A cursor of the wrong type, and fetch counts that aren't positive integers
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                limit: 2,
                after: { id: 5 },
                maxFetches: 5,
                expect: { error: 'usage' },
            },
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                limit: 2,
                maxFetches: 0,
                expect: { error: 'usage' },
            },
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                limit: 0,
                maxFetches: 5,
                expect: { error: 'usage' },
            },
            { ...envelope, call: 'countExact', count: 3, expect: 3 },
            { ...envelope, call: 'countExact', count: -1, expect: { error: 'loader' } },
            {
                call: 'unsafeUncheckedAggregate',
                resource: 'document',
                reason: 'monthly totals',
                value: 42,
                expect: 42,
            },
            {
                call: 'unsafeUncheckedAggregate',
                resource: 'document',
                reason: ' ',
                value: 42,
                expect: { error: 'usage' },
            },
        ],
    },
    {
        name: 'A count and a page over rows the principal sees none of',
        policy: 'domain',
        // Cy is a member of nothing, and d3's share has expired
        world: { ...domainWorld, facts: { ...domainWorld.facts, memberWorkspaces: [] } },
        principal: { kind: 'user', id: 'cy' },
        now: 3000,
        calls: [
            {
                ...envelope,
                call: 'countVisible',
                fetch: 'rows',
                batchSize: 2,
                maxFetches: 5,
                expect: { count: 0, nextCursor: null },
            },
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                limit: 2,
                maxFetches: 5,
                expect: { visible: [], nextCursor: null },
            },
        ],
    },
    {
        name: "A fetcher's row that isn't valid is a row error, and a loaded one a loader error",
        policy: 'domain',
        world: {
            ...domainWorld,
            resources: {
                ...domainWorld.resources,
                document: {
                    ...domainWorld.resources.document,
                    rows: domainWorld.resources.document.rows.map(row =>
                        row.id === 'd2' ? { ...row, title: 5 } : row
                    ),
                },
            },
        },
        principal: ada,
        now: 1000,
        calls: [
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                limit: 4,
                maxFetches: 5,
                expect: { error: 'row' },
            },
            {
                ...envelope,
                call: 'page',
                fetch: 'keys',
                limit: 4,
                maxFetches: 5,
                expect: { error: 'loader' },
            },
        ],
    },
    {
        name: 'countExact refuses a view whose scope the policy widens',
        policy: 'code',
        world: { resources: { ticket: { rows: tickets }, comment: { rows: comments } } },
        principal: ada,
        now: 0,
        calls: [
            {
                call: 'countExact',
                resource: 'comment',
                views: ['text'],
                count: 1,
                expect: { error: 'usage' },
            },
            {
                call: 'page',
                resource: 'comment',
                views: ['text'],
                fetch: 'keys',
                limit: 5,
                maxFetches: 5,
                expect: { visible: ['c1', 'c2'], nextCursor: null },
            },
        ],
    },
];

// Times that order the documents: d2 and d4 tie, and are ordered by key
const createdAt: Readonly<Record<string, number>> = { d1: 1000, d2: 1300, d3: 900, d4: 1300 };
const orderedWorld = {
    ...domainWorld,
    resources: {
        ...domainWorld.resources,
        document: {
            ...domainWorld.resources.document,
            rows: domainWorld.resources.document.rows.map(row => ({
                ...row,
                createdAt: createdAt[row.id as string],
            })),
        },
    },
};
const newestFirst = [{ column: 'createdAt', direction: 'desc' }] as const;

// Ordered pages (SPEC.md section 7.7): the fetcher sorts the world's rows by the order, then by key
const orderedCases: readonly VectorCase[] = [
    {
        name: 'Pages newest first, with the key breaking ties, from positions',
        policy: 'domain',
        world: orderedWorld,
        principal: ada,
        now: 1000,
        calls: [
            // D2, d4, d1, d3: d2 is hidden, and the page ends at d1
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                order: newestFirst,
                limit: 2,
                maxFetches: 5,
                expect: { visible: ['d4', 'd1'], nextCursor: { id: 'd1', createdAt: 1000 } },
            },
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                order: newestFirst,
                limit: 2,
                after: { id: 'd1', createdAt: 1000 },
                maxFetches: 5,
                expect: { visible: ['d3'], nextCursor: null },
            },
            {
                ...envelope,
                call: 'page',
                fetch: 'keys',
                order: newestFirst,
                limit: 2,
                maxFetches: 5,
                expect: { visible: ['d4', 'd1'], nextCursor: { id: 'd1', createdAt: 1000 } },
            },
            // The row after names was deleted: the walk goes on from its position
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                order: newestFirst,
                limit: 5,
                after: { id: 'd0', createdAt: 1100 },
                maxFetches: 5,
                expect: { visible: ['d1', 'd3'], nextCursor: null },
            },
            {
                ...envelope,
                call: 'page',
                fetch: 'keys',
                order: newestFirst,
                limit: 5,
                after: { id: 'd9', createdAt: 1300 },
                maxFetches: 5,
                expect: { visible: ['d1', 'd3'], nextCursor: null },
            },
            // Nulls first, then by title descending within a folder: d3, d1, d4, d2
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                order: [
                    { column: 'folderId', direction: 'asc', nulls: 'first' },
                    { column: 'title', direction: 'desc' },
                ],
                limit: 3,
                maxFetches: 5,
                expect: {
                    visible: ['d3', 'd1', 'd4'],
                    nextCursor: { id: 'd4', folderId: 'f1', title: 'Contract' },
                },
            },
            // Nulls last, descending: d2, d1, d4, d3
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                order: [{ column: 'folderId', direction: 'desc', nulls: 'last' }],
                limit: 2,
                maxFetches: 5,
                expect: { visible: ['d1', 'd4'], nextCursor: { id: 'd4', folderId: 'f1' } },
            },
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                order: [{ column: 'folderId', direction: 'desc', nulls: 'last' }],
                limit: 2,
                after: { id: 'd4', folderId: 'f1' },
                maxFetches: 5,
                expect: { visible: ['d3'], nextCursor: null },
            },
            // After a null, with nulls first: every folder comes after it
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                order: [{ column: 'folderId', direction: 'asc', nulls: 'first' }],
                limit: 5,
                after: { id: 'd3', folderId: null },
                maxFetches: 5,
                expect: { visible: ['d1', 'd4'], nextCursor: null },
            },
            // A key column may be ordered too: the whole key descending
            {
                ...envelope,
                call: 'page',
                fetch: 'keys',
                order: [{ column: 'id', direction: 'desc' }],
                limit: 2,
                maxFetches: 5,
                expect: { visible: ['d4', 'd3'], nextCursor: { id: 'd3' } },
            },
            {
                ...envelope,
                call: 'page',
                fetch: 'repeat',
                order: newestFirst,
                limit: 2,
                maxFetches: 5,
                expect: { error: 'loader' },
            },
        ],
    },
    {
        name: 'An order the page may not use, or a position of the wrong shape, is refused',
        policy: 'domain',
        world: orderedWorld,
        principal: ada,
        now: 1000,
        calls: [
            // Body is a column of the body view, which the page doesn't require
            ...[
                [{ column: 'body', direction: 'asc' }],
                [{ column: 'archivedAt', direction: 'asc', nulls: 'last' }],
                [{ column: 'nothing', direction: 'asc' }],
                [{ column: 'folderId', direction: 'asc' }],
                [{ column: 'title', direction: 'asc', nulls: 'first' }],
                [{ column: 'title', direction: 'up' }],
                [{ column: 'title', direction: 'asc', by: 'length' }],
                [
                    { column: 'title', direction: 'asc' },
                    { column: 'title', direction: 'desc' },
                ],
                { column: 'title', direction: 'asc' },
            ].map(order => ({
                ...envelope,
                call: 'page' as const,
                fetch: 'rows' as const,
                order,
                limit: 2,
                maxFetches: 5,
                expect: { error: 'usage' },
            })),
            // An optional view's columns are no more orderable: the rows it isn't granted for would show them
            {
                ...envelope,
                optional: ['body'],
                call: 'page',
                fetch: 'rows',
                order: [{ column: 'body', direction: 'asc' }],
                limit: 2,
                maxFetches: 5,
                expect: { error: 'usage' },
            },
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                order: newestFirst,
                limit: 2,
                after: { id: 'd1' },
                maxFetches: 5,
                expect: { error: 'usage' },
            },
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                order: newestFirst,
                limit: 2,
                after: { id: 'd1', createdAt: '1000' },
                maxFetches: 5,
                expect: { error: 'usage' },
            },
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                order: newestFirst,
                limit: 2,
                after: { id: 'd1', createdAt: null },
                maxFetches: 5,
                expect: { error: 'usage' },
            },
            {
                ...envelope,
                call: 'countVisible',
                fetch: 'rows',
                order: newestFirst,
                batchSize: 2,
                maxFetches: 5,
                expect: { error: 'usage' },
            },
        ],
    },
    {
        name: 'A row whose order values change between fetches is skipped where it comes again',
        policy: 'domain',
        world: orderedWorld,
        principal: ada,
        now: 1000,
        calls: [
            // D2, d4, d1, then d4 moves behind d1: d3, d4. The page completes, d4 counted once
            ...(['rows', 'keys'] as const).map(fetch => ({
                ...envelope,
                call: 'page' as const,
                fetch,
                order: newestFirst,
                moves: [{ fetch: 2, key: { id: 'd4' }, set: { createdAt: 800 } }],
                limit: 5,
                batchSize: 3,
                maxFetches: 5,
                expect: { visible: ['d4', 'd1', 'd3'], nextCursor: null },
            })),
            // D2, d4, then d4 moves behind d1: d1, d4 ends the second batch, and the walk goes on from where d4 is now
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                order: newestFirst,
                moves: [{ fetch: 2, key: { id: 'd4' }, set: { createdAt: 950 } }],
                limit: 5,
                batchSize: 2,
                maxFetches: 2,
                expect: { visible: ['d4', 'd1'], nextCursor: { id: 'd4', createdAt: 950 } },
            },
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                order: newestFirst,
                moves: [{ fetch: 2, key: { id: 'd4' }, set: { createdAt: 950 } }],
                limit: 5,
                batchSize: 2,
                maxFetches: 5,
                expect: { visible: ['d4', 'd1', 'd3'], nextCursor: null },
            },
            // The row after names moved behind the cursor before the first fetch: d1, d4, d3, d4 skipped
            {
                ...envelope,
                call: 'page',
                fetch: 'rows',
                order: newestFirst,
                moves: [{ fetch: 1, key: { id: 'd4' }, set: { createdAt: 950 } }],
                after: { id: 'd4', createdAt: 1300 },
                limit: 5,
                maxFetches: 5,
                expect: { visible: ['d1', 'd3'], nextCursor: null },
            },
            // A key again at a position it had is a fetcher that didn't advance, ordered or not
            {
                ...envelope,
                call: 'page',
                fetch: 'repeat',
                order: newestFirst,
                moves: [{ fetch: 2, key: { id: 'd4' }, set: { title: 'Renamed' } }],
                limit: 5,
                batchSize: 2,
                maxFetches: 5,
                expect: { error: 'loader' },
            },
            // A count is unordered, so a position is the key: d1 coming again last is an error, whatever changed
            {
                ...envelope,
                call: 'countVisible',
                fetch: 'rows',
                moves: [{ fetch: 2, key: { id: 'd1' }, set: { createdAt: 800 } }],
                batchSize: 2,
                maxFetches: 5,
                expect: { error: 'loader' },
            },
        ],
    },
];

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
        name: 'A scope asks for every viewer fact it reads after the first fails, and a failed load fails it again unasked',
        policy: 'domain',
        world: worldWith([['/facts/memberWorkspaces', 'w1']]),
        principal: ada,
        now: 1000,
        calls: [
            { ...envelope, call: 'scope', expect: { error: 'loader' } },
            { ...envelope, call: 'scope', expect: { error: 'loader' } },
        ],
        log: [{ fact: 'memberWorkspaces' }, { fact: 'adminOrgs' }, { fact: 'suspended' }],
    },
    {
        name: 'A scope asks for every viewer fact it reads when a middle one fails',
        policy: 'domain',
        world: worldWith([['/facts/adminOrgs', 'acme']]),
        principal: ada,
        now: 1000,
        calls: [{ ...envelope, call: 'scope', expect: { error: 'loader' } }],
        log: [{ fact: 'memberWorkspaces' }, { fact: 'adminOrgs' }, { fact: 'suspended' }],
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
            {
                call: 'filter',
                resource: 'document',
                rows: documents,
                views: ['body'],
                expect: { error: 'loader' },
            },
            // D1 was answered, but in the batch that failed
            {
                call: 'filter',
                resource: 'document',
                rows: documents.slice(0, 1),
                views: ['body'],
                expect: { error: 'loader' },
            },
            // D2 is decided before the legal hold loads
            {
                call: 'filter',
                resource: 'document',
                rows: documents.slice(1, 2),
                views: ['body'],
                expect: [],
            },
        ],
        // A failed load stays failed for the gate's life: it is never asked again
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
        ],
    },
    {
        name: 'A loader that leaves a nullable key unanswered fails closed, since absent is not null',
        policy: 'domain',
        world: worldWith([['/resources/document/facts/share/1', undefined]]),
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'filter',
                resource: 'document',
                rows: documents.slice(1, 2),
                views: ['envelope'],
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
        name: 'fromKeys reloads each row by its key, reading nothing else of what a query returned',
        policy: 'domain',
        world: domainWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'fromKeys',
                resource: 'document',
                // Of these, d2 claims ada wrote it and d9 doesn't exist: neither is returned
                keys: [
                    { id: 'd2', createdBy: 'ada' },
                    { id: 'd1', title: 'Forged' },
                    { id: 'd9' },
                    { id: 'd1' },
                ],
                views: ['envelope'],
                mode: 'filter',
                expect: ['d1', 'd1'],
            },
            // The same keys in require mode fail with a verdict for d2 (denied) and d9 (not found), in key order
            {
                call: 'fromKeys',
                resource: 'document',
                keys: [{ id: 'd2', createdBy: 'ada' }, { id: 'd1' }, { id: 'd9' }],
                views: ['envelope'],
                mode: 'require',
                expect: { error: 'denied' },
            },
            {
                call: 'fromKeys',
                resource: 'document',
                keys: [{ id: 'd1', title: 'Forged' }, { id: 'd3' }],
                views: ['envelope'],
                optional: ['body'],
                mode: 'require',
                expect: ['d1', 'd3'],
            },
            {
                call: 'fromKeys',
                resource: 'document',
                keys: [{ id: 'd1' }],
                views: ['envelope'],
                expect: { error: 'usage' },
            },
            {
                call: 'fromKeys',
                resource: 'document',
                keys: [{ id: 5 }],
                views: ['envelope'],
                mode: 'filter',
                expect: { error: 'usage' },
            },
            {
                call: 'fromKeys',
                resource: 'document',
                keys: [{}],
                views: ['envelope'],
                mode: 'require',
                expect: { error: 'usage' },
            },
            // A key that isn't an object is the caller's mistake, as a bad key column is (SPEC 7.3)
            {
                call: 'fromKeys',
                resource: 'document',
                keys: [{ id: 'd1' }, 'd3'],
                views: ['envelope'],
                mode: 'filter',
                expect: { error: 'usage' },
            },
            {
                call: 'fromKeys',
                resource: 'document',
                keys: [],
                views: [],
                mode: 'filter',
                expect: { error: 'usage' },
            },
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
        name: 'A service acting about a subject uses boundary rules, and deny rules still apply',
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
                    'd1 body allow boundary:member 6',
                    'd2 body allow boundary:author 6',
                    'd3 body allow boundary:author 6',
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
        name: 'Opening is inclusive and closing exclusive, at the exact instant',
        policy: 'calendar',
        world: calendarWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'explain',
                resource: 'slot',
                rows: slots,
                views: ['open'],
                expect: [
                    'r1,1 open allow allow:inHours 1',
                    'r1,2 open allow allow:inHours 1',
                    'r2,1 open deny no-allow 0',
                ],
            },
        ],
        log: [
            {
                resource: 'slot',
                fact: 'frozenAt',
                // Explain mode evaluates every rule, so r2's freeze loads too though r2 is decided at tier 0
                keys: [
                    { roomId: 'r1', day: 1 },
                    { roomId: 'r1', day: 2 },
                    { roomId: 'r2', day: 1 },
                ],
            },
        ],
    },
    {
        name: 'A freeze denies from its instant on, and the closing instant is already closed',
        policy: 'calendar',
        world: calendarWorld,
        principal: ada,
        now: 1500,
        calls: [
            {
                call: 'explain',
                resource: 'slot',
                rows: slots,
                views: ['open'],
                expect: [
                    'r1,1 open allow allow:inHours 1',
                    'r1,2 open deny deny:frozen 1',
                    'r2,1 open allow allow:inHours 1',
                ],
            },
            {
                call: 'filter',
                resource: 'slot',
                rows: slots.map(slot => ({ ...slot, closesAt: 1500 })),
                views: ['open'],
                expect: [],
            },
        ],
    },
    {
        name: 'A delegation through a composite key loads each slot once, and a missing slot is not visible',
        policy: 'calendar',
        world: calendarWorld,
        principal: ada,
        now: 2400,
        calls: [
            {
                call: 'explain',
                resource: 'booking',
                rows: bookings,
                views: ['detail'],
                expect: [
                    '1 detail deny no-allow 1',
                    '2 detail deny no-allow 1',
                    '3 detail allow allow:slotOpen 1',
                    '4 detail deny no-allow 1',
                ],
            },
        ],
        // One batch of slots by both key columns; only the slot still open needs its freeze
        log: [
            {
                resource: 'slot',
                keys: [
                    { roomId: 'r1', day: 1 },
                    { roomId: 'r1', day: 2 },
                    { roomId: 'r2', day: 1 },
                    { roomId: 'r9', day: 1 },
                ],
            },
            { resource: 'slot', fact: 'frozenAt', keys: [{ roomId: 'r2', day: 1 }] },
        ],
    },
    {
        name: 'A row or loaded value of the wrong shape fails the call',
        policy: 'calendar',
        world: {
            resources: {
                slot: {
                    rows: [{ roomId: 'r1', day: 1, opensAt: 'nine', closesAt: 2000 }],
                    facts: { frozenAt: [{ key: { roomId: 'r1', day: 1 }, value: 'soon' }] },
                },
            },
        },
        principal: ada,
        now: 1500,
        calls: [
            {
                call: 'filter',
                resource: 'slot',
                rows: [{ roomId: 'r1', day: 1, opensAt: 1000 }],
                views: ['open'],
                expect: { error: 'row' },
            },
            {
                call: 'filter',
                resource: 'slot',
                rows: [{ roomId: 'r1', day: 1.5, opensAt: 1000, closesAt: 2000 }],
                views: ['open'],
                expect: { error: 'row' },
            },
            {
                call: 'filter',
                resource: 'slot',
                rows: [slots[0]!],
                views: ['open'],
                expect: { error: 'loader' },
            },
            {
                call: 'read',
                resource: 'slot',
                key: { roomId: 'r1', day: 1 },
                views: ['open'],
                expect: { error: 'loader' },
            },
            {
                call: 'read',
                resource: 'slot',
                key: { roomId: 'r1' },
                views: ['open'],
                expect: { error: 'usage' },
            },
            {
                call: 'filter',
                resource: 'room',
                rows: [],
                views: ['open'],
                expect: { error: 'usage' },
            },
            {
                call: 'explain',
                resource: 'slot',
                rows: [slots[0]!],
                views: ['open'],
                optional: ['open'],
                expect: { error: 'usage' },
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
            // White space is Unicode's White_Space: NEL is blank, a byte order mark isn't
            {
                call: 'unsafeBypass',
                resource: 'document',
                rows: [documents[1]],
                reason: '\u{85}\u{3000}',
                expect: { error: 'usage' },
            },
            {
                call: 'unsafeBypass',
                resource: 'document',
                rows: [documents[0]],
                reason: '\u{FEFF}',
                expect: ['d1'],
            },
            // Only the key is checked, and the rows come back as handed in
            {
                call: 'unsafeBypass',
                resource: 'document',
                rows: [{ id: 'd9' }, { id: 'd8', title: 7 }],
                reason: 'migration',
                expect: ['d9', 'd8'],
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
        name: 'A string with a lone surrogate is no string: in a row, from a loader, or as the subject',
        policy: 'nulls',
        world: {
            resources: {
                item: { rows: [{ id: 3, label: 'a\u{D800}', size: 1, tags: ['\u{1F600}'] }] },
            },
        },
        principal: { kind: 'user', id: 1 },
        now: 0,
        calls: [
            {
                call: 'filter',
                resource: 'item',
                rows: [{ id: 1, label: '\u{DC00}', size: null, tags: null }],
                views: ['main'],
                expect: { error: 'row' },
            },
            {
                call: 'filter',
                resource: 'item',
                rows: [{ id: 2, label: null, size: null, tags: ['x', 'y\u{D800}'] }],
                views: ['main'],
                expect: { error: 'row' },
            },
            // A surrogate pair is a character like any other
            {
                call: 'explain',
                resource: 'item',
                rows: [{ id: 2, label: '\u{1F600}', size: 1, tags: ['\u{1F600}'] }],
                views: ['main'],
                expect: ['2 main allow allow:neA 0'],
            },
            {
                call: 'read',
                resource: 'item',
                key: { id: 3 },
                views: ['main'],
                expect: { error: 'loader' },
            },
        ],
    },
    {
        name: 'A subject with a lone surrogate is refused',
        policy: 'domain',
        world: domainWorld,
        principal: { kind: 'user', id: 'ada\u{DBFF}' },
        now: 0,
        calls: [],
        createError: 'usage',
    },
    {
        name: 'Integer sets as columns, a viewer fact and a literal',
        policy: 'sets',
        world: { facts: { myLevels: [9, 7, 9] } },
        principal: { kind: 'user', id: 1 },
        now: 0,
        calls: [
            {
                call: 'explain',
                resource: 'item',
                rows: [
                    { id: 1, levels: [5, 3, 3], ranks: [] },
                    { id: 2, levels: [7], ranks: [3] },
                    { id: 3, levels: [], ranks: [] },
                    { id: 4, levels: [3], ranks: [1] },
                ],
                views: ['main'],
                expect: [
                    '1 main allow allow:levelThree 0',
                    // The viewer fact is loaded at tier 1
                    '2 main allow allow:sharedLevel 1',
                    '3 main deny no-allow 1',
                    '4 main deny deny:topRank 0',
                ],
            },
            {
                call: 'filter',
                resource: 'item',
                rows: [{ id: 5, levels: ['3'], ranks: [] }],
                views: ['main'],
                expect: { error: 'row' },
            },
            {
                call: 'scope',
                resource: 'item',
                views: ['main'],
                expect: 'exact: 3 in levels | levels && [7,9]; not ranks && [1,2]',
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
            // The world gives memo no rows, so the gate has no load to read one with
            {
                call: 'read',
                resource: 'memo',
                key: { id: 'm1' },
                views: ['home'],
                expect: { error: 'usage' },
            },
        ],
    },
    {
        name: 'A delegation whose target has no load is unknown, and names its tier as a missing fact',
        policy: 'calendar',
        world: worldWithout(calendarWorld, '/resources/slot/rows'),
        principal: ada,
        now: 2400,
        calls: [
            {
                call: 'explain',
                resource: 'booking',
                rows: bookings.slice(0, 2),
                views: ['detail'],
                expect: ['1 detail deny? no-allow 0', '2 detail deny? no-allow 0'],
            },
        ],
        log: [],
    },
    {
        name: 'A memoized fact counts only from its own tier, so a second call decides at the same tiers',
        policy: 'domain',
        world: domainWorld,
        principal: ada,
        now: 1000,
        calls: [
            {
                call: 'explain',
                resource: 'document',
                rows: documents.slice(1, 3),
                views: ['envelope'],
                expect: ['d2 envelope deny no-allow 7', 'd3 envelope allow allow:shared 4'],
            },
            {
                call: 'explain',
                resource: 'document',
                rows: documents.slice(1, 3),
                views: ['envelope'],
                expect: ['d2 envelope deny no-allow 7', 'd3 envelope allow allow:shared 4'],
            },
        ],
    },
    {
        name: 'Sources for a fact the policy does not declare are refused',
        policy: 'nulls',
        world: { facts: { lmit: 3 } },
        principal: { kind: 'user', id: 1 },
        now: 0,
        calls: [],
        createError: 'usage',
    },
    {
        name: 'A scope naming a view the policy does not have is refused',
        policy: 'nulls',
        world: {},
        principal: {
            kind: 'delegated',
            user: 1,
            agent: 'assistant',
            scope: ['item.main', 'item.summary'],
        },
        now: 0,
        calls: [],
        createError: 'usage',
    },
    {
        name: 'A principal name of only white space is refused',
        policy: 'nulls',
        world: {},
        principal: { kind: 'service', name: '\t\u{2028}', about: 1, scope: [] },
        now: 0,
        calls: [],
        createError: 'usage',
    },
    {
        name: "A user carrying a scope is refused, not given the user's full rights",
        policy: 'nulls',
        world: {},
        principal: { kind: 'user', id: 1, scope: ['item.main'] } as unknown as Principal,
        now: 0,
        calls: [],
        createError: 'usage',
    },
    {
        name: 'A delegated principal with a field it does not have is refused',
        policy: 'nulls',
        world: {},
        principal: {
            kind: 'delegated',
            user: 1,
            agent: 'assistant',
            scope: [],
            scopes: ['item.main'],
        } as unknown as Principal,
        now: 0,
        calls: [],
        createError: 'usage',
    },
    {
        name: 'An unbounded service with a subject is refused',
        policy: 'nulls',
        world: {},
        principal: {
            kind: 'unbounded-service',
            name: 'indexer',
            reason: 'search index',
            scope: [],
            about: 1,
        } as unknown as Principal,
        now: 0,
        calls: [],
        createError: 'usage',
    },
    {
        name: 'An unbounded service is stepped at tier 0 even on a view without rules',
        policy: 'nulls',
        world: {},
        principal: {
            kind: 'unbounded-service',
            name: 'indexer',
            reason: 'search index',
            scope: ['item.main'],
        },
        now: 0,
        calls: [
            {
                call: 'explain',
                resource: 'item',
                rows: [{ id: 1, label: null, size: null, tags: null }],
                views: ['main'],
                expect: ['1 main allow unbounded-service 0'],
            },
        ],
        log: [],
    },
    {
        name: 'An unbounded service with a blank name is refused',
        policy: 'nulls',
        world: {},
        principal: {
            kind: 'unbounded-service',
            name: '\u{3000}',
            reason: 'search index',
            scope: [],
        },
        now: 0,
        calls: [],
        createError: 'usage',
    },
    {
        name: 'A delegation keeps deciding a view denied on unknowns until it is definite or nothing is left',
        policy: 'settle',
        world: settleWorld,
        principal: ada,
        now: 0,
        calls: [
            {
                call: 'explain',
                resource: 'note',
                rows: notes,
                views: ['body'],
                expect: [
                    // S1 is denied no-allow on an unknown hint, then definitely through its lock
                    'n1 body allow allow:anyone 1',
                    // S2 is denied on its unknown level, then definitely once every allow rule is false
                    'n2 body allow allow:anyone 1',
                    // S3 is allowed by its hint, so nothing can make its denial definite
                    'n3 body deny? deny:readsSecret 1',
                    // S4's hint is unknown, so vetted can't make its denial definite and isn't loaded
                    'n4 body deny? deny:readsSecret 1',
                    // S9 doesn't exist
                    'n5 body allow allow:anyone 1',
                ],
            },
            // Standings are memoized: nothing loads again
            {
                call: 'filter',
                resource: 'note',
                rows: notes,
                views: ['body'],
                expect: ['n1', 'n2', 'n5'],
            },
        ],
        log: [
            {
                resource: 'secret',
                keys: [{ id: 's1' }, { id: 's2' }, { id: 's3' }, { id: 's4' }, { id: 's9' }],
            },
            {
                resource: 'secret',
                fact: 'hint',
                keys: [{ id: 's1' }, { id: 's2' }, { id: 's3' }, { id: 's4' }],
            },
            { resource: 'secret', fact: 'vetted', keys: [{ id: 's1' }, { id: 's2' }] },
            {
                resource: 'secret',
                fact: 'locked',
                keys: [{ id: 's1' }, { id: 's3' }, { id: 's4' }],
            },
        ],
    },
    {
        name: 'A view denied on unknowns at the top level stays as decided, in explain mode too',
        policy: 'settle',
        world: settleWorld,
        principal: ada,
        now: 0,
        calls: [
            {
                call: 'filter',
                resource: 'secret',
                rows: secrets,
                views: ['read'],
                expect: [],
            },
            {
                call: 'explain',
                resource: 'secret',
                rows: secrets,
                views: ['read'],
                expect: [
                    // Its lock holds, but the decision was made, not definite, before it loaded
                    's1 read deny? no-allow 2',
                    's2 read deny? deny:high 0',
                    's3 read deny? deny:high 0',
                    's4 read deny? deny:high 0',
                ],
            },
        ],
        // Filter stops at each decision; explain then loads the rest
        log: [
            { resource: 'secret', fact: 'hint', keys: [{ id: 's1' }] },
            { resource: 'secret', fact: 'vetted', keys: [{ id: 's1' }] },
            {
                resource: 'secret',
                fact: 'hint',
                keys: [{ id: 's2' }, { id: 's3' }, { id: 's4' }],
            },
            {
                resource: 'secret',
                fact: 'vetted',
                keys: [{ id: 's2' }, { id: 's3' }, { id: 's4' }],
            },
            {
                resource: 'secret',
                fact: 'locked',
                keys: [{ id: 's1' }, { id: 's2' }, { id: 's3' }, { id: 's4' }],
            },
        ],
    },
    {
        name: 'A delegation checks the columns of a loaded row its rules read, and read those it returns',
        policy: 'settle',
        world: withChange(settleWorld, [['/resources/secret/rows/0/title', 42]]) as MemoryWorld,
        principal: ada,
        now: 0,
        calls: [
            {
                call: 'filter',
                resource: 'note',
                rows: notes.slice(0, 1),
                views: ['body'],
                expect: ['n1'],
            },
            {
                call: 'read',
                resource: 'secret',
                key: { id: 's1' },
                views: ['read'],
                expect: { error: 'loader' },
            },
        ],
    },
    {
        name: 'Code rules run with their fixed meanings, audited once per call in the order they first ran',
        policy: 'code',
        world: { resources: { ticket: { rows: tickets } } },
        principal: ada,
        now: 0,
        calls: [
            {
                call: 'filter',
                resource: 'ticket',
                rows: tickets,
                views: ['summary'],
                expect: ['t2'],
            },
            // The delegation's code rules are audited by this call, with the ticket keys they ran for
            {
                call: 'filter',
                resource: 'comment',
                rows: comments,
                views: ['text'],
                expect: ['c1', 'c2'],
            },
            // The standings are memoized, so no code rule runs and nothing is audited
            {
                call: 'filter',
                resource: 'comment',
                rows: comments,
                views: ['text'],
                expect: ['c1', 'c2'],
            },
            // A code rule whose fact has no source is unknown, and doesn't run
            {
                call: 'explain',
                resource: 'ticket',
                rows: tickets.slice(0, 1),
                views: ['vipOnly'],
                expect: ['t1 vipOnly deny? no-allow 0'],
            },
            // A code rule that throws fails the call with its own error, and its run is audited
            {
                call: 'filter',
                resource: 'ticket',
                rows: tickets.slice(0, 2),
                views: ['risky'],
                expect: { error: 'thrown' },
            },
            // The delegated view's rules are code, so its filter is true, widened: the delegation still needs the ticket
            {
                call: 'scope',
                resource: 'comment',
                views: ['text'],
                expect: 'widened: ticketId in ticket.summary[true]; true',
            },
        ],
        log: [{ resource: 'ticket', keys: [{ id: 't2' }, { id: 't1' }] }],
    },
    {
        name: 'A code rule gets the facts it declares, once they load',
        policy: 'code',
        world: { facts: { vip: true }, resources: { ticket: { rows: tickets } } },
        principal: ada,
        now: 0,
        calls: [
            {
                call: 'explain',
                resource: 'ticket',
                rows: tickets.slice(0, 2),
                views: ['vipOnly'],
                expect: ['t1 vipOnly allow allow:forVip 1', 't2 vipOnly allow allow:forVip 1'],
            },
        ],
        log: [{ fact: 'vip' }],
    },
    ...relationCases,
    ...pagingCases,
    ...orderedCases,
    ...writeCases,
];

// A small valid policy, to change into invalid ones
const tinyPolicy = {
    lamassu: '0.3',
    subject: 'string',
    facts: [],
    resources: {
        item: {
            key: ['id'],
            columns: { id: 'string', name: 'string' },
            immutable: [],
            facts: [],
            code: [],
            views: {
                main: {
                    columns: ['id', 'name'],
                    allow: [
                        {
                            name: 'named',
                            condition: { eq: [{ column: 'name' }, { literal: 'a' }] },
                        },
                    ],
                    deny: [{ name: 'unnamed', condition: { const: false }, reason: 'hidden' }],
                    boundary: [],
                },
            },
        },
    },
};

/**
 * Policies that fail checking, with where.
 */
export const invalidPolicies: readonly {
    readonly name: string;
    readonly policy: unknown;
    readonly code?: CodeMap;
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
            ['/resources/folder/views/envelope/boundary/0/condition/const', true],
        ]),
        kind: 'shape',
        path: '/resources/folder/views/envelope/boundary/0/condition',
    },
    // A string with a lone surrogate isn't well-formed Unicode: it has no UTF-8 encoding
    {
        name: 'A literal with a lone surrogate',
        policy: withChange(domainDocument, [
            [
                '/resources/folder/views/envelope/boundary/0/condition',
                { eq: [{ column: 'name' }, { literal: 'Plans\u{D800}' }] },
            ],
        ]),
        kind: 'shape',
        path: '/resources/folder/views/envelope/boundary/0/condition/eq/1/literal',
    },
    {
        name: 'A literal set holding a lone surrogate',
        policy: withChange(domainDocument, [
            [
                '/resources/folder/views/envelope/boundary/0/condition',
                { in: [{ column: 'name' }, { literal: ['Plans', '\u{DC00}'] }] },
            ],
        ]),
        kind: 'shape',
        path: '/resources/folder/views/envelope/boundary/0/condition/in/1/literal/1',
    },
    {
        name: 'A reason with a lone surrogate',
        policy: withChange(domainDocument, [
            ['/resources/folder/views/envelope/allow/0/reason', 'not-a-\u{D83D}member'],
        ]),
        kind: 'shape',
        path: '/resources/folder/views/envelope/allow/0/reason',
    },
    {
        name: 'A float literal',
        policy: withChange(domainDocument, [
            [
                '/resources/folder/views/envelope/boundary/0/condition',
                { eq: [{ column: 'id' }, { literal: 1.5 }] },
            ],
        ]),
        kind: 'shape',
        path: '/resources/folder/views/envelope/boundary/0/condition/eq/1/literal',
    },
    {
        name: 'A member name that is not a name, reported before any member value',
        policy: withChange(tinyPolicy, [
            ['/resources/item/columns/name', 'text'],
            ['/resources/item/columns/zz-top', 'string'],
        ]),
        kind: 'shape',
        path: '/resources/item/columns/zz-top',
    },
    {
        name: 'A set literal of mixed types',
        policy: withChange(tinyPolicy, [
            [
                '/resources/item/views/main/allow/0/condition',
                { in: [{ column: 'name' }, { literal: ['a', 1] }] },
            ],
        ]),
        kind: 'shape',
        path: '/resources/item/views/main/allow/0/condition/in/1/literal',
    },
    {
        name: 'A reason of only white space',
        policy: withChange(tinyPolicy, [
            ['/resources/item/views/main/deny/0/reason', '\u{2028}\u{3000}'],
        ]),
        kind: 'shape',
        path: '/resources/item/views/main/deny/0/reason',
    },
    {
        name: 'Rule names repeated in two lists, reported in the deny rules first',
        policy: withChange(tinyPolicy, [
            ['/resources/item/views/main/allow/1', { name: 'named', condition: { const: true } }],
            ['/resources/item/views/main/deny/1', { name: 'unnamed', condition: { const: true } }],
        ]),
        kind: 'meaning',
        path: '/resources/item/views/main/deny/1/name',
    },
    {
        name: 'Row fact names are all checked before any row fact key',
        policy: withChange(tinyPolicy, [
            [
                '/resources/item/facts',
                [
                    { name: 'tag', key: ['size'], type: 'string' },
                    { name: 'tag', key: ['id'], type: 'string' },
                ],
            ],
        ]),
        kind: 'meaning',
        path: '/resources/item/facts/1/name',
    },
    {
        name: 'Code rule names are all checked before any code rule column',
        policy: withChange(tinyPolicy, [
            [
                '/resources/item/code',
                [
                    { name: 'x', columns: ['size'], facts: [] },
                    { name: 'x', columns: ['id'], facts: [] },
                ],
            ],
        ]),
        kind: 'meaning',
        path: '/resources/item/code/1/name',
    },
    {
        name: "A code rule's declaration, checked before the views",
        policy: withChange(tinyPolicy, [
            ['/resources/item/code/0', { name: 'x', columns: ['size'], facts: [] }],
            ['/resources/item/views/main/columns', ['name']],
        ]),
        kind: 'meaning',
        path: '/resources/item/code/0/columns/0',
    },
    {
        name: 'A code rule named like an Object.prototype method, without an implementation',
        policy: withChange(codePolicy, [
            ['/resources/ticket/code/1/name', 'hasOwnProperty'],
            ['/resources/ticket/views/summary/deny/0/condition/not/code', 'hasOwnProperty'],
            ['/resources/ticket/views/risky/deny/0/condition/not/code', 'hasOwnProperty'],
        ]),
        code: { ticket: { numberEven: 'even', boom: 'throw', isVip: 'fact' } },
        kind: 'meaning',
        path: '/resources/ticket/code/1',
    },
    {
        name: 'An implementation for an undeclared code rule',
        policy: tinyPolicy,
        code: { item: { nameEven: 'even' } },
        kind: 'meaning',
        path: '/resources/item/code',
    },
    {
        name: 'An implementation for a resource the policy does not have',
        policy: tinyPolicy,
        code: { room: { sizeEven: 'even' } },
        kind: 'meaning',
        path: '/resources/room/code',
    },
    {
        name: 'An unknown column',
        policy: withChange(domainDocument, [
            [
                '/resources/folder/views/envelope/boundary/0/condition',
                { isNull: { column: 'parentId' } },
            ],
        ]),
        kind: 'meaning',
        path: '/resources/folder/views/envelope/boundary/0/condition/isNull/column',
    },
    {
        name: 'Ordering strings',
        policy: withChange(domainDocument, [
            [
                '/resources/folder/views/envelope/boundary/0/condition',
                { lt: [{ column: 'id' }, { column: 'name' }] },
            ],
        ]),
        kind: 'meaning',
        path: '/resources/folder/views/envelope/boundary/0/condition/lt',
    },
    {
        name: 'isNull of a value that is never null',
        policy: withChange(domainDocument, [
            ['/resources/folder/views/envelope/boundary/0/condition', { isNull: { column: 'id' } }],
        ]),
        kind: 'meaning',
        path: '/resources/folder/views/envelope/boundary/0/condition/isNull',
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
                '/resources/folder/views/envelope/boundary/0/condition',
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
    {
        name: 'A row fact with a blank name',
        policy: withChange(domainDocument, [['/resources/folder/facts/0/name', '']]),
        kind: 'shape',
        path: '/resources/folder/facts/0/name',
    },
    {
        name: 'A row fact keyed by a column name rather than a list of them',
        policy: withChange(domainDocument, [['/resources/folder/facts/0/key', 'id']]),
        kind: 'shape',
        path: '/resources/folder/facts/0/key',
    },
    {
        name: 'A relation that is neither "key" nor "keyAndSubject"',
        policy: withChange(domainDocument, [['/resources/folder/facts/0/relation', 'subject']]),
        kind: 'shape',
        path: '/resources/folder/facts/0/relation',
    },
    {
        name: 'A relational set that is nullable',
        policy: withChange(domainDocument, [['/resources/folder/facts/0/type', 'set<string>?']]),
        kind: 'meaning',
        path: '/resources/folder/facts/0/relation',
    },
    {
        name: 'A relational record that is never null, checked after the key columns',
        policy: withChange(domainDocument, [
            ['/resources/document/facts/0/type/nullable', false],
            ['/resources/document/facts/0/key/0', 'size'],
        ]),
        kind: 'meaning',
        path: '/resources/document/facts/0/key/0',
    },
    {
        name: 'A relational record that is never null',
        policy: withChange(domainDocument, [['/resources/document/facts/0/type/nullable', false]]),
        kind: 'meaning',
        path: '/resources/document/facts/0/relation',
    },
    {
        name: 'A relational scalar that is not a boolean',
        policy: withChange(domainDocument, [['/resources/document/facts/1/type', 'integer']]),
        kind: 'meaning',
        path: '/resources/document/facts/1/relation',
    },
    {
        name: 'A relational boolean that is nullable',
        policy: withChange(domainDocument, [['/resources/document/facts/1/type', 'boolean?']]),
        kind: 'meaning',
        path: '/resources/document/facts/1/relation',
    },
    ...invalidWritePolicies,
];
