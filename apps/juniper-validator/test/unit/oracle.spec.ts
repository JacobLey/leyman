import type { ErrorObject, Options, ValidateFunction } from 'ajv';
import type { Context } from 'mocha';
import type { NestableSchema, PatternProperties } from 'juniper';
import { Ajv } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import ajvFormats from 'ajv-formats';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { defaultImport } from 'default-import';
import {
    arraySchema,
    booleanSchema,
    enumSchema,
    mergeSchema,
    neverSchema,
    nullSchema,
    numberSchema,
    objectSchema,
    stringSchema,
    tupleSchema,
} from 'juniper';
import { makeArbitrary } from 'juniper-arbitrary';
import { makeValidator } from 'juniper-validator';
import { suite, test } from 'mocha-chain';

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
 * Formats ajv-formats checks. Juniper also knows `iri`, `iri-reference`, `idn-email` and `idn-hostname`, which
 * juniper-validator checks itself: `compileDirectly` has only ajv-formats, so has no answer of its own to compare with.
 */
const formats = [
    'binary',
    'byte',
    'date',
    'date-time',
    'duration',
    'email',
    'hostname',
    'ipv4',
    'ipv6',
    'json-pointer',
    'password',
    'regex',
    'relative-json-pointer',
    'time',
    'uri',
    'uri-reference',
    'uri-template',
    'uuid',
] as const;

/**
 * Property names, including ones JSON Pointer escapes and ones every object inherits.
 */
const propertyName = fc.constantFrom(
    'a',
    'b',
    'c',
    '0',
    '',
    'a/b',
    '~',
    '~1',
    'x y',
    'constructor',
    'valueOf'
);
const pattern = fc.constantFrom('^a', 'b$', '^[a-c]+$', '\\d', '^x-');

/**
 * Applies `change` to `schema` when `option` is set.
 *
 * @param schema - schema to change
 * @param option - value to change it with, or `null` to leave it
 * @param change - change to make
 * @returns schema
 */
const maybe = <S, O>(schema: S, option: O | null, change: (current: S, value: O) => S): S =>
    option === null ? schema : change(schema, option);

const leafSchema: fc.Arbitrary<NestableSchema<unknown>> = fc.oneof(
    fc
        .record({
            minLength: fc.option(fc.nat(5)),
            extraLength: fc.option(fc.nat(8)),
            format: fc.option(fc.constantFrom(...formats)),
            pattern: fc.option(pattern),
            prefix: fc.option(fc.constantFrom('a', 'x', '/')),
        })
        .map(options => {
            let schema = stringSchema();
            schema = maybe(schema, options.minLength, (s, value) => s.minLength(value));
            schema = maybe(schema, options.extraLength, (s, value) =>
                s.maxLength(value + (options.minLength ?? 0))
            );
            schema = maybe(schema, options.format, (s, value) => s.format(value));
            schema = maybe(schema, options.pattern, (s, value) => s.pattern(value));
            return options.prefix === null ? schema : schema.startsWith(options.prefix);
        }),
    fc
        .record({
            isInteger: fc.boolean(),
            minimum: fc.option(fc.integer({ min: -5, max: 5 })),
            range: fc.option(fc.nat(10)),
            exclusiveMinimum: fc.option(fc.integer({ min: -5, max: 5 })),
            multipleOf: fc.option(fc.constantFrom(2, 3, 0.5, 0.1)),
        })
        .map(options => {
            let schema = numberSchema().type(options.isInteger ? 'integer' : 'number');
            schema = maybe(schema, options.minimum, (s, value) => s.minimum(value));
            schema = maybe(schema, options.range, (s, value) =>
                s.maximum(value + (options.minimum ?? 0))
            );
            schema = maybe(schema, options.exclusiveMinimum, (s, value) =>
                s.exclusiveMinimum(value)
            );
            return maybe(schema, options.multipleOf, (s, value) => s.multipleOf(value));
        }),
    fc.constant(booleanSchema()),
    fc.constant(nullSchema()),
    fc.constant(neverSchema()),
    fc
        .uniqueArray(
            fc.oneof(
                fc.string({ maxLength: 3 }),
                fc.integer({ min: -3, max: 3 }),
                fc.constant(null)
            ),
            { minLength: 1, maxLength: 4 }
        )
        .map(values => enumSchema({ enum: values }))
);

/**
 * A generated schema. Builder calls such as `minItems` change a schema's type parameters, which a generator can't
 * track, so each kind of schema is built as its starting type and retyped after each call.
 */
type AnySchema = NestableSchema<unknown>;

