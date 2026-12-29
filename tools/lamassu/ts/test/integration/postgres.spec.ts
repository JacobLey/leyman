import type { Client } from 'pg';
import type { Condition, PolicyDocument } from '#internal/lib/document.js';
import type { MemoryWorld } from '#internal/lib/memory.js';
import type { PageOrder } from '#internal/lib/paging.js';
import type { PostgresBindings } from '#internal/lib/postgres.js';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { suite } from 'mocha-chain';
import { LamassuUsageError } from '#internal/lib/errors.js';
import { createGate, definePolicy, memorySources } from '#internal/lib/policy.js';
import { createPostgresTranslator } from '#internal/lib/postgres.js';
import { asyncProperty } from '#test/helpers/async-property.js';
import { withDatabase } from '#test/helpers/database.js';
import { compareBy } from '#test/helpers/order.js';
import { subjectOf } from '#test/helpers/reference.js';
import {
    scopeLabCode,
    scopeLabDocument,
    scopeLabPolicy,
    scopeLabPrincipal,
    scopeLabTimes,
    scopeLabWorld,
} from '#test/helpers/scope-lab.js';

type Row = Readonly<Record<string, unknown>>;

const lab = { schema: 'lab' } as const;

/**
 * Which times the bindings read from their `timestamptz` column, the rest from their milliseconds.
 */
interface TimeBindings {
    readonly seenAt: boolean;
    readonly dueAt: boolean;
    readonly until: boolean;
}

const timeColumn = (isTimestamptz: boolean, name: string) =>
    isTimestamptz ? { column: `${name}_tz`, as: 'timestamptz' as const } : `${name}_ms`;

const bindingsWith = (times: TimeBindings): PostgresBindings => ({
    item: {
        ...lab,
        table: 'Item',
        columns: {
            id: 'item_id',
            level: 'lvl',
            ownerId: 'owner_id',
            parentId: 'parent_id',
            seenAt: timeColumn(times.seenAt, 'seen'),
            dueAt: timeColumn(times.dueAt, 'due'),
        },
        facts: {
            labels: { ...lab, table: 'label', key: { id: 'item_id' }, element: 'label' },
            grant: {
                ...lab,
                table: 'access_grant',
                key: { id: 'item_id' },
                subject: 'subject_id',
                fields: {
                    level: 'lvl',
                    until: times.until ? { column: 'until_tz', as: 'timestamptz' } : 'until',
                },
            },
            pinned: { ...lab, table: 'pinned', key: { id: 'item_id' } },
            byOwner: { ...lab, table: 'by_owner', key: { ownerId: 'owner_id' } },
            notes: {
                ...lab,
                table: 'note',
                key: { ownerId: 'owner_id' },
                subject: 'subject_id',
                element: 'note',
            },
            members: { ...lab, table: 'member', key: { id: 'item_id' }, element: 'member' },
        },
    },
});

const bindings = bindingsWith({ seenAt: false, dueAt: false, until: false });

/**
 * A time as `timestamptz` text, `micros` microseconds past its millisecond, so the gate's floor of it is the time.
 *
 * @param milliseconds - the time, or null
 * @param micros - how far past it, 0 to 999
 * @returns ISO 8601 text with microseconds, or null
 */
const timestamptz = (milliseconds: unknown, micros: number): string | null => {
    if (milliseconds === null) {
        return null;
    }
    const date = new Date(milliseconds as number);
    const iso = date.toISOString();
    return `${iso.slice(0, -1)}${String(micros).padStart(3, '0')}Z`;
};

interface Entry {
    readonly key: Readonly<Record<string, unknown>>;
    readonly value: unknown;
}

/**
 * The rows each relation holds for one entry of its fact's value in a world: for the subject where the relation is
 * matched on it, and other rows for a stranger, which must never match.
 *
 * @param subject - the principal's subject, or `null`
 * @param asTimestamptz - writes a time as the `timestamptz` the relation stores beside its milliseconds
 * @returns each fact's table, and the rows an entry becomes
 */
