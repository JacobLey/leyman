import type { ViewDocument } from '#internal/lib/document.js';
import type { PostgresBindings, PostgresQuery } from '#internal/lib/postgres.js';
import type { Scope, ScopeFilter } from '#internal/lib/scope.js';
import { expect } from '@leyman/expect';
import * as entry from 'lamassu/postgres';
import { suite, test } from 'mocha-chain';
import { LamassuUsageError } from '#internal/lib/errors.js';
import { definePolicy } from '#internal/lib/policy.js';
import { createPostgresTranslator } from '#internal/lib/postgres.js';
import { scopeLabCode, scopeLabDocument } from '#test/helpers/scope-lab.js';

const emptyView: ViewDocument = { columns: ['id'], allow: [], deny: [], boundary: [] };
const policy = definePolicy(scopeLabDocument({ base: emptyView, full: emptyView }), {
    code: scopeLabCode,
});

const bindings: PostgresBindings = {
    item: {
        table: 'items',
        columns: { ownerId: 'owner_id' },
        facts: {
            labels: { table: 'labels', key: { id: 'item_id' }, element: 'label' },
            grant: {
                schema: 'acl',
                table: 'grants',
                key: { id: 'item_id' },
                subject: 'user_id',
                fields: { until: 'expires_at' },
            },
            byOwner: { table: 'owners', key: { ownerId: 'id' } },
        },
    },
};

/**
 * Checks that a query's `strings` are its `text` around the placeholders, numbered in order, and drops them.
 *
 * @param query - a translator's query
 * @param firstParameter - the first placeholder's number
 * @returns its text and values
 */
const sqlOf = (
    query: PostgresQuery,
    firstParameter = 1
): { readonly text: string; readonly values: readonly unknown[] } => {
    expect(query.strings).to.have.length(query.values.length + 1);
    expect(
        query.strings
            .map((part, index) =>
                index < query.values.length ? `${part}$${firstParameter + index}` : part
            )
            .join('')
    ).to.equal(query.text);
    return { text: query.text, values: query.values };
};

const scopeOf = (scope: Partial<Scope>): Scope => ({
    resource: 'item',
    views: ['base'],
    subject: 7,
    widened: [],
    exact: true,
    branches: [{ const: true }],
    filter: { const: true },
    ...scope,
});

