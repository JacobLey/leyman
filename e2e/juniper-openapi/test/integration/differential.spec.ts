import type { SchemaObject } from 'ajv';
import type { Schema } from 'juniper';
import type { SchemaRecipe } from '#test/helpers/generated-schemas.js';
import { Ajv } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import AjvDraft04 from 'ajv-draft-04';
import * as fc from 'fast-check';
import { expect } from '@leyman/expect';
import { defaultImport } from 'default-import';
import { components } from 'juniper';
import { suite, test } from 'mocha-chain';
import {
    buildDefined,
    buildInline,
    sampleJsonValues,
    schemaRecipe,
} from '#test/helpers/generated-schemas.js';

// eslint-disable-next-line @typescript-eslint/naming-convention -- Holds a class, so it is named like one
const Draft04 = defaultImport(AjvDraft04);

type Accepts = (value: unknown) => boolean;

const ajvOptions = { logger: false, strict: false } as const;

/**
 * Removes the keywords beside every `$ref`, which draft-07 and OpenAPI 3.0 ignore but Ajv applies.
 *
 * @param schema - JSON schema
 * @returns schema as those specifications read it
 */
const ignoreRefSiblings = (schema: object): SchemaObject =>
    JSON.parse(JSON.stringify(schema), (_key, value: unknown) =>
        value !== null && typeof value === 'object' && '$ref' in value
            ? {
                  $ref: value.$ref,
                  ...('definitions' in value && { definitions: value.definitions }),
              }
            : value
    ) as SchemaObject;

const accepts202012 = (schema: Schema<unknown>): Accepts => {
    const ajv = new Ajv2020(ajvOptions);
    const validate = ajv.compile(schema.toJSON());
    return value => validate(value);
};

const outputs: readonly (readonly [
    name: string,
    makeAccepts: (recipe: SchemaRecipe) => Accepts,
])[] = [
    ['without definitions', recipe => accepts202012(buildInline(recipe))],
    [
        'draft-07',
        recipe => {
            const { jsonSchema } = buildDefined(recipe)['~standard'];
            const ajv = new Ajv(ajvOptions);
            const validate = ajv.compile(
                ignoreRefSiblings(jsonSchema.input({ target: 'draft-07' }))
            );
            return value => validate(value);
        },
    ],
    [
        // Keywords of its own (`nullable`, a boolean `exclusiveMinimum`) are those of JSON Schema draft 4
        'OpenAPI 3.0',
        recipe => {
            const schema = buildDefined(recipe);
            const ajv = new Draft04(ajvOptions);
            const validate = ajv.compile({
                ...ignoreRefSiblings(schema.toJSON({ openApi30: true })),
                components: {
                    schemas: ignoreRefSiblings(components([schema], { openApi30: true })),
                },
            });
            return value => validate(value);
        },
    ],
];

/**
 * Compares an output with the 2020-12 output of the same generated schemas.
 *
 * @param isExact - whether the schemas have only keywords that every output can express
 * @param makeAccepts - makes the validator of the output
 */
const compareOutput = async (
    isExact: boolean,
    makeAccepts: (recipe: SchemaRecipe) => Accepts
): Promise<void> => {
    const jsonValues = await sampleJsonValues();
    await fc.assert(
        fc.property(schemaRecipe(isExact), recipe => {
            const schema = buildDefined(recipe);
            const isValid = accepts202012(schema);
            const isValidOutput = makeAccepts(recipe);
            const difference = jsonValues.find(value =>
                isExact
                    ? isValid(value) !== isValidOutput(value)
                    : isValid(value) && !isValidOutput(value)
            );
            expect(difference, JSON.stringify(schema)).to.equal(undefined);
        }),
        { numRuns: 40, seed: 42 }
    );
};

suite('Outputs of generated schemas, compared with 2020-12', () => {
    suite('Accept the same values, when they have every keyword', () => {
        for (const [name, makeAccepts] of outputs) {
            test(name, async () => {
                await compareOutput(true, makeAccepts);
            });
        }
    });

    suite('Never accept less, when they lack a keyword', () => {
        for (const [name, makeAccepts] of outputs) {
            test(name, async () => {
                await compareOutput(false, makeAccepts);
            });
        }
    });
});