const relationRows = (
    subject: unknown,
    asTimestamptz: (milliseconds: unknown) => string | null
): Readonly<Record<string, readonly [string, (entry: Entry) => unknown[][]]>> => {
    const stranger = 999;
    const subjects = subject === null ? [] : [subject];
    return {
        labels: ['label', ({ key, value }) => (value as string[]).map(label => [key.id, label])],
        members: [
            'member',
            ({ key, value }) => (value as number[]).map(member => [key.id, member]),
        ],
        grant: [
            'access_grant',
            ({ key, value }) => {
                const { until, level } = (value ?? {}) as { until?: unknown; level?: unknown };
                const own =
                    value === null
                        ? []
                        : subjects.map(id => [key.id, id, until, level, asTimestamptz(until)]);
                return [[key.id, stranger, 4, 2, asTimestamptz(4)], ...own];
            },
        ],
        notes: [
            'note',
            ({ key, value }) => [
                [key.ownerId, stranger, 'a'],
                ...(value as string[]).flatMap(note => subjects.map(id => [key.ownerId, id, note])),
            ],
        ],
        pinned: ['pinned', ({ key, value }) => (value === true ? [[key.id]] : [])],
        byOwner: ['by_owner', ({ key, value }) => (value === true ? [[key.ownerId]] : [])],
    };
};

/**
 * Writes a world into the lab's tables: its rows, and each row fact's value as the rows of its relation. Each time is
 * written as its milliseconds and as a `timestamptz` some microseconds past them, taken in turn from `micros`.
 *
 * @param client - a client in a transaction
 * @param world - the world, with its row facts
 * @param rows - the world's items
 * @param subject - the principal's subject, or `null`
 * @param micros - microseconds past each time's millisecond, used in turn
 */
const insertWorld = async (
    client: Client,
    world: MemoryWorld,
    rows: readonly Row[],
    subject: unknown,
    micros: readonly number[] = [0]
): Promise<void> => {
    let turn = 0;
    const asTimestamptz = (milliseconds: unknown): string | null => {
        turn += 1;
        return timestamptz(milliseconds, micros[turn % micros.length]!);
    };
    const facts = world.resources?.item?.facts ?? {};
    const inserts: (readonly [string, unknown[]])[] = rows.map(row => [
        'Item',
        [
            row.id,
            row.kind,
            row.tags,
            row.level,
            row.flag,
            row.ownerId,
            row.parentId,
            row.seenAt,
            asTimestamptz(row.seenAt),
            row.dueAt,
            asTimestamptz(row.dueAt),
        ],
    ]);
    const relations = Object.entries(relationRows(subject, asTimestamptz));
    for (const [fact, [table, rowsOf]] of relations) {
        const entries = facts[fact] ?? [];
        inserts.push(
            ...entries.flatMap(entry => rowsOf(entry).map(values => [table, values] as const))
        );
    }
    for (const [table, values] of inserts) {
        const placeholders = values.map((_, index) => `$${index + 1}`).join(', ');
        await client.query(`INSERT INTO lab."${table}" VALUES (${placeholders})`, values);
    }
};

const idsOf = (rows: readonly Row[]): unknown[] => rows.map(row => row.id);

