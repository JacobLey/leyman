import type { SchemaInput } from '#internal/lib/builder.js';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { buildPolicy, defineSchema } from '#internal/lib/builder.js';
import { LamassuPolicyError } from '#internal/lib/errors.js';
import { definePolicy } from '#internal/lib/policy.js';

const schema = defineSchema({
    subject: 'string',
    facts: { suspended: 'boolean' },
    resources: {
        document: {
            key: 'id',
            columns: {
                id: 'string',
                folderId: 'string',
                title: 'string',
                status: 'string',
                held: 'boolean',
            },
            immutable: ['held'],
            foreignKeys: ['folderId'],
            views: { envelope: ['id', 'title'], body: ['id'] },
        },
    },
});

const any = {};
const writes = {
    target: 'envelope',
    references: { folderId: any },
    groups: {
        content: { columns: ['title', 'folderId'], rules: any },
        status: {
            columns: ['status'],
            transitions: [{ from: 'draft', to: 'published', rules: any }],
        },
    },
    create: { rules: any, after: { keepsVisible: 'envelope' } },
    update: any,
    delete: any,
    ops: { edit: { groups: ['content'], after: { keepsVisible: 'envelope' } } },
} as const;

/**
 * Builds a policy as untyped code would.
 *
 * @param rules - the document's rules
 * @param from - the schema
 * @returns the thunk to expect an error of
 */
const building =
    (rules: object, from: object = schema): (() => unknown) =>
    () =>
        buildPolicy(from as SchemaInput, { document: () => rules } as never);

const expectRefused = (build: () => unknown, path: string, message: string): void => {
    expect(build).to.throw(LamassuPolicyError, message).and.to.include({ kind: 'shape', path });
};

