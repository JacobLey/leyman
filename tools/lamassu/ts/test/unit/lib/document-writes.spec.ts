import type { Context } from 'mocha';
import { Ajv2020 } from 'ajv/dist/2020.js';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { checkShape } from '#internal/lib/document.js';
import { LamassuPolicyError } from '#internal/lib/errors.js';
import { policySchema } from '#internal/policy-schema.js';
import { copyDocument } from '#test/helpers/domain.js';
import { pointers, setAt } from '#test/helpers/pointer.js';
import { writesDocument } from '#test/helpers/writes-domain.js';

const ajv = new Ajv2020({ strict: true });
const validate = ajv.compile(policySchema.toJSON());

const shapeError = (value: unknown): LamassuPolicyError | null => {
    try {
        checkShape(value);
        return null;
    } catch (error) {
        if (error instanceof LamassuPolicyError) {
            return error;
        }
        throw error;
    }
};

const writes = '/resources/document/writes';
const ruleSet = { allow: [], deny: [] };

// Each change breaks the shape at the pointer given: [what, pointer to change, new value, pointer of the error]
const invalid: readonly (readonly [string, string, unknown, string])[] = [
    ['writes that are not an object', writes, [], writes],
    ['writes without a target', `${writes}/target`, undefined, writes],
    ['writes with an unknown key', `${writes}/insert`, ruleSet, writes],
    ['a target that is not a name', `${writes}/target`, 'a.b', `${writes}/target`],
    ['a reference on a bad name', `${writes}/references/1x`, ruleSet, `${writes}/references/1x`],
    ['a rule set without deny', `${writes}/update/deny`, undefined, `${writes}/update`],
    ['a rule set with boundary rules', `${writes}/update/boundary`, [], `${writes}/update`],
    ['rule set rules that are not a list', `${writes}/delete/allow`, {}, `${writes}/delete/allow`],
    [
        'a group without columns',
        `${writes}/groups/content/columns`,
        undefined,
        `${writes}/groups/content`,
    ],
    [
        'a group with no columns',
        `${writes}/groups/content/columns`,
        [],
        `${writes}/groups/content/columns`,
    ],
    [
        'a group without rules',
        `${writes}/groups/content/rules`,
        undefined,
        `${writes}/groups/content`,
    ],
    [
        'a group with both rules and transitions',
        `${writes}/groups/status/rules`,
        ruleSet,
        `${writes}/groups/status`,
    ],
    [
        'a move without enter',
        `${writes}/groups/placement/enter`,
        undefined,
        `${writes}/groups/placement`,
    ],
    [
        'a group with only enter',
        `${writes}/groups/content`,
        { columns: ['title'], enter: ruleSet },
        `${writes}/groups/content`,
    ],
    [
        'an empty transition table',
        `${writes}/groups/status/transitions`,
        [],
        `${writes}/groups/status/transitions`,
    ],
    [
        'transitions that are not a list',
        `${writes}/groups/status/transitions`,
        {},
        `${writes}/groups/status/transitions`,
    ],
    [
        'a transition from null',
        `${writes}/groups/status/transitions/0/from`,
        null,
        `${writes}/groups/status/transitions/0/from`,
    ],
    [
        'a transition from a lone surrogate',
        `${writes}/groups/status/transitions/0/from`,
        '\u{DFFF}',
        `${writes}/groups/status/transitions/0/from`,
    ],
    [
        'a transition to a float',
        `${writes}/groups/status/transitions/0/to`,
        1.5,
        `${writes}/groups/status/transitions/0/to`,
    ],
    [
        'a transition without rules',
        `${writes}/groups/status/transitions/0/rules`,
        undefined,
        `${writes}/groups/status/transitions/0`,
    ],
    ['a create without after', `${writes}/create/after`, undefined, `${writes}/create`],
    ['an after of neither form', `${writes}/create/after`, {}, `${writes}/create/after`],
    [
        'an after of both forms',
        `${writes}/create/after`,
        { keepsVisible: 'body', mayLoseVisibility: 'x' },
        `${writes}/create/after`,
    ],
    [
        'a blank reason to lose visibility',
        `${writes}/ops/handOff/after/mayLoseVisibility`,
        ' ',
        `${writes}/ops/handOff/after/mayLoseVisibility`,
    ],
    [
        'a reason to lose visibility with a lone surrogate',
        `${writes}/ops/handOff/after/mayLoseVisibility`,
        'handed \u{D800} off',
        `${writes}/ops/handOff/after/mayLoseVisibility`,
    ],
    [
        'a must-read that is not a name',
        `${writes}/ops/edit/after/keepsVisible`,
        1,
        `${writes}/ops/edit/after/keepsVisible`,
    ],
    ['an op with no groups', `${writes}/ops/edit/groups`, [], `${writes}/ops/edit/groups`],
    [
        'an op naming a group twice',
        `${writes}/ops/edit/groups`,
        ['content', 'content'],
        `${writes}/ops/edit/groups`,
    ],
    ['an op with an unknown key', `${writes}/ops/edit/human`, true, `${writes}/ops/edit`],
    ['an upsert without scopedBy', `${writes}/upsert`, {}, `${writes}/upsert`],
    [
        'an upsert scoped by a bad name',
        `${writes}/upsert`,
        { scopedBy: '' },
        `${writes}/upsert/scopedBy`,
    ],
    [
        'an after operand that is not a name',
        `${writes}/update/allow/0/condition`,
        { isNull: { after: 3 } },
        `${writes}/update/allow/0/condition/isNull/after`,
    ],
    [
        'an after operand with a field',
        `${writes}/update/allow/0/condition`,
        { isNull: { after: 'title', field: 'x' } },
        `${writes}/update/allow/0/condition/isNull`,
    ],
    ['deny rules that are not a list', `${writes}/update/deny`, {}, `${writes}/update/deny`],
    [
        "a reference's rules that are not a list",
        `${writes}/references/folderId/allow`,
        {},
        `${writes}/references/folderId/allow`,
    ],
    ['groups that are not an object', `${writes}/groups`, [], `${writes}/groups`],
    [
        "a group's rules that are not a list",
        `${writes}/groups/content/rules/allow`,
        {},
        `${writes}/groups/content/rules/allow`,
    ],
    [
        'leave rules that are not a list',
        `${writes}/groups/placement/leave/allow`,
        {},
        `${writes}/groups/placement/leave/allow`,
    ],
    [
        'enter rules that are not a list',
        `${writes}/groups/placement/enter/allow`,
        {},
        `${writes}/groups/placement/enter/allow`,
    ],
    [
        "a transition's rules that are not a list",
        `${writes}/groups/status/transitions/0/rules/allow`,
        {},
        `${writes}/groups/status/transitions/0/rules/allow`,
    ],
    [
        "create's rules that are not a list",
        `${writes}/create/rules/allow`,
        {},
        `${writes}/create/rules/allow`,
    ],
    ['ops that are not an object', `${writes}/ops`, [], `${writes}/ops`],
];

