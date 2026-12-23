import type { GeneverOptions } from 'genever';
import type { Schema } from 'juniper';
import { expect } from '@leyman/expect';
import {
    juniperSchemas as fixtures,
    openApiSchemas as openApiFixtures,
} from '@leyman/genever-test-vectors';
import { genever } from 'genever';
import { components, enumSchema, numberSchema, objectSchema, stringSchema } from 'juniper';
import { suite, test } from 'mocha-chain';
import {
    assertionImports,
    equivalentAssertion,
    expectGenerated,
    normalizeModule,
} from '#test/lib/expect-generated.js';
import { typeCheck } from '#test/lib/type-check.js';

/**
 * Serialize a Juniper schema, genever it, and check the generated type is equivalent to Juniper's.
 *
 * @param name - name of the schema exported by the fixtures
 * @param options - genever options
 * @param serialize - render the schema as JSON
 */
const expectRoundTrip = (
    name: string,
    options: GeneverOptions,
    serialize: (schema: Schema<unknown>) => unknown
): void => {
    const schema = fixtures[name as keyof typeof fixtures] as Schema<unknown>;
    // eslint-disable-next-line unicorn/prefer-structured-clone -- Only the serialized text survives, as if read from a file
    const json: unknown = JSON.parse(JSON.stringify(serialize(schema)));
    const source = genever(json, options);
    const assertion = [
        ...assertionImports,
        "import type { SchemaType } from 'juniper';",
        "import type { juniperSchemas as fixtures } from '@leyman/genever-test-vectors';",
        "import type { Schema } from './generated.js';",
        equivalentAssertion('Schema', `SchemaType<typeof fixtures.${name}>`),
    ].join('\n');

    expect(
        typeCheck({
            'assertion.ts': assertion,
            'generated.ts': source,
            'normalize.ts': normalizeModule,
        }),
        `Generated:\n${source}`
    ).to.deep.equal([]);
};

/**
 * Schemas that render the same types in OpenAPI 3.0.
 * Others use keywords OpenAPI 3.0 lacks (e.g. `prefixItems`), or definitions, which it keeps outside the schema.
 */
const openApi30Schemas = new Set<keyof typeof fixtures>([
    'string',
    'startsWith',
    'nullableString',
    'integer',
    'enumValues',
    'array',
    'nestedArray',
    'object',
    'nullableObject',
    'openObject',
    'recordObject',
    'anyOf',
    'oneOf',
    'discriminatedOneOf',
    'allOf',
]);

/**
 * Fixtures genever deliberately generates a different type for than Juniper infers, each tested under "differences
 * from Juniper" instead.
 */
const differentFromJuniper = new Set<string>(['neverAdditional']);

suite('round trip', () => {
    suite('JSON Schema 2020-12', () => {
        for (const name of Object.keys(fixtures)) {
            if (differentFromJuniper.has(name)) {
                continue;
            }
            test(name, () => {
                expectRoundTrip(name, {}, schema => schema.toJSON());
            });
        }
    });

    suite('OpenAPI 3.0', () => {
        for (const name of openApi30Schemas) {
            test(name, () => {
                expectRoundTrip(name, { openApi30: true }, schema =>
                    schema.toJSON({ openApi30: true })
                );
            });
        }
    });

    suite('OpenAPI documents', () => {
        const versions = [
            { openapi: '3.0.3', options: { openApi30: true } },
            { openapi: '3.1.0', options: { definitionsPath: '#/components/schemas/' } },
        ] as const;
        for (const { openapi, options } of versions) {
            test(openapi, () => {
                const document = {
                    openapi,
                    info: { title: 'API', version: '1.0.0' },
                    paths: {},
                    components: {
                        schemas: components([openApiFixtures.user, openApiFixtures.tree], options),
                    },
                };
                // eslint-disable-next-line unicorn/prefer-structured-clone -- Only the serialized text survives, as if read from a file
                const source = genever(JSON.parse(JSON.stringify(document)));
                const assertion = [
                    ...assertionImports,
                    "import type { SchemaType } from 'juniper';",
                    "import type { openApiSchemas as fixtures } from '@leyman/genever-test-vectors';",
                    "import type { Address, TreeNode, User } from './generated.js';",
                    equivalentAssertion('Address', 'SchemaType<typeof fixtures.address>'),
                    equivalentAssertion('User', 'SchemaType<typeof fixtures.user>'),
                    equivalentAssertion('TreeNode', 'SchemaType<typeof fixtures.tree>'),
                ].join('\n');

                expect(
                    typeCheck({
                        'assertion.ts': assertion,
                        'generated.ts': source,
                        'normalize.ts': normalizeModule,
                    }),
                    `Generated:\n${source}`
                ).to.deep.equal([]);
            });
        }
    });

    /**
     * Where genever deliberately generates a different type than Juniper infers.
     */
    suite('differences from Juniper', () => {
        test('a property set to false in else can not be set', () => {
            const schema = objectSchema({
                properties: { kind: stringSchema(), value: numberSchema() },
            }).if(
                objectSchema({
                    properties: { kind: enumSchema().enum('number' as const) },
                    required: ['kind'],
                }),
                {
                    then: objectSchema({
                        properties: { value: numberSchema() },
                        required: ['value'],
                    }),
                    else: objectSchema({ properties: { value: false } }),
                }
            );

            expectGenerated(schema.toJSON(), {
                Schema: '{ kind: "number"; value: number } | { kind?: string; value?: never }',
            });
        });

        test('an additionalProperties no value is valid for allows no other key', () => {
            // Juniper gives other keys the properties' types, as an index signature of never would
            expectGenerated(fixtures.neverAdditional.toJSON(), { Schema: '{ a: string }' });
        });

        test('a pattern of some keys leaves the values of the others', () => {
            // Juniper gives every key the pattern's type too, so no object with `A` has its type
            const schema = objectSchema({ properties: { A: numberSchema() } }).patternProperties(
                '^[a-z]+$',
                stringSchema()
            );

            expectGenerated(schema.toJSON(), { Schema: '{ A?: number; [key: string]: unknown }' });
        });

        test('a dependent of a closed object adds no key it rejects', () => {
            // Juniper's type also allows `b`, which `additionalProperties: false` rejects, as it only reads the
            // `properties` beside it
            const schema = objectSchema({
                properties: { a: stringSchema() },
                additionalProperties: false,
            }).dependentSchemas('a', objectSchema({ properties: { b: stringSchema() } }));

            expectGenerated(schema.toJSON(), { Schema: '{ a?: string } & ({ a?: never } | {})' });
        });

        test('a closed object rejects the keys of an allOf member', () => {
            // Juniper's type is the intersection, which also allows `b`, though `additionalProperties` only reads the
            // `properties` beside it
            const schema = objectSchema({
                properties: { a: stringSchema() },
                additionalProperties: false,
            }).allOf(objectSchema({ properties: { b: numberSchema() } }));

            expectGenerated(schema.toJSON(), { Schema: '{ a?: string }' });
        });

        test('an object without properties is any object, not an empty object', () => {
            expectGenerated(objectSchema().toJSON(), { Schema: 'Record<string, unknown>' });
        });
    });
});
