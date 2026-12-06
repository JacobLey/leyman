/**
 * Ajv mishandles an own `__proto__` key in two places of a schema, where `makeValidator` would otherwise validate
 * differently from what the schema says, without a word. Only the schemas Ajv compiles are checked, as it reports
 * them, so data and schemas nothing reaches may hold any keys.
 */
import type { AnySchema, ValidateFunction } from 'ajv/dist/2020.js';
import { SchemaEnv } from 'ajv/dist/compile/index.js';

/**
 * Keywords whose keys name properties of the data, which Ajv reads with `__proto__` left out: a schema for a
 * `__proto__` property, a pattern or a dependency named so is never checked. `dependentRequired` and
 * `dependentSchemas` read every key, so they are fine.
 *
 * @see https://github.com/ajv-validator/ajv/blob/0fba0b8e649909613cfce0999b149cd08f4a4987/lib/vocabularies/code.ts#L65-L67
 *
 * @see https://github.com/ajv-validator/ajv/blob/0fba0b8e649909613cfce0999b149cd08f4a4987/lib/vocabularies/applicator/dependencies.ts#L54-L62
 */
const skippingKeywords = ['dependencies', 'patternProperties', 'properties'] as const;

/**
 * The keywords whose schemas Ajv2020 compiles along with the schema holding them: each holds a schema, a list of them,
 * or a map of them. Anything else, such as `$defs`, is only compiled when a `$ref` reaches it.
 *
 * @see https://github.com/ajv-validator/ajv/blob/0fba0b8e649909613cfce0999b149cd08f4a4987/lib/vocabularies/applicator/index.ts#L20-L39
 */
const applicators = {
    one: [
        'additionalProperties',
        'contains',
        'else',
        'if',
        'items',
        'not',
        'propertyNames',
        'then',
        'unevaluatedItems',
        'unevaluatedProperties',
    ],
    list: ['allOf', 'anyOf', 'oneOf', 'prefixItems'],
    map: ['dependencies', 'dependentSchemas', 'patternProperties', 'properties'],
} as const;

/**
 * Whether a value is a schema object, rather than a boolean schema or an array.
 *
 * @param value - value in a schema position
 * @returns whether it is
 */
const isSchemaObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Whether a value holds an own `__proto__` key, at any depth.
 *
 * @param value - JSON value
 * @returns whether it does
 */
const hasProtoKey = (value: unknown): boolean => {
    const pending: unknown[] = [value];
    while (pending.length > 0) {
        const current = pending.pop();
        if (typeof current !== 'object' || current === null) {
            continue;
        }
        if (Object.hasOwn(current, '__proto__')) {
            return true;
        }
        pending.push(...Object.values(current as Record<string, unknown>));
    }
    return false;
};

/**
 * The schemas Ajv compiles along with a schema object: those of its applicators.
 *
 * @param schema - schema object
 * @returns its applicators' schemas, of any kind
 */
const applicatorSchemas = (schema: Readonly<Record<string, unknown>>): unknown[] => [
    ...applicators.one.map(keyword => schema[keyword]),
    ...applicators.list.flatMap(keyword => {
        const list = schema[keyword];
        return Array.isArray(list) ? (list as unknown[]) : [];
    }),
    ...applicators.map.flatMap(keyword => {
        const map = schema[keyword];
        return isSchemaObject(map) ? Object.values(map) : [];
    }),
];

/**
 * The schemas a compiled validator's `$ref`s reached, by the reference Ajv resolved: Ajv keeps each on the
 * environment of the schema it resolved it in (`refs`), compiled or, when inlined, as is.
 *
 * @param validate - validate function Ajv compiled
 * @returns each schema a `$ref` reached, by its resolved reference
 * @see https://github.com/ajv-validator/ajv/blob/0fba0b8e649909613cfce0999b149cd08f4a4987/lib/compile/index.ts#L205-L224
 */
