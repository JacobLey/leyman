import type { JsonSchema } from 'juniper';
import type { ValidatorOptions } from 'juniper-validator';

interface ReplacedValue {
    readonly title: string;
    readonly schema: JsonSchema<unknown>;
    readonly options: ValidatorOptions;
    readonly json: string;
    readonly paths: readonly (readonly (number | string)[])[];
}

/**
 * Values that Ajv's options replace or remove while an issue below them stands, with the paths of the issues.
 */
export const replacedValues: readonly ReplacedValue[] = [
    {
        title: 'replaced by coerceTypes',
        schema: {
            type: 'object',
            properties: {
                tags: {
                    // The first fails at the item, and the last replaces the array with `null`
                    oneOf: [
                        { type: 'array', items: { type: 'integer' } },
                        { type: 'string' },
                        { type: 'null' },
                    ],
                },
            },
        },
        options: { coerceTypes: 'array' },
        json: '{"tags":[""]}',
        paths: [['tags', 0], ['tags']],
    },
    {
        title: 'removed by removeAdditional',
        schema: {
            type: 'object',
            allOf: [
                {
                    type: 'object',
                    properties: {
                        extra: { type: 'object', properties: { a: { type: 'integer' } } },
                    },
                },
                { type: 'object', additionalProperties: false },
            ],
        },
        options: { allErrors: true, removeAdditional: true },
        json: '{"extra":{"a":"x"}}',
        paths: [['extra', 'a']],
    },
];
