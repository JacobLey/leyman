import type { ErrorObject, Options, ValidateFunction } from 'ajv';
import type { Context } from 'mocha';
import { Ajv } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import ajvFormats from 'ajv-formats';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { defaultImport } from 'default-import';
import {
    arraySchema,
    booleanSchema,
    mergeSchema,
    neverSchema,
    nullSchema,
    numberSchema,
    objectSchema,
    stringSchema,
} from 'juniper';
import { makeArbitrary } from 'juniper-arbitrary';
import { makeValidator } from 'juniper-validator';
import { suite, test } from 'mocha-chain';
import { generatedSchema, randomValue } from '#test/helpers/generated-schemas.js';

// Generated Juniper schemas, validated by juniper-validator and by Ajv driven directly (2020-12, and draft-07 on
// Juniper's draft-07 output), on values from juniper-arbitrary and random JSON. Fixed seeds keep every run the same.

const addFormats = defaultImport(ajvFormats);
const makeAjv = {
    draft2020: (options: Options) => new Ajv2020(options),
    draft07: (options: Options) => new Ajv(options),
};

/**
 * Ajv with juniper-validator's semantics, but not its strictness.
 *
 * @param draft - JSON Schema draft the schema is written in
 * @param schema - JSON Schema to compile
 * @param options - other Ajv options
 * @returns validator
 */
const compileDirectly = (
    draft: keyof typeof makeAjv,
    schema: object,
    options: Options = {}
): ValidateFunction =>
    addFormats(
        makeAjv[draft]({
            discriminator: true,
            logger: false,
            ownProperties: true,
            strict: false,
            ...options,
        })
    ).compile(schema);

/**
 * Whether a value holds a property named after one of `Object.prototype`'s. Ajv's `unevaluatedProperties` takes
 * those as evaluated (see the test below), where draft-07's `additionalProperties` does not.
 *
 * @param value - JSON value
 * @returns whether it has such a property, at any depth
 */
const hasPrototypeName = (value: unknown): boolean => {
    if (Array.isArray(value)) {
        return value.some(item => hasPrototypeName(item));
    }
    if (typeof value !== 'object' || value === null) {
        return false;
    }
    return Object.entries(value).some(
        ([key, item]) => Object.hasOwn(Object.prototype, key) || hasPrototypeName(item)
    );
};

/**
 * Path an Ajv error points to, read from its JSON Pointer as RFC 6901 says, then the missing or extra property.
 *
 * @param error - an error Ajv reported
 * @param error.instancePath - JSON Pointer to the invalid value
 * @param error.params - parameters of the keyword that failed
 * @param value - the value Ajv validated
 * @returns property keys from the root of `value`
 */
const expectedPath = ({ instancePath, params }: ErrorObject, value: unknown): PropertyKey[] => {
    const path: PropertyKey[] = [];
    let current = value;
    const segments = instancePath === '' ? [] : instancePath.slice(1).split('/');
    for (const segment of segments) {
        const key = segment.replaceAll('~1', '/').replaceAll('~0', '~');
        const step = Array.isArray(current) ? Number(key) : key;
        expect(Object.hasOwn(current as object, step)).to.equal(true);
        path.push(step);
        current = (current as Record<PropertyKey, unknown>)[step];
    }
    const property: unknown =
        params.missingProperty ?? params.additionalProperty ?? params.unevaluatedProperty;
    if (typeof property === 'string') {
        path.push(property);
    }
    return path;
};

/**
 * Whether an error is strict mode rejecting a schema: Juniper can build schemas it calls likely mistakes, such as an
 * `if` with neither `then` nor `else`, or a type no value can have in that place.
 *
 * @param error - what `makeValidator` threw
 * @returns whether it is a strict mode error
 */
const isStrictModeError = (error: unknown): boolean =>
    error instanceof Error && error.message.startsWith('strict mode: ');

