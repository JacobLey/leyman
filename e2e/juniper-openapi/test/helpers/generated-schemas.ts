/**
 * Generators of Juniper schemas that are combined, negated and defined at random, and of JSON values likely to match
 * them, to compare the outputs of one schema with each other.
 */
import type { NestableSchema } from 'juniper';
import * as fc from 'fast-check';
import {
    arraySchema,
    booleanSchema,
    enumSchema,
    mergeSchema,
    neverSchema,
    nullSchema,
    numberSchema,
    objectSchema,
    stringSchema,
} from 'juniper';

/**
 * The methods of every kind of schema. Each call changes a schema's type parameters, which a generator can't track, so
 * schemas are built through this type instead of their own.
 */
interface Builder {
    additionalProperties: (schema: boolean | Builder) => Builder;
    allOf: (schema: Builder) => Builder;
    anyOf: (schemas: readonly Builder[]) => Builder;
    contains: (schema: Builder) => Builder;
    contentEncoding: (encoding: string) => Builder;
    define: (name: string) => Builder;
    dependentRequired: (key: string, required: readonly string[]) => Builder;
    dependentSchemas: (key: string, schema: Builder) => Builder;
    exclusiveMaximum: (value: number) => Builder;
    if: (
        condition: Builder,
        branches: { readonly then?: Builder; readonly else?: Builder }
    ) => Builder;
    items: (schema: Builder) => Builder;
    maxLength: (count: number) => Builder;
    maxProperties: (count: number) => Builder;
    minItems: (count: number) => Builder;
    minLength: (count: number) => Builder;
    minimum: (value: number) => Builder;
    multipleOf: (value: number) => Builder;
    not: (schema: Builder) => Builder;
    nullable: () => Builder;
    oneOf: (schemas: readonly Builder[]) => Builder;
    partial: () => Builder;
    pattern: (pattern: string) => Builder;
    patternProperties: (pattern: string, schema: Builder) => Builder;
    prefixItem: (schema: Builder) => Builder;
    properties: (properties: Readonly<Record<string, Builder>>) => Builder;
    propertyNames: (schema: Builder) => Builder;
    required: (keys: readonly string[]) => Builder;
    type: (type: 'integer' | 'number') => Builder;
    uniqueItems: (isUnique: boolean) => Builder;
}

/**
 * Names a schema as a definition, or returns it as it is.
 */
type Define = (schema: Builder) => Builder;

/**
 * A generated schema, not built yet, so that the same one can be built with its definitions and without.
 */
export type SchemaRecipe = (define: Define) => Builder;

type Change = (schema: Builder, define: Define) => Builder;

const keys = ['a', 'b', 'c'] as const;
const smallCount = fc.nat(2);

const toBuilder = (schema: NestableSchema<unknown>): Builder => schema as unknown as Builder;

/**
 * Applies `change` to `schema` when `option` is set.
 *
 * @param schema - schema to change
 * @param option - value to change it with, or `null` to leave it
 * @param change - change to make
 * @returns schema
 */
const maybe = <O>(
    schema: Builder,
    option: O | null,
    change: (current: Builder, value: O) => Builder
): Builder => (option === null ? schema : change(schema, option));

// Changes to make to a schema before it is combined. Most drop a keyword, which nothing beside a `$ref` can do
const makeNullable: Change = schema => schema.nullable();
const stringChanges: readonly Change[] = [
    makeNullable,
    schema => schema.minLength(0),
    schema => schema.maxLength(Number.POSITIVE_INFINITY),
];
const numberChanges: readonly Change[] = [
    makeNullable,
    schema => schema.type('number'),
    schema => schema.minimum(Number.NEGATIVE_INFINITY),
];
const objectChanges: readonly Change[] = [
    makeNullable,
    schema => schema.partial(),
    schema => schema.additionalProperties(true),
    schema => schema.maxProperties(Number.POSITIVE_INFINITY),
];
const arrayChanges: readonly Change[] = [
    makeNullable,
    schema => schema.minItems(0),
    schema => schema.uniqueItems(false),
];

/**
 * Adds up to two random combinations to a schema, which may become a definition before or after them.
 *
 * @param base - schema to start from
 * @param part - schemas to combine it with, which must be of the same type
 * @param ownChanges - changes to choose from to make before those
 * @returns recipe of the combined schema
 */
