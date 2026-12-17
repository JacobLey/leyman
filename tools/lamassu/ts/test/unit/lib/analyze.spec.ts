import type { CodeImplementations, CompiledPolicy } from '#internal/lib/analyze.js';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { analyze } from '#internal/lib/analyze.js';
import { checkShape } from '#internal/lib/document.js';
import { LamassuPolicyError } from '#internal/lib/errors.js';
import { copyDocument } from '#test/helpers/domain.js';
import { setAt } from '#test/helpers/pointer.js';

type Changes = readonly (readonly [pointer: string, value: unknown])[];

const compile = (changes: Changes, implementations: CodeImplementations = {}): CompiledPolicy => {
    let document = copyDocument();
    for (const [pointer, value] of changes) {
        document = setAt(document, pointer, value);
    }
    return analyze(checkShape(document), implementations);
};

const meaningError = (
    changes: Changes,
    implementations?: CodeImplementations
): LamassuPolicyError => {
    try {
        compile(changes, implementations);
    } catch (error) {
        if (error instanceof LamassuPolicyError) {
            return error;
        }
        throw error;
    }
    throw new Error('analyze accepted the document');
};

const doc = '/resources/document';
const allow = `${doc}/views/body/allow/0/condition`;
const deny = `${doc}/views/body/deny/0/condition`;
const column = (name: string): { column: string } => ({ column: name });
const fact = (name: string, field?: string): { fact: string; field?: string } =>
    field === undefined ? { fact: name } : { fact: name, field };
const literal = (value: unknown): { literal: unknown } => ({ literal: value });
const code = { name: 'business', columns: ['title'], facts: ['share'] };
const always = { business: () => true };

const rule = (policy: CompiledPolicy, kind: 'allow' | 'deny', index = 0) => {
    const rules = policy.resources.get('document')?.views.get('body')?.[kind];
    return rules?.[index];
};