suite('createPostgresTranslator', () => {
    const withClient = withDatabase();

    withClient.test(
        'Returns every row the gate allows, and only those when the scope is exact, as a filter, pages and a count',
        async ({ client }) => {
            const counts = { runs: 0, exact: 0 };
            await fc.assert(
                asyncProperty(
                    scopeLabPolicy,
                    scopeLabWorld,
                    scopeLabPrincipal,
                    fc.constantFrom<[string, ...string[]]>(['base'], ['full'], ['full', 'base']),
                    fc.constantFrom(...scopeLabTimes),
                    fc.integer({ min: 1, max: 3 }),
                    fc.record({ seenAt: fc.boolean(), dueAt: fc.boolean(), until: fc.boolean() }),
                    fc.array(fc.integer({ min: 0, max: 999 }), { minLength: 1, maxLength: 12 }),
                    fc.gen(),
                    async (
                        document,
                        { world, rows },
                        principal,
                        views,
                        now,
                        limit,
                        times,
                        micros,
                        g
                    ) => {
                        // Any order of what the views show: mixed directions, nulls either end, times to the microsecond
                        const item = document.resources.item!;
                        const orderable = [
                            ...new Set(['id', ...views.flatMap(view => item.views[view]!.columns)]),
                        ].filter(column => !item.columns[column]!.startsWith('set'));
                        const order: readonly PageOrder[] = g(fc.shuffledSubarray, orderable).map(
                            column => ({
                                column,
                                direction: g(() =>
                                    fc.constantFrom('asc' as const, 'desc' as const)
                                ),
                                ...(item.columns[column]!.endsWith('?') && {
                                    nulls: g(() =>
                                        fc.constantFrom('first' as const, 'last' as const)
                                    ),
                                }),
                            })
                        );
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
                        const allowed = idsOf(visible);
                        const translator = createPostgresTranslator(policy, bindingsWith(times));
                        await client.query('BEGIN');
                        try {
                            await insertWorld(client, world, rows, subjectOf(principal), micros);
                            const where = translator.where(scope);
                            const found = await client.query<Row>(
                                `SELECT t.item_id AS id FROM lab."Item" t WHERE ${where.text} ORDER BY t.item_id`,
                                [...where.values]
                            );
                            const inScope = idsOf(found.rows);
                            expect(inScope, where.text).to.include.members(allowed);
                            if (scope.exact) {
                                expect(inScope, where.text).to.have.members(allowed);
                            }
                            const count = translator.count(scope);
                            const counted = await client.query<{ count: number }>(count.text, [
                                ...count.values,
                            ]);
                            expect(counted.rows[0]!.count, count.text).to.equal(inScope.length);
                            // Pages read every row in scope once, in order, each one the gate can check
                            const inOrder = rows
                                .filter(row => inScope.includes(row.id))
                                .toSorted(compareBy(order, ['id']));
                            const paged: unknown[] = [];
                            let after: Row | null = null;
                            let isLast = false;
                            while (!isLast) {
                                const query = translator.page(scope, { limit, after, order });
                                const { rows: pageRows } = await client.query<Row>(query.text, [
                                    ...query.values,
                                ]);
                                const checked = await gate.filter('item', pageRows, { views });
                                expect(idsOf(checked.visible)).to.deep.equal(
                                    idsOf(pageRows).filter(id => allowed.includes(id))
                                );
                                paged.push(...idsOf(pageRows));
                                after = pageRows.at(-1) ?? null;
                                isLast = pageRows.length < limit;
                            }
                            expect(paged, JSON.stringify(order)).to.deep.equal(idsOf(inOrder));
                            // The gate pages the visible rows once, in order, over the translator's pages
                            const walked: unknown[] = [];
                            let cursor: unknown = null;
                            do {
                                const page = await gate.page('item', {
                                    views,
                                    order,
                                    limit,
                                    after: cursor as never,
                                    maxFetches: 2,
                                    cursor: 'unsafePlain',
                                    fetch: async request => {
                                        const query = translator.page(request.scope, request);
                                        const fetched = await client.query<Row>(query.text, [
                                            ...query.values,
                                        ]);
                                        return fetched.rows;
                                    },
                                });
                                walked.push(...idsOf(page.visible));
                                cursor = page.nextCursor;
                            } while (cursor !== null);
                            expect(walked).to.deep.equal(
                                idsOf(inOrder).filter(id => allowed.includes(id))
                            );
                        } finally {
                            await client.query('ROLLBACK');
                        }
                        counts.runs += 1;
                        counts.exact += scope.exact ? 1 : 0;
                    }
                ),
                { numRuns: 300, seed: 20_261_312 }
            );
            expect(counts.exact).to.be.greaterThan(counts.runs / 4);
        }
    );

    withClient.test(
        'Compares times as the gate does, whichever side is bound as timestamptz, exactly',
        async ({ client }) => {
            const operands = [
                { column: 'seenAt' },
                { column: 'dueAt' },
                { context: 'now' },
                { literal: 1 },
                { fact: 'since' },
                { fact: 'grant', field: 'until' },
            ] as const;
            const time = fc.option(fc.constantFrom(-1, 0, 1, 1_800_000_000_000), { nil: null });
            const ids = [1, 2, 3, 4];
            await fc.assert(
                asyncProperty(
                    fc.constantFrom('eq', 'ne', 'lt', 'le', 'gt', 'ge'),
                    fc.constantFrom(...operands),
                    fc.constantFrom(...operands),
                    fc.boolean(),
                    fc.tuple(...ids.map(() => fc.tuple(time, time, time))),
                    time,
                    fc.constantFrom(-1, 0, 1, 1_800_000_000_000),
                    fc.record({ seenAt: fc.boolean(), dueAt: fc.boolean(), until: fc.boolean() }),
                    fc.array(fc.integer({ min: 0, max: 999 }), { minLength: 1, maxLength: 12 }),
                    async (op, left, right, isNegated, values, since, now, times, micros) => {
                        const comparison = { [op]: [left, right] } as unknown as Condition;
                        const document = scopeLabDocument({
                            base: {
                                columns: ['id'],
                                allow: [
                                    {
                                        name: 'compared',
                                        condition: isNegated ? { not: comparison } : comparison,
                                    },
                                ],
                                deny: [],
                                boundary: [],
                            },
                            full: { columns: ['id'], allow: [], deny: [], boundary: [] },
                        });
                        const rows = ids.map((id, index) => ({
                            id,
                            kind: null,
                            tags: null,
                            level: null,
                            flag: null,
                            ownerId: null,
                            parentId: null,
                            seenAt: values[index]![0],
                            dueAt: values[index]![1],
                        }));
                        const world: MemoryWorld = {
                            facts: { since },
                            resources: {
                                item: {
                                    rows,
                                    facts: {
                                        grant: ids.map((id, index) => ({
                                            key: { id },
                                            value: { until: values[index]![2], level: null },
                                        })),
                                    },
                                },
                            },
                        };
                        const policy = definePolicy(document, { code: scopeLabCode });
                        const gate = createGate(policy, {
                            now,
                            sources: memorySources(policy, world).sources,
                            principal: { kind: 'user', id: 1 },
                            audit: () => {},
                        });
                        const scope = await gate.scope('item', { views: ['base'] });
                        expect(scope.exact).to.equal(true);
                        const { visible } = await gate.filter('item', rows, { views: ['base'] });
                        await client.query('BEGIN');
                        try {
                            await insertWorld(client, world, rows, 1, micros);
                            const where = createPostgresTranslator(
                                policy,
                                bindingsWith(times)
                            ).where(scope);
                            const found = await client.query<Row>(
                                `SELECT t.item_id AS id FROM lab."Item" t WHERE ${where.text} ORDER BY t.item_id`,
                                [...where.values]
                            );
                            expect(idsOf(found.rows), where.text).to.deep.equal(idsOf(visible));
                        } finally {
                            await client.query('ROLLBACK');
                        }
                    }
                ),
                { numRuns: 400, seed: 20_261_217 }
            );
        }
    );

    withClient.test(
        "Reads a timestamptz as pg's Date does: the floor of its epoch milliseconds, before 1970 too",
        async ({ client }) => {
            const times = [
                ['1969-12-31T23:59:59.998999Z', -2],
                ['1969-12-31T23:59:59.999001Z', -1],
                ['1970-01-01T00:00:00.000999Z', 0],
                ['2027-01-15T08:00:00.000500Z', 1_800_000_000_000],
                ['1900-06-01T12:00:00.123999Z', -2_195_899_199_877],
            ] as const;
            const { rows } = await client.query<{
                at: Date;
                floor: string;
            }>(
                'SELECT at, floor(extract(epoch FROM at) * 1000)::text AS floor FROM unnest($1::timestamptz[]) AS at',
                [times.map(([text]) => text)]
            );
            expect(rows.map(row => row.at.getTime())).to.deep.equal(times.map(([, ms]) => ms));
            // As the translator matches a time column with a key column of milliseconds
            expect(rows.map(row => Number(row.floor))).to.deep.equal(times.map(([, ms]) => ms));
        }
    );

    withClient.test(
        "Pages a union where one rule's matches fill a page before another rule's first",
        async ({ client }) => {
            // Items 1 to 5 are flagged and 5 to 7 owned, so asc the flagged rule fills two pages before the owned
            // one's first match, and desc the owned rule fills one; item 8 is neither
            const document = scopeLabDocument({
                base: {
                    columns: ['id'],
                    allow: [
                        {
                            name: 'flagged',
                            condition: { eq: [{ column: 'flag' }, { literal: true }] },
                        },
                        {
                            name: 'owned',
                            condition: { eq: [{ column: 'ownerId' }, { context: 'subject' }] },
                        },
                    ],
                    deny: [],
                    boundary: [],
                },
                full: { columns: ['id'], allow: [], deny: [], boundary: [] },
            });
            const policy = definePolicy(document, { code: scopeLabCode });
            const gate = createGate(policy, {
                now: 0,
                sources: memorySources(policy, {}).sources,
                principal: { kind: 'user', id: 1 },
                audit: () => {},
            });
            const scope = await gate.scope('item', { views: ['base'] });
            expect(scope.branches).to.have.length(2);
            // [id, flag, owner]
            const items = [
                [1, true, 2],
                [2, true, 2],
                [3, true, 2],
                [4, true, 2],
                [5, true, 1],
                [6, false, 1],
                [7, false, 1],
                [8, false, 2],
            ];
            for (const item of items) {
                await client.query(
                    'INSERT INTO lab."Item" (item_id, flag, owner_id) VALUES ($1, $2, $3)',
                    item
                );
            }
            const translator = createPostgresTranslator(policy, bindings);
            const pages = async (order: 'asc' | 'desc'): Promise<unknown[][]> => {
                const found: unknown[][] = [];
                let after: Row | null = null;
                for (let page = 0; page < 5; page++) {
                    const query = translator.page(scope, {
                        after,
                        limit: 2,
                        order: order === 'asc' ? [] : [{ column: 'id', direction: 'desc' }],
                    });
                    const { rows } = await client.query<Row>(query.text, [...query.values]);
                    found.push(idsOf(rows));
                    after = rows.at(-1) ?? null;
                }
                return found;
            };
            expect(await pages('asc')).to.deep.equal([[1, 2], [3, 4], [5, 6], [7], []]);
            expect(await pages('desc')).to.deep.equal([[7, 6], [5, 4], [3, 2], [1], []]);
        }
    );
});

