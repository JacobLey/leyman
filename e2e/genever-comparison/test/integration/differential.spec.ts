import type { Context } from 'mocha';
import type { GenerateCase, Json } from '#test/lib/schema-arbitrary.js';
import type { ValueCase } from '#test/lib/values.js';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { genever } from 'genever';
import { after, before, suite, test } from 'mocha-chain';
import { typeCheck } from '#internal/type-check.js';
import {
    buildGoHelper,
    generateDifference,
    goDecode,
    GoGenerator,
    tsGenerate,
    tsOptions,
} from '#test/lib/differential.js';
import { classifyKnown, classifyKnownValue } from '#test/lib/known.js';
import { generateCaseArbitrary } from '#test/lib/schema-arbitrary.js';
import { checkValueCases, decodeBatch, valueCase } from '#test/lib/values.js';

/**
 * The TypeScript genever and genever-go, on generated schemas: both reject the same schemas with the same kind of error
 * at the same pointer, and the types of both accept every value a schema accepts. A long run of the same checks is
 * `node dist-test/hunt.js`.
 */
suite('differential', () => {
    const go = new GoGenerator();

    before(async function (this: Context) {
        this.timeout(120_000);
        await buildGoHelper();
    });

    after(() => {
        go.close();
    });

    const lax = (schema: GenerateCase['schema']): GenerateCase => ({
        schema,
        openApi30: false,
        strict: false,
    });

    suite('generate', () => {
        // Discrepancies found by generated schemas, each fixed in genever-go
        const pinned: Record<string, GenerateCase> = {
            // It panicked naming a reference to the root of an OpenAPI document
            '$ref to the root of an OpenAPI document': lax({
                openapi: '3.1.0',
                info: { title: 'a', version: '1' },
                paths: {},
                components: { schemas: { A: { $ref: '#' } } },
            }),
            // It declared the property's struct within itself, forever
            '$ref to the root beside a type': lax({
                type: 'object',
                properties: { a: { type: 'object', $ref: '#' } },
            }),
            '$ref to the root in allOf, beside anyOf': lax({
                type: 'object',
                properties: {
                    a: { allOf: [{ $ref: '#' }], anyOf: [{ type: 'object' }, { type: 'string' }] },
                },
            }),
        };
        for (const [name, item] of Object.entries(pinned)) {
            test(name, async () => {
                for (const isStrict of [false, true]) {
                    const both = { ...item, strict: isStrict };
                    expect(generateDifference(tsGenerate(both), await go.generate(both))).to.equal(
                        null
                    );
                }
            });
        }

        test('a pattern each reads in its own dialect', async () => {
            // `\z` is the end of the text in Go, and no escape in ECMAScript
            const item = lax({ type: 'string', pattern: String.raw`a\z` });
            const [ts, goResult] = [tsGenerate(item), await go.generate(item)];
            expect([ts.kind, goResult.kind]).to.deep.equal(['invalid', 'ok']);
            expect(classifyKnown(ts, goResult)).to.equal('pattern dialect');
        });

        test('a pattern dialect hides no other failure', () => {
            const dialect = {
                kind: 'invalid',
                pointer: '#/pattern',
                message: 'Invalid regular expression: /a\\z/v: Invalid escape',
            };
            expect(classifyKnown(dialect, { kind: 'ok' })).to.equal('pattern dialect');
            expect(classifyKnown({ kind: 'ok' }, dialect)).to.equal('pattern dialect');
            // The other may fail first on another mistake, which a pattern only one rejects came before
            expect(
                classifyKnown(dialect, {
                    kind: 'invalid',
                    pointer: '#/anyOf',
                    message: 'anyOf must not be empty',
                })
            ).to.equal('pattern dialect');
            for (const other of [
                { kind: 'panic', message: 'runtime error' },
                { kind: 'crash', message: 'TypeError' },
                { kind: 'died', message: 'fatal error: stack overflow' },
                { kind: 'hang' },
            ]) {
                expect(classifyKnown(dialect, other)).to.equal(null);
                expect(classifyKnown(other, dialect)).to.equal(null);
            }
        });

        test('flags only ECMAScript sets', async () => {
            for (const [pattern, kind] of [
                ['(?i)a', 'invalid'],
                ['(?U:a)', 'invalid'],
                ['(?i-m:a)', 'ok'],
            ] as const) {
                const item = lax({ type: 'string', pattern });
                const [ts, goResult] = [tsGenerate(item), await go.generate(item)];
                expect([ts.kind, goResult.kind]).to.deep.equal([kind, kind]);
            }
        });

        for (const seed of [1, 2]) {
            test(`generated schemas, seed ${seed}`, async function (this: Context) {
                this.timeout(120_000);
                await fc.assert(
                    fc.property(generateCaseArbitrary, async item => {
                        const ts = tsGenerate(item);
                        const goResult = await go.generate(item);
                        const difference = generateDifference(ts, goResult);
                        return difference === null || classifyKnown(ts, goResult) !== null;
                    }),
                    { seed, numRuns: 3000 }
                );
            });
        }
    });

    suite('values', () => {
        test('pinned', async function (this: Context) {
            this.timeout(120_000);
            // Discrepancies found by generated values, each fixed in genever-go unless the comment says otherwise
            const cases: ValueCase[] = [
                // The struct dropped the keys a dependent didn't name
                {
                    schema: { dependentSchemas: { '~': { not: true } } },
                    accepted: [{ a: true }, {}, 1],
                    rejected: [{ '~': 1 }],
                },
                {
                    schema: { type: 'object', dependentRequired: { a: ['b'] } },
                    accepted: [{ c: 1 }, { a: 1, b: 2, c: 3 }],
                    rejected: [{ a: 1 }],
                },
                // The struct read a key that differs from a property's only in case into the property's field
                {
                    schema: { type: 'object', properties: { a: { type: 'string' } } },
                    accepted: [{ a: 'x', A: 1 }, { A: 1 }],
                    rejected: [{ a: 1 }],
                },
                {
                    schema: {
                        type: 'object',
                        properties: { a: { type: 'string' }, A: { type: 'number' } },
                        additionalProperties: false,
                    },
                    accepted: [{ a: 'x', A: 1 }],
                    rejected: [{ a: 1 }],
                },
                // The empty tuple didn't build
                { schema: { const: [] }, accepted: [[]], rejected: [[1], {}] },
                // The TypeScript genever wrote the index signature of each twice
                {
                    schema: { patternProperties: { '^[a-z]+$': true }, additionalProperties: true },
                    accepted: [{ a: 1, B: [] }],
                    rejected: [],
                },
                // The TypeScript genever wrote a property a dependent names twice twice
                {
                    schema: { dependentRequired: { a: ['b', 'b'] } },
                    accepted: [{ c: 1 }, { a: 1, b: 2 }],
                    rejected: [{ a: 1 }],
                },
                // A part that holds itself
                {
                    schema: { type: 'object', properties: { a: { type: 'object', $ref: '#' } } },
                    accepted: [{}, { a: { a: {}, b: 1 } }],
                    rejected: [{ a: 1 }],
                },
                {
                    schema: {
                        type: 'object',
                        properties: { a: { type: ['object', 'null'], $ref: '#' } },
                    },
                    accepted: [{}, { a: {} }, { a: { a: {} } }],
                    rejected: [{ a: null }],
                },
                // Both narrowed by a `not` of a schema their type only approximates, each fixed on both sides
                { schema: { not: { oneOf: [{}, {}] } }, accepted: [null, 1, {}], rejected: [] },
                {
                    schema: { enum: ['a', 'b'], not: { const: 'a', pattern: 'b' } },
                    accepted: ['a', 'b'],
                    rejected: ['c'],
                },
                // A literal checked as fresh rejected a key no member of the union declares
                {
                    schema: { type: 'object', required: ['%'], dependentRequired: { b: [] } },
                    accepted: [{ '%': true, b: true }],
                    rejected: [{}],
                },
                // The first variant's closed struct took every object, dropping its other keys
                {
                    schema: { enum: [[{}], [{ B: 'b' }]] },
                    accepted: [[{}], [{ B: 'b' }]],
                    rejected: [[{ C: 1 }]],
                },
                // The struct typed cvv as a number, though without card it may be anything
                {
                    schema: {
                        type: 'object',
                        properties: { card: { type: 'string' } },
                        dependentSchemas: { card: { properties: { cvv: { type: 'number' } } } },
                    },
                    accepted: [{ cvv: 'x' }, { card: 'c', cvv: 1 }],
                    rejected: [{ card: 'c', cvv: 'x' }],
                },
                // The variant of the most keys failed to decode the value, which the next holds
                {
                    schema: {
                        anyOf: [
                            {
                                type: 'object',
                                properties: { a: { type: 'string' } },
                                additionalProperties: false,
                            },
                            { type: 'object', properties: { b: { type: 'number' } } },
                        ],
                    },
                    accepted: [{ a: 1 }, { a: 'x' }, { b: 1, a: true }],
                    rejected: [{ b: 'y' }],
                },
                // Both kept an intersection open beside a closed member, each fixed on its side
                {
                    schema: {
                        allOf: [
                            { type: 'object', properties: { a: { type: 'string' } } },
                            {
                                type: 'object',
                                additionalProperties: false,
                                properties: { a: { type: 'string' }, b: { type: 'number' } },
                            },
                        ],
                    },
                    accepted: [{}, { a: 'x', b: 1 }],
                    rejected: [{ a: 'x', c: 1 }],
                },
                // Both ignored `unevaluatedProperties: false`
                {
                    schema: {
                        type: 'object',
                        allOf: [{ properties: { a: { type: 'string' } } }],
                        properties: { b: { type: 'number' } },
                        unevaluatedProperties: false,
                    },
                    accepted: [{}, { a: 'x', b: 1 }],
                    rejected: [{ c: 1 }, { A: 'x' }],
                },
                // TypeScript rejected an object sharing no property with a type of only optional ones, from a variable
                {
                    schema: { type: 'object', properties: { a: { type: 'string' } } },
                    accepted: [{ b: 1 }],
                    rejected: [{ a: 1 }],
                },
            ];
            const report = await checkValueCases(cases);
            expect(report.findings).to.deep.equal([]);
        });

        test('both close the same objects', async function (this: Context) {
            this.timeout(120_000);
            // Values each schema rejects only for a key it doesn't allow. The TypeScript type rejects such a key in a
            // literal (assigned from a variable, no type does), and the Go struct fails to decode it, so the two agree
            // on which objects are closed
            const cases: { readonly schema: Json; readonly rejected: readonly Json[] }[] = [
                // An intersection is closed when any member is
                {
                    schema: {
                        allOf: [
                            { type: 'object', properties: { a: { type: 'string' } } },
                            {
                                type: 'object',
                                additionalProperties: false,
                                properties: { a: { type: 'string' }, b: { type: 'number' } },
                            },
                        ],
                    },
                    rejected: [{ a: 'x', c: 1 }],
                },
                {
                    schema: {
                        type: 'object',
                        properties: { a: { type: 'string' } },
                        unevaluatedProperties: false,
                    },
                    rejected: [{ b: 1 }, { A: 'x' }],
                },
                {
                    schema: {
                        type: 'object',
                        allOf: [{ properties: { a: { type: 'string' } } }],
                        properties: { b: { type: 'number' } },
                        unevaluatedProperties: false,
                    },
                    rejected: [{ a: 'x', c: 1 }],
                },
            ];
            const valueCases = cases.map(({ schema, rejected }) => ({ schema, values: rejected }));
            const diagnostics = typeCheck(
                Object.fromEntries(
                    valueCases.flatMap(({ schema, values }, index) => [
                        [`g${index}.ts`, genever(schema, tsOptions)],
                        [
                            `v${index}.ts`,
                            [
                                `import type { Schema } from './g${index}.js';`,
                                ...values.map(
                                    (value, valueIndex) =>
                                        `export const v${valueIndex}: Schema = ${JSON.stringify(value)};`
                                ),
                            ].join('\n'),
                        ],
                    ])
                )
            );
            const goCases = await goDecode(valueCases);
            expect(
                valueCases.map(({ values }, index) => ({
                    ts: values.map((_, valueIndex) =>
                        (diagnostics[`v${index}.ts`] ?? []).some(
                            ({ line }) => line === 1 + valueIndex
                        )
                    ),
                    go: goCases[index]!.outcomes,
                }))
            ).to.deep.equal(
                valueCases.map(({ values }) => ({
                    ts: values.map(() => true),
                    go: values.map(() => 'rejected'),
                }))
            );
        });

        test('values a schema with a key of Object.prototype accepts', async () => {
            // The validator reads own properties only, so `{}` lacks `toString`
            const item = await valueCase({ type: 'object', required: ['toString'] }, 1, 20);
            expect(item!.rejected).to.deep.include({});
            for (const value of item!.accepted) {
                expect(Object.hasOwn(value as object, 'toString')).to.equal(true);
            }
        });

        for (const seed of [1, 2]) {
            test(`generated schemas, seed ${seed}`, async function (this: Context) {
                this.timeout(300_000);
                const report = await decodeBatch(seed, 40);
                expect(
                    report.findings.filter(finding => classifyKnownValue(finding) === null)
                ).to.deep.equal([]);
                // Of the values a schema rejects, some are accepted: the matrix is recorded, never asserted
                expect(report.schemas).to.equal(40);
            });
        }
    });
});
