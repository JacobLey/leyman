import type { JsonSchema, Schema } from 'juniper';
import type { ValidatorOptions } from './lib/ajv.js';
import type { JuniperValidator } from './lib/validator.js';
import { isSchema } from 'juniper';
import { addMetadataKeywords, compile, createAjv } from './lib/ajv.js';
import { checkProtoKeys } from './lib/proto-keys.js';
import { draft2020Converter, toJuniperValidator } from './lib/validator.js';

export type { ValidatorOptions } from './lib/ajv.js';
export type { JuniperValidator } from './lib/validator.js';
export { type StandaloneModule, standaloneModule } from './standalone-module.js';

export const makeValidator = <T>(
    schema: JsonSchema<T> | Schema<T>,
    options?: ValidatorOptions
): JuniperValidator<T> => {
    const json = isSchema(schema) ? schema.toJSON({ schema: true }) : schema;
    const ajv = createAjv(options);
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
