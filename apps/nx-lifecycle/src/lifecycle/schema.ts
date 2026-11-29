import type { SchemaType } from 'juniper';
import { booleanSchema, mergeSchema, objectSchema, stringSchema } from 'juniper';
import { makeValidator } from 'juniper-validator';
import { bindingsSchema, makeStagesSchema } from 'lifecycle-planner';
import { dependsOnSchema } from '#schemas';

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
                'Fails if references are not already updated, will not overwrite. Defaults to true during CI, false otherwise.',
        }),
        dryRun: booleanSchema({
            description: 'Load files and content, but do not write anything.',
        }),
    },
});

export const stagesSchema = makeStagesSchema(dependsOnSchema);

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
export const isLifecycleOptions = makeValidator(lifecycleOptions, {
    formats: { 'uri-reference': true },
}).is;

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
