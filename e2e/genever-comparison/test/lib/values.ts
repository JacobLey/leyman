import type { DecodeCase, DecodeResult } from '#test/lib/differential.js';
import type { Json } from '#test/lib/schema-arbitrary.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import ajvFormats from 'ajv-formats';
import * as fc from 'fast-check';
import { genever } from 'genever';
import { customSchema } from 'juniper';
import { makeArbitrary } from 'juniper-arbitrary';
import { typeCheck } from '#internal/type-check.js';
import { goDecode, tsOptions } from '#test/lib/differential.js';
import { rootSchemaArbitrary, smallJson } from '#test/lib/schema-arbitrary.js';

const addFormats = ajvFormats as unknown as (ajv: Ajv2020) => Ajv2020;

/**
 * A schema of the value-level differential test, and values the schema accepts and rejects, as a validator says.
 */
export interface ValueCase {
    readonly schema: Json;
    readonly accepted: readonly Json[];
    readonly rejected: readonly Json[];
}

/**
 * Something wrong with a case: `signature` names its kind, so a long run reports each kind once.
 */
export interface Finding {
    readonly signature: string;
    readonly schema: Json;
    readonly value?: Json;
    readonly detail: string;
}

/**
 * What a batch found: the number of schemas checked, what was wrong, and how many rejected values each implementation
 * accepted (`ts accepts/go held`, ...).
 */
export interface BatchReport {
    readonly schemas: number;
    readonly values: number;
    readonly findings: readonly Finding[];
    readonly matrix: Readonly<Record<string, number>>;
}

/**
 * Whether a value holds an object key whose meaning differs between JSON and a TypeScript object literal, where
 * `__proto__` sets the prototype.
 *
 * @param value - JSON value
 * @returns if a literal of it isn't the same value
 */
const hasProtoKey = (value: Json): boolean => JSON.stringify(value).includes('"__proto__":');

/**
 * The validator: draft 2020-12, with formats, as juniper-arbitrary's. It reads only a value's own properties, as JSON
 * Schema does, where by default Ajv finds a key like `toString` on the prototype: `{}` would have the `required` property
 * `toString`, and not match `{ "properties": { "constructor": { "type": "string" } } }`.
 *
 * @param schema - schema to compile
 * @returns its validate function, or `null` when it doesn't compile. The function answers `null` for a value it
 * fails on: Ajv's deep equality (for `const`, `enum` and `uniqueItems`) calls an object's `toString` property
 */
const compile = (schema: Json): ((value: unknown) => boolean | null) | null => {
    try {
        const ajv = addFormats(
            new Ajv2020({ discriminator: true, logger: false, ownProperties: true, strict: false })
        );
        const validate = ajv.compile(schema as object);
        return value => {
            try {
                return validate(value);
            } catch {
                return null;
            }
        };
    } catch {
        return null;
    }
};

/**
 * Replaces the node at a pre-order position of a value with another value, for values just past what a schema accepts.
 *
 * @param value - value to change
 * @param position - pre-order index of the node to replace, modulo the number of nodes
 * @param replacement - the new node
 * @returns the changed copy
 */
const mutate = (value: Json, position: number, replacement: Json): Json => {
    const nodes: Json[] = [];
    const visit = (node: Json): void => {
        nodes.push(node);
        if (Array.isArray(node)) {
            for (const child of node as Json[]) {
                visit(child);
            }
        } else if (typeof node === 'object' && node !== null) {
            for (const child of Object.values(node)) {
                visit(child);
            }
        }
    };
    visit(value);
    const target = nodes[position % nodes.length];
    // eslint-disable-next-line sonarjs/function-return-type -- A JSON value is any of its kinds
    const rebuild = (node: Json): Json => {
        if (node === target) {
            return replacement;
        }
        if (Array.isArray(node)) {
            return (node as Json[]).map(child => rebuild(child));
        }
        if (typeof node === 'object' && node !== null) {
            return Object.fromEntries(
                Object.entries(node).map(([key, child]) => [key, rebuild(child)])
            );
        }
        return node;
    };
    return rebuild(value);
};

/**
 * Swaps the case of each letter of a key.
 *
 * @param key - object key
 * @returns the key in the other case
 */
const swapCase = (key: string): string =>
    key.replaceAll(/\p{L}/gv, char => {
        const upper = char.toUpperCase();
        return upper === char ? char.toLowerCase() : upper;
    });

/**
 * A value with another key that differs from one of its keys only in case, holding the same value, so a value the schema
 * still accepts checks the types tell such keys apart, where a generated value's keys rarely collide.
 *
 * @param value - generated value
 * @returns the object with the key added, or the value unchanged if it has no key to swap
 */
