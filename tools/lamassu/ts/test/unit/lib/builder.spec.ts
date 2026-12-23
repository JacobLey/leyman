import type { CodeImplementation } from '#internal/lib/analyze.js';
import type { RelationalType, Rule, TypesOfPolicy } from '#internal/lib/builder.js';
import type { Sources } from '#internal/lib/policy.js';
import type { Scope } from '#internal/lib/scope.js';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { buildPolicy, defineSchema } from '#internal/lib/builder.js';
import {
    LamassuLoaderError,
    LamassuPolicyError,
    LamassuRowError,
    LamassuUsageError,
} from '#internal/lib/errors.js';
import { createGate, definePolicy, describePolicy } from '#internal/lib/policy.js';

const schema = defineSchema({
    subject: 'string',
    facts: {
        memberWorkspaces: 'set<string>',
        suspended: 'boolean',
        tier: 'integer?',
    },
    resources: {
        folder: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string' },
            immutable: ['workspaceId'],
            views: { envelope: ['id', 'workspaceId'] },
        },
        document: {
            key: ['id'],
            columns: {
                id: 'string',
                folderId: 'string?',
                workspaceId: 'string',
                title: 'string',
                body: 'string',
                createdBy: 'string',
                createdAt: 'timestamp',
                archivedAt: 'timestamp?',
                tags: 'set<string>',
            },
            immutable: ['workspaceId', 'createdBy', 'createdAt', 'folderId'],
            facts: {
                share: {
                    key: 'id',
                    type: {
                        fields: { views: 'set<string>', expiresAt: 'timestamp?' },
                        nullable: true,
                    },
                },
                legalHold: { key: 'id', type: 'boolean' },
            },
            views: { envelope: ['id', 'title', 'folderId'], body: ['id', 'body'] },
        },
    },
});

const isTitled = (
    row: { readonly title: string },
    facts: { readonly legalHold: boolean }
): boolean => row.title !== '' && !facts.legalHold;

