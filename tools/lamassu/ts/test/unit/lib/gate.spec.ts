import type { LoaderContext, RuntimeSources } from '#internal/lib/gate.js';
import type { MemoryWorld } from '#internal/lib/memory.js';
import type { Gate, GateOptions, Policy, UntypedPolicy } from '#internal/lib/policy.js';
import type { AuditEntry, Principal } from '#internal/lib/principal.js';
import type { Verdict } from '#internal/lib/verdict.js';
import type { DomainResource, RandomWorld } from '#test/helpers/world.js';
import { runInNewContext } from 'node:vm';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import {
    LamassuCodeRuleError,
    LamassuDeniedError,
    LamassuLoaderError,
    LamassuRowError,
    LamassuUsageError,
} from '#internal/lib/errors.js';
import { createGate, definePolicy, memorySources } from '#internal/lib/policy.js';
import { asyncProperty } from '#test/helpers/async-property.js';
import { domainDocument } from '#test/helpers/domain.js';
import { isOpen, labDocument, labItems, labPolicy, labWorld } from '#test/helpers/lab.js';
import {
    domainWorld,
    pickRows,
    randomPrincipal,
    randomRequest,
    randomWorld,
} from '#test/helpers/world.js';
import { policies } from '#test/vectors/cases.js';

type Row = Readonly<Record<string, unknown>>;
type AnyGate = Gate<UntypedPolicy>;

const policy = definePolicy(domainDocument);
const documents = domainWorld.resources.document.rows;
const attachments = domainWorld.resources.attachment.rows;
const [d1, d2, d3, d4] = documents;
const ada: Principal = { kind: 'user', id: 'ada' };

interface SetUp {
    readonly policy?: Policy;
    readonly world?: MemoryWorld;
    readonly principal?: Principal;
    readonly now?: number;
    readonly change?: (sources: RuntimeSources) => RuntimeSources;
    readonly loadConcurrency?: number | undefined;
}

/**
 * Creates a gate over an in-memory world, collecting its load log and audit entries.
 *
 * @param setUp - what differs from ada's gate over the example domain at `now = 1000`
 * @returns the gate, its load log and its audit entries
 */
const gateOf = ({
    policy: gatePolicy = policy,
    world = domainWorld,
    principal = ada,
    now = 1000,
    change = sources => sources,
    loadConcurrency,
}: SetUp = {}): {
    readonly gate: AnyGate;
    readonly log: readonly unknown[];
    readonly audit: readonly AuditEntry[];
} => {
    const { sources, log } = memorySources(gatePolicy, world);
    const audit: AuditEntry[] = [];
    const gate = createGate(gatePolicy, {
        sources: change(sources as RuntimeSources) as typeof sources,
        audit: entry => {
            audit.push(entry);
        },
        principal: principal as GateOptions<UntypedPolicy>['principal'],
        now,
        ...(loadConcurrency !== undefined && { loadConcurrency }),
    });
    return { gate, log, audit };
};

const withoutLoad =
    (resources: readonly string[]) =>
    (sources: RuntimeSources): RuntimeSources => ({
        ...sources,
        resources: Object.fromEntries(
            Object.entries(sources.resources ?? {}).map(([name, resource]) => [
                name,
                resources.includes(name) ? { facts: resource.facts ?? {} } : resource,
            ])
        ),
    });

const replacing =
    (path: readonly [string, string] | readonly [string], loader: unknown) =>
    (sources: RuntimeSources): RuntimeSources => {
        if (path.length === 1) {
            return { ...sources, facts: { ...sources.facts, [path[0]]: loader } } as RuntimeSources;
        }
        const [resource, name] = path;
        const current = sources.resources?.[resource] ?? {};
        return {
            ...sources,
            resources: {
                ...sources.resources,
                [resource]:
                    name === 'load'
                        ? { ...current, load: loader }
                        : { ...current, facts: { ...current.facts, [name]: loader } },
            },
        } as RuntimeSources;
    };

/**
 * Decides one row and view in normal mode, through `require`.
 *
 * @param gate - gate to ask
 * @param resource - the row's resource
 * @param row - the row handed in
 * @param view - the one view required
 * @returns the verdict when denied, `null` when allowed
 * @rejects {Error} any error of the call but a denial
 */
const normalVerdict = async (
    gate: AnyGate,
    resource: string,
    row: Row,
    view: string
): Promise<Verdict | null> => {
    try {
        await gate.require(resource, [row], { views: [view] });
        return null;
    } catch (error) {
        if (error instanceof LamassuDeniedError) {
            return error.verdicts[0]!;
        }
        throw error;
    }
};

/**
 * Runs a call that must fail with a denial.
 *
 * @param call - the gate call, pending
 * @returns the verdicts it carries
 * @rejects {Error} any error of the call but a denial, and an error when it succeeds
 */
const deniedBy = async (call: Promise<unknown>): Promise<readonly Verdict[]> => {
    try {
        await call;
    } catch (error) {
        if (error instanceof LamassuDeniedError) {
            return error.verdicts;
        }
        throw error;
    }
    throw new Error('Expected a denial');
};

/**
 * Waits for a call that must fail.
 *
 * @param call - the gate call, pending
 * @returns what it rejected with, or `null` when it succeeded
 */
const rejectionOf = async (call: Promise<unknown>): Promise<unknown> => {
    try {
        await call;
    } catch (error) {
        return error;
    }
    return null;
};

const without = (row: Row, ...columns: readonly string[]): Row =>
    Object.fromEntries(Object.entries(row).filter(([column]) => !columns.includes(column)));

const outcomes = (verdict: Verdict): string[] =>
    verdict.rules.map(rule => `${rule.kind} ${rule.rule}: ${rule.outcome}`);

