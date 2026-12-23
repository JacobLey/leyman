import type { Ajv2020 } from 'ajv/dist/2020.js';
import type { JsonSchema, Schema } from 'juniper';
import type { ValidatorOptions } from './lib/ajv.js';
import type { JuniperValidator } from './lib/validator.js';
import { isSchema } from 'juniper';
import { addMetadataKeywords, compile, createAjv } from './lib/ajv.js';
import { checkProtoKeys } from './lib/proto-keys.js';
import { checkId, nestedObjects } from './lib/schema-ids.js';
import { draft2020Converter, toJuniperValidator } from './lib/validator.js';

export type { ValidatorOptions } from './lib/ajv.js';
export type { JuniperValidator } from './lib/validator.js';
export { type StandaloneModule, standaloneModule } from './standalone-module.js';

/**
 * Check the ids of a schema and of Ajv's `schemas` option, with the options that have Ajv write them into the code it
 * runs.
 *
 * @param ajv - Ajv instance to compile with
 * @param json - JSON Schema
 * @throws {Error} for an id holding `*\/`
 */
const checkSourceIds = ({ opts }: Ajv2020, json: unknown): void => {
    if (opts.code.source !== true && !opts.code.process) {
        return;
    }
    const labelled: [label: string, json: unknown][] = [['Schema', json]];
    if (opts.schemas) {
        for (const [name, added] of Object.entries(opts.schemas)) {
            labelled.push([`Schema ${JSON.stringify(name)} of Ajv's \`schemas\` option`, added]);
        }
    }
    for (const [label, checked] of labelled) {
        for (const value of nestedObjects(checked)) {
            checkId(
                value,
                opts.schemaId,
                label,
                "makeValidator can't compile with Ajv's `code.source` or `code.process` option"
            );
        }
    }
};

export const makeValidator = <T>(
    schema: JsonSchema<T> | Schema<T>,
    options?: ValidatorOptions
): JuniperValidator<T> => {
    const json = isSchema(schema) ? schema.toJSON({ schema: true }) : schema;
    const ajv = createAjv(options);
    checkSourceIds(ajv, json);
    if (isSchema(schema)) {
        addMetadataKeywords(ajv, json);
    }
    const validate = compile(ajv, json, '`makeValidator(schema, { formats: idnFormats })`');
    checkProtoKeys(ajv, validate, Boolean(options?.useDefaults));
    return toJuniperValidator<T>(
        validate,
        isSchema(schema) ? schema['~standard'].jsonSchema : draft2020Converter(schema)
    );
};

export type ValidatorType<T extends JuniperValidator<unknown>> = T extends {
    is: (x: unknown) => x is infer V;
}
    ? V
    : never;
export type AssertionType<T extends JuniperValidator<unknown>> = T['assert'];
