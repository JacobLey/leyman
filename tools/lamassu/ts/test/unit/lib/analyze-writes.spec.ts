import type { CodeImplementations, CompiledPolicy } from '#internal/lib/analyze.js';
import type { Env } from '#internal/lib/evaluate.js';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { analyze } from '#internal/lib/analyze.js';
import { describeCompiled } from '#internal/lib/describe.js';
import { checkShape } from '#internal/lib/document.js';
import { LamassuPolicyError, LamassuUsageError } from '#internal/lib/errors.js';
import { evaluate } from '#internal/lib/evaluate.js';
import { closeScope, createGate, definePolicy } from '#internal/lib/policy.js';
import { copyDocument } from '#test/helpers/domain.js';
import { setAt } from '#test/helpers/pointer.js';
import { writesDocument } from '#test/helpers/writes-domain.js';

type Changes = readonly (readonly [pointer: string, value: unknown])[];

const compile = (changes: Changes, implementations: CodeImplementations = {}): CompiledPolicy => {
    let document = copyDocument(writesDocument);
    for (const [pointer, value] of changes) {
        document = setAt(document, pointer, value);
    }
    return analyze(checkShape(document), implementations);
};

const meaningError = (changes: Changes): LamassuPolicyError => {
    try {
        compile(changes);
    } catch (error) {
        if (error instanceof LamassuPolicyError) {
            return error;
        }
        throw error;
    }
    throw new Error('analyze accepted the document');
};

const writes = '/resources/document/writes';
const shareWrites = '/resources/share/writes';
const rules = (condition: unknown): { allow: unknown[]; deny: unknown[] } => ({
    allow: [{ name: 'x', condition }],
    deny: [],
});