suite('Oracle', () => {
    test('Agrees with Ajv on generated schemas and values', async function (this: Context) {
        this.timeout(30_000);
        const counts = { schemas: 0, conflicting: 0, strict: 0, draft07: 0, values: 0 };
        await fc.assert(
            fc.property(
                generatedSchema,
                fc.array(randomValue, { maxLength: 8 }),
                async (schema, randomValues) => {
                    counts.schemas++;
                    try {
                        schema.toJSON();
                    } catch (error) {
                        // Two different schemas defined with the same name, which Juniper refuses
                        expect((error as Error).message).to.match(
                            /^Different schemas are defined/v
                        );
                        counts.conflicting++;
                        return;
                    }
                    let validator: ReturnType<typeof makeValidator>;
                    let allErrors: ReturnType<typeof makeValidator>;
                    try {
                        validator = makeValidator(schema);
                        allErrors = makeValidator(schema, { allErrors: true });
                    } catch (error) {
                        expect(isStrictModeError(error), String(error)).to.equal(true);
                        counts.strict++;
                        return;
                    }
                    const isValidDirect = compileDirectly('draft2020', schema.toJSON());
                    const isValidDirectAll = compileDirectly('draft2020', schema.toJSON(), {
                        allErrors: true,
                    });
                    let draft07: ValidateFunction | null = null;
                    try {
                        draft07 = compileDirectly(
                            'draft07',
                            schema['~standard'].jsonSchema.input({ target: 'draft-07' })
                        );
                        counts.draft07++;
                    } catch (error) {
                        // Keywords draft-07 has no exact form for
                        expect((error as Error).message).to.match(/does not support/v);
                    }
                    const generated = await (async () => {
                        try {
                            return await fc.sample(makeArbitrary(schema), {
                                numRuns: 5,
                                seed: counts.schemas,
                            });
                        } catch {
                            // Nothing matches the schema, or nothing juniper-arbitrary can aim at
                            return [];
                        }
                    })();

                    for (const value of [...generated, ...randomValues]) {
                        counts.values++;
                        const isValid = isValidDirect(value);
                        expect(validator.is(value)).to.equal(isValid);
                        if (generated.includes(value)) {
                            expect(isValid).to.equal(true);
                        }
                        if (draft07 && !hasPrototypeName(value)) {
                            expect(draft07(value)).to.equal(isValid);
                        }
                        for (const [{ validate }, directValidate] of [
                            [validator, isValidDirect],
                            [allErrors, isValidDirectAll],
                        ] as const) {
                            const { issues } = validate(value);
                            expect(issues === undefined).to.equal(directValidate(value));
                            // The same errors as Ajv, each at the path its JSON Pointer names
                            expect(
                                issues?.map(({ message, path }) => ({ message, path }))
                            ).to.deep.equal(
                                directValidate.errors?.map(error => ({
                                    message: error.message,
                                    path: expectedPath(error, value),
                                }))
                            );
                        }
                    }
                }
            ),
            { numRuns: 100, seed: 20_261_129 }
        );
        // The generators reach every kind of check
        expect(counts.strict).to.be.greaterThan(0);
        expect(counts.draft07).to.be.greaterThan(0);
        expect(counts.conflicting).to.be.lessThan(counts.schemas / 2);
    });

    suite('Properties every object inherits', () => {
        test('Only count when the value has them', () => {
            const validator = makeValidator(
                objectSchema({
                    properties: {
                        a: stringSchema(),
                        constructor: numberSchema(),
                        toString: stringSchema(),
                        valueOf: stringSchema(),
                    },
                }).dependentRequired('toString', ['a'])
            );
            expect(validator.is({})).to.equal(true);
            expect(validator.is({ constructor: 1 })).to.equal(true);
            expect(
                validator.validate({ constructor: 'x', toString: 'y', a: 'z' }).issues
            ).to.deep.equal([
                {
                    instancePath: '/constructor',
                    schemaPath: '#/properties/constructor/type',
                    keyword: 'type',
                    params: { type: 'number' },
                    message: 'must be number',
                    path: ['constructor'],
                },
            ]);
        });

        test('Inherited properties count with ownProperties: false', () => {
            const validator = makeValidator(
                objectSchema({ properties: { constructor: numberSchema() } }),
                { ownProperties: false }
            );
            // `{}.constructor` is `Object`, a function
            expect(validator.is({})).to.equal(false);
        });
    });

    suite('Where Ajv departs from JSON Schema', () => {
        // Each fails once Ajv is fixed

        // https://github.com/ajv-validator/ajv/issues/2698
        // @drop-when released https://github.com/ajv-validator/ajv/pull/2701
        test('An empty array skips the keywords after prefixItems, unless allErrors is set', () => {
            // `contains` needs at least one matching item. In Ajv's `validateTuple`, the `valid` flag of an item the
            // array doesn't reach is never set, and what follows runs only when it is
            const schema = arraySchema(stringSchema())
                .prefixItem(stringSchema())
                .contains(stringSchema());
            expect(makeValidator(schema).is([])).to.equal(true);
            expect(makeValidator(schema, { allErrors: true }).is([])).to.equal(false);
        });

        // https://github.com/ajv-validator/ajv/issues/2685
        // @drop-when released https://github.com/ajv-validator/ajv/pull/2686
        test('unevaluatedProperties takes properties Object.prototype has as evaluated', () => {
            // Ajv records evaluated properties in a plain object, so `props.constructor` is always set
            const schema = objectSchema()
                .patternProperties('^x', true)
                .unevaluatedProperties(false);
            const validator = makeValidator(schema);
            expect(validator.is({ y: 1 })).to.equal(false);
            expect(validator.is({ constructor: 1 })).to.equal(true);
            expect(validator.is({ toString: 1 })).to.equal(true);
        });

        // @drop-when released https://github.com/ajv-validator/ajv/issues/2757
        test('uniqueItems only compares items of the type items has, even past prefixItems', () => {
            // Ajv's `uniqueItems` skips items not of the types `items` declares, which in 2020-12 don't cover the
            // prefix. Juniper's draft-07 output (`items` as an array) is checked right
            const schema = arraySchema(booleanSchema())
                .prefixItem(numberSchema())
                .prefixItem(numberSchema())
                .uniqueItems(true);
            const validator = makeValidator(schema);
            expect(validator.is([1, 1])).to.equal(true);
            expect(validator.is([1, 2, true, true])).to.equal(false);
            const isValidDraft07 = compileDirectly(
                'draft07',
                schema['~standard'].jsonSchema.input({ target: 'draft-07' })
            );
            expect(isValidDraft07([1, 1])).to.equal(false);
        });

        // @drop-when released https://github.com/ajv-validator/ajv/pull/2717
        test('A not and a contains in an if throw with allErrors', () => {
            // The generated code reads a variable for evaluated items it never declared
            const schema = mergeSchema().if(
                mergeSchema()
                    .not(mergeSchema())
                    // eslint-disable-next-line unicorn/no-thenable -- Juniper's `if` keyword
                    .if(mergeSchema(), { then: arraySchema().contains(neverSchema()) }),
                { else: nullSchema() }
            );
            expect(makeValidator(schema).is({})).to.equal(false);
            expect(() => makeValidator(schema, { allErrors: true }).is({})).to.throw(
                ReferenceError,
                'items0 is not defined'
            );
        });
    });
});
