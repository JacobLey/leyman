import type { Condition, ViewDocument } from '#internal/lib/document.js';
import type { CandidateRequest } from '#internal/lib/paging.js';
import type { Gate, GateOptions, UntypedPolicy } from '#internal/lib/policy.js';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import * as entry from 'lamassu/testing';
import { suite, test } from 'mocha-chain';
import { LamassuUsageError } from '#internal/lib/errors.js';
import { createGate, definePolicy, memorySources } from '#internal/lib/policy.js';
import {
    accessReport,
    arbitraryPrincipal,
    checkCandidates,
    checkExactCount,
    checkImplies,
    checkNearCoversAllow,
    checkRelation,
    compareWithReference,
    LamassuCheckError,
} from '#internal/lib/testing.js';
import { scopeLabCode, scopeLabDocument } from '#test/helpers/scope-lab.js';

type Row = Readonly<Record<string, unknown>>;

const viewOf = (
    columns: readonly string[],
    allow: readonly Condition[],
    near: readonly Condition[] = []
): ViewDocument => ({
    columns,
    allow: allow.map((condition, index) => ({ name: `allow${index}`, condition })),
    deny: [],
    near: near.map((condition, index) => ({ name: `near${index}`, condition })),
});
const kindA: Condition = { eq: [{ column: 'kind' }, { literal: 'a' }] };
const owned: Condition = { eq: [{ column: 'ownerId' }, { context: 'subject' }] };

// Base: rows of kind a, and near the subject also when owned. Full: odd rows (a code rule, so its scope isn't exact)
const policy = definePolicy(
    scopeLabDocument({
        base: viewOf(['id', 'kind'], [kindA], [kindA, owned]),
        full: viewOf(['id', 'level'], [{ code: 'odd' }]),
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
 * @param failures - the lines it must report
 */
const expectFailures = async (
    check: Promise<unknown>,
    failures: readonly string[]
): Promise<void> => {
    let error: unknown = null;
    try {
        await check;
    } catch (err: unknown) {
        error = err;
    }
    expect(error).to.be.instanceOf(LamassuCheckError);
    expect((error as LamassuCheckError).failures).to.deep.equal(failures);
};

suite('Test kit', () => {
    test('Is exported from lamassu/testing', () => {
        expect(entry.checkCandidates).to.equal(checkCandidates);
        expect(Object.keys(entry)).to.have.length(9);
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
        expect(await checkCandidates({ ...base, fetch: fetchOf(kindRows) })).to.deep.equal({
            candidates: 2,
            allowed: 2,
            exact: true,
        });
        await expectFailures(checkCandidates({ ...base, fetch: fetchOf(kindRows.slice(1)) }), [
            'missed 1, which the gate allows',
        ]);
        await expectFailures(checkCandidates({ ...base, fetch: fetchOf(rows) }), [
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
        await expectFailures(checkCandidates({ ...base, fetch: () => rows.slice(0, 1) }), [
            'returned more batches of 1 than 4 rows fill',
        ]);
        await expect(
            checkCandidates({ ...base, resource: 'nope' as never, fetch: fetchOf(rows) })
        ).to.be.rejectedWith(LamassuUsageError, 'The policy has no resource "nope"');
    });

    test('Checks an exact count against the gate', async () => {
        const base = { gate: gateFor(), resource: 'item', views: ['base'], rows } as const;
        expect(await checkExactCount({ ...base, count: () => 2 })).to.equal(2);
        await expectFailures(checkExactCount({ ...base, count: () => 3 }), [
            'counted 3, and the gate allows 2',
        ]);
        await expect(
            checkExactCount({ ...base, views: ['full'], count: () => 2 })
        ).to.be.rejectedWith(LamassuUsageError);
    });

    test("Checks a relational fact's loader against the rows of its relation", async () => {
        const world = (facts: Record<string, readonly { key: Row; value: unknown }[]>) =>
            memorySources(policy, { resources: { item: { facts } } }).sources.resources.item!
                .facts! as Record<
                string,
                (
                    keys: readonly Row[],
                    context: { subject: number | string | null; now: number }
                ) => readonly unknown[]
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
            load: loaders.grant!,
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
            ['1: the loader answered ["b","a"], and the relation holds ["a"]']
        );
        // A record reads at most one row, and a key with a null column, or no subject, matches none
        await expectFailures(
            checkRelation({
                policy,
                resource: 'item',
                fact: 'grant',
                load: () => [null, null],
                relation: [
                    { key: { id: 1 }, subject: 7, fields: { until: null, level: 1 } },
                    { key: { id: 1 }, subject: 7, fields: { until: null, level: 2 } },
                ],
                keys: [{ id: 1 }, { id: null }],
                subject: 7,
            }),
            ['1: 2 rows, where a record fact reads at most one']
        );
        await checkRelation({
            policy,
            resource: 'item',
            fact: 'grant',
            load: () => [null],
            relation: [{ key: { id: 1 }, subject: 7, fields: { until: null, level: 1 } }],
        });
        await expect(
            checkRelation({
                policy,
                resource: 'item',
                fact: 'opaque',
                load: () => [],
                relation: [],
            })
        ).to.be.rejectedWith(LamassuUsageError, "item.opaque isn't a relational fact");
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
                view === 'base' ? row.kind === 'a' : (row.id as number) % 2 === 1,
        });
        await expectFailures(
            compareWithReference({ ...base, reference: row => row.kind === 'a' }),
            [
                "2 full: the gate denies it, the reference doesn't",
                "3 full: the gate allows it, the reference doesn't",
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
                '| 1 | base, full | base |',
                '| 2 | base | base |',
                '| 3 | full | - |',
                '| 4 | - | base |',
            ].join('\n')
        );
    });

    test('Checks that one view implies another, and that near rules cover allow rules', async () => {
        const base = { policy, rows, gate: gateFor(), resource: 'item' } as const;
        await checkImplies({ ...base, from: 'base', to: 'base' });
        await expectFailures(checkImplies({ ...base, from: 'base', to: 'full' }), [
            '2 is allowed base but not full',
        ]);
        const near = { policy, gateOptions, rows, resource: 'item' } as const;
        await checkNearCoversAllow({ ...near, subject: 1, view: 'base' });
        await expectFailures(checkNearCoversAllow({ ...near, subject: 1, view: 'full' }), [
            '1 is allowed, and not near',
            '3 is allowed, and not near',
        ]);
    });

    test('Draws principals of every kind that a gate accepts', () => {
        fc.assert(
            fc.property(arbitraryPrincipal(policy, fc.integer({ min: 1, max: 3 })), principal => {
                expect(() => gateFor(principal)).not.to.throw();
            })
        );
        const kinds = fc
            .sample(arbitraryPrincipal(policy, fc.constant(1)), 200)
            .map(principal => principal.kind);
        expect(new Set(kinds)).to.deep.equal(
            new Set(['user', 'delegated', 'service', 'unbounded-service'])
        );
    });
});