// Each change breaks the shape at the pointer given, with the message given: [what, pointer, new value, message]
const messages: readonly (readonly [string, string, unknown, string])[] = [
    [
        'a group with only leave',
        `${writes}/groups/content`,
        { columns: ['title'], leave: ruleSet },
        `${writes}/groups/content: must have "enter"`,
    ],
    [
        'a group with only enter',
        `${writes}/groups/content`,
        { columns: ['title'], enter: ruleSet },
        `${writes}/groups/content: must have "leave"`,
    ],
    [
        'an empty transition table',
        `${writes}/groups/status/transitions`,
        [],
        `${writes}/groups/status/transitions: must hold at least 1 transition`,
    ],
    [
        'a transition from null',
        `${writes}/groups/status/transitions/0/from`,
        null,
        `${writes}/groups/status/transitions/0/from: must be a string, a safe integer or a boolean`,
    ],
    [
        'a blank reason to lose visibility',
        `${writes}/ops/handOff/after/mayLoseVisibility`,
        '',
        `${writes}/ops/handOff/after/mayLoseVisibility: must be a non-blank string: why the writer may lose sight of the row`,
    ],
    [
        'an operand of no kind',
        `${writes}/update/allow/0/condition`,
        { isNull: {} },
        `${writes}/update/allow/0/condition/isNull: must have one of "column", "after", "fact", "context" or "literal"`,
    ],
];

suite('checkShape of writes', () => {
    test('Accepts the example policy with writes', () => {
        expect(checkShape(writesDocument)).to.equal(writesDocument);
        expect(validate(writesDocument)).to.equal(true);
    });

    for (const [what, pointer, value, errorAt] of invalid) {
        test(`Rejects ${what}, as the JSON Schema does`, () => {
            const document = setAt(copyDocument(writesDocument), pointer, value);
            const error = shapeError(document);
            expect(error?.kind).to.equal('shape');
            expect(error?.path).to.equal(errorAt);
            expect(validate(document)).to.equal(false);
        });
    }

    for (const [what, pointer, value, message] of messages) {
        test(`Explains why it rejects ${what}`, () => {
            const document = setAt(copyDocument(writesDocument), pointer, value);
            expect(shapeError(document)?.message).to.equal(message);
        });
    }

    test('Accepts an upsert, integer and boolean transitions, as the JSON Schema does', () => {
        let document = setAt(copyDocument(writesDocument), `${writes}/upsert`, { scopedBy: 'id' });
        document = setAt(document, `${writes}/groups/status/transitions/0/from`, 1);
        document = setAt(document, `${writes}/groups/status/transitions/0/to`, false);
        expect(shapeError(document)).to.equal(null);
        expect(validate(document)).to.equal(true);
    });

    test('Agrees with the JSON Schema on any one change to the writes of a valid document', async function (this: Context) {
        // Hundreds of random cases: about 1.5s in CI, where the 2s default left no margin
        this.timeout(10_000);
        const names = ['id', 'title', 'content', 'envelope', 'draft', '1x', '', ' \u{85}'];
        const keys = [
            'target',
            'references',
            'groups',
            'create',
            'update',
            'delete',
            'ops',
            'upsert',
            'scopedBy',
            'allow',
            'deny',
            'boundary',
            'columns',
            'rules',
            'transitions',
            'from',
            'to',
            'leave',
            'enter',
            'after',
            'keepsVisible',
            'mayLoseVisibility',
            'name',
            'condition',
            'const',
            'column',
        ];
        const value = fc.letrec<{ value: unknown }>(tie => ({
            value: fc.oneof(
                { depthSize: 'small', withCrossShrink: true },
                fc.constantFrom(...names, true, false, null, 0, 1.5, 2 ** 60, -1),
                fc.array(tie('value'), { maxLength: 3 }),
                fc.dictionary(fc.constantFrom(...keys), tie('value'), { maxKeys: 2 })
            ),
        })).value;
        const all = pointers(writesDocument).filter(pointer => pointer.includes('/writes'));
        await fc.assert(
            fc.asyncProperty(
                fc.constantFrom(...all),
                fc.option(value, { nil: undefined }),
                (pointer, replacement) => {
                    const document = setAt(copyDocument(writesDocument), pointer, replacement);
                    expect(shapeError(document) === null).to.equal(validate(document));
                }
            ),
            { numRuns: 700, seed: 20_261_213 }
        );
    });
});
