import type { PatternProperties, Schema } from 'juniper';
import { Ajv } from 'ajv';
import AjvDraft04 from 'ajv-draft-04';
import ajvFormats from 'ajv-formats';
import * as fc from 'fast-check';
import { defaultImport } from 'default-import';
import {
    arraySchema,
    components,
    defineRecursive,
    enumSchema,
    mergeSchema,
    nullSchema,
    numberSchema,
    objectSchema,
    stringSchema,
    tupleSchema,
} from 'juniper';
import { makeArbitrary } from 'juniper-arbitrary';
import { suite, test } from 'mocha-chain';

const addFormats = defaultImport(ajvFormats);
// eslint-disable-next-line @typescript-eslint/naming-convention -- Holds a class, so it is named like one
const Draft04 = defaultImport(AjvDraft04);

const pattern = '^x' as PatternProperties<`x${string}`>;

const options = { numRuns: 100, seed: 42 };

const point = objectSchema({
    properties: { x: numberSchema(), y: numberSchema() },
    required: ['x', 'y'],
}).define('Point');

const shared: Readonly<Record<string, Schema<unknown>>> = {
    string: stringSchema().minLength(1).maxLength(9).pattern('^a').format('uuid').nullable(),
    number: numberSchema().minimum(1).exclusiveMaximum(9).multipleOf(2),
    'exclusive minimum': numberSchema().exclusiveMinimum(0),
    enum: enumSchema({ enum: ['a', 1, null] }),
    null: nullSchema(),
    'enum or null': mergeSchema().anyOf([enumSchema({ enum: ['a', 'b'] }), nullSchema()]),
    'nullable definition': objectSchema({
        properties: { home: point.nullable().description('Home') },
        required: ['home'],
    }),
    'nullable recursive definition': defineRecursive<object>('Node', self =>
        objectSchema({ properties: { parent: self.nullable() }, required: ['parent'] })
    ),
    object: objectSchema({
        properties: { a: stringSchema(), b: numberSchema().nullable() },
        required: ['a'],
    }),
    'pattern properties, closed': objectSchema()
        .patternProperties(pattern, numberSchema())
        .additionalProperties(false),
    'pattern properties, typed additional properties': objectSchema()
        .patternProperties(pattern, numberSchema())
        .additionalProperties(stringSchema()),
    'pattern properties beside properties': objectSchema({
        properties: { a: stringSchema() },
        additionalProperties: false,
    }).patternProperties(pattern, numberSchema()),
    'dependent required': objectSchema()
        .properties({ a: numberSchema(), b: numberSchema() })
        .dependentRequired('a', ['b']),
    array: arraySchema(numberSchema()).minItems(1).maxItems(5).uniqueItems(true),
    'prefix items and rest': arraySchema(stringSchema()).prefixItem(numberSchema()),
    tuple: tupleSchema().prefixItem(numberSchema()).prefixItem(stringSchema()),
    anyOf: mergeSchema().anyOf([numberSchema(), stringSchema()]),
    oneOf: mergeSchema().oneOf([numberSchema().minimum(0), stringSchema()]),
    allOf: mergeSchema().allOf(numberSchema().minimum(1)).allOf(numberSchema().maximum(9)),
    not: numberSchema().not(numberSchema().minimum(9)),
    if: numberSchema().if(numberSchema().minimum(1), {
        // eslint-disable-next-line unicorn/no-thenable -- Juniper's `if` keyword
        then: numberSchema().maximum(9),
    }),
};

// A target can only drop or widen what it lacks, so whatever the original accepts it must accept
const acceptsAllValues = async (
    schema: Schema<unknown>,
    validate: (value: unknown) => boolean
): Promise<void> => {
    await fc.assert(
        fc.asyncProperty(makeArbitrary(schema), value => validate(value)),
        options
    );
};

suite('Targets accept every value the 2020-12 schema does', () => {
    suite('draft-07', () => {
        for (const [name, schema] of Object.entries(shared)) {
            test(name, async () => {
                const draft07 = schema['~standard'].jsonSchema.input({ target: 'draft-07' });
                const validate = addFormats(new Ajv({ logger: false, strict: false })).compile(
                    draft07
                );
                await acceptsAllValues(schema, value => validate(value));
            });
        }
    });

    suite('OpenAPI 3.0', () => {
        // Keywords of its own (`nullable`, a boolean `exclusiveMinimum`) are those of JSON Schema draft 4
        const openApi30: Readonly<Record<string, Schema<unknown>>> = {
            ...shared,
            contains: arraySchema(numberSchema()).contains(numberSchema().minimum(9)),
            // A keyword 3.0 lacks widens the schema it is in, so must not narrow what negates that schema
            'not of a tuple': mergeSchema().not(
                tupleSchema().prefixItem(numberSchema()).prefixItem(stringSchema())
            ),
            'not of pattern properties': objectSchema({
                properties: { x: mergeSchema() },
            }).not(objectSchema().patternProperties(pattern, numberSchema())),
            'if of contains': arraySchema(numberSchema()).if(
                arraySchema(numberSchema()).contains(numberSchema().minimum(9)),
                {
                    // eslint-disable-next-line unicorn/no-thenable -- Juniper's `if` keyword
                    then: arraySchema(numberSchema()).minItems(3),
                    else: arraySchema(numberSchema()).maxItems(3),
                }
            ),
            'oneOf of tuples': mergeSchema().oneOf([
                tupleSchema().prefixItem(numberSchema()).prefixItem(stringSchema()),
                tupleSchema().prefixItem(stringSchema()).prefixItem(numberSchema()),
            ]),
        };
        for (const [name, schema] of Object.entries(openApi30)) {
            test(name, async () => {
                // `nullable` is read as OpenAPI 3.0.3 does: Ajv refuses it without a `type` beside it
                const validate = addFormats(new Draft04({ logger: false, strict: false })).compile({
                    ...schema.toJSON({ openApi30: true }),
                    components: { schemas: components([schema], { openApi30: true }) },
                });
                await acceptsAllValues(schema, value => validate(value));
            });
        }
    });
});
