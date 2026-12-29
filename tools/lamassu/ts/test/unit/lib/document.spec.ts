import type { Context } from 'mocha';
import { Ajv2020 } from 'ajv/dist/2020.js';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { suite, test } from 'mocha-chain';
import { checkShape } from '#internal/lib/document.js';
import { LamassuPolicyError } from '#internal/lib/errors.js';
import { policySchema } from '#internal/policy-schema.js';
import { copyDocument, domainDocument } from '#test/helpers/domain.js';
import { pointers, setAt } from '#test/helpers/pointer.js';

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

const operand = { column: 'id' };
const resource = '/resources/document';
const condition = `${resource}/views/body/allow/0/condition`;

// Each change breaks the shape at the pointer given: [what, pointer to change, new value, pointer of the error]
const invalid: readonly (readonly [string, string, unknown, string])[] = [
    ['a document that is not an object', '', [], ''],
    ['a missing top-level key', '/facts', undefined, ''],
    ['an unknown top-level key', '/extra', 1, ''],
    ['another version', '/lamassu', '1.0', '/lamassu'],
    ['another subject type', '/subject', 'uuid', '/subject'],
    ['facts that are not an array', '/facts', {}, '/facts'],
    ['a fact name that is not an identifier', '/facts/0/name', '1st', '/facts/0/name'],
    ['a fact name that is not a string', '/facts/0/name', 1, '/facts/0/name'],
    ['an unknown value type', '/facts/0/type', 'set<boolean>', '/facts/0/type'],
    [
        'a record type without nullable',
        `${resource}/facts/0/type/nullable`,
        undefined,
        `${resource}/facts/0/type`,
    ],
    [
        'a record type with a nullable that is not a boolean',
        `${resource}/facts/0/type/nullable`,
        'yes',
        `${resource}/facts/0/type/nullable`,
    ],
    [
        'a record field of an unknown type',
        `${resource}/facts/0/type/fields/views`,
        'list',
        `${resource}/facts/0/type/fields/views`,
    ],
    [
        'record fields that are not an object',
        `${resource}/facts/0/type/fields`,
        [],
        `${resource}/facts/0/type/fields`,
    ],
    ['a resource name that is not an identifier', '/resources/my-doc', {}, '/resources/my-doc'],
    ['an empty key', `${resource}/key`, [], `${resource}/key`],
    ['a key that repeats a column', `${resource}/key`, ['id', 'id'], `${resource}/key`],
    ['a column of an unknown type', `${resource}/columns/body`, 'text', `${resource}/columns/body`],
    [
        'a column name that is not an identifier',
        `${resource}/columns/_x`,
        'string',
        `${resource}/columns/_x`,
    ],
    ['immutable that is not an array', `${resource}/immutable`, 'id', `${resource}/immutable`],
    ['a row fact without a key', `${resource}/facts/0/key`, undefined, `${resource}/facts/0`],
    [
        'a code rule with an unknown key',
        `${resource}/code/0`,
        { name: 'x', columns: [], facts: [], run: 'f' },
        `${resource}/code/0`,
    ],
    [
        'a code rule with a scope',
        `${resource}/code/0`,
        { name: 'x', columns: [], facts: [], scope: { const: true } },
        `${resource}/code/0`,
    ],
    ['a view without allow', `${resource}/views/body/allow`, undefined, `${resource}/views/body`],
    [
        'a view with no columns',
        `${resource}/views/body/columns`,
        [],
        `${resource}/views/body/columns`,
    ],
    ['views that are not an object', `${resource}/views`, [], `${resource}/views`],
    [
        'a rule without a name',
        `${resource}/views/body/allow/0/name`,
        undefined,
        `${resource}/views/body/allow/0`,
    ],
    [
        'an empty reason',
        `${resource}/views/body/allow/0/reason`,
        '',
        `${resource}/views/body/allow/0/reason`,
    ],
    [
        'a reason of only white space',
        `${resource}/views/body/allow/0/reason`,
        '\u{A0}\u{2029}',
        `${resource}/views/body/allow/0/reason`,
    ],
    [
        'boundary rules that are not an array',
        `${resource}/views/body/boundary`,
        {},
        `${resource}/views/body/boundary`,
    ],
    ['a resource with boundary rules', `${resource}/boundary`, [], resource],
    ['a condition that is not an object', condition, 'true', condition],
    ['a condition with two operators', condition, { const: true, not: { const: true } }, condition],
    ['a condition with an unknown operator', condition, { xor: [] }, condition],
    ['an empty and', condition, { and: [] }, `${condition}/and`],
    ['an or that is not an array', condition, { or: { const: true } }, `${condition}/or`],
    ['a not of something else', condition, { not: [] }, `${condition}/not`],
    ['a const that is not a boolean', condition, { const: 1 }, `${condition}/const`],
    ['a code name that is not an identifier', condition, { code: '' }, `${condition}/code`],
    [
        'a visible view that is not resource.view',
        condition,
        { visible: { view: 'document', via: ['id'] } },
        `${condition}/visible/view`,
    ],
    [
        'a visible view that is not a string',
        condition,
        { visible: { view: 1, via: ['id'] } },
        `${condition}/visible/view`,
    ],
    [
        'a visible with no via',
        condition,
        { visible: { view: 'document.body', via: [] } },
        `${condition}/visible/via`,
    ],
    ['a comparison of one operand', condition, { eq: [operand] }, `${condition}/eq`],
    [
        'a comparison of three operands',
        condition,
        { lt: [operand, operand, operand] },
        `${condition}/lt`,
    ],
    ['an operand that is not an object', condition, { eq: [operand, 'id'] }, `${condition}/eq/1`],
    ['an operand of no kind', condition, { eq: [operand, { row: 'id' }] }, `${condition}/eq/1`],
    [
        'an operand of two kinds',
        condition,
        { eq: [operand, { column: 'id', fact: 'share' }] },
        `${condition}/eq/1`,
    ],
    [
        'a fact operand with a bad field',
        condition,
        { eq: [operand, { fact: 'share', field: 2 }] },
        `${condition}/eq/1/field`,
    ],
    [
        'an unknown context',
        condition,
        { eq: [operand, { context: 'today' }] },
        `${condition}/eq/1/context`,
    ],
    [
        'a literal null',
        condition,
        { eq: [operand, { literal: null }] },
        `${condition}/eq/1/literal`,
    ],
    [
        'a literal float',
        condition,
        { eq: [operand, { literal: 1.5 }] },
        `${condition}/eq/1/literal`,
    ],
    [
        'a literal past 2^53',
        condition,
        { eq: [operand, { literal: 2 ** 60 }] },
        `${condition}/eq/1/literal`,
    ],
    [
        'a literal array of mixed types',
        condition,
        { in: [operand, { literal: ['a', 1] }] },
        `${condition}/in/1/literal`,
    ],
    ['an isNull of no operand', condition, { isNull: {} }, `${condition}/isNull`],
    // Strings are well-formed Unicode: a lone surrogate, high or low, has no reading in UTF-8
    [
        'a literal with a lone surrogate',
        condition,
        { eq: [operand, { literal: 'a\u{D800}' }] },
        `${condition}/eq/1/literal`,
    ],
    [
        'a literal set with a lone surrogate',
        condition,
        { in: [operand, { literal: ['a', '\u{DC00}b'] }] },
        `${condition}/in/1/literal/1`,
    ],
    [
        'a reason with a lone surrogate',
        `${resource}/views/body/allow/0/reason`,
        'shared \u{D83D}',
        `${resource}/views/body/allow/0/reason`,
    ],
];

