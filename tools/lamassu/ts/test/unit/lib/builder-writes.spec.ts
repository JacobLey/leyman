import type { TypesOfPolicy } from '#internal/lib/builder.js';
import type { Applied, WriteVerdict } from '#internal/lib/write.js';
import { expectTypeOf } from 'expect-type';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { buildPolicy, defineSchema } from '#internal/lib/builder.js';
import { LamassuPolicyError, LamassuUsageError } from '#internal/lib/errors.js';
import { closeScope, createGate, memorySources } from '#internal/lib/policy.js';

const schema = defineSchema({
    subject: 'string',
    facts: { memberWorkspaces: 'set<string>', suspended: 'boolean' },
    resources: {
        folder: {
            key: 'id',
            columns: { id: 'string', workspaceId: 'string' },
            immutable: ['workspaceId'],
            views: { envelope: ['id', 'workspaceId'] },
        },
        document: {
            key: 'id',
            columns: {
                id: 'string',
                folderId: 'string?',
                workspaceId: 'string',
                title: 'string',
                body: 'string',
                status: 'string',
                createdBy: 'string',
            },
            immutable: ['workspaceId', 'createdBy'],
            foreignKeys: ['folderId'],
            facts: { legalHold: { key: 'id', type: 'boolean', relation: 'key' } },
            views: { envelope: ['id', 'title', 'folderId'], body: ['id', 'body'] },
        },
    },
});

