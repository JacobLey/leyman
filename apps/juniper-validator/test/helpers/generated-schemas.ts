/**
 * Generators of Juniper schemas, covering every kind of check, and of JSON values to validate against them. Shared by
 * the tests that compare juniper-validator with another validator.
 */
import type { NestableSchema, PatternProperties } from 'juniper';
import * as fc from 'fast-check';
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

export const { schema: generatedSchema } = fc.letrec<{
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
            properties: fc.dictionary<string, AnySchema>(propertyName, tie('schema'), {
                maxKeys: 3,
            }),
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

export const randomValue = fc.oneof(
    fc.jsonValue({ maxDepth: 3 }),
    fc.dictionary(propertyName, fc.jsonValue({ maxDepth: 2 }), { maxKeys: 4 }),
    fc.array(
        fc.oneof(fc.string({ maxLength: 4 }), fc.integer({ min: -3, max: 12 }), fc.constant(null)),
        {
            maxLength: 5,
        }
    )
);