suite('gate', () => {
    test('Filters rows, loading only the facts the rules still need, in tier order', async () => {
        const { sources, log } = memorySources(policy, domainWorld);
        const audit: unknown[] = [];
        const gate = createGate(policy, {
            principal: { kind: 'user', id: 'ada' },
            now: 1000,
            audit: entry => {
                audit.push(entry);
            },
            sources,
        });
        const { visible, deniedCount } = await gate.filter('document', documents, {
            views: ['envelope'],
            optional: ['body'],
        });
        expect(
            visible.map(row => [row.id, (row.views as { body: { granted: boolean } }).body.granted])
        ).to.deep.equal([
            ['d1', true],
            ['d3', true],
            ['d4', false],
        ]);
        expect(deniedCount).to.equal(1);
        expect(log).to.deep.equal([
            { fact: 'memberWorkspaces' },
            { fact: 'adminOrgs' },
            { fact: 'suspended' },
            { resource: 'document', fact: 'share', keys: [{ id: 'd2' }, { id: 'd3' }] },
            { resource: 'document', fact: 'orgAncestors', keys: [{ orgId: 'acme' }] },
            // Not for d2: no allow rule of its body can hold any more, so its legal hold can't matter
            {
                resource: 'document',
                fact: 'legalHold',
                keys: [{ id: 'd1' }, { id: 'd3' }, { id: 'd4' }],
            },
            { resource: 'folder', keys: [{ id: 'f2' }] },
            { resource: 'folder', fact: 'orgAncestors', keys: [{ orgId: 'acme' }] },
        ]);
        expect(audit).to.deep.equal([]);
    });

    test('Never loads a fact only deny rules read for a row no allow rule can hold, whatever its name', async () => {
        const { gate, log } = gateOf();
        const { visible } = await gate.filter('document', [d2, d3], { views: ['body'] });
        expect(visible.map(row => row.id)).to.deep.equal(['d3']);
        // The legal hold sorts first by name, but loads last, and only for d3: once orgAncestors shows ada
        // administers none of d2's orgs, no allow rule of d2's body can hold
        expect(log).to.deep.equal([
            { fact: 'memberWorkspaces' },
            { fact: 'adminOrgs' },
            { fact: 'suspended' },
            { resource: 'document', fact: 'share', keys: [{ id: 'd2' }, { id: 'd3' }] },
            { resource: 'document', fact: 'orgAncestors', keys: [{ orgId: 'acme' }] },
            { resource: 'document', fact: 'legalHold', keys: [{ id: 'd3' }] },
        ]);
    });

    suite('createGate', () => {
        test('Refuses options that are not valid', () => {
            const { sources } = memorySources(policy, domainWorld);
            const valid = { audit: () => {}, principal: ada, now: 1000, sources };
            for (const [options, message] of [
                [null, 'createGate needs options'],
                [{ ...valid, now: 1.5 }, 'now must be a safe integer'],
                [{ ...valid, now: '1000' }, 'now must be a safe integer'],
                [{ ...valid, audit: undefined }, 'audit must be a function'],
                [{ ...valid, sources: null }, 'sources must be an object'],
                [{ ...valid, sources: [] }, 'sources must be an object'],
                [
                    { ...valid, loadConcurency: 4 },
                    'createGate takes no option "loadConcurency" (did you mean "loadConcurrency"?)',
                ],
                [
                    { ...valid, timezone: undefined, clock: 0 },
                    'createGate takes no option "clock" (it takes audit, loadConcurrency, now, principal, sources)',
                ],
                ...[0, -1, 1.5, Number.NaN, Infinity, 2 ** 53, '2', null].map(
                    loadConcurrency =>
                        [
                            { ...valid, loadConcurrency },
                            'loadConcurrency must be a positive safe integer',
                        ] as const
                ),
            ] as const) {
                expect(() => createGate(policy, options as never)).to.throw(
                    LamassuUsageError,
                    message
                );
            }
        });

        test('Refuses sources that are instances of a class, whose methods would not be read', () => {
            class DocumentSources {
                readonly #rows: readonly unknown[] = [];

                public load(): readonly unknown[] {
                    return this.#rows;
                }
            }
            const { sources } = memorySources(policy, domainWorld);
            const { facts, resources } = sources;
            for (const [given, path] of [
                [Object.create(sources) as object, 'sources'],
                [{ facts, resources: Object.create(resources) as object }, 'sources.resources'],
                [
                    { facts, resources: { ...resources, document: new DocumentSources() } },
                    'sources.resources.document',
                ],
            ] as const) {
                expect(() =>
                    createGate(policy, {
                        principal: ada,
                        now: 1000,
                        sources: given as never,
                        audit: () => {},
                    })
                ).to.throw(LamassuUsageError, `${path} must be a plain object, not an instance`);
            }
            // No prototype, and the Object.prototype of another realm, are plain
            for (const plain of [
                Object.assign(Object.create(null) as object, sources),
                Object.assign(runInNewContext('({})') as object, sources),
            ]) {
                createGate(policy, {
                    principal: ada,
                    now: 1000,
                    sources: plain,
                    audit: () => {},
                });
            }
        });

        test('Refuses sources the policy has no use for, or that are not functions', () => {
            const loader = () => [];
            for (const [sources, message] of [
                [{ fact: {} }, 'sources may have only facts and resources, not "fact"'],
                [{ facts: [] }, 'sources.facts must be an object'],
                [{ facts: { suspend: loader } }, 'sources.facts names "suspend"'],
                [{ facts: { suspended: false } }, 'sources.facts.suspended must be a function'],
                [{ resources: null }, 'sources.resources must be an object'],
                [{ resources: { doc: {} } }, 'sources.resources names "doc"'],
                [{ resources: { document: [] } }, 'sources.resources.document must be an object'],
                [
                    { resources: { document: { facts: [] } } },
                    'sources.resources.document.facts must be an object',
                ],
                [
                    { resources: { document: { loader } } },
                    'sources.resources.document may have only load and facts, not "loader"',
                ],
                [
                    { resources: { document: { load: {} } } },
                    'sources.resources.document.load must be a function',
                ],
                [
                    { resources: { document: { facts: { hold: loader } } } },
                    'sources.resources.document.facts names "hold"',
                ],
                [
                    { resources: { document: { facts: { share: 'loader' } } } },
                    'sources.resources.document.facts.share must be a function',
                ],
            ] as const) {
                expect(() =>
                    createGate(policy, {
                        principal: ada,
                        now: 1000,
                        sources: sources as never,
                        audit: () => {},
                    })
                ).to.throw(LamassuUsageError, message);
            }
        });

        test('Refuses to start without a source a deny rule reads', () => {
            for (const sources of [{}, { facts: { suspended: undefined }, resources: {} }]) {
                expect(() =>
                    createGate(policy, {
                        principal: ada,
                        now: 1000,
                        sources: sources as never,
                        audit: () => {},
                    })
                ).to.throw(
                    LamassuUsageError,
                    "Missing sources for facts that deny rules read: facts.suspended, resources.document.facts.legalHold. Without them the gate couldn't deny, so it refuses to start"
                );
            }
            expect(() =>
                createGate(labPolicy(), {
                    principal: { kind: 'user', id: 7 },
                    now: 1000,
                    sources: { facts: { banned: () => false }, resources: {} },
                    audit: () => {},
                })
            ).to.throw(LamassuUsageError, 'deny rules read: resources.team.load.');
        });

        test('Starts with only the sources deny rules read, skipping the allow rules that need the rest', async () => {
            const gate = createGate(policy, {
                principal: ada,
                now: 1000,
                sources: {
                    facts: { suspended: () => false },
                    resources: {
                        document: {
                            facts: { legalHold: keys => keys.map(key => ({ key, value: false })) },
                        },
                    },
                },
                audit: () => {},
            });
            const [verdict] = await gate.explain('document', [d2], { views: ['body'] });
            expect(verdict).to.deep.equal({
                resource: 'document',
                key: { id: 'd2' },
                view: 'body',
                decision: 'deny',
                decidedBy: { kind: 'no-allow' },
                definite: false,
                tier: 0,
                rules: [
                    { kind: 'deny', rule: 'legalHold', outcome: 'no' },
                    { kind: 'deny', rule: 'suspended', outcome: 'no' },
                    { kind: 'allow', rule: 'author', outcome: 'no' },
                    {
                        kind: 'allow',
                        rule: 'member',
                        outcome: 'unknown',
                        causes: ['missing-source'],
                        missingFacts: ['memberWorkspaces'],
                    },
                    {
                        kind: 'allow',
                        rule: 'orgAdmin',
                        outcome: 'unknown',
                        causes: ['missing-source'],
                        missingFacts: ['adminOrgs', 'orgAncestors'],
                    },
                    {
                        kind: 'allow',
                        rule: 'shared',
                        outcome: 'unknown',
                        causes: ['missing-source'],
                        missingFacts: ['share'],
                    },
                ],
                reasons: [],
            });
        });

        test('Reports an unbounded service once, when created', async () => {
            const principal: Principal = {
                kind: 'unbounded-service',
                name: 'indexer',
                reason: 'reindex',
                scope: ['document.envelope'],
            };
            const { gate, audit } = gateOf({ now: 5, principal });
            await gate.filter('document', documents, { views: ['envelope'] });
            expect(audit).to.deep.equal([
                { kind: 'unbounded-service', reason: 'reindex', now: 5, principal },
            ]);
        });

        test('Shares loads between concurrent calls, so none asks for a key twice', async () => {
            const { gate, log } = gateOf();
            await Promise.all([
                gate.filter('attachment', attachments, { views: ['content'] }),
                gate.filter('attachment', attachments, { views: ['content'] }),
                gate.read('document', { id: 'd1' }, { views: ['body'] }),
                gate.filter('document', documents, { views: ['body'] }),
            ]);
            const asked = log.flatMap(entry => {
                const { fact, resource, keys } = entry as {
                    fact?: string;
                    resource?: string;
                    keys?: readonly unknown[];
                };
                return keys === undefined
                    ? String(fact)
                    : keys.map(
                          key => `${String(resource)}.${fact ?? 'load'} ${JSON.stringify(key)}`
                      );
            });
            expect(asked).to.deep.equal([...new Set(asked)]);
            expect(asked).to.include('memberWorkspaces');
        });

        test('Fails every call waiting on a load that failed', async () => {
            const { gate } = gateOf({
                change: replacing(['memberWorkspaces'], async () => {
                    await Promise.resolve();
                    return 'w1';
                }),
            });
            const calls = [
                gate.filter('document', documents, { views: ['envelope'] }),
                gate.filter('document', documents, { views: ['envelope'] }),
            ];
            for (const call of calls) {
                await expect(call).to.be.rejectedWith(LamassuLoaderError, 'memberWorkspaces');
            }
            await expect(
                gate.filter('document', documents, { views: ['envelope'] })
            ).to.be.rejectedWith(LamassuLoaderError, 'memberWorkspaces');
        });

        test('Tells loaders the subject and now', async () => {
            const contexts: unknown[] = [];
            const isSuspended = (context: unknown): boolean => {
                contexts.push(context);
                return false;
            };
            for (const principal of [
                ada,
                { kind: 'delegated', user: 'bob', agent: 'assistant', scope: ['folder.envelope'] },
                { kind: 'service', name: 'mailer', about: 'cy', scope: ['folder.envelope'] },
                {
                    kind: 'unbounded-service',
                    name: 'indexer',
                    reason: 'reindex',
                    scope: ['folder.envelope'],
                },
            ] as const) {
                const { gate } = gateOf({
                    change: replacing(['suspended'], isSuspended),
                    now: 42,
                    principal,
                });
                await gate.explain('folder', domainWorld.resources.folder.rows, {
                    views: ['envelope'],
                });
            }
            expect(contexts).to.deep.equal([
                { subject: 'ada', now: 42 },
                { subject: 'bob', now: 42 },
                { subject: 'cy', now: 42 },
                { subject: null, now: 42 },
            ]);
        });
    });

    suite('Deciding', () => {
        test('Lets a deny rule override an allow rule that held, loading only what the deny rule reads', async () => {
            const { gate, log } = gateOf({
                world: { ...domainWorld, facts: { ...domainWorld.facts, suspended: true } },
            });
            const [verdict] = await deniedBy(
                gate.require('document', [d1], { views: ['envelope'] })
            );
            expect(verdict).to.deep.equal({
                resource: 'document',
                key: { id: 'd1' },
                view: 'envelope',
                decision: 'deny',
                decidedBy: { kind: 'deny', rule: 'suspended' },
                definite: true,
                tier: 3,
                rules: [
                    { kind: 'deny', rule: 'suspended', outcome: 'deny' },
                    { kind: 'allow', rule: 'author', outcome: 'allow' },
                    { kind: 'allow', rule: 'member', outcome: 'not-evaluated' },
                    { kind: 'allow', rule: 'shared', outcome: 'not-evaluated' },
                    { kind: 'allow', rule: 'inVisibleFolder', outcome: 'not-evaluated' },
                ],
                reasons: ['suspended'],
            });
            expect(log).to.deep.equal([{ fact: 'suspended' }]);
        });

        const noAllowWorld = {
            facts: { memberWorkspaces: ['w1'], suspended: false },
            resources: {
                document: {
                    rows: documents,
                    facts: { legalHold: domainWorld.resources.document.facts.legalHold },
                },
            },
        } satisfies MemoryWorld;

        test('Denies once no allow rule can hold, without waiting on deny rules', async () => {
            const { gate, log } = gateOf({ world: noAllowWorld });
            const [verdict] = await deniedBy(
                gate.require('document', [d3], { views: ['envelope'] })
            );
            expect(verdict).to.deep.equal({
                resource: 'document',
                key: { id: 'd3' },
                view: 'envelope',
                decision: 'deny',
                decidedBy: { kind: 'no-allow' },
                definite: false,
                tier: 1,
                rules: [
                    { kind: 'deny', rule: 'suspended', outcome: 'not-evaluated' },
                    { kind: 'allow', rule: 'author', outcome: 'no' },
                    { kind: 'allow', rule: 'member', outcome: 'no' },
                    {
                        kind: 'allow',
                        rule: 'shared',
                        outcome: 'unknown',
                        causes: ['missing-source'],
                        missingFacts: ['share'],
                    },
                    // Document d3 has no folder: a null via value is false at every tier, so no loader is needed
                    { kind: 'allow', rule: 'inVisibleFolder', outcome: 'no' },
                ],
                reasons: ['not-a-member'],
            });
            expect(log).to.deep.equal([{ fact: 'memberWorkspaces' }]);
        });

        test('Explains every rule, with the decision, deciding rule and tier of normal mode', async () => {
            const { gate, log } = gateOf({ world: noAllowWorld });
            const [verdict] = await gate.explain('document', [d3], { views: ['envelope'] });
            expect(verdict?.decidedBy).to.deep.equal({ kind: 'no-allow' });
            expect(verdict?.tier).to.equal(1);
            expect(outcomes(verdict!)).to.deep.equal([
                'deny suspended: no',
                'allow author: no',
                'allow member: no',
                'allow shared: unknown',
                'allow inVisibleFolder: no',
            ]);
            expect(log).to.deep.equal([{ fact: 'memberWorkspaces' }, { fact: 'suspended' }]);
        });

        test('Names the first allow rule in declaration order that held', async () => {
            const { gate } = gateOf();
            const [verdict] = await gate.explain('document', [d1], { views: ['envelope'] });
            expect(verdict).to.deep.equal({
                resource: 'document',
                key: { id: 'd1' },
                view: 'envelope',
                decision: 'allow',
                decidedBy: { kind: 'allow', rule: 'author' },
                definite: true,
                tier: 3,
                rules: [
                    { kind: 'deny', rule: 'suspended', outcome: 'no' },
                    { kind: 'allow', rule: 'author', outcome: 'allow' },
                    { kind: 'allow', rule: 'member', outcome: 'allow' },
                    { kind: 'allow', rule: 'shared', outcome: 'no' },
                    { kind: 'allow', rule: 'inVisibleFolder', outcome: 'allow' },
                ],
                reasons: [],
            });
        });

        test('Gives the reasons of every rule in play for no-allow, without duplicates', async () => {
            const { gate } = gateOf({
                policy: labPolicy(),
                world: labWorld,
                principal: { kind: 'user', id: 7 },
            });
            const [verdict] = await deniedBy(
                gate.require('item', [labItems[3]], { views: ['summary'] })
            );
            expect(verdict?.decidedBy).to.deep.equal({ kind: 'no-allow' });
            expect(verdict?.reasons).to.deep.equal(['closed']);
        });

        test('Freezes verdicts', async () => {
            const { gate } = gateOf({ world: noAllowWorld });
            const [verdict] = await gate.explain('document', [d3], { views: ['envelope'] });
            for (const part of [
                verdict,
                verdict?.key,
                verdict?.decidedBy,
                verdict?.rules,
                verdict?.rules[3],
                (verdict?.rules[3] as { missingFacts: readonly string[] }).missingFacts,
                verdict?.reasons,
            ]) {
                expect(Object.isFrozen(part)).to.equal(true);
            }
        });

        test('Keeps a fact hidden from rules until its tier, even when an earlier call loaded it', async () => {
            const cold = gateOf().gate;
            const { gate: warm } = gateOf();
            await warm.explain('document', documents, { views: ['envelope', 'body'] });
            expect(await warm.explain('document', [d1], { views: ['envelope'] })).to.deep.equal(
                await cold.explain('document', [d1], { views: ['envelope'] })
            );
            expect(await normalVerdict(warm, 'document', d2, 'envelope')).to.deep.equal(
                await normalVerdict(gateOf().gate, 'document', d2, 'envelope')
            );
        });
    });

    test('Gives a relational fact its absent value for a key that matches no row, and asks for an opaque one', async () => {
        const seen: unknown[] = [];
        const absentPolicy = definePolicy(
            {
                lamassu: '0.3',
                subject: 'integer',
                facts: [],
                resources: {
                    item: {
                        key: ['id'],
                        columns: { id: 'integer', ownerId: 'integer?' },
                        immutable: [],
                        facts: [
                            {
                                name: 'tags',
                                key: ['ownerId'],
                                type: 'set<string>',
                                relation: 'key',
                            },
                            { name: 'owned', key: ['ownerId'], type: 'boolean', relation: 'key' },
                            {
                                name: 'profile',
                                key: ['ownerId'],
                                type: { fields: { level: 'integer?' }, nullable: true },
                                relation: 'key',
                            },
                            { name: 'opaque', key: ['ownerId'], type: 'boolean' },
                        ],
                        code: [
                            { name: 'inspect', columns: [], facts: ['tags', 'owned', 'profile'] },
                        ],
                        views: {
                            read: {
                                columns: ['id'],
                                allow: [
                                    {
                                        name: 'unowned',
                                        condition: {
                                            not: { eq: [{ fact: 'owned' }, { literal: true }] },
                                        },
                                    },
                                ],
                                deny: [
                                    { name: 'inspected', condition: { code: 'inspect' } },
                                    {
                                        name: 'opaque',
                                        condition: { eq: [{ fact: 'opaque' }, { literal: true }] },
                                    },
                                ],
                                boundary: [],
                            },
                        },
                    },
                },
            },
            {
                code: {
                    item: {
                        inspect: (_row, facts) => {
                            seen.push(facts);
                            return false;
                        },
                    },
                },
            }
        );
        const { sources, log } = memorySources(absentPolicy, {
            resources: {
                item: {
                    // Loaders for every fact, which the absent values never call
                    facts: {
                        tags: [],
                        owned: [],
                        profile: [],
                        opaque: [{ key: { ownerId: null }, value: false }],
                    },
                },
            },
        });
        const gate = createGate(absentPolicy, {
            sources,
            principal: { kind: 'user', id: 1 },
            now: 0,
            audit: () => {},
        });
        const { visible } = await gate.filter('item', [{ id: 1, ownerId: null }], {
            views: ['read'],
        });
        expect(visible).to.deep.equal([{ id: 1, views: {} }]);
        expect(seen).to.deep.equal([{ tags: [], owned: false, profile: null }]);
        expect(log).to.deep.equal([
            { resource: 'item', fact: 'opaque', keys: [{ ownerId: null }] },
        ]);
    });

    test('Says when a row holds a column only by inheritance, which is never read', async () => {
        const { gate } = gateOf();
        class DocumentRow {
            public readonly id = 'd1';
            readonly #author = 'ada';

            public get createdBy(): string {
                return this.#author;
            }
        }
        await expect(
            gate.filter('document', [new DocumentRow()] as never, { views: ['envelope'] })
        ).to.be.rejectedWith(
            LamassuRowError,
            'got missing: the row has it by inheritance, and only its own properties are read'
        );
        await expect(
            gate.filter('document', [{ id: 'd1' }] as never, { views: ['envelope'] })
        ).to.be.rejectedWith(LamassuRowError, /got missing$/v);
    });

    test('Gives a code rule every value as its types say, whichever encoding it came in', async () => {
        const type = { fields: { until: 'timestamp?', levels: 'set<integer>' }, nullable: true };
        const read: unknown[] = [];
        const dated = definePolicy(
            {
                lamassu: '0.3',
                subject: 'integer',
                facts: [{ name: 'since', type: 'timestamp' }],
                resources: {
                    item: {
                        key: ['id'],
                        columns: { id: 'integer', at: 'timestamp', refs: 'set<integer>' },
                        immutable: [],
                        facts: [{ type, name: 'grant', key: ['id'] }],
                        code: [
                            {
                                name: 'rush',
                                columns: ['id', 'at', 'refs'],
                                facts: ['grant', 'since'],
                            },
                        ],
                        views: {
                            read: {
                                columns: ['id', 'at', 'refs'],
                                allow: [{ name: 'rushed', condition: { code: 'rush' } }],
                                deny: [],
                                boundary: [],
                            },
                        },
                    },
                },
            },
            {
                code: {
                    item: {
                        rush: (row, facts) => {
                            read.push({ ...row, ...facts });
                            const { grant } = facts as { grant: { levels: number[] } };
                            expect(Object.isFrozen(row.refs)).to.equal(true);
                            expect(Object.isFrozen(grant)).to.equal(true);
                            expect(Object.isFrozen(grant.levels)).to.equal(true);
                            return true;
                        },
                    },
                },
            }
        );
        const gate = createGate(dated, {
            principal: { kind: 'user', id: 1 },
            now: 0,
            audit: () => {},
            sources: {
                facts: { since: () => new Date(20) },
                resources: {
                    item: {
                        facts: {
                            grant: keys =>
                                keys.map(key => ({
                                    key,
                                    value: { until: new Date(30), levels: [2n, 1] },
                                })),
                        },
                    },
                },
            },
        });
        const rows = [{ id: 1n, at: new Date(11), refs: [3n, 4] }];
        const { visible } = await gate.filter('item', rows, { views: ['read'] });
        expect(read).to.deep.equal([
            { id: 1, at: 11, refs: [3, 4], grant: { until: 30, levels: [2, 1] }, since: 20 },
        ]);
        expect(visible).to.deep.equal([{ ...rows[0], views: {} }]);
    });

    test('Gives a code rule an empty set fact it cannot change, so every key still reads as empty', async () => {
        const given: unknown[] = [];
        const emptyPolicy = definePolicy(
            {
                lamassu: '0.3',
                subject: 'integer',
                facts: [],
                resources: {
                    item: {
                        key: ['id'],
                        columns: { id: 'integer', ownerId: 'integer?' },
                        immutable: [],
                        facts: [
                            {
                                name: 'tags',
                                key: ['ownerId'],
                                type: 'set<string>',
                                relation: 'key',
                            },
                        ],
                        code: [{ name: 'tamper', columns: [], facts: ['tags'] }],
                        views: {
                            read: {
                                columns: ['id'],
                                allow: [
                                    {
                                        name: 'tagged',
                                        condition: { in: [{ literal: 'x' }, { fact: 'tags' }] },
                                    },
                                ],
                                deny: [{ name: 'tampered', condition: { code: 'tamper' } }],
                                boundary: [],
                            },
                        },
                    },
                },
            },
            {
                code: {
                    item: {
                        tamper: (_row, facts) => {
                            const { tags } = facts as { tags: string[] };
                            given.push(tags);
                            try {
                                tags.push('x');
                            } catch {
                                // Frozen: the push is what's tested, not its error
                            }
                            return false;
                        },
                    },
                },
            }
        );
        const { sources } = memorySources(emptyPolicy, {
            resources: {
                item: {
                    facts: {
                        tags: [
                            { key: { ownerId: 1 }, value: [] },
                            { key: { ownerId: 2 }, value: [] },
                        ],
                    },
                },
            },
        });
        const gate = createGate(emptyPolicy, {
            sources,
            principal: { kind: 'user', id: 1 },
            now: 0,
            audit: () => {},
        });
        // A loaded empty set, the absent one, and another key's loaded empty set, then each again
        const rows = [
            { id: 1, ownerId: 1 },
            { id: 2, ownerId: null },
            { id: 3, ownerId: 2 },
        ];
        for (const call of [rows, rows.toReversed()]) {
            const verdicts = await gate.explain('item', call, { views: ['read'] });
            expect(verdicts.map(verdict => outcomes(verdict))).to.deep.equal(
                call.map(() => ['deny tampered: no', 'allow tagged: no'])
            );
        }
        expect(given).to.have.length(6);
        for (const tags of given) {
            expect(tags).to.deep.equal([]);
            expect(Object.isFrozen(tags)).to.equal(true);
        }
    });

    test('Leaves the rules a decision did not need not-evaluated', async () => {
        const ruleOutcomes = async (principal: Principal, row: Row): Promise<readonly string[]> => {
            const verdict = await normalVerdict(
                gateOf({ principal }).gate,
                'document',
                row,
                'body'
            );
            return verdict?.rules.map(rule => rule.outcome) ?? [];
        };
        // Body denies by legalHold and suspended, and allows by author, member, orgAdmin and shared
        // No allow rule can hold, so legalHold never loads
        expect(await ruleOutcomes(ada, d2)).to.deep.equal([
            'not-evaluated',
            'no',
            'no',
            'no',
            'no',
            'no',
        ]);
        // Once member holds, the allow rules after it are skipped; legalHold then denies
        expect(await ruleOutcomes(ada, d4)).to.deep.equal([
            'deny',
            'no',
            'no',
            'allow',
            'not-evaluated',
            'not-evaluated',
        ]);
        expect(await ruleOutcomes({ kind: 'user', id: 'bob' }, d4)).to.deep.equal([
            'deny',
            'no',
            'allow',
            'not-evaluated',
            'not-evaluated',
            'not-evaluated',
        ]);
        // Even an allow rule decidable in the same step as the one that held
        const anyone = definePolicy({
            ...domainDocument,
            resources: {
                ...domainDocument.resources,
                document: {
                    ...domainDocument.resources.document,
                    views: {
                        ...domainDocument.resources.document.views,
                        body: {
                            ...domainDocument.resources.document.views.body,
                            allow: [
                                ...domainDocument.resources.document.views.body.allow,
                                { name: 'anyone', condition: { const: true } },
                            ],
                        },
                    },
                },
            },
        });
        const verdict = await normalVerdict(
            gateOf({ policy: anyone, principal: { kind: 'user', id: 'bob' } }).gate,
            'document',
            d4,
            'body'
        );
        expect(verdict?.rules.at(-1)?.outcome).to.equal('not-evaluated');
    });

    suite('Delegations', () => {
        const folderAdminWorld = {
            ...domainWorld,
            facts: { memberWorkspaces: [], adminOrgs: ['holding'], suspended: false },
        } satisfies MemoryWorld;

        test('Decides a delegated view with the same principal, loading the target rows by key', async () => {
            const { gate, log } = gateOf({ world: folderAdminWorld });
            const { visible } = await gate.filter('document', [d2, d4], { views: ['envelope'] });
            expect(visible.map(row => row.id)).to.deep.equal(['d2', 'd4']);
            expect(log).to.deep.equal([
                { fact: 'memberWorkspaces' },
                { fact: 'suspended' },
                { resource: 'document', fact: 'share', keys: [{ id: 'd2' }, { id: 'd4' }] },
                { resource: 'folder', keys: [{ id: 'f2' }, { id: 'f1' }] },
                { fact: 'adminOrgs' },
                { resource: 'folder', fact: 'orgAncestors', keys: [{ orgId: 'acme' }] },
            ]);
        });

        test('Treats a null via value or a missing target row as not visible', async () => {
            const { gate, log } = gateOf({
                world: {
                    ...folderAdminWorld,
                    resources: {
                        ...folderAdminWorld.resources,
                        document: { facts: { legalHold: [] } },
                    },
                },
            });
            const lost = { ...d2, id: 'd9', folderId: 'f9' };
            const verdicts = await gate.explain('document', [d3, lost], { views: ['envelope'] });
            expect(
                verdicts.map(verdict => [verdict.decidedBy, verdict.rules.at(-1)])
            ).to.deep.equal([
                [{ kind: 'no-allow' }, { kind: 'allow', rule: 'inVisibleFolder', outcome: 'no' }],
                [{ kind: 'no-allow' }, { kind: 'allow', rule: 'inVisibleFolder', outcome: 'no' }],
            ]);
            expect(log).to.deep.include({ resource: 'folder', keys: [{ id: 'f9' }] });
            expect(
                log.filter(entry => (entry as { resource?: string }).resource === 'folder')
            ).to.have.length(1);
        });

        test('Applies the scope at every hop', async () => {
            const delegated = (scope: readonly string[]): Principal => ({
                kind: 'delegated',
                user: 'ada',
                agent: 'assistant',
                scope,
            });
            const narrow = gateOf({
                world: folderAdminWorld,
                principal: delegated(['document.envelope']),
            });
            const [verdict] = await deniedBy(
                narrow.gate.require('document', [d4], { views: ['envelope'] })
            );
            expect(verdict?.decidedBy).to.deep.equal({ kind: 'no-allow' });
            expect(verdict?.definite).to.equal(false);
            // The hop's view is outside scope: unknown, with the cause, and the folder isn't loaded
            expect(verdict?.rules.at(-1)).to.deep.equal({
                kind: 'allow',
                rule: 'inVisibleFolder',
                outcome: 'unknown',
                causes: ['outside-scope'],
            });
            expect(
                narrow.log.filter(entry => (entry as { resource?: string }).resource === 'folder')
            ).to.deep.equal([]);
            const wide = gateOf({
                world: folderAdminWorld,
                principal: delegated(['document.envelope', 'folder.envelope']),
            });
            expect(
                await wide.gate.require('document', [d4], { views: ['envelope'] })
            ).to.have.length(1);
        });

        suite('Settles a view denied on unknowns before a delegation reads it', () => {
            // `outer.o` is allowed exactly when `target.v` is definitely denied
            const settlePolicy = definePolicy({
                lamassu: '0.3',
                subject: 'string',
                facts: [],
                resources: {
                    target: {
                        key: ['id'],
                        columns: { id: 'string', flag: 'boolean?' },
                        immutable: [],
                        facts: [
                            { name: 'granted', key: ['id'], type: 'boolean' },
                            { name: 'blocked', key: ['id'], type: 'boolean' },
                        ],
                        code: [],
                        views: {
                            v: {
                                columns: ['id'],
                                allow: [
                                    {
                                        name: 'granted',
                                        condition: { eq: [{ fact: 'granted' }, { literal: true }] },
                                    },
                                ],
                                deny: [
                                    {
                                        name: 'flagged',
                                        condition: { eq: [{ column: 'flag' }, { literal: true }] },
                                    },
                                    {
                                        name: 'blocked',
                                        condition: { eq: [{ fact: 'blocked' }, { literal: true }] },
                                    },
                                ],
                                boundary: [],
                            },
                            // Allowed exactly when the same row's `v` is definitely denied
                            w: {
                                columns: ['id'],
                                allow: [
                                    {
                                        name: 'vDenied',
                                        condition: {
                                            not: { visible: { view: 'target.v', via: ['id'] } },
                                        },
                                    },
                                ],
                                deny: [],
                                boundary: [],
                            },
                        },
                    },
                    outer: {
                        key: ['id'],
                        columns: { id: 'string', targetId: 'string' },
                        immutable: [],
                        facts: [],
                        code: [],
                        views: {
                            o: {
                                columns: ['id'],
                                allow: [
                                    {
                                        name: 'targetDenied',
                                        condition: {
                                            not: {
                                                visible: { view: 'target.v', via: ['targetId'] },
                                            },
                                        },
                                    },
                                ],
                                deny: [],
                                boundary: [],
                            },
                            p: {
                                columns: ['id'],
                                allow: [],
                                deny: [
                                    {
                                        name: 'targetVisible',
                                        condition: {
                                            visible: { view: 'target.v', via: ['targetId'] },
                                        },
                                    },
                                ],
                                boundary: [],
                            },
                        },
                    },
                },
            });
            const settleWorld = (
                flag: boolean | null,
                facts: Readonly<Record<string, boolean>>
            ): MemoryWorld => ({
                resources: {
                    target: {
                        rows: [{ id: 't', flag }],
                        facts: Object.fromEntries(
                            Object.entries(facts).map(([name, value]) => [
                                name,
                                [{ key: { id: 't' }, value }],
                            ])
                        ),
                    },
                },
            });
            const outer = [{ id: 'o', targetId: 't' }];

            test('An unknown deny rule, then every allow rule definitely false', async () => {
                const { gate, log } = gateOf({
                    policy: settlePolicy,
                    world: settleWorld(null, { granted: false, blocked: false }),
                });
                const [verdict] = await gate.explain('outer', outer, { views: ['o'] });
                expect(verdict?.decision).to.equal('allow');
                // Definite once `granted` is false: `blocked` never loads
                expect(log).to.deep.equal([
                    { resource: 'target', keys: [{ id: 't' }] },
                    { resource: 'target', fact: 'granted', keys: [{ id: 't' }] },
                ]);
            });

            test('A delegation to the same row settles too', async () => {
                const { gate } = gateOf({
                    policy: settlePolicy,
                    world: settleWorld(null, { granted: false, blocked: false }),
                });
                const [verdict] = await gate.explain('target', [{ id: 't', flag: null }], {
                    views: ['w'],
                });
                expect(verdict?.decision).to.equal('allow');
            });

            test('An unknown allow rule, then a deny rule definitely true', async () => {
                const { gate } = gateOf({
                    policy: settlePolicy,
                    world: settleWorld(false, { blocked: true }),
                });
                const [verdict] = await gate.explain('outer', outer, { views: ['o'] });
                expect(verdict?.decision).to.equal('allow');
            });

            test('Unknown when nothing settles it, with the causes', async () => {
                const { gate } = gateOf({
                    policy: settlePolicy,
                    world: settleWorld(null, { blocked: false }),
                });
                const [verdict] = await gate.explain('outer', outer, { views: ['o'] });
                expect(verdict?.decision).to.equal('deny');
                expect(verdict?.rules).to.deep.equal([
                    {
                        kind: 'allow',
                        rule: 'targetDenied',
                        outcome: 'unknown',
                        causes: ['missing-source', 'null'],
                    },
                ]);
            });

            test('An unbounded service is definitely denied only by a deny rule', async () => {
                const unbounded = (isBlocked: boolean): AnyGate =>
                    gateOf({
                        policy: settlePolicy,
                        world: settleWorld(null, { granted: false, blocked: isBlocked }),
                        principal: {
                            kind: 'unbounded-service',
                            name: 'indexer',
                            reason: 'reindex',
                            scope: ['outer.p', 'target.v'],
                        },
                    }).gate;
                // `outer.p` is denied unless `target.v` is definitely denied
                const [blocked] = await unbounded(true).explain('outer', outer, { views: ['p'] });
                expect(blocked?.decidedBy).to.deep.equal({ kind: 'unbounded-service' });
                const [open] = await unbounded(false).explain('outer', outer, { views: ['p'] });
                expect(open?.decidedBy).to.deep.equal({ kind: 'deny', rule: 'targetVisible' });
                expect(open?.definite).to.equal(false);
            });
        });

        test('Decides a self-delegation from the row at hand, with no loader', async () => {
            const { gate, log } = gateOf({
                policy: labPolicy(),
                world: labWorld,
                principal: { kind: 'user', id: 7 },
                change: withoutLoad(['item']),
            });
            const [verdict] = await gate.explain('item', [labItems[0]], { views: ['detail'] });
            expect(verdict).to.deep.equal({
                resource: 'item',
                key: { id: 1 },
                view: 'detail',
                decision: 'allow',
                decidedBy: { kind: 'allow', rule: 'summaryVisible' },
                definite: true,
                tier: 5,
                rules: [
                    { kind: 'deny', rule: 'draft', outcome: 'no' },
                    { kind: 'deny', rule: 'teamClosed', outcome: 'no' },
                    { kind: 'allow', rule: 'summaryVisible', outcome: 'allow' },
                ],
                reasons: [],
            });
            expect(log).to.deep.equal([
                { fact: 'banned' },
                { resource: 'team', keys: [{ id: 1 }] },
            ]);
        });

        test('Skips a delegation a rule stopped needing before its tier', async () => {
            const { gate, log } = gateOf({
                policy: labPolicy(),
                world: labWorld,
                principal: { kind: 'user', id: 7 },
            });
            const [verdict] = await gate.explain('item', [labItems[0]], { views: ['board'] });
            expect([verdict?.decision, verdict?.decidedBy, verdict?.tier]).to.deep.equal([
                'allow',
                { kind: 'allow', rule: 'flaggedOrTeam' },
                5,
            ]);
            expect(log).to.deep.equal([
                { resource: 'item', fact: 'flag', keys: [{ id: 1 }] },
                { resource: 'team', keys: [{ id: 1 }] },
            ]);
        });

        test('Gives no reason for a deny rule without one', async () => {
            const { gate } = gateOf({
                policy: labPolicy(),
                world: labWorld,
                principal: { kind: 'user', id: 8 },
            });
            const verdicts = await deniedBy(
                gate.require('item', [labItems[3], labItems[2]], { views: ['detail'] })
            );
            expect(
                verdicts.map(verdict => [verdict.key, verdict.decidedBy, verdict.reasons])
            ).to.deep.equal([
                [{ id: 4 }, { kind: 'deny', rule: 'teamClosed' }, []],
                [{ id: 3 }, { kind: 'deny', rule: 'teamClosed' }, []],
            ]);
        });

        test('Loads each target row once per gate, and decides each target once per view and key', async () => {
            const { gate, log } = gateOf({ world: folderAdminWorld });
            await gate.explain('document', [d1, d4], { views: ['envelope'] });
            const loads = log.length;
            await gate.filter('document', [d4, d1], { views: ['envelope'] });
            expect(
                await gate.read('folder', { id: 'f1' }, { views: ['envelope'] })
            ).to.have.property('found', true);
            expect(log.slice(loads)).to.deep.equal([]);
        });
    });

    test("Decides a delegation's target once per gate, so its code rules run and are audited once", async () => {
        let runs = 0;
        const tickets = definePolicy(
            {
                lamassu: '0.3',
                subject: 'string',
                facts: [],
                resources: {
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
                                        condition: {
                                            visible: { view: 'ticket.summary', via: ['ticketId'] },
                                        },
                                    },
                                ],
                                deny: [],
                                boundary: [],
                            },
                        },
                    },
                    ticket: {
                        key: ['id'],
                        columns: { id: 'string' },
                        immutable: [],
                        facts: [],
                        code: [{ name: 'open', columns: [], facts: [] }],
                        views: {
                            summary: {
                                columns: ['id'],
                                allow: [{ name: 'isOpen', condition: { code: 'open' } }],
                                deny: [],
                                boundary: [],
                            },
                        },
                    },
                },
            },
            {
                code: {
                    ticket: {
                        open: () => {
                            runs += 1;
                            return true;
                        },
                    },
                },
            }
        );
        const audit: unknown[] = [];
        const gate = createGate(tickets, {
            principal: ada,
            now: 0,
            sources: {
                facts: {},
                resources: { ticket: { load: keys => keys.map(key => ({ ...key })) } },
            },
            audit: entry => {
                audit.push(entry);
            },
        });
        const comments = [
            { id: 'c1', ticketId: 't1' },
            { id: 'c2', ticketId: 't2' },
        ];
        const first = await gate.filter('comment', comments.slice(0, 1), { views: ['text'] });
        expect(first.visible.map(row => row.id)).to.deep.equal(['c1']);
        const { visible } = await gate.filter('comment', comments, { views: ['text'] });
        expect(visible.map(row => row.id)).to.deep.equal(['c1', 'c2']);
        expect(runs).to.equal(2);
        expect(audit.map(entry => (entry as { keys: unknown }).keys)).to.deep.equal([
            [{ id: 't1' }],
            [{ id: 't2' }],
        ]);
    });

    suite('Principals', () => {
        test('Denies a view outside a delegated scope before any rule runs', async () => {
            const principal: Principal = {
                kind: 'delegated',
                user: 'ada',
                agent: 'assistant',
                scope: ['document.envelope'],
            };
            const { gate, log } = gateOf({ principal });
            const [verdict] = await deniedBy(gate.require('document', [d1], { views: ['body'] }));
            expect(verdict).to.deep.equal({
                resource: 'document',
                key: { id: 'd1' },
                view: 'body',
                decision: 'deny',
                decidedBy: { kind: 'outside-scope' },
                definite: false,
                tier: 0,
                rules: [
                    { kind: 'deny', rule: 'legalHold', outcome: 'outside-scope' },
                    { kind: 'deny', rule: 'suspended', outcome: 'outside-scope' },
                    { kind: 'allow', rule: 'author', outcome: 'outside-scope' },
                    { kind: 'allow', rule: 'member', outcome: 'outside-scope' },
                    { kind: 'allow', rule: 'orgAdmin', outcome: 'outside-scope' },
                    { kind: 'allow', rule: 'shared', outcome: 'outside-scope' },
                ],
                reasons: [],
            });
            expect(log).to.deep.equal([]);
            const { visible } = await gate.filter('document', [d1], {
                views: ['envelope'],
                optional: ['body'],
            });
            expect(visible).to.deep.equal([
                {
                    id: 'd1',
                    title: 'Roadmap',
                    folderId: 'f1',
                    workspaceId: 'w1',
                    orgId: 'acme',
                    createdBy: 'ada',
                    createdAt: 1000,
                    views: { body: { granted: false } },
                },
            ]);
        });

        test('Replaces allow rules with boundary rules for a service, keeping deny rules', async () => {
            const principal: Principal = {
                kind: 'service',
                name: 'mailer',
                about: 'ada',
                scope: ['document.envelope', 'document.body'],
            };
            const { gate } = gateOf({ principal });
            const verdicts = await gate.explain('document', [d1, d4], { views: ['body'] });
            expect(verdicts.map(verdict => [verdict.decidedBy, outcomes(verdict)])).to.deep.equal([
                [
                    { kind: 'boundary', rule: 'author' },
                    [
                        'deny legalHold: no',
                        'deny suspended: no',
                        'boundary author: allow',
                        'boundary member: allow',
                    ],
                ],
                [
                    { kind: 'deny', rule: 'legalHold' },
                    [
                        'deny legalHold: deny',
                        'deny suspended: no',
                        'boundary author: no',
                        'boundary member: allow',
                    ],
                ],
            ]);
            const envelope = await gate.explain('document', [d1], { views: ['envelope'] });
            expect(envelope.map(verdict => outcomes(verdict))).to.deep.equal([
                [
                    'deny suspended: no',
                    'boundary author: allow',
                    'boundary member: allow',
                    'boundary orgMember: no',
                ],
            ]);
        });

        test("Needs the columns of the views a row's rules delegate to on the same row", async () => {
            const delegating = definePolicy({
                ...domainDocument,
                resources: {
                    ...domainDocument.resources,
                    document: {
                        ...domainDocument.resources.document,
                        views: {
                            ...domainDocument.resources.document.views,
                            body: {
                                ...domainDocument.resources.document.views.body,
                                allow: [
                                    {
                                        name: 'envelope',
                                        condition: {
                                            visible: { view: 'document.envelope', via: ['id'] },
                                        },
                                    },
                                ],
                            },
                        },
                    },
                },
            });
            // Only envelope's inVisibleFolder reads folderId, and legalHold denies d4 before envelope is decided
            const { gate } = gateOf({ policy: delegating });
            await expect(
                gate.filter('document', [without(d4, 'folderId')], { views: ['body'] })
            ).to.be.rejectedWith(LamassuRowError, 'folderId');
        });

        test('Needs the same columns of a row whoever asks', async () => {
            const titledNear = definePolicy({
                ...domainDocument,
                resources: {
                    ...domainDocument.resources,
                    document: {
                        ...domainDocument.resources.document,
                        views: {
                            ...domainDocument.resources.document.views,
                            body: {
                                ...domainDocument.resources.document.views.body,
                                boundary: [
                                    {
                                        name: 'titled',
                                        condition: { eq: [{ column: 'title' }, { literal: 'x' }] },
                                    },
                                ],
                            },
                        },
                    },
                },
            });
            const row = without(d1, 'title');
            // Only a service's boundary rule reads title, yet a user, and a principal outside scope, must hand it in too
            for (const principal of [
                ada,
                { kind: 'delegated', user: 'ada', agent: 'bot', scope: ['folder.envelope'] },
                { kind: 'service', name: 'mailer', about: 'ada', scope: ['document.body'] },
            ] as const) {
                const { gate } = gateOf({ policy: titledNear, principal });
                await expect(
                    gate.filter('document', [row], { views: ['body'] })
                ).to.be.rejectedWith(LamassuRowError, 'document.title');
            }
        });

        test('Allows a service nothing on a view without boundary rules', async () => {
            const { gate } = gateOf({
                policy: definePolicy({
                    ...domainDocument,
                    resources: {
                        ...domainDocument.resources,
                        document: {
                            ...domainDocument.resources.document,
                            views: {
                                ...domainDocument.resources.document.views,
                                body: {
                                    ...domainDocument.resources.document.views.body,
                                    boundary: [],
                                },
                            },
                        },
                    },
                }),
                principal: {
                    kind: 'service',
                    name: 'mailer',
                    about: 'ada',
                    scope: ['document.envelope', 'document.body'],
                },
            });
            expect(await gate.filter('document', documents, { views: ['body'] })).to.deep.equal({
                visible: [],
                deniedCount: 4,
            });
            const { visible } = await gate.filter('document', documents, { views: ['envelope'] });
            expect(visible).to.have.length.above(0);
        });

        test('Allows an unbounded service every view in scope unless a deny rule holds', async () => {
            const principal: Principal = {
                kind: 'unbounded-service',
                name: 'indexer',
                reason: 'reindex',
                scope: ['document.body'],
            };
            const { gate } = gateOf({ principal });
            const verdicts = await gate.explain('document', [d1, d4], {
                views: ['body', 'envelope'],
            });
            expect(
                verdicts.map(verdict => [verdict.decision, verdict.decidedBy, verdict.tier])
            ).to.deep.equal([
                ['allow', { kind: 'unbounded-service' }, 6],
                ['deny', { kind: 'outside-scope' }, 0],
                ['deny', { kind: 'deny', rule: 'legalHold' }, 6],
                ['deny', { kind: 'outside-scope' }, 0],
            ]);
            expect(verdicts[0]?.rules).to.deep.equal([
                { kind: 'deny', rule: 'legalHold', outcome: 'no' },
                { kind: 'deny', rule: 'suspended', outcome: 'no' },
            ]);
        });
    });

    suite('Calls', () => {
        test("Returns the key and the required views' columns, and each optional view as granted or not, frozen", async () => {
            const { gate } = gateOf();
            const { visible } = await gate.filter('document', [d1, d4], {
                views: ['body'],
                optional: ['envelope'],
            });
            expect(visible).to.deep.equal([
                {
                    id: 'd1',
                    body: 'Ship it',
                    views: {
                        envelope: {
                            granted: true,
                            value: {
                                id: 'd1',
                                title: 'Roadmap',
                                folderId: 'f1',
                                workspaceId: 'w1',
                                orgId: 'acme',
                                createdBy: 'ada',
                                createdAt: 1000,
                            },
                        },
                    },
                },
            ]);
            const [row] = visible;
            const envelope = (row?.views as { envelope: { value: unknown } }).envelope;
            for (const part of [visible, row, row?.views, envelope, envelope.value]) {
                expect(Object.isFrozen(part)).to.equal(true);
            }
            const result = await gate.filter('document', [], { views: ['body'] });
            expect(result).to.deep.equal({ visible: [], deniedCount: 0 });
            expect(Object.isFrozen(result)).to.equal(true);
        });

        test('Requires every row, with the verdict of each denied row and required view, in order', async () => {
            const { gate } = gateOf();
            const verdicts = await deniedBy(
                gate.require('document', [d2, d1, d4], { views: ['envelope', 'body'] })
            );
            expect(
                verdicts.map(verdict => [verdict.key, verdict.view, verdict.decidedBy])
            ).to.deep.equal([
                [{ id: 'd2' }, 'envelope', { kind: 'no-allow' }],
                [{ id: 'd2' }, 'body', { kind: 'no-allow' }],
                [{ id: 'd4' }, 'body', { kind: 'deny', rule: 'legalHold' }],
            ]);
            const rows = await gate.require('document', [d1, d3], { views: ['envelope'] });
            expect(rows.map(row => row.id)).to.deep.equal(['d1', 'd3']);
            expect(Object.isFrozen(rows)).to.equal(true);
        });

        test('Names at most three denials in the message', async () => {
            const { gate } = gateOf({
                world: { ...domainWorld, facts: { ...domainWorld.facts, suspended: true } },
            });
            await expect(
                gate.require('document', [d1, d2], { views: ['envelope'] })
            ).to.be.rejectedWith(
                LamassuDeniedError,
                'Denied 2 of the required rows and views: document.envelope {"id":"d1"}, document.envelope {"id":"d2"}'
            );
            await expect(
                gate.require('document', documents, { views: ['envelope'] })
            ).to.be.rejectedWith(
                LamassuDeniedError,
                /^Denied 4 of .*, document\.envelope \{"id":"d3"\}, \.\.\.$/v
            );
        });

        test('Reads a row by key, reporting a denied row and a missing one alike', async () => {
            const { gate, log } = gateOf();
            expect(await gate.read('document', { id: 'd1' }, { views: ['body'] })).to.deep.equal({
                found: true,
                value: { id: 'd1', body: 'Ship it', views: {} },
            });
            const denied = await gate.read('document', { id: 'd2' }, { views: ['body'] });
            const missing = await gate.read('document', { id: 'd9' }, { views: ['body'] });
            expect(denied).to.deep.equal({ found: false });
            expect(missing).to.deep.equal(denied);
            expect(Object.isFrozen(denied)).to.equal(true);
            expect(Object.isFrozen(missing)).to.equal(true);
            const loads = log.length;
            await gate.read('document', { id: 'd9' }, { views: ['body'] });
            expect(log.slice(loads)).to.deep.equal([]);
            expect(log.filter(entry => !('fact' in (entry as object)))).to.deep.equal([
                { resource: 'document', keys: [{ id: 'd1' }] },
                { resource: 'document', keys: [{ id: 'd2' }] },
                { resource: 'document', keys: [{ id: 'd9' }] },
            ]);
        });

        test('Lets require pass a row whose optional view is denied', async () => {
            const { gate } = gateOf();
            const [row] = await gate.require('document', [d4], {
                views: ['envelope'],
                optional: ['body'],
            });
            expect(row?.views).to.deep.equal({ body: { granted: false } });
        });

        test('Names every key column when read is not given a key object', async () => {
            const { gate } = gateOf({
                policy: definePolicy(policies.calendar),
                world: { resources: { slot: { facts: { frozenAt: [] } } } },
            });
            await expect(gate.read('slot', 'r1' as never, { views: ['open'] })).to.be.rejectedWith(
                LamassuUsageError,
                'read needs a key object: { roomId, day }'
            );
        });

        test('Refuses a key that is not valid, or a resource without a loader', async () => {
            const { gate, log } = gateOf({ change: withoutLoad(['folder']) });
            for (const [key, message] of [
                ['d1', 'read needs a key object: { id }'],
                [null, 'read needs a key object: { id }'],
                [{ id: 'd1', title: 'x' }, "title isn't a key column of document"],
                [{ id: 1 }, 'key id must be string, got number 1'],
                [{}, 'key id must be string, got missing'],
            ] as const) {
                await expect(
                    gate.read('document', key as never, { views: ['body'] })
                ).to.be.rejectedWith(LamassuUsageError, message);
            }
            await expect(
                gate.read('document', { id: 'd1' }, { views: [] as never })
            ).to.be.rejectedWith(LamassuUsageError, 'views must name at least one required view');
            await expect(
                gate.read('folder', { id: 'f1' }, { views: ['envelope'] })
            ).to.be.rejectedWith(
                LamassuUsageError,
                'No loader for folder (sources.resources.folder.load)'
            );
            expect(log).to.deep.equal([]);
        });

        test('Explains every row and view, row by row', async () => {
            const { gate } = gateOf();
            const verdicts = await gate.explain('document', [d4, d1], {
                views: ['body', 'envelope'],
            });
            expect(
                verdicts.map(verdict => [verdict.key.id, verdict.view, verdict.decision])
            ).to.deep.equal([
                ['d4', 'body', 'deny'],
                ['d4', 'envelope', 'allow'],
                ['d1', 'body', 'allow'],
                ['d1', 'envelope', 'allow'],
            ]);
            expect(Object.isFrozen(verdicts)).to.equal(true);
            // Optional views come after the required ones, and are explained alike
            expect(
                await gate.explain('document', [d4, d1], {
                    views: ['envelope'],
                    optional: ['body'],
                })
            ).to.deep.equal([verdicts[1], verdicts[0], verdicts[3], verdicts[2]]);
        });

        test('Refuses views that are not valid', async () => {
            const { gate } = gateOf();
            for (const [views, message] of [
                [null, 'views must name at least one required view'],
                [{}, 'views must name at least one required view'],
                [{ views: 'body' }, 'views must name at least one required view'],
                [{ views: [] }, 'views must name at least one required view'],
                [{ views: ['body'], optional: 'envelope' }, 'views.optional must be an array'],
                [{ views: ['body'], optional: ['body'] }, 'View "body" is asked for twice'],
                [{ views: ['body', 'body'] }, 'View "body" is asked for twice'],
                [{ views: ['title'] }, 'document has no view "title"'],
                [{ views: ['body'], optional: [7n] }, 'document has no view bigint 7'],
                [{ views: [7n, 7n] }, 'View bigint 7 is asked for twice'],
            ] as const) {
                // Every call takes the same view request
                for (const call of [
                    async () => gate.filter('document', [d1], views as never),
                    async () => gate.require('document', [d1], views as never),
                    async () => gate.explain('document', [d1], views as never),
                    async () => gate.fromCopies('document', [d1], views as never),
                ]) {
                    await expect(call()).to.be.rejectedWith(LamassuUsageError, message);
                }
                await expect(
                    gate.read('document', { id: 'd1' }, views as never)
                ).to.be.rejectedWith(LamassuUsageError, message);
            }
            // Arguments are checked before any row, so a usage error wins over a row error
            await expect(
                gate.filter('document', [{ title: 'x' }], { views: ['nope'] } as never)
            ).to.be.rejectedWith(LamassuUsageError, 'document has no view "nope"');
            await expect(
                gate.unsafeBypass('nope', [{ title: 'x' }], { reason: '' })
            ).to.be.rejectedWith(LamassuUsageError, 'The policy has no resource "nope"');
            for (const [resource, named] of [
                ['memo', '"memo"'],
                [7, 'number 7'],
            ] as const) {
                await expect(
                    gate.filter(resource as never, [], { views: ['body'] })
                ).to.be.rejectedWith(LamassuUsageError, `The policy has no resource ${named}`);
            }
        });

        test('Refuses rows that lack a column the rules or views read, or hold the wrong type', async () => {
            const { gate } = gateOf();
            await expect(
                gate.filter('document', 'd1' as never, { views: ['body'] })
            ).to.be.rejectedWith(LamassuUsageError, 'rows must be an array');
            for (const [row, view, column, message] of [
                [null, 'body', '*', 'document.*: must be an object'],
                [[d1], 'body', '*', 'document.*: must be an object'],
                [
                    { ...d1, createdBy: undefined },
                    'body',
                    'createdBy',
                    'document.createdBy: must be string, got missing',
                ],
                [
                    { ...d1, createdAt: new Date(Number.NaN) },
                    'envelope',
                    'createdAt',
                    'document.createdAt: must be timestamp, got an invalid Date',
                ],
                [
                    { ...d1, workspaceId: null },
                    'body',
                    'workspaceId',
                    "document.workspaceId: is null, but string isn't nullable",
                ],
                [{ id: 'd1', body: 'x' }, 'body', 'createdBy', 'document.createdBy'],
                [{ ...d1, body: 1 }, 'body', 'body', 'document.body: must be string'],
            ] as const) {
                const error = await rejectionOf(
                    gate.filter('document', [row as never], { views: [view] })
                );
                expect(error).to.be.instanceOf(LamassuRowError);
                expect((error as LamassuRowError).message).to.contain(message);
                expect((error as LamassuRowError).column).to.equal(column);
                expect((error as LamassuRowError).resource).to.equal('document');
            }
            // Only the columns the rules and views asked for are read: a timestamp no rule reads isn't checked
            const envelopeOnly = without(d1, 'body', 'archivedAt');
            expect(
                await gate.filter('document', [{ ...d1, createdAt: 'never' }], {
                    views: ['body'],
                })
            ).to.have.property('deniedCount', 0);
            expect(
                await gate.filter('document', [envelopeOnly], { views: ['envelope'] })
            ).to.have.property('deniedCount', 0);
        });

        test('Decides from copies with copy-safe rules only, leaving the rest to recheck', async () => {
            const { gate, log } = gateOf();
            expect(
                await gate.fromCopies('attachment', attachments, { views: ['content'] })
            ).to.deep.equal({
                allowed: [],
                denied: [{ id: 'a2' }],
                recheck: [{ id: 'a1' }, { id: 'a3' }],
            });
            const copy = without(attachments[0], 'malware');
            expect(
                await gate.fromCopies('attachment', [copy], { views: ['content'] })
            ).to.deep.equal({
                allowed: [],
                denied: [],
                recheck: [{ id: 'a1' }],
            });
            const result = await gate.fromCopies('document', [d2, d1], {
                views: ['envelope', 'body'],
            });
            expect(result).to.deep.equal({
                allowed: [
                    {
                        id: 'd1',
                        title: 'Roadmap',
                        folderId: 'f1',
                        workspaceId: 'w1',
                        orgId: 'acme',
                        createdBy: 'ada',
                        createdAt: 1000,
                        body: 'Ship it',
                        views: {},
                    },
                ],
                denied: [{ id: 'd2' }],
                recheck: [],
            });
            for (const part of [
                result,
                result.allowed,
                result.denied,
                result.recheck,
                result.allowed[0],
            ]) {
                expect(Object.isFrozen(part)).to.equal(true);
            }
            expect(log).to.deep.include({
                resource: 'document',
                keys: [{ id: 'd1' }, { id: 'd4' }],
            });
        });

        test('Rechecks a copy when any deny rule is not copy-safe', async () => {
            const retitled = definePolicy({
                ...domainDocument,
                resources: {
                    ...domainDocument.resources,
                    document: {
                        ...domainDocument.resources.document,
                        views: {
                            ...domainDocument.resources.document.views,
                            body: {
                                ...domainDocument.resources.document.views.body,
                                deny: [
                                    ...domainDocument.resources.document.views.body.deny,
                                    {
                                        name: 'retitled',
                                        condition: { eq: [{ column: 'title' }, { literal: 'x' }] },
                                    },
                                ],
                            },
                        },
                    },
                },
            });
            // The deny rules legalHold and suspended are copy-safe, and title can change
            const { gate } = gateOf({ policy: retitled });
            expect(await gate.fromCopies('document', [d1], { views: ['body'] })).to.deep.equal({
                allowed: [],
                denied: [],
                recheck: [{ id: 'd1' }],
            });
        });

        test('Allows a copy only when its optional views are decided too', async () => {
            const { gate } = gateOf();
            const result = await gate.fromCopies('document', [d2, d1], {
                views: ['envelope'],
                optional: ['body'],
            });
            expect(result).to.deep.equal({
                allowed: [
                    {
                        id: 'd1',
                        title: 'Roadmap',
                        folderId: 'f1',
                        workspaceId: 'w1',
                        orgId: 'acme',
                        createdBy: 'ada',
                        createdAt: 1000,
                        views: { body: { granted: true, value: { id: 'd1', body: 'Ship it' } } },
                    },
                ],
                denied: [{ id: 'd2' }],
                recheck: [],
            });
            const lab = gateOf({
                policy: labPolicy(),
                world: { ...labWorld, facts: { banned: false } },
                principal: { kind: 'user', id: 7 },
            });
            // Item 1's summary is decided from the copy, but its detail needs the code rule, so it is rechecked; item
            // 3's detail is denied by a copy-safe rule, so it is allowed without it
            expect(
                await lab.gate.fromCopies('item', labItems, {
                    views: ['summary'],
                    optional: ['detail'],
                })
            ).to.deep.equal({
                allowed: [{ id: 3, title: 'Three', views: { detail: { granted: false } } }],
                denied: [],
                recheck: [{ id: 1 }, { id: 2 }, { id: 4 }],
            });
        });

        test('Rechecks a copy when only a rule that is not copy-safe could allow it', async () => {
            const { gate } = gateOf({
                policy: labPolicy(),
                world: { ...labWorld, facts: { banned: false } },
                principal: { kind: 'user', id: 7 },
            });
            expect(await gate.fromCopies('item', labItems, { views: ['summary'] })).to.deep.equal({
                allowed: [
                    { id: 1, title: 'One', views: {} },
                    { id: 3, title: 'Three', views: {} },
                ],
                denied: [],
                recheck: [{ id: 2 }, { id: 4 }],
            });
            const banned = gateOf({
                policy: labPolicy(),
                world: { ...labWorld, facts: { banned: true } },
                principal: { kind: 'user', id: 7 },
            });
            expect(
                await banned.gate.fromCopies('item', labItems, { views: ['summary'] })
            ).to.deep.equal({
                allowed: [],
                denied: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }],
                recheck: [],
            });
        });

        test('Never evaluates a rule that is not copy-safe on a copy, even one that would hold', async () => {
            // A rule on the title, which can change: on every copy it would hold, deny or allow
            const titled = {
                name: 'titled',
                condition: { ne: [{ column: 'title' }, { literal: 'x' }] },
            } as const;
            const { summary } = labDocument.resources.item.views;
            const withSummary = (view: object) =>
                definePolicy(
                    {
                        ...labDocument,
                        resources: {
                            ...labDocument.resources,
                            item: {
                                ...labDocument.resources.item,
                                views: {
                                    ...labDocument.resources.item.views,
                                    summary: { ...summary, ...view },
                                },
                            },
                        },
                    },
                    { code: { item: { isOpen } } }
                );
            const fromCopies = async (gatePolicy: ReturnType<typeof definePolicy>) =>
                gateOf({
                    policy: gatePolicy,
                    world: labWorld,
                    principal: { kind: 'user', id: 7 },
                }).gate.fromCopies('item', labItems, { views: ['summary'] });
            // As an allow rule, it can't allow a copy no copy-safe rule allows
            expect(
                await fromCopies(withSummary({ allow: [...summary.allow, titled] }))
            ).to.deep.equal({
                allowed: [
                    { id: 1, title: 'One', views: {} },
                    { id: 3, title: 'Three', views: {} },
                ],
                denied: [],
                recheck: [{ id: 2 }, { id: 4 }],
            });
            // As a deny rule, it can't deny one: every copy is rechecked
            expect(
                await fromCopies(withSummary({ deny: [...summary.deny, titled] }))
            ).to.deep.equal({
                allowed: [],
                denied: [],
                recheck: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }],
            });
        });

        test('Returns from a bypass the rows it audited, even when the array changes meanwhile', async () => {
            const rows: Row[] = [d2];
            const keys: unknown[] = [];
            const gate = createGate(policy, {
                sources: memorySources(policy, domainWorld).sources,
                principal: ada,
                now: 1000,
                audit: entry => {
                    keys.push(entry.kind === 'bypass' ? entry.keys : null);
                    rows[0] = d4;
                },
            });
            expect(
                await gate.unsafeBypass('document', rows, { reason: 'migration' })
            ).to.deep.equal([d2]);
            expect(keys).to.deep.equal([[{ id: 'd2' }]]);
        });

        test('Returns rows unchecked from a bypass, and audits it', async () => {
            const { gate, audit, log } = gateOf();
            const rows = [d2, d4];
            const bypassed = await gate.unsafeBypass('document', rows, { reason: 'migration' });
            expect(bypassed).to.deep.equal(rows);
            expect(bypassed).to.not.equal(rows);
            expect(Object.isFrozen(bypassed)).to.equal(true);
            expect(audit).to.deep.equal([
                {
                    kind: 'bypass',
                    principal: ada,
                    resource: 'document',
                    keys: [{ id: 'd2' }, { id: 'd4' }],
                    reason: 'migration',
                    now: 1000,
                },
            ]);
            expect(log).to.deep.equal([]);
            for (const options of [
                undefined,
                {},
                { reason: '' },
                { reason: '  ' },
                { reason: 5 },
            ]) {
                await expect(
                    gate.unsafeBypass('document', rows, options as never)
                ).to.be.rejectedWith(LamassuUsageError, 'unsafeBypass needs a reason');
            }
            await expect(
                gate.unsafeBypass('document', 'd1' as never, { reason: 'migration' })
            ).to.be.rejectedWith(LamassuUsageError, 'rows must be an array');
            await expect(
                gate.unsafeBypass('nope', rows, { reason: 'migration' })
            ).to.be.rejectedWith(LamassuUsageError, 'The policy has no resource "nope"');
            await expect(
                gate.unsafeBypass('document', [{ title: 'x' }], { reason: 'migration' })
            ).to.be.rejectedWith(LamassuRowError, 'document.id');
            expect(audit).to.have.length(1);
        });

        test('Awaits the audit sink, and fails the call when it rejects', async () => {
            const { sources } = memorySources(policy, domainWorld);
            const accepted: AuditEntry[] = [];
            let isRejecting = false;
            const gate = createGate(policy, {
                sources,
                principal: ada,
                now: 1000,
                audit: async entry => {
                    await Promise.resolve();
                    if (isRejecting) {
                        throw new Error('audit store down');
                    }
                    accepted.push(entry);
                },
            });
            expect(
                await gate.unsafeBypass('document', [d1], { reason: 'migration' })
            ).to.deep.equal([d1]);
            expect(accepted).to.have.length(1);
            isRejecting = true;
            await expect(
                gate.unsafeBypass('document', [d1], { reason: 'migration' })
            ).to.be.rejectedWith(Error, 'audit store down');

            const unbounded = {
                sources,
                principal: {
                    kind: 'unbounded-service',
                    name: 'indexer',
                    reason: 'reindex',
                    scope: ['document.envelope'],
                },
                now: 1000,
            } as const;
            const rejecting = createGate(policy, {
                ...unbounded,
                audit: async () => {
                    await Promise.resolve();
                    throw new Error('audit store down');
                },
            });
            for (const call of [
                rejecting.filter('document', [d1], { views: ['envelope'] }),
                rejecting.read('document', { id: 'd1' }, { views: ['envelope'] }),
                rejecting.explain('document', [d1], { views: ['envelope'] }),
            ]) {
                await expect(call).to.be.rejectedWith(Error, 'audit store down');
            }
            expect(() =>
                createGate(policy, {
                    ...unbounded,
                    audit: () => {
                        throw new Error('audit store down');
                    },
                })
            ).to.throw(Error, 'audit store down');
        });
    });

    suite('Code rules', () => {
        test('Runs a code rule once its facts load, and audits the keys each call ran it for', async () => {
            const runs: unknown[] = [];
            const { gate, audit, log } = gateOf({
                policy: labPolicy((row, facts, context) => {
                    runs.push({ row, facts, context });
                    return row.status === 'open' && facts.flag === true;
                }),
                world: labWorld,
                principal: { kind: 'user', id: 7 },
                now: 9,
            });
            const { visible } = await gate.filter(
                'item',
                [labItems[1], labItems[0], labItems[2], labItems[1]],
                {
                    views: ['summary'],
                }
            );
            expect(visible.map(row => row.id)).to.deep.equal([2, 1, 3, 2]);
            expect(runs).to.deep.equal([
                { row: { status: 'open' }, facts: { flag: true }, context: { now: 9, subject: 7 } },
                {
                    row: { status: 'closed' },
                    facts: { flag: false },
                    context: { now: 9, subject: 7 },
                },
                { row: { status: 'open' }, facts: { flag: true }, context: { now: 9, subject: 7 } },
            ]);
            expect(audit).to.deep.equal([
                {
                    kind: 'code-rule',
                    principal: { kind: 'user', id: 7 },
                    resource: 'item',
                    rule: 'isOpen',
                    keys: [{ id: 2 }, { id: 3 }],
                    now: 9,
                },
            ]);
            expect(Object.isFrozen((audit[0] as { keys: unknown }).keys)).to.equal(true);
            expect(log).to.deep.equal([
                { fact: 'banned' },
                { resource: 'item', fact: 'flag', keys: [{ id: 2 }, { id: 3 }] },
                { resource: 'item', fact: 'score', keys: [{ id: 3 }] },
            ]);
            await gate.filter('item', [labItems[0]], { views: ['summary'] });
            expect(audit).to.have.length(1);
        });

        test('Audits each code rule that ran on its own', async () => {
            const twoRules = definePolicy(
                {
                    ...labDocument,
                    resources: {
                        ...labDocument.resources,
                        item: {
                            ...labDocument.resources.item,
                            code: [
                                ...labDocument.resources.item.code,
                                { name: 'isTitled', columns: ['title'], facts: [] },
                            ],
                            views: {
                                ...labDocument.resources.item.views,
                                summary: {
                                    ...labDocument.resources.item.views.summary,
                                    allow: [
                                        { name: 'titled', condition: { code: 'isTitled' } },
                                        ...labDocument.resources.item.views.summary.allow,
                                    ],
                                },
                            },
                        },
                    },
                },
                { code: { item: { isOpen: () => true, isTitled: () => false } } }
            );
            const { gate, audit } = gateOf({
                policy: twoRules,
                world: labWorld,
                principal: { kind: 'user', id: 7 },
                now: 9,
            });
            await gate.filter('item', [labItems[1]], { views: ['summary'] });
            expect(
                audit.map(entry => [entry.kind, (entry as { rule?: string }).rule])
            ).to.deep.equal([
                ['code-rule', 'isTitled'],
                ['code-rule', 'isOpen'],
            ]);
        });

        test('Audits a code rule that ran even when the call then fails', async () => {
            const { gate, audit } = gateOf({
                policy: labPolicy(),
                world: labWorld,
                principal: { kind: 'user', id: 7 },
                change: replacing(['item', 'score'], (keys: readonly unknown[]) =>
                    keys.map(key => ({ key, value: 'high' }))
                ),
            });
            await expect(
                gate.filter('item', [labItems[2]], { views: ['summary'] })
            ).to.be.rejectedWith(
                LamassuLoaderError,
                'Loader item.score: key [3]: must be integer, got string "high"'
            );
            expect(audit).to.deep.equal([
                {
                    kind: 'code-rule',
                    principal: { kind: 'user', id: 7 },
                    resource: 'item',
                    rule: 'isOpen',
                    keys: [{ id: 3 }],
                    now: 1000,
                },
            ]);
        });

        test('Refuses a code rule that returns something other than a boolean', async () => {
            const { gate, audit } = gateOf({
                policy: labPolicy(),
                world: labWorld,
                principal: { kind: 'user', id: 7 },
            });
            await expect(
                gate.explain('item', [{ ...labItems[1], status: 'weird' }], { views: ['summary'] })
            ).to.be.rejectedWith(LamassuCodeRuleError, 'Code rule item.isOpen: returned string');
            expect(audit).to.have.length(1);
        });
    });

    suite('Loaders', () => {
        const body = async (
            change: (sources: RuntimeSources) => RuntimeSources
        ): Promise<unknown> =>
            rejectionOf(gateOf({ change }).gate.filter('document', [d2, d3], { views: ['body'] }));

        test('Fails closed when a loader breaks its contract', async () => {
            for (const [change, loader, message] of [
                [
                    replacing(['memberWorkspaces'], () => 'w1'),
                    'memberWorkspaces',
                    'must be an array of strings, got string "w1"',
                ],
                [
                    replacing(['memberWorkspaces'], () => {}),
                    'memberWorkspaces',
                    'must be an array of strings, got missing',
                ],
                [
                    replacing(['suspended'], async () => 1),
                    'suspended',
                    'must be boolean, got number 1',
                ],
                [
                    replacing(['document', 'share'], () => ({})),
                    'document.share',
                    'must return an array of { key, value }, one for each key, got object {}',
                ],
                // Values by place, as a query's rows mapped to one column would be
                [
                    replacing(['document', 'share'], () => [null, null]),
                    'document.share',
                    'answer 0 must be { key, value }, with the key it answers, got object null',
                ],
                [
                    replacing(['document', 'share'], () => [{ key: { id: 'd2' }, value: null }]),
                    'document.share',
                    'didn\'t answer key {"id":"d3"}',
                ],
                [
                    replacing(['document', 'share'], () => [
                        { key: { id: 'd2' }, value: null },
                        { key: { id: 'd3' } },
                    ]),
                    'document.share',
                    'didn\'t answer key {"id":"d3"}',
                ],
                [
                    replacing(['document', 'share'], () => [
                        { key: { id: 'd2' }, value: null },
                        { key: { id: 'd3' }, value: null },
                        { key: { id: 'd2' }, value: null },
                    ]),
                    'document.share',
                    'answered key {"id":"d2"} twice',
                ],
                [
                    replacing(['document', 'share'], () => [
                        { key: { id: 'd2' }, value: null },
                        { key: { id: 'd9' }, value: null },
                        { key: { id: 'd3' }, value: null },
                    ]),
                    'document.share',
                    'answer 1 is for a key it wasn\'t asked for (id: string "d9")',
                ],
                [
                    replacing(['document', 'share'], () => [{ key: { id: 2n }, value: null }]),
                    'document.share',
                    "answer 0 is for a key it wasn't asked for (id: bigint 2)",
                ],
                [
                    replacing(['document', 'share'], () => [
                        { key: { documentId: 'd2' }, value: null },
                    ]),
                    'document.share',
                    "answer 0 is for a key it wasn't asked for (id: missing)",
                ],
                [
                    replacing(['document', 'share'], () => [
                        { key: { id: 'd2' }, value: null },
                        {
                            key: { id: 'd3' },
                            value: { views: ['body'], expiresAt: new Date(Number.NaN) },
                        },
                    ]),
                    'document.share',
                    'key ["d3"]: field expiresAt must be timestamp?, got an invalid Date',
                ],
                [
                    replacing(['document', 'share'], () => [
                        { key: { id: 'd2' }, value: null },
                        { key: { id: 'd3' }, value: { views: ['body'], expiresAt: 1.5 } },
                    ]),
                    'document.share',
                    'field expiresAt must be timestamp?, got 1.5, not a safe integer',
                ],
            ] as const) {
                const error = await body(change);
                expect(error).to.be.instanceOf(LamassuLoaderError);
                expect((error as LamassuLoaderError).loader).to.equal(loader);
                expect((error as LamassuLoaderError).message).to.contain(message);
            }
        });

        test('Fails closed when a resource loader does not answer each key in its place', async () => {
            const world = { ...domainWorld, facts: { ...domainWorld.facts, memberWorkspaces: [] } };
            for (const [answer, message] of [
                [
                    {},
                    'must return an array, with a row or null for each key, in order, got object {}',
                ],
                [[], 'didn\'t answer key {"id":"f1"}'],
                [[null, null, null], 'returned 3 answers for 1 keys'],
            ] as const) {
                const { gate } = gateOf({
                    world,
                    change: replacing(['folder', 'load'], () => answer),
                });
                await expect(
                    gate.explain('document', [d1], { views: ['envelope'] })
                ).to.be.rejectedWith(LamassuLoaderError, message);
            }
        });

        test('Reads each answer of a row fact by the key it names, in any order', async () => {
            const { gate } = gateOf({
                world: { ...domainWorld, facts: { ...domainWorld.facts, memberWorkspaces: [] } },
                change: replacing(['document', 'share'], (keys: readonly { id: string }[]) =>
                    keys
                        .map(({ id }) => ({
                            // The rest of a row a key came with isn't read
                            key: { id, title: 'Plans' },
                            value: id === 'd2' ? { views: ['envelope'], expiresAt: null } : null,
                        }))
                        .toReversed()
                ),
            });
            const verdicts = await gate.explain('document', [d2, d3], { views: ['envelope'] });
            expect(
                verdicts.map(({ rules }) => rules.find(({ rule }) => rule === 'shared')?.outcome)
            ).to.deep.equal(['allow', 'no']);
        });

        test('Gives loaders keys and a context they cannot change', async () => {
            const given: object[] = [];
            const recording =
                (answer: (key: object) => unknown) =>
                (keys: readonly object[], loaderContext: object): unknown => {
                    given.push(keys, ...keys, loaderContext);
                    return keys.map(key => answer(key));
                };
            const { gate } = gateOf({
                change: sources =>
                    replacing(
                        ['document', 'share'],
                        recording(key => ({ key, value: null }))
                    )(
                        replacing(
                            ['folder', 'load'],
                            recording(() => null)
                        )(sources)
                    ),
            });
            await gate.explain('document', [d2, d3], { views: ['envelope'] });
            expect(given).to.have.length.above(6);
            expect(given.filter(value => !Object.isFrozen(value))).to.deep.equal([]);
        });

        test('Fails closed when a resource loader returns a row of another key, or a row that is not valid', async () => {
            const folder = domainWorld.resources.folder.rows[1];
            const world = { ...domainWorld, facts: { ...domainWorld.facts, memberWorkspaces: [] } };
            for (const [answer, message] of [
                [
                    { ...folder, id: 'f1' },
                    'Loader folder: answered key {"id":"f2"} with a row of another key',
                ],
                ['f2', 'Loader folder: answered key {"id":"f2"} with a row of another key'],
                [
                    { ...folder, id: ['f2'] },
                    'Loader folder: answered key {"id":"f2"} with a row of another key',
                ],
                [
                    { ...folder, workspaceId: 7 },
                    'Loader folder: workspaceId must be string, got number 7',
                ],
            ] as const) {
                const { gate } = gateOf({
                    world,
                    change: replacing(['folder', 'load'], () => [answer]),
                });
                await expect(
                    gate.filter('document', [d2], { views: ['envelope'] })
                ).to.be.rejectedWith(LamassuLoaderError, message);
            }
            const { gate } = gateOf({
                change: replacing(['document', 'load'], () => [{ ...d1, createdBy: 5 }]),
            });
            await expect(
                gate.read('document', { id: 'd1' }, { views: ['envelope'] })
            ).to.be.rejectedWith(
                LamassuLoaderError,
                'Loader document: createdBy must be string, got number 5'
            );
        });
    });

    suite('Memo', () => {
        test('Loads nothing again for the same rows', async () => {
            const { gate, log } = gateOf();
            const first = await gate.filter('attachment', attachments, { views: ['content'] });
            const explained = await gate.explain('document', documents, {
                views: ['envelope', 'body'],
            });
            const loads = log.length;
            expect(
                await gate.filter('attachment', attachments, { views: ['content'] })
            ).to.deep.equal(first);
            expect(
                await gate.explain('document', documents, { views: ['envelope', 'body'] })
            ).to.deep.equal(explained);
            expect(
                await gate.fromCopies('document', documents, { views: ['envelope'] })
            ).to.have.property('allowed');
            expect(log.slice(loads)).to.deep.equal([]);
        });

        test('Decides again when a column a rule reads differs, even through a self-delegation', async () => {
            const { gate } = gateOf({
                policy: labPolicy(),
                world: labWorld,
                principal: { kind: 'user', id: 7 },
            });
            const mine = labItems[0];
            const theirs = { ...mine, ownerId: 8 };
            expect(await gate.filter('item', [mine], { views: ['detail'] })).to.have.property(
                'deniedCount',
                0
            );
            expect(await gate.filter('item', [theirs], { views: ['detail'] })).to.have.property(
                'deniedCount',
                1
            );
            expect(await gate.filter('item', [mine], { views: ['detail'] })).to.have.property(
                'deniedCount',
                0
            );
            const domain = gateOf().gate;
            expect(await domain.filter('document', [d4], { views: ['body'] })).to.have.property(
                'deniedCount',
                1
            );
            expect(
                await domain.filter('document', [{ ...d4, id: 'd2' }], { views: ['envelope'] })
            ).to.have.property('deniedCount', 0);
            expect(await domain.filter('document', [d2], { views: ['envelope'] })).to.have.property(
                'deniedCount',
                1
            );
        });

        // Every document of the domain is of org acme: d5 is of beta, and adminOrgs makes orgAncestors decide
        const d5 = { ...d2, id: 'd5', orgId: 'beta' };
        const memoWorld: MemoryWorld = {
            ...domainWorld,
            facts: { ...domainWorld.facts, adminOrgs: ['holding'] },
            resources: {
                ...domainWorld.resources,
                document: {
                    ...domainWorld.resources.document,
                    facts: {
                        share: [
                            ...domainWorld.resources.document.facts.share,
                            { key: { id: 'd5' }, value: null },
                        ],
                        legalHold: [
                            ...domainWorld.resources.document.facts.legalHold,
                            { key: { id: 'd5' }, value: false },
                        ],
                        orgAncestors: [
                            ...domainWorld.resources.document.facts.orgAncestors,
                            { key: { orgId: 'beta' }, value: ['beta'] },
                        ],
                    },
                },
            },
        };
        const body = { views: ['body'] } as const;
        const freshVerdicts = async (rows: readonly Row[]): Promise<readonly Verdict[]> => {
            const verdicts: Verdict[] = [];
            for (const row of rows) {
                verdicts.push(
                    ...(await gateOf({ world: memoWorld }).gate.explain('document', [row], body))
                );
            }
            return verdicts;
        };

        test('Reads a fact key another row of the same call asked for as that row does', async () => {
            const { gate, log } = gateOf({ world: memoWorld });
            const rows = [...documents, d5];
            expect(await gate.explain('document', rows, body)).to.deep.equal(
                await freshVerdicts(rows)
            );
            expect(
                log.filter(entry => (entry as { fact?: string }).fact === 'orgAncestors')
            ).to.deep.equal([
                {
                    resource: 'document',
                    fact: 'orgAncestors',
                    keys: [{ orgId: 'acme' }, { orgId: 'beta' }],
                },
            ]);
        });

        test('Reads a fact key an earlier call asked for without asking again', async () => {
            const { gate, log } = gateOf({ world: memoWorld });
            await gate.explain('document', [d1, d2], body);
            const loads = log.length;
            expect(await gate.explain('document', [d2, d4, d5], body)).to.deep.equal(
                await freshVerdicts([d2, d4, d5])
            );
            expect(log.slice(loads)).to.deep.equal([
                { resource: 'document', fact: 'share', keys: [{ id: 'd4' }, { id: 'd5' }] },
                { resource: 'document', fact: 'orgAncestors', keys: [{ orgId: 'beta' }] },
                { resource: 'document', fact: 'legalHold', keys: [{ id: 'd4' }, { id: 'd5' }] },
            ]);
        });

        test('Awaits a fact key a concurrent call is loading, asking for it once', async () => {
            const asked: (readonly unknown[])[] = [];
            const settle: (() => void)[] = [];
            const ancestors = async (keys: readonly { orgId: string }[]): Promise<unknown[]> => {
                asked.push(keys);
                await new Promise<void>(resolve => {
                    settle.push(resolve);
                });
                return keys.map(key => ({
                    key,
                    value: key.orgId === 'acme' ? ['acme', 'holding'] : ['beta'],
                }));
            };
            const { gate } = gateOf({
                world: memoWorld,
                change: replacing(['document', 'orgAncestors'], ancestors),
            });
            const first = gate.explain('document', [d1], body);
            while (settle.length === 0) {
                await Promise.resolve();
            }
            // Document d4 shares d1's org, which the first call is loading; d5 is asked for on its own
            const second = gate.explain('document', [d4, d5], body);
            while (settle.length < 2) {
                await Promise.resolve();
            }
            for (const resolve of settle) {
                resolve();
            }
            expect(await first).to.deep.equal(await freshVerdicts([d1]));
            expect(await second).to.deep.equal(await freshVerdicts([d4, d5]));
            expect(asked).to.deep.equal([[{ orgId: 'acme' }], [{ orgId: 'beta' }]]);
        });

        test('Fails every key a failed load asked for, for the rest of the gate, without asking again', async () => {
            for (const [fact, answer, message] of [
                [
                    'orgAncestors',
                    (keys: readonly unknown[]) =>
                        keys.map((key, index) => ({ key, value: index === 0 ? ['acme'] : 7 })),
                    'key ["beta"]: must be an array of strings, got number 7',
                ],
                [
                    'legalHold',
                    (keys: readonly unknown[]) =>
                        keys.map((key, index) => ({ key, value: index === 0 ? false : 'no' })),
                    'key ["d5"]: must be boolean, got string "no"',
                ],
            ] as const) {
                let calls = 0;
                const { gate } = gateOf({
                    world: memoWorld,
                    change: replacing(['document', fact], (keys: readonly unknown[]) => {
                        calls++;
                        return answer(keys);
                    }),
                });
                // The first key's answer is valid, and fails with the batch all the same
                for (const rows of [[d1, d5], [d1], [d5], [d1, d5]]) {
                    await expect(gate.explain('document', rows, body)).to.be.rejectedWith(
                        LamassuLoaderError,
                        message
                    );
                }
                expect(calls).to.equal(1);
            }
        });
    });

    suite('Scope loads', () => {
        const viewerFacts = ['memberWorkspaces', 'adminOrgs', 'suspended'] as const;
        const envelope = { views: ['envelope'] } as const;

        /**
         * Lets every microtask run, and with them every load that can start.
         */
        const flush = async (): Promise<void> => new Promise(setImmediate);

        /**
         * Wraps the example domain's viewer fact loaders so each records that it was asked and how many loads were in
         * flight, and holds its answer for a microtask so loads that overlap are seen to.
         *
         * @param fail - a fact's own loader in place of the domain's, to fail with
         * @returns the change of sources, the facts asked in order, and the most loads in flight at once
         */
        const tracking = (
            fail: Partial<Record<(typeof viewerFacts)[number], () => Promise<never>>> = {}
        ): {
            readonly change: (sources: RuntimeSources) => RuntimeSources;
            readonly asked: readonly string[];
            readonly most: () => number;
        } => {
            const asked: string[] = [];
            let inFlight = 0;
            let most = 0;
            const change = (sources: RuntimeSources): RuntimeSources => ({
                ...sources,
                facts: Object.fromEntries(
                    viewerFacts.map(name => [
                        name,
                        async (context: LoaderContext) => {
                            asked.push(name);
                            inFlight++;
                            most = Math.max(most, inFlight);
                            try {
                                await Promise.resolve();
                                return await (fail[name] ?? sources.facts![name]!)(context);
                            } finally {
                                inFlight--;
                            }
                        },
                    ])
                ),
            });
            return { change, asked, most: () => most };
        };

        // Four viewer facts, which the view's rules read in an order other than the policy's
        const heldFacts = ['zeta', 'alpha', 'mid', 'omega'] as const;
        type HeldFact = (typeof heldFacts)[number];
        const heldPolicy = definePolicy({
            lamassu: '0.3',
            subject: 'string',
            facts: heldFacts.map(name => ({ name, type: 'boolean' })),
            resources: {
                item: {
                    key: ['id'],
                    columns: { id: 'string' },
                    immutable: [],
                    facts: [],
                    code: [],
                    views: {
                        main: {
                            columns: ['id'],
                            allow: ['mid', 'omega', 'alpha', 'zeta'].map(name => ({
                                name,
                                condition: { eq: [{ fact: name }, { literal: true }] },
                            })),
                            deny: [],
                            boundary: [],
                        },
                    },
                },
            },
        });
        const heldWorld: MemoryWorld = {
            facts: Object.fromEntries(heldFacts.map(name => [name, false])),
            resources: {},
        };
        const main = { views: ['main'] } as const;

        /**
         * A gate over the four facts whose viewer fact loaders each hold their answer until the test settles it.
         *
         * @param loadConcurrency - the gate's, left out when undefined
         * @returns the gate, the facts asked in order, the loads in flight now and at most, and a way to settle each
         */
        const heldLoads = (
            loadConcurrency?: number
        ): {
            readonly gate: AnyGate;
            readonly asked: readonly HeldFact[];
            readonly inFlight: () => number;
            readonly most: () => number;
            readonly answer: (name: HeldFact) => void;
            readonly fail: (name: HeldFact, error: Error) => void;
        } => {
            const asked: HeldFact[] = [];
            const held = new Map<HeldFact, PromiseWithResolvers<boolean>>();
            let inFlight = 0;
            let most = 0;
            const { gate } = gateOf({
                loadConcurrency,
                policy: heldPolicy,
                world: heldWorld,
                change: sources => ({
                    ...sources,
                    facts: Object.fromEntries(
                        heldFacts.map(name => [
                            name,
                            async () => {
                                asked.push(name);
                                inFlight++;
                                most = Math.max(most, inFlight);
                                const answer = Promise.withResolvers<boolean>();
                                held.set(name, answer);
                                try {
                                    return await answer.promise;
                                } finally {
                                    inFlight--;
                                }
                            },
                        ])
                    ),
                }),
            });
            return {
                gate,
                asked,
                inFlight: () => inFlight,
                most: () => most,
                answer: name => {
                    held.get(name)!.resolve(false);
                },
                fail: (name, error) => {
                    held.get(name)!.reject(error);
                },
            };
        };

        test("Asks for the viewer facts one at a time by default, in the policy's order", async () => {
            const { change, asked, most } = tracking();
            const { gate, log } = gateOf({ change });
            const scope = await gate.scope('document', envelope);
            expect(asked).to.deep.equal(viewerFacts);
            expect(log).to.deep.equal(viewerFacts.map(fact => ({ fact })));
            expect(most()).to.equal(1);
            // The same scope as one whose facts are loaded by a filter first
            const loaded = gateOf().gate;
            await loaded.filter('document', documents, envelope);
            expect(scope).to.deep.equal(await loaded.scope('document', envelope));

            const held = heldLoads();
            const scoped = held.gate.scope('item', main);
            for (const [index, name] of heldFacts.entries()) {
                await flush();
                expect(held.asked).to.deep.equal(heldFacts.slice(0, index + 1));
                held.answer(name);
            }
            expect(await scoped).to.deep.equal(
                await gateOf({ policy: heldPolicy, world: heldWorld }).gate.scope('item', main)
            );
            expect(held.most()).to.equal(1);
        });

        test('Keeps at most loadConcurrency loads in flight, starting the next as soon as one settles', async () => {
            const held = heldLoads(2);
            const scoped = held.gate.scope('item', main);
            await flush();
            expect(held.asked).to.deep.equal(['zeta', 'alpha']);
            expect(held.inFlight()).to.equal(2);
            held.answer('alpha');
            await flush();
            // The third starts while the first is still in flight: a sliding window, not batches
            expect(held.asked).to.deep.equal(['zeta', 'alpha', 'mid']);
            expect(held.inFlight()).to.equal(2);
            held.answer('zeta');
            await flush();
            expect(held.asked).to.deep.equal(heldFacts);
            expect(held.inFlight()).to.equal(2);
            held.answer('omega');
            held.answer('mid');
            await scoped;
            expect(held.most()).to.equal(2);
        });

        test('Starts every load at once when loadConcurrency is above the number of facts', async () => {
            for (const loadConcurrency of [heldFacts.length, 10, Number.MAX_SAFE_INTEGER]) {
                const held = heldLoads(loadConcurrency);
                const scoped = held.gate.scope('item', main);
                await flush();
                expect(held.asked).to.deep.equal(heldFacts);
                expect(held.inFlight()).to.equal(heldFacts.length);
                for (const name of heldFacts.toReversed()) {
                    held.answer(name);
                }
                await scoped;
            }
        });

        test("Asks for every viewer fact when one fails, and fails with the first failing in the policy's order", async () => {
            for (const loadConcurrency of [1, 2, viewerFacts.length]) {
                for (const failing of [
                    ['memberWorkspaces'],
                    ['adminOrgs'],
                    ['suspended'],
                    ['adminOrgs', 'suspended'],
                    ['memberWorkspaces', 'adminOrgs', 'suspended'],
                ] as const) {
                    const errors = new Map(failing.map(name => [name, new Error(name)]));
                    const { change, asked } = tracking(
                        Object.fromEntries(
                            failing.map(name => [
                                name,
                                async () => {
                                    throw errors.get(name)!;
                                },
                            ])
                        )
                    );
                    const { gate } = gateOf({ change, loadConcurrency });
                    expect(await rejectionOf(gate.scope('document', envelope))).to.equal(
                        errors.get(failing[0])
                    );
                    expect(asked).to.deep.equal(viewerFacts);
                    // A failed load fails the next call too, without asking again
                    expect(await rejectionOf(gate.scope('document', envelope))).to.equal(
                        errors.get(failing[0])
                    );
                    expect(asked).to.deep.equal(viewerFacts);
                }
            }
        });

        test('Fails with the first failing fact in order even when a later one fails sooner', async () => {
            const held = heldLoads(2);
            const failure = rejectionOf(held.gate.scope('item', main));
            await flush();
            held.fail('alpha', new Error('alpha'));
            await flush();
            const zetaError = new Error('zeta');
            held.fail('zeta', zetaError);
            await flush();
            // Every fact is asked after both failed
            expect(held.asked).to.deep.equal(heldFacts);
            held.fail('omega', new Error('omega'));
            held.answer('mid');
            expect(await failure).to.equal(zetaError);
        });

        test('Leaves no rejection unhandled when several facts fail', async () => {
            const unhandled: unknown[] = [];
            const onUnhandled = (reason: unknown): void => {
                unhandled.push(reason);
            };
            process.on('unhandledRejection', onUnhandled);
            try {
                for (const loadConcurrency of [1, viewerFacts.length]) {
                    const { change } = tracking({
                        adminOrgs: async () => {
                            throw new Error('adminOrgs');
                        },
                        suspended: async () => {
                            throw new Error('suspended');
                        },
                    });
                    const { gate } = gateOf({ change, loadConcurrency });
                    await expect(gate.scope('document', envelope)).to.be.rejectedWith('adminOrgs');
                    // Node reports an unhandled rejection once the microtasks of the turn have run
                    await flush();
                }
            } finally {
                process.off('unhandledRejection', onUnhandled);
            }
            expect(unhandled).to.deep.equal([]);
        });

        test('Shares the loads with a concurrent scope', async () => {
            const { change, asked } = tracking();
            const { gate } = gateOf({ change });
            const [first, second] = await Promise.all([
                gate.scope('document', envelope),
                gate.scope('document', envelope),
            ]);
            expect(second).to.deep.equal(first);
            expect(asked).to.deep.equal(viewerFacts);

            const error = new Error('adminOrgs');
            const failing = tracking({
                adminOrgs: async () => {
                    throw error;
                },
            });
            const shared = gateOf({ change: failing.change }).gate;
            const rejections = await Promise.all([
                rejectionOf(shared.scope('document', envelope)),
                rejectionOf(shared.scope('document', envelope)),
            ]);
            expect(rejections).to.deep.equal([error, error]);
            expect(failing.asked).to.deep.equal(viewerFacts);
        });

        test("Counts a load another call has in flight against the call's own limit", async () => {
            const held = heldLoads(2);
            const first = held.gate.scope('item', main);
            await flush();
            held.answer('zeta');
            await flush();
            expect(held.asked).to.deep.equal(['zeta', 'alpha', 'mid']);
            // The second call awaits alpha and mid, which the first is loading, so it has two in flight and starts
            // nothing more
            const second = held.gate.scope('item', main);
            await flush();
            expect(held.asked).to.deep.equal(['zeta', 'alpha', 'mid']);
            held.answer('alpha');
            await flush();
            expect(held.asked).to.deep.equal(heldFacts);
            held.answer('mid');
            held.answer('omega');
            expect(await second).to.deep.equal(await first);
        });
    });

    suite('Snapshot', () => {
        const snapshotDocument = {
            lamassu: '0.3',
            subject: 'string',
            facts: [{ name: 'member', type: 'set<string>' }],
            resources: {
                folder: {
                    key: ['id'],
                    // A loaded folder may leave out a column no rule of the delegation reads
                    columns: { id: 'string', name: 'string' },
                    immutable: [],
                    facts: [],
                    code: [],
                    views: { envelope: { columns: ['id'], allow: [], deny: [], boundary: [] } },
                },
                doc: {
                    key: ['id'],
                    columns: {
                        id: 'string',
                        ws: 'string',
                        body: 'string',
                        tags: 'set<string>',
                        folderId: 'string',
                    },
                    immutable: [],
                    facts: [{ name: 'frozen', key: ['ws'], type: 'boolean', relation: 'key' }],
                    code: [{ name: 'tagged', columns: ['tags'], facts: ['member'] }],
                    views: {
                        body: {
                            columns: ['id', 'ws', 'body', 'tags'],
                            allow: [
                                {
                                    name: 'member',
                                    condition: {
                                        and: [
                                            { in: [{ column: 'ws' }, { fact: 'member' }] },
                                            { code: 'tagged' },
                                            {
                                                visible: {
                                                    view: 'folder.envelope',
                                                    via: ['folderId'],
                                                },
                                            },
                                        ],
                                    },
                                },
                            ],
                            deny: [
                                {
                                    name: 'frozen',
                                    condition: { eq: [{ fact: 'frozen' }, { literal: true }] },
                                },
                            ],
                            boundary: [],
                        },
                    },
                },
            },
        };

        test('Decides on, loads by and returns the columns it checked, whatever the object becomes while a load is awaited', async () => {
            const seen: unknown[] = [];
            const snapshotPolicy = definePolicy(
                {
                    ...snapshotDocument,
                    resources: {
                        ...snapshotDocument.resources,
                        folder: {
                            ...snapshotDocument.resources.folder,
                            views: {
                                envelope: {
                                    columns: ['id'],
                                    allow: [{ name: 'open', condition: { const: true } }],
                                    deny: [],
                                    boundary: [],
                                },
                            },
                        },
                    },
                },
                {
                    code: {
                        doc: {
                            tagged: row => {
                                seen.push(row.tags);
                                return (row.tags as readonly string[]).includes('public');
                            },
                        },
                    },
                }
            );
            // An identity map's one object for d1, refreshed in place by another query while the gate awaits a load
            const entity = {
                id: 'd1',
                ws: 'w1',
                body: 'public draft',
                tags: ['public'],
                folderId: 'f1',
            };
            const loads: unknown[] = [];
            const gate = createGate(snapshotPolicy, {
                principal: ada,
                now: 0,
                audit: () => {},
                sources: {
                    facts: {
                        member: async () => {
                            Object.assign(entity, { ws: 'w2', body: 'w2 secret', folderId: 'f2' });
                            entity.tags[0] = 'private';
                            return ['w1'];
                        },
                    },
                    resources: {
                        doc: {
                            facts: {
                                frozen: keys => {
                                    loads.push(keys);
                                    return keys.map(key => ({ key, value: false }));
                                },
                            },
                        },
                        folder: {
                            load: keys => {
                                loads.push(keys);
                                return keys.map(key => ({ id: key.id }));
                            },
                        },
                    },
                },
            });
            const { visible } = await gate.filter('doc', [entity], { views: ['body'] });
            expect(visible).to.deep.equal([
                { id: 'd1', ws: 'w1', body: 'public draft', tags: ['public'], views: {} },
            ]);
            expect(loads).to.deep.equal([[{ ws: 'w1' }], [{ id: 'f1' }]]);
            // A code rule may run more than once for a row; every run saw the checked tags
            expect(new Set(seen.map(tags => JSON.stringify(tags)))).to.deep.equal(
                new Set(['["public"]'])
            );
            expect(Object.isFrozen(visible[0]!.tags)).to.equal(true);
        });

        test('Decides on a Date or bigint as its number, and returns the row as handed in', async () => {
            const encoded = definePolicy({
                lamassu: '0.3',
                subject: 'integer',
                facts: [{ name: 'since', type: 'timestamp' }],
                resources: {
                    event: {
                        key: ['id'],
                        columns: { id: 'integer', at: 'timestamp', owner: 'integer' },
                        immutable: [],
                        facts: [{ name: 'flagged', key: ['owner'], type: 'boolean' }],
                        code: [],
                        views: {
                            main: {
                                columns: ['id', 'at'],
                                allow: [
                                    {
                                        name: 'recent',
                                        condition: { ge: [{ column: 'at' }, { fact: 'since' }] },
                                    },
                                ],
                                deny: [
                                    {
                                        name: 'flagged',
                                        condition: { eq: [{ fact: 'flagged' }, { literal: true }] },
                                    },
                                ],
                                boundary: [],
                            },
                        },
                    },
                },
            });
            const asked: unknown[] = [];
            const loaded = { id: 2n, at: new Date(2000), owner: 7n };
            const gateWith = (since: unknown) =>
                createGate(encoded, {
                    principal: { kind: 'user', id: 1 },
                    now: 0,
                    audit: () => {},
                    sources: {
                        facts: { since: () => since },
                        resources: {
                            event: {
                                load: keys => {
                                    asked.push(keys);
                                    return keys.map(() => loaded);
                                },
                                facts: {
                                    flagged: keys => {
                                        asked.push(keys);
                                        return keys.map(key => ({ key, value: false }));
                                    },
                                },
                            },
                        },
                    },
                });
            const gate = gateWith(new Date(1000));
            const rows = [
                { id: 1n, at: new Date(1500), owner: 7n },
                { id: 3, at: 500, owner: 7 },
            ];
            const { visible } = await gate.filter('event', rows, { views: ['main'] });
            expect(visible).to.deep.equal([{ id: 1n, at: new Date(1500), views: {} }]);
            // Keys reach loaders as numbers, and a bigint key reads the row a number key names
            expect(await gate.read('event', { id: 2 }, { views: ['main'] })).to.deep.equal({
                found: true,
                value: { id: 2n, at: new Date(2000), views: {} },
            });
            expect(asked).to.deep.equal([[{ owner: 7 }], [{ id: 2 }]]);
            await expect(
                gate.filter('event', [{ id: 1, at: new Date(Number.NaN), owner: 7 }], {
                    views: ['main'],
                })
            ).to.be.rejectedWith(
                LamassuRowError,
                'event.at: must be timestamp, got an invalid Date'
            );
            await expect(
                gate.filter('event', [{ id: 2n ** 60n, at: 0, owner: 7 }], { views: ['main'] })
            ).to.be.rejectedWith(LamassuRowError, 'not a safe integer');
            await expect(
                gateWith(2n ** 60n).filter('event', rows, { views: ['main'] })
            ).to.be.rejectedWith(LamassuLoaderError, 'Loader since: must be timestamp, got bigint');
        });

        test('Keeps a loaded row as it was loaded, whatever the loader does to its object later', async () => {
            const row = { id: 'd1', ws: 'w1', body: 'draft', tags: ['public'], folderId: 'f1' };
            const snapshotPolicy = definePolicy(snapshotDocument, {
                code: { doc: { tagged: () => true } },
            });
            const gate = createGate(snapshotPolicy, {
                principal: {
                    kind: 'unbounded-service',
                    name: 's',
                    reason: 'r',
                    scope: ['doc.body'],
                },
                now: 0,
                audit: () => {},
                sources: {
                    facts: {},
                    resources: {
                        doc: {
                            load: keys => keys.map(() => row),
                            facts: { frozen: keys => keys.map(key => ({ key, value: false })) },
                        },
                    },
                },
            });
            const first = await gate.read('doc', { id: 'd1' }, { views: ['body'] });
            Object.assign(row, { body: 'changed' });
            row.tags.push('x');
            expect(await gate.read('doc', { id: 'd1' }, { views: ['body'] })).to.deep.equal(first);
            expect(first).to.deep.equal({
                found: true,
                value: { id: 'd1', ws: 'w1', body: 'draft', tags: ['public'], views: {} },
            });
        });
    });

    suite('Properties', () => {
        const gateFor = (
            random: RandomWorld,
            principal: Principal,
            now: number
        ): ReturnType<typeof gateOf> =>
            gateOf({
                world: random.world,
                change: withoutLoad(random.withoutLoad),
                principal,
                now,
            });

        test('Explain mode decides as normal mode does, and leaves no rule unevaluated', async () => {
            await fc.assert(
                asyncProperty(
                    randomWorld,
                    randomPrincipal,
                    randomRequest,
                    fc.integer({ min: 0, max: 3000 }),
                    async (random, principal, request, now) => {
                        const rows = pickRows(random, request);
                        const { resource, views } = request;
                        const verdicts = await gateFor(random, principal, now).gate.explain(
                            resource,
                            rows,
                            { views: views as [string, ...string[]] }
                        );
                        expect(verdicts).to.have.length(rows.length * views.length);
                        const normal = gateFor(random, principal, now).gate;
                        for (const [index, verdict] of verdicts.entries()) {
                            expect(verdict.rules.map(rule => rule.outcome)).to.not.include(
                                'not-evaluated'
                            );
                            const expected = await normalVerdict(
                                normal,
                                resource,
                                rows[Math.floor(index / views.length)]!,
                                views[index % views.length]!
                            );
                            if (expected === null) {
                                expect(verdict.decision).to.equal('allow');
                                continue;
                            }
                            expect([
                                verdict.decision,
                                verdict.decidedBy,
                                verdict.tier,
                                verdict.reasons,
                            ]).to.deep.equal([
                                expected.decision,
                                expected.decidedBy,
                                expected.tier,
                                expected.reasons,
                            ]);
                            for (const [ruleIndex, rule] of expected.rules.entries()) {
                                if (rule.outcome !== 'not-evaluated') {
                                    expect(verdict.rules[ruleIndex]).to.deep.equal(rule);
                                }
                            }
                        }
                        const { visible } = await gateFor(random, principal, now).gate.filter(
                            resource,
                            rows,
                            {
                                views: views as [string, ...string[]],
                            }
                        );
                        expect(visible.map(row => row.id)).to.deep.equal(
                            rows
                                .filter((_row, rowIndex) =>
                                    verdicts
                                        .slice(
                                            rowIndex * views.length,
                                            (rowIndex + 1) * views.length
                                        )
                                        .every(verdict => verdict.decision === 'allow')
                                )
                                .map(row => row.id)
                        );
                    }
                ),
                { numRuns: 200, seed: 20_261_310 }
            );
        });

        const randomCall = fc.record({
            call: fc.constantFrom('filter', 'require', 'read', 'explain', 'fromCopies'),
            request: randomRequest,
            missing: fc.boolean(),
        });

        type RandomCall = typeof randomCall extends fc.Arbitrary<infer T> ? T : never;

        const run = async (
            gate: AnyGate,
            random: RandomWorld,
            { call, request, missing }: RandomCall
        ): Promise<unknown> => {
            const rows = pickRows(random, request);
            const resource: DomainResource = request.resource;
            const views = request.views as [string, ...string[]];
            try {
                if (call === 'filter') {
                    return await gate.filter(resource, rows, {
                        views: views.slice(0, 1) as [string],
                        optional: views.slice(1),
                    });
                }
                if (call === 'require') {
                    return await gate.require(resource, rows, { views });
                }
                if (call === 'read') {
                    return await gate.read(
                        resource,
                        { id: missing || rows.length === 0 ? 'x9' : rows[0]!.id },
                        { views }
                    );
                }
                const split = { views: views.slice(0, 1) as [string], optional: views.slice(1) };
                return call === 'explain'
                    ? await gate.explain(resource, rows, split)
                    : await gate.fromCopies(resource, rows, split);
            } catch (error) {
                return {
                    error: (error as Error).name,
                    verdicts: error instanceof LamassuDeniedError ? error.verdicts : [],
                };
            }
        };

        test('Gives results that never depend on what the gate was asked before', async () => {
            await fc.assert(
                asyncProperty(
                    randomWorld,
                    randomPrincipal,
                    fc.array(randomCall, { minLength: 1, maxLength: 4 }),
                    fc.integer({ min: 0, max: 3000 }),
                    async (random, principal, calls, now) => {
                        const forward = gateFor(random, principal, now);
                        const results: unknown[] = [];
                        for (const call of calls) {
                            results.push(await run(forward.gate, random, call));
                        }
                        const loads = forward.log.length;
                        for (const [index, call] of calls.entries()) {
                            expect(await run(forward.gate, random, call)).to.deep.equal(
                                results[index]
                            );
                        }
                        expect(forward.log.slice(loads)).to.deep.equal([]);
                        const backward = gateFor(random, principal, now).gate;
                        for (const [index, call] of calls.entries().toArray().toReversed()) {
                            expect(await run(backward, random, call)).to.deep.equal(results[index]);
                        }
                        for (const [index, call] of calls.entries()) {
                            expect(
                                await run(gateFor(random, principal, now).gate, random, call)
                            ).to.deep.equal(results[index]);
                        }
                    }
                ),
                { numRuns: 200, seed: 20_261_311 }
            );
        });
    });
});