const referencedSchemas = (
    validate: Pick<ValidateFunction, 'schemaEnv'>
): [string, AnySchema][] => {
    const reached: [string, AnySchema][] = [];
    const seen = new Set<SchemaEnv>();
    const pending = [validate.schemaEnv];
    while (pending.length > 0) {
        const env = pending.pop()!;
        if (seen.has(env)) {
            continue;
        }
        seen.add(env);
        pending.push(env.root);
        // Every entry is set to what the reference resolved to
        const refs = Object.entries(env.refs) as [string, AnySchema | SchemaEnv][];
        for (const [ref, target] of refs) {
            if (target instanceof SchemaEnv) {
                reached.push([ref, target.schema]);
                pending.push(target);
            } else {
                reached.push([ref, target]);
            }
        }
    }
    return reached;
};

/**
 * Check one schema Ajv compiled, and the schemas compiled along with it, for an own `__proto__` key where Ajv
 * handles it wrongly.
 *
 * @param label - what to name the schema by in an error
 * @param json - the schema
 * @param isUsingDefaults - whether Ajv's `useDefaults` option is on
 * @throws {Error} for the first such key
 */
const checkCompiled = (label: string, json: unknown, isUsingDefaults: boolean): void => {
    const pending: unknown[] = [json];
    while (pending.length > 0) {
        const schema = pending.pop();
        if (!isSchemaObject(schema)) {
            continue;
        }
        for (const keyword of skippingKeywords) {
            const map = schema[keyword];
            if (isSchemaObject(map) && Object.hasOwn(map, '__proto__')) {
                throw new Error(
                    `${label} has a "__proto__" key in "${keyword}", which Ajv skips, so it would never be checked`
                );
            }
        }
        // Ajv inserts the defaults of `properties` (and of a list of `items`, which Ajv2020 refuses)
        // https://github.com/ajv-validator/ajv/blob/0fba0b8e649909613cfce0999b149cd08f4a4987/lib/compile/validate/defaults.ts#L5-L14
        // @drop-when released https://github.com/ajv-validator/ajv/issues/2679
        if (
            isUsingDefaults &&
            isSchemaObject(schema.properties) &&
            Object.values(schema.properties).some(
                property => isSchemaObject(property) && hasProtoKey(property.default)
            )
        ) {
            throw new Error(
                `${label} has a "__proto__" key in a "default", which \`useDefaults\` would insert as the prototype of the value rather than a property (ajv-validator/ajv#2679)`
            );
        }
        pending.push(...applicatorSchemas(schema));
    }
};

/**
 * Check that no schema a validator compiled has an own `__proto__` key where Ajv handles it wrongly:
 *
 * - In `properties`, `patternProperties` or `dependencies`, which Ajv skips, so the schema says more than is
 * checked.
 *
 * - Inside a property's `default`, with `useDefaults`: Ajv writes it into its code as an object literal, where
 * `__proto__` sets the prototype of the value it inserts rather than a property (ajv-validator/ajv#2679).
 *
 * Only what Ajv compiled is checked: the schema, the schemas of its applicators (`properties`, `items`, `allOf`...),
 * and every schema a `$ref` reached, wherever it is, with theirs. So data, such as a `const` or an annotation, and
 * schemas no `$ref` reaches may hold any keys. A custom keyword compiling schemas of its own isn't followed.
 *
 * @param validate - validate function Ajv compiled
 * @param isUsingDefaults - whether Ajv's `useDefaults` option is on
 * @throws {Error} for the first such key
 * @see https://github.com/ajv-validator/ajv/issues/2679
 */
export const checkProtoKeys = (
    validate: Pick<ValidateFunction, 'schemaEnv'>,
    isUsingDefaults: boolean
): void => {
    // Unreachable unless two copies of Ajv are loaded, where every `$ref` target would be taken for a raw schema and
    // go unchecked
    /* c8 ignore next 5 */
    if (!(validate.schemaEnv instanceof SchemaEnv)) {
        throw new TypeError(
            "makeValidator can't read what Ajv compiled: its schema environment isn't the SchemaEnv of the Ajv it imports, so two copies of Ajv are loaded"
        );
    }
    checkCompiled('Schema', validate.schemaEnv.schema, isUsingDefaults);
    for (const [ref, schema] of referencedSchemas(validate)) {
        checkCompiled(`Schema ${JSON.stringify(ref)}`, schema, isUsingDefaults);
    }
};
