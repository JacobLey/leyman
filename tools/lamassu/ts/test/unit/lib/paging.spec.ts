import type { CandidateRequest } from '#internal/lib/paging.js';
import type { Gate, UntypedPolicy } from '#internal/lib/policy.js';
import type { AuditEntry } from '#internal/lib/principal.js';
import type { Scope } from '#internal/lib/scope.js';
import type { Unchecked } from '#internal/lib/unchecked.js';
import { expectTypeOf } from 'expect-type';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { LamassuLoaderError, LamassuUsageError } from '#internal/lib/errors.js';
import { createGate, definePolicy, memorySources } from '#internal/lib/policy.js';
import { unchecked } from '#internal/lib/unchecked.js';
import { domainDocument } from '#test/helpers/domain.js';
import { subjectOf } from '#test/helpers/reference.js';
import {
    scopeLabCode,
    scopeLabDocument,
    scopeLabPolicy,
    scopeLabPrincipal,
    scopeLabWorld,
} from '#test/helpers/scope-lab.js';
import { isInScope } from '#test/helpers/scope-memory.js';
import { domainWorld } from '#test/helpers/world.js';

type Row = Readonly<Record<string, unknown>>;

/**
 * A fetcher over rows in memory, in id order, keeping each request it was asked.
 *
 * @param rows - every row, in id order
 * @returns the fetcher, and the requests
 */
const fetcherOf = (
    rows: readonly Row[]
): {
    readonly fetch: (request: CandidateRequest) => readonly Row[];
    readonly requests: CandidateRequest[];
} => {
    const requests: CandidateRequest[] = [];
    return {
        requests,
        fetch: request => {
            requests.push(request);
            const { after } = request;
            return rows
                .filter(row => after === null || (row.id as number) > (after.id as number))
                .slice(0, request.limit);
        },
    };
};

const idsOf = (rows: readonly Row[]): unknown[] => rows.map(row => row.id);

const domainPolicy = definePolicy(domainDocument);
const ada = { kind: 'user', id: 'ada' } as const;

/**
 * A gate on the example domain for ada, whose sink keeps every entry.
 *
 * @param audit - receives each audit entry
 * @returns a gate for ada at 1000
 */
const domainGate = (
    audit: (entry: AuditEntry) => Promise<void> | void = () => {}
): Gate<UntypedPolicy> =>
    createGate(domainPolicy, {
        principal: ada,
        now: 1000,
        sources: memorySources(domainPolicy, domainWorld).sources,
        audit,
    });