suite('Builder keys', () => {
    test('Refuses a misspelt list of rules in a view, naming the one meant', () => {
        const at = '/resources/document/views/envelope';
        for (const key of ['denies', 'denny', 'Deny', 'denied']) {
            expectRefused(
                building({ views: { envelope: { allow: [], [key]: [] } } }),
                at,
                `may not have "${key}" (did you mean "deny"?)`
            );
        }
        expectRefused(
            building({ views: { envelope: { when: [] } } }),
            at,
            'may not have "when" (it takes allow, deny, boundary)'
        );
        expectRefused(building({ views: { envelope: null } }), at, 'must be an object');
    });

    test('Takes a key left undefined as not given', () => {
        expect(
            building({
                views: { envelope: { allow: [], denies: undefined } },
                writes: undefined,
            })
        ).not.to.throw();
    });

    test('Refuses rules for a resource, view or part that is not there', () => {
        expect(() =>
            buildPolicy(schema, {
                document: () => ({ views: {} }),
                documents: () => ({ views: {} }),
            } as never)
        )
            .to.throw(LamassuPolicyError, 'may not have "documents" (did you mean "document"?)')
            .and.to.include({ path: '/resources' });
        expectRefused(
            building({ views: { envelop: {} } }),
            '/resources/document/views',
            '(did you mean "envelope"?)'
        );
        expectRefused(
            building({ views: {}, write: {} }),
            '/resources/document',
            '(did you mean "writes"?)'
        );
        // Close to "views" too, which is listed first, but closer to "writes"
        expectRefused(
            building({ views: {}, vrites: {} }),
            '/resources/document',
            '(did you mean "writes"?)'
        );
    });

    test('Says that a resource with no views takes none', () => {
        const bare = {
            subject: 'string',
            resources: { log: { key: 'id', columns: { id: 'string' }, views: {} } },
        };
        expect(() =>
            buildPolicy(bare as SchemaInput, { log: () => ({ views: { envelope: {} } }) } as never)
        ).to.throw(LamassuPolicyError, 'may not have "envelope" (it takes none)');
    });

    test('Refuses a key a part of the writes may not have', () => {
        const at = '/resources/document/writes';
        const cases: [object, string, string][] = [
            [{ ...writes, updates: any }, '', 'update'],
            [
                { ...writes, references: { folderId: { denies: [] } } },
                '/references/folderId',
                'deny',
            ],
            [{ ...writes, update: { denies: [] } }, '/update', 'deny'],
            [{ ...writes, delete: { allows: [] } }, '/delete', 'allow'],
            [{ ...writes, create: { ...writes.create, rule: any } }, '/create', 'rules'],
            [
                { ...writes, create: { ...writes.create, rules: { denies: [] } } },
                '/create/rules',
                'deny',
            ],
            [
                { ...writes, ops: { edit: { ...writes.ops.edit, group: [] } } },
                '/ops/edit',
                'groups',
            ],
            [{ ...writes, upsert: { scopedBy: 'id', scopeBy: 'id' } }, '/upsert', 'scopedBy'],
        ];
        for (const [written, path, meant] of cases) {
            expectRefused(
                building({ views: {}, writes: written }),
                `${at}${path}`,
                `(did you mean "${meant}"?)`
            );
        }
    });

    test('Refuses the rules of two forms in one group', () => {
        const at = '/resources/document/writes/groups';
        const grouped = (group: object): (() => unknown) =>
            building({
                views: {},
                writes: { ...writes, groups: { ...writes.groups, status: group } },
            });
        const { status } = writes.groups;
        const [transition] = status.transitions;
        const cases: [object, string, string][] = [
            [{ ...status, rules: any }, '/status', '"rules"'],
            [{ ...status, leave: any, enter: any }, '/status', '"enter"'],
            [{ columns: ['status'], rules: any, leave: any, enter: any }, '/status', '"enter"'],
            [{ columns: ['status'], leave: any, enter: any, rule: any }, '/status', '"rule"'],
            [
                { ...status, transitions: [{ ...transition, rule: any }] },
                '/status/transitions/0',
                '(did you mean "rules"?)',
            ],
            [
                { ...status, transitions: [{ ...transition, rules: { denies: [] } }] },
                '/status/transitions/0/rules',
                '(did you mean "deny"?)',
            ],
            [{ columns: ['status'], rules: { denies: [] } }, '/status/rules', '"deny"'],
            [{ columns: ['status'], leave: { denies: [] }, enter: any }, '/status/leave', '"deny"'],
            [{ columns: ['status'], leave: any, enter: { denies: [] } }, '/status/enter', '"deny"'],
            [{ columns: ['status'], leave: any }, '/status/enter', 'must be an object'],
        ];
        for (const [group, path, message] of cases) {
            expectRefused(grouped(group), `${at}${path}`, message);
        }
    });

    test('Refuses a key a schema may not have', () => {
        const { document } = schema.resources;
        const cases: [object, string, string][] = [
            [{ ...schema, fact: {} }, '', 'facts'],
            [
                { ...schema, resources: { document: { ...document, foreignKey: ['folderId'] } } },
                '/resources/document',
                'foreignKeys',
            ],
            [
                { ...schema, resources: { document: { ...document, imutable: [] } } },
                '/resources/document',
                'immutable',
            ],
            [
                {
                    ...schema,
                    resources: {
                        document: {
                            ...document,
                            facts: { hold: { key: 'id', type: 'boolean', relaton: 'key' } },
                        },
                    },
                },
                '/resources/document/facts/hold',
                'relation',
            ],
        ];
        for (const [from, path, meant] of cases) {
            expectRefused(building({ views: {} }, from), path, `(did you mean "${meant}"?)`);
        }
    });

    test('Refuses a key a rule or a code rule may not have', () => {
        expect(() =>
            buildPolicy(schema, {
                document: $ => ({
                    views: {
                        // @ts-expect-error -- a rule's options hold a reason
                        envelope: { deny: [$.rule('no', $.constant(true), { reasn: 'x' })] },
                    },
                }),
            })
        )
            .to.throw(LamassuPolicyError, '(did you mean "reason"?)')
            .and.to.include({ path: '/resources/document/views/envelope/deny/0' });
        expect(() =>
            buildPolicy(schema, {
                document: $ => ({
                    views: {
                        envelope: {
                            deny: [
                                $.rule(
                                    'no',
                                    $.unsafeCode(
                                        'no',
                                        // @ts-expect-error -- a code rule declares columns and facts
                                        { columns: [], facts: [], column: ['held'] },
                                        () => true
                                    )
                                ),
                            ],
                        },
                    },
                }),
            })
        )
            .to.throw(LamassuPolicyError, '(did you mean "columns"?)')
            .and.to.include({ path: '/resources/document/code/0' });
    });

    test('Names the key meant in a document too', () => {
        const { document } = buildPolicy(schema, { document: () => ({ views: {} }) });
        expect(() => definePolicy({ ...document, resource: {} }))
            .to.throw(LamassuPolicyError, 'may not have "resource" (did you mean "resources"?)')
            .and.to.include({ path: '' });
    });

    test('Makes a key that may not be there a compile error', () => {
        const refused = (build: () => unknown): void => {
            expect(build).to.throw(LamassuPolicyError, 'may not have');
        };
        refused(() =>
            buildPolicy(schema, {
                // @ts-expect-error -- a view has deny rules, not denies
                document: $ => ({
                    views: {
                        envelope: {
                            allow: [$.rule('all', $.constant(true))],
                            denies: [$.rule('held', $.is($.col('held')))],
                        },
                    },
                }),
            })
        );
        refused(() =>
            buildPolicy(schema, {
                // @ts-expect-error -- a document has no view named envelop
                document: () => ({ views: { envelope: {}, envelop: {} } }),
            })
        );
        refused(() =>
            buildPolicy(schema, {
                // @ts-expect-error -- rules are views and writes
                document: () => ({ views: {}, write: {} }),
            })
        );
        refused(() =>
            buildPolicy(schema, {
                document: () => ({ views: {} }),
                // @ts-expect-error -- the schema has no such resource
                documents: () => ({ views: {} }),
            })
        );
        refused(() =>
            buildPolicy(schema, {
                // @ts-expect-error -- a transition table takes no other rules
                document: $ => ({
                    views: {},
                    writes: {
                        ...writes,
                        groups: {
                            ...writes.groups,
                            status: {
                                ...writes.groups.status,
                                rules: { deny: [$.rule('held', $.is($.col('held')))] },
                            },
                        },
                    },
                }),
            })
        );
        refused(() =>
            buildPolicy(schema, {
                // @ts-expect-error -- plain rules leave no place for a move's
                document: () => ({
                    views: {},
                    writes: {
                        ...writes,
                        groups: {
                            ...writes.groups,
                            content: { ...writes.groups.content, leave: {}, enter: {} },
                        },
                    },
                }),
            })
        );
        refused(() =>
            buildPolicy(schema, {
                // @ts-expect-error -- a move takes no other rules
                document: () => ({
                    views: {},
                    writes: {
                        ...writes,
                        groups: {
                            ...writes.groups,
                            content: {
                                columns: ['title', 'folderId'],
                                leave: {},
                                enter: {},
                                rule: {},
                            },
                        },
                    },
                }),
            })
        );
        refused(() =>
            buildPolicy(schema, {
                document: () => ({
                    views: {},
                    // @ts-expect-error -- a write's rules have deny rules, not denies
                    writes: { ...writes, update: { denies: [] } },
                }),
            })
        );
        refused(() =>
            buildPolicy(schema, {
                document: () => ({
                    views: {},
                    // @ts-expect-error -- so has a reference's
                    writes: { ...writes, references: { folderId: { denies: [] } } },
                }),
            })
        );
        refused(() =>
            buildPolicy(schema, {
                // @ts-expect-error -- writes have no op named so
                document: () => ({ views: {}, writes: { ...writes, updates: {} } }),
            })
        );
    });

    test('Makes a key a schema may not have a compile error', () => {
        const { document } = schema.resources;
        defineSchema({
            ...schema,
            // @ts-expect-error -- viewer facts are facts
            fact: {},
        });
        defineSchema({
            subject: 'string',
            resources: {
                document: {
                    ...document,
                    // @ts-expect-error -- foreign keys are foreignKeys
                    foreignKey: ['folderId'],
                    facts: {
                        hold: {
                            key: 'id',
                            type: 'boolean',
                            // @ts-expect-error -- a fact declares a relation
                            relaton: 'key',
                        },
                    },
                },
            },
        });
    });
});