suite('Read requests', () => {
    const views = ['envelope'];
    const fetch = (): readonly unknown[] => [];
    const viewsOnly = 'takes optional, views, not "optonal"';
    const calls: readonly (readonly [
        call: string,
        message: string,
        run: (gate: AnyGate, request: Readonly<Record<string, unknown>>) => Promise<unknown>,
    ])[] = [
        [
            'filter',
            viewsOnly,
            async (gate, request) => gate.filter('document', [d1], request as never),
        ],
        [
            'require',
            viewsOnly,
            async (gate, request) => gate.require('document', [d1], request as never),
        ],
        [
            'read',
            viewsOnly,
            async (gate, request) => gate.read('document', { id: 'd1' }, request as never),
        ],
        [
            'explain',
            viewsOnly,
            async (gate, request) => gate.explain('document', [d1], request as never),
        ],
        [
            'fromCopies',
            viewsOnly,
            async (gate, request) => gate.fromCopies('document', [d1], request as never),
        ],
        [
            'fromKeys',
            'takes mode, optional, views, not "optonal"',
            async (gate, request) =>
                gate.fromKeys('document', [{ id: 'd1' }], { mode: 'filter', ...request } as never),
        ],
        [
            'scope',
            'takes views, not "optonal"',
            async (gate, request) => gate.scope('document', request as never),
        ],
        [
            'page',
            'takes after, batchSize, cursor, fetch, limit, maxFetches, optional, order, views, not "optonal"',
            async (gate, request) =>
                gate.page('document', {
                    fetch,
                    limit: 1,
                    maxFetches: 1,
                    cursor: 'unsafePlain',
                    ...request,
                } as never),
        ],
        [
            'countVisible',
            'takes after, batchSize, cursor, fetch, maxFetches, views, not "optonal"',
            async (gate, request) =>
                gate.countVisible('document', {
                    fetch,
                    batchSize: 1,
                    maxFetches: 1,
                    cursor: 'unsafePlain',
                    ...request,
                } as never),
        ],
        [
            'countExact',
            'takes count, views, not "optonal"',
            async (gate, request) =>
                gate.countExact('document', { count: () => 0, ...request } as never),
        ],
    ];

    for (const [call, message, run] of calls) {
        test(`${call} refuses a field it doesn't take, naming it, before loading anything`, async () => {
            const { gate, log } = gateOf();
            await expect(run(gate, { views, optonal: ['body'] })).to.be.rejectedWith(
                LamassuUsageError,
                `A ${call} request ${message}`
            );
            expect(log).to.deep.equal([]);
        });
    }

    test('A request with no views names the misspelt field rather than the missing views', async () => {
        const { gate } = gateOf();
        await expect(
            gate.filter('document', [d1], { optonal: ['envelope'] } as never)
        ).to.be.rejectedWith(
            LamassuUsageError,
            'A filter request takes optional, views, not "optonal"'
        );
    });

    test('An unknown resource is refused before the fields', async () => {
        const { gate } = gateOf();
        await expect(
            gate.filter('nothing' as never, [d1], { views, optonal: [] } as never)
        ).to.be.rejectedWith(LamassuUsageError, 'nothing');
    });

    test('The reason of an unsafe call is its only field', async () => {
        const { gate } = gateOf({
            principal: { kind: 'unbounded-service', name: 'n', reason: 'r', scope: [] },
        });
        const reason = { reason: 'migration', resaon: 'typo' };
        await expect(gate.unsafeBypass('document', [d1], reason)).to.be.rejectedWith(
            LamassuUsageError,
            'A unsafeBypass request takes reason, not "resaon"'
        );
        await expect(gate.unsafeUncheckedAggregate('document', reason, () => 0)).to.be.rejectedWith(
            LamassuUsageError,
            'A unsafeUncheckedAggregate request takes reason, not "resaon"'
        );
        await expect(gate.unsafeRawWrite('document', reason, () => 0)).to.be.rejectedWith(
            LamassuUsageError,
            'A unsafeRawWrite request takes reason, not "resaon"'
        );
    });
});
