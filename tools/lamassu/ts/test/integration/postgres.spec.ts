import type { Client } from 'pg';
import type { PolicyDocument } from '#internal/lib/document.js';
import type { MemoryWorld } from '#internal/lib/memory.js';
import type { PostgresBindings } from '#internal/lib/postgres.js';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { suite } from 'mocha-chain';
import { LamassuUsageError } from '#internal/lib/errors.js';
import { createGate, definePolicy, memorySources } from '#internal/lib/policy.js';
import { createPostgresTranslator } from '#internal/lib/postgres.js';
import { withDatabase } from '#test/helpers/database.js';
import { subjectOf } from '#test/helpers/reference.js';
import {
    scopeLabCode,
    scopeLabDocument,
    scopeLabPolicy,
    scopeLabPrincipal,
    scopeLabWorld,
} from '#test/helpers/scope-lab.js';

type Row = Readonly<Record<string, unknown>>;

const lab = { schema: 'lab' } as const;

const bindings: PostgresBindings = {
    item: {
        ...lab,
        table: 'Item',
        columns: { id: 'item_id', level: 'lvl', ownerId: 'owner_id', parentId: 'parent_id' },
        facts: {
            labels: { ...lab, table: 'label', key: { id: 'item_id' }, element: 'label' },
            grant: {
                ...lab,
                table: 'access_grant',
                key: { id: 'item_id' },
                subject: 'subject_id',
                fields: { level: 'lvl' },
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
 * @returns each fact's table, and the rows an entry becomes
 */
const relationRows = (
    subject: unknown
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
                const own = value === null ? [] : subjects.map(id => [key.id, id, until, level]);
                return [[key.id, stranger, 4, 2], ...own];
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
 * Writes a world into the lab's tables: its rows, and each row fact's value as the rows of its relation.
 *
 * @param client - a client in a transaction
 * @param world - the world, with its row facts
 * @param rows - the world's items
 * @param subject - the principal's subject, or `null`
 */
const insertWorld = async (
    client: Client,
    world: MemoryWorld,
    rows: readonly Row[],
    subject: unknown
): Promise<void> => {
    const facts = world.resources?.item?.facts ?? {};
    const inserts: (readonly [string, unknown[]])[] = rows.map(row => [
        'Item',
        [row.id, row.kind, row.tags, row.level, row.flag, row.ownerId, row.parentId],
    ]);
    const relations = Object.entries(relationRows(subject));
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
                fc.asyncProperty(
                    scopeLabPolicy,
                    scopeLabWorld,
                    scopeLabPrincipal,
                    fc.constantFrom<[string, ...string[]]>(['base'], ['full'], ['full', 'base']),
                    fc.integer({ min: 0, max: 4 }),
                    fc.integer({ min: 1, max: 3 }),
                    async (document, { world, rows }, principal, views, now, limit) => {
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
                        const translator = createPostgresTranslator(policy, bindings);
                        await client.query('BEGIN');
                        try {
                            await insertWorld(client, world, rows, subjectOf(principal));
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
                            // Pages in each order read every row in scope once, each one the gate can check
                            for (const order of ['asc', 'desc'] as const) {
                                const paged: unknown[] = [];
                                let after: Row | null = null;
                                let isLast = false;
                                while (!isLast) {
                                    const query = translator.page(scope, {
                                        limit,
                                        after,
                                        order,
                                    });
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
                                expect(paged).to.deep.equal(
                                    order === 'asc' ? inScope : inScope.toReversed()
                                );
                            }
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
                    const query = translator.page(scope, { limit: 2, after, order });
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
    lamassu: '0.1',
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
                fc.asyncProperty(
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
                                const query = translator.page(scope, { limit, after, order });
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