const combined = (
    base: fc.Arbitrary<SchemaRecipe>,
    part: fc.Arbitrary<SchemaRecipe>,
    ownChanges: readonly Change[]
): fc.Arbitrary<SchemaRecipe> => {
    const pair = fc.tuple(part, part);
    const combinations: fc.Arbitrary<Change>[] = [
        part.map(one => (schema, define) => schema.allOf(one(define))),
        part.map(one => (schema, define) => schema.not(one(define))),
        pair.map(both => (schema, define) => schema.anyOf(both.map(one => one(define)))),
        pair.map(both => (schema, define) => schema.oneOf(both.map(one => one(define)))),
        fc.tuple(part, part, part, fc.constantFrom('then', 'else', 'both')).map(
            ([condition, matched, otherwise, branches]) =>
                (schema, define) =>
                    schema.if(condition(define), {
                        // eslint-disable-next-line unicorn/no-thenable -- Juniper's `if` keyword
                        ...(branches !== 'else' && { then: matched(define) }),
                        ...(branches !== 'then' && { else: otherwise(define) }),
                    })
        ),
    ];
    return fc
        .record({
            base,
            ownChange:
                ownChanges.length > 0
                    ? fc.option(fc.constantFrom(...ownChanges))
                    : fc.constant(null),
            combinations: fc.array(fc.oneof(...combinations), { maxLength: 2 }),
            // Most often first, as changing a definition is what decides between a `$ref` and writing it in place
            definedAt: fc.option(fc.constantFrom('first', 'first', 'last')),
        })
        .map(options => define => {
            let schema = options.base(define);
            if (options.definedAt === 'first') {
                schema = define(schema);
            }
            for (const change of [options.ownChange ?? [], options.combinations].flat()) {
                schema = change(schema, define);
            }
            return options.definedAt === 'last' ? define(schema) : schema;
        });
};

/**
 * Generator of schemas.
 *
 * @param isExact - use only the keywords that every target can express, rather than some that are left out or widened
 * @returns arbitrary of recipes
 */
