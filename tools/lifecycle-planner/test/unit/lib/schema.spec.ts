import type { StandardJSONSchemaV1 } from '@standard-schema/spec';
import type { LifecycleConfig, LifecycleStage, StagesSchema } from 'lifecycle-planner';
import type { ObjectDependency } from '#test/helpers/formats.js';
import { expectTypeOf } from 'expect-type';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { arraySchema, customSchema, stringSchema } from 'juniper';
import { makeArbitrary } from 'juniper-arbitrary';
import { makeValidator } from 'juniper-validator';
import { bindingsSchema, makeStagesSchema, planLifecycle } from 'lifecycle-planner';
import { suite, test } from 'mocha-chain';
import { turboFormat } from '#test/helpers/formats.js';

const targets = ['draft-2020-12', 'draft-07', 'openapi-3.0'] as const;

const hooksJson = {
    type: 'array',
    uniqueItems: true,
    items: {
        type: 'string',
        description: 'Name of a hook, which becomes the `stage:hook` target',
        not: {
            description: '`_` is reserved for the stage anchor, `stage:_`',
            pattern: '^_$',
        },
        minLength: 1,
    },
};

const bindingsJson = {
    type: 'object',
    description: 'Bind targets to hooks',
    additionalProperties: {
        type: 'string',
        description: 'Name of hook in `stage:hook` format',
    },
};

const dependsOnSchema = arraySchema(stringSchema({ minLength: 1 }));

/**
 * A `dependsOn` schema that renders the options it is given, so a test sees what reaches it.
 */
const echoSchema: StandardJSONSchemaV1<readonly ObjectDependency[], readonly string[]> = {
    '~standard': {
        version: 1,
        vendor: 'test',
        jsonSchema: {
            input: options => ({ input: options }),
            output: options => ({ output: options }),
        },
    },
};

const render = (
    schema: StandardJSONSchemaV1,
    target: StandardJSONSchemaV1.Target
): Record<'input' | 'output', Record<string, unknown>> => ({
    input: schema['~standard'].jsonSchema.input({ target }),
    output: schema['~standard'].jsonSchema.output({ target }),
});