// Each change keeps the shape valid
const valid: readonly (readonly [string, string, unknown])[] = [
    ['a literal integer set', condition, { in: [operand, { literal: [1, 2] }] }],
    ['an empty literal set', condition, { in: [operand, { literal: [] }] }],
    ['a literal with a surrogate pair', condition, { eq: [operand, { literal: 'a\u{1F600}' }] }],
    ['the integer subject', '/subject', 'integer'],
    [
        'a fact operand reading a field',
        condition,
        { isNull: { fact: 'share', field: 'expiresAt' } },
    ],
];

suite('checkShape', () => {
    test('Accepts the example policy', () => {
        expect(checkShape(domainDocument)).to.equal(domainDocument);
        expect(validate(domainDocument)).to.equal(true);
    });

    for (const [what, pointer, value, errorAt] of invalid) {
        test(`Rejects ${what}, as the JSON Schema does`, () => {
            const document = setAt(copyDocument(), pointer, value);
            const error = shapeError(document);
            expect(error?.kind).to.equal('shape');
            expect(error?.path).to.equal(errorAt);
            expect(validate(document)).to.equal(false);
        });
    }

    test('Says why a version or a string is refused', () => {
        expect(shapeError(setAt(copyDocument(), '/lamassu', '0.2'))?.message).to.equal(
            '/lamassu: must be "0.3", the version of SPEC.md this implementation follows'
        );
        expect(
            shapeError(setAt(copyDocument(), condition, { eq: [operand, { literal: '\u{DFFF}' }] }))
                ?.message
        ).to.equal(
            `${condition}/eq/1/literal: must be well-formed Unicode, with no lone surrogate`
        );
    });

    for (const [what, pointer, value] of valid) {
        test(`Accepts ${what}, as the JSON Schema does`, () => {
            const document = setAt(copyDocument(), pointer, value);
            expect(shapeError(document)).to.equal(null);
            expect(validate(document)).to.equal(true);
        });
    }

    test('Agrees with the JSON Schema on any one change to a valid document', async function (this: Context) {
        // Hundreds of random cases: about 1.5s in CI, where the 2s default left no margin
        this.timeout(10_000);
        const names = [
            'id',
            'body',
            'share',
            'now',
            'subject',
            'document.body',
            '1x',
            '',
            'a-b',
            ' \u{85}',
            '\u{FEFF}',
        ];
        const keys = [
            'and',
            'or',
            'not',
            'const',
            'eq',
            'ne',
            'lt',
            'le',
            'gt',
            'ge',
            'in',
            'intersects',

            'isNull',
            'visible',
            'code',
            'column',
            'fact',
            'field',
            'context',
            'literal',
            'view',
            'via',

            'name',
            'condition',
            'reason',
            'columns',
            'allow',
            'deny',
            'key',
            'type',
            'fields',
            'nullable',
        ];
        const value = fc.letrec<{ value: unknown }>(tie => ({
            value: fc.oneof(
                { depthSize: 'small', withCrossShrink: true },
                fc.constantFrom(
                    ...names,
                    true,
                    false,
                    null,
                    0,
                    1.5,
                    2 ** 60,
                    -1,
                    'string?',
                    'set<integer>'
                ),
                fc.array(tie('value'), { maxLength: 3 }),
                fc.dictionary(fc.constantFrom(...keys), tie('value'), { maxKeys: 2 })
            ),
        })).value;
        const all = pointers(domainDocument);
        await fc.assert(
            fc.asyncProperty(
                fc.constantFrom(...all),
                fc.option(value, { nil: undefined }),
                (pointer, replacement) => {
                    const document = setAt(copyDocument(), pointer, replacement);
                    expect(shapeError(document) === null).to.equal(validate(document));
                }
            ),
            { numRuns: 2000, seed: 20_261_302 }
        );
    });
});