const built = buildPolicy(schema, {
    folder: $ => ({
        views: {
            envelope: {
                allow: [$.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')))],
                deny: [$.rule('suspended', $.is($.fact('suspended')), { reason: 'suspended' })],
            },
        },
    }),
    document: $ => ({
        views: {
            envelope: {
                allow: [
                    $.rule('author', $.eq($.col('createdBy'), $.subject())),
                    $.rule('inFolder', $.visible('folder.envelope', ['folderId'])),
                    $.rule(
                        'shared',
                        $.and(
                            $.in('envelope', $.field('share', 'views')),
                            $.or(
                                $.isNull($.field('share', 'expiresAt')),
                                $.gt($.field('share', 'expiresAt'), $.now())
                            )
                        ),
                        { reason: 'not-shared' }
                    ),
                ],
                deny: [$.rule('suspended', $.is($.fact('suspended')))],
                boundary: [
                    $.rule('author', $.eq($.col('createdBy'), $.subject())),
                    $.rule('old', $.lt($.col('createdAt'), 1000)),
                    $.rule('tagged', $.intersects($.col('tags'), ['a'])),
                    $.rule('tiered', $.ge($.fact('tier'), 2)),
                    $.rule('notTagged', $.ne($.col('title'), 'x')),
                    $.rule('recent', $.le(5, $.col('createdAt'))),
                ],
            },
            body: {
                allow: [
                    $.rule('envelope', $.visible('document.envelope', ['id'])),
                    $.rule(
                        'titled',
                        $.unsafeCode(
                            'titled',
                            { columns: ['title'], facts: ['legalHold'] },
                            isTitled
                        )
                    ),
                ],
                deny: [
                    $.rule('legalHold', $.is($.fact('legalHold')), { reason: 'legal-hold' }),
                    $.rule('archived', $.not($.isNull($.col('archivedAt')))),
                ],
                boundary: [
                    $.rule('author', $.eq($.col('createdBy'), $.subject())),
                    $.rule('never', $.constant(false)),
                ],
            },
        },
    }),
});

suite('buildPolicy', () => {
    test('Writes the policy document', () => {
        expect(built.document.facts).to.deep.equal([
            { name: 'memberWorkspaces', type: 'set<string>' },
            { name: 'suspended', type: 'boolean' },
            { name: 'tier', type: 'integer?' },
        ]);
        expect(built.document.resources.folder).to.deep.equal({
            key: ['id'],
            columns: { id: 'string', workspaceId: 'string' },
            immutable: ['workspaceId'],
            facts: [],
            code: [],
            views: {
                envelope: {
                    columns: ['id', 'workspaceId'],
                    allow: [
                        {
                            name: 'member',
                            condition: {
                                in: [{ column: 'workspaceId' }, { fact: 'memberWorkspaces' }],
                            },
                        },
                    ],
                    deny: [
                        {
                            name: 'suspended',
                            condition: { eq: [{ fact: 'suspended' }, { literal: true }] },
                            reason: 'suspended',
                        },
                    ],
                    boundary: [],
                },
            },
        });
        expect(built.document.resources.document?.code).to.deep.equal([
            { name: 'titled', columns: ['title'], facts: ['legalHold'] },
        ]);
        expect(
            built.document.resources.document?.views.envelope?.allow[2]?.condition
        ).to.deep.equal({
            and: [
                { in: [{ literal: 'envelope' }, { fact: 'share', field: 'views' }] },
                {
                    or: [
                        { isNull: { fact: 'share', field: 'expiresAt' } },
                        { gt: [{ fact: 'share', field: 'expiresAt' }, { context: 'now' }] },
                    ],
                },
            ],
        });
        expect(built.document.resources.document?.views.body?.boundary).to.deep.equal([
            {
                name: 'author',
                condition: { eq: [{ column: 'createdBy' }, { context: 'subject' }] },
            },
            { name: 'never', condition: { const: false } },
        ]);
    });

    test('Defines the same policy as its serialized document', () => {
        // eslint-disable-next-line unicorn/prefer-structured-clone -- the JSON round trip is the point: the serialized document must behave the same
        const imported = definePolicy(JSON.parse(JSON.stringify(built.document)), {
            // An imported document's code rules are typed loosely: rows and facts arrive as unknown values
            code: { document: { titled: isTitled as unknown as CodeImplementation } },
        });
        expect(describePolicy(imported)).to.deep.equal(describePolicy(built));
        expect(Object.isFrozen(built.document.resources.document?.views.body?.boundary)).to.equal(
            true
        );
    });

    test('Defaults a schema without viewer facts, and a resource without immutable columns or facts', () => {
        const minimal = buildPolicy(
            defineSchema({
                subject: 'string',
                resources: {
                    note: { key: 'id', columns: { id: 'string' }, views: { all: ['id'] } },
                },
            }),
            { note: () => ({ views: { all: {} } }) }
        );
        expect(minimal.document.facts).to.deep.equal([]);
        expect(minimal.document.resources.note?.immutable).to.deep.equal([]);
        expect(minimal.document.resources.note?.facts).to.deep.equal([]);
    });

    test('Leaves views without rules empty, and resources without rules too', () => {
        const empty = buildPolicy(schema, {
            folder: () => ({ views: { envelope: {} } }),
        } as never);
        expect(empty.document.resources.document?.views.body).to.deep.equal({
            columns: ['id', 'body'],
            allow: [],
            deny: [],
            boundary: [],
        });
        expect(empty.document.resources.folder?.views.envelope).to.deep.equal({
            columns: ['id', 'workspaceId'],
            allow: [],
            deny: [],
            boundary: [],
        });
    });

    test('Leaves a resource or view named like an Object.prototype member without rules when none are given', () => {
        const prototypeSchema = defineSchema({
            subject: 'string',
            resources: {
                toString: { key: 'id', columns: { id: 'string' }, views: { constructor: ['id'] } },
                valueOf: {
                    key: 'id',
                    columns: { id: 'string' },
                    views: { hasOwnProperty: ['id'] },
                },
            },
        });
        const prototypePolicy = buildPolicy(prototypeSchema, {
            valueOf: () => ({ views: {} }),
        } as never);
        // Through Maps: the policy's own types name these members of Object.prototype too
        const resources = new Map(Object.entries(prototypePolicy.document.resources));
        const viewsOf = (resource: string): ReadonlyMap<string, unknown> =>
            new Map(Object.entries(resources.get(resource)!.views));
        const empty = { columns: ['id'], allow: [], deny: [], boundary: [] };
        expect(viewsOf('toString')).to.deep.equal(new Map([['constructor', empty]]));
        expect(viewsOf('valueOf')).to.deep.equal(new Map([['hasOwnProperty', empty]]));
    });

    test('Writes the relation a row fact is read from', () => {
        const related = buildPolicy(
            defineSchema({
                subject: 'integer',
                resources: {
                    note: {
                        key: 'id',
                        columns: { id: 'integer', orgId: 'integer' },
                        facts: {
                            ancestors: { key: 'orgId', type: 'set<integer>', relation: 'key' },
                            grant: {
                                key: 'id',
                                type: { fields: { level: 'integer' }, nullable: true },
                                relation: 'keyAndSubject',
                            },
                            held: { key: 'id', type: 'boolean', relation: 'key' },
                            score: { key: 'id', type: 'integer' },
                        },
                        views: { all: ['id'] },
                    },
                },
            }),
            { note: () => ({ views: { all: {} } }) }
        );
        expect(related.document.resources.note?.facts.map(fact => fact.relation)).to.deep.equal([
            'key',
            'keyAndSubject',
            'key',
            undefined,
        ]);
    });

    test('Refuses a relation on a fact type that has none, at compile time', () => {
        const facts = (type: unknown) =>
            defineSchema({
                subject: 'integer',
                resources: {
                    note: {
                        key: 'id',
                        columns: { id: 'integer' },
                        facts: { score: { key: 'id', type: type as 'integer', relation: 'key' } },
                        views: { all: ['id'] },
                    },
                },
            } as never);
        expect(() => buildPolicy(facts('integer'), {} as never)).to.throw(
            LamassuPolicyError,
            '/resources/note/facts/0/relation'
        );
        defineSchema({
            subject: 'integer',
            resources: {
                note: {
                    key: 'id',
                    columns: { id: 'integer' },
                    facts: {
                        // @ts-expect-error -- an integer is read from no relation
                        score: { key: 'id', type: 'integer', relation: 'key' },
                        // @ts-expect-error -- a nullable set has no absent value a relation could give
                        tags: { key: 'id', type: 'set<string>?', relation: 'key' },
                        held: { key: 'id', type: 'boolean', relation: 'keyAndSubject' },
                    },
                    views: { all: ['id'] },
                },
            },
        });
        // A record that is never null needs a row for every key; one that may be null does not
        expectTypeOf<
            RelationalType<{ readonly fields: object; readonly nullable: false }>
        >().toEqualTypeOf<false>();
        expectTypeOf<
            RelationalType<{ readonly fields: object; readonly nullable: true }>
        >().toEqualTypeOf<true>();
        expectTypeOf<RelationalType<'set<integer>'>>().toEqualTypeOf<true>();
    });

    test('Refuses two code rules of one name', () => {
        expect(() =>
            buildPolicy(schema, {
                folder: () => ({ views: { envelope: {} } }),
                document: $ => ({
                    views: {
                        envelope: {},
                        body: {
                            allow: [
                                $.rule(
                                    'a',
                                    $.unsafeCode('same', { columns: [], facts: [] }, () => true)
                                ),
                                $.rule(
                                    'b',
                                    $.unsafeCode('same', { columns: [], facts: [] }, () => false)
                                ),
                            ],
                        },
                    },
                }),
            })
        )
            .to.throw(
                LamassuPolicyError,
                '/resources/document/code: two code rules are named "same"'
            )
            .with.property('kind', 'meaning');
    });

    test('Refuses two code rules of one name and function that declare different columns or facts', () => {
        const isHeld = (): boolean => true;
        const using =
            (columns: readonly 'id'[], facts: readonly 'share'[]): (() => unknown) =>
            () =>
                buildPolicy(schema, {
                    folder: () => ({ views: { envelope: {} } }),
                    document: $ => ({
                        views: {
                            envelope: {
                                allow: [
                                    $.rule(
                                        'a',
                                        $.unsafeCode('same', { columns: [], facts: [] }, isHeld)
                                    ),
                                ],
                            },
                            body: {
                                allow: [
                                    $.rule('b', $.unsafeCode('same', { columns, facts }, isHeld)),
                                ],
                            },
                        },
                    }),
                });
        expect(using([], [])).not.to.throw();
        for (const build of [using(['id'], []), using([], ['share'])]) {
            expect(build).to.throw(
                LamassuPolicyError,
                '/resources/document/code: two code rules are named "same"'
            );
        }
    });

    test('Declares code rules written inside and, or and not', () => {
        const nested = buildPolicy(schema, {
            folder: () => ({ views: { envelope: {} } }),
            document: $ => ({
                views: {
                    envelope: {},
                    body: {
                        allow: [
                            $.rule(
                                'nested',
                                $.or(
                                    $.and(
                                        $.constant(true),
                                        $.unsafeCode(
                                            'titled',
                                            { columns: ['title'], facts: [] },
                                            row => row.title !== ''
                                        )
                                    ),
                                    $.not(
                                        $.unsafeCode(
                                            'never',
                                            { columns: [], facts: [] },
                                            () => true
                                        )
                                    )
                                )
                            ),
                        ],
                    },
                },
            }),
        });
        expect(nested.document.resources.document!.code).to.deep.equal([
            { name: 'titled', columns: ['title'], facts: [] },
            { name: 'never', columns: [], facts: [] },
        ]);
    });

    test('Refuses a value of no policy type from untyped code as the shape error it writes', () => {
        expect(() =>
            buildPolicy(schema, {
                folder: () => ({ views: { envelope: {} } }),
                document: $ => ({
                    views: {
                        envelope: {
                            // @ts-expect-error -- a literal is never null: isNull tests for null
                            allow: [$.rule('untitled', $.eq($.col('title'), null))],
                        },
                    },
                }),
            })
        )
            .to.throw(
                LamassuPolicyError,
                '/resources/document/views/envelope/allow/0/condition/eq/1/literal: must be'
            )
            .with.property('kind', 'shape');
    });

    suite('Types', () => {
        type Built = TypesOfPolicy<typeof built>;

        test('Requires a source for every fact a deny rule reads, and no other', () => {
            const policy = built;
            type S = Sources<Built>;
            expectTypeOf<S['facts']>().toEqualTypeOf<
                {
                    readonly suspended: (context: {
                        readonly subject: string | null;
                        readonly now: number;
                    }) => boolean | Promise<boolean>;
                } & {
                    readonly memberWorkspaces?: (context: {
                        readonly subject: string | null;
                        readonly now: number;
                    }) => Promise<readonly string[]> | readonly string[];
                    readonly tier?: (context: {
                        readonly subject: string | null;
                        readonly now: number;
                    }) => bigint | number | Promise<bigint | number | null> | null;
                }
            >();
            const audit = (): void => {};
            expect(() =>
                createGate(policy, {
                    audit,
                    principal: { kind: 'user', id: 'ada' },
                    now: 0,
                    sources: {
                        facts: { suspended: () => false },
                        // @ts-expect-error -- legalHold is read by a deny rule, so its loader is required
                        resources: { document: { facts: {} } },
                    },
                })
            ).to.throw(LamassuUsageError);
            expect(() =>
                createGate(policy, {
                    audit,
                    principal: { kind: 'user', id: 'ada' },
                    now: 0,
                    sources: {
                        // @ts-expect-error -- suspended is read by a deny rule, so its loader is required
                        facts: {},
                        resources: { document: { facts: { legalHold: () => [] } } },
                    },
                })
            ).to.throw(LamassuUsageError);
            createGate(policy, {
                audit,
                principal: { kind: 'user', id: 'ada' },
                now: 0,
                sources: {
                    facts: { suspended: () => false },
                    resources: {
                        document: {
                            facts: { legalHold: keys => keys.map(key => ({ key, value: false })) },
                        },
                    },
                },
            });
            expect(policy).to.be.an('object');
        });

        test('Requires the loader of a resource a deny rule delegates to', () => {
            const delegating = buildPolicy(schema, {
                folder: () => ({ views: { envelope: {} } }),
                document: $ => ({
                    views: {
                        envelope: {
                            deny: [
                                $.rule(
                                    'hiddenFolder',
                                    $.not($.visible('folder.envelope', ['folderId']))
                                ),
                            ],
                        },
                        // A self-delegation needs no loader
                        body: {
                            deny: [
                                $.rule('noEnvelope', $.not($.visible('document.envelope', ['id']))),
                            ],
                        },
                    },
                }),
            });
            const audit = (): void => {};
            expect(() =>
                createGate(delegating, {
                    audit,
                    principal: { kind: 'user', id: 'ada' },
                    now: 0,
                    // @ts-expect-error -- folder.load is required
                    sources: { facts: {}, resources: {} },
                })
            ).to.throw(LamassuUsageError);
            expect(() =>
                createGate(delegating, {
                    audit,
                    principal: { kind: 'user', id: 'ada' },
                    now: 0,
                    sources: {
                        facts: {},
                        resources: { folder: { load: keys => keys.map(() => null) } },
                    },
                })
            ).not.to.throw();
        });

        test('Keeps each resource its own facts and views', () => {
            type Resources = Built['resources'];
            expectTypeOf<keyof Resources['folder']['views']>().toEqualTypeOf<'envelope'>();
            expectTypeOf<keyof Resources['document']['views']>().toEqualTypeOf<
                'body' | 'envelope'
            >();
            expectTypeOf<keyof Resources['folder']['facts']>().toBeNever();
            expectTypeOf<Resources['document']['requiredFacts']>().toEqualTypeOf<'legalHold'>();
            expectTypeOf<Resources['folder']['requiredFacts']>().toEqualTypeOf<never>();
            expectTypeOf<Built['requiredViewerFacts']>().toEqualTypeOf<'suspended'>();
        });

        test('Scopes only the views a resource has, and no optional ones', async () => {
            const gate = createGate(built, {
                principal: { kind: 'user', id: 'ada' },
                now: 0,
                audit: () => {},
                sources: {
                    facts: { suspended: () => false },
                    resources: {
                        document: {
                            facts: { legalHold: keys => keys.map(key => ({ key, value: false })) },
                        },
                    },
                },
            });
            const scope = await gate.scope('document', { views: ['body', 'envelope'] });
            expectTypeOf(scope).toEqualTypeOf<Scope>();
            expect(scope.views).to.deep.equal(['body', 'envelope']);
            await expect(
                // @ts-expect-error -- folder has no view named body
                gate.scope('folder', { views: ['body'] })
            ).to.be.rejectedWith(LamassuUsageError);
            await expect(
                // @ts-expect-error -- a scope has no optional views
                gate.scope('document', { views: ['body'], optional: ['envelope'] })
            ).to.be.rejectedWith(LamassuUsageError, 'A scope request takes views, not "optional"');
        });

        test('Types gated rows by the views asked for', async () => {
            const policy = built;
            const gate = createGate(policy, {
                principal: { kind: 'user', id: 'ada' },
                now: 0,
                audit: () => {},
                sources: {
                    facts: { suspended: () => false },
                    resources: {
                        document: {
                            facts: { legalHold: keys => keys.map(key => ({ key, value: false })) },
                        },
                    },
                },
            });
            const { visible } = await gate.filter('document', [], {
                views: ['envelope'],
                optional: ['body'],
            });
            expectTypeOf(visible[0]!).toEqualTypeOf<
                Readonly<{ id: string; title: string; folderId: string | null }> & {
                    readonly views: {
                        readonly body:
                            | { readonly granted: false }
                            | {
                                  readonly granted: true;
                                  readonly value: Readonly<{ id: string; body: string }>;
                              };
                    };
                }
            >();
            type Granted = Extract<(typeof visible)[number]['views']['body'], { granted: true }>;
            expectTypeOf<Granted['value']['body']>().toEqualTypeOf<string>();
            await expect(
                // @ts-expect-error -- folder has no view body
                gate.filter('folder', [], { views: ['body'] })
            ).to.be.rejectedWith(LamassuUsageError);
            await expect(
                // @ts-expect-error -- a call must require a view
                gate.filter('document', [], { views: [] })
            ).to.be.rejectedWith(LamassuUsageError);
            await expect(
                // @ts-expect-error -- a key has only key columns
                gate.read('document', { id: 'd1', title: 'x' }, { views: ['body'] })
            ).to.be.rejectedWith(LamassuUsageError);
            expect(visible).to.deep.equal([]);
        });

        test('Types returned rows as the app handed them in, a bigint or a Date included', async () => {
            const events = buildPolicy(
                defineSchema({
                    subject: 'string',
                    facts: {},
                    resources: {
                        event: {
                            key: 'id',
                            columns: { id: 'integer', at: 'timestamp' },
                            immutable: [],
                            views: { main: ['id', 'at'] },
                        },
                    },
                }),
                { event: $ => ({ views: { main: { allow: [$.rule('all', $.constant(true))] } } }) }
            );
            const stored = { id: 1n, at: new Date(5) };
            const gate = createGate(events, {
                principal: { kind: 'user', id: 'ada' },
                now: 0,
                audit: () => {},
                sources: {
                    facts: {},
                    resources: { event: { load: keys => keys.map(() => stored) } },
                },
            });
            const encoded = await gate.filter('event', [stored], { views: ['main'] });
            expectTypeOf(encoded.visible[0]!.id).toEqualTypeOf<bigint>();
            expectTypeOf(encoded.visible[0]!.at).toEqualTypeOf<Date>();
            expect(encoded.visible).to.deep.equal([{ ...stored, views: {} }]);
            const plain = await gate.require('event', [{ id: 1, at: 5 }], { views: ['main'] });
            expectTypeOf(plain[0]!.id).toEqualTypeOf<number>();
            const paged = await gate.page('event', {
                views: ['main'],
                cursor: 'unsafePlain',
                limit: 1,
                maxFetches: 1,
                fetch: (): readonly (typeof stored)[] => [stored],
            });
            expectTypeOf(paged.visible[0]!.at).toEqualTypeOf<Date>();
            // A cursor holds the values rules read, so it is JSON whatever the rows hold
            expectTypeOf(paged.nextCursor).toEqualTypeOf<{ readonly id: number } | null>();
            expect(paged.nextCursor).to.deep.equal({ id: 1 });
            const cursor = {
                seal: (key: { readonly id: number }) => String(key.id),
                open: (sealed: string) => ({ id: Number(sealed) }),
            };
            const sealed = await gate.page('event', {
                cursor,
                views: ['main'],
                after: '0',
                limit: 1,
                maxFetches: 1,
                fetch: (): readonly (typeof stored)[] => [stored],
            });
            expectTypeOf(sealed.nextCursor).toEqualTypeOf<string | null>();
            expect(sealed.nextCursor).to.equal('1');
            await expect(
                gate.page('event', {
                    cursor,
                    views: ['main'],
                    // @ts-expect-error -- a sealed walk takes back the string it handed out
                    after: { id: 0 },
                    limit: 1,
                    maxFetches: 1,
                    fetch: () => [stored],
                })
            ).to.be.rejectedWith(LamassuUsageError);
            await expect(
                // @ts-expect-error -- a walk says how its cursors cross to the caller
                gate.countVisible('event', {
                    views: ['main'],
                    batchSize: 1,
                    maxFetches: 1,
                    fetch: () => [stored],
                })
            ).to.be.rejectedWith(LamassuUsageError);
            // A fetcher may name its candidates by key, for the gate to load
            const byKey = await gate.page('event', {
                views: ['main'],
                limit: 1,
                maxFetches: 1,
                fetch: () => ({ keys: [{ id: 1n }] }),
                cursor: 'unsafePlain',
            });
            expectTypeOf(byKey.visible[0]!.id).toEqualTypeOf<bigint | number>();
            expect(byKey.visible).to.deep.equal([{ ...stored, views: {} }]);
            await expect(
                gate.page('event', {
                    views: ['main'],
                    limit: 1,
                    maxFetches: 1,
                    // @ts-expect-error -- a key holds the key columns' values
                    fetch: () => ({ keys: [{ id: 'e1' }] }),
                    cursor: 'unsafePlain',
                })
            ).to.be.rejectedWith(LamassuLoaderError);
            // Its mode says whether fromKeys returns as filter or as require
            const filtered = await gate.fromKeys('event', [{ id: 1 }], {
                views: ['main'],
                mode: 'filter',
            });
            expectTypeOf(filtered.deniedCount).toEqualTypeOf<number>();
            const required = await gate.fromKeys('event', [{ id: 1 }], {
                views: ['main'],
                mode: 'require',
            });
            expectTypeOf(required[0]!.id).toEqualTypeOf<bigint | number>();
            expect(required).to.deep.equal([{ ...stored, views: {} }]);
            // A loader's rows may hold any encoding the gate takes
            const found = await gate.read('event', { id: 1n }, { views: ['main'] });
            expectTypeOf(found).toExtend<
                | { readonly found: false }
                | { readonly found: true; readonly value: { readonly id: bigint | number } }
            >();
            await expect(
                // @ts-expect-error -- an integer is never a string
                gate.filter('event', [{ id: '1', at: 5 }], { views: ['main'] })
            ).to.be.rejectedWith(LamassuRowError);
        });

        test('Types an ordered page by the columns its required views show', async () => {
            const events = buildPolicy(
                defineSchema({
                    subject: 'string',
                    facts: {},
                    resources: {
                        event: {
                            key: 'id',
                            columns: {
                                id: 'integer',
                                at: 'timestamp',
                                title: 'string?',
                                tags: 'set<string>',
                                secret: 'string',
                            },
                            immutable: [],
                            views: {
                                main: ['id', 'at', 'title', 'tags'],
                                hidden: ['id', 'secret'],
                            },
                        },
                    },
                }),
                {
                    event: $ => ({
                        views: {
                            main: { allow: [$.rule('all', $.constant(true))] },
                            hidden: { allow: [$.rule('all', $.constant(true))] },
                        },
                    }),
                }
            );
            const rows = [
                { id: 1, at: 5, title: null, tags: [], secret: 's' },
                { id: 2, at: 5, title: 'b', tags: [], secret: 's' },
            ];
            const gate = createGate(events, {
                principal: { kind: 'user', id: 'ada' },
                now: 0,
                audit: () => {},
                sources: { facts: {}, resources: { event: {} } },
            });
            interface Position {
                readonly id: number;
                readonly at: number;
                readonly title: string | null;
            }
            const paged = await gate.page('event', {
                views: ['main'],
                cursor: 'unsafePlain',
                limit: 2,
                maxFetches: 1,
                order: [
                    { column: 'at', direction: 'desc' },
                    { column: 'title', direction: 'asc', nulls: 'last' },
                ],
                fetch: request => {
                    expectTypeOf(request.after).toEqualTypeOf<Position | null>();
                    return [rows[1]!, rows[0]!];
                },
            });
            // A position holds the key and the order's columns
            expectTypeOf(paged.nextCursor).toEqualTypeOf<Position | null>();
            expect(paged.nextCursor).to.deep.equal({ id: 1, at: 5, title: null });
            const page = async (order: unknown): Promise<unknown> =>
                gate.page('event', {
                    views: ['main'],
                    cursor: 'unsafePlain',
                    limit: 1,
                    maxFetches: 1,
                    order: order as never,
                    fetch: () => [],
                });
            await expect(
                gate.page('event', {
                    views: ['main'],
                    cursor: 'unsafePlain',
                    limit: 1,
                    maxFetches: 1,
                    // @ts-expect-error -- a column of a view not asked for would show its values through the order
                    order: [{ column: 'secret', direction: 'asc' }],
                    fetch: () => [],
                })
            ).to.be.rejectedWith(LamassuUsageError);
            await expect(
                gate.page('event', {
                    views: ['main'],
                    cursor: 'unsafePlain',
                    limit: 1,
                    maxFetches: 1,
                    // @ts-expect-error -- a set has no order
                    order: [{ column: 'tags', direction: 'asc' }],
                    fetch: () => [],
                })
            ).to.be.rejectedWith(LamassuUsageError);
            await expect(
                gate.page('event', {
                    views: ['main'],
                    cursor: 'unsafePlain',
                    limit: 1,
                    maxFetches: 1,
                    // @ts-expect-error -- a nullable column says where its nulls go
                    order: [{ column: 'title', direction: 'asc' }],
                    fetch: () => [],
                })
            ).to.be.rejectedWith(LamassuUsageError);
            await expect(
                gate.page('event', {
                    views: ['main'],
                    cursor: 'unsafePlain',
                    limit: 1,
                    maxFetches: 1,
                    // @ts-expect-error -- a column that is never null has no nulls to place
                    order: [{ column: 'at', direction: 'asc', nulls: 'first' }],
                    fetch: () => [],
                })
            ).to.be.rejectedWith(LamassuUsageError);
            await expect(page([{ column: 'secret', direction: 'asc' }])).to.be.rejectedWith(
                LamassuUsageError,
                'order[0].column must be a key column or a column of a required view'
            );
        });

        test('Checks names and types where rules are written', () => {
            // The checks run again when the policy is built, so the first mistake throws
            const build = (): unknown =>
                buildPolicy(schema, {
                    folder: $ => ({
                        views: {
                            envelope: {
                                allow: [
                                    // @ts-expect-error -- no such column
                                    $.rule('a', $.isNull($.col('name'))),
                                    // @ts-expect-error -- workspaceId is never null
                                    $.rule('b', $.isNull($.col('workspaceId'))),
                                    // @ts-expect-error -- no such fact on folder
                                    $.rule('c', $.is($.fact('legalHold'))),
                                    // @ts-expect-error -- strings aren't ordered
                                    $.rule('d', $.lt($.col('workspaceId'), $.col('id'))),
                                    // @ts-expect-error -- a string doesn't equal a number
                                    $.rule('e', $.eq($.col('workspaceId'), 1)),
                                    // @ts-expect-error -- no such view
                                    $.rule('f', $.visible('folder.body', ['id'])),
                                ],
                            },
                        },
                    }),
                    document: $ => ({
                        views: {
                            envelope: {
                                allow: [
                                    // @ts-expect-error -- a set element must have the set's type
                                    $.rule('g', $.in(1, $.field('share', 'views'))),
                                    // @ts-expect-error -- legalHold isn't a record
                                    $.rule('h', $.isNull($.field('legalHold', 'views'))),
                                    $.rule(
                                        'i',
                                        $.unsafeCode('i', { columns: [], facts: [] }, () => true)
                                    ),
                                    $.rule(
                                        'k',
                                        $.unsafeCode(
                                            'k',
                                            { columns: ['title'], facts: ['share'] },
                                            (row, facts) => {
                                                expectTypeOf(row).toEqualTypeOf<
                                                    Pick<Readonly<{ title: string }>, 'title'>
                                                >();
                                                expectTypeOf(facts.share).toEqualTypeOf<{
                                                    readonly views: readonly string[];
                                                    readonly expiresAt: number | null;
                                                } | null>();
                                                return true;
                                            }
                                        )
                                    ),
                                ],
                            },
                        },
                    }),
                });
            expect(build).to.throw(LamassuPolicyError);
        });

        test('Keeps the facts a rule reads from its own condition, not its context', () => {
            buildPolicy(schema, {
                folder: $ => {
                    const rule = $.rule(
                        'member',
                        $.in($.col('workspaceId'), $.fact('memberWorkspaces'))
                    );
                    expectTypeOf(rule).toEqualTypeOf<Rule<'memberWorkspaces', never, never>>();
                    return { views: { envelope: { deny: [rule] } } };
                },
                document: () => ({ views: { envelope: {}, body: {} } }),
            });
        });
    });
});