// [what, changes, pointer of the error, message]
const meaningless: readonly (readonly [string, Changes, string, string])[] = [
    [
        'a target that is not a view',
        [[`${writes}/target`, 'summary']],
        `${writes}/target`,
        'document has no view "summary"',
    ],
    [
        'a reference to a missing column',
        [[`${writes}/references/parentId`, rules({ const: true })]],
        `${writes}/references/parentId`,
        'document has no column "parentId"',
    ],
    [
        'a reference that is a set',
        [
            ['/resources/document/columns/tags', 'set<string>'],
            [`${writes}/groups/content/columns/3`, 'tags'],
            [`${writes}/references/tags`, rules({ const: true })],
        ],
        `${writes}/references/tags`,
        'a foreign key is a scalar, and tags is a set',
    ],
    [
        'a group column that does not exist',
        [[`${writes}/groups/content/columns/3`, 'summary']],
        `${writes}/groups/content/columns/3`,
        'document has no column "summary"',
    ],
    [
        'a group with an immutable column',
        [[`${writes}/groups/content/columns/3`, 'createdBy']],
        `${writes}/groups/content/columns/3`,
        'createdBy is immutable, so no update changes it',
    ],
    [
        'a group with a key column',
        [[`${writes}/groups/content/columns/3`, 'id']],
        `${writes}/groups/content/columns/3`,
        'id is immutable, so no update changes it',
    ],
    [
        'a column in two groups',
        [[`${writes}/groups/placement/columns/1`, 'title']],
        `${writes}/groups/placement/columns/1`,
        'title is already in group content',
    ],
    [
        'a transition table over two columns',
        [
            ['/resources/document/columns/rank', 'integer'],
            [`${writes}/groups/status/columns/1`, 'rank'],
        ],
        `${writes}/groups/status/columns`,
        'a transition table is over exactly one column',
    ],
    [
        'a transition table over a nullable column',
        [
            [`${writes}/groups/status/columns/0`, 'folderId'],
            [`${writes}/groups/placement/columns/0`, 'status'],
        ],
        `${writes}/groups/status/columns/0`,
        "a transition table's column is a string, integer or boolean that isn't nullable, not string?",
    ],
    [
        'a transition table over a timestamp',
        [
            ['/resources/document/columns/dueAt', 'timestamp'],
            [`${writes}/groups/content/columns/3`, 'status'],
            [`${writes}/groups/status/columns/0`, 'dueAt'],
        ],
        `${writes}/groups/status/columns/0`,
        "a transition table's column is a string, integer or boolean that isn't nullable, not timestamp",
    ],
    [
        'a transition from a value of another type',
        [[`${writes}/groups/status/transitions/1/from`, 1]],
        `${writes}/groups/status/transitions/1/from`,
        'must be a string, as status is',
    ],
    [
        'a transition to a value of another type',
        [[`${writes}/groups/status/transitions/0/to`, true]],
        `${writes}/groups/status/transitions/0/to`,
        'must be a string, as status is',
    ],
    [
        'a transition to the same value',
        [[`${writes}/groups/status/transitions/2/to`, 'published']],
        `${writes}/groups/status/transitions/2`,
        'a transition changes the value',
    ],
    [
        'a transition listed twice',
        [[`${writes}/groups/status/transitions/2/to`, 'archived']],
        `${writes}/groups/status/transitions/2`,
        'the transition ["published","archived"] is listed twice',
    ],
    [
        'a mutable column left out of every group',
        [[`${writes}/groups/content/columns`, ['title', 'body']]],
        `${writes}/groups`,
        "archivedAt isn't immutable, so it must be in a group",
    ],
    [
        'an op named create',
        [[`${writes}/ops/create`, { groups: ['content'], after: { keepsVisible: 'body' } }]],
        `${writes}/ops/create`,
        '"create" is reserved: create, delete and upsert aren\'t named updates',
    ],
    [
        'an op named delete',
        [[`${writes}/ops/delete`, { groups: ['content'], after: { keepsVisible: 'body' } }]],
        `${writes}/ops/delete`,
        '"delete" is reserved: create, delete and upsert aren\'t named updates',
    ],
    [
        'an op named upsert',
        [[`${writes}/ops/upsert`, { groups: ['content'], after: { keepsVisible: 'body' } }]],
        `${writes}/ops/upsert`,
        '"upsert" is reserved: create, delete and upsert aren\'t named updates',
    ],
    [
        'a view named create',
        [
            [
                '/resources/document/views/create',
                { columns: ['id'], allow: [], deny: [], boundary: [] },
            ],
        ],
        writes,
        'document has a view named "create", and ops share the scope\'s names',
    ],
    [
        'a transition table over a set',
        [
            ['/resources/document/columns/tags', 'set<string>'],
            [`${writes}/groups/status/columns/0`, 'tags'],
        ],
        `${writes}/groups/status/columns/0`,
        "a transition table's column is a string, integer or boolean that isn't nullable, not set<string>",
    ],
    [
        'a transition from a boolean, over integers',
        [
            ['/resources/document/columns/status', 'integer'],
            [`${writes}/groups/content/rules/deny`, []],
            [
                `${writes}/groups/status/transitions`,
                [{ from: true, to: 1, rules: rules({ const: true }) }],
            ],
        ],
        `${writes}/groups/status/transitions/0/from`,
        'must be a integer, as status is',
    ],
    [
        'a transition from an integer, over booleans',
        [
            ['/resources/document/columns/status', 'boolean'],
            [`${writes}/groups/content/rules/deny`, []],
            [
                `${writes}/groups/status/transitions`,
                [{ from: 0, to: true, rules: rules({ const: true }) }],
            ],
        ],
        `${writes}/groups/status/transitions/0/from`,
        'must be a boolean, as status is',
    ],
    [
        'an op named like a view',
        [[`${writes}/ops/body`, { groups: ['content'], after: { keepsVisible: 'body' } }]],
        `${writes}/ops/body`,
        'document has a view named "body", and ops share the scope\'s names',
    ],
    [
        'an op with a missing group',
        [[`${writes}/ops/edit/groups/1`, 'tags']],
        `${writes}/ops/edit/groups/1`,
        'document has no group "tags"',
    ],
    [
        'an op that must read a missing view',
        [[`${writes}/ops/edit/after`, { keepsVisible: 'summary' }]],
        `${writes}/ops/edit/after/keepsVisible`,
        'document has no view "summary"',
    ],
    [
        'a create that must read a missing view',
        [[`${writes}/create/after`, { keepsVisible: 'summary' }]],
        `${writes}/create/after/keepsVisible`,
        'document has no view "summary"',
    ],
    [
        'a view named delete',
        [
            [
                '/resources/document/views/delete',
                { columns: ['id'], allow: [], deny: [], boundary: [] },
            ],
        ],
        writes,
        'document has a view named "delete", and ops share the scope\'s names',
    ],
    [
        'an upsert scoped by a column outside the key',
        [[`${shareWrites}/upsert/scopedBy`, 'grantedBy']],
        `${shareWrites}/upsert/scopedBy`,
        "grantedBy isn't a key column of share",
    ],
    [
        'an upsert scoped by a key column without a reference rule',
        [[`${shareWrites}/upsert/scopedBy`, 'grantee']],
        `${shareWrites}/upsert/scopedBy`,
        'grantee has no reference rule',
    ],
    [
        'a deny rule name used twice in a rule set',
        [[`${writes}/update/deny/1`, { name: 'legalHold', condition: { const: true } }]],
        `${writes}/update/deny/1/name`,
        'Deny rule "legalHold" is declared twice',
    ],
    [
        'an allow rule name used twice in a rule set',
        [[`${writes}/update/allow/1`, { name: 'author', condition: { const: true } }]],
        `${writes}/update/allow/1/name`,
        'Allow rule "author" is declared twice',
    ],
    [
        'after in a reference rule',
        [[`${writes}/references/folderId`, rules({ isNull: { after: 'folderId' } })]],
        `${writes}/references/folderId/allow/0/condition/isNull`,
        'only the rules of an update that see the change (update, a group\'s rules or transitions) read "after"',
    ],
    [
        'after in a move',
        [[`${writes}/groups/placement/enter`, rules({ isNull: { after: 'folderId' } })]],
        `${writes}/groups/placement/enter/allow/0/condition/isNull`,
        'only the rules of an update that see the change (update, a group\'s rules or transitions) read "after"',
    ],
    [
        'after in leaving a move',
        [[`${writes}/groups/placement/leave`, rules({ isNull: { after: 'folderId' } })]],
        `${writes}/groups/placement/leave/allow/0/condition/isNull`,
        'only the rules of an update that see the change (update, a group\'s rules or transitions) read "after"',
    ],
    [
        'after in a delete rule',
        [[`${writes}/delete`, rules({ not: { isNull: { after: 'folderId' } } })]],
        `${writes}/delete/allow/0/condition/not/isNull`,
        'only the rules of an update that see the change (update, a group\'s rules or transitions) read "after"',
    ],
    [
        'after in a view',
        [
            [
                '/resources/document/views/body/allow/0/condition',
                { and: [{ isNull: { after: 'folderId' } }] },
            ],
        ],
        '/resources/document/views/body/allow/0/condition/and/0/isNull',
        'only the rules of an update that see the change (update, a group\'s rules or transitions) read "after"',
    ],
    [
        'after of a missing column',
        [[`${writes}/update`, rules({ isNull: { after: 'summary' } })]],
        `${writes}/update/allow/0/condition/isNull/after`,
        'document has no column "summary"',
    ],
    [
        'a write rule that reads a missing fact',
        [[`${writes}/create/rules`, rules({ eq: [{ fact: 'quota' }, { literal: 1 }] })]],
        `${writes}/create/rules/allow/0/condition/eq/0/fact`,
        'document has no fact "quota"',
    ],
    [
        'a write rule that does not type-check',
        [[`${writes}/update`, rules({ eq: [{ after: 'title' }, { literal: 1 }] })]],
        `${writes}/update/allow/0/condition/eq`,
        'compares string with integer',
    ],
];

