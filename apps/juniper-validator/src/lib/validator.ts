/**
 * What every validator shares, whether `makeValidator` compiled it at runtime or `standaloneModule` generated it at
 * build time: issues from Ajv's errors, and the `JuniperValidator` around a validate function.
 *
 * Nothing here is imported from Ajv, not even its types, so `juniper-validator/standalone` can load this without Ajv's
 * compiler, and its declarations don't make Ajv's types part of the public surface.
 */
import type { StandardJSONSchemaV1, StandardSchemaV1 } from '@standard-schema/spec';

export interface JuniperValidator<T> extends StandardSchemaV1<T>, StandardJSONSchemaV1<T> {
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Both interfaces declare `~standard`, so it must be declared as their combination
    readonly '~standard': StandardJSONSchemaV1.Props<T> & StandardSchemaV1.Props<T>;
    is: (x: unknown) => x is T;
    assert: (x: unknown) => asserts x is T;
    /**
     * Shorthand for StandardSchema
     */
    validate: (value: unknown) => StandardSchemaV1.Result<T>;
}

/**
 * An error of Ajv's, as far as issues are made from it: issues carry every other property Ajv sets too, such as
 * `schemaPath`, and with `verbose`, `schema`, `parentSchema` and `data`.
 */
export interface AjvError {
    readonly keyword: string;
    readonly instancePath: string;
    readonly params: Readonly<Record<string, unknown>>;
    readonly message?: string;
}

/**
 * A validate function compiled by Ajv, at runtime or as standalone code: whether a value is valid, with the errors of
 * the last failed call on `errors`.
 */
export interface AjvValidate {
    (data: unknown): boolean;
    readonly errors?: readonly AjvError[] | null;
}

/**
 * Convert Ajv's `instancePath` (a JSON Pointer) to a Standard Schema path.
 * Array indices become numbers, and a missing or extra property is placed at that property
 * rather than the object that lacks (or has) it.
 *
 * @param error - Ajv error
 * @param value - validated value, used to tell array indices from object keys
 * @returns path to the invalid value
 */
const toPath = (error: AjvError, value: unknown): PropertyKey[] => {
    const path: PropertyKey[] = [];
    if (error.instancePath) {
        let current = value;
        for (const segment of error.instancePath.slice(1).split('/')) {
            const key = segment.replaceAll('~1', '/').replaceAll('~0', '~');
            if (Array.isArray(current)) {
                const index = Number(key);
                path.push(index);
                current = current[index];
            } else {
                path.push(key);
                current = (current as Record<string, unknown>)[key];
            }
        }
    }
    // Missing and extra properties are placed at that property
    const { params } = error;
    const property =
        params.missingProperty ?? params.additionalProperty ?? params.unevaluatedProperty;
    if (typeof property === 'string') {
        path.push(property);
    }
    return path;
};

/**
 * Format an issue path for an error message, as a JSON Pointer (RFC 6901), or `(root)` for the value itself, whose
 * pointer is empty.
 *
 * @param path - issue path, from {@link toPath}
 * @returns JSON Pointer, e.g. `/users/0/name`
 */
const formatPath = (path: readonly PropertyKey[]): string =>
    path.length === 0
        ? '(root)'
        : path.map(key => `/${String(key).replaceAll('~', '~0').replaceAll('/', '~1')}`).join('');

/**
 * The issues of the last failed validation of `value`, as `validate` and `assert` report them.
 *
 * @param validator - Ajv validate function whose last call failed
 * @param value - value that failed validation
 * @returns issues with paths and messages
 */
const toIssues = (
    validator: AjvValidate,
    value: unknown
): (AjvError & { message: string; path: PropertyKey[] })[] =>
    validator.errors!.map(error => ({
        ...error,
        // Ajv omits messages with `messages: false`
        message: error.message ?? `must pass "${error.keyword}" keyword validation`,
        path: toPath(error, value),
    }));

/**
 * Standard JSON Schema of a plain JSON Schema object, which can only be given as the draft it is written in.
 *
 * @param json - JSON Schema (draft 2020-12)
 * @returns converter that returns `json` for the `draft-2020-12` target, and throws for the others
 */
export const draft2020Converter = (
    json: Record<string, unknown>
): StandardJSONSchemaV1.Converter => {
    const converter: StandardJSONSchemaV1.Converter = {
        input: ({ target }) => {
            if (target === 'draft-2020-12') {
                return json;
            }
            throw new Error(`JSON Schema target: "${target}" not supported`);
        },
        output: standard => converter.input(standard),
    };
    return converter;
};

/**
 * Wrap an Ajv validate function as a `JuniperValidator`.
 *
 * @param validator - Ajv validate function
 * @param jsonSchema - Standard JSON Schema of the schema it validates
 * @returns the `JuniperValidator`, reporting Ajv's errors as issues
 */
export const toJuniperValidator = <T>(
    validator: AjvValidate,
    jsonSchema: StandardJSONSchemaV1.Converter
): JuniperValidator<T> => {
    const validate = (value: unknown): StandardSchemaV1.Result<T> => {
        if (validator(value)) {
            return {
                value: value as T,
            };
        }
        return { issues: toIssues(validator, value) };
    };

    return {
        is: (x): x is T => validator(x),
        assert: x => {
            if (validator(x)) {
                return;
            }
            throw new Error(
                [
                    'Value does not match schema:',
                    ...toIssues(validator, x).map(
                        issue => `  ${formatPath(issue.path)}: ${issue.message}`
                    ),
                ].join('\n'),
                { cause: validator.errors }
            );
        },
        '~standard': {
            version: 1,
            vendor: 'juniper',
            validate,
            jsonSchema,
        },
        validate,
    };
};