// [what, changes, pointer of the error, message]
const meaningless: readonly (readonly [string, Changes, string, string])[] = [
    [
        'a viewer fact declared twice',
        [['/facts/3', { name: 'suspended', type: 'boolean' }]],
        '/facts/3/name',
        'Viewer fact "suspended" is declared twice',
    ],
    [
        'a column named views',
        [[`${doc}/columns/views`, 'string']],
        `${doc}/columns/views`,
        'the column name "views" is reserved for the optional views of gated rows',
    ],
    [
        'a key column that does not exist',
        [[`${doc}/key`, ['uuid']]],
        `${doc}/key/0`,
        'document has no column "uuid"',
    ],
    [
        'a nullable key column',
        [[`${doc}/key`, ['folderId']]],
        `${doc}/key/0`,
        'key column folderId must be a scalar that isn’t nullable'.replace('’', "'"),
    ],
    [
        'a set key column',
        [
            [`${doc}/columns/tags`, 'set<string>'],
            [`${doc}/key`, ['tags']],
        ],
        `${doc}/key/0`,
        "key column tags must be a scalar that isn't nullable",
    ],
    [
        'an immutable column that does not exist',
        [[`${doc}/immutable/0`, 'space']],
        `${doc}/immutable/0`,
        'document has no column "space"',
    ],
    [
        'a row fact declared twice',
        [[`${doc}/facts/3`, { name: 'share', key: ['id'], type: 'boolean' }]],
        `${doc}/facts/3/name`,
        'Fact "share" is declared twice',
    ],
    [
        'a row fact with the name of a viewer fact',
        [[`${doc}/facts/3`, { name: 'suspended', key: ['id'], type: 'boolean' }]],
        `${doc}/facts/3/name`,
        'fact "suspended" has the name of a viewer fact',
    ],
    [
        'a row fact keyed by a missing column',
        [[`${doc}/facts/1/key`, ['uuid']]],
        `${doc}/facts/1/key/0`,
        'document has no column "uuid"',
    ],
    [
        'a row fact keyed by a set',
        [
            [`${doc}/columns/tags`, 'set<string>'],
            [`${doc}/facts/1/key`, ['tags']],
        ],
        `${doc}/facts/1/key/0`,
        "a fact's key columns must be scalars, and tags is a set",
    ],
    [
        'a code rule declared twice',
        [
            [`${doc}/code/0`, code],
            [`${doc}/code/1`, code],
        ],
        `${doc}/code/1/name`,
        'Code rule "business" is declared twice',
    ],
    [
        'a code rule reading a missing column',
        [[`${doc}/code/0`, { ...code, columns: ['size'] }]],
        `${doc}/code/0/columns/0`,
        'document has no column "size"',
    ],
    [
        'a code rule reading a missing fact',
        [[`${doc}/code/0`, { ...code, facts: ['pinned'] }]],
        `${doc}/code/0/facts/0`,
        'document has no fact "pinned"',
    ],
    [
        'a view of a missing column',
        [[`${doc}/views/body/columns/2`, 'summary']],
        `${doc}/views/body/columns/2`,
        'document has no column "summary"',
    ],
    [
        'a view without the key',
        [[`${doc}/views/body/columns`, ['body']]],
        `${doc}/views/body/columns`,
        'must include the key column id',
    ],
    [
        'an allow rule declared twice',
        [[`${doc}/views/body/allow/1/name`, 'author']],
        `${doc}/views/body/allow/1/name`,
        'Allow rule "author" is declared twice',
    ],
    [
        'a deny rule declared twice',
        [[`${doc}/views/body/deny/1/name`, 'legalHold']],
        `${doc}/views/body/deny/1/name`,
        'Deny rule "legalHold" is declared twice',
    ],
    [
        'a boundary rule declared twice',
        [[`${doc}/views/body/boundary/1/name`, 'author']],
        `${doc}/views/body/boundary/1/name`,
        'Boundary rule "author" is declared twice',
    ],
    [
        'a code rule without an implementation',
        [[`${doc}/code/0`, code]],
        `${doc}/code/0`,
        'no implementation is given for code rule "business"',
    ],
    [
        'a rule reading a missing column',
        [[allow, { isNull: column('size') }]],
        `${allow}/isNull/column`,
        'document has no column "size"',
    ],
    [
        'a rule reading a missing fact',
        [[allow, { isNull: fact('pinned') }]],
        `${allow}/isNull/fact`,
        'document has no fact "pinned"',
    ],
    [
        'a delegation to a missing resource',
        [[allow, { visible: { view: 'comment.text', via: ['id'] } }]],
        `${allow}/visible/view`,
        'no resource "comment"',
    ],
    [
        'a delegation to a resource named like an object property',
        [[allow, { visible: { view: 'constructor.text', via: ['id'] } }]],
        `${allow}/visible/view`,
        'no resource "constructor"',
    ],
    [
        'a delegation to a missing view',
        [[allow, { visible: { view: 'folder.contents', via: ['folderId'] } }]],
        `${allow}/visible/view`,
        'folder has no view "contents"',
    ],
    [
        'a delegation through a missing column',
        [[allow, { visible: { view: 'folder.envelope', via: ['parentId'] } }]],
        `${allow}/visible/via/0`,
        'document has no column "parentId"',
    ],
    [
        'a delegation through too many columns',
        [[allow, { visible: { view: 'folder.envelope', via: ['folderId', 'orgId'] } }]],
        `${allow}/visible/via`,
        "names 2 columns, but folder's key has 1",
    ],
    [
        'a delegation through too few columns',
        [['/resources/folder/key', ['id', 'orgId']]],
        `${doc}/views/envelope/allow/3/condition/visible/via`,
        "names 1 column, but folder's key has 2",
    ],
    [
        'a delegation through a column of another type',
        [['/resources/folder/columns/id', 'integer']],
        `${doc}/views/envelope/allow/3/condition/visible/via/0`,
        'folderId must have the type of folder.id',
    ],
    [
        'a delegation through a set',
        [
            [`${doc}/columns/tags`, 'set<string>'],
            [allow, { visible: { view: 'folder.envelope', via: ['tags'] } }],
        ],
        `${allow}/visible/via/0`,
        'tags must have the type of folder.id',
    ],
    [
        'a missing code rule',
        [[allow, { code: 'business' }]],
        `${allow}/code`,
        'document has no code rule "business"',
    ],
    [
        'a field of a fact that is not a record',
        [[allow, { isNull: fact('legalHold', 'since') }]],
        `${allow}/isNull/field`,
        'fact legalHold is boolean, not a record',
    ],
    [
        'a missing field',
        [[allow, { isNull: fact('share', 'grantedBy') }]],
        `${allow}/isNull/field`,
        'fact share has no field "grantedBy"',
    ],
    [
        'isNull of a value that is never null',
        [[allow, { isNull: column('title') }]],
        `${allow}/isNull`,
        "is string, which can't be null",
    ],
    [
        'isNull of a field that is never null, of a record that is never null',
        [
            [
                `${doc}/facts/3`,
                { name: 'meta', key: ['id'], type: { fields: { x: 'string' }, nullable: false } },
            ],
            [allow, { isNull: fact('meta', 'x') }],
        ],
        `${allow}/isNull`,
        "is string, which can't be null",
    ],
    [
        'isNull of now',
        [[allow, { isNull: { context: 'now' } }]],
        `${allow}/isNull`,
        "is timestamp, which can't be null",
    ],
    [
        'isNull of an empty literal set',
        [[allow, { isNull: literal([]) }]],
        `${allow}/isNull`,
        "is an empty set, which can't be null",
    ],
    [
        'comparing a record',
        [[allow, { eq: [fact('share'), literal('x')] }]],
        `${allow}/eq/0`,
        'a record can only be tested with isNull; read one of its fields instead',
    ],
    [
        'comparing with a record',
        [[allow, { ne: [literal('x'), fact('share')] }]],
        `${allow}/ne/1`,
        'a record can only be tested with isNull; read one of its fields instead',
    ],
    [
        'in with a set on the left',
        [[allow, { in: [fact('adminOrgs'), fact('memberWorkspaces')] }]],
        `${allow}/in`,
        'tests a scalar in a set, not set<string> in set<string>',
    ],
    [
        'in with a scalar on the right',
        [[allow, { in: [column('id'), column('title')] }]],
        `${allow}/in`,
        'tests a scalar in a set, not string in string',
    ],
    [
        'in with a set of another type',
        [[allow, { in: [column('createdAt'), fact('memberWorkspaces')] }]],
        `${allow}/in`,
        'tests timestamp in set<string>',
    ],
    [
        'in with a number in a string set',
        [[allow, { in: [literal(1), literal(['a'])] }]],
        `${allow}/in`,
        'tests integer in set<string>',
    ],
    [
        'intersects with a scalar',
        [[allow, { intersects: [column('id'), fact('adminOrgs')] }]],
        `${allow}/intersects`,
        'intersects two sets, not string and set<string>',
    ],
    [
        'intersects with a scalar on the right',
        [[allow, { intersects: [fact('adminOrgs'), column('id')] }]],
        `${allow}/intersects`,
        'intersects two sets, not set<string> and string',
    ],
    [
        'intersects with a set of another type',
        [[allow, { intersects: [fact('adminOrgs'), literal([1])] }]],
        `${allow}/intersects`,
        'intersects set<string> with set<integer>',
    ],
    [
        'eq of two types',
        [[allow, { eq: [column('createdAt'), column('title')] }]],
        `${allow}/eq`,
        'compares timestamp with string',
    ],
    [
        'eq of an integer with a timestamp',
        [
            [`${doc}/columns/revision`, 'integer'],
            [allow, { eq: [column('createdAt'), column('revision')] }],
        ],
        `${allow}/eq`,
        'compares timestamp with integer',
    ],
    [
        'eq of two sets',
        [[allow, { eq: [fact('adminOrgs'), fact('memberWorkspaces')] }]],
        `${allow}/eq`,
        'compares set<string> with set<string>',
    ],
    [
        'eq of a number with a string',
        [[allow, { eq: [literal(1), column('title')] }]],
        `${allow}/eq`,
        'compares integer with string',
    ],
    [
        'eq of a string with a number',
        [[allow, { eq: [column('title'), literal(1)] }]],
        `${allow}/eq`,
        'compares string with integer',
    ],
    [
        'eq of a string literal with a timestamp',
        [[allow, { eq: [literal('1'), column('createdAt')] }]],
        `${allow}/eq`,
        'compares string with timestamp',
    ],
    [
        'ordering strings',
        [[allow, { lt: [column('title'), column('body')] }]],
        `${allow}/lt`,
        'orders only integers or timestamps, not string and string',
    ],
    [
        'ordering booleans',
        [[allow, { ge: [literal(true), literal(false)] }]],
        `${allow}/ge`,
        'orders only integers or timestamps, not boolean and boolean',
    ],
    [
        'a subject of the other type',
        [[allow, { eq: [column('createdAt'), { context: 'subject' }] }]],
        `${allow}/eq`,
        'compares timestamp with string?',
    ],
    [
        'views that delegate to each other',
        [
            [allow, { visible: { view: 'document.envelope', via: ['id'] } }],
            [
                `${doc}/views/envelope/allow/0/condition`,
                { visible: { view: 'document.body', via: ['id'] } },
            ],
        ],
        // Views are walked in code-unit order, so the cycle is reported at body
        `${doc}/views/body`,
        'delegates in a cycle: document.body -> document.envelope -> document.body',
    ],
    [
        'views that delegate to each other, after a delegation that ends',
        [
            [allow, { visible: { view: 'folder.envelope', via: ['folderId'] } }],
            [
                `${doc}/views/body/allow/1/condition`,
                { visible: { view: 'document.envelope', via: ['id'] } },
            ],
            [
                `${doc}/views/envelope/allow/0/condition`,
                { visible: { view: 'document.body', via: ['id'] } },
            ],
        ],
        `${doc}/views/body`,
        'delegates in a cycle: document.body -> document.envelope -> document.body',
    ],
    // Errors inside and, or, not and comparisons name where they are
    [
        'a missing column inside and',
        [[allow, { and: [{ const: true }, { isNull: column('size') }] }]],
        `${allow}/and/1/isNull/column`,
        'document has no column "size"',
    ],
    [
        'a missing column inside or',
        [[allow, { or: [{ isNull: column('size') }, { const: true }] }]],
        `${allow}/or/0/isNull/column`,
        'document has no column "size"',
    ],
    [
        'a missing column inside not',
        [[allow, { not: { isNull: column('size') } }]],
        `${allow}/not/isNull/column`,
        'document has no column "size"',
    ],
    [
        'a missing column on the left of a comparison',
        [[allow, { eq: [column('size'), literal('x')] }]],
        `${allow}/eq/0/column`,
        'document has no column "size"',
    ],
    [
        'a missing column on the right of a comparison',
        [[allow, { eq: [literal('x'), column('size')] }]],
        `${allow}/eq/1/column`,
        'document has no column "size"',
    ],
    [
        'a type error inside and',
        [[allow, { and: [{ const: true }, { isNull: column('title') }] }]],
        `${allow}/and/1/isNull`,
        "is string, which can't be null",
    ],
    [
        'a type error inside or',
        [[allow, { or: [{ isNull: column('title') }, { const: true }] }]],
        `${allow}/or/0/isNull`,
        "is string, which can't be null",
    ],
    [
        'a type error inside not',
        [[allow, { not: { isNull: column('title') } }]],
        `${allow}/not/isNull`,
        "is string, which can't be null",
    ],
    [
        'a missing field on the left of a comparison',
        [[allow, { eq: [fact('legalHold', 'since'), literal(true)] }]],
        `${allow}/eq/0/field`,
        'fact legalHold is boolean, not a record',
    ],
    [
        'a missing field on the right of a comparison',
        [[allow, { eq: [literal(true), fact('legalHold', 'since')] }]],
        `${allow}/eq/1/field`,
        'fact legalHold is boolean, not a record',
    ],
];