const caseVariant = (value: Json): Json => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return value;
    }
    const entries = Object.entries(value);
    const swapped = entries.find(
        ([key]) => swapCase(key) !== key && !Object.hasOwn(value, swapCase(key))
    );
    return swapped === undefined
        ? value
        : Object.fromEntries([...entries, [swapCase(swapped[0]), swapped[1]]]);
};

const isDraft2020 = (schema: Json): boolean =>
    typeof schema === 'object' &&
    schema !== null &&
    !Array.isArray(schema) &&
    ((schema as Record<string, Json>).$schema ?? 'https://json-schema.org/draft/2020-12/schema') ===
        'https://json-schema.org/draft/2020-12/schema';

/**
 * Builds a value case from a schema, or `null` for a schema the test can't use: one in another dialect, one genever
 * rejects without strict mode, or one the validator doesn't compile.
 *
 * @param schema - generated schema
 * @param seed - seed of its values
 * @param count - how many values of each kind, at most
 * @returns the schema, with values it accepts and rejects
 */
export const valueCase = async (
    schema: Json,
    seed: number,
    count: number
): Promise<ValueCase | null> => {
    if (!isDraft2020(schema)) {
        return null;
    }
    try {
        genever(schema, tsOptions);
    } catch {
        return null;
    }
    const validate = compile(schema);
    if (!validate) {
        return null;
    }
    let accepted: Json[] = [];
    try {
        accepted = await fc.sample(
            makeArbitrary(customSchema<Json>(schema as Record<string, unknown>)),
            {
                seed,
                numRuns: count,
            }
        );
    } catch {
        // Nothing (or nothing found in time) matches it, or a match is too large to generate
    }
    const candidates = await fc.sample(
        fc.oneof(
            smallJson,
            accepted.length > 0
                ? fc
                      .tuple(fc.constantFrom(...accepted), fc.nat(), smallJson)
                      .map(([value, position, replacement]) => mutate(value, position, replacement))
                : smallJson
        ),
        { seed, numRuns: count * 4 }
    );
    const rejected = [...new Set(candidates.map(value => JSON.stringify(value)))]
        .map(text => JSON.parse(text) as Json)
        .filter(value => validate(value) === false)
        .slice(0, count);
    return {
        schema,
        accepted: [...accepted, ...accepted.map(value => caseVariant(value))].filter(
            value => !hasProtoKey(value) && validate(value) === true
        ),
        rejected: rejected.filter(value => !hasProtoKey(value)),
    };
};

/**
 * Diagnostics about the checking of literals rather than what a type accepts, as genever's own value soundness test
 * leaves out: undeclared properties are excess in a literal (TS2353), but assignable once it isn't one, and undeclared
 * keys like `toString` collide with `Object`'s methods in any type.
 *
 * @param message - diagnostic
 * @returns if it says the type rejects the value
 */
const isAssignability = (message: string): boolean =>
    !message.includes('Object literal may only specify known properties') &&
    !message.includes("not assignable to type '() =>");

/**
 * Whether the TypeScript genever's type of each case accepts each of its values, in one program. A value is accepted
 * when `tsc` accepts a literal of it assigned to the type, or a variable holding the literal: a literal keeps the
 * types of its strings and numbers, but is checked for keys no member of a union declares (`{ "a": 1, "b": 1 }` isn't
 * a `{ a: unknown } & ({ b?: never } | {})`, though a variable holding it is), and a variable's widened type accepts
 * nothing the literal's doesn't.
 *
 * @param cases - schemas and values
 * @returns per case, the diagnostics of the generated source, and whether each value is accepted
 */
export const tsAccepts = (
    cases: readonly DecodeCase[]
): { readonly source: readonly string[]; readonly accepted: readonly boolean[] }[] => {
    const files: Record<string, string> = {};
    for (const [index, { schema, values }] of cases.entries()) {
        files[`g${index}.ts`] = genever(schema, tsOptions);
        // Zero-based lines 1 + 2i and 2 + 2i assign value i
        files[`v${index}.ts`] = [
            `import type { Schema } from './g${index}.js';`,
            ...values.flatMap((value, valueIndex) => [
                `export const v${valueIndex}: Schema = ${JSON.stringify(value)};`,
                `const w${valueIndex} = ${JSON.stringify(value)}; export const x${valueIndex}: Schema = w${valueIndex};`,
            ]),
        ].join('\n');
    }
    const diagnostics = typeCheck(files);
    return cases.map(({ values }, index) => {
        const rejectedLines = new Set(
            (diagnostics[`v${index}.ts`] ?? [])
                .filter(({ message }) => isAssignability(message))
                .map(({ line }) => line)
        );
        return {
            source: (diagnostics[`g${index}.ts`] ?? []).map(({ message }) => message),
            accepted: values.map(
                (_, valueIndex) =>
                    !rejectedLines.has(1 + 2 * valueIndex) || !rejectedLines.has(2 + 2 * valueIndex)
            ),
        };
    });
};

