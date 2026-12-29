import type { Condition, ViewDocument } from '#internal/lib/document.js';
import type { CandidateRequest } from '#internal/lib/paging.js';
import type { Gate, GateOptions, UntypedPolicy } from '#internal/lib/policy.js';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import * as entry from 'lamassu/testing';
import * as arbitraryEntry from 'lamassu/testing/arbitrary';
import { suite, test } from 'mocha-chain';
import { arbitraryPrincipal } from '#internal/lib/arbitrary.js';
import { LamassuRowError, LamassuUsageError } from '#internal/lib/errors.js';
import { createGate, definePolicy, memorySources } from '#internal/lib/policy.js';
import {
    accessReport,
    checkBoundaryCoversAllow,
    checkCandidates,
    checkExactCount,
    checkImplies,
    checkRelation,
    compareWithReference,
    LamassuCheckError,
} from '#internal/lib/testing.js';
import { rowsAfter } from '#test/helpers/order.js';
import { scopeLabCode, scopeLabDocument } from '#test/helpers/scope-lab.js';

type Row = Readonly<Record<string, unknown>>;

const viewOf = (
    columns: readonly string[],
    allow: readonly Condition[],
    boundary: readonly Condition[] = []
): ViewDocument => ({
    columns,
    allow: allow.map((condition, index) => ({ name: `allow${index}`, condition })),
    deny: [],
    boundary: boundary.map((condition, index) => ({ name: `boundary${index}`, condition })),
});
const kindA: Condition = { eq: [{ column: 'kind' }, { literal: 'a' }] };
const owned: Condition = { eq: [{ column: 'ownerId' }, { context: 'subject' }] };

// Base: rows of kind a, and boundary the subject also when owned. Full: even rows (a code rule, so its scope isn't exact)
const policy = definePolicy(
    scopeLabDocument({
        base: viewOf(['id', 'kind'], [kindA], [kindA, owned]),
        full: viewOf(['id', 'level'], [{ code: 'even' }]),
    }),
    { code: scopeLabCode }
);

const rows: readonly Row[] = [1, 2, 3, 4].map(id => ({
    id,
    kind: id < 3 ? 'a' : 'b',
    tags: null,
    level: null,
    flag: null,
    ownerId: id % 2 === 0 ? 1 : null,
    parentId: null,
}));

const defaultPrincipal: GateOptions<UntypedPolicy>['principal'] = { kind: 'user', id: 1 };

const gateFor = (
    principal: GateOptions<UntypedPolicy>['principal'] = defaultPrincipal
): Gate<UntypedPolicy> =>
    createGate(policy, {
        principal,
        now: 0,
        sources: memorySources(policy, {}).sources,
        audit: () => {},
    });
const gateOptions = { now: 0, sources: memorySources(policy, {}).sources, audit: () => {} };

const fetchOf =
    (table: readonly Row[]) =>
    ({ after, limit }: CandidateRequest): readonly Row[] =>
        table
            .filter(row => after === null || (row.id as number) > (after.id as number))
            .slice(0, limit);

/**
 * Expects a check to fail with exactly these lines.
 *
 * @param check - the check's promise
 * @param heading - what its message says was checked
 * @param failures - the lines it must report
 */
const expectFailures = async (
    check: Promise<unknown>,
    heading: string,
    failures: readonly string[]
): Promise<void> => {
    let error: unknown = null;
    try {
        await check;
    } catch (err: unknown) {
        error = err;
    }
    expect(error).to.be.instanceOf(LamassuCheckError);
    expect(error).to.include({
        name: 'LamassuCheckError',
        message: [`${heading}:`, ...failures.map(failure => `  ${failure}`)].join('\n'),
    });
    expect((error as LamassuCheckError).failures).to.deep.equal(failures);
};

