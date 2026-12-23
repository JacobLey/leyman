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
 * The context Ajv's validate functions take as their second argument, which a nested call gets from its parent. With
 * `coerceTypes`, Ajv replaces the value it validates (`'1'` with `1`) by setting `parentData[parentDataProperty]`, the
 * root value included when a parent is passed.
 *
 * Every property is required, as Ajv's own type has it: with `code.es5`, Ajv's code reads each from the context
 * without a default.
 *
 * @see https://github.com/ajv-validator/ajv/blob/0fba0b8e649909613cfce0999b149cd08f4a4987/lib/compile/validate/dataType.ts#L138-L143
 *
 * @see https://github.com/ajv-validator/ajv/blob/0fba0b8e649909613cfce0999b149cd08f4a4987/lib/compile/validate/index.ts#L66-L90
 */
export interface AjvDataContext {
    readonly instancePath: string;
    readonly parentData: Record<string, unknown>;
    readonly parentDataProperty: string;
    readonly rootData: Readonly<Record<string, unknown>> | readonly unknown[];
    readonly dynamicAnchors: Readonly<Record<string, never>>;
}

/**
 * A validate function compiled by Ajv, at runtime or as standalone code: whether a value is valid, with the errors of
 * the last failed call on `errors`.
 */
export interface AjvValidate {
    (data: unknown, context?: AjvDataContext): boolean;
    readonly errors?: readonly AjvError[] | null;
}

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
    typeof value === 'object' && value !== null;

/**
 * Convert Ajv's `instancePath` (a JSON Pointer) to a Standard Schema path.
 * Array indices become numbers, and a missing or extra property is placed at that property
 * rather than the object that lacks (or has) it.
 *
 * The value may no longer hold what an error points to. With `removeAdditional`, one branch can fail inside a property
 * that another then removes. With `coerceTypes: 'array'`, one can fail at an item of a one-item array that another then
 * replaces with a scalar, so a `0` below a scalar was an index. Any other segment without a value is a key.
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
            const isIndex = Array.isArray(current) || (!isObject(current) && key === '0');
            path.push(isIndex ? Number(key) : key);
            current = isObject(current) ? current[key] : undefined;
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
 * @param value - value that failed validation, as Ajv left it (coerced, where it was), whose paths the issues name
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
 * Validate a value, keeping the value Ajv leaves in its place. Options such as `useDefaults` change a nested value in
 * place, but `coerceTypes` replaces the root value itself (`'1'` with `1`, or `'a'` with `['a']` for `'array'`), which
 * only reaches the caller through a parent to set it on.
 *
 * @param validator - Ajv validate function
 * @param value - value to validate
 * @returns whether it is valid, and the value after validation: `value` itself unless the root was coerced
 */
const run = (validator: AjvValidate, value: unknown): { isValid: boolean; value: unknown } => {
    const parentData = { value };
    // Ajv's defaults for a root value, but for the parent. `dynamicAnchors` is written to, so it is new each call.
    const isValid = validator(value, {
        parentData,
        instancePath: '',
        parentDataProperty: 'value',
        // Ajv's type leaves out scalars, which its code takes as any other value
        rootData: value as Readonly<Record<string, unknown>>,
        dynamicAnchors: {},
    });
    return { isValid, value: parentData.value };
};

/**
 * Wrap an Ajv validate function as a `JuniperValidator`.
 *
 * `validate` returns the value as validated, coerced if Ajv's `coerceTypes` replaced it. `is` and `assert` can only
 * vouch for the value they are given, so a value that only matches once it is replaced fails them: `is` returns
 * `false`, and `assert` throws pointing to `validate`.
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
        const result = run(validator, value);
        if (result.isValid) {
            return {
                value: result.value as T,
            };
        }
        return { issues: toIssues(validator, result.value) };
    };

    return {
        is: (x): x is T => {
            const result = run(validator, x);
            return result.isValid && Object.is(result.value, x);
        },
        assert: x => {
            const result = run(validator, x);
            if (result.isValid) {
                if (Object.is(result.value, x)) {
                    return;
                }
                throw new Error(
                    "Value only matches schema once coerced (Ajv's `coerceTypes` option), which replaces the value itself: use `validate()`, which returns the coerced value"
                );
            }
            throw new Error(
                [
                    'Value does not match schema:',
                    ...toIssues(validator, result.value).map(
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
