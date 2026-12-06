/**
 * Ajv mishandles an own `__proto__` key in two places of a schema, where `makeValidator` would otherwise validate
 * differently from what the schema says, without a word.
 */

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
 * Keywords whose value holds data rather than schemas, so it may hold any keys: Ajv compares a `const` or an `enum`
 * with the schema object itself, correctly.
 */
const dataKeywords = new Set(['const', 'default', 'enum', 'examples']);

/**
 * Keywords whose value maps names to schemas: every value is a schema, whatever its name (`const` included).
 */
const mapKeywords = new Set([
    '$defs',
    'definitions',
    'dependencies',
    'dependentSchemas',
    'patternProperties',
    'properties',
]);

/**
 * Whether a value is a schema object, rather than a boolean schema or an array.
 *
 * @param value - value in a subschema position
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
 * The schemas whose `default` Ajv's `useDefaults` inserts: those in `properties`. Ajv also reads a list of `items`,
 * which draft 2020-12 doesn't allow, so Ajv2020 refuses it before then.
 *
 * @param schema - schema object
 * @returns the schemas it may insert the default of
 * @see https://github.com/ajv-validator/ajv/blob/0fba0b8e649909613cfce0999b149cd08f4a4987/lib/compile/validate/defaults.ts#L5-L14
 */
const defaultSources = (schema: Readonly<Record<string, unknown>>): unknown[] =>
    isSchemaObject(schema.properties) ? Object.values(schema.properties) : [];

/**
 * A value met in the walk, and whether it maps names to schemas rather than being one.
 */
interface Entry {
    readonly value: unknown;
    readonly isMap: boolean;
}

/**
 * The values inside a value of a schema that may be, or hold, schemas: every one but data. Unknown keywords are
 * followed too, as a `$ref` may point into any of them (`components` under a registered keyword, say).
 *
 * @param entry - value met in the walk
 * @returns the values inside it to walk next
 */
const entriesWithin = ({ value, isMap }: Entry): Entry[] => {
    if (Array.isArray(value)) {
        return (value as unknown[]).map(item => ({ value: item, isMap: false }));
    }
    if (!isSchemaObject(value)) {
        return [];
    }
    if (isMap) {
        return Object.values(value).map(item => ({ value: item, isMap: false }));
    }
    return Object.entries(value)
        .filter(([keyword]) => !dataKeywords.has(keyword))
        .map(([keyword, item]) => ({ value: item, isMap: mapKeywords.has(keyword) }));
};

/**
 * Check that a schema has no own `__proto__` key where Ajv would handle it wrongly:
 *
 * - In `properties`, `patternProperties` or `dependencies`, which Ajv skips, so the schema says more than is
 * checked.
 *
 * - Inside a `default` that `useDefaults` inserts: Ajv writes it into its code as an object literal, where
 * `__proto__` sets the prototype of the value it inserts rather than a property (ajv-validator/ajv#2679).
 *
 * Every value that may be, or hold, a schema is walked, unknown keywords included, since a `$ref` may point into any
 * of them. Data is not: a `const` or an `enum` holding such keys is fine, as Ajv compares those with the schema itself,
 * correctly.
 *
 * @param label - what to name the schema by in an error, such as `Schema`
 * @param json - JSON Schema to check
 * @param isUsingDefaults - whether Ajv's `useDefaults` option is on
 * @throws {Error} for the first such key
 * @see https://github.com/ajv-validator/ajv/issues/2679
 */
export const checkProtoKeys = (label: string, json: unknown, isUsingDefaults: boolean): void => {
    const pending: Entry[] = [{ value: json, isMap: false }];
    while (pending.length > 0) {
        const entry = pending.pop()!;
        const { value } = entry;
        if (isSchemaObject(value) && !entry.isMap) {
            for (const keyword of skippingKeywords) {
                const map = value[keyword];
                if (isSchemaObject(map) && Object.hasOwn(map, '__proto__')) {
                    throw new Error(
                        `${label} has a "__proto__" key in "${keyword}", which Ajv skips, so it would never be checked`
                    );
                }
            }
            // @drop-when released https://github.com/ajv-validator/ajv/issues/2679
            if (
                isUsingDefaults &&
                defaultSources(value).some(
                    source => isSchemaObject(source) && hasProtoKey(source.default)
                )
            ) {
                throw new Error(
                    `${label} has a "__proto__" key in a "default", which \`useDefaults\` would insert as the prototype of the value rather than a property (ajv-validator/ajv#2679)`
                );
            }
        }
        pending.push(...entriesWithin(entry));
    }
};