/**
 * Normalizes a message into the signature of its kind: without quoted names and numbers.
 *
 * @param message - error or diagnostic
 * @returns its shape
 */
const shape = (message: string): string =>
    message
        .replaceAll(/'[^']*'|"[^"]*"/gv, 'X')
        .replaceAll(/\d+/gv, 'N')
        .slice(0, 120);

/**
 * What is wrong with a case before any of its values: genever-go failed, its source didn't build, or it left out
 * outcomes.
 *
 * @param schema - what genever-go generated from
 * @param goCase - what happened to it in genever-go
 * @param valueCount - how many values it has
 * @returns the finding, or `null` when each value has an outcome
 */
const caseFinding = (schema: Json, goCase: DecodeResult, valueCount: number): Finding | null => {
    if (goCase.error !== undefined) {
        return { schema, signature: `go generate: ${shape(goCase.error)}`, detail: goCase.error };
    }
    if (goCase.build !== undefined) {
        return {
            schema,
            signature: `go build: ${shape(goCase.build[0] ?? '')}`,
            detail: goCase.build.join('\n'),
        };
    }
    if ((goCase.outcomes ?? []).length !== valueCount) {
        return { schema, signature: 'go outcomes missing', detail: JSON.stringify(goCase) };
    }
    return null;
};

/**
 * Checks value cases in both implementations: each must accept every value the schema accepts, and neither may crash.
 * Of the values the schema rejects, it counts which each one accepts.
 *
 * @param cases - schemas and values
 * @returns what it found
 */
export const checkValueCases = async (cases: readonly ValueCase[]): Promise<BatchReport> => {
    const decodeCases = cases.map(({ schema, accepted, rejected }) => ({
        schema,
        values: [...accepted, ...rejected],
    }));
    const [ts, go] = [tsAccepts(decodeCases), await goDecode(decodeCases)];
    const findings: Finding[] = [];
    const matrix: Record<string, number> = {};
    let values = 0;
    for (const [index, { schema, accepted }] of cases.entries()) {
        const tsCase = ts[index]!;
        const goCase = go[index]!;
        const all = decodeCases[index]!.values;
        values += all.length;
        if (tsCase.source.length > 0) {
            findings.push({
                schema,
                signature: `ts source: ${shape(tsCase.source[0]!)}`,
                detail: tsCase.source.join('\n'),
            });
        }
        const finding = caseFinding(schema, goCase, all.length);
        if (finding !== null) {
            findings.push(finding);
            continue;
        }
        for (const [valueIndex, value] of all.entries()) {
            const isTsAccepted = tsCase.accepted[valueIndex]!;
            const goOutcome = goCase.outcomes![valueIndex]!;
            if (valueIndex < accepted.length) {
                if (!isTsAccepted && tsCase.source.length === 0) {
                    findings.push({
                        schema,
                        value,
                        signature: 'ts rejects a valid value',
                        detail: '',
                    });
                }
                if (goOutcome !== 'held') {
                    findings.push({
                        schema,
                        value,
                        signature: `go ${goOutcome} a valid value`,
                        detail: '',
                    });
                }
            } else {
                const key = `${isTsAccepted ? 'ts accepts' : 'ts rejects'}/go ${goOutcome}`;
                matrix[key] = (matrix[key] ?? 0) + 1;
                if (goOutcome === 'panicked') {
                    findings.push({ schema, value, signature: 'go panicked', detail: '' });
                }
            }
        }
    }
    return { schemas: cases.length, values, findings, matrix };
};

/**
 * Generates schemas from a seed until it has `count` the test can use.
 *
 * @param seed - seed of the schemas and their values
 * @param count - how many schemas
 * @param valuesPerKind - values the schema accepts, and values it rejects, at most, per schema
 * @returns their cases
 */
const usableCases = async (
    seed: number,
    count: number,
    valuesPerKind: number
): Promise<ValueCase[]> => {
    const cases: ValueCase[] = [];
    let offset = 0;
    while (cases.length < count) {
        const schemas = await fc.sample(rootSchemaArbitrary, {
            seed: seed * 1000 + offset,
            numRuns: count * 4,
        });
        offset++;
        for (const [index, schema] of schemas.entries()) {
            const item = await valueCase(schema, seed + index, valuesPerKind);
            if (!item) {
                continue;
            }

            cases.push(item);
            if (cases.length === count) {
                return cases;
            }
        }
    }
    return cases;
};

/**
 * Generates schemas from a seed until it has `count` usable ones, and checks them.
 *
 * @param seed - seed of the schemas and their values
 * @param count - how many schemas
 * @param valuesPerKind - values the schema accepts, and values it rejects, at most, per schema
 * @returns what it found
 */
export const decodeBatch = async (
    seed: number,
    count: number,
    valuesPerKind = 6
): Promise<BatchReport> => checkValueCases(await usableCases(seed, count, valuesPerKind));