const { schema: generatedSchema } = fc.letrec<{
    schema: AnySchema;
    array: AnySchema;
    tuple: AnySchema;
    object: AnySchema;
    merge: AnySchema;
    annotated: AnySchema;
}>(tie => ({
    schema: fc.oneof(
        { depthSize: 'small' },
        leafSchema,
        tie('array'),
        tie('tuple'),
        tie('object'),
        tie('merge'),
        tie('annotated')
    ),
    array: fc
        .record({
            items: tie('schema'),
            minItems: fc.option(fc.nat(3)),
            isUnique: fc.boolean(),
            contains: fc.option(tie('schema')),
            maxContains: fc.option(fc.integer({ min: 1, max: 3 })),
            prefixItems: fc.array(tie('schema'), { maxLength: 2 }),
        })
        .map(options => {
            let schema = arraySchema(options.items);
            type ArrayType = typeof schema;
            schema = maybe(
                schema,
                options.minItems,
                (s, value) => s.minItems(value) as unknown as ArrayType
            );
            schema = schema.uniqueItems(options.isUnique);
            schema = maybe(schema, options.contains, (s, value) =>
                maybe(s.contains(value) as unknown as ArrayType, options.maxContains, (c, max) =>
                    c.maxContains(max)
                )
            );
            for (const item of options.prefixItems) {
                schema = schema.prefixItem(item) as unknown as ArrayType;
            }
            return schema;
        }),
    tuple: fc.array(tie('schema'), { minLength: 1, maxLength: 3 }).map(items => {
        let schema = tupleSchema();
        for (const item of items) {
            schema = schema.prefixItem(item) as unknown as typeof schema;
        }
        return schema;
    }),
    object: fc
        .record({
            properties: fc.dictionary(propertyName, tie('schema'), { maxKeys: 3 }),
            required: fc.subarray(['a', 'b', 'c', 'a/b', 'constructor']),
            additionalProperties: fc.option(fc.oneof(fc.boolean(), tie('schema'))),
            patternProperties: fc.option(fc.tuple(pattern, tie('schema'))),
            dependentRequired: fc.option(fc.tuple(propertyName, fc.subarray(['a', 'b', 'c']))),
            isUnevaluatedAllowed: fc.option(fc.boolean()),
            minProperties: fc.option(fc.nat(2)),
        })
        .map(options => {
            let schema = objectSchema();
            type ObjectType = typeof schema;
            schema = schema.properties(options.properties);
            const required = options.required.filter(key => Object.hasOwn(options.properties, key));
            if (required.length > 0) {
                schema = schema.required(required as never[]);
            }
            schema = maybe(
                schema,
                options.additionalProperties,
                (s, value) => s.additionalProperties(value) as unknown as ObjectType
            );
            schema = maybe(
                schema,
                options.patternProperties,
                (s, [key, value]) =>
                    s.patternProperties(
                        key as PatternProperties<string>,
                        value
                    ) as unknown as ObjectType
            );
            schema = maybe(
                schema,
                options.dependentRequired,
                (s, [key, keys]) =>
                    s.dependentRequired(key as never, keys as never[]) as unknown as ObjectType
            );
            schema = maybe(schema, options.isUnevaluatedAllowed, (s, value) =>
                s.unevaluatedProperties(value)
            );
            return maybe(schema, options.minProperties, (s, value) => s.minProperties(value));
        }),
    merge: fc
        .record({
            allOf: fc.array(tie('schema'), { maxLength: 2 }),
            anyOf: fc.array(tie('schema'), { maxLength: 3 }),
            oneOf: fc.array(tie('schema'), { maxLength: 3 }),
            not: fc.option(tie('schema')),
            conditional: fc.option(fc.tuple(tie('schema'), tie('schema'), tie('schema'))),
        })
        .map(options => {
            let schema = mergeSchema();
            for (const part of options.allOf) {
                schema = schema.allOf(part);
            }
            if (options.anyOf.length > 0) {
                schema = schema.anyOf(options.anyOf);
            }
            if (options.oneOf.length > 0) {
                schema = schema.oneOf(options.oneOf);
            }
            schema = maybe(schema, options.not, (s, value) => s.not(value));
            return maybe(
                schema,
                options.conditional,
                // eslint-disable-next-line unicorn/no-thenable -- Juniper's `if` keyword
                (s, [condition, then, otherwise]) => s.if(condition, { then, else: otherwise })
            );
        }),
    annotated: fc
        .record({
            isNullable: fc.boolean(),
            metadata: fc.option(fc.constantFrom('x-owner', 'myKeyword')),
            definition: fc.option(fc.constantFrom('A', 'B')),
        })
        .map(options => {
            let schema = stringSchema().minLength(1).title('Title').description('Description');
            if (options.isNullable) {
                type Annotated = typeof schema;
                schema = schema.nullable() as unknown as Annotated;
            }
            schema = maybe(schema, options.metadata, (s, key) =>
                s.metadata(key, { nested: { type: 'string' } })
            );
            return maybe(schema, options.definition, (s, name) => s.define(name));
        }),
}));

const randomValue = fc.oneof(
    fc.jsonValue({ maxDepth: 3 }),
    fc.dictionary(propertyName, fc.jsonValue({ maxDepth: 2 }), { maxKeys: 4 }),
    fc.array(
        fc.oneof(fc.string({ maxLength: 4 }), fc.integer({ min: -3, max: 12 }), fc.constant(null)),
        {
            maxLength: 5,
        }
    )
);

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
    test('Agrees with Ajv on generated schemas and values', function (this: Context) {
        this.timeout(30_000);
        const counts = { schemas: 0, conflicting: 0, strict: 0, draft07: 0, values: 0 };
        fc.assert(
            fc.property(
                generatedSchema,
                fc.array(randomValue, { maxLength: 8 }),
                (schema, randomValues) => {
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
                    const generated = (() => {
                        try {
                            return fc.sample(makeArbitrary(schema), {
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

        // @drop-when released https://github.com/ajv-validator/ajv/issues/2716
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
