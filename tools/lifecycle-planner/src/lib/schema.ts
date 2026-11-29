import type { ArraySchema, ObjectSchema } from 'juniper';
import { arraySchema, objectSchema, stringSchema } from 'juniper';

/**
 * Hooks of a stage: unique, non-empty names other than `_`.
 */
export const hooksSchema = arraySchema({
    items: stringSchema({
        description: 'Name of a hook, which becomes the `stage:hook` target',
        minLength: 1,
    }).not(
        stringSchema({
            description: '`_` is reserved for the stage anchor, `stage:_`',
            pattern: '^_$',
        })
    ),
    uniqueItems: true,
});

/**
 * Target names mapped to the hook they run in.
 */
export const bindingsSchema = objectSchema({
    description: 'Bind targets to hooks',
    properties: {},
    additionalProperties: stringSchema({
        description: 'Name of hook in `stage:hook` format',
    }),
});

/**
 * Schema of stages by name, around the task runner's `dependsOn` schema.
 *
 * @template DependsOnSchema - the task runner's `dependsOn` schema
 */
export type StagesSchema<DependsOnSchema extends ArraySchema> = ObjectSchema<
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- `{}`: stages are only additional properties, as Juniper types them
    {},
    never,
    ObjectSchema<{ dependsOn: DependsOnSchema; hooks: typeof hooksSchema }>
>;

/**
 * Stages by name, each with its hooks and the dependencies the task runner accepts.
 *
 * @param dependsOnSchema - the task runner's `dependsOn` schema, e.g. an array of strings
 * @returns schema of an object with a stage per key
 */
export const makeStagesSchema = <DependsOnSchema extends ArraySchema>(
    dependsOnSchema: DependsOnSchema
): StagesSchema<DependsOnSchema> =>
    objectSchema({
        description: 'Lifecycle stages by name',
        properties: {},
        additionalProperties: objectSchema({
            properties: {
                dependsOn: dependsOnSchema,
                hooks: hooksSchema,
            },
        }),
    });
