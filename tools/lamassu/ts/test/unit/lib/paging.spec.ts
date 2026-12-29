import type { Context } from 'mocha';
import type { CandidateRequest } from '#internal/lib/paging.js';
import type { Gate, UntypedPolicy } from '#internal/lib/policy.js';
import type { AuditEntry } from '#internal/lib/principal.js';
import type { Scope } from '#internal/lib/scope.js';
import type { Unchecked } from '#internal/lib/unchecked.js';
import { expectTypeOf } from 'expect-type';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { LamassuDeniedError, LamassuLoaderError, LamassuUsageError } from '#internal/lib/errors.js';
import { createGate, definePolicy, describePolicy, memorySources } from '#internal/lib/policy.js';
import { unchecked } from '#internal/lib/unchecked.js';
import { asyncProperty } from '#test/helpers/async-property.js';
import { domainDocument } from '#test/helpers/domain.js';
import { compareBy, rowsAfter } from '#test/helpers/order.js';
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
 * Which of `describePolicy`'s scope descriptions applies to a principal.
 *
 * @param principal - a principal the scope lab drew
 * @param principal.kind - its kind
 * @returns the description's key: a delegated principal plays its user's rules
 */
const kindOf = (principal: { readonly kind: string }): 'service' | 'unboundedService' | 'user' => {
    if (principal.kind === 'service') {
        return 'service';
    }
    return principal.kind === 'unbounded-service' ? 'unboundedService' : 'user';
};

