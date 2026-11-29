import type { SchemaType } from 'juniper';
import type { JuniperValidator } from 'juniper-validator';
import { booleanSchema, objectSchema } from 'juniper';
import { makeValidator } from 'juniper-validator';
import { bindingsSchema } from 'lifecycle-planner';
import { stagesSchema } from '#internal/lifecycle/schema.js';

const lifecyclePluginOptionsSchema = objectSchema({
    title: 'nx-lifecycle plugin',
    description: 'Infer Nx targets as high level workflows',
    properties: {
        stages: stagesSchema,
        bindings: bindingsSchema,
        warnUnusedBindings: booleanSchema({
            description:
                'Warn about a binding no project defines the target of, which is usually a typo. Turn it off when bindings are written for targets projects add later.',
            default: true,
        }),
    },
    required: ['stages', 'bindings'],
    additionalProperties: false,
});
export type LifecyclePluginOptions = SchemaType<typeof lifecyclePluginOptionsSchema>;

export const assertLifecyclePluginOptions: JuniperValidator<LifecyclePluginOptions>['assert'] =
    makeValidator(lifecyclePluginOptionsSchema).assert;