export const schemaRecipe = (isExact: boolean): fc.Arbitrary<SchemaRecipe> => {
    /**
     * An option for a keyword that some target lacks.
     *
     * @param option - value of the keyword
     * @returns the option, or always `null` when only exact keywords are used
     */
    const inexact = <O>(option: fc.Arbitrary<O>): fc.Arbitrary<O | null> =>
        isExact ? fc.constant(null) : fc.option(option);

    const stringBase = fc
        .record({
            minLength: fc.option(smallCount),
            maxLength: fc.option(smallCount),
            pattern: fc.option(fc.constantFrom('a', '^b')),
            contentEncoding: inexact(fc.constant('base64')),
        })
        .map(options => () => {
            let schema = toBuilder(stringSchema());
            schema = maybe(schema, options.minLength, (s, value) => s.minLength(value));
            schema = maybe(schema, options.maxLength, (s, value) => s.maxLength(value));
            schema = maybe(schema, options.pattern, (s, value) => s.pattern(value));
            return maybe(schema, options.contentEncoding, (s, value) => s.contentEncoding(value));
        });
    const numberBase = fc
        .record({
            type: fc.constantFrom('integer', 'number'),
            minimum: fc.option(smallCount),
            exclusiveMaximum: fc.option(smallCount),
            multipleOf: fc.option(fc.constantFrom(1.5, 2)),
        })
        .map(options => () => {
            let schema = toBuilder(numberSchema()).type(options.type);
            schema = maybe(schema, options.minimum, (s, value) => s.minimum(value));
            schema = maybe(schema, options.exclusiveMaximum, (s, value) =>
                s.exclusiveMaximum(value)
            );
            return maybe(schema, options.multipleOf, (s, value) => s.multipleOf(value));
        });
    const fixed = fc.constantFrom<SchemaRecipe[]>(
        () => toBuilder(booleanSchema()),
        () => toBuilder(nullSchema()),
        () => toBuilder(neverSchema()),
        () => toBuilder(enumSchema({ enum: ['a', 1, null] })),
        () => toBuilder(enumSchema({ enum: ['b', true] }))
    );

    return fc.letrec<
        Record<'any' | 'array' | 'merge' | 'number' | 'object' | 'string', SchemaRecipe>
    >(tie => {
        const objectBase = fc
            .record({
                properties: fc.dictionary(fc.constantFrom(...keys), tie('any'), {
                    noNullPrototype: true,
                }),
                required: fc.oneof(fc.constant(keys), fc.subarray([...keys])),
                additionalProperties: fc.option(fc.oneof(fc.boolean(), tie('any'))),
                maxProperties: fc.option(smallCount),
                isDependentRequired: fc.boolean(),
                dependentSchema: fc.option(tie('object')),
                patternSchema: inexact(tie('any')),
                propertyNames: inexact(tie('string')),
            })
            .map(options => (define: Define) => {
                let schema = toBuilder(objectSchema())
                    .properties(
                        Object.fromEntries(
                            Object.entries(options.properties).map(([key, value]) => [
                                key,
                                value(define),
                            ])
                        )
                    )
                    .required(
                        options.required.filter(key => Object.hasOwn(options.properties, key))
                    );
                schema = maybe(schema, options.additionalProperties, (s, value) =>
                    s.additionalProperties(typeof value === 'boolean' ? value : value(define))
                );
                schema = maybe(schema, options.maxProperties, (s, value) => s.maxProperties(value));
                if (options.isDependentRequired) {
                    schema = schema.dependentRequired('a', ['b']);
                }
                schema = maybe(schema, options.dependentSchema, (s, value) =>
                    s.dependentSchemas('b', value(define))
                );
                schema = maybe(schema, options.patternSchema, (s, value) =>
                    s.patternProperties('[bc]', value(define))
                );
                return maybe(schema, options.propertyNames, (s, value) =>
                    s.propertyNames(value(define))
                );
            });
        const arrayBase = fc
            .record({
                items: tie('any'),
                minItems: fc.option(smallCount),
                isUnique: fc.boolean(),
                // Not both: Ajv accepts an array too short to have items after the prefix, whatever it should contain
                // (https://github.com/ajv-validator/ajv/issues/2698)
                itemKeyword: inexact(
                    fc.tuple(fc.constantFrom('contains', 'prefixItem'), tie('any'))
                ),
            })
            .map(options => (define: Define) => {
                let schema = toBuilder(arraySchema())
                    .items(options.items(define))
                    .uniqueItems(options.isUnique);
                schema = maybe(schema, options.minItems, (s, value) => s.minItems(value));
                return maybe(schema, options.itemKeyword, (s, [keyword, value]) =>
                    s[keyword](value(define))
                );
            });

        return {
            any: fc.oneof(
                { depthSize: 'small' },
                fixed,
                tie('string'),
                tie('number'),
                tie('object'),
                tie('array'),
                tie('merge')
            ),
            string: fc.oneof(
                { depthSize: 'small' },
                stringBase,
                combined(stringBase, tie('string'), stringChanges)
            ),
            number: fc.oneof(
                { depthSize: 'small' },
                numberBase,
                combined(numberBase, tie('number'), numberChanges)
            ),
            object: fc.oneof(
                { depthSize: 'small' },
                fc.constant(() => toBuilder(objectSchema())),
                combined(objectBase, tie('object'), objectChanges)
            ),
            array: fc.oneof(
                { depthSize: 'small' },
                fc.constant(() => toBuilder(arraySchema())),
                combined(arrayBase, tie('array'), arrayChanges)
            ),
            merge: combined(
                fc.constant(() => toBuilder(mergeSchema())),
                tie('any'),
                []
            ),
        };
    }).any;
};

/**
 * Builds a schema with each of its definitions under a name of its own.
 *
 * @param recipe - schema to build
 * @returns schema
 */
export const buildDefined = (recipe: SchemaRecipe): NestableSchema<unknown> => {
    let count = 0;
    return recipe(schema => {
        count += 1;
        return schema.define(`Definition${count}`);
    }) as unknown as NestableSchema<unknown>;
};

/**
 * Builds a schema with everything written in place.
 *
 * @param recipe - schema to build
 * @returns schema
 */
export const buildInline = (recipe: SchemaRecipe): NestableSchema<unknown> =>
    recipe(schema => schema) as unknown as NestableSchema<unknown>;

const scalar = fc.constantFrom(null, true, 0, 1, 1.5, 2, 3, '', 'a', 'b', 'ab');

/**
 * JSON values made of the few keys and scalars that the generated schemas tell apart. Checking a value costs far less
 * than compiling a schema, so every schema is checked against all of them.
 *
 * @returns the same values on every call
 */
export const sampleJsonValues = async (): Promise<readonly unknown[]> =>
    fc.sample(
        fc.letrec<{ value: unknown }>(tie => ({
            value: fc.oneof(
                { maxDepth: 3 },
                scalar,
                fc.dictionary(fc.constantFrom(...keys), tie('value'), {
                    maxKeys: 3,
                    noNullPrototype: true,
                }),
                fc.array(tie('value'), { maxLength: 3 })
            ),
        })).value,
        { numRuns: 1000, seed: 42 }
    );