suite('analyze writes', () => {
    for (const [what, changes, path, message] of meaningless) {
        test(`rejects ${what}`, () => {
            const error = meaningError(changes);
            expect(error.kind).to.equal('meaning');
            expect(error.path).to.equal(path);
            expect(error.message).to.equal(`${path}: ${message}`);
        });
    }

    test('accepts the example domain', () => {
        const policy = compile([]);
        expect(policy.resources.get('folder')!.writes).to.equal(null);
        const writesOf = policy.resources.get('document')!.writes!;
        expect(writesOf.target.name).to.equal('envelope');
        expect(writesOf.ops.keys().toArray()).to.deep.equal([
            'create',
            'delete',
            'edit',
            'handOff',
            'move',
            'publish',
        ]);
        expect(writesOf.upsert).to.equal(null);
        expect(policy.resources.get('share')!.writes!.upsert).to.equal('documentId');
    });

    test('compiles transitions over integers and booleans, whose rules read after', () => {
        for (const [type, from, to] of [
            ['integer', 0, 1],
            ['boolean', false, true],
        ] as const) {
            const { groups } = compile([
                ['/resources/document/columns/status', type],
                [`${writes}/groups/content/rules/deny`, []],
                [`${writes}/create/rules/deny`, []],
                [
                    `${writes}/groups/status/transitions`,
                    [{ from, to, rules: rules({ eq: [{ after: 'status' }, { literal: to }] }) }],
                ],
            ]).resources.get('document')!.writes!;
            const status = groups.get('status')!;
            expect(status.kind === 'transitions' && status.pairs.keys().toArray()).to.deep.equal([
                JSON.stringify([from, to]),
            ]);
        }
    });

    test('compiles each kind of group', () => {
        const { groups } = compile([]).resources.get('document')!.writes!;
        const content = groups.get('content')!;
        const placement = groups.get('placement')!;
        const status = groups.get('status')!;
        expect(content.kind).to.equal('rules');
        expect(content.kind === 'rules' && content.rules.deny.map(rule => rule.name)).to.deep.equal(
            ['archived']
        );
        expect(placement.kind === 'move' && placement.leave.allow[0]!.name).to.equal('seesFolder');
        expect(placement.kind === 'move' && placement.enter.allow[0]!.name).to.equal('member');
        expect(status.kind === 'transitions' && status.pairs.keys().toArray()).to.deep.equal([
            '["draft","published"]',
            '["published","archived"]',
            '["published","draft"]',
        ]);
    });

    test('gives each op its columns and the views it reads', () => {
        const { ops } = compile([]).resources.get('document')!.writes!;
        const summary = Object.fromEntries(
            [...ops].map(([name, op]) => [
                name,
                { id: op.id, columns: [...op.columns], views: op.views, after: op.after },
            ])
        );
        expect(summary.edit).to.deep.equal({
            id: 'document.edit',
            columns: ['title', 'body', 'archivedAt'],
            views: ['document.envelope'],
            after: ops.get('edit')!.after,
        });
        const editAfter = ops.get('edit')!.after!;
        expect('keepsVisible' in editAfter && editAfter.keepsVisible.id).to.equal(
            'document.envelope'
        );
        expect(summary.move!.views).to.deep.equal(['document.envelope', 'folder.envelope']);
        expect(summary.handOff!.views).to.deep.equal(['document.envelope', 'folder.envelope']);
        expect(summary.handOff!.after).to.deep.equal({
            mayLoseVisibility: 'filing it where the writer may not see it',
        });
        expect(summary.create!.views).to.deep.equal(['document.envelope', 'folder.envelope']);
        expect(summary.delete).to.deep.equal({
            id: 'document.delete',
            columns: [],
            views: ['document.envelope'],
            after: null,
        });
        const shareOps = compile([]).resources.get('share')!.writes!.ops;
        expect(shareOps.get('regrant')!.views).to.deep.equal([
            'share.entry',
            'document.body',
            'document.envelope',
        ]);
        expect(shareOps.get('create')!.views).to.deep.equal(['document.body', 'document.envelope']);
    });

    test("reads the views of a move's leave and enter, its references, and the delete rules", () => {
        const seesBody = rules({ visible: { view: 'document.body', via: ['id'] } });
        const { ops } = compile([
            [`${writes}/groups/placement/leave`, seesBody],
            [`${writes}/delete`, seesBody],
        ]).resources.get('document')!.writes!;
        expect(ops.get('move')!.views).to.deep.equal([
            'document.envelope',
            'document.body',
            'folder.envelope',
        ]);
        expect(ops.get('delete')!.views).to.deep.equal(['document.envelope', 'document.body']);
    });

    test("lists an op's groups in name order", () => {
        const { ops } = compile([
            [`${writes}/ops/edit/groups`, ['status', 'content']],
        ]).resources.get('document')!.writes!;
        expect(ops.get('edit')!.groups.map(group => group.name)).to.deep.equal([
            'content',
            'status',
        ]);
    });

    test("loads what only write rules read after the resource's own tiers", () => {
        const policy = compile([
            ['/facts/3', { name: 'quota', type: 'integer' }],
            ['/resources/document/facts/3', { name: 'locked', key: ['id'], type: 'boolean' }],
            [
                `${writes}/update/deny/2`,
                { name: 'locked', condition: { eq: [{ fact: 'locked' }, { literal: true }] } },
            ],
            [
                `${writes}/create/rules/allow/1`,
                { name: 'quota', condition: { gt: [{ fact: 'quota' }, { literal: 0 }] } },
            ],
        ]);
        const document = policy.resources.get('document')!;
        const extra = document.writes!.tiers.slice(document.tiers.length);
        expect(extra.map(entry => [entry.name, entry.readByDeny])).to.deep.equal([
            ['quota', false],
            ['locked', true],
        ]);
        expect(policy.required.rowFacts.get('document')).to.deep.equal(['legalHold', 'locked']);
        expect(policy.required.viewerFacts).not.to.include('quota');
    });

    test('requires the sources of write deny rules', () => {
        const policy = compile([]);
        expect(policy.required.loaders).to.deep.equal(['document']);
        expect(policy.required.rowFacts.get('document')).to.deep.equal(['legalHold']);
    });

    test('compiles code rules of write rules against the write tiers', () => {
        const policy = compile(
            [
                ['/resources/document/facts/3', { name: 'locked', key: ['id'], type: 'boolean' }],
                [
                    '/resources/document/code/0',
                    { name: 'isLocked', columns: ['id'], facts: ['locked'] },
                ],
                [`${writes}/update/deny/2`, { name: 'locked', condition: { code: 'isLocked' } }],
            ],
            { document: { isLocked: () => false } }
        );
        const document = policy.resources.get('document')!;
        const rule = document.writes!.update.deny[2]!;
        const locked = document.writes!.tiers.findIndex(entry => entry.name === 'locked') + 1;
        expect(rule.code).to.equal(true);
        expect(rule.tiers).to.deep.equal([locked]);
        expect(document.code.get('isLocked')!.facts).to.deep.equal([{ name: 'locked', tier: 0 }]);
    });
});

