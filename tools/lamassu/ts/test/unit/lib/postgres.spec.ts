import type { ViewDocument } from '#internal/lib/document.js';
import type { PostgresBindings } from '#internal/lib/postgres.js';
import type { Scope } from '#internal/lib/scope.js';
import { expect } from '@leyman/expect';
import * as entry from 'lamassu/postgres';
import { suite, test } from 'mocha-chain';
import { LamassuUsageError } from '#internal/lib/errors.js';
import { definePolicy } from '#internal/lib/policy.js';
import { createPostgresTranslator } from '#internal/lib/postgres.js';
import { scopeLabCode, scopeLabDocument } from '#test/helpers/scope-lab.js';

const emptyView: ViewDocument = { columns: ['id'], allow: [], deny: [], near: [] };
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
            [
                labels({ fields: { level: 'lvl' } }),
                'bindings.item.facts.labels.fields names "level", which it can\'t map',
            ],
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
                'after must hold the key: id',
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
        expect(translator.where(scope, { alias: 'x', firstParameter: 3 })).to.deep.equal({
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
        expect(translator.where(scopeOf({ branches: [], filter: { const: false } }))).to.deep.equal(
            {
                text: '(FALSE AND FALSE)',
                values: [],
            }
        );
        expect(translator.where(scopeOf({}))).to.deep.equal({ text: 'TRUE', values: [] });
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
        expect(translator.where(scope, { shape: 'any' })).to.deep.equal({
            text:
                '(t."id" = ANY(ARRAY(SELECT t_1."item_id" FROM "labels" t_1 WHERE (t_1."label" <> $1 AND t_1."label" <> $2)))' +
                ' AND t."parentId" = ANY(ARRAY(SELECT t_2."id" FROM "items" t_2 WHERE TRUE)))',
            values: ['x', 'y'],
        });
        expect(translator.count(scope)).to.deep.equal({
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
            't."flag" AS "flag", t."id" AS "id", t."kind" AS "kind", t."level" AS "level",' +
            ' t."owner_id" AS "ownerId", t."parentId" AS "parentId", t."tags" AS "tags"';
        const branches = [
            { eq: [{ column: 'kind' }, { value: 'a' }] },
            { eq: [{ column: 'level' }, { value: 1 }] },
        ] as const;
        expect(translator.page(scopeOf({ branches: [branches[0]] }), { limit: 10 })).to.deep.equal({
            text: `SELECT ${columns} FROM "items" t WHERE t."kind" = $1 ORDER BY t."id" ASC LIMIT $2`,
            values: ['a', 10],
        });
        expect(
            translator.page(scopeOf({ branches, filter: { isNull: { column: 'flag' } } }), {
                limit: 10,
                after: { id: 4 },
                order: 'desc',
            })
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
    });
});
