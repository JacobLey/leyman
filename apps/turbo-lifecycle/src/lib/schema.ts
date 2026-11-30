import type { SchemaType } from 'juniper';
import type { JuniperValidator } from 'juniper-validator';
import type { LifecycleConfig as GenericLifecycleConfig } from 'lifecycle-planner';
import { arraySchema, customSchema, objectSchema, stringSchema } from 'juniper';
import { makeValidator } from 'juniper-validator';
import { bindingsSchema, makeStagesSchema } from 'lifecycle-planner';

/**
 * A `dependsOn` list as Turborepo writes it.
 */
const dependsOnSchema = arraySchema(
    stringSchema({
        description:
            'A Turborepo dependency: `task` in the same package, `^task` in the packages it depends on, `pkg#task` in one package, or `//#task` in the root',
        minLength: 1,
    })
);

const lifecycleConfigSchema = objectSchema({
    title: 'turbo-lifecycle',
    description:
        'Lifecycle stages and the tasks bound to them, written into turbo.json by turbo-lifecycle',
    properties: {
        $schema: stringSchema({
            description: 'Path or URL to the JSON schema for this file',
            format: 'uri-reference',
        }).example(
            'https://raw.githubusercontent.com/JacobLey/leyman/refs/heads/main/apps/turbo-lifecycle/out/schema.json'
        ),
        // The planner's schemas are Standard JSON Schemas, wrapped as custom Juniper schemas to compose here.
        stages: customSchema<GenericLifecycleConfig<string>['stages']>(
            makeStagesSchema(dependsOnSchema)['~standard'].jsonSchema.input({
                target: 'draft-2020-12',
            })
        ),
        bindings: customSchema<GenericLifecycleConfig<string>['bindings']>(
            bindingsSchema['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
        ),
    },
    required: ['stages', 'bindings'],
    additionalProperties: false,
});

export type LifecycleConfig = SchemaType<typeof lifecycleConfigSchema>;

/**
 * JSON schema of `lifecycle.json`, published as `out/schema.json`.
 */
export const lifecycleConfigJsonSchema = lifecycleConfigSchema.toJSON({ schema: true });

export const lifecycleConfigValidator: JuniperValidator<LifecycleConfig> = makeValidator(
    lifecycleConfigJsonSchema,
    { formats: { 'uri-reference': true } }
);

const turboTaskSchema = objectSchema({
    properties: {
        description: stringSchema(),
        dependsOn: arraySchema(stringSchema()),
    },
});

/**
 * The parts of a `turbo.json` that turbo-lifecycle reads. Turborepo validates the rest.
 */
const turboJsonSchema = objectSchema({
    properties: {
        extends: arraySchema(stringSchema()),
        tasks: objectSchema({
            properties: {},
            additionalProperties: turboTaskSchema,
        }),
    },
});

export type TurboTask = SchemaType<typeof turboTaskSchema>;

export const turboJsonValidator: JuniperValidator<SchemaType<typeof turboJsonSchema>> =
    makeValidator(turboJsonSchema);

const workspacePackageSchema = objectSchema({
    properties: {
        name: stringSchema(),
        path: stringSchema(),
    },
    required: ['name', 'path'],
});

/**
 * What `turbo ls --output=json` prints, as far as turbo-lifecycle reads it.
 */
const turboLsSchema = objectSchema({
    properties: {
        packages: objectSchema({
            properties: {
                items: arraySchema(workspacePackageSchema),
            },
            required: ['items'],
        }),
    },
    required: ['packages'],
});

export const turboLsValidator: JuniperValidator<SchemaType<typeof turboLsSchema>> =
    makeValidator(turboLsSchema);

const dryRunTaskSchema = objectSchema({
    properties: {
        taskId: stringSchema(),
        task: stringSchema(),
        package: stringSchema(),
        command: stringSchema(),
        dependencies: arraySchema(stringSchema()),
    },
    required: ['taskId', 'task', 'package', 'command', 'dependencies'],
});

/**
 * What `turbo run --dry=json` prints, as far as turbo-lifecycle reads it.
 */
const turboDryRunSchema = objectSchema({
    properties: {
        tasks: arraySchema(dryRunTaskSchema),
    },
    required: ['tasks'],
});

export type DryRunTask = SchemaType<typeof dryRunTaskSchema>;

export const turboDryRunValidator: JuniperValidator<SchemaType<typeof turboDryRunSchema>> =
    makeValidator(turboDryRunSchema);