const built = buildPolicy(schema, {
    folder: $ => ({
        views: {
            envelope: {
                allow: [$.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')))],
            },
        },
    }),
    document: $ => {
        const author = $.rule('author', $.eq($.col('createdBy'), $.subject()));
        const member = $.rule('member', $.in($.col('workspaceId'), $.fact('memberWorkspaces')));
        return {
            views: {
                envelope: { allow: [author, member] },
                body: { allow: [author] },
            },
            writes: {
                target: 'envelope',
                references: {
                    folderId: {
                        allow: [$.rule('seesFolder', $.visible('folder.envelope', ['folderId']))],
                    },
                },
                groups: {
                    content: {
                        columns: ['title', 'body'],
                        rules: {
                            allow: [author],
                            deny: [$.rule('blanked', $.eq($.after('title'), ''))],
                        },
                    },
                    placement: {
                        columns: ['folderId'],
                        leave: { allow: [member] },
                        enter: { allow: [member] },
                    },
                    status: {
                        columns: ['status'],
                        transitions: [
                            { from: 'draft', to: 'published', rules: { allow: [author] } },
                        ],
                    },
                },
                create: { rules: { allow: [member] }, after: { keepsVisible: 'envelope' } },
                update: { allow: [member], deny: [$.rule('legalHold', $.is($.fact('legalHold')))] },
                delete: { allow: [author] },
                ops: {
                    edit: { groups: ['content'], after: { keepsVisible: 'envelope' } },
                    publish: { groups: ['status'], after: { keepsVisible: 'envelope' } },
                    move: {
                        groups: ['placement', 'content'],
                        after: { mayLoseVisibility: 'filed elsewhere' },
                    },
                },
            },
        };
    },
});

suite('buildPolicy writes', () => {
    test('Builds the writes document the kit describes', () => {
        const { writes } = built.document.resources.document!;
        expect(writes).to.deep.equal({
            target: 'envelope',
            references: {
                folderId: {
                    allow: [
                        {
                            name: 'seesFolder',
                            condition: { visible: { view: 'folder.envelope', via: ['folderId'] } },
                        },
                    ],
                    deny: [],
                },
            },
            groups: {
                content: {
                    columns: ['title', 'body'],
                    rules: {
                        allow: [
                            {
                                name: 'author',
                                condition: {
                                    eq: [{ column: 'createdBy' }, { context: 'subject' }],
                                },
                            },
                        ],
                        deny: [
                            {
                                name: 'blanked',
                                condition: { eq: [{ after: 'title' }, { literal: '' }] },
                            },
                        ],
                    },
                },
                placement: {
                    columns: ['folderId'],
                    leave: {
                        allow: [
                            {
                                name: 'member',
                                condition: {
                                    in: [{ column: 'workspaceId' }, { fact: 'memberWorkspaces' }],
                                },
                            },
                        ],
                        deny: [],
                    },
                    enter: {
                        allow: [
                            {
                                name: 'member',
                                condition: {
                                    in: [{ column: 'workspaceId' }, { fact: 'memberWorkspaces' }],
                                },
                            },
                        ],
                        deny: [],
                    },
                },
                status: {
                    columns: ['status'],
                    transitions: [
                        {
                            from: 'draft',
                            to: 'published',
                            rules: {
                                allow: [
                                    {
                                        name: 'author',
                                        condition: {
                                            eq: [{ column: 'createdBy' }, { context: 'subject' }],
                                        },
                                    },
                                ],
                                deny: [],
                            },
                        },
                    ],
                },
            },
            create: {
                rules: {
                    allow: [
                        {
                            name: 'member',
                            condition: {
                                in: [{ column: 'workspaceId' }, { fact: 'memberWorkspaces' }],
                            },
                        },
                    ],
                    deny: [],
                },
                after: { keepsVisible: 'envelope' },
            },
            update: {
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
                        name: 'legalHold',
                        condition: { eq: [{ fact: 'legalHold' }, { literal: true }] },
                    },
                ],
            },
            delete: {
                allow: [
                    {
                        name: 'author',
                        condition: { eq: [{ column: 'createdBy' }, { context: 'subject' }] },
                    },
                ],
                deny: [],
            },
            ops: {
                edit: { groups: ['content'], after: { keepsVisible: 'envelope' } },
                publish: { groups: ['status'], after: { keepsVisible: 'envelope' } },
                move: {
                    groups: ['placement', 'content'],
                    after: { mayLoseVisibility: 'filed elsewhere' },
                },
            },
        });
        expect(built.document.resources.folder).to.not.have.property('writes');
    });

    test('Refuses references that are not exactly the foreign keys, when the types are bypassed', () => {
        const bad =
            (references: object): (() => unknown) =>
            () =>
                buildPolicy(schema, {
                    folder: () => ({ views: {} }),
                    document: () =>
                        ({
                            views: {},
                            writes: {
                                references,
                                target: 'envelope',
                                groups: {
                                    all: {
                                        columns: ['folderId', 'title', 'body', 'status'],
                                        rules: {},
                                    },
                                },
                                create: { rules: {}, after: { keepsVisible: 'envelope' } },
                                update: {},
                                delete: {},
                                ops: {},
                            },
                        }) as never,
                });
        expect(bad({}))
            .to.throw(
                LamassuPolicyError,
                '/resources/document/writes/references: foreign key folderId needs reference rules'
            )
            .that.includes({ kind: 'meaning' });
        expect(bad({ folderId: {}, title: {} }))
            .to.throw(
                LamassuPolicyError,
                "/resources/document/writes/references: title isn't one of document's foreignKeys, so it has no reference rules"
            )
            .that.includes({ kind: 'meaning' });
        expect(bad({ folderId: {} })).to.not.throw();
    });

    test('Builds an upsert, scoped by a key column that is a foreign key', () => {
        const sharing = buildPolicy(
            defineSchema({
                subject: 'string',
                facts: {},
                resources: {
                    document: { key: 'id', columns: { id: 'string' }, views: { envelope: ['id'] } },
                    share: {
                        key: ['documentId', 'grantee'],
                        columns: { documentId: 'string', grantee: 'string', note: 'string' },
                        foreignKeys: ['documentId'],
                        views: { entry: ['documentId', 'grantee', 'note'] },
                    },
                },
            }),
            {
                document: $ => ({
                    views: { envelope: { allow: [$.rule('anyone', $.constant(true))] } },
                }),
                share: $ => {
                    const grantee = $.rule('grantee', $.eq($.col('grantee'), $.subject()));
                    return {
                        views: { entry: { allow: [grantee] } },
                        writes: {
                            target: 'entry',
                            references: {
                                documentId: {
                                    allow: [
                                        $.rule(
                                            'seesDocument',
                                            $.visible('document.envelope', ['documentId'])
                                        ),
                                    ],
                                },
                            },
                            groups: { note: { columns: ['note'], rules: { allow: [grantee] } } },
                            create: {
                                rules: { allow: [grantee] },
                                after: { keepsVisible: 'entry' },
                            },
                            update: { allow: [grantee] },
                            delete: { allow: [grantee] },
                            ops: { renote: { groups: ['note'], after: { keepsVisible: 'entry' } } },
                            upsert: { scopedBy: 'documentId' },
                        },
                    };
                },
            }
        );
        expect(sharing.document.resources.share!.writes!.upsert).to.deep.equal({
            scopedBy: 'documentId',
        });
    });

    test('Types the writes: each op and the columns it may change, and whether there are upserts', () => {
        type Resources = TypesOfPolicy<typeof built>['resources'];
        expectTypeOf<Resources['folder']['writes']>().toEqualTypeOf<null>();
        expectTypeOf<Resources['document']['writes']>().toEqualTypeOf<{
            readonly ops: {
                readonly edit: 'body' | 'title';
                readonly publish: 'status';
                readonly move: 'body' | 'folderId' | 'title';
            };
            readonly upsert: false;
        }>();
        // A fact a write deny rule reads needs its loader, as a view's does
        expectTypeOf<Resources['document']['requiredFacts']>().toEqualTypeOf<'legalHold'>();
    });

    test('Makes a mistake in the writes a compile error', () => {
        const writes = {
            target: 'envelope',
            references: { folderId: {} },
            create: { rules: {}, after: { keepsVisible: 'envelope' } },
            update: {},
            delete: {},
            ops: {},
        } as const;
        const groups = {
            placement: { columns: ['folderId'], rules: {} },
            status: { columns: ['status'], rules: {} },
        } as const;
        expect(() =>
            buildPolicy(schema, {
                folder: () => ({ views: {} }),
                // @ts-expect-error -- body and title are in no group
                document: () => ({ views: {}, writes: { ...writes, groups } }),
            })
        ).to.throw(LamassuPolicyError, "body isn't immutable, so it must be in a group");
        expect(() =>
            buildPolicy(schema, {
                folder: () => ({ views: {} }),
                // @ts-expect-error -- title is in two groups
                document: () => ({
                    views: {},
                    writes: {
                        ...writes,
                        groups: {
                            ...groups,
                            content: { columns: ['title', 'body'], rules: {} },
                            title: { columns: ['title'], rules: {} },
                        },
                    },
                }),
            })
        ).to.throw(LamassuPolicyError, 'title is already in group content');
        expect(() =>
            buildPolicy(schema, {
                folder: () => ({ views: {} }),
                // @ts-expect-error -- no group is named text
                document: () => ({
                    views: {},
                    writes: {
                        ...writes,
                        groups: { ...groups, content: { columns: ['title', 'body'], rules: {} } },
                        ops: { edit: { groups: ['text'], after: { keepsVisible: 'envelope' } } },
                    },
                }),
            })
        ).to.throw(LamassuPolicyError, 'document has no group "text"');
        const content = { columns: ['title', 'body'], rules: {} } as const;
        expect(() =>
            buildPolicy(schema, {
                folder: () => ({ views: {} }),
                document: () => ({
                    views: {},
                    writes: {
                        ...writes,
                        // @ts-expect-error -- folderId is a foreign key, so it needs reference rules
                        references: {},
                        groups: { ...groups, content },
                    },
                }),
            })
        ).to.throw(LamassuPolicyError, 'foreign key folderId needs reference rules');
        expect(() =>
            buildPolicy(schema, {
                folder: () => ({ views: {} }),
                document: () => ({
                    views: {},
                    writes: {
                        ...writes,
                        groups: {
                            ...groups,
                            content,
                            status: {
                                columns: ['status'],
                                // @ts-expect-error -- status is a string
                                transitions: [{ from: 1, to: 'published', rules: {} }],
                            },
                        },
                    },
                }),
            })
        ).to.throw(LamassuPolicyError, 'must be a string, as status is');
        expect(() =>
            buildPolicy(schema, {
                folder: () => ({ views: {} }),
                document: () => ({
                    views: {},
                    writes: {
                        ...writes,
                        groups: { ...groups, content },
                        // @ts-expect-error -- an upsert is scoped by a key column that is a foreign key
                        upsert: { scopedBy: 'folderId' },
                    },
                }),
            })
        ).to.throw(LamassuPolicyError, 'scopedBy');
        expect(() =>
            buildPolicy(schema, {
                folder: () => ({ views: {} }),
                document: () => ({
                    views: {},
                    writes: {
                        ...writes,
                        groups: { ...groups, content },
                        // @ts-expect-error -- a write returns views the resource has
                        create: { rules: {}, after: { keepsVisible: 'entry' } },
                    },
                }),
            })
        ).to.throw(LamassuPolicyError, 'entry');
    });

    test('Types writes through the gate: ops, patches, views and what apply returns', async () => {
        const { sources } = memorySources(built, {
            facts: { memberWorkspaces: ['w1'], suspended: false },
            resources: {
                folder: { rows: [{ id: 'f1', workspaceId: 'w1' }] },
                document: {
                    rows: [
                        {
                            id: 'd1',
                            folderId: 'f1',
                            workspaceId: 'w1',
                            title: 'Plan',
                            body: 'Words',
                            status: 'draft',
                            createdBy: 'ada',
                        },
                    ],
                    facts: { legalHold: [{ key: { id: 'd1' }, value: false }] },
                },
            },
        });
        const gate = createGate(built, {
            sources,
            principal: {
                kind: 'delegated',
                user: 'ada',
                agent: 'bot',
                scope: closeScope(built, ['document.edit', 'document.body']),
            },
            now: 0,
            audit: () => {},
        });
        expect(
            await gate.authorize('document', {
                op: 'edit',
                key: { id: 'd1' },
                // @ts-expect-error -- edit doesn't change the status
                patch: { status: 'x' },
                views: [],
            })
        ).to.deep.include({ outcome: 'invalid', column: 'status' });
        await expect(
            gate.authorize('document', {
                // @ts-expect-error -- document has no op named rename
                op: 'rename',
                key: { id: 'd1' },
                patch: {},
                views: [],
            })
        ).to.be.rejectedWith(LamassuUsageError, 'rename');
        await expect(
            gate.authorize('document', {
                // @ts-expect-error -- document has no upsert
                op: 'upsert',
                row: {} as never,
                onConflict: { op: 'edit', patch: {} },
                views: [],
            })
        ).to.be.rejectedWith(LamassuUsageError, 'upsert');
        await expect(
            // @ts-expect-error -- folder isn't written
            gate.authorize('folder', { op: 'delete', key: { id: 'f1' } })
        ).to.be.rejectedWith(LamassuUsageError, 'folder');
        await expect(
            // @ts-expect-error -- a write of many names its mode
            gate.authorizeMany('document', { op: 'delete', keys: [{ id: 'd1' }] })
        ).to.be.rejectedWith(LamassuUsageError, 'mode');
        expect(() =>
            createGate(built, {
                sources,
                principal: {
                    kind: 'delegated',
                    user: 'ada',
                    agent: 'bot',
                    // @ts-expect-error -- document has no op named rename
                    scope: ['document.rename'],
                },
                now: 0,
                audit: () => {},
            })
        ).to.throw(LamassuUsageError, 'document.rename');

        const decided = await gate.authorize('document', {
            op: 'edit',
            key: { id: 'd1' },
            patch: { title: 'Plan B' },
            views: ['envelope'],
            optional: ['body'],
        });
        expect(decided.outcome).to.equal('approved');
        const { approval } = decided as Extract<typeof decided, { outcome: 'approved' }>;
        const applied = await gate.apply(approval, write => {
            type Update = Extract<typeof write, { kind: 'update' }>['rows'][number];
            expectTypeOf<Update['set']['title']>().toEqualTypeOf<string | undefined>();
            expectTypeOf<Update['before']['status']>().toEqualTypeOf<string>();
            return write.rows.map(row => ('set' in row ? { ...row.before, ...row.set } : null));
        });
        expectTypeOf(applied).toEqualTypeOf<
            Applied<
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
            >
        >();
        expect(applied).to.deep.equal({
            outcome: 'ok',
            after: {
                id: 'd1',
                title: 'Plan B',
                folderId: 'f1',
                views: { body: { granted: true, value: { id: 'd1', body: 'Words' } } },
            },
        });
    });

    suite('Decides as the kit wrote it', () => {
        const world = (memberWorkspaces: readonly string[]) =>
            memorySources(built, {
                facts: { memberWorkspaces, suspended: false },
                resources: {
                    folder: {
                        rows: [
                            { id: 'f1', workspaceId: 'w1' },
                            { id: 'f2', workspaceId: 'w2' },
                        ],
                    },
                    document: {
                        rows: [
                            {
                                id: 'd1',
                                folderId: 'f1',
                                workspaceId: 'w1',
                                title: 'Plan',
                                body: 'Words',
                                status: 'draft',
                                createdBy: 'ada',
                            },
                        ],
                        facts: { legalHold: [{ key: { id: 'd1' }, value: false }] },
                    },
                },
            }).sources;
        const checksOf = (decided: object): readonly string[] =>
            (decided as { readonly verdicts: readonly WriteVerdict[] }).verdicts.map(
                verdict => verdict.check
            );

        test('Names the leave and enter checks of a move, and checks no reference set to null', async () => {
            // Ada wrote d1, so she may target it, but is a member of no workspace
            const gate = createGate(built, {
                sources: world([]),
                principal: { kind: 'user', id: 'ada' },
                now: 0,
                audit: () => {},
            });
            const move = async (folderId: string | null) =>
                gate.authorize('document', {
                    op: 'move',
                    key: { id: 'd1' },
                    patch: { folderId },
                    views: [],
                });
            expect(checksOf(await move('f2'))).to.deep.equal([
                'update',
                'leave:placement',
                'enter:placement',
                'reference:folderId',
            ]);
            expect(checksOf(await move(null))).to.deep.equal([
                'update',
                'leave:placement',
                'enter:placement',
            ]);
        });

        test('Reports an optional view the written row is not granted', async () => {
            // Bob is a member of both workspaces, so he may move d1, but only its author reads the body
            const gate = createGate(built, {
                sources: world(['w1', 'w2']),
                principal: { kind: 'user', id: 'bob' },
                now: 0,
                audit: () => {},
            });
            const decided = await gate.authorize('document', {
                op: 'move',
                key: { id: 'd1' },
                patch: { folderId: 'f2' },
                views: ['envelope'],
                optional: ['body'],
            });
            const { approval } = decided as Extract<typeof decided, { outcome: 'approved' }>;
            expect(
                await gate.apply(approval, write =>
                    write.rows.map(row => ('set' in row ? { ...row.before, ...row.set } : null))
                )
            ).to.deep.equal({
                outcome: 'ok',
                after: {
                    id: 'd1',
                    title: 'Plan',
                    folderId: 'f2',
                    views: { body: { granted: false } },
                },
            });
        });

        test('Audits a code rule a write runs', async () => {
            const coded = buildPolicy(schema, {
                folder: () => ({ views: {} }),
                document: $ => {
                    const draft = $.rule(
                        'draft',
                        $.unsafeCode(
                            'isDraft',
                            { columns: ['status'], facts: [] },
                            (row: { readonly status: string }) => row.status === 'draft'
                        )
                    );
                    return {
                        views: { envelope: { allow: [draft] } },
                        writes: {
                            target: 'envelope',
                            references: { folderId: { allow: [draft] } },
                            groups: {
                                all: {
                                    columns: ['folderId', 'title', 'body', 'status'],
                                    rules: { allow: [draft] },
                                },
                            },
                            create: {
                                rules: { allow: [draft] },
                                after: { keepsVisible: 'envelope' },
                            },
                            update: { allow: [draft] },
                            delete: { allow: [draft] },
                            ops: { edit: { groups: ['all'], after: { keepsVisible: 'envelope' } } },
                        },
                    };
                },
            });
            const audit: unknown[] = [];
            const gate = createGate(coded, {
                sources: memorySources(coded, {
                    facts: { memberWorkspaces: [], suspended: false },
                    resources: {
                        document: {
                            rows: [
                                {
                                    id: 'd1',
                                    folderId: null,
                                    workspaceId: 'w1',
                                    title: 'Plan',
                                    body: 'Words',
                                    status: 'draft',
                                    createdBy: 'ada',
                                },
                            ],
                            facts: { legalHold: [{ key: { id: 'd1' }, value: false }] },
                        },
                    },
                }).sources,
                principal: { kind: 'user', id: 'ada' },
                now: 0,
                audit: entry => {
                    audit.push(entry);
                },
            });
            const decided = await gate.authorize('document', {
                op: 'delete',
                key: { id: 'd1' },
            });
            expect(decided.outcome).to.equal('approved');
            expect(audit).to.deep.equal([
                {
                    kind: 'code-rule',
                    principal: { kind: 'user', id: 'ada' },
                    resource: 'document',
                    rule: 'isDraft',
                    keys: [{ id: 'd1' }],
                    now: 0,
                },
            ]);
        });
    });
});
