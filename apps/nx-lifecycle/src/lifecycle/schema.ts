import type { SchemaType } from 'juniper';
import type { JuniperValidator } from 'juniper-validator';
import type { LifecycleConfig } from 'lifecycle-planner';
import type { DependsOn } from '#schemas';
import { booleanSchema, customSchema, mergeSchema, objectSchema, stringSchema } from 'juniper';
import { makeValidator } from 'juniper-validator';
import { makeStagesSchema, bindingsSchema as standardBindingsSchema } from 'lifecycle-planner';
import { dependsOnSchema } from '#schemas';

/**
 * Turns off the error for a binding whose target no project has.
 */
export const allowUnusedBindingsSchema = booleanSchema({
    description:
        'Accepts a binding whose target no project has. That fails otherwise, as it is usually a typo. For bindings written before projects add the targets.',
    default: false,
});

const checkAndDryRunSchema = objectSchema({
    properties: {
        $schema: stringSchema({
            description: 'Path or URL to the JSON schema for this file',
            format: 'uri-reference',
        }).example(
            'https://raw.githubusercontent.com/JacobLey/leyman/refs/heads/main/apps/nx-lifecycle/out/schema.json'
        ),
        check: booleanSchema({
            description:
                'Writes nothing, and fails if any file is out of date. Files are only written with false. Defaults to true, or false with dryRun.',
        }),
        unsafeCheckInCi: booleanSchema({
            description:
                'Checks in CI and writes anywhere else, so what a run does depends on where it runs. Fails together with check.',
        }),
        dryRun: booleanSchema({
            description:
                'Load files and content, but do not write anything. Only fails on files that are out of date if check is true.',
        }),
        allowUnusedBindings: allowUnusedBindingsSchema,
    },
});

type Dependency = DependsOn[number];

// The planner's schemas are Standard JSON Schemas, wrapped as custom Juniper schemas to compose here.
export const stagesSchema = customSchema<LifecycleConfig<Dependency>['stages']>(
    makeStagesSchema(dependsOnSchema)['~standard'].jsonSchema.input({
        target: 'draft-2020-12',
    })
);
export const bindingsSchema = customSchema<LifecycleConfig<Dependency>['bindings']>(
    standardBindingsSchema['~standard'].jsonSchema.input({ target: 'draft-2020-12' })
);

const lifecycleOptionsSchema = checkAndDryRunSchema
    .title('lifecycle')
    .description('Inject Nx targets as high level workflows')
    .properties({
        stages: stagesSchema,
        bindings: bindingsSchema,
    })
    .required(['stages', 'bindings'])
    .additionalProperties(false);
export type LifecycleOptions = SchemaType<typeof lifecycleOptionsSchema>;
export const lifecycleOptions = lifecycleOptionsSchema.toJSON({ schema: true });
export const lifecycleOptionsValidator: JuniperValidator<LifecycleOptions> = makeValidator(
    lifecycleOptions,
    { formats: { 'uri-reference': true } }
);

const lifecycleOptionsOrConfigSchema = mergeSchema().oneOf([
    lifecycleOptionsSchema,
    checkAndDryRunSchema
        .properties({
            configFile: stringSchema(),
            cwd: stringSchema(),
        })
        .additionalProperties(false),
]);

export const lifecycleOptionsOrConfig = lifecycleOptionsOrConfigSchema
    .metadata({
        version: 1,
        outputCapture: 'direct-nodejs',
        cli: 'nx',
    })
    .toJSON();
export type LifecycleOptionsOrConfig = SchemaType<typeof lifecycleOptionsOrConfigSchema>;