suite('Test kit', () => {
    test('Is exported from lamassu/testing, with arbitraryPrincipal apart in lamassu/testing/arbitrary', () => {
        expect(entry.checkCandidates).to.equal(checkCandidates);
        expect(entry.memorySources).to.equal(memorySources);
        expect(Object.keys(entry).toSorted((a, b) => a.localeCompare(b, 'en'))).to.deep.equal([
            'accessReport',
            'checkBoundaryCoversAllow',
            'checkCandidates',
            'checkExactCount',
            'checkImplies',
            'checkRelation',
            'compareWithReference',
            'LamassuCheckError',
            'memorySources',
        ]);
        expect(Object.keys(arbitraryEntry)).to.deep.equal(['arbitraryPrincipal']);
        expect(arbitraryEntry.arbitraryPrincipal).to.equal(arbitraryPrincipal);
    });

    test('Loads lamassu/testing where fast-check, an optional peer, is not installed', async () => {
        // A child process, so neither this process's module cache nor its fast-check can stand in
        const hooks = `data:text/javascript,${encodeURIComponent(
            [
                'export const resolve = (specifier, context, next) => {',
                "    if (specifier === 'fast-check' || specifier.startsWith('fast-check/')) {",
                "        throw Object.assign(new Error('Not installed'), { code: 'ERR_MODULE_NOT_FOUND' });",
                '    }',
                '    return next(specifier, context);',
                '};',
            ].join('\n')
        )}`;
        const script = [
            // Node.js added registerHooks in 22.15.0, after the 22.12.0 floor, so the floor registers the same hook
            // with register, which later versions deprecate (DEP0205):
            // https://nodejs.org/api/module.html#moduleregisterhooksoptions
            "import * as module from 'node:module';",
            'if (module.registerHooks) {',
            `    module.registerHooks(await import(${JSON.stringify(hooks)}));`,
            '} else {',
            `    module.register(${JSON.stringify(hooks)});`,
            '}',
            "const kit = await import('lamassu/testing');",
            'console.log(JSON.stringify(Object.keys(kit).length));',
            "await import('lamassu/testing/arbitrary').catch(error => console.log(error.code));",
        ].join('\n');
        const { stdout } = await promisify(execFile)(
            process.execPath,
            ['--input-type=module', '--eval', script],
            { cwd: fileURLToPath(new URL('../../..', import.meta.url)) }
        );
        expect(stdout.split('\n')).to.deep.equal(['9', 'ERR_MODULE_NOT_FOUND', '']);
    });

    test('Checks a candidate fetcher returns every row the gate allows, and no other for an exact scope', async () => {
        const gate = gateFor();
        const base = {
            policy,
            gate,
            rows,
            resource: 'item',
            views: ['base'],
            batchSize: 1,
        } as const;
        const kindRows = rows.filter(row => row.kind === 'a');
        const fetched = 'The candidate fetcher of item disagrees with the gate';
        expect(await checkCandidates({ ...base, fetch: fetchOf(kindRows) })).to.deep.equal({
            candidates: 2,
            allowed: 2,
            exact: true,
        });
        await expectFailures(
            checkCandidates({ ...base, fetch: fetchOf(kindRows.slice(1)) }),
            fetched,
            ['missed 1, which the gate allows']
        );
        await expectFailures(checkCandidates({ ...base, fetch: fetchOf(rows) }), fetched, [
            'returned 3, which the exact scope rules out',
            'returned 4, which the exact scope rules out',
        ]);
        // A fetcher that ignores the scope is fine when said so, and when the scope isn't exact
        await checkCandidates({ ...base, fetch: fetchOf(rows), isExact: false });
        expect(
            await checkCandidates({
                ...base,
                views: ['full'],
                fetch: fetchOf(rows),
                batchSize: undefined as never,
            })
        ).to.deep.equal({ candidates: 4, allowed: 2, exact: false });
        // No more batches than the rows fill: three of two for four rows
        let calls = 0;
        const endless = ({ limit }: CandidateRequest): readonly Row[] => {
            calls += 1;
            return Array.from({ length: limit }, (_, index) => ({
                ...rows[0],
                id: calls * limit + index,
            }));
        };
        await expectFailures(checkCandidates({ ...base, fetch: endless, batchSize: 2 }), fetched, [
            'returned more batches of 2 than 4 rows fill',
        ]);
        expect(calls).to.equal(3);
        for (const [fetch, failure] of [
            [() => rows.slice(0, 1), 'returned 1 twice'],
            [
                () => rows,
                'Loader item fetch: must return a list of at most the 1 rows asked for, or { keys } of as many',
            ],
        ] as const) {
            await expectFailures(checkCandidates({ ...base, fetch }), fetched, [failure]);
        }
        // What isn't the fetcher's answer isn't its failure
        const failing = checkCandidates({
            ...base,
            fetch: async () => {
                throw new RangeError('No connection');
            },
        });
        await expect(failing).to.be.rejectedWith(RangeError, 'No connection');
        await expect(
            checkCandidates({ ...base, fetch: () => [{ id: 'one' }] as never })
        ).to.be.rejectedWith(LamassuRowError, 'item.id');
        for (const resource of ['nope', 'toString']) {
            await expect(
                checkCandidates({ ...base, resource: resource as never, fetch: fetchOf(rows) })
            ).to.be.rejectedWith(LamassuUsageError, `The policy has no resource "${resource}"`);
        }
    });

    test('Checks a candidate fetcher that returns keys, or is asked for an order', async () => {
        const kinds: readonly (string | null)[] = ['b', 'a', null, 'a', 'c', null];
        const listed = kinds.map((kind, index) => ({ ...rows[0]!, kind, id: index + 1 }));
        const listing = definePolicy(
            scopeLabDocument({
                base: viewOf(['id', 'kind'], [{ const: true }]),
                full: viewOf(['id'], []),
            }),
            { code: scopeLabCode }
        );
        const { sources } = memorySources(listing, {
            resources: { item: { rows: listed, facts: {} } },
        });
        const base = {
            gate: createGate(listing, {
                sources,
                principal: { kind: 'user', id: 1 },
                now: 0,
                audit: () => {},
            }),
            policy: listing,
            resource: 'item',
            views: ['base'],
            rows: listed,
            batchSize: 2,
        } as const;
        const all = { candidates: 6, allowed: 6, exact: true };
        const positions = ({ after, limit, order }: CandidateRequest): readonly Row[] =>
            rowsAfter(listed, order, ['id'], after)
                .slice(0, limit)
                .map(({ id, kind }) => ({ id: BigInt(id as number), kind }));
        expect(
            await checkCandidates({ ...base, fetch: request => ({ keys: positions(request) }) })
        ).to.deep.equal(all);
        for (const [direction, nulls] of [
            ['asc', 'first'],
            ['asc', 'last'],
            ['desc', 'first'],
            ['desc', 'last'],
        ] as const) {
            const order = [{ column: 'kind', direction, nulls }] as const;
            expect(
                await checkCandidates({
                    ...base,
                    order,
                    fetch: request => ({ keys: positions(request) }),
                })
            ).to.deep.equal(all);
            expect(
                await checkCandidates({
                    ...base,
                    order,
                    fetch: ({ after, limit }) =>
                        rowsAfter(listed, order, ['id'], after).slice(0, limit),
                })
            ).to.deep.equal(all);
        }
        const title = 'The candidate fetcher of item disagrees with the gate';
        // By id whatever it is asked for: kinds b then a, and in the last case a then null
        for (const [by, slice, failure] of [
            [{ column: 'kind', direction: 'asc', nulls: 'last' }, listed, '2 after 1'],
            [{ column: 'id', direction: 'desc' }, listed, '2 after 1'],
            [{ column: 'kind', direction: 'asc', nulls: 'first' }, listed.slice(1), '3 after 2'],
        ] as const) {
            await expectFailures(
                checkCandidates({
                    ...base,
                    order: [by] as never,
                    fetch: ({ limit }) => slice.slice(0, limit),
                }),
                title,
                [`returned ${failure}, which the order asked for puts the other way round`]
            );
        }
    });

    test('Checks an exact count against the gate', async () => {
        const base = { gate: gateFor(), resource: 'item', views: ['base'], rows } as const;
        expect(await checkExactCount({ ...base, count: () => 2 })).to.equal(2);
        await expectFailures(
            checkExactCount({ ...base, count: () => 3 }),
            'The exact count of item disagrees with the gate',
            ['counted 3, and the gate allows 2']
        );
        await expect(
            checkExactCount({ ...base, views: ['full'], count: () => 2 })
        ).to.be.rejectedWith(LamassuUsageError);
    });

    test('Compares a loader with its relation by the values rules read', async () => {
        const checking = async (
            answers: (keys: readonly Row[]) => readonly unknown[],
            fields: Row
        ): Promise<void> =>
            checkRelation({
                policy,
                resource: 'item',
                fact: 'grant',
                subject: 7,
                relation: [{ fields, key: { id: 1 }, subject: 7 }],
                load: answers as never,
            });
        // Fields in another order, others the policy doesn't declare, and a driver's encodings
        const asRead = { until: 5, level: 1 };
        await checking(
            keys =>
                keys.map(({ id }) => ({
                    key: { id: BigInt(id as number), documentId: 3 },
                    value: { level: 1n, grantedBy: 2, until: new Date(5) },
                })),
            asRead
        );
        await checking(keys => keys.map(key => ({ key, value: asRead })), {
            level: 1,
            until: new Date(5),
        });
        const title = 'The loader of item.grant disagrees with its relation';
        await expectFailures(
            checking(() => [asRead], asRead),
            title,
            [
                'answer 0 must be { key, value }, with the key it answers, got object {"until":5,"level":1}',
            ]
        );
        await expectFailures(
            checking(() => [], asRead),
            title,
            ['didn\'t answer key {"id":1} (null is an answer; a missing one fails closed)']
        );
        await expectFailures(
            checking(
                keys => keys.map(key => ({ key, value: { until: 'soon', level: 1 } })),
                asRead
            ),
            title,
            ['1: field until must be timestamp?, got string "soon"']
        );
        await expect(
            checking(keys => keys.map(key => ({ key, value: null })), { until: 5 })
        ).to.be.rejectedWith(
            LamassuUsageError,
            'The relation of item.grant holds a value for 1 that field level must be integer?, got missing'
        );
    });

    test("Checks a relational fact's loader against the rows of its relation", async () => {
        const world = (facts: Record<string, readonly { key: Row; value: unknown }[]>) =>
            memorySources(policy, { resources: { item: { facts } } }).sources.resources.item!
                .facts! as Record<
                string,
                (
                    keys: readonly Row[],
                    context: { subject: number | string | null; now: number }
                ) => readonly { readonly key: Row; readonly value: unknown }[]
            >;
        const loaders = world({
            labels: [
                { key: { id: 1 }, value: ['b', 'a'] },
                { key: { id: 2 }, value: [] },
            ],
            members: [{ key: { id: 1 }, value: [10, 2] }],
            grant: [
                { key: { id: 1 }, value: { until: null, level: 1 } },
                { key: { id: 2 }, value: null },
            ],
            pinned: [
                { key: { id: 1 }, value: true },
                { key: { id: 2 }, value: false },
            ],
        });
        await checkRelation({
            policy,
            resource: 'item',
            fact: 'labels',
            load: loaders.labels!,
            relation: [
                { key: { id: 1 }, element: 'a' },
                { key: { id: 1 }, element: 'b' },
            ],
            keys: [{ id: 1 }, { id: 2 }],
        });
        await checkRelation({
            policy,
            resource: 'item',
            fact: 'members',
            load: loaders.members!,
            relation: [
                { key: { id: 1 }, element: 2 },
                { key: { id: 1 }, element: 10 },
            ],
        });
        await checkRelation({
            policy,
            resource: 'item',
            fact: 'grant',
            load: (keys, context) => {
                expect(context).to.deep.equal({ subject: 7, now: 5 });
                return loaders.grant!(keys, context);
            },
            now: 5,
            relation: [
                { key: { id: 1 }, subject: 7, fields: { until: null, level: 1 } },
                { key: { id: 2 }, subject: 8, fields: { until: null, level: 2 } },
            ],
            subject: 7,
        });
        await checkRelation({
            policy,
            resource: 'item',
            fact: 'pinned',
            load: loaders.pinned!,
            relation: [{ key: { id: 1 } }],
            keys: [{ id: 1, kind: 'ignored' }, { id: 2 }],
        });
        await expectFailures(
            checkRelation({
                policy,
                resource: 'item',
                fact: 'labels',
                load: loaders.labels!,
                relation: [{ key: { id: 1 }, element: 'a' }],
            }),
            'The loader of item.labels disagrees with its relation',
            ['1: the loader answered ["a","b"], and the relation holds ["a"]']
        );
        // A record reads at most one row, and a key with a null column, or no subject, matches none
        await expectFailures(
            checkRelation({
                policy,
                resource: 'item',
                fact: 'grant',
                load: keys => keys.map(key => ({ key, value: null })),
                relation: [
                    { key: { id: 1 }, subject: 7, fields: { until: null, level: 1 } },
                    { key: { id: 1 }, subject: 7, fields: { until: null, level: 2 } },
                    { key: { id: null }, subject: 7, fields: { until: null, level: 1 } },
                ],
                keys: [{ id: 1 }, { id: null }],
                subject: 7,
            }),
            'The loader of item.grant disagrees with its relation',
            ['1: 2 rows, where a record fact reads at most one']
        );
        await checkRelation({
            policy,
            resource: 'item',
            fact: 'grant',
            load: keys => keys.map(key => ({ key, value: null })),
            relation: [{ key: { id: 1 }, subject: 7, fields: { until: null, level: 1 } }],
        });
        // So does a boolean: the scope reads its relation as one row, as it reads a record's
        await expectFailures(
            checkRelation({
                policy,
                resource: 'item',
                fact: 'pinned',
                load: keys => keys.map(key => ({ key, value: true })),
                relation: [{ key: { id: 1 } }, { key: { id: 1 } }],
            }),
            'The loader of item.pinned disagrees with its relation',
            ['1: 2 rows, where a boolean fact reads at most one']
        );
        await expect(
            checkRelation({
                policy,
                resource: 'item',
                fact: 'opaque',
                load: () => [],
                relation: [],
            })
        ).to.be.rejectedWith(LamassuUsageError, "item.opaque isn't a relational fact");
        await expect(
            checkRelation({ policy, resource: 'item', fact: 'nope', load: () => [], relation: [] })
        ).to.be.rejectedWith(LamassuUsageError, "item.nope isn't a relational fact");
    });

    test('Compares the gate with a reference model, row by row and view by view', async () => {
        const base = {
            policy,
            rows,
            gate: gateFor(),
            resource: 'item',
            views: ['base', 'full'],
        } as const;
        await compareWithReference({
            ...base,
            reference: (row, view) =>
                view === 'base' ? row.kind === 'a' : (row.id as number) % 2 === 0,
        });
        await expectFailures(
            compareWithReference({ ...base, reference: row => row.kind === 'a' }),
            'The gate disagrees with the reference model of item',
            [
                "1 full: the gate denies it, the reference doesn't",
                "4 full: the gate allows it, the reference doesn't",
            ]
        );
    });

    test('Writes who can see what as a table', async () => {
        expect(
            await accessReport({
                policy,
                gateOptions,
                rows,
                principals: {
                    user: { kind: 'user', id: 1 },
                    'service about 1': {
                        kind: 'service',
                        name: 'mailer',
                        about: 1,
                        scope: ['item.base'],
                    },
                },
                resource: 'item',
                views: ['base', 'full'],
            })
        ).to.equal(
            [
                '| id | user | service about 1 |',
                '| --- | --- | --- |',
                '| 1 | base | base |',
                '| 2 | base, full | base |',
                '| 3 | - | - |',
                '| 4 | full | base |',
            ].join('\n')
        );
    });

    test('Joins the columns of a composite key, and skips a key with a null column', async () => {
        const composite = definePolicy({
            lamassu: '0.3',
            subject: 'integer',
            facts: [],
            resources: {
                part: {
                    key: ['ws', 'id'],
                    columns: { ws: 'integer', id: 'integer', ownerId: 'integer?' },
                    immutable: [],
                    facts: [
                        {
                            name: 'tagged',
                            key: ['ws', 'ownerId'],
                            type: 'boolean',
                            relation: 'key',
                        },
                    ],
                    code: [],
                    views: {
                        read: {
                            columns: ['ws', 'id'],
                            allow: [
                                {
                                    name: 'first',
                                    condition: { eq: [{ column: 'ws' }, { literal: 1 }] },
                                },
                            ],
                            deny: [],
                            boundary: [],
                        },
                    },
                },
            },
        });
        await expectFailures(
            checkRelation({
                policy: composite,
                resource: 'part',
                fact: 'tagged',
                load: keys => keys.map(key => ({ key, value: false })),
                relation: [{ key: { ws: 1, ownerId: 2 } }, { key: { ws: 1, ownerId: null } }],
            }),
            'The loader of part.tagged disagrees with its relation',
            ['1,2: the loader answered false, and the relation holds true']
        );
        expect(
            await accessReport({
                policy: composite,
                gateOptions: {
                    now: 0,
                    sources: memorySources(composite, {}).sources,
                    audit: () => {},
                },
                principals: { user: { kind: 'user', id: 1 } },
                resource: 'part',
                views: ['read'],
                rows: [
                    { ws: 1, id: 2 },
                    { ws: 2, id: 2 },
                ],
            })
        ).to.equal(
            ['| ws, id | user |', '| --- | --- |', '| 1,2 | read |', '| 2,2 | - |'].join('\n')
        );
    });

    suite('Names a row by the key the gate reads, so bigint keys work', () => {
        const bigRows = rows.map(row => ({ ...row, id: BigInt(row.id as number) }));
        const bigFetch = ({ after, limit }: CandidateRequest): readonly Row[] =>
            bigRows
                .filter(row => after === null || row.id > BigInt(after.id as number))
                .slice(0, limit);

        test('In checkCandidates', async () => {
            const base = {
                policy,
                gate: gateFor(),
                rows: bigRows,
                resource: 'item',
                views: ['base'],
                batchSize: 1,
            } as const;
            await expectFailures(
                checkCandidates({ ...base, fetch: bigFetch }),
                'The candidate fetcher of item disagrees with the gate',
                [
                    'returned 3, which the exact scope rules out',
                    'returned 4, which the exact scope rules out',
                ]
            );
        });

        test('In compareWithReference', async () => {
            await expectFailures(
                compareWithReference({
                    policy,
                    gate: gateFor(),
                    rows: bigRows,
                    resource: 'item',
                    views: ['base'],
                    reference: row => row.id === 1n,
                }),
                'The gate disagrees with the reference model of item',
                ["2 base: the gate allows it, the reference doesn't"]
            );
        });

        test('In accessReport, as the number it holds', async () => {
            expect(
                await accessReport({
                    policy,
                    gateOptions,
                    rows: bigRows,
                    principals: { user: { kind: 'user', id: 1 } },
                    resource: 'item',
                    views: ['base'],
                })
            ).to.equal(
                [
                    '| id | user |',
                    '| --- | --- |',
                    '| 1 | base |',
                    '| 2 | base |',
                    '| 3 | - |',
                    '| 4 | - |',
                ].join('\n')
            );
        });

        test('And refuses a key of another type', async () => {
            await expect(
                accessReport({
                    policy,
                    gateOptions,
                    rows: [{ ...rows[0]!, id: 'one' }],
                    principals: { user: { kind: 'user', id: 1 } },
                    resource: 'item',
                    views: ['base'],
                })
            ).to.be.rejectedWith(
                LamassuUsageError,
                "A row or key of item doesn't hold values of the types of id"
            );
        });
    });

    test('Checks that one view implies another, and that boundary rules cover allow rules', async () => {
        const base = { policy, rows, gate: gateFor(), resource: 'item' } as const;
        await checkImplies({ ...base, from: 'base', to: 'base' });
        await expectFailures(
            checkImplies({ ...base, from: 'base', to: 'full' }),
            "item.base doesn't imply item.full",
            ['1 is allowed base but not full']
        );
        const boundary = { policy, gateOptions, rows, resource: 'item' } as const;
        await checkBoundaryCoversAllow({ ...boundary, subject: 1, view: 'base' });
        await expectFailures(
            checkBoundaryCoversAllow({ ...boundary, subject: 1, view: 'full' }),
            "The boundary rules of item.full don't cover its allow rules for 1",
            ['2 is allowed, and not boundary', '4 is allowed, and not boundary']
        );
    });

    test('Draws principals of every kind that a gate accepts', async () => {
        await fc.assert(
            fc.asyncProperty(
                arbitraryPrincipal(policy, fc.integer({ min: 1, max: 3 })),
                principal => {
                    expect(() => gateFor(principal)).not.to.throw();
                }
            ),
            { seed: 20_261_350 }
        );
        const kinds = fc
            .sample(arbitraryPrincipal(policy, fc.constant(1)), { numRuns: 200, seed: 20_261_351 })
            .map(principal => principal.kind);
        expect(new Set(kinds)).to.deep.equal(
            new Set(['user', 'delegated', 'service', 'unbounded-service'])
        );
    });
});