suite('analyze', () => {
    suite('Rejects meaningless policies', () => {
        for (const [what, changes, path, message] of meaningless) {
            test(what, () => {
                const error = meaningError(changes);
                expect(error.kind).to.equal('meaning');
                expect(error.path).to.equal(path);
                expect(error.message).to.equal(`${path}: ${message}`);
            });
        }

        test('An implementation for a code rule the policy does not declare', () => {
            expect(meaningError([], { document: always }).message).to.equal(
                `${doc}/code: an implementation is given for undeclared code rule "business"`
            );
        });

        test('No implementation for a code rule named like an Object.prototype method', () => {
            for (const name of ['hasOwnProperty', 'isPrototypeOf', 'constructor', 'toString']) {
                for (const implementations of [{}, { document: {} }]) {
                    expect(
                        meaningError([[`${doc}/code/0`, { ...code, name }]], implementations)
                            .message
                    ).to.equal(`${doc}/code/0: no implementation is given for code rule "${name}"`);
                }
            }
        });

        test('An implementation that is not a function', () => {
            expect(
                meaningError([[`${doc}/code/0`, code]], {
                    document: { business: 'yes' },
                } as unknown as CodeImplementations).message
            ).to.equal(
                `${doc}/code/0: the implementation of code rule "business" must be a function`
            );
        });

        test('An implementation for a resource the policy does not have', () => {
            expect(meaningError([], { comment: always }).message).to.equal(
                '/resources/comment/code: an implementation is given for undeclared code rule "business"'
            );
        });
    });

    suite('Accepts', () => {
        const accepted: readonly (readonly [string, Changes])[] = [
            [
                'a number literal compared with a timestamp',
                [[allow, { lt: [literal(5), column('createdAt')] }]],
            ],
            [
                'a timestamp compared with a number literal',
                [[allow, { ge: [column('createdAt'), literal(5)] }]],
            ],
            ['two number literals', [[allow, { eq: [literal(5), literal(6)] }]]],
            [
                'a number literal in an integer set',
                [[allow, { in: [literal(5), literal([1, 2])] }]],
            ],
            ['anything in an empty set', [[allow, { in: [column('title'), literal([])] }]]],
            [
                'an empty set intersecting a set',
                [[allow, { intersects: [literal([]), fact('adminOrgs')] }]],
            ],
            [
                'a set intersecting an empty set',
                [[allow, { intersects: [literal([1]), literal([])] }]],
            ],
            [
                'eq of nullable columns',
                [[allow, { ne: [column('archivedAt'), column('createdAt')] }]],
            ],
            [
                'a number literal compared with an integer',
                [
                    [`${doc}/columns/revision`, 'integer'],
                    [allow, { eq: [literal(5), column('revision')] }],
                ],
            ],
            ['isNull of a record', [[allow, { not: { isNull: fact('share') } }]]],
            [
                'isNull of a field that is never null, of a record that can be',
                [[allow, { isNull: fact('share', 'views') }]],
            ],
            ['isNull of the subject', [[allow, { isNull: { context: 'subject' } }]]],
            ['now', [[allow, { le: [{ context: 'now' }, column('createdAt')] }]]],
            ['a constant', [[allow, { const: false }]]],
            [
                'a delegation through a nullable column',
                [[allow, { visible: { view: 'folder.envelope', via: ['folderId'] } }]],
            ],
        ];
        for (const [what, changes] of accepted) {
            test(what, () => {
                expect(
                    compile(changes).resources.get('document')?.views.get('body')?.allow
                ).to.have.length(4);
            });
        }
    });

    test('Orders tiers: viewer facts, then row facts, then delegations by name, each read only by allow rules first', () => {
        const policy = compile([
            [
                `${doc}/views/body/allow/4`,
                {
                    name: 'inFolder',
                    condition: { visible: { view: 'folder.envelope', via: ['folderId'] } },
                },
            ],
            [
                `${doc}/views/body/allow/5`,
                {
                    name: 'self',
                    condition: { visible: { view: 'document.envelope', via: ['id'] } },
                },
            ],
            // Read by an allow rule too: a deny rule reading it is enough
            [
                `${doc}/views/body/deny/2`,
                {
                    name: 'hidden',
                    condition: { not: { visible: { view: 'document.envelope', via: ['id'] } } },
                },
            ],
            [
                '/facts',
                [
                    { name: 'suspended', type: 'boolean' },
                    { name: 'memberWorkspaces', type: 'set<string>' },
                    { name: 'adminOrgs', type: 'set<string>' },
                ],
            ],
        ]);
        const tiers = policy.resources.get('document')?.tiers;
        expect(tiers?.map(entry => [entry.name, entry.readByDeny])).to.deep.equal([
            ['memberWorkspaces', false],
            ['adminOrgs', false],
            // Declared first, but a deny rule reads it
            ['suspended', true],
            ['share', false],
            ['orgAncestors', false],
            // Declared before orgAncestors
            ['legalHold', true],
            ['visible(folder.envelope, via folderId)', false],
            // Sorts first by name
            ['visible(document.envelope, via id)', true],
        ]);
        expect(tiers?.at(-1)).to.deep.equal({
            kind: 'visible',
            name: 'visible(document.envelope, via id)',
            resource: 'document',
            view: 'envelope',
            via: ['id'],
            self: true,
            readByDeny: true,
        });
        // Only facts some rule reads get a tier
        expect(policy.resources.get('attachment')?.tiers.map(entry => entry.name)).to.deep.equal([
            'visible(document.body, via documentId)',
        ]);
    });

    test('Places each rule at the tier of the last fact it reads', () => {
        const policy = compile([]);
        const shared = rule(policy, 'allow', 3);
        expect(shared?.tiers).to.deep.equal([4]);
        expect(shared?.tier).to.equal(4);
        expect([...(shared?.columns ?? [])]).to.deep.equal(['id']);
        const author = rule(policy, 'allow');
        expect(author?.tier).to.equal(0);
        expect([...(author?.columns ?? [])]).to.deep.equal(['createdBy']);
        expect(rule(policy, 'allow', 2)?.tiers).to.deep.equal([2, 5]);
        expect(rule(policy, 'allow', 2)?.reason).to.equal(null);
        expect(rule(policy, 'deny')?.reason).to.equal('legal-hold');
    });

    test('Knows which rules give the same answer on a stale copy', () => {
        const policy = compile([
            [`${doc}/facts/3`, { name: 'titleFlagged', key: ['title'], type: 'boolean' }],
            [
                `${doc}/views/body/allow/4`,
                { name: 'flagged', condition: { eq: [fact('titleFlagged'), literal(false)] } },
            ],
            [
                `${doc}/views/body/allow/5`,
                {
                    name: 'self',
                    condition: { visible: { view: 'document.envelope', via: ['id'] } },
                },
            ],
            [
                `${doc}/views/body/allow/6`,
                {
                    name: 'inFolder',
                    condition: { visible: { view: 'folder.envelope', via: ['folderId'] } },
                },
            ],
            ['/resources/attachment/columns/folderId', 'string'],
            [
                '/resources/attachment/views/content/allow/1',
                {
                    name: 'inFolder',
                    condition: { visible: { view: 'folder.envelope', via: ['folderId'] } },
                },
            ],
        ]);
        const safety = (resource: string, view: string, kind: 'allow' | 'deny') =>
            policy.resources
                .get(resource)
                ?.views.get(view)
                ?.[kind].map(compiled => [compiled.name, compiled.copySafe]);
        expect(safety('document', 'body', 'allow')).to.deep.equal([
            ['author', true],
            ['member', true],
            ['orgAdmin', true],
            ['shared', true],
            // A fact keyed by a column that can change
            ['flagged', false],
            // Another view of the same row reads columns that can change
            ['self', false],
            ['inFolder', true],
        ]);
        // A column that can change
        expect(safety('attachment', 'content', 'deny')).to.deep.equal([['malware', false]]);
        // A delegation through a column that can change
        expect(safety('attachment', 'content', 'allow')).to.deep.equal([
            ['documentBody', true],
            ['inFolder', false],
        ]);
    });

    test('Tells a delegation to the same row from one to another row, and needs every key column immutable', () => {
        const policy = compile([
            [
                '/resources/slot',
                {
                    key: ['roomId', 'day'],
                    columns: { roomId: 'string', day: 'integer', nextDay: 'integer' },
                    immutable: [],
                    facts: [{ name: 'nextFrozen', key: ['roomId', 'nextDay'], type: 'boolean' }],
                    code: [],
                    views: {
                        main: {
                            columns: ['roomId', 'day'],
                            boundary: [],
                            allow: [
                                {
                                    name: 'open',
                                    condition: { eq: [fact('nextFrozen'), literal(false)] },
                                },
                                {
                                    name: 'same',
                                    condition: {
                                        visible: { view: 'slot.peek', via: ['roomId', 'day'] },
                                    },
                                },
                            ],
                            deny: [
                                {
                                    name: 'next',
                                    condition: {
                                        visible: { view: 'slot.peek', via: ['roomId', 'nextDay'] },
                                    },
                                },
                            ],
                        },
                        peek: { columns: ['roomId', 'day'], allow: [], deny: [], boundary: [] },
                    },
                },
            ],
            // Another resource, through a column named like this one's key
            [
                `${doc}/views/envelope/deny/1`,
                {
                    name: 'attached',
                    condition: { visible: { view: 'attachment.content', via: ['id'] } },
                },
            ],
        ]);
        const main = policy.resources.get('slot')?.views.get('main');
        // The key columns are immutable, but nextDay is not
        expect(main?.allow.map(compiled => [compiled.name, compiled.copySafe])).to.deep.equal([
            ['open', false],
            ['same', false],
        ]);
        expect(main?.deny.map(compiled => [compiled.name, compiled.copySafe])).to.deep.equal([
            ['next', false],
        ]);
        // A delegation to the same row needs no loader
        expect(policy.required.loaders).to.deep.equal(['attachment', 'slot']);
        expect(
            compile([
                [
                    `${doc}/views/envelope/deny/1`,
                    {
                        name: 'self',
                        condition: { visible: { view: 'document.body', via: ['id'] } },
                    },
                ],
            ]).required.loaders
        ).to.deep.equal([]);
    });

    test('Marks a rule with a code rule anywhere in it', () => {
        const policy = compile(
            [
                [`${doc}/code/0`, code],
                [allow, { or: [{ const: false }, { code: 'business' }] }],
                [`${doc}/views/body/allow/1/condition`, { not: { code: 'business' } }],
            ],
            { document: always }
        );
        expect(rule(policy, 'allow')?.code).to.equal(true);
        expect(rule(policy, 'allow', 1)?.code).to.equal(true);
        expect(rule(policy, 'allow', 2)?.code).to.equal(false);
    });

    test('Requires a source for everything a deny rule reads', () => {
        const policy = compile([
            [
                `${doc}/views/envelope/deny/1`,
                { name: 'held', condition: { eq: [fact('legalHold'), literal(true)] } },
            ],
            [
                `${doc}/views/envelope/deny/2`,
                { name: 'shared', condition: { not: { isNull: fact('share') } } },
            ],
            [
                '/resources/attachment/views/content/deny/1',
                {
                    name: 'inFolder',
                    condition: { visible: { view: 'document.envelope', via: ['documentId'] } },
                },
            ],
            [
                '/resources/attachment/views/preview',
                {
                    columns: ['id'],
                    allow: [],
                    boundary: [],
                    deny: [
                        {
                            name: 'self',
                            condition: { visible: { view: 'attachment.content', via: ['id'] } },
                        },
                    ],
                },
            ],
        ]);
        expect(policy.required.viewerFacts).to.deep.equal(['suspended']);
        // In declaration order
        expect([...policy.required.rowFacts]).to.deep.equal([['document', ['share', 'legalHold']]]);
        expect(policy.required.loaders).to.deep.equal(['document']);
    });

    test('Lists delegations, including those of boundary rules, and their depth', () => {
        const policy = compile([]);
        // Resources in code-unit order, whatever order the document lists them in
        expect(policy.delegations).to.deep.equal([
            { from: 'attachment.content', to: 'document.body' },
            { from: 'document.envelope', to: 'folder.envelope' },
        ]);
        expect(policy.delegationDepth).to.equal(1);
        expect(
            compile([[allow, { visible: { view: 'document.envelope', via: ['id'] } }]])
                .delegationDepth
        ).to.equal(3);
    });

    test('Compiles code rules', () => {
        const isBusiness = (): boolean => true;
        const policy = compile(
            [
                [`${doc}/code/0`, code],
                [`${doc}/facts/3`, { name: 'pinned', key: ['id'], type: 'boolean' }],
                [`${doc}/code/1`, { name: 'unused', columns: [], facts: ['pinned'] }],
                [allow, { and: [{ not: { code: 'business' } }, { const: true }] }],
            ],
            { document: { business: isBusiness, unused: isBusiness } }
        );
        const resource = policy.resources.get('document');
        expect(resource?.code.get('business')).to.deep.equal({
            resource: 'document',
            name: 'business',
            columns: ['title'],
            facts: [{ name: 'share', tier: 4 }],
            implementation: isBusiness,
        });
        // A code rule no rule uses loads nothing
        expect(resource?.code.get('unused')?.facts).to.deep.equal([{ name: 'pinned', tier: 0 }]);
        const compiled = rule(policy, 'allow');
        expect(compiled?.code).to.equal(true);
        expect(compiled?.copySafe).to.equal(false);
        expect([...(compiled?.columns ?? [])]).to.deep.equal(['title', 'id']);
        expect(rule(policy, 'allow', 1)?.code).to.equal(false);
    });

    test('Reads the columns of every kind of condition', () => {
        const policy = compile([
            [`${doc}/columns/tags`, 'set<string>'],
            [
                deny,
                {
                    or: [
                        { in: [column('title'), literal(['a'])] },
                        { in: [literal('a'), fact('memberWorkspaces')] },
                        { isNull: column('archivedAt') },
                        { intersects: [literal(['a']), fact('adminOrgs')] },
                        { intersects: [column('tags'), fact('adminOrgs')] },
                        { not: { const: true } },
                        { lt: [literal(1), column('createdAt')] },
                    ],
                },
            ],
        ]);
        expect([...(rule(policy, 'deny')?.columns ?? [])]).to.deep.equal([
            'title',
            'archivedAt',
            'tags',
            'createdAt',
        ]);
    });
});