suite('createPostgresTranslator', () => {
    test('Is exported from lamassu/postgres', () => {
        expect(Object.keys(entry)).to.deep.equal(['createPostgresTranslator']);
        expect(entry.createPostgresTranslator).to.equal(createPostgresTranslator);
    });

    test('Rejects bindings that do not fit the policy', () => {
        const item = (extra: object): unknown => ({ item: { table: 'items', ...extra } });
        const labels = (relation: object): unknown =>
            item({
                facts: {
                    labels: {
                        table: 'labels',
                        key: { id: 'item_id' },
                        element: 'label',
                        ...relation,
                    },
                },
            });
        const cases: readonly (readonly [unknown, string])[] = [
            [null, 'bindings must map resources to their tables'],
            [{ nope: { table: 'x' } }, "bindings.nope binds a resource the policy doesn't have"],
            [{ item: null }, 'bindings.item.table must be a table name'],
            [{ item: { table: '' } }, 'bindings.item.table must be a table name'],
            [{ item: { table: 'a\0b' } }, 'bindings.item.table must be a table name'],
            [item({ schema: 1 }), 'bindings.item.schema must be a schema name'],
            [item({ columns: ['id'] }), 'bindings.item.columns must map names to columns'],
            [
                item({ columns: { nope: 'x' } }),
                'bindings.item.columns names "nope", which it can\'t map',
            ],
            [item({ columns: { id: 1 } }), 'bindings.item.columns.id must be a column name'],
            ...[
                { column: 'seen', as: 'timestamp' },
                { column: '', as: 'timestamptz' },
                { column: 'seen', as: 'timestamptz', zone: 'UTC' },
            ].map(
                binding =>
                    [
                        item({ columns: { seenAt: binding } }),
                        "bindings.item.columns.seenAt must be a column name, or { column, as: 'timestamptz' }",
                    ] as const
            ),
            [
                item({ columns: { level: { column: 'lvl', as: 'timestamptz' } } }),
                "bindings.item.columns.level binds a column that isn't a timestamp, or is a key column, as timestamptz",
            ],
            [
                item({
                    facts: {
                        grant: {
                            table: 'g',
                            key: { id: 'id' },
                            subject: 's',
                            fields: { level: { column: 'lvl', as: 'timestamptz' } },
                        },
                    },
                }),
                "bindings.item.facts.grant.fields.level binds a column that isn't a timestamp, or is a key column, as timestamptz",
            ],
            [item({ facts: [] }), 'bindings.item.facts must map row facts to their relations'],
            [
                item({ facts: { nope: {} } }),
                "bindings.item.facts binds a fact the resource doesn't have",
            ],
            [
                item({ facts: { opaque: { table: 'o', key: { id: 'id' } } } }),
                'bindings.item.facts.opaque binds a fact that declares no relation',
            ],
            [labels({ table: undefined }), 'bindings.item.facts.labels.table must be a table name'],
            [
                labels({ key: undefined }),
                'bindings.item.facts.labels.key must map names to columns',
            ],
            [labels({ key: {} }), 'bindings.item.facts.labels.key must name a column for "id"'],
            [
                labels({ element: undefined }),
                'bindings.item.facts.labels.element must be a column name',
            ],
            [
                labels({ subject: 'user_id' }),
                "bindings.item.facts.labels.subject isn't read for this fact",
            ],
            [labels({ fields: {} }), "bindings.item.facts.labels.fields isn't read for this fact"],
            [
                item({ facts: { pinned: { table: 'p', key: { id: 'id' }, element: 'x' } } }),
                "bindings.item.facts.pinned.element isn't read for this fact",
            ],
            [
                item({ facts: { grant: { table: 'g', key: { id: 'id' } } } }),
                'bindings.item.facts.grant.subject must be a column name',
            ],
            [
                item({
                    facts: {
                        grant: {
                            table: 'g',
                            key: { id: 'id' },
                            subject: 's',
                            fields: { nope: 'x' },
                        },
                    },
                }),
                'bindings.item.facts.grant.fields names "nope", which it can\'t map',
            ],
        ];
        for (const [invalid, message] of cases) {
            expect(() => createPostgresTranslator(policy, invalid as PostgresBindings)).to.throw(
                LamassuUsageError,
                message
            );
        }
    });

    test('Rejects scopes it has no tables for, and options it cannot write', () => {
        const translator = createPostgresTranslator(policy, bindings);
        const scope = scopeOf({});
        const cases: readonly (readonly [() => unknown, string])[] = [
            [
                () => createPostgresTranslator(policy, {}).where(scope),
                'bindings has no table for "item"',
            ],
            [
                () => translator.count(scopeOf({ resource: 'nope' })),
                'The policy has no resource "nope"',
            ],
            [
                () =>
                    translator.where(
                        scopeOf({
                            branches: [{ related: { fact: 'pinned', where: { const: true } } }],
                        })
                    ),
                'bindings.item.facts has no relation for "pinned"',
            ],
            [() => translator.where(scope, { alias: 'T' }), 'alias must be a lowercase identifier'],
            [
                () => translator.where(scope, { alias: 'X t' }),
                'alias must be a lowercase identifier',
            ],
            [
                () => translator.where(scope, { alias: 't; --' }),
                'alias must be a lowercase identifier',
            ],
            [
                () => translator.where(scope, { firstParameter: 0 }),
                'firstParameter must be a positive integer',
            ],
            [
                () => translator.where(scope, { firstParameter: 1.5 }),
                'firstParameter must be a positive integer',
            ],
            [() => translator.page(scope, { limit: 0 }), 'limit must be a positive integer'],
            [() => translator.page(scope, { limit: 2.5 }), 'limit must be a positive integer'],
            [
                () => translator.page(scope, { limit: 1, after: { ownerId: 1 } }),
                'after.id must be integer, got missing',
            ],
            [
                () => translator.page(scope, { limit: 1, after: { id: '1' } }),
                'after.id must be integer, got string "1"',
            ],
            [
                () => translator.page(scope, { limit: 1, after: { id: 1.5 } }),
                'after.id must be integer, got 1.5, not a safe integer',
            ],
            [
                () => translator.page(scope, { limit: 1, after: { id: null } }),
                "after.id is null, but integer isn't nullable",
            ],
            [
                () => translator.page(scope, { limit: 1, after: [1] as never }),
                'after must hold the position: id',
            ],
            [
                () => translator.page(scope, { limit: 1, after: 'id' as never }),
                'after must hold the position: id',
            ],
        ];
        for (const [call, message] of cases) {
            expect(call).to.throw(LamassuUsageError, message);
        }
    });

    test('Reads only names the bindings and the policy hold, never Object.prototype members', () => {
        const prototypePolicy = definePolicy({
            lamassu: '0.3',
            subject: 'string',
            facts: [],
            resources: {
                toString: {
                    key: ['id'],
                    columns: { id: 'string', constructor: 'string' },
                    immutable: [],
                    facts: [
                        { name: 'valueOf', key: ['id'], type: 'boolean', relation: 'key' },
                        {
                            name: 'grant',
                            key: ['id'],
                            type: { fields: { toString: 'string?' }, nullable: true },
                            relation: 'key',
                        },
                    ],
                    code: [],
                    views: { main: { columns: ['id'], allow: [], deny: [], boundary: [] } },
                },
            },
        });
        const prototypeScope = scopeOf({
            resource: 'toString',
            views: ['main'],
            branches: [
                { eq: [{ column: 'constructor' }, { value: 'x' }] },
                {
                    related: {
                        fact: 'grant',
                        where: { eq: [{ field: 'toString' }, { value: 'y' }] },
                    },
                },
            ],
            filter: { related: { fact: 'valueOf', where: { const: true } } },
        });
        const relations = {
            valueOf: { table: 'v', key: { id: 'item_id' } },
            grant: { table: 'g', key: { id: 'item_id' } },
        };
        const translator = createPostgresTranslator(prototypePolicy, {
            toString: { table: 't', columns: { id: 'id' }, facts: relations },
        });
        const { text } = translator.where(prototypeScope);
        // A column or field the maps leave out keeps its own name
        expect(text).to.include('t."constructor" = $1');
        expect(text).to.include('t_1."toString" = $2');
        const cases: readonly (readonly [() => unknown, string])[] = [
            [
                () =>
                    createPostgresTranslator(prototypePolicy, {
                        toString: { table: 't' },
                    }).where(prototypeScope),
                'bindings.toString.facts has no relation for "grant"',
            ],
            [
                () =>
                    createPostgresTranslator(prototypePolicy, {
                        toString: { table: 't', facts: relations },
                        hasOwnProperty: { table: 'x' },
                    }),
                "bindings.hasOwnProperty binds a resource the policy doesn't have",
            ],
            [
                () => createPostgresTranslator(prototypePolicy, {}).where(prototypeScope),
                'bindings has no table for "toString"',
            ],
            [
                () => translator.count(scopeOf({ resource: 'constructor' })),
                'The policy has no resource "constructor"',
            ],
            [
                () =>
                    translator.where(
                        scopeOf({
                            resource: 'toString',
                            branches: [
                                {
                                    visible: {
                                        view: 'valueOf.main',
                                        via: ['id'],
                                        where: { const: true },
                                    },
                                },
                            ],
                        })
                    ),
                'The policy has no resource "valueOf"',
            ],
        ];
        for (const [call, message] of cases) {
            expect(call).to.throw(LamassuUsageError, message);
        }
    });

    test('Writes each filter as SQL, with placeholders from the first parameter, under the alias given', () => {
        const translator = createPostgresTranslator(policy, bindings);
        const scope = scopeOf({
            branches: [
                { related: { fact: 'labels', where: { eq: [{ element: true }, { value: 'x' }] } } },
                {
                    related: {
                        fact: 'grant',
                        where: {
                            or: [
                                { isNull: { field: 'until' } },
                                { gt: [{ field: 'until' }, { value: 1000 }] },
                                { le: [{ field: 'level' }, { column: 'level' }] },
                            ],
                        },
                    },
                },
                { and: [{ in: [{ column: 'kind' }, { value: ['a', 'b'] }] }, { const: true }] },
            ],
            filter: {
                and: [
                    { unrelated: { fact: 'byOwner', where: { const: true } } },
                    { not: { intersects: [{ column: 'tags' }, { value: ['z'] }] } },
                    { ne: [{ column: 'ownerId' }, { value: 3 }] },
                    { lt: [{ column: 'level' }, { value: 2 }] },
                    { ge: [{ column: 'level' }, { value: 0 }] },
                    { not: { isNull: { column: 'flag' } } },
                ],
            },
        });
        expect(sqlOf(translator.where(scope, { alias: 'x', firstParameter: 3 }), 3)).to.deep.equal({
            text:
                '((x."id" IN (SELECT x_1."item_id" FROM "labels" x_1 WHERE x_1."label" = $3)' +
                ' OR EXISTS (SELECT 1 FROM "acl"."grants" x_2 WHERE (x_2."item_id" = x."id" AND x_2."user_id" = $4' +
                ' AND (x_2."expires_at" IS NULL OR x_2."expires_at" > $5 OR x_2."level" <= x."level")))' +
                ' OR (x."kind" = ANY($6) AND TRUE))' +
                ' AND (NOT EXISTS (SELECT 1 FROM "owners" x_3 WHERE x_3."id" = x."owner_id")' +
                ' AND NOT (x."tags" && $7) AND x."owner_id" <> $8 AND x."level" < $9 AND x."level" >= $10' +
                ' AND NOT (x."flag" IS NULL)))',
            values: ['x', 7, 1000, ['a', 'b'], ['z'], 3, 2, 0],
        });
        expect(
            sqlOf(translator.where(scopeOf({ branches: [], filter: { const: false } })))
        ).to.deep.equal({
            text: '(FALSE AND FALSE)',
            values: [],
        });
        expect(sqlOf(translator.where(scopeOf({})))).to.deep.equal({ text: 'TRUE', values: [] });
    });

    test('Tests an uncorrelated subquery with IN, or with ANY for counts', () => {
        const translator = createPostgresTranslator(policy, bindings);
        const scope = scopeOf({
            branches: [
                {
                    related: {
                        fact: 'labels',
                        where: {
                            and: [
                                { ne: [{ element: true }, { value: 'x' }] },
                                { ne: [{ element: true }, { value: 'y' }] },
                            ],
                        },
                    },
                },
            ],
            filter: { visible: { view: 'item.full', via: ['parentId'], where: { const: true } } },
        });
        expect(sqlOf(translator.where(scope, { shape: 'any' }))).to.deep.equal({
            text:
                '(t."id" = ANY(ARRAY(SELECT t_1."item_id" FROM "labels" t_1 WHERE (t_1."label" <> $1 AND t_1."label" <> $2)))' +
                ' AND t."parentId" = ANY(ARRAY(SELECT t_2."id" FROM "items" t_2 WHERE TRUE)))',
            values: ['x', 'y'],
        });
        expect(sqlOf(translator.count(scope))).to.deep.equal({
            text:
                'SELECT count(*) AS "count" FROM "items" t WHERE' +
                ' (t."id" = ANY(ARRAY(SELECT t_1."item_id" FROM "labels" t_1 WHERE (t_1."label" <> $1 AND t_1."label" <> $2)))' +
                ' AND t."parentId" = ANY(ARRAY(SELECT t_2."id" FROM "items" t_2 WHERE TRUE)))',
            values: ['x', 'y'],
        });
    });

    test('Pages one query per branch, merged in key order', () => {
        const translator = createPostgresTranslator(policy, bindings);
        const columns =
            't."dueAt" AS "dueAt", t."flag" AS "flag", t."id" AS "id", t."kind" AS "kind", t."level" AS "level",' +
            ' t."owner_id" AS "ownerId", t."parentId" AS "parentId", t."seenAt" AS "seenAt", t."tags" AS "tags"';
        const branches = [
            { eq: [{ column: 'kind' }, { value: 'a' }] },
            { eq: [{ column: 'level' }, { value: 1 }] },
        ] as const;
        expect(
            sqlOf(translator.page(scopeOf({ branches: [branches[0]] }), { limit: 10 }))
        ).to.deep.equal({
            text: `SELECT ${columns} FROM "items" t WHERE t."kind" = $1 ORDER BY t."id" ASC LIMIT $2`,
            values: ['a', 10],
        });
        expect(
            sqlOf(
                translator.page(scopeOf({ branches, filter: { isNull: { column: 'flag' } } }), {
                    limit: 10,
                    after: { id: 4 },
                    order: [{ column: 'id', direction: 'desc' }],
                })
            )
        ).to.deep.equal({
            text:
                `SELECT * FROM ((SELECT ${columns} FROM "items" t WHERE ((t."kind" = $1 AND t."flag" IS NULL) AND t."id" < $2)` +
                ` ORDER BY t."id" DESC LIMIT $3) UNION (SELECT ${columns} FROM "items" t WHERE` +
                ' ((t."level" = $4 AND t."flag" IS NULL) AND t."id" < $5) ORDER BY t."id" DESC LIMIT $6)) AS t' +
                ' ORDER BY "id" DESC LIMIT $7',
            values: ['a', 4, 10, 1, 4, 10, 10],
        });
        expect(translator.page(scopeOf({ branches: [] }), { limit: 1 }).text).to.equal(
            `SELECT ${columns} FROM "items" t WHERE FALSE ORDER BY t."id" ASC LIMIT $1`
        );
        expect(
            translator.page(
                scopeOf({ branches: [{ related: { fact: 'labels', where: { const: true } } }] }),
                { limit: 1 }
            ).text
        ).to.equal(
            `SELECT ${columns} FROM "items" t WHERE t."id" IN (SELECT t_1."item_id" FROM "labels" t_1 WHERE TRUE)` +
                ' ORDER BY t."id" ASC LIMIT $1'
        );
    });

    test('Splits its SQL around the placeholders, for a builder that numbers its own, whatever the names hold', () => {
        // `$` is legal in a Postgres identifier, so `text` can't be re-split on `$n`
        const translator = createPostgresTranslator(policy, {
            item: { table: 'items$1', columns: { ownerId: 'owner$2', level: '$3' } },
        });
        const query = translator.where(
            scopeOf({
                branches: [{ eq: [{ column: 'ownerId' }, { value: 'ada' }] }],
                filter: { lt: [{ column: 'level' }, { value: 5 }] },
            }),
            { firstParameter: 2 }
        );
        expect(query).to.deep.equal({
            text: '(t."owner$2" = $2 AND t."$3" < $3)',
            values: ['ada', 5],
            strings: ['(t."owner$2" = ', ' AND t."$3" < ', ')'],
        });
        expect(Object.isFrozen(query) && Object.isFrozen(query.strings)).to.equal(true);
        expect(
            translator.count(scopeOf({ branches: [{ const: true }], filter: { const: true } }))
                .strings
        ).to.deep.equal(['SELECT count(*) AS "count" FROM "items$1" t WHERE TRUE']);
    });

    test('Correlates a relation only where its filter reads the row, matching it on the key', () => {
        // Quoted names, and a record's fields under their own names
        const translator = createPostgresTranslator(policy, {
            item: {
                table: 'my "items"',
                facts: {
                    labels: { table: 'labels', key: { id: 'item_id' }, element: 'label' },
                    grant: { table: 'grants', key: { id: 'item_id' }, subject: 'user_id' },
                },
            },
        });
        const where = (fact: string, filter: ScopeFilter): string =>
            translator.where(scopeOf({ branches: [{ related: { fact, where: filter } }] })).text;
        const element = { element: true } as const;
        const kind = { column: 'kind' } as const;
        expect(where('labels', { const: true })).to.equal(
            't."id" IN (SELECT t_1."item_id" FROM "labels" t_1 WHERE TRUE)'
        );
        expect(
            where('labels', { and: [{ eq: [element, kind] }, { ne: [element, { value: 'y' }] }] })
        ).to.equal(
            'EXISTS (SELECT 1 FROM "labels" t_1 WHERE (t_1."item_id" = t."id" AND (t_1."label" = t."kind" AND t_1."label" <> $1)))'
        );
        expect(where('labels', { not: { isNull: kind } })).to.equal(
            'EXISTS (SELECT 1 FROM "labels" t_1 WHERE (t_1."item_id" = t."id" AND NOT (t."kind" IS NULL)))'
        );
        expect(where('labels', { not: { in: [element, { value: ['a'] }] } })).to.equal(
            't."id" IN (SELECT t_1."item_id" FROM "labels" t_1 WHERE NOT (t_1."label" = ANY($1)))'
        );
        expect(where('grant', { isNull: { field: 'level' } })).to.equal(
            't."id" IN (SELECT t_1."item_id" FROM "grants" t_1 WHERE (t_1."user_id" = $1 AND t_1."level" IS NULL))'
        );
        expect(translator.count(scopeOf({})).text).to.equal(
            'SELECT count(*) AS "count" FROM "my ""items""" t WHERE TRUE'
        );
        const unbound = createPostgresTranslator(policy, { item: { table: 'items' } });
        expect(() =>
            unbound.where(
                scopeOf({ branches: [{ related: { fact: 'labels', where: { const: true } } }] })
            )
        ).to.throw(LamassuUsageError, 'bindings.item.facts has no relation for "labels"');
    });

    test('Compares a timestamptz column as the floor of its milliseconds, rewriting the other side', () => {
        const translator = createPostgresTranslator(policy, {
            item: {
                table: 'items',
                columns: { seenAt: { column: 'seen_at', as: 'timestamptz' }, dueAt: 'due_ms' },
                facts: {
                    grant: {
                        table: 'grants',
                        key: { id: 'item_id' },
                        subject: 'user_id',
                        fields: { until: { column: 'expires_at', as: 'timestamptz' } },
                    },
                },
            },
        });
        const seen = { column: 'seenAt' } as const;
        const due = { column: 'dueAt' } as const;
        const until = { field: 'until' } as const;
        const where = (filter: ScopeFilter) =>
            sqlOf(translator.where(scopeOf({ branches: [filter] })));
        const at = (parameter: string): string => `to_timestamp(${parameter} / 1000.0)`;
        // A value: its parameter is the bound, or the bound after it, computed before it is sent
        expect(where({ gt: [seen, { value: 5 }] })).to.deep.equal({
            text: `t."seen_at" >= ${at('$1')}`,
            values: [6],
        });
        expect(where({ ge: [seen, { value: 5 }] })).to.deep.equal({
            text: `t."seen_at" >= ${at('$1')}`,
            values: [5],
        });
        expect(where({ lt: [seen, { value: -5 }] })).to.deep.equal({
            text: `t."seen_at" < ${at('$1')}`,
            values: [-5],
        });
        // Flipped when the column is on the right: 5 >= floor(seen) is floor(seen) <= 5
        expect(where({ ge: [{ value: 5 }, seen] })).to.deep.equal({
            text: `t."seen_at" < ${at('$1')}`,
            values: [6],
        });
        expect(where({ eq: [seen, { value: 5 }] })).to.deep.equal({
            text: `(t."seen_at" >= ${at('$1')} AND t."seen_at" < ${at('$2')})`,
            values: [5, 6],
        });
        expect(where({ ne: [{ value: 5 }, seen] })).to.deep.equal({
            text: `(t."seen_at" < ${at('$1')} OR t."seen_at" >= ${at('$2')})`,
            values: [5, 6],
        });
        // A column of milliseconds
        expect(where({ le: [seen, due] }).text).to.equal(`t."seen_at" < ${at('(t."due_ms" + 1)')}`);
        expect(where({ gt: [due, seen] }).text).to.equal(`t."seen_at" < ${at('t."due_ms"')}`);
        // Another timestamptz column, read as its floor
        expect(where({ related: { fact: 'grant', where: { le: [until, seen] } } }).text).to.equal(
            'EXISTS (SELECT 1 FROM "grants" t_1 WHERE (t_1."item_id" = t."id" AND t_1."user_id" = $1' +
                " AND t_1.\"expires_at\" < (date_trunc('milliseconds', t.\"seen_at\", 'UTC') + INTERVAL '1 millisecond')))"
        );
        expect(where({ related: { fact: 'grant', where: { ge: [until, seen] } } }).text).to.equal(
            'EXISTS (SELECT 1 FROM "grants" t_1 WHERE (t_1."item_id" = t."id" AND t_1."user_id" = $1' +
                ' AND t_1."expires_at" >= date_trunc(\'milliseconds\', t."seen_at", \'UTC\')))'
        );
        // Null is null as it is: no rewrite
        expect(where({ isNull: seen }).text).to.equal('t."seen_at" IS NULL');
        expect(where({ lt: [due, { value: 3 }] }).text).to.equal('t."due_ms" < $1');
    });

    test('Matches a timestamptz column with a key of milliseconds as its floor', () => {
        const timed = definePolicy({
            lamassu: '0.3',
            subject: 'integer',
            facts: [],
            resources: {
                day: {
                    key: ['at'],
                    columns: { at: 'timestamp' },
                    immutable: [],
                    facts: [],
                    code: [],
                    views: {
                        open: {
                            columns: ['at'],
                            allow: [{ name: 'any', condition: { const: true } }],
                            deny: [],
                            boundary: [],
                        },
                    },
                },
                event: {
                    key: ['id'],
                    columns: { id: 'integer', at: 'timestamp?' },
                    immutable: [],
                    facts: [{ name: 'holiday', key: ['at'], type: 'boolean', relation: 'key' }],
                    code: [],
                    views: {
                        open: {
                            columns: ['id'],
                            allow: [
                                {
                                    name: 'onAnOpenDay',
                                    condition: { visible: { view: 'day.open', via: ['at'] } },
                                },
                                {
                                    name: 'onAHoliday',
                                    condition: { eq: [{ fact: 'holiday' }, { literal: true }] },
                                },
                            ],
                            deny: [],
                            boundary: [],
                        },
                    },
                },
            },
        });
        const translator = createPostgresTranslator(timed, {
            day: { table: 'days', columns: { at: 'at_ms' } },
            event: {
                table: 'events',
                columns: { at: { column: 'at', as: 'timestamptz' } },
                facts: { holiday: { table: 'holidays', key: { at: 'at_ms' } } },
            },
        });
        const floor = 'floor(extract(epoch FROM t."at") * 1000)';
        expect(
            translator.where(
                scopeOf({
                    resource: 'event',
                    views: ['open'],
                    branches: [
                        { visible: { view: 'day.open', via: ['at'], where: { const: true } } },
                    ],
                })
            ).text
        ).to.equal(`${floor} IN (SELECT t_1."at_ms" FROM "days" t_1 WHERE TRUE)`);
        expect(
            translator.where(
                scopeOf({
                    resource: 'event',
                    views: ['open'],
                    branches: [{ related: { fact: 'holiday', where: { const: true } } }],
                })
            ).text
        ).to.equal(`${floor} IN (SELECT t_1."at_ms" FROM "holidays" t_1 WHERE TRUE)`);
        expect(() =>
            createPostgresTranslator(timed, {
                day: { table: 'days', columns: { at: { column: 'at', as: 'timestamptz' } } },
            })
        ).to.throw(
            LamassuUsageError,
            "bindings.day.columns.at binds a column that isn't a timestamp, or is a key column, as timestamptz"
        );
    });

    test('Pages in an order, after a position, with nulls placed as asked', () => {
        const ordered = definePolicy(
            scopeLabDocument({
                base: emptyView,
                full: { ...emptyView, columns: ['id', 'level', 'seenAt', 'kind'] },
            }),
            { code: scopeLabCode }
        );
        const translator = createPostgresTranslator(ordered, {
            item: {
                ...bindings.item!,
                columns: { ownerId: 'owner_id', seenAt: { column: 'seen_at', as: 'timestamptz' } },
            },
        });
        const columns =
            't."dueAt" AS "dueAt", t."flag" AS "flag", t."id" AS "id", t."kind" AS "kind", t."level" AS "level",' +
            ' t."owner_id" AS "ownerId", t."parentId" AS "parentId", t."seen_at" AS "seenAt", t."tags" AS "tags"';
        const order = [
            { column: 'level', direction: 'desc', nulls: 'last' },
            { column: 'seenAt', direction: 'asc', nulls: 'first' },
        ] as const;
        const seen = `date_trunc('milliseconds', t."seen_at", 'UTC')`;
        const orderBy = `ORDER BY t."level" DESC NULLS LAST, ${seen} ASC NULLS FIRST, t."id" ASC`;
        const full = scopeOf({ views: ['full'] });
        expect(sqlOf(translator.page(full, { limit: 5, order }))).to.deep.equal({
            text: `SELECT ${columns} FROM "items" t WHERE TRUE ${orderBy} LIMIT $1`,
            values: [5],
        });
        // After a null: nulls first, so any time is after it; then a value, which nulls last come after
        expect(
            sqlOf(
                translator.page(full, {
                    order,
                    limit: 5,
                    after: { id: 3, level: 2, seenAt: null, kind: 'ignored' },
                })
            )
        ).to.deep.equal({
            text:
                `SELECT ${columns} FROM "items" t WHERE ((t."level" < $1 OR t."level" IS NULL) OR (t."level" = $2 AND` +
                ` (${seen} IS NOT NULL OR (${seen} IS NULL AND t."id" > $3)))) ${orderBy} LIMIT $4`,
            values: [2, 2, 3, 5],
        });
        // After a time, read as its millisecond; a null level with nulls last has nothing after it but more nulls
        expect(
            sqlOf(
                translator.page(full, {
                    limit: 5,
                    order: [
                        { column: 'level', direction: 'asc', nulls: 'last' },
                        { column: 'seenAt', direction: 'desc', nulls: 'last' },
                    ],
                    after: { id: 3, level: null, seenAt: new Date(7) },
                })
            )
        ).to.deep.equal({
            text:
                `SELECT ${columns} FROM "items" t WHERE (t."level" IS NULL AND ((${seen} < to_timestamp($1 / 1000.0)` +
                ` OR ${seen} IS NULL) OR (${seen} = to_timestamp($2 / 1000.0) AND t."id" > $3)))` +
                ` ORDER BY t."level" ASC NULLS LAST, ${seen} DESC NULLS LAST, t."id" ASC LIMIT $4`,
            values: [7, 7, 3, 5],
        });
        // One way, but nullable: column by column, as a row comparison has no place for nulls
        expect(
            translator.page(full, {
                limit: 5,
                order: [{ column: 'level', direction: 'asc', nulls: 'first' }],
                after: { id: 3, level: 2 },
            }).text
        ).to.equal(
            `SELECT ${columns} FROM "items" t WHERE (t."level" > $1 OR (t."level" = $2 AND t."id" > $3))` +
                ' ORDER BY t."level" ASC NULLS FIRST, t."id" ASC LIMIT $4'
        );
        // A key column ordered is in the position once
        expect(() =>
            translator.page(full, {
                limit: 5,
                order: [{ column: 'id', direction: 'desc' }],
                after: 3 as never,
            })
        ).to.throw(LamassuUsageError, /^after must hold the position: id$/v);
        // Each branch is ordered and limited, and the union again by the columns as selected
        expect(
            translator.page(
                scopeOf({
                    views: ['full'],
                    branches: [
                        { eq: [{ column: 'kind' }, { value: 'a' }] },
                        { eq: [{ column: 'level' }, { value: 1 }] },
                    ],
                }),
                { limit: 5, order }
            ).text
        ).to.equal(
            `SELECT * FROM ((SELECT ${columns} FROM "items" t WHERE t."kind" = $1 ${orderBy} LIMIT $2) UNION` +
                ` (SELECT ${columns} FROM "items" t WHERE t."level" = $3 ${orderBy} LIMIT $4)) AS t ORDER BY` +
                ` "level" DESC NULLS LAST, date_trunc('milliseconds', "seenAt", 'UTC') ASC NULLS FIRST, "id" ASC LIMIT $5`
        );
        expect(() =>
            translator.page(full, { order, limit: 5, after: { id: 3, level: 2 } })
        ).to.throw(LamassuUsageError, 'after.seenAt must be timestamp?, got missing');
        // Ordered as the gate orders: only by what the scope's views show
        expect(() =>
            translator.page(scopeOf({}), {
                limit: 5,
                order: [{ column: 'kind', direction: 'asc' }],
            })
        ).to.throw(
            LamassuUsageError,
            'order[0].column must be a key column or a column of a required view'
        );
    });

    test('Pages after every column of a composite key, checked and read as rules read it', () => {
        const composite = definePolicy({
            lamassu: '0.3',
            subject: 'integer',
            facts: [],
            resources: {
                part: {
                    key: ['ws', 'id'],
                    columns: { ws: 'integer', id: 'timestamp', at: 'timestamp' },
                    immutable: [],
                    facts: [],
                    code: [],
                    views: {
                        read: { columns: ['ws', 'id', 'at'], allow: [], deny: [], boundary: [] },
                    },
                },
            },
        });
        const translator = createPostgresTranslator(composite, {
            part: { table: 'parts', columns: { at: { column: 'at', as: 'timestamptz' } } },
        });
        const scope = scopeOf({ resource: 'part', views: ['read'] });
        expect(() => translator.page(scope, { limit: 1, after: { id: 1 } })).to.throw(
            LamassuUsageError,
            'after.ws must be integer, got missing'
        );
        expect(() => translator.page(scope, { limit: 1, after: 2 as never })).to.throw(
            LamassuUsageError,
            'after must hold the position: ws, id'
        );
        expect(() => translator.page(scope, { limit: 1, after: { ws: 1, id: 'x' } })).to.throw(
            LamassuUsageError,
            'after.id must be timestamp, got string "x"'
        );
        expect(() =>
            translator.page(scope, { limit: 1, after: { ws: 1, id: new Date(Number.NaN) } })
        ).to.throw(LamassuUsageError, 'after.id must be timestamp, got an invalid Date');
        const columns = 't."at" AS "at", t."id" AS "id", t."ws" AS "ws"';
        expect(sqlOf(translator.page(scope, { limit: 1, after: { ws: 1, id: 2 } }))).to.deep.equal({
            text:
                `SELECT ${columns} FROM "parts" t WHERE (t."ws", t."id") > ($1, $2)` +
                ' ORDER BY t."ws" ASC, t."id" ASC LIMIT $3',
            values: [1, 2, 1],
        });
        // One way, and never null: a row comparison, the time read as its millisecond
        const at = `date_trunc('milliseconds', t."at", 'UTC')`;
        expect(
            sqlOf(
                translator.page(scope, {
                    limit: 1,
                    order: [{ column: 'at', direction: 'asc' }],
                    after: { ws: 1, id: 2, at: 5 },
                })
            )
        ).to.deep.equal({
            text:
                `SELECT ${columns} FROM "parts" t WHERE (${at}, t."ws", t."id") > (to_timestamp($1 / 1000.0), $2, $3)` +
                ` ORDER BY ${at} ASC, t."ws" ASC, t."id" ASC LIMIT $4`,
            values: [5, 1, 2, 1],
        });
        // Every column one way: the whole key descending is a row comparison too
        expect(
            translator.page(scope, {
                limit: 1,
                order: [
                    { column: 'ws', direction: 'desc' },
                    { column: 'id', direction: 'desc' },
                ],
                after: { ws: 1, id: 2 },
            }).text
        ).to.equal(
            `SELECT ${columns} FROM "parts" t WHERE (t."ws", t."id") < ($1, $2) ORDER BY t."ws" DESC, t."id" DESC LIMIT $3`
        );
        // Mixed: column by column
        expect(
            translator.page(scope, {
                limit: 1,
                order: [{ column: 'at', direction: 'desc' }],
                after: { ws: 1, id: 2, at: 5 },
            }).text
        ).to.equal(
            `SELECT ${columns} FROM "parts" t WHERE (${at} < to_timestamp($1 / 1000.0) OR (${at} = to_timestamp($2 / 1000.0)` +
                ' AND (t."ws" > $3 OR (t."ws" = $4 AND t."id" > $5))))' +
                ` ORDER BY ${at} DESC, t."ws" ASC, t."id" ASC LIMIT $6`
        );
        // A row serves as the key, and the encodings a driver returns are passed as the values rules read
        expect(
            translator.page(scope, {
                limit: 1,
                after: { ws: 1n, id: new Date(2), other: 'ignored' },
            }).values
        ).to.deep.equal([1, 2, 1]);
    });
});