/**
 * A fetcher over rows in memory, in the order asked for then by id, keeping each request it was asked.
 *
 * @param rows - every row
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
            return rowsAfter(rows, request.order, ['id'], request.after).slice(0, request.limit);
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
    test('Pages through every visible row once, in order, however the fetches are cut', async function (this: Context) {
        // Hundreds of random cases: about 1.5s in CI, where the 2s default left no margin
        this.timeout(10_000);
        await fc.assert(
            asyncProperty(
                scopeLabPolicy,
                scopeLabWorld,
                scopeLabPrincipal,
                fc.integer({ min: 1, max: 3 }),
                fc.option(fc.integer({ min: 1, max: 4 }), { nil: undefined }),
                fc.constantFrom(1, 2, 100),
                fc.gen(),
                async (document, { world, rows }, principal, limit, batchSize, maxFetches, g) => {
                    // Any order of the columns the page may order by: the key and the view's scalar columns
                    const item = document.resources.item!;
                    const orderable = [...new Set(['id', ...item.views.full!.columns])].filter(
                        column => !item.columns[column]!.startsWith('set')
                    );
                    const order = g(fc.shuffledSubarray, orderable).map(column => ({
                        column,
                        direction: g(() => fc.constantFrom('asc' as const, 'desc' as const)),
                        ...(item.columns[column]!.endsWith('?') && {
                            nulls: g(() => fc.constantFrom('first' as const, 'last' as const)),
                        }),
                    }));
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
                    const position = [
                        'id',
                        ...order.map(entry => entry.column).filter(column => column !== 'id'),
                    ];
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
                            ...(order.length > 0 && { order }),
                            cursor: 'unsafePlain',
                        });
                        expect(page.visible.length).to.be.at.most(limit);
                        if (page.nextCursor !== null) {
                            // A position: the key, then the order's columns
                            expect(Object.keys(page.nextCursor)).to.deep.equal(position);
                        }
                        if (maxFetches === 100 && page.nextCursor !== null) {
                            // Only running out of fetches makes a page short
                            expect(page.visible).to.have.length(limit);
                        }
                        paged.push(...idsOf(page.visible));
                        ({ nextCursor: after } = page);
                        pages += 1;
                    } while (after !== null && pages < 10);
                    const pagedFetches = requests.length;
                    expect(after).to.equal(null);
                    expect(paged).to.deep.equal(idsOf(visible.toSorted(compareBy(order, ['id']))));
                    // Every fetch asks for a batch and hands over the scope
                    const scope = await gate.scope('item', { views });
                    for (const request of requests) {
                        expect(request).to.deep.equal({
                            scope,
                            after: request.after,
                            limit: batchSize ?? limit,
                            order: requests.indexOf(request) < pagedFetches ? order : [],
                        });
                    }
                    const counted = await gate.countVisible('item', {
                        views,
                        fetch,
                        batchSize: batchSize ?? limit,
                        maxFetches: 100,
                        cursor: 'unsafePlain',
                    });
                    expect(counted).to.deep.equal({ count: visible.length, nextCursor: null });
                    const setting = { world, policy: document, subject: subjectOf(principal) };
                    const counting = gate.countExact('item', {
                        views,
                        count: given => rows.filter(row => isInScope(setting, given, row)).length,
                    });
                    // Whether it counts is the policy's say for the principal's kind, never the request's
                    const kind = kindOf(principal);
                    const described = describePolicy(policy).resources.item!.views;
                    if (views.every(view => described[view]!.scope[kind].exact)) {
                        expect(scope.exact).to.equal(true);
                        expect(await counting).to.equal(visible.length);
                    } else {
                        await expect(counting).to.be.rejectedWith(
                            LamassuUsageError,
                            'countExact needs an exact scope'
                        );
                    }
                }
            ),
            { numRuns: 500, seed: 20_261_307 }
        );
    });

    test('Pages through rows that move between fetches, returning each at most once, without failing', async function (this: Context) {
        // Hundreds of random cases, as above
        this.timeout(10_000);
        // Every row visible, so what is checked is the walk alone
        const policy = definePolicy(
            scopeLabDocument({
                base: { columns: ['id'], allow: [], deny: [], boundary: [] },
                full: {
                    columns: ['id', 'level', 'flag', 'dueAt'],
                    allow: [{ name: 'all', condition: { const: true } }],
                    deny: [],
                    boundary: [],
                },
            }),
            { code: scopeLabCode }
        );
        const gate = createGate(policy, {
            sources: memorySources(policy, {}).sources,
            now: 0,
            principal: { kind: 'user', id: 1 },
            audit: () => {},
        });
        await fc.assert(
            asyncProperty(
                scopeLabWorld,
                fc.integer({ min: 1, max: 4 }),
                fc.shuffledSubarray(['level', 'flag', 'dueAt'], { minLength: 1 }),
                fc.array(fc.tuple(fc.boolean(), fc.boolean()), { minLength: 3, maxLength: 3 }),
                // Before each fetch but the first, rows trade an order column's values, as updates would: by fetch,
                // each trade's column and two rows, as indexes taken modulo how many there are
                fc.array(fc.array(fc.tuple(fc.nat(), fc.nat(), fc.nat()), { maxLength: 3 }), {
                    maxLength: 8,
                }),
                async ({ rows }, batchSize, columns, directions, trades) => {
                    const order = columns.map((column, index) => ({
                        column,
                        direction: directions[index]![0] ? ('asc' as const) : ('desc' as const),
                        nulls: directions[index]![1] ? ('first' as const) : ('last' as const),
                    }));
                    let state: readonly Row[] = rows;
                    let fetches = 0;
                    const fetch = (request: CandidateRequest): readonly Row[] => {
                        const traded = fetches === 0 ? [] : (trades[fetches - 1] ?? []);
                        for (const [at, a, b] of traded) {
                            const column = columns[at % columns.length]!;
                            const [x, y] = [state[a % state.length]!, state[b % state.length]!];
                            state = state.map(row => {
                                if (row === x) {
                                    return { ...row, [column]: y[column] };
                                }
                                return row === y ? { ...row, [column]: x[column] } : row;
                            });
                        }
                        fetches += 1;
                        return rowsAfter(state, request.order, ['id'], request.after).slice(
                            0,
                            request.limit
                        );
                    };
                    const { visible } = await gate.page('item', {
                        fetch,
                        order,
                        batchSize,
                        views: ['full'],
                        limit: rows.length + 1,
                        maxFetches: 100,
                        cursor: 'unsafePlain',
                    });
                    const ids = idsOf(visible);
                    expect(ids).to.deep.equal([...new Set(ids)]);
                }
            ),
            { numRuns: 500, seed: 20_261_218 }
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
            await gate.page('document', {
                views,
                fetch,
                limit: 2,
                maxFetches: 1,
                cursor: 'unsafePlain',
            })
        ).to.deep.equal({
            visible: [visible[0]],
            nextCursor: { id: 'd2' },
        });
        expect(
            await gate.page('document', {
                views,
                fetch,
                limit: 2,
                maxFetches: 2,
                cursor: 'unsafePlain',
            })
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
                cursor: 'unsafePlain',
            })
        ).to.deep.equal({ visible: [visible[2]], nextCursor: null });
        expect(
            await gate.countVisible('document', {
                views,
                fetch,
                batchSize: 2,
                maxFetches: 1,
                cursor: 'unsafePlain',
            })
        ).to.deep.equal({
            count: 1,
            nextCursor: { id: 'd2' },
        });
    });

    test('Hands out cursors only as the app seals them, and opens each it is handed back', async () => {
        const gate = domainGate();
        const views = ['envelope'] as const;
        const { fetch, requests } = fetcherOf(
            domainWorld.resources.document.rows.toSorted((a, b) => a.id.localeCompare(b.id))
        );
        // An app's seal is a cipher with its own secret; a table of issued cursors stands in for one here
        const issued = new Map<string, unknown>();
        const cursor = {
            seal: async (key: Row) => {
                const sealed = `c${issued.size}`;
                issued.set(sealed, key);
                return sealed;
            },
            open: async (sealed: string) => {
                if (!issued.has(sealed)) {
                    throw new Error('not sealed here');
                }
                return issued.get(sealed);
            },
        };
        const first = await gate.page('document', {
            views,
            fetch,
            cursor,
            limit: 1,
            maxFetches: 1,
        });
        expectTypeOf(first.nextCursor).toEqualTypeOf<string | null>();
        expect(first.nextCursor).to.equal('c0');
        const second = await gate.page('document', {
            views,
            fetch,
            cursor,
            after: first.nextCursor,
            limit: 3,
            maxFetches: 3,
        });
        expect(idsOf(second.visible)).to.deep.equal(['d3', 'd4']);
        expect(second.nextCursor).to.equal(null);
        // The fetcher gets the key, never the sealed cursor
        expect(requests.map(request => request.after)).to.deep.equal([
            null,
            { id: 'd1' },
            { id: 'd4' },
        ]);
        expect(
            await gate.countVisible('document', {
                views,
                fetch,
                cursor,
                after: 'c0',
                batchSize: 2,
                maxFetches: 1,
            })
        ).to.deep.equal({ count: 1, nextCursor: 'c1' });
        expect(issued.get('c1')).to.deep.equal({ id: 'd3' });

        const opening = async (after: unknown, open: (sealed: string) => unknown) =>
            gate.page('document', {
                views,
                fetch,
                cursor: { seal: () => 'sealed', open },
                after: after as string,
                limit: 1,
                maxFetches: 1,
            });
        await expect(opening('forged', cursor.open))
            .to.be.rejectedWith(
                LamassuUsageError,
                "after can't be opened: it isn't a cursor this app sealed"
            )
            .and.eventually.have.property('cause')
            .that.deep.equals(new Error('not sealed here'));
        for (const [after, open, message] of [
            [
                { id: 'd1' },
                () => ({ id: 'd1' }),
                'after must be a cursor a call returned, a string',
            ],
            ['x', () => 'd1', 'after must be a key of document: { id }'],
            ['x', () => ['d1'], 'after must be a key of document: { id }'],
            [
                'x',
                () => ({ id: 'd1', title: 'Roadmap' }),
                'after must be a key of document: { id }',
            ],
            ['x', () => ({ id: 1 }), 'after.id must be string'],
        ] as const) {
            await expect(opening(after, open)).to.be.rejectedWith(LamassuUsageError, message);
        }
        await expect(
            gate.page('document', {
                views,
                fetch,
                cursor: { seal: () => 5 as unknown as string, open: cursor.open },
                limit: 1,
                maxFetches: 1,
            })
        ).to.be.rejectedWith(LamassuUsageError, 'cursor.seal must return a string');
        const plain = await gate.page('document', {
            views,
            fetch,
            limit: 1,
            maxFetches: 1,
            cursor: 'unsafePlain',
        });
        expectTypeOf(plain.nextCursor).toEqualTypeOf<Readonly<Record<string, unknown>> | null>();
        for (const mode of [undefined, null, 'plain', { seal: () => '' }, { open: () => null }]) {
            await expect(
                gate.page('document', {
                    views,
                    fetch,
                    cursor: mode as never,
                    limit: 1,
                    maxFetches: 1,
                })
            ).to.be.rejectedWith(
                LamassuUsageError,
                "cursor must be { seal, open }, functions that seal and open the cursor, or 'unsafePlain'"
            );
        }
    });

    test('Loads candidates a fetcher names by key alone, reading nothing else of them', async () => {
        const gate = domainGate();
        const views = ['envelope'] as const;
        const { visible } = await gate.filter('document', domainWorld.resources.document.rows, {
            views,
        });
        const asked: CandidateRequest[] = [];
        // A join's rows: d1's key beside forged columns, a key with no row, and a hidden row
        const fetch = (request: CandidateRequest) => {
            asked.push(request);
            return request.after === null
                ? { keys: [{ id: 'd1', title: 'Forged' }, { id: 'd0' }, { id: 'd2' }] }
                : { keys: [{ id: 'd3' }] };
        };
        expect(
            await gate.page('document', {
                views,
                fetch,
                limit: 3,
                batchSize: 3,
                maxFetches: 2,
                cursor: 'unsafePlain',
            })
        ).to.deep.equal({ visible: [visible[0], visible[1]], nextCursor: null });
        expect(asked.map(request => request.after)).to.deep.equal([null, { id: 'd2' }]);
        expect(
            await gate.countVisible('document', {
                views,
                fetch,
                batchSize: 3,
                maxFetches: 1,
                cursor: 'unsafePlain',
            })
        ).to.deep.equal({ count: 1, nextCursor: { id: 'd2' } });
        for (const [answer, error, message] of [
            [{ keys: 'd1' }, LamassuLoaderError, 'or { keys } of as many'],
            [{ keys: [{ id: 'd1' }], rows: [] }, LamassuLoaderError, 'or { keys } of as many'],
            [{ keys: [{ id: 'd1' }, { id: 'd2' }] }, LamassuLoaderError, 'or { keys } of as many'],
            [{ keys: [{}] }, LamassuLoaderError, 'Loader document fetch: key id must be string'],
            [null, LamassuLoaderError, 'or { keys } of as many'],
            [undefined, LamassuLoaderError, 'or { keys } of as many'],
        ] as const) {
            await expect(
                gate.page('document', {
                    views,
                    fetch: () => answer as never,
                    limit: 1,
                    maxFetches: 1,
                    cursor: 'unsafePlain',
                })
            ).to.be.rejectedWith(error, message);
        }
        const unloaded = createGate(domainPolicy, {
            principal: ada,
            now: 1000,
            sources: memorySources(domainPolicy, {
                ...domainWorld,
                resources: {
                    ...domainWorld.resources,
                    document: { facts: domainWorld.resources.document.facts },
                },
            }).sources,
            audit: () => {},
        });
        await expect(
            unloaded.page('document', {
                views,
                fetch: () => ({ keys: [{ id: 'd1' }] }),
                limit: 1,
                maxFetches: 1,
                cursor: 'unsafePlain',
            })
        ).to.be.rejectedWith(LamassuUsageError, 'No loader for document');
        // A list is candidate rows, even one carrying a `keys` field of its own: this one is empty
        expect(
            await gate.page('document', {
                views,
                fetch: () => Object.assign([], { keys: [{ id: 'd1' }] }),
                limit: 1,
                maxFetches: 1,
                cursor: 'unsafePlain',
            })
        ).to.deep.equal({ visible: [], nextCursor: null });
    });

    test('Pages in an order, from positions read of the rows or of the keys the fetcher names', async () => {
        const gate = domainGate();
        const views = ['envelope'] as const;
        const order = [
            { column: 'createdAt', direction: 'desc' },
            { column: 'folderId', direction: 'asc', nulls: 'first' },
        ] as const;
        const asked: CandidateRequest[] = [];
        const rows = domainWorld.resources.document.rows;
        const fetch = (request: CandidateRequest) => {
            asked.push(request);
            return rowsAfter(rows, request.order, ['id'], request.after).slice(0, request.limit);
        };
        const paged = await gate.page('document', {
            views,
            fetch,
            order,
            limit: 1,
            batchSize: 2,
            maxFetches: 1,
            cursor: 'unsafePlain',
        });
        // D3 has no folder, so it comes first, and the page ends at it
        expect(idsOf(paged.visible)).to.deep.equal(['d3']);
        expect(paged.nextCursor).to.deep.equal({ id: 'd3', createdAt: 1000, folderId: null });
        expect(asked).to.deep.equal([
            { after: null, limit: 2, scope: await gate.scope('document', { views }), order },
        ]);
        // The position comes from what the fetcher named, not the row loaded: a key whose row is gone has one too
        const named = await gate.page('document', {
            views,
            order,
            fetch: () => ({
                keys: [
                    { id: 'd3', createdAt: 1000, folderId: null, title: 'Ignored' },
                    { id: 'd2', createdAt: 1000, folderId: 'f2' },
                    { id: 'd0', createdAt: 900, folderId: null },
                ],
            }),
            limit: 5,
            batchSize: 3,
            maxFetches: 1,
            cursor: 'unsafePlain',
        });
        expect(idsOf(named.visible)).to.deep.equal(['d3']);
        expect(named.nextCursor).to.deep.equal({ id: 'd0', createdAt: 900, folderId: null });
        await expect(
            gate.page('document', {
                views,
                order,
                fetch: () => ({ keys: [{ id: 'd2', createdAt: 1000 }] }),
                limit: 1,
                maxFetches: 1,
                cursor: 'unsafePlain',
            })
        ).to.be.rejectedWith(
            LamassuLoaderError,
            'Loader document fetch: key folderId must be string?, got missing'
        );
        // A sealed cursor seals the position, and opens back into one checked as `after` is
        const sealed: unknown[] = [];
        const cursor = {
            seal: (position: unknown) => {
                sealed.push(position);
                return 'sealed';
            },
            open: () => ({ id: 'd3', createdAt: 1000, folderId: 7 }),
        };
        await gate.page('document', {
            views,
            fetch,
            order,
            cursor,
            limit: 1,
            maxFetches: 1,
        });
        expect(sealed).to.deep.equal([{ id: 'd3', createdAt: 1000, folderId: null }]);
        await expect(
            gate.page('document', {
                views,
                fetch,
                order,
                cursor,
                limit: 1,
                maxFetches: 1,
                after: 'x',
            })
        ).to.be.rejectedWith(LamassuUsageError, 'after.folderId must be string?, got number 7');
        const refused: readonly (readonly [unknown, unknown, string])[] = [
            [{}, null, 'order must be an array of { column, direction, nulls? }'],
            [[null], null, 'order[0] must be { column, direction, nulls? }'],
            [['title'], null, 'order[0] must be { column, direction, nulls? }'],
            [[[]], null, 'order[0] must be { column, direction, nulls? }'],
            [
                [{ column: 'title', direction: 'asc', nullsFirst: true }],
                null,
                'order[0] must be { column, direction, nulls? }',
            ],
            // Body is the body view's, and archivedAt no view's but the policy's
            ...['body', 'archivedAt', 'missing', 1].map(
                column =>
                    [
                        [{ column, direction: 'asc' }],
                        null,
                        'order[0].column must be a key column or a column of a required view',
                    ] as const
            ),
            [
                [
                    { column: 'id', direction: 'asc' },
                    { column: 'id', direction: 'desc' },
                ],
                null,
                'order[1].column id is ordered by twice',
            ],
            [
                [{ column: 'title', direction: 'up' }],
                null,
                "order[0].direction must be 'asc' or 'desc'",
            ],
            [
                [{ column: 'title', direction: 'asc', nulls: 'first' }],
                null,
                'order[0] may not have nulls: title is never null',
            ],
            [
                [{ column: 'title', direction: 'asc', nulls: undefined }],
                null,
                'order[0] may not have nulls: title is never null',
            ],
            [
                [{ column: 'folderId', direction: 'asc' }],
                null,
                "order[0].nulls must be 'first' or 'last': folderId may be null",
            ],
            [
                order,
                { id: 'd1' },
                'after must be a position of document: { id, createdAt, folderId }',
            ],
            [
                order,
                { id: 'd1', createdAt: 1000, folderId: null, title: 'x' },
                'after must be a position of document: { id, createdAt, folderId }',
            ],
            [
                order,
                { id: 'd1', createdAt: null, folderId: null },
                "after.createdAt is null, but timestamp isn't nullable",
            ],
        ];
        for (const [given, after, message] of refused) {
            await expect(
                gate.page('document', {
                    views,
                    fetch: () => {
                        throw new Error('fetched');
                    },
                    order: given as never,
                    after: after as never,
                    limit: 1,
                    maxFetches: 1,
                    cursor: 'unsafePlain',
                })
            ).to.be.rejectedWith(LamassuUsageError, message);
        }
        await expect(
            gate.countVisible('document', {
                views,
                fetch,
                order,
                batchSize: 1,
                maxFetches: 1,
                cursor: 'unsafePlain',
            } as never)
        ).to.be.rejectedWith(
            LamassuUsageError,
            'A countVisible request takes after, batchSize, cursor, fetch, maxFetches, views, not "order"'
        );
    });

    test('Orders only by a scalar column', async () => {
        const policy = definePolicy(
            scopeLabDocument({
                base: { columns: ['id', 'tags'], allow: [], deny: [], boundary: [] },
                full: { columns: ['id'], allow: [], deny: [], boundary: [] },
            }),
            { code: scopeLabCode }
        );
        const gate = createGate(policy, {
            principal: { kind: 'user', id: 1 },
            now: 0,
            audit: () => {},
            sources: memorySources(policy, { resources: { item: { rows: [] } } }).sources,
        });
        await expect(
            gate.page('item', {
                views: ['base'],
                order: [{ column: 'tags', direction: 'asc', nulls: 'first' }],
                fetch: () => [],
                limit: 1,
                maxFetches: 1,
                cursor: 'unsafePlain',
            })
        ).to.be.rejectedWith(
            LamassuUsageError,
            'order[0].column tags is a set, which has no order'
        );
    });

    test('Rejects options it cannot page with, before fetching', async () => {
        const gate = domainGate();
        const fetch = (): never => {
            throw new Error('fetched');
        };
        const views = ['envelope'] as const;
        const cases: readonly (readonly [() => Promise<unknown>, string])[] = [
            [
                async () =>
                    gate.page('document', {
                        views,
                        fetch,
                        limit: 0,
                        maxFetches: 1,
                        cursor: 'unsafePlain',
                    }),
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
                        cursor: 'unsafePlain',
                    }),
                'batchSize must be a positive integer',
            ],
            [
                async () =>
                    gate.page('document', {
                        views,
                        fetch,
                        limit: 1,
                        maxFetches: 0,
                        cursor: 'unsafePlain',
                    }),
                'maxFetches must be a positive integer',
            ],
            [
                async () =>
                    gate.page('document', {
                        views,
                        fetch,
                        limit: 1,
                        maxFetches: Number.POSITIVE_INFINITY,
                        cursor: 'unsafePlain',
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
                                cursor: 'unsafePlain',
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
                        cursor: 'unsafePlain',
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
                        cursor: 'unsafePlain',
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
                        cursor: 'unsafePlain',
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
                        // A list is no key, even with the key's columns as fields of its own
                        after: Object.assign([], { id: 'd1' }) as never,
                        cursor: 'unsafePlain',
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
                        cursor: 'unsafePlain',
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
                cursor: 'unsafePlain',
            })
        ).to.be.rejectedWith(LamassuUsageError, 'views must name at least one required view');
        const composite = definePolicy({
            lamassu: '0.3',
            subject: 'integer',
            facts: [],
            resources: {
                part: {
                    key: ['ws', 'id'],
                    columns: { ws: 'integer', id: 'integer' },
                    immutable: [],
                    facts: [],
                    code: [],
                    views: { read: { columns: ['ws', 'id'], allow: [], deny: [], boundary: [] } },
                },
            },
        });
        const compositeGate = createGate(composite, {
            principal: { kind: 'user', id: 1 },
            now: 0,
            sources: memorySources(composite, {}).sources,
            audit: () => {},
        });
        for (const after of [{ ws: 1 }, { ws: 1, part: 2 }]) {
            await expect(
                compositeGate.page('part', {
                    fetch,
                    after,
                    views: ['read'],
                    limit: 1,
                    maxFetches: 1,
                    cursor: 'unsafePlain',
                })
            ).to.be.rejectedWith(LamassuUsageError, 'after must be a key of part: { ws, id }');
        }
    });

    test('Fails a fetcher that returns a key again at a position it had, the key it was asked to come after included', async () => {
        const gate = domainGate();
        const rows = domainWorld.resources.document.rows;
        const views = ['envelope'] as const;
        const stuck = (): readonly Row[] => rows.slice(0, 2);
        const again = 'Loader document fetch: returned the key {"id":"d1"} again';
        // Without the check, countVisible counted the same two rows ten times, and page returned d1 three times
        await expect(
            gate.countVisible('document', {
                views,
                fetch: stuck,
                batchSize: 2,
                maxFetches: 10,
                cursor: 'unsafePlain',
            })
        ).to.be.rejectedWith(LamassuLoaderError, again);
        await expect(
            gate.page('document', {
                views,
                fetch: stuck,
                limit: 3,
                batchSize: 2,
                maxFetches: 5,
                cursor: 'unsafePlain',
            })
        ).to.be.rejectedWith(LamassuLoaderError, again);
        await expect(
            gate.page('document', {
                views,
                fetch: () => [rows[0], rows[0]],
                limit: 3,
                batchSize: 2,
                maxFetches: 5,
                cursor: 'unsafePlain',
            })
        ).to.be.rejectedWith(LamassuLoaderError, again);
        await expect(
            gate.page('document', {
                views,
                fetch: stuck,
                limit: 3,
                after: { id: 'd1' },
                maxFetches: 5,
                cursor: 'unsafePlain',
            })
        ).to.be.rejectedWith(LamassuLoaderError, again);
    });

    test('Fails closed on a fetcher or count that breaks its contract', async () => {
        const gate = domainGate();
        const rows = domainWorld.resources.document.rows;
        const views = ['envelope'] as const;
        await expect(
            gate.page('document', {
                views,
                fetch: () => rows.slice(0, 3),
                limit: 2,
                maxFetches: 1,
                cursor: 'unsafePlain',
            })
        ).to.be.rejectedWith(
            LamassuLoaderError,
            'Loader document fetch: must return a list of at most the 2 rows'
        );
        await expect(
            gate.page('document', {
                views,
                fetch: () => ({}) as never,
                limit: 2,
                maxFetches: 1,
                cursor: 'unsafePlain',
            })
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
                        { name: 'even', condition: { code: 'even' } },
                        { name: 'alsoEven', condition: { code: 'even' } },
                    ],
                    deny: [],
                    boundary: [],
                },
                full: { columns: ['id', 'level'], allow: [], deny: [], boundary: [] },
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
            gate.fromKeys('folder', [{ id: 'f1' }], { views: ['envelope'], mode: 'filter' })
        ).to.be.rejectedWith(LamassuUsageError);
        await expect(
            gate.fromKeys('folder', 'f1' as never, { views: ['envelope'], mode: 'require' })
        ).to.be.rejectedWith(LamassuUsageError, 'rows must be an array');
        // Whether a denied row throws is never left to a default
        for (const mode of [undefined, 'drop', 'unsafeBypass']) {
            await expect(
                gate.fromKeys('folder', 'f1' as never, { views: ['envelope'], mode: mode as never })
            ).to.be.rejectedWith(LamassuUsageError, "fromKeys needs mode: 'filter' or 'require'");
        }
        await expect(
            // @ts-expect-error -- the mode is required
            gate.fromKeys('folder', [{ id: 'f1' }], { views: ['envelope'] })
        ).to.be.rejectedWith(LamassuUsageError, "fromKeys needs mode: 'filter' or 'require'");
        // The views are checked before the keys, and a key's values as a key's
        await expect(
            gate.fromKeys('folder', 'f1' as never, { views: [] as never, mode: 'filter' })
        ).to.be.rejectedWith(LamassuUsageError, 'views must name at least one required view');
        await expect(
            gate.fromKeys('folder', [{ id: 5 }] as never, { views: ['envelope'], mode: 'filter' })
        ).to.be.rejectedWith(LamassuUsageError, 'key id ');
    });

    test("In require mode, throws with the verdict of every key it can't hand back, in order", async () => {
        const gate = domainGate();
        // Ada sees d1 and d3, not d2; `gone` has no row. Each row is decided for both views, the optional one too
        await expect(
            gate.fromKeys('document', [{ id: 'd1' }, { id: 'd2' }, { id: 'gone' }, { id: 'd3' }], {
                views: ['envelope'],
                optional: ['body'],
                mode: 'require',
            })
        ).to.be.rejectedWith(
            LamassuDeniedError,
            'Denied 2 of the required rows and views: document.envelope {"id":"d2"}, document.envelope {"id":"gone"}'
        );
    });

    test("Reads a loaded row's own columns only", async () => {
        // A name on the prototype, not the row's own: the row has no name
        class InheritedName {
            readonly [column: string]: unknown;

            public get name(): string {
                return this.constructor.name;
            }
        }
        const { sources } = memorySources(domainPolicy, domainWorld);
        const gate = createGate(domainPolicy, {
            principal: ada,
            now: 1000,
            sources: {
                ...sources,
                resources: {
                    ...sources.resources,
                    folder: {
                        ...sources.resources.folder,
                        load: (keys: readonly Readonly<Record<string, unknown>>[]) =>
                            keys.map(
                                (key): Readonly<Record<string, unknown>> =>
                                    Object.assign(new InheritedName(), {
                                        id: key.id,
                                        workspaceId: 'w1',
                                        orgId: 'acme',
                                    })
                            ),
                    },
                },
            },
            audit: () => {},
        });
        await expect(
            gate.fromKeys('folder', [{ id: 'f1' }], { views: ['envelope'], mode: 'filter' })
        ).to.be.rejectedWith(LamassuLoaderError, 'name');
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
