import type { StandardJSONSchemaV1 } from '@standard-schema/spec';
import type { LifecycleConfig } from './types.js';

/**
 * The targets these schemas render. They use only keywords that read the same in each,
 * so every target gets the same JSON Schema.
 */
const supportedTargets: ReadonlySet<StandardJSONSchemaV1.Target> = new Set([
    'draft-2020-12',
    'draft-07',
    'openapi-3.0',
]);

/**
 * Throws for a target other than the supported ones, as the spec asks of a library that doesn't
 * support one.
 *
 * @see https://github.com/standard-schema/standard-schema/blob/fddcc15431fcae2eccc97a2c9127d2a7f3152c10/packages/spec/src/index.ts#L132
 *
 * @param options - options of the JSON Schema requested
 * @throws {Error} when the target isn't supported
 */
const assertTarget = ({ target }: StandardJSONSchemaV1.Options): void => {
    if (!supportedTargets.has(target)) {
        throw new Error(`JSON Schema target "${target}" is not supported`);
    }
};

/**
 * Wraps JSON Schema renderers as a Standard JSON Schema that checks the target first.
 *
 * @param render - renders JSON Schema for a supported target
 * @param render.input - for the value before validation
 * @param render.output - for the value after validation
 * @returns Standard JSON Schema of `lifecycle-planner`
 */
const standardJsonSchema = <Input, Output>(render: {
    readonly input: StandardJSONSchemaV1.Converter['input'];
    readonly output: StandardJSONSchemaV1.Converter['output'];
}): StandardJSONSchemaV1<Input, Output> => ({
    '~standard': {
        version: 1,
        vendor: 'lifecycle-planner',
        jsonSchema: {
            input: options => {
                assertTarget(options);
                return render.input(options);
            },
            output: options => {
                assertTarget(options);
                return render.output(options);
            },
        },
    },
});

/**
 * Builds a new copy each call, so a caller that modifies the JSON Schema it gets doesn't change
 * the next one.
 *
 * @returns JSON Schema of the hooks of a stage
 */
const hooksJsonSchema = (): Record<string, unknown> => ({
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
});

/**
 * Hooks of a stage: unique, non-empty names other than `_`.
 */
export const hooksSchema: StandardJSONSchemaV1<readonly string[]> = standardJsonSchema({
    input: hooksJsonSchema,
    output: hooksJsonSchema,
});

/**
 * Builds a new copy each call, like {@link hooksJsonSchema}.
 *
 * @returns JSON Schema of target names mapped to their hook
 */
const bindingsJsonSchema = (): Record<string, unknown> => ({
    type: 'object',
    description: 'Bind targets to hooks',
    additionalProperties: {
        type: 'string',
        description: 'Name of hook in `stage:hook` format',
    },
});

/**
 * Target names mapped to the hook they run in.
 */
export const bindingsSchema: StandardJSONSchemaV1<LifecycleConfig<unknown>['bindings']> =
    standardJsonSchema({
        input: bindingsJsonSchema,
        output: bindingsJsonSchema,
    });

/**
 * Builds a new copy each call, like {@link hooksJsonSchema}.
 *
 * @param dependsOn - JSON Schema of the task runner's `dependsOn`
 * @returns JSON Schema of stages by name
 */
const stagesJsonSchema = (dependsOn: Record<string, unknown>): Record<string, unknown> => ({
    type: 'object',
    description: 'Lifecycle stages by name',
    additionalProperties: {
        type: 'object',
        properties: {
            dependsOn,
            hooks: hooksJsonSchema(),
        },
    },
});

/**
 * Schema of stages by name, with the task runner's dependencies.
 *
 * @template Dependency - entry of the task runner's `dependsOn`
 * @template OutputDependency - the entry once validated, when the `dependsOn` schema transforms it
 */
export type StagesSchema<Dependency, OutputDependency = Dependency> = StandardJSONSchemaV1<
    LifecycleConfig<Dependency>['stages'],
    LifecycleConfig<OutputDependency>['stages']
>;

/**
 * Stages by name, each with its hooks and the dependencies the task runner accepts.
 *
 * The type of a dependency is inferred from the Standard types the `dependsOn` schema declares.
 * A schema that doesn't declare them (the `types` property is optional) infers `unknown`, so pass the dependency type instead.
 *
 * @template Dependency - entry of the task runner's `dependsOn`
 * @template OutputDependency - the entry once validated, when the `dependsOn` schema transforms it
 * @param dependsOnSchema - the task runner's `dependsOn` schema, e.g. an array of strings. It renders
 * the `dependsOn` of each stage, with the same options.
 * @returns schema of an object with a stage per key
 */
export const makeStagesSchema = <Dependency, OutputDependency = Dependency>(
    dependsOnSchema: StandardJSONSchemaV1<readonly Dependency[], readonly OutputDependency[]>
): StagesSchema<Dependency, OutputDependency> =>
    standardJsonSchema({
        input: options => stagesJsonSchema(dependsOnSchema['~standard'].jsonSchema.input(options)),
        output: options =>
            stagesJsonSchema(dependsOnSchema['~standard'].jsonSchema.output(options)),
    });