const compositeDocument: PolicyDocument = {
    lamassu: '0.3',
    subject: 'integer',
    facts: [],
    resources: {
        folder: {
            key: ['ws', 'id'],
            columns: { ws: 'integer', id: 'integer', open: 'boolean?' },
            immutable: [],
            facts: [],
            code: [],
            views: {
                read: {
                    columns: ['ws', 'id'],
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
            key: ['ws', 'id'],
            columns: { ws: 'integer', id: 'integer', folderWs: 'integer?', folderId: 'integer?' },
            immutable: [],
            facts: [{ name: 'tags', key: ['ws', 'id'], type: 'set<string>', relation: 'key' }],
            code: [],
            views: {
                read: {
                    columns: ['ws', 'id'],
                    allow: [
                        {
                            name: 'public',
                            condition: { in: [{ literal: 'public' }, { fact: 'tags' }] },
                        },
                        {
                            name: 'inFolder',
                            condition: {
                                visible: { view: 'folder.read', via: ['folderWs', 'folderId'] },
                            },
                        },
                    ],
                    deny: [
                        {
                            name: 'secret',
                            condition: { in: [{ literal: 'secret' }, { fact: 'tags' }] },
                        },
                    ],
                    boundary: [],
                },
            },
        },
    },
};

const compositeBindings: PostgresBindings = {
    folder: { ...lab, table: 'folder' },
    doc: {
        ...lab,
        table: 'doc',
        columns: { folderWs: 'folder_ws', folderId: 'folder_id' },
        facts: { tags: { ...lab, table: 'doc_tag', key: { ws: 'ws', id: 'id' }, element: 'tag' } },
    },
};

const keys = [1, 2].flatMap(ws => [1, 2, 3].map(id => ({ ws, id })));
const asConstants = ({ ws, id }: { readonly ws: number; readonly id: number }) => ({
    ws: fc.constant(ws),
    id: fc.constant(id),
});
const maybeKey = fc.option(fc.integer({ min: 1, max: 3 }), { nil: null });

const compositeWorld = fc.record({
    folders: fc.tuple(
        ...keys.map(key =>
            fc.record({ ...asConstants(key), open: fc.option(fc.boolean(), { nil: null }) })
        )
    ),
    docs: fc.tuple(
        ...keys.map(key =>
            fc.record({ ...asConstants(key), folderWs: maybeKey, folderId: maybeKey })
        )
    ),
    tags: fc.tuple(...keys.map(() => fc.subarray(['public', 'secret', 'x']))),
});

suite('createPostgresTranslator, with composite keys', () => {
    const withClient = withDatabase();

    withClient.test(
        'Matches relations and delegations on every key column, and pages by the whole key',
        async ({ client }) => {
            const policy = definePolicy(compositeDocument);
            const translator = createPostgresTranslator(policy, compositeBindings);
            await fc.assert(
                asyncProperty(
                    compositeWorld,
                    fc.integer({ min: 1, max: 3 }),
                    fc.constantFrom('asc' as const, 'desc' as const),
                    async ({ folders, docs, tags }, limit, order) => {
                        const tagEntries = keys.map((key, index) => ({ key, value: tags[index]! }));
                        const { sources } = memorySources(policy, {
                            resources: {
                                folder: { rows: folders },
                                doc: { facts: { tags: tagEntries } },
                            },
                        });
                        const gate = createGate(policy, {
                            sources,
                            now: 0,
                            principal: { kind: 'user', id: 1 },
                            audit: () => {},
                        });
                        const scope = await gate.scope('doc', { views: ['read'] });
                        expect(scope.exact).to.equal(true);
                        const { visible } = await gate.filter('doc', docs, { views: ['read'] });
                        const allowed = visible.map(row => [row.ws, row.id]);
                        await client.query('BEGIN');
                        try {
                            for (const folder of folders) {
                                await client.query('INSERT INTO lab.folder VALUES ($1, $2, $3)', [
                                    folder.ws,
                                    folder.id,
                                    folder.open,
                                ]);
                            }
                            for (const doc of docs) {
                                await client.query('INSERT INTO lab.doc VALUES ($1, $2, $3, $4)', [
                                    doc.ws,
                                    doc.id,
                                    doc.folderWs,
                                    doc.folderId,
                                ]);
                            }
                            for (const { key, value } of tagEntries) {
                                for (const tag of value) {
                                    await client.query(
                                        'INSERT INTO lab.doc_tag VALUES ($1, $2, $3)',
                                        [key.ws, key.id, tag]
                                    );
                                }
                            }
                            const paged: unknown[][] = [];
                            let after: Row | null = null;
                            let isLast = false;
                            while (!isLast) {
                                const query = translator.page(scope, {
                                    limit,
                                    after,
                                    order:
                                        order === 'asc'
                                            ? []
                                            : [
                                                  { column: 'ws', direction: 'desc' },
                                                  { column: 'id', direction: 'desc' },
                                              ],
                                });
                                const { rows } = await client.query<Row>(query.text, [
                                    ...query.values,
                                ]);
                                paged.push(...rows.map(row => [row.ws, row.id]));
                                after = rows.at(-1) ?? null;
                                isLast = rows.length < limit;
                            }
                            expect(paged).to.deep.equal(
                                order === 'asc' ? allowed : allowed.toReversed()
                            );
                        } finally {
                            await client.query('ROLLBACK');
                        }
                    }
                ),
                { numRuns: 100, seed: 20_261_313 }
            );
        }
    );
});