suite('Schemas', () => {
    for (const target of targets) {
        suite(target, () => {
            test('Renders bindings', () => {
                expect(render(bindingsSchema, target)).to.deep.equal({
                    input: bindingsJson,
                    output: bindingsJson,
                });
            });

            test('Renders stages around the dependsOn schema', () => {
                const json = {
                    type: 'object',
                    description: 'Lifecycle stages by name',
                    additionalProperties: {
                        type: 'object',
                        properties: {
                            dependsOn: { type: 'array', items: { type: 'string', minLength: 1 } },
                            hooks: hooksJson,
                        },
                        additionalProperties: false,
                    },
                };
                expect(render(makeStagesSchema(dependsOnSchema), target)).to.deep.equal({
                    input: json,
                    output: json,
                });
            });
        });
    }

    suite('Unsupported target', () => {
        for (const [name, schema] of [
            ['bindings', bindingsSchema],
            ['stages', makeStagesSchema(echoSchema)],
        ] as const) {
            test(`Throws for ${name}`, () => {
                expect(() => schema['~standard'].jsonSchema.input({ target: 'draft-04' })).to.throw(
                    'JSON Schema target "draft-04" is not supported'
                );
                expect(() =>
                    schema['~standard'].jsonSchema.output({ target: 'draft-04' })
                ).to.throw('JSON Schema target "draft-04" is not supported');
            });
        }
    });

    suite('dependsOn schema', () => {
        test('Renders input and output with the options given', () => {
            const stagesSchema = makeStagesSchema(echoSchema);
            const options = { target: 'openapi-3.0', libraryOptions: { strict: true } } as const;

            expect(
                stagesSchema['~standard'].jsonSchema.input(options)
            ).to.have.deep.nested.property('additionalProperties.properties.dependsOn', {
                input: options,
            });
            expect(
                stagesSchema['~standard'].jsonSchema.output(options)
            ).to.have.deep.nested.property('additionalProperties.properties.dependsOn', {
                output: options,
            });
        });

        test('Is a Standard JSON Schema of lifecycle-planner', () => {
            const stagesSchema = makeStagesSchema(echoSchema);

            expect(stagesSchema['~standard']).to.include({
                version: 1,
                vendor: 'lifecycle-planner',
            });
            expect(bindingsSchema['~standard']).to.include({
                version: 1,
                vendor: 'lifecycle-planner',
            });
        });

        test('Renders a Juniper schema for the target requested', () => {
            const stagesSchema = makeStagesSchema(arraySchema(stringSchema().nullable()));

            expect(
                stagesSchema['~standard'].jsonSchema.input({ target: 'openapi-3.0' })
            ).to.have.deep.nested.property('additionalProperties.properties.dependsOn.items', {
                type: 'string',
                nullable: true,
            });
            expect(
                stagesSchema['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
            ).to.have.deep.nested.property('additionalProperties.properties.dependsOn.items', {
                type: ['string', 'null'],
            });
        });
    });

    test('Renders a new JSON Schema each call', () => {
        const stagesSchema = makeStagesSchema(dependsOnSchema);
        const first = stagesSchema['~standard'].jsonSchema.input({ target: 'draft-2020-12' });
        first.description = 'Changed';

        expect(
            stagesSchema['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
        ).to.have.property('description', 'Lifecycle stages by name');
    });

    suite('Validation', () => {
        const validator = makeValidator(
            render(makeStagesSchema(dependsOnSchema), 'draft-2020-12').input
        );

        test('Accepts stages', () => {
            expect(
                validator.is({
                    build: { dependsOn: ['^build'], hooks: ['pre', 'run'] },
                    test: { dependsOn: ['build'] },
                })
            ).to.equal(true);
        });

        test('Rejects the anchor as a hook', () => {
            expect(validator.is({ build: { hooks: ['_'] } })).to.equal(false);
        });

        test('Rejects a hook listed twice', () => {
            expect(validator.is({ build: { hooks: ['run', 'run'] } })).to.equal(false);
        });

        test('Rejects an empty hook', () => {
            expect(validator.is({ build: { hooks: [''] } })).to.equal(false);
        });

        test('Rejects a dependency the dependsOn schema rejects', () => {
            expect(validator.is({ build: { dependsOn: [''] } })).to.equal(false);
        });

        test('Rejects a binding to anything but a hook name', () => {
            expect(
                makeValidator(render(bindingsSchema, 'draft-2020-12').input).is({ tsc: 1 })
            ).to.equal(false);
        });
    });

    suite('Types', () => {
        test('Describe the config the planner accepts', () => {
            expectTypeOf<StandardJSONSchemaV1.InferInput<typeof bindingsSchema>>().toEqualTypeOf<
                LifecycleConfig<string>['bindings']
            >();
        });

        test('Infer stages from the Standard types of the dependsOn schema', () => {
            const stagesSchema = makeStagesSchema(echoSchema);

            expectTypeOf(stagesSchema).toEqualTypeOf<StagesSchema<ObjectDependency, string>>();
            expectTypeOf<StandardJSONSchemaV1.InferInput<typeof stagesSchema>>().toEqualTypeOf<
                Readonly<Record<string, LifecycleStage<ObjectDependency>>>
            >();
            expectTypeOf<StandardJSONSchemaV1.InferOutput<typeof stagesSchema>>().toEqualTypeOf<
                Readonly<Record<string, LifecycleStage<string>>>
            >();
        });

        test('Infers the dependency type of a Juniper schema', () => {
            expectTypeOf(makeStagesSchema(dependsOnSchema)).toEqualTypeOf<StagesSchema<string>>();
        });

        test('Take the dependency type of a schema without Standard types', () => {
            const untypedSchema = {
                '~standard': {
                    version: 1,
                    vendor: 'test',
                    jsonSchema: dependsOnSchema['~standard'].jsonSchema,
                },
            } as const;
            expectTypeOf(makeStagesSchema(untypedSchema)).toEqualTypeOf<StagesSchema<unknown>>();
            expectTypeOf(makeStagesSchema<string>(untypedSchema)).toEqualTypeOf<
                StagesSchema<string>
            >();
        });
    });

    test('Plans any stages the schema allows', async () => {
        const stagesSchema = customSchema<LifecycleConfig<string>['stages']>(
            render(makeStagesSchema(dependsOnSchema), 'draft-2020-12').input
        );
        await fc.assert(
            fc.asyncProperty(makeArbitrary(stagesSchema), stages => {
                planLifecycle({ stages, bindings: {} }, turboFormat);
            }),
            { seed: 42 }
        );
    });
});
