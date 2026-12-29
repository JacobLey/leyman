import type { Context } from 'mocha';
import type {
    Condition,
    PolicyDocument,
    RuleDocument,
    ViewDocument,
} from '#internal/lib/document.js';
import type { RuntimeSources } from '#internal/lib/gate.js';
import type { MemoryWorld } from '#internal/lib/memory.js';
import type { Principal } from '#internal/lib/principal.js';
import type { Scope } from '#internal/lib/scope.js';
import type { ScopeWorld } from '#test/helpers/scope-memory.js';
import type { RandomWorld } from '#test/helpers/world.js';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { LamassuUsageError } from '#internal/lib/errors.js';
import { createGate, definePolicy, describePolicy, memorySources } from '#internal/lib/policy.js';
import { asyncProperty } from '#test/helpers/async-property.js';
import { domainDocument } from '#test/helpers/domain.js';
import { isMissingRequired, randomPolicy, subjectOf } from '#test/helpers/reference.js';
import {
    scopeLabCode,
    scopeLabDocument,
    scopeLabPolicy,
    scopeLabPrincipal,
    scopeLabWorld,
} from '#test/helpers/scope-lab.js';
import { isInScope } from '#test/helpers/scope-memory.js';
import { randomPrincipal, randomRequest, randomWorld } from '#test/helpers/world.js';
import { renderScope } from '#test/vectors/vectors.js';

type Row = Readonly<Record<string, unknown>>;

const relationalFacts: readonly string[] = [
    'folder.orgAncestors',
    'document.share',
    'document.legalHold',
    'document.orgAncestors',
];

/**
 * Takes the relation away from some row facts, so the rules reading them widen.
 *
 * @param document - a policy over the example domain's schema
 * @param opaque - the facts to leave without a relation, as `resource.fact`
 * @returns the policy, those facts opaque
 */
const withOpaque = (document: PolicyDocument, opaque: readonly string[]): PolicyDocument => ({
    ...document,
    resources: Object.fromEntries(
        Object.entries(document.resources).map(([name, resource]) => [
            name,
            {
                ...resource,
                facts: resource.facts.map(({ relation, ...fact }) =>
                    relation === undefined || opaque.includes(`${name}.${fact.name}`)
                        ? fact
                        : { ...fact, relation }
                ),
            },
        ])
    ),
});

// The example domain's own policy sometimes, random policies over its schema mostly, and some row facts opaque
const policies = fc
    .tuple(
        fc.oneof(
            { weight: 1, arbitrary: fc.constant<PolicyDocument>(domainDocument) },
            { weight: 4, arbitrary: randomPolicy }
        ),
        fc.oneof(fc.constant<string[]>([]), fc.subarray([...relationalFacts]))
    )
    .map(([document, opaque]) => withOpaque(document, opaque));

const gateOf = (
    document: PolicyDocument,
    random: RandomWorld,
    principal: Principal,
    now: number
): ReturnType<typeof createGate> => {
    const policy = definePolicy(document);
    const { sources } = memorySources(policy, random.world);
    const runtime = sources as RuntimeSources;
    const changed = {
        ...runtime,
        resources: Object.fromEntries(
            Object.entries(runtime.resources ?? {}).map(([name, resource]) => [
                name,
                random.withoutLoad.includes(name as never)
                    ? { ...resource, load: undefined }
                    : resource,
            ])
        ),
    };
    return createGate(policy, {
        now,
        sources: changed as typeof sources,
        principal: principal as never,
        audit: () => {},
    });
};

/**
 * Checks a scope against the rows the gate allowed: every one is in it, and when it is exact, no other.
 *
 * @param setting - what the scope's filter reads
 * @param scope - a scope the gate derived
 * @param rows - every row of the resource
 * @param allowed - the rows the gate allowed
 */
const expectScope = (
    setting: ScopeWorld,
    scope: Scope,
    rows: readonly Row[],
    allowed: readonly Row[]
): void => {
    const inScope = rows.filter(row => isInScope(setting, scope, row)).map(row => row.id);
    const ids = allowed.map(row => row.id);
    expect(inScope, JSON.stringify(scope)).to.include.members(ids);
    if (scope.exact) {
        expect(inScope, JSON.stringify(scope)).to.have.members(ids);
    }
};

const kindOf = {
    user: 'user',
    delegated: 'user',
    service: 'service',
    'unbounded-service': 'unboundedService',
} as const;

