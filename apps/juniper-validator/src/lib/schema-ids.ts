/**
 * The check of schema ids that Ajv writes into its code.
 */

/**
 * Every object and array in a schema, itself included, wherever it is: a keyword Ajv doesn't know may hold a subschema
 * that a `$ref` reaches.
 *
 * @param json - JSON Schema
 * @yields {Record<string, unknown>} each object and array
 */
export const nestedObjects = function* (
    json: unknown
): Generator<Readonly<Record<string, unknown>>, void, undefined> {
    const pending: unknown[] = [json];
    while (pending.length > 0) {
        const value = pending.pop();
        if (typeof value !== 'object' || value === null) {
            continue;
        }

        yield value as Readonly<Record<string, unknown>>;
        // Not spread into one `push`, since a call takes only so many arguments
        for (const nested of Object.values(value)) {
            pending.push(nested);
        }
    }
};

/**
 * Check a schema's id, where Ajv writes it into the code: a `*\/` in it would end the comment Ajv writes it into
 * (`/*# sourceURL=<$id> *\/`, unescaped), and let the rest run as code.
 *
 * @param value - an object in the schema
 * @param idKeyword - the keyword of schema ids (Ajv's `schemaId` option)
 * @param label - what to name the schema by in an error, such as `Schema "user"`
 * @param problem - what can't be done with it, for the error
 * @throws {Error} for an id holding `*\/`
 * @see https://github.com/ajv-validator/ajv/blob/0fba0b8e649909613cfce0999b149cd08f4a4987/lib/compile/validate/index.ts#L114-L117
 */
export const checkId = (
    value: Readonly<Record<string, unknown>>,
    idKeyword: string,
    label: string,
    problem: string
): void => {
    const id = value[idKeyword];
    if (typeof id === 'string' && id.includes('*/')) {
        throw new Error(
            `${label} has an ${idKeyword} holding "*/", which ${problem} (${JSON.stringify(id)}): Ajv writes each ${idKeyword} into a comment of its code, which "*/" would end`
        );
    }
};