suite('Paging', () => {
    test('Pages through every visible row once, in order, however the fetches are cut', async () => {
        await fc.assert(
            fc.asyncProperty(
                scopeLabPolicy,
                scopeLabWorld,
                scopeLabPrincipal,
                fc.integer({ min: 1, max: 3 }),
                fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }),
                fc.constantFrom(1, 2, 100),
                async (document, { world, rows }, principal, limit, batchSize, maxFetches) => {
                    const policy = definePolicy(document, { code: scopeLabCode });
                    const { sources } = memorySources(policy, world);
                    let gate: Gate<UntypedPolicy> | null = null;
                    try {
                        gate = createGate(policy, {
                            sources,
                            now: 0,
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
                    const views = ['full'] as const;
                    const { visible } = await gate.filter('item', rows, { views });
                    const { fetch, requests } = fetcherOf(rows);
                    const paged: unknown[] = [];
                    let after: Row | null = null;
                    let pages = 0;
                    do {
                        const page: {
                            readonly visible: readonly Row[];
                            readonly nextCursor: Row | null;
                        } = await gate.page('item', {
                            views,
                            fetch,
                            limit,
                            maxFetches,
                            after,
                            ...(batchSize !== undefined && { batchSize }),
                        });
                        expect(page.visible.length).to.be.at.most(limit);
                        if (maxFetches === 100 && page.nextCursor !== null) {
                            // Only running out of fetches makes a page short
                            expect(page.visible).to.have.length(limit);
                        }
                        paged.push(...idsOf(page.visible));
                        ({ nextCursor: after } = page);
                        pages += 1;
                    } while (after !== null && pages < 10);
                    expect(after).to.equal(null);
                    expect(paged).to.deep.equal(idsOf(visible));
                    // Every fetch asks for a batch and hands over the scope
                    const scope = await gate.scope('item', { views });
                    for (const request of requests) {
                        expect(request).to.deep.equal({
                            after: request.after,
                            limit: batchSize ?? limit,
                            scope,
                        });
                    }
                    const counted = await gate.countVisible('item', {
                        views,
                        fetch,
                        batchSize: batchSize ?? limit,
                        maxFetches: 100,
                    });
                    expect(counted).to.deep.equal({ count: visible.length, nextCursor: null });
                    if (!scope.exact) {
                        return;
                    }
                    const setting = { world, policy: document, subject: subjectOf(principal) };
                    const exact = await gate.countExact('item', {
                        views,
                        count: given => rows.filter(row => isInScope(setting, given, row)).length,
                    });
                    expect(exact).to.equal(visible.length);
                }
            ),
            { numRuns: 500 }
        );
    });

    test('Ends a page at its limit, or where the fetches run out, with the key of the last row looked at', async () => {
        const gate = domainGate();
        const rows = domainWorld.resources.document.rows;
        const views = ['envelope'] as const;
        const { visible } = await gate.filter('document', rows, { views });
        expect(idsOf(visible)).to.deep.equal(['d1', 'd3', 'd4']);
        const byId = rows.toSorted((a, b) => a.id.localeCompare(b.id));
        const fetch = (request: CandidateRequest): readonly Row[] =>
            byId
                .filter(row => request.after === null || row.id > String(request.after.id))
                .slice(0, request.limit);
        // D1 is visible and d2 isn't, so a batch of two leaves the page one short and the cursor at d2
        expect(
            await gate.page('document', { views, fetch, limit: 2, maxFetches: 1 })
        ).to.deep.equal({
            visible: [visible[0]],
            nextCursor: { id: 'd2' },
        });
        expect(
            await gate.page('document', { views, fetch, limit: 2, maxFetches: 2 })
        ).to.deep.equal({
            visible: [visible[0], visible[1]],
            nextCursor: { id: 'd3' },
        });
        // A page that fills on the last row there is ends
        expect(
            await gate.page('document', {
                views,
                fetch,
                limit: 1,
                after: { id: 'd3' },
                batchSize: 5,
                maxFetches: 1,
            })
        ).to.deep.equal({ visible: [visible[2]], nextCursor: null });
        expect(
            await gate.countVisible('document', { views, fetch, batchSize: 2, maxFetches: 1 })
        ).to.deep.equal({
            count: 1,
            nextCursor: { id: 'd2' },
        });
    });

    test('Rejects options it cannot page with, before fetching', async () => {
        const gate = domainGate();
        const fetch = (): never => {
            throw new Error('fetched');
        };
        const views = ['envelope'] as const;
        const cases: readonly (readonly [() => Promise<unknown>, string])[] = [
            [
                async () => gate.page('document', { views, fetch, limit: 0, maxFetches: 1 }),
                'limit must be a positive integer',
            ],
            [
                async () =>
                    gate.page('document', {
                        views,
                        fetch,
                        limit: 1,
                        batchSize: 1.5,
                        maxFetches: 1,
                    }),
                'batchSize must be a positive integer',
            ],
            [
                async () => gate.page('document', { views, fetch, limit: 1, maxFetches: 0 }),
                'maxFetches must be a positive integer',
            ],
            [
                async () =>
                    gate.page('document', {
                        views,
                        fetch,
                        limit: 1,
                        maxFetches: Number.POSITIVE_INFINITY,
                    }),
                'maxFetches must be a positive integer',
            ],
            // A cursor comes from the client: each value must be one of the key column's type
            ...[123, null, ['d1'], { $gt: '' }].map(
                id =>
                    [
                        async () =>
                            gate.page('document', {
                                views,
                                fetch,
                                limit: 1,
                                maxFetches: 1,
                                after: { id },
                            }),
                        'after.id ',
                    ] as const
            ),
            [
                async () =>
                    gate.page('document', {
                        views,
                        fetch,
                        limit: 1,
                        maxFetches: 1,
                        after: { title: 'x' },
                    }),
                'after must be a key of document: { id }',
            ],
            [
                async () =>
                    gate.page('document', {
                        views,
                        fetch,
                        limit: 1,
                        maxFetches: 1,
                        after: { id: 'd1', title: 'x' },
                    }),
                'after must be a key of document: { id }',
            ],
            [
                async () =>
                    gate.page('document', {
                        views,
                        fetch,
                        limit: 1,
                        maxFetches: 1,
                        after: 'd1' as never,
                    }),
                'after must be a key of document: { id }',
            ],
            [
                async () =>
                    gate.countVisible('document', {
                        fetch,
                        views: [] as never,
                        batchSize: 1,
                        maxFetches: 1,
                    }),
                'views',
            ],
            [async () => gate.countExact('nope' as never, { views, count: () => 0 }), 'nope'],
        ];
        for (const [call, message] of cases) {
            await expect(call()).to.be.rejectedWith(LamassuUsageError, message);
        }
        // The views are checked first
        await expect(
            gate.countVisible('document', {
                fetch,
                views: [] as never,
                batchSize: 0,
                maxFetches: 1,
            })
        ).to.be.rejectedWith(LamassuUsageError, 'views must name at least one required view');
        const composite = definePolicy({
            lamassu: '0.1',
            subject: 'integer',
            facts: [],
            resources: {
                part: {
                    key: ['ws', 'id'],
                    columns: { ws: 'integer', id: 'integer' },
                    immutable: [],
                    facts: [],
                    code: [],
                    views: { read: { columns: ['ws', 'id'], allow: [], deny: [], near: [] } },
                },
            },
        });
        const compositeGate = createGate(composite, {
            principal: { kind: 'user', id: 1 },
            now: 0,
            sources: memorySources(composite, {}).sources,
            audit: () => {},
        });
        await expect(
            compositeGate.page('part', {
                fetch,
                views: ['read'],
                limit: 1,
                maxFetches: 1,
                after: { ws: 1 },
            })
        ).to.be.rejectedWith(LamassuUsageError, 'after must be a key of part: { ws, id }');
    });

    test('Fails a fetcher that returns a key it returned before, or the key it was asked to come after', async () => {
        const gate = domainGate();
        const rows = domainWorld.resources.document.rows;
        const views = ['envelope'] as const;
        const stuck = (): readonly Row[] => rows.slice(0, 2);
        const again = 'Loader document fetch: returned the key {"id":"d1"} again';
        // Without the check, countVisible counted the same two rows ten times, and page returned d1 three times
        await expect(
            gate.countVisible('document', { views, fetch: stuck, batchSize: 2, maxFetches: 10 })
        ).to.be.rejectedWith(LamassuLoaderError, again);
        await expect(
            gate.page('document', { views, fetch: stuck, limit: 3, batchSize: 2, maxFetches: 5 })
        ).to.be.rejectedWith(LamassuLoaderError, again);
        await expect(
            gate.page('document', {
                views,
                fetch: () => [rows[0], rows[0]],
                limit: 3,
                batchSize: 2,
                maxFetches: 5,
            })
        ).to.be.rejectedWith(LamassuLoaderError, again);
        await expect(
            gate.page('document', {
                views,
                fetch: stuck,
                limit: 3,
                after: { id: 'd1' },
                maxFetches: 5,
            })
        ).to.be.rejectedWith(LamassuLoaderError, again);
    });

    test('Fails closed on a fetcher or count that breaks its contract', async () => {
        const gate = domainGate();
        const rows = domainWorld.resources.document.rows;
        const views = ['envelope'] as const;
        await expect(
            gate.page('document', { views, fetch: () => rows.slice(0, 3), limit: 2, maxFetches: 1 })
        ).to.be.rejectedWith(
            LamassuLoaderError,
            'Loader document fetch: must return a list of at most the 2 rows'
        );
        await expect(
            gate.page('document', { views, fetch: () => ({}) as never, limit: 2, maxFetches: 1 })
        ).to.be.rejectedWith(LamassuLoaderError, 'Loader document fetch');
        await expect(
            gate.countExact('folder', { views: ['envelope'], count: () => -1 })
        ).to.be.rejectedWith(
            LamassuLoaderError,
            'Loader folder count: must return a non-negative integer'
        );
        // A code rule widens the scope
        const coded = definePolicy(
            scopeLabDocument({
                base: {
                    columns: ['id', 'kind'],
                    allow: [
                        { name: 'odd', condition: { code: 'odd' } },
                        { name: 'alsoOdd', condition: { code: 'odd' } },
                    ],
                    deny: [],
                    near: [],
                },
                full: { columns: ['id', 'level'], allow: [], deny: [], near: [] },
            }),
            { code: scopeLabCode }
        );
        const codedGate = createGate(coded, {
            principal: { kind: 'user', id: 1 },
            now: 0,
            sources: memorySources(coded, {}).sources,
            audit: () => {},
        });
        await expect(
            codedGate.countExact('item', { views: ['base'], count: () => 0 })
        ).to.be.rejectedWith(
            LamassuUsageError,
            'countExact needs an exact scope, and item is widened at /resources/item/views/base/allow/0/condition, ' +
                '/resources/item/views/base/allow/1/condition'
        );
        let given: Scope | null = null;
        expect(
            await gate.countExact('folder', {
                views: ['envelope'],
                count: scope => {
                    given = scope;
                    return 2;
                },
            })
        ).to.equal(2);
        expect(given).to.deep.equal(await gate.scope('folder', { views: ['envelope'] }));
    });
});

suite('fromKeys and unsafeUncheckedAggregate', () => {
    test('Needs a load to reload rows by key', async () => {
        const gate = createGate(domainPolicy, {
            principal: ada,
            now: 1000,
            sources: memorySources(domainPolicy, {
                ...domainWorld,
                resources: {
                    ...domainWorld.resources,
                    folder: { facts: domainWorld.resources.folder.facts },
                },
            }).sources,
            audit: () => {},
        });
        await expect(
            gate.fromKeys('folder', [{ id: 'f1' }], { views: ['envelope'] })
        ).to.be.rejectedWith(LamassuUsageError);
        await expect(
            gate.fromKeys('folder', 'f1' as never, { views: ['envelope'] })
        ).to.be.rejectedWith(LamassuUsageError, 'rows must be an array');
        // The views are checked before the keys, and a key's values as a key's
        await expect(
            gate.fromKeys('folder', 'f1' as never, { views: [] as never })
        ).to.be.rejectedWith(LamassuUsageError, 'views must name at least one required view');
        await expect(
            gate.fromKeys('folder', [{ id: 5 }] as never, { views: ['envelope'] })
        ).to.be.rejectedWith(LamassuUsageError, 'key id ');
    });

    test('Audits an unchecked aggregate before running it, and runs it only once the sink accepts', async () => {
        const entries: AuditEntry[] = [];
        let runs = 0;
        const run = (): number => {
            runs += 1;
            expect(entries).to.have.length(runs);
            return 42;
        };
        const gate = domainGate(entry => {
            entries.push(entry);
        });
        expect(
            await gate.unsafeUncheckedAggregate('document', { reason: 'monthly total' }, run)
        ).to.equal(42);
        expect(entries).to.deep.equal([
            {
                kind: 'unchecked-aggregate',
                principal: ada,
                resource: 'document',
                reason: 'monthly total',
                now: 1000,
            },
        ]);
        await expect(
            gate.unsafeUncheckedAggregate('document', { reason: ' ' }, run)
        ).to.be.rejectedWith(LamassuUsageError, 'unsafeUncheckedAggregate needs a reason');
        const refusing = domainGate(async () => {
            throw new Error('sink down');
        });
        await expect(
            refusing.unsafeUncheckedAggregate('document', { reason: 'total' }, run)
        ).to.be.rejectedWith('sink down');
        expect(runs).to.equal(1);
    });
});

suite('Unchecked', () => {
    test('Hides a row from the types until the gate checks it', async () => {
        const rows = domainWorld.resources.document.rows;
        const marked = unchecked([...rows, null]);
        // Only its type changes
        expect(marked).to.deep.equal([...rows, null]);
        expectTypeOf(marked).toExtend<readonly (Unchecked<Row> | null)[]>();
        // @ts-expect-error -- an unchecked row's fields can't be read
        expect(marked[0]!.id).to.equal('d1');
        const { visible } = await domainGate().filter('document', unchecked(rows), {
            views: ['envelope'],
        });
        expect(idsOf(visible)).to.deep.equal(['d1', 'd3', 'd4']);
    });
});