suite('Scope', () => {
    test('Holds every row the gate allows, and only those when exact', async function (this: Context) {
        // Hundreds of random cases: about 1.5s in CI, where the 2s default left no margin
        this.timeout(10_000);
        const counts = { runs: 0, exact: 0 };
        await fc.assert(
            asyncProperty(
                policies,
                randomWorld,
                randomPrincipal,
                randomRequest,
                fc.integer({ min: 0, max: 3000 }),
                async (document, random, principal, request, now) => {
                    const setting = {
                        policy: document,
                        world: random.world,
                        withoutLoad: random.withoutLoad,
                    };
                    if (isMissingRequired(setting)) {
                        return;
                    }
                    const gate = gateOf(document, random, principal, now);
                    const views = request.views as [string, ...string[]];
                    const rows = random.rows[request.resource];
                    const scope = await gate.scope(request.resource, { views });
                    const { visible } = await gate.filter(request.resource, rows, { views });
                    expectScope(
                        { policy: document, world: random.world, subject: subjectOf(principal) },
                        scope,
                        rows,
                        visible
                    );
                    counts.runs += 1;
                    counts.exact += scope.exact ? 1 : 0;
                }
            ),
            { numRuns: 1000, seed: 20_261_308 }
        );
        // The domain's facts are mostly relational, so most scopes are exact
        expect(counts.exact).to.be.greaterThan(counts.runs / 2);
    });

    test('Holds over set columns, correlated facts and code, and is exact wherever the description says', async function (this: Context) {
        // Hundreds of random cases: about 1.5s in CI, where the 2s default left no margin
        this.timeout(10_000);
        const counts = { runs: 0, exact: 0 };
        await fc.assert(
            asyncProperty(
                scopeLabPolicy,
                scopeLabWorld,
                scopeLabPrincipal,
                fc.constantFrom<[string, ...string[]]>(['base'], ['full'], ['full', 'base']),
                fc.integer({ min: 0, max: 4 }),
                async (document, { world, rows }, principal, views, now) => {
                    const policy = definePolicy(document, { code: scopeLabCode });
                    const { sources } = memorySources(policy, world);
                    let gate: ReturnType<typeof createGate> | null = null;
                    try {
                        gate = createGate(policy, {
                            now,
                            sources,
                            principal: principal as never,
                            audit: () => {},
                        });
                    } catch (error) {
                        // A deny rule reads a fact the world leaves out
                        expect(error).to.be.instanceOf(LamassuUsageError);
                    }
                    if (gate === null) {
                        return;
                    }
                    const scope = await gate.scope('item', { views });
                    const { visible } = await gate.filter('item', rows, { views });
                    expectScope(
                        { world, policy: document, subject: subjectOf(principal) },
                        scope,
                        rows,
                        visible
                    );
                    // The description judges from the policy alone, so it is never exact where the scope isn't
                    const described = describePolicy(policy).resources.item!.views;
                    const isDescribedExact = views.every(
                        view => described[view]!.scope[kindOf[principal.kind]].exact
                    );
                    expect(!isDescribedExact || scope.exact, JSON.stringify(scope)).to.equal(true);
                    counts.runs += 1;
                    counts.exact += scope.exact ? 1 : 0;
                }
            ),
            { numRuns: 1000, seed: 20_261_309 }
        );
        expect(counts.exact).to.be.greaterThan(counts.runs / 4);
    });

    suite('Writes each construct as SPEC.md section 12 says', () => {
        const ruleList = (prefix: string, conditions: readonly Condition[] = []): RuleDocument[] =>
            conditions.map((condition, index) => ({ name: `${prefix}${index}`, condition }));
        const viewOf = (
            columns: readonly string[],
            rules: { readonly allow?: readonly Condition[]; readonly deny?: readonly Condition[] }
        ): ViewDocument => ({
            columns,
            allow: ruleList('allow', rules.allow),
            deny: ruleList('deny', rules.deny),
            boundary: [],
        });
        const labScope = async (
            rules: {
                readonly allow?: readonly Condition[];
                readonly deny?: readonly Condition[];
                readonly full?: readonly Condition[];
            },
            options: {
                readonly principal?: Principal;
                readonly facts?: Readonly<Record<string, unknown>>;
            } = {}
        ): Promise<Scope> => {
            const policy = definePolicy(
                scopeLabDocument({
                    base: viewOf(['id', 'kind'], rules),
                    full: viewOf(['id', 'level'], { allow: rules.full ?? [] }),
                }),
                { code: scopeLabCode }
            );
            const empty: readonly unknown[] = [];
            const { sources } = memorySources(policy, {
                facts: options.facts ?? { kinds: ['b'], maxLevel: 1, clearance: true },
                resources: {
                    item: {
                        rows: [],
                        facts: Object.fromEntries(
                            [
                                'labels',
                                'grant',
                                'pinned',
                                'byOwner',
                                'opaque',
                                'notes',
                                'members',
                            ].map(name => [name, empty])
                        ),
                    },
                },
            } as MemoryWorld);
            const gate = createGate(policy, {
                sources,
                principal: (options.principal ?? { kind: 'user', id: 1 }) as never,
                now: 1000,
                audit: () => {},
            });
            return gate.scope('item', { views: ['base'] });
        };
        const anyRow: Condition = { const: true };
        const unbounded: Principal = {
            kind: 'unbounded-service',
            name: 'indexer',
            reason: 'reindex',
            scope: ['item.base', 'item.full'],
        };
        const at = '/resources/item/views/base';

        test('Sorts set values, strings by code unit and integers by value', async () => {
            const text = renderScope(
                await labScope({
                    allow: [
                        { intersects: [{ column: 'tags' }, { literal: ['b', 'a'] }] },
                        { in: [{ column: 'level' }, { literal: [10, 2, 1] }] },
                    ],
                })
            );
            expect(text).to.equal('exact: tags && ["a","b"] | level in [1,2,10]; true');
        });

        test('Folds an empty set, keeping a negated test unknown where the other side is null', async () => {
            expect(
                renderScope(
                    await labScope({ allow: [{ in: [{ column: 'kind' }, { literal: [] }] }] })
                )
            ).to.equal('exact: nothing; false');
            const text = renderScope(
                await labScope({
                    allow: [anyRow],
                    deny: [
                        { in: [{ column: 'kind' }, { literal: [] }] },
                        { intersects: [{ literal: [] }, { column: 'tags' }] },
                    ],
                })
            );
            expect(text).to.equal('exact: true; (not kind is null and not tags is null)');
        });

        test('Pushes negation to the leaves, ruling out a null element of a set column', async () => {
            const text = renderScope(
                await labScope({
                    allow: [anyRow],
                    deny: [
                        { in: [{ column: 'kind' }, { column: 'tags' }] },
                        { in: [{ literal: 'a' }, { column: 'tags' }] },
                        { in: [{ column: 'kind' }, { literal: ['a'] }] },
                        { intersects: [{ column: 'tags' }, { column: 'tags' }] },
                        {
                            or: [
                                { eq: [{ column: 'level' }, { literal: 1 }] },
                                { ne: [{ column: 'level' }, { literal: 2 }] },
                                { lt: [{ column: 'level' }, { literal: 3 }] },
                                { le: [{ column: 'level' }, { literal: 4 }] },
                                { gt: [{ column: 'level' }, { literal: 5 }] },
                                { ge: [{ column: 'level' }, { literal: 6 }] },
                            ],
                        },
                    ],
                })
            );
            expect(text).to.equal(
                'exact: true; ((not kind is null and not kind in tags) and not "a" in tags and not kind in ["a"] and ' +
                    'not tags && tags and ' +
                    '(level <> 1 and level = 2 and level >= 3 and level > 4 and level <= 5 and level < 6))'
            );
        });

        test('Reads a set fact through its relation', async () => {
            expect(
                renderScope(
                    await labScope({
                        allow: [
                            { in: [{ literal: 'x' }, { fact: 'labels' }] },
                            { intersects: [{ fact: 'labels' }, { column: 'tags' }] },
                        ],
                        deny: [
                            { in: [{ column: 'kind' }, { fact: 'labels' }] },
                            { intersects: [{ literal: ['b', 'a'] }, { fact: 'labels' }] },
                        ],
                    })
                )
            ).to.equal(
                'exact: some labels[@ = "x"] | some labels[@ in tags]; ' +
                    '((not kind is null and no labels[@ = kind]) and no labels[@ in ["a","b"]])'
            );
            const scope = await labScope({
                allow: [{ intersects: [{ fact: 'labels' }, { column: 'tags' }] }],
            });
            expect(scope.branches).to.deep.equal([
                {
                    related: {
                        fact: 'labels',
                        where: { in: [{ element: true }, { column: 'tags' }] },
                    },
                },
            ]);
            // Nothing intersects an empty set, so the denial never holds
            expect(
                renderScope(
                    await labScope(
                        {
                            allow: [anyRow],
                            deny: [{ intersects: [{ fact: 'kinds' }, { fact: 'labels' }] }],
                        },
                        { facts: { kinds: [], clearance: true } }
                    )
                )
            ).to.equal('exact: true; true');
            // No subject is unknown in a set, so the denial holds
            expect(
                renderScope(
                    await labScope(
                        {
                            allow: [anyRow],
                            deny: [{ in: [{ context: 'subject' }, { fact: 'members' }] }],
                        },
                        { principal: unbounded }
                    )
                )
            ).to.equal('exact: nothing; false');
        });

        test('Gives a fact matched on the subject its absent value when there is none', async () => {
            const notes: Condition = { in: [{ literal: 'a' }, { fact: 'notes' }] };
            expect(
                renderScope(await labScope({ deny: [notes] }, { principal: unbounded }))
            ).to.equal('exact: true; true');
            expect(
                renderScope(
                    await labScope(
                        { deny: [notes, { isNull: { fact: 'grant' } }] },
                        { principal: unbounded }
                    )
                )
            ).to.equal('exact: nothing; false');
        });

        test('Groups a record or boolean fact only where nothing else is read per row but a compared column', async () => {
            const grant: Condition = { isNull: { fact: 'grant' } };
            const pinned: Condition = { eq: [{ fact: 'pinned' }, { literal: true }] };
            const scope = await labScope({
                allow: [
                    { or: [{ not: grant }, pinned] },
                    { or: [grant, pinned] },
                    { and: [grant, { eq: [{ column: 'level' }, { literal: 1 }] }] },
                    { eq: [{ fact: 'grant', field: 'level' }, { column: 'level' }] },
                    { and: [{ visible: { view: 'item.full', via: ['parentId'] } }, grant] },
                    { and: [{ code: 'even' }, grant] },
                    {
                        or: [
                            { isNull: { fact: 'grant', field: 'level' } },
                            { eq: [{ column: 'level' }, { literal: 1 }] },
                        ],
                    },
                    {
                        and: [
                            { isNull: { fact: 'grant', field: 'level' } },
                            { eq: [{ column: 'level' }, { literal: 1 }] },
                        ],
                    },
                    {
                        or: [
                            { isNull: { fact: 'grant', field: 'until' } },
                            { gt: [{ fact: 'grant', field: 'until' }, { context: 'now' }] },
                        ],
                    },
                ],
                full: [anyRow],
            });
            expect(renderScope(scope)).to.equal(
                'widened: (some grant[true] or some pinned[true]) | (no grant[true] or some pinned[true]) | ' +
                    '(no grant[true] and level = 1) | some grant[@.level = level] | ' +
                    '(parentId in item.full[true] and no grant[true]) | no grant[true] | ' +
                    '((some grant[@.level is null] or no grant[true]) or level = 1) | ' +
                    '((some grant[@.level is null] or no grant[true]) and level = 1) | ' +
                    '(some grant[(@.until is null or @.until > 1000)] or no grant[true]); true'
            );
            expect(scope.widened).to.deep.equal([
                { path: `${at}/allow/5/condition/and/0`, reason: 'code' },
            ]);
        });

        test('Groups a boolean fact compared with one that can match no row, whose value is known', async () => {
            const rendered = async (
                operator: 'eq' | 'ne',
                principal: Principal
            ): Promise<string> => {
                const locks = [{ fact: 'locked' }, { fact: 'lockedByMe' }];
                const policy = definePolicy({
                    lamassu: '0.3',
                    subject: 'integer',
                    facts: [],
                    resources: {
                        file: {
                            key: ['id'],
                            columns: { id: 'integer' },
                            immutable: [],
                            facts: [
                                { name: 'locked', key: ['id'], type: 'boolean', relation: 'key' },
                                {
                                    name: 'lockedByMe',
                                    key: ['id'],
                                    type: 'boolean',
                                    relation: 'keyAndSubject',
                                },
                            ],
                            code: [],
                            views: {
                                base: {
                                    ...viewOf(['id'], { allow: [anyRow] }),
                                    deny: ruleList('deny', [
                                        { [operator]: locks } as unknown as Condition,
                                    ]),
                                },
                            },
                        },
                    },
                });
                const gate = createGate(policy, {
                    principal: principal as never,
                    now: 0,
                    audit: () => {},
                    sources: memorySources(policy, {
                        resources: { file: { facts: { locked: [], lockedByMe: [] } } },
                    }).sources,
                });
                return renderScope(await gate.scope('file', { views: ['base'] }));
            };
            const service: Principal = {
                kind: 'unbounded-service',
                name: 'indexer',
                reason: 'reindex',
                scope: ['file.base'],
            };
            expect(await rendered('ne', service)).to.equal('exact: true; no locked[true]');
            expect(await rendered('eq', service)).to.equal('exact: true; some locked[true]');
            // With a subject both may match a row, so neither is known
            expect(await rendered('ne', { kind: 'user', id: 1 })).to.equal('widened: true; true');
        });

        test('Widens what has no filter, and only that, each place once', async () => {
            const { widened } = await labScope({
                allow: [
                    { code: 'cleared' },
                    { not: { code: 'even' } },
                    { eq: [{ fact: 'pinned' }, { fact: 'byOwner' }] },
                    { in: [{ literal: 'x' }, { fact: 'opaque' }] },
                    { intersects: [{ fact: 'labels' }, { fact: 'labels' }] },
                    { visible: { view: 'item.full', via: ['parentId'] } },
                    { visible: { view: 'item.full', via: ['id'] } },
                ],
                full: [{ code: 'even' }],
            });
            // `cleared` reads `clearance`, which has no source: false, so nothing to widen
            expect(
                renderScope(
                    await labScope({ allow: [{ code: 'cleared' }] }, { facts: { kinds: [] } })
                )
            ).to.equal('exact: nothing; false');
            expect(widened).to.deep.equal([
                { path: `${at}/allow/0/condition`, reason: 'code' },
                { path: `${at}/allow/1/condition/not`, reason: 'code' },
                { path: `${at}/allow/2/condition`, reason: 'two-row-facts' },
                { path: `${at}/allow/3/condition`, reason: 'opaque-fact' },
                { path: `${at}/allow/4/condition`, reason: 'two-row-facts' },
                { path: '/resources/item/views/full/allow/0/condition', reason: 'code' },
            ]);
        });

        test('Folds what the request knows', async () => {
            expect(
                renderScope(
                    await labScope({ allow: [{ gt: [{ fact: 'maxLevel' }, { literal: 0 }] }] })
                )
            ).to.equal('exact: true; true');
            // Outside the scope, a delegation is unknown: never true, and negated only where there is no such row
            const delegated: Principal = {
                kind: 'delegated',
                user: 1,
                agent: 'assistant',
                scope: ['item.base'],
            };
            const delegation: Condition = { visible: { view: 'item.full', via: ['parentId'] } };
            expect(
                renderScope(
                    await labScope(
                        { allow: [anyRow, delegation], deny: [delegation], full: [anyRow] },
                        { principal: delegated }
                    )
                )
            ).to.equal('exact: true; parentId is null');
        });

        test('Inlines only a delegation to the same row, by all its key columns', async () => {
            const policy = definePolicy({
                lamassu: '0.3',
                subject: 'integer',
                facts: [],
                resources: {
                    a: {
                        key: ['id'],
                        columns: { id: 'integer' },
                        immutable: [],
                        facts: [],
                        code: [],
                        views: {
                            main: {
                                columns: ['id'],
                                allow: [
                                    {
                                        name: 'c',
                                        condition: { visible: { view: 'c.main', via: ['id'] } },
                                    },
                                ],
                                deny: [],
                                boundary: [],
                            },
                        },
                    },
                    c: {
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
                    b: {
                        key: ['id', 'part'],
                        columns: { id: 'integer', part: 'integer', other: 'integer' },
                        immutable: [],
                        facts: [],
                        code: [],
                        views: {
                            main: {
                                columns: ['id', 'part'],
                                allow: [
                                    {
                                        name: 'one',
                                        condition: { eq: [{ column: 'other' }, { literal: 1 }] },
                                    },
                                ],
                                deny: [],
                                boundary: [],
                            },
                            other: {
                                columns: ['id', 'part'],
                                allow: [
                                    {
                                        name: 'main',
                                        condition: {
                                            visible: { view: 'b.main', via: ['id', 'other'] },
                                        },
                                    },
                                ],
                                deny: [],
                                boundary: [],
                            },
                        },
                    },
                },
            });
            const noRows = (): null[] => [];
            const gate = createGate(policy, {
                principal: { kind: 'user', id: 1 },
                now: 0,
                audit: () => {},
                sources: { facts: {}, resources: { b: { load: noRows }, c: { load: noRows } } },
            });
            expect(renderScope(await gate.scope('a', { views: ['main'] }))).to.equal(
                'exact: id in c.main[open = true]; true'
            );
            expect(renderScope(await gate.scope('b', { views: ['other'] }))).to.equal(
                'exact: id,other in b.main[other = 1]; true'
            );
        });
    });
});
