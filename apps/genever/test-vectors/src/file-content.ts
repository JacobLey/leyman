/* eslint-disable import-x/no-extraneous-dependencies -- The whole file is only loaded by the populate-files target */
import type { Schema } from 'juniper';
import type { PopulateFileParams } from 'load-populate-files';
import type { RejectedSample } from './sample-schemas.js';
import { Ajv } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import * as fc from 'fast-check';
import { components } from 'juniper';
import { makeArbitrary } from 'juniper-arbitrary';
import { invalidSchemas, strictSchemas, unsupportedSchemas } from './error-schemas.js';
import * as juniperSchemas from './juniper-schemas.js';
import * as openApiSchemas from './openapi-schemas.js';
import { sampleSchemas } from './sample-schemas.js';

// Accepts nothing, so has no samples
const withoutSamples = new Set(['never']);
// Enough values to reach each branch of a fixture, from a fixed seed so the files only change with the fixtures
const sampleCount = 25;
const seed = 42;

/**
 * Values a schema accepts.
 *
 * @param schema - Juniper schema
 * @returns samples, the same for the same schema
 */
const samplesOf = async (schema: Schema<unknown>): Promise<unknown[]> =>
    fc.sample(makeArbitrary(schema), { numRuns: sampleCount, seed });

const ajv = new Ajv2020({
    strict: false,
    // OpenAPI's, which only name how a number is stored
    formats: { int32: true, int64: true, float: true, double: true },
});
// Draft-07 ignores the keywords beside a `$ref` (https://json-schema.org/draft-07/draft-handrews-json-schema-01#rfc.section.8.3),
// which Ajv only does with `ignoreKeywordsWithRef`, and even then it still applies `type`. It logs each schema that has
// them, so its logger is off.
// eslint-disable-next-line @typescript-eslint/no-deprecated -- Ajv's only way to ignore the keywords beside a $ref
const ajvDraft07 = new Ajv({ strict: false, ignoreKeywordsWithRef: true, logger: false });
const draft07 = 'http://json-schema.org/draft-07/schema#';

/**
 * Check every sample is valid, as they are written by hand.
 *
 * @param name - case the samples are of, which the error names
 * @param schema - schema the samples must be valid against
 * @param samples - what the schema must accept
 * @returns the same samples, once checked
 * @throws {Error} if the schema rejects one
 */
const validSamples = (
    name: string,
    schema: unknown,
    samples: readonly unknown[]
): readonly unknown[] => {
    const validate = (
        (schema as { $schema?: unknown }).$schema === draft07 ? ajvDraft07 : ajv
    ).compile(schema as object);
    for (const sample of samples) {
        if (!validate(sample)) {
            throw new Error(`Sample ${JSON.stringify(sample)} of ${name} is invalid`);
        }
    }
    return samples;
};

/**
 * Check every rejected value is invalid, as they are written by hand.
 *
 * @param name - case the values are of, which the error names
 * @param schema - schema the values must be invalid against
 * @param rejected - what the schema must reject
 * @returns the same values, once checked
 * @throws {Error} if the schema accepts one
 */
const invalidSamples = (
    name: string,
    schema: unknown,
    rejected: readonly RejectedSample[]
): readonly RejectedSample[] => {
    const validate = ajv.compile(schema as object);
    for (const { value } of rejected) {
        if (validate(value)) {
            throw new Error(`Rejected value ${JSON.stringify(value)} of ${name} is valid`);
        }
    }
    return rejected;
};

// Each OpenAPI version, and how Juniper writes its schemas' components
const openApiVersions = [
    { openapi: '3.0.3', options: { openApi30: true } },
    { openapi: '3.1.0', options: { definitionsPath: '#/components/schemas/' } },
] as const;

const fixtures = await Promise.all(
    Object.entries(juniperSchemas).map(async ([name, juniperSchema]) => {
        const schema = juniperSchema as Schema<unknown>;
        return {
            filePath: `./fixtures/${name}.json`,
            content: {
                schema: schema.toJSON(),
                samples: withoutSamples.has(name) ? [] : await samplesOf(schema),
            },
        };
    })
);

const openApiSamples = {
    Address: await samplesOf(openApiSchemas.address),
    User: await samplesOf(openApiSchemas.user),
    TreeNode: await samplesOf(openApiSchemas.tree),
};

export default [
    ...fixtures,
    ...openApiVersions.map(({ openapi, options }) => ({
        filePath: `./openapi/${openapi}.json`,
        content: {
            document: {
                openapi,
                info: { title: 'API', version: '1.0.0' },
                paths: {},
                components: {
                    schemas: components([openApiSchemas.user, openApiSchemas.tree], options),
                },
            },
            samples: openApiSamples,
        },
    })),
    ...Object.entries(sampleSchemas).map(([name, { schema, samples, rejected }]) => ({
        filePath: `./samples/${name}.json`,
        content: {
            schema,
            samples: validSamples(name, schema, samples),
            ...(rejected && { rejected: invalidSamples(name, schema, rejected) }),
        },
    })),
    {
        filePath: './errors.json',
        content: {
            invalid: invalidSchemas,
            strict: strictSchemas,
            unsupported: unsupportedSchemas,
        },
    },
] satisfies readonly PopulateFileParams[];