suite('writes in descriptions and scopes', () => {
    test('Describes the tiers only writes load and what each op reads', () => {
        const description = describeCompiled(compile([]));
        // eslint-disable-next-line unicorn/prefer-structured-clone -- the JSON round trip is the assertion
        expect(JSON.parse(JSON.stringify(description))).to.deep.equal(description);
        expect(description.resources.folder).to.not.have.property('writes');
        expect(description.resources.document!.writes).to.deep.equal({
            tiers: [],
            ops: {
                create: { columns: [], views: ['document.envelope', 'folder.envelope'] },
                delete: { columns: [], views: ['document.envelope'] },
                edit: { columns: ['title', 'body', 'archivedAt'], views: ['document.envelope'] },
                handOff: {
                    columns: ['folderId'],
                    views: ['document.envelope', 'folder.envelope'],
                    mayLoseVisibility: 'filing it where the writer may not see it',
                },
                move: { columns: ['folderId'], views: ['document.envelope', 'folder.envelope'] },
                publish: { columns: ['status'], views: ['document.envelope'] },
            },
        });
        expect(description.resources.share!.writes!.tiers).to.deep.equal([
            {
                tier: 1,
                kind: 'visible',
                name: 'visible(document.body, via documentId)',
                view: 'document.body',
                via: ['documentId'],
                self: false,
                readByDeny: true,
            },
            {
                tier: 2,
                kind: 'visible',
                name: 'visible(document.envelope, via documentId)',
                view: 'document.envelope',
                via: ['documentId'],
                self: false,
                readByDeny: true,
            },
        ]);
    });

    test('Lets a scope name write ops, and closes it over the views they read', () => {
        const policy = definePolicy(writesDocument);
        expect(closeScope(policy, ['share.regrant'])).to.deep.equal([
            'share.regrant',
            'share.entry',
            'document.body',
            'document.envelope',
            'folder.envelope',
        ]);
        expect(closeScope(policy, ['document.delete'])).to.deep.equal([
            'document.delete',
            'document.envelope',
            'folder.envelope',
        ]);
        expect(() =>
            createGate(policy, {
                principal: {
                    kind: 'delegated',
                    user: 'ada',
                    agent: 'bot',
                    scope: ['document.edit', 'share.create', 'document.envelope'] as never,
                },
                now: 0,
                sources: {
                    facts: { suspended: () => false },
                    resources: { document: { load: () => [], facts: { legalHold: () => [] } } },
                },
                audit: () => {},
            })
        ).to.not.throw();
        for (const id of ['document.upsert', 'folder.create', 'share.edit']) {
            expect(() => closeScope(policy, [id as never])).to.throw(
                LamassuUsageError,
                `${JSON.stringify(id)} isn't a view or write op of the policy`
            );
        }
    });
});

suite('after', () => {
    test('Reads the value after an update, where the row reads it as it is', () => {
        const policy = compile([
            [
                `${writes}/update/allow/3`,
                {
                    name: 'retitled',
                    condition: { ne: [{ column: 'title' }, { after: 'title' }] },
                },
            ],
        ]);
        const rule = policy.resources.get('document')!.writes!.update.allow[3]!;
        expect([...rule.columns]).to.deep.equal(['title']);
        const env = (after: string): Env => ({
            row: { title: 'Plan' },
            after: { title: after },
            now: 0,
            subject: 'ada',
            rawRow: {},
            fact: () => {},
            onCode: () => {},
        });
        expect(evaluate(rule.condition, env('Plan'))).to.equal(false);
        expect(evaluate(rule.condition, env('Plan B'))).to.equal(true);
    });
});
