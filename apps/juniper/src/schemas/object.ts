import type {
    ConditionalResult,
    SchemaGenerics,
    SchemaParams,
    SerializationParams,
} from '#internal/lib/schema.js';
import type {
    AbstractStrip,
    ConditionalNullable,
    EmptyIndex,
    EmptyObject,
    FlattenObject,
    IsAny,
    IsNever,
    JsonSchema,
    NotNullParameter,
    Nullable,
    Schema,
    SchemaType,
} from '#internal/lib/types.js';
import type { NullSchema } from './null.js';
import { AbstractSchema } from '#internal/lib/schema.js';
import { checkCount, mergeAllOf } from '#internal/lib/utils.js';
import { MergeSchema } from './merge.js';
import { NeverSchema } from './never.js';

const dependentRequiredSym = Symbol('dependentRequired');
const dependentSchemasSym = Symbol('dependentSchemas');
const patternPropertiesSym = Symbol('patternProperties');
const ignoreUnevaluatedProperties = Symbol('ignoreUnevaluatedProperties');

const trueSchema = new MergeSchema();
const falseSchema = new NeverSchema();

export type PatternProperties<T extends string> = string & {
    [patternPropertiesSym]?: T;
};

type BaseSchemaObject = Record<string, AbstractSchema<SchemaGenerics<unknown>>>;
type BaseParameterSchemaObject = Record<string, boolean | AbstractSchema<SchemaGenerics<unknown>>>;

type StripBoolean<S extends boolean | Schema<unknown>> = S extends boolean
    ? S extends false
        ? typeof falseSchema
        : typeof trueSchema
    : Exclude<S, boolean>;
type StripBooleanParameterSchemaObject<P extends BaseParameterSchemaObject> = {
    [k in keyof P]: StripBoolean<P[k]>;
};

type StripString<T extends string> = AbstractStrip<T, string>;

/**
 * Keys that may be required. Any string for `any` properties, so `ObjectSchema<any, any, ...>` is valid.
 *
 * @template P - properties
 */
type RequirableKeys<P extends BaseParameterSchemaObject> =
    IsAny<P> extends true ? string : StripString<Extract<keyof P, string>>;

/**
 * Required keys `R` that are still properties of `NewP`.
 *
 * @template NewP - properties after picking/omitting
 * @template R - required keys before
 */
type RemainingRequired<NewP extends BaseParameterSchemaObject, R> = Extract<
    R,
    StripString<Extract<keyof NewP, string>>
>;

/**
 * Keys of `P` that may be present, i.e. not set to `false`.
 *
 * @template P - properties
 */
type AllowedKeys<P extends BaseParameterSchemaObject> = StripString<
    Extract<{ [K in keyof P]: P[K] extends false ? never : K }[keyof P], string>
>;

/**
 * Pattern properties of two object schemas combined.
 *
 * @template X - types matched by this schema's `patternProperties`
 * @template X2 - types matched by the added schema's `patternProperties`
 */
type MergedPatternProperties<
    X extends Record<string, unknown>,
    X2 extends Record<string, unknown>,
> = [X2] extends [EmptyIndex] ? X : [X] extends [EmptyIndex] ? X2 : X & X2;

/**
 * Value of a `string` index signature from `additionalProperties`.
 *
 * TypeScript applies it to every key, where the schema only applies it to keys nothing else covers.
 * So it also allows the values of those keys, or no object with one of them could have this type.
 *
 * @template V - type of `additionalProperties`
 * @template Stripped - properties
 * @template X - types matched by `patternProperties`
 */
type IndexValue<V, Stripped, X extends Record<string, unknown>> =
    | Exclude<X[keyof X], undefined>
    | V
    | (IsNever<Stripped> extends true
          ? never
          : { [K in keyof Stripped]: SchemaType<Stripped[K]> }[keyof Stripped]);

type ObjectType<
    // Properties
    P extends BaseSchemaObject,
    // Required
    R extends string,
    // Additional
    A extends boolean | AbstractSchema<SchemaGenerics<unknown>>,
    // Pattern Properties "regeXp"
    X extends Record<string, unknown>,
    M,
    // Nullable
    N extends boolean,
    Stripped extends AbstractStrip<P, EmptyIndex> = AbstractStrip<P, EmptyObject>,
> = Nullable<
    FlattenObject<
        AbstractStrip<X, EmptyIndex, unknown> &
            M &
            ([A] extends [true] ? Record<string, unknown> : unknown) &
            (A extends AbstractSchema<SchemaGenerics<infer V>>
                ? Record<string, IndexValue<V, Stripped, X>>
                : unknown) &
            (IsNever<Stripped> extends true
                ? unknown
                : Partial<{
                      [K in keyof Stripped]: SchemaType<Stripped[K]>;
                  }> &
                      Required<
                          Pick<
                              {
                                  [K in keyof Stripped]: SchemaType<Stripped[K]>;
                              },
                              Extract<R, keyof Stripped>
                          >
                      >)
    >,
    N
>;

interface ObjectParams<
    P extends BaseParameterSchemaObject,
    R extends RequirableKeys<P>,
    A extends boolean | AbstractSchema<SchemaGenerics<unknown>>,
    X extends Record<string, unknown>,
    M,
    N extends boolean,
> extends SchemaParams<ObjectType<StripBooleanParameterSchemaObject<P>, R, A, X, M, N>> {
    additionalProperties?: A;
    minProperties?: number;
    maxProperties?: number;
    properties?: P;
    propertyNames?: AbstractSchema<SchemaGenerics<string>>;
    /**
     * Keys that must be present. Write the array inline, or declare a variable `as const`: a `string[]` is a
     * compile error.
     */
    required?: readonly R[];
    unevaluatedProperties?: boolean | typeof ignoreUnevaluatedProperties;
    [dependentRequiredSym]?: Record<string, string[]>;
    [dependentSchemasSym]?: Record<
        string,
        AbstractSchema<SchemaGenerics<Record<string, unknown> | null>>
    >;
    [patternPropertiesSym]?: Record<string, AbstractSchema<SchemaGenerics<unknown>>>;
}

interface ObjectGenerics<
    P extends BaseParameterSchemaObject,
    R extends RequirableKeys<P>,
    A extends boolean | AbstractSchema<SchemaGenerics<unknown>>,
    X extends Record<string, unknown>,
    M,
    N extends boolean,
> extends SchemaGenerics<ObjectType<StripBooleanParameterSchemaObject<P>, R, A, X, M, N>> {
    params: ObjectParams<P, R, A, X, M, N>;
}

type IsUnion<T, U = T> = T extends unknown ? ([U] extends [T] ? false : true) : never;

/**
 * Why a branch of a discriminated `oneOf` can't be told apart by property `K`, or `null` if it can.
 *
 * @template T - type of the branch
 * @template K - discriminator property
 * @template Seen - discriminator values of earlier branches
 */
type DiscriminatorError<T, K extends string, Seen extends string> = null extends T
    ? 'Error: branches must not be nullable.'
    : T extends Record<K, infer V>
      ? [V] extends [string]
          ? string extends V
              ? `Error: property "${K}" must be a single string value (e.g. an enum of one value), not any string.`
              : true extends IsUnion<V>
                ? `Error: property "${K}" must be a single value, not a union.`
                : [V] extends [Seen]
                  ? `Error: value "${V}" of property "${K}" is used by more than one branch.`
                  : null
          : `Error: property "${K}" must be a string.`
      : `Error: every branch must require property "${K}".`;

/**
 * First reason the branches of a discriminated `oneOf` can't be told apart, or `null` if they can.
 *
 * @template S - branch schemas
 * @template K - discriminator property
 * @template Seen - discriminator values of earlier branches
 */
type DiscriminatedBranchesError<
    S extends readonly unknown[],
    K extends string,
    Seen extends string = never,
> = S extends readonly [infer Head, ...infer Rest]
    ? DiscriminatorError<SchemaType<Head>, K, Seen> extends infer E extends string
        ? E
        : DiscriminatedBranchesError<
              Rest,
              K,
              Extract<SchemaType<Head>[K & keyof SchemaType<Head>], string> | Seen
          >
    : null;

type AnyObjectSchema = ObjectSchema<any, any, any, any, unknown, boolean>;

/**
 * Add schemas to those already set by key, setting apart the ones whose key has a different schema.
 *
 * @param existing - schemas by key
 * @param added - schemas to add
 * @returns the schemas by key, and one record for each that overlaps
 */
const splitByKey = <S>(
    existing: Readonly<Record<string, S>>,
    added: Readonly<Record<string, S>>
): { merged: Record<string, S>; overlapping: Record<string, S>[] } => {
    const merged = new Map(Object.entries(existing));
    const overlapping: Record<string, S>[] = [];
    for (const [key, schema] of Object.entries(added)) {
        if (merged.has(key) && merged.get(key) !== schema) {
            overlapping.push({ [key]: schema });
        } else {
            merged.set(key, schema);
        }
    }
    return { merged: Object.fromEntries(merged), overlapping };
};

/**
 * Schema for defining `object` types.
 *
 * @template P
 * @template R
 * @template A
 * @template X
 * @template M
 * @template N
 */
export class ObjectSchema<
    // Properties
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- `{}`: no properties yet
    P extends BaseParameterSchemaObject = {},
    // Required
    R extends RequirableKeys<P> = never,
    // Additional
    A extends boolean | AbstractSchema<SchemaGenerics<unknown>> = boolean,
    // Pattern Properties "regeXp"
    X extends Record<string, unknown> = EmptyIndex,
    // Merged
    M = unknown,
    // Nullable
    N extends boolean = false,
> extends AbstractSchema<ObjectGenerics<P, R, A, X, M, N>> {
    readonly #additionalProperties: A | null;
    readonly #dependentRequired: Record<string, string[]>;
    readonly #dependentSchemas: Record<
        string,
        AbstractSchema<SchemaGenerics<Record<string, unknown> | null>>
    >;
    readonly #patternProperties: Record<string, AbstractSchema<SchemaGenerics<unknown>>>;
    readonly #properties: BaseSchemaObject;
    readonly #maxProperties: number;
    readonly #minProperties: number;
    readonly #propertyNames: AbstractSchema<SchemaGenerics<string>> | null;
    readonly #required: R[];
    readonly #unevaluatedProperties: boolean | typeof ignoreUnevaluatedProperties;

    protected override readonly schemaType = 'object';

    declare public allOf: <S extends Schema<Record<string, unknown> | null>>(
        this: AnyObjectSchema,
        schema: S
    ) => ObjectSchema<
        P,
        R,
        A,
        X,
        M & NonNullable<SchemaType<S>>,
        null extends SchemaType<S> ? N : boolean
    >;

    declare public anyOf: <S extends Schema<Record<string, unknown> | null>>(
        this: AnyObjectSchema,
        schemas: readonly S[]
    ) => ObjectSchema<
        P,
        R,
        A,
        X,
        M & NonNullable<SchemaType<S>>,
        null extends SchemaType<S> ? N : boolean
    >;

    declare public if: <
        IfP extends BaseParameterSchemaObject,
        IfR extends StripString<Extract<keyof IfP, string>>,
        IfA extends boolean | AbstractSchema<SchemaGenerics<unknown>>,
        IfX extends Record<string, unknown>,
        IfM,
        IfN extends boolean,
        Then extends Schema<Record<string, unknown> | null> = ReturnType<ObjectSchema['nullable']>,
        Else extends Schema<Record<string, unknown> | null> = ReturnType<ObjectSchema['nullable']>,
    >(
        this: AnyObjectSchema,
        schema: ObjectSchema<IfP, IfR, IfA, IfX, IfM, IfN>,
        conditionals: ConditionalResult<Then, Else>
    ) => ObjectSchema<
        P,
        R,
        A,
        X,
        M &
            (
                | NonNullable<SchemaType<Else>>
                | (NonNullable<SchemaType<Then>> &
                      ObjectType<StripBooleanParameterSchemaObject<IfP>, IfR, IfA, IfX, IfM, false>)
            ),
        ConditionalNullable<
            N,
            IfN,
            null extends SchemaType<Then> ? true : boolean,
            null extends SchemaType<Else> ? true : boolean
        >
    >;

    /**
     * `.not(nullSchema())` makes a nullable schema non-nullable.
     * Any other schema is excluded in JSON Schema, but TypeScript can't express it,
     * so it only removes `null` from the type when the schema is nullable.
     */
    declare public not: ((
        this: AnyObjectSchema,
        schema: NotNullParameter<N> & NullSchema
    ) => ObjectSchema<P, R, A, X, M, boolean>) &
        (<
            NotP extends BaseParameterSchemaObject,
            NotR extends StripString<Extract<keyof NotP, string>>,
            NotN extends boolean,
        >(
            this: AnyObjectSchema,
            schema: ObjectSchema<NotP, NotR, any, any, any, NotN>
        ) => [NotN] extends [true] ? ObjectSchema<P, R, A, X, M, boolean> : this);

    declare public nullable: (
        this: AnyObjectSchema
    ) => ObjectSchema<P, R, A, X, M, boolean extends N ? boolean : true>;

    /**
     * With `discriminator`, every schema must require that property, as a string enum of one value
     * that no other schema uses. The output gets an OpenAPI `discriminator` keyword, so Ajv needs
     * its `discriminator: true` option.
     */
    declare public oneOf: (<
        // A variadic tuple (rather than a tuple constraint) keeps contextual typing from making
        // the properties of inline branches required. Nullable branches fail the error check
        S extends readonly Schema<Record<string, unknown> | null>[],
        K extends string,
    >(
        this: AnyObjectSchema,
        schemas: NoInfer<
            DiscriminatedBranchesError<S, K> extends infer E extends string ? { error: E } : unknown
        > &
            [...S],
        options: { discriminator: K }
    ) => ObjectSchema<P, R, A, X, M & SchemaType<S[number]>, boolean>) &
        (<S extends Schema<Record<string, unknown> | null>>(
            this: AnyObjectSchema,
            schemas: readonly S[]
        ) => ObjectSchema<
            P,
            R,
            A,
            X,
            M & NonNullable<SchemaType<S>>,
            null extends SchemaType<S> ? N : boolean
        >);

    /**
     * @override
     */
    public constructor(options: ObjectParams<P, R, A, X, M, N> = {}) {
        super(options);
        checkCount('maxProperties', options.maxProperties, true);
        checkCount('minProperties', options.minProperties, false);
        this.#additionalProperties = options.additionalProperties ?? null;
        this.#maxProperties = options.maxProperties ?? Number.POSITIVE_INFINITY;
        this.#minProperties = options.minProperties ?? 0;
        // Never assigned by key, which for `__proto__` would set the prototype
        this.#properties = Object.fromEntries(
            Object.entries(options.properties ?? {}).map(([key, val]) => {
                if (typeof val === 'boolean') {
                    return [key, val ? trueSchema : falseSchema];
                }
                return [key, val];
            })
        );
        this.#propertyNames = options.propertyNames ?? null;
        this.#required = [...(options.required ?? [])];
        this.#unevaluatedProperties = options.unevaluatedProperties ?? ignoreUnevaluatedProperties;
        this.#dependentRequired = options[dependentRequiredSym] ?? {};
        this.#dependentSchemas = options[dependentSchemasSym] ?? {};
        this.#patternProperties = options[patternPropertiesSym] ?? {};
    }

    /**
     * Create a new instance of ObjectSchema.
     *
     * @param [options] - optional
     * @param [options.additionalProperties] - allow additional properties
     * @param [options.minProperties] - minimum properties in object (inclusive)
     * @param [options.maxProperties] - maximum properties in object (inclusive)
     * @param [options.properties] - dictionary of property schemas
     * @param [options.propertyNames] - schema of every property's name
     * @param [options.title] - Add title to schema
     * @param [options.description] - Add description to schema
     * @param [options.deprecated] - flag schema as deprecated
     * @param [options.readOnly] - value should not be modified
     * @param [options.writeOnly] - value should be hidden
     * @returns new object schema
     */
    public static override create<
        // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- `{}`: no properties yet
        P2 extends BaseParameterSchemaObject = {},
        R2 extends StripString<Extract<keyof P2, string>> = never,
        A2 extends boolean | AbstractSchema<SchemaGenerics<unknown>> = boolean,
    >(
        this: void,
        options?: ObjectParams<P2, R2, A2, EmptyIndex, unknown, false>
    ): ObjectSchema<P2, R2, A2> {
        return new ObjectSchema(options);
    }

    /**
     * Append `properties` to the object.
     *
     * Properties are "optional" until explicitly required.
     *
     * Duplicate properties are rejected.
     *
     * @see {@link https://json-schema.org/understanding-json-schema/reference/object.html#properties}
     *
     * @param this - this instance
     * @param properties - Schemas keyed by property name
     * @returns cloned object schema
     */
    public properties<T extends BaseParameterSchemaObject>(
        this: this,
        properties: T &
            (keyof P & keyof T extends never
                ? unknown
                : {
                      error: `Error: property "${Extract<keyof P & keyof T, string>}" is already defined.`;
                  })
    ): ObjectSchema<P & T, R, A, X, M, N>;
    /**
     * @inheritdoc
     */
    public properties<T extends BaseParameterSchemaObject>(
        this: this,
        properties: T
    ): ObjectSchema<P & T, R, A, X, M, N> {
        return (this as unknown as ObjectSchema<P & T, R, A, X, M, N>).clone({
            properties: {
                ...(this.#properties as P),
                ...properties,
            },
        });
    }

    /**
     * Set the `maxProperties` of the object.
     * Set to `Infinity` to effectively clear restriction.
     *
     * Does not alter typings.
     * Overwrites existing restriction.
     *
     * @see {@link https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.5.1}
     *
     * @param this - this instance
     * @param maxProperties - maxProperties property
     * @returns cloned object schema
     * @throws {RangeError} if it is neither a non-negative integer nor `Infinity`
     */
    public maxProperties(this: this, maxProperties: number): this {
        return this.clone({ maxProperties });
    }

    /**
     * Set the `minProperties` of the object.
     * Set to `0` to effectively clear restriction.
     *
     * Does not alter typings.
     * Overwrites existing restriction.
     *
     * @see {@link https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.5.2}
     *
     * @param this - this instance
     * @param minProperties - minProperties property
     * @returns cloned object schema
     * @throws {RangeError} if it is not a non-negative integer
     */
    public minProperties(this: this, minProperties: number): this {
        return this.clone({ minProperties });
    }

    /**
     * Mark a property as `required`.
     * Requires property schema to already be set.
     * Without `required`, marks every property as required (the inverse of `partial()`),
     * except properties set to `false`, which must stay absent.
     *
     * Extends existing `required`.
     *
     * @see {@link https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.5.3}
     *
     * @param this - this instance
     * @param [required] - required properties, defaults to every property
     * @returns cloned object schema
     */
    public required(this: this): ObjectSchema<P, AllowedKeys<P> | R, A, X, M, N>;
    /**
     * @inheritdoc
     */
    public required<K extends StripString<Extract<keyof P, string>>>(
        this: this,
        required: K | readonly K[]
    ): ObjectSchema<P, K | R, A, X, M, N>;
    /**
     * @inheritdoc
     */
    public required<K extends StripString<Extract<keyof P, string>>>(
        this: this,
        required?: K | readonly K[]
    ): ObjectSchema<P, K | R, A, X, M, N> {
        const added =
            required === undefined
                ? (Object.keys(this.#properties).filter(
                      key => this.#properties[key] !== falseSchema
                  ) as K[])
                : ([required].flat() as K[]);
        return (this as unknown as ObjectSchema<P, K | R, A, X, M, N>).clone({
            required: [...this.#required, ...added],
        });
    }

    /**
     * Keep only the given `properties` (and their `required` entries).
     * Every other keyword, such as `additionalProperties`, is kept as is.
     *
     * Constraints added by combining schemas (`allOf`, `dependentRequired`, ...) still apply to the result,
     * in both the JSON Schema and its type.
     *
     * @param this - this instance
     * @param keys - properties to keep
     * @returns cloned object schema
     */
    public pick<K extends StripString<Extract<keyof P, string>>>(
        this: this,
        keys: readonly K[]
    ): ObjectSchema<Pick<P, K>, RemainingRequired<Pick<P, K>, R>, A, X, M, N> {
        const keep = new Set<string>(keys);
        return this.#withProperties(key => keep.has(key)) as unknown as ObjectSchema<
            Pick<P, K>,
            RemainingRequired<Pick<P, K>, R>,
            A,
            X,
            M,
            N
        >;
    }

    /**
     * Remove the given `properties` (and their `required` entries).
     * Every other keyword, such as `additionalProperties`, is kept as is.
     *
     * Constraints added by combining schemas (`allOf`, `dependentRequired`, ...) still apply to the result,
     * in both the JSON Schema and its type.
     *
     * @param this - this instance
     * @param keys - properties to remove
     * @returns cloned object schema
     */
    public omit<K extends StripString<Extract<keyof P, string>>>(
        this: this,
        keys: readonly K[]
    ): ObjectSchema<Omit<P, K>, RemainingRequired<Omit<P, K>, R>, A, X, M, N> {
        const remove = new Set<string>(keys);
        return this.#withProperties(key => !remove.has(key)) as unknown as ObjectSchema<
            Omit<P, K>,
            RemainingRequired<Omit<P, K>, R>,
            A,
            X,
            M,
            N
        >;
    }

    /**
     * Make properties optional, by removing them from `required`.
     * Without `keys`, makes every property optional.
     *
     * Properties required by combined schemas (`allOf`, `dependentRequired`, ...) stay required,
     * in both the JSON Schema and its type.
     *
     * @param this - this instance
     * @param [keys] - properties to make optional, defaults to every property
     * @returns cloned object schema
     */
    public partial<K extends RequirableKeys<P> = R>(
        this: this,
        keys?: readonly K[]
    ): ObjectSchema<P, RemainingRequired<P, Exclude<R, K>>, A, X, M, N> {
        const optional = new Set<string>(keys ?? this.#required);
        return (
            this as unknown as ObjectSchema<P, RemainingRequired<P, Exclude<R, K>>, A, X, M, N>
        ).clone({
            required: this.#required.filter(key => !optional.has(key)) as RemainingRequired<
                P,
                Exclude<R, K>
            >[],
        });
    }

    /**
     * Add the properties (and `required`) of another object schema, such as a shared base.
     * Duplicate properties are rejected.
     *
     * Unlike `allOf`, `additionalProperties` applies to the combined properties, so a closed object stays closed
     * over every property. When `schema` sets `additionalProperties`, `unevaluatedProperties`,
     * `propertyNames`, `minProperties` or `maxProperties`, its value replaces this schema's.
     * `patternProperties`, `dependentRequired`, `dependentSchemas` and combined schemas (`allOf`, `if`, ...)
     * of both apply to the result.
     * Annotations (`title`, `description`, ...), `nullable` and definitions (`define`) are kept from this schema only.
     *
     * @param this - this instance
     * @param schema - object schema to add
     * @returns cloned object schema
     */
    public extend<
        P2 extends BaseParameterSchemaObject,
        R2 extends StripString<Extract<keyof P2, string>>,
        A2 extends boolean | AbstractSchema<SchemaGenerics<unknown>>,
        X2 extends Record<string, unknown>,
        M2,
    >(
        this: this,
        schema: ObjectSchema<P2, R2, A2, X2, M2, boolean> &
            (keyof P & keyof P2 extends never
                ? unknown
                : {
                      error: `Error: property "${Extract<keyof P & keyof P2, string>}" is already defined.`;
                  })
    ): ObjectSchema<
        P & P2,
        R | R2,
        boolean extends A2 ? A : A2,
        MergedPatternProperties<X, X2>,
        M & M2,
        N
    >;
    /**
     * @inheritdoc
     */
    public extend(this: this, schema: AnyObjectSchema): this {
        const other = schema as this;

        return this.clone({
            ...this.#getKeyedParams(other),
            additionalProperties: (other.#additionalProperties ?? this.#additionalProperties)!,
            minProperties: other.#minProperties > 0 ? other.#minProperties : this.#minProperties,
            maxProperties:
                other.#maxProperties < Number.POSITIVE_INFINITY
                    ? other.#maxProperties
                    : this.#maxProperties,
            properties: { ...(this.#properties as P), ...other.#properties },
            propertyNames: (other.#propertyNames ?? this.#propertyNames)!,
            required: [...this.#required, ...other.#required],
            unevaluatedProperties:
                other.#unevaluatedProperties === ignoreUnevaluatedProperties
                    ? this.#unevaluatedProperties
                    : other.#unevaluatedProperties,
        });
    }

    /**
     * Set `additionalProperties` of object.
     *
     * Objects that allow additionalProperties will be indexed with and additional
     * `Record<string, unknown>` or `Record<string, SchemaType<Schema>>`.
     *
     * @see {@link https://json-schema.org/understanding-json-schema/reference/object.html#additional-properties}
     *
     * @param this - this instance
     * @param additionalProperties - additionalProperties property
     * @returns cloned object schema
     */
    public additionalProperties<NewA extends boolean | AbstractSchema<SchemaGenerics<unknown>>>(
        this: this,
        additionalProperties: NewA
    ): ObjectSchema<P, R, NewA, X, M, N> {
        return (this as unknown as ObjectSchema<P, R, NewA, X, M, N>).clone({
            additionalProperties,
        });
    }

    /**
     * Set the schema that the name of every property must match, including those in `properties`.
     *
     * Does not alter typings: to type the names as well, use `patternProperties`.
     * Overwrites existing restriction.
     *
     * __Property Names are not supported in OpenAPI 3.0__, where the keyword is left out.
     *
     * @see {@link https://json-schema.org/understanding-json-schema/reference/object.html#propertyNames}
     *
     * @example
     * const headers = objectSchema({ additionalProperties: stringSchema() }).propertyNames(
     *     stringSchema({ pattern: '^[a-z-]+$' })
     * );
     *
     * @param this - this instance
     * @param propertyNames - schema of a name, which is always a string
     * @returns cloned object schema
     */
    public propertyNames(this: this, propertyNames: AbstractSchema<SchemaGenerics<string>>): this {
        return this.clone({ propertyNames });
    }

    /**
     * Appends to `patternProperties`. The key is a RegExp pattern with a value
     * of a JSON Schema.
     *
     * This library is not able to deterministically parse the "type" of the pattern
     * so it relies on manual typing. Use the `PatternProperties` type to case the
     * RegExp pattern to a TypeScript string type.
     *
     * This library is not able to detect overlap of patterns, so setting multiple
     * patterns may have unintentional overlap that is not reflected in the typing.
     *
     * __Pattern Properties are not supported in OpenAPI 3.0__
     * A set `additionalProperties` allows their values too, for any key, so no key they cover is rejected.
     *
     * @see {@link https://json-schema.org/understanding-json-schema/reference/object.html#pattern-properties}
     *
     * @example
     * const openApiVendor = objectSchema().patternProperties(
     *     '^x-' as PatternProperties<`x-${string}`>,
     *     unknownSchema()
     * );
     * SchemaType<typeof openApiVendor> // Record<`x-${string}`, unknown>
     *
     * @param this - this instance
     * @param pattern - regexp pattern, typed as PatternProperties
     * @param schema - JSON Schema
     * @returns cloned object schema
     */
    public patternProperties<
        Pattern extends PatternProperties<string>,
        S extends boolean | Schema<unknown>,
    >(
        this: this,
        pattern: Pattern,
        schema: S
    ): ObjectSchema<
        P,
        R,
        A,
        AbstractStrip<X, EmptyIndex, unknown> &
            Record<NonNullable<Pattern[typeof patternPropertiesSym]>, SchemaType<StripBoolean<S>>>,
        M,
        N
    > {
        let patternSchema: Schema<unknown>;
        if (schema === true) {
            patternSchema = trueSchema;
        } else if (schema === false) {
            patternSchema = falseSchema;
        } else {
            patternSchema = schema;
        }

        return (
            this as unknown as ObjectSchema<
                P,
                R,
                A,
                AbstractStrip<X, EmptyIndex, unknown> &
                    Record<
                        NonNullable<Pattern[typeof patternPropertiesSym]>,
                        SchemaType<StripBoolean<S>>
                    >,
                M,
                N
            >
        ).clone(
            this.#getKeyedParams(
                new ObjectSchema({
                    [patternPropertiesSym]: {
                        // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- Every `Schema` is an `AbstractSchema`: the interface is only its public type
                        [pattern]: patternSchema as AbstractSchema<SchemaGenerics<unknown>>,
                    },
                })
            )
        );
    }

    /**
     * Add a `dependentRequired` property to the JSON schema.
     *
     * @see {@link https://json-schema.org/understanding-json-schema/reference/conditionals.html#dependentrequired}
     *
     * @param this - this instance
     * @param key - property of object that if exists, `dependents` are required.
     * @param dependents - dependents that are required if `key` exists.
     * @returns cloned object schema
     */
    public dependentRequired<
        K extends string & Extract<keyof P, string>,
        D extends Exclude<Extract<keyof P, string>, K>,
    >(
        this: this,
        key: K,
        dependents: readonly D[]
    ): ObjectSchema<
        P,
        R,
        A,
        X,
        M &
            (
                | Partial<Record<K, never>>
                | {
                      [k in D]: SchemaType<StripBooleanParameterSchemaObject<P>[k]>;
                  }
            ),
        N
    > {
        return (
            this as unknown as ObjectSchema<
                P,
                R,
                A,
                X,
                M &
                    (
                        | Partial<Record<K, never>>
                        | {
                              [k in D]: SchemaType<StripBooleanParameterSchemaObject<P>[k]>;
                          }
                    ),
                N
            >
        ).clone(
            this.#getKeyedParams(
                new ObjectSchema({ [dependentRequiredSym]: { [key]: [...dependents] } })
            )
        );
    }

    /**
     * Add a `dependentSchema` property to the JSON schema.
     *
     * @see {@link https://json-schema.org/understanding-json-schema/reference/conditionals.html#dependentschemas}
     *
     * @param this - this instance
     * @param key - property of object that if exists, `schema` is applied.
     * @param schema - schema that is applied if `key` exists.
     * @returns cloned  object schema
     */
    public dependentSchemas<
        K extends string & Extract<keyof P, string>,
        S extends AbstractSchema<SchemaGenerics<Record<string, unknown> | null>>,
    >(
        this: this,
        key: K,
        schema: S
    ): ObjectSchema<P, R, A, X, M & (NonNullable<SchemaType<S>> | Partial<Record<K, never>>), N> {
        return (
            this as unknown as ObjectSchema<
                P,
                R,
                A,
                X,
                M & (NonNullable<SchemaType<S>> | Partial<Record<K, never>>),
                N
            >
        ).clone(
            this.#getKeyedParams(new ObjectSchema({ [dependentSchemasSym]: { [key]: schema } }))
        );
    }

    /**
     * Set `unevaluatedProperties` property on the JSON schema.
     *
     * @see {@link https://json-schema.org/understanding-json-schema/reference/object.html#unevaluated-properties}
     *
     * @param this - this instance
     * @param isAllowed - allow unevaluated properties
     * @returns cloned object schema
     */
    public unevaluatedProperties(this: this, isAllowed: boolean): this {
        return this.clone({
            unevaluatedProperties: isAllowed,
        });
    }

    /**
     * @override
     */
    protected override getCloneParams(): Required<ObjectParams<P, R, A, X, M, N>> {
        return {
            ...super.getCloneParams(),
            additionalProperties: this.#additionalProperties!,
            minProperties: this.#minProperties,
            maxProperties: this.#maxProperties,
            properties: { ...(this.#properties as P) },
            propertyNames: this.#propertyNames!,
            required: [...this.#required],
            unevaluatedProperties: this.#unevaluatedProperties,
            [dependentRequiredSym]: { ...this.#dependentRequired },
            [dependentSchemasSym]: { ...this.#dependentSchemas },
            [patternPropertiesSym]: { ...this.#patternProperties },
        };
    }

    /**
     * @override
     */
    protected static override getDefaultValues(
        params: SerializationParams
    ): Record<string, unknown> {
        return {
            ...super.getDefaultValues(params),
            minProperties: 0,
        };
    }

    /**
     * @override
     */
    protected override isWiderInOpenApi30(): boolean {
        return (
            this.#propertyNames !== null ||
            this.#unevaluatedProperties === false ||
            Object.keys(this.#patternProperties).length > 0
        );
    }

    /**
     * @override
     */
    protected override getSubschemas(): readonly AbstractSchema<SchemaGenerics<any>>[] {
        return [
            ...super.getSubschemas(),
            ...Object.values(this.#properties),
            ...Object.values(this.#dependentSchemas),
            ...(this.#additionalProperties instanceof AbstractSchema
                ? [this.#additionalProperties]
                : []),
        ];
    }

    /**
     * @override
     */
    protected override toSchema(params: SerializationParams): JsonSchema<SchemaType<this>> {
        const base = super.toSchema(params);

        if (this.#additionalProperties !== null) {
            base.additionalProperties =
                typeof this.#additionalProperties === 'boolean'
                    ? this.#additionalProperties
                    : ObjectSchema.getSchema(this.#additionalProperties, params);
        }
        if (this.#minProperties > 0) {
            base.minProperties = this.#minProperties;
        }
        if (this.#maxProperties < Number.POSITIVE_INFINITY) {
            base.maxProperties = this.#maxProperties;
        }

        const schemaToProperty = (
            schema: AbstractSchema<SchemaGenerics<unknown>>
            // eslint-disable-next-line sonarjs/function-return-type -- A JSON Schema is an object or a boolean
        ): boolean | JsonSchema<unknown> => {
            // OpenAPI 3.0 schemas must be objects, so use the object equivalent of `true`/`false`
            if (schema === trueSchema) {
                return params.openApi30 ? {} : true;
            }
            if (schema === falseSchema) {
                return params.openApi30 ? { not: {} } : false;
            }
            return ObjectSchema.getSchema(schema, params);
        };

        // OpenAPI 3.0 has no `patternProperties`, so the keys they cover fall to `additionalProperties`,
        // whose value must then allow any of them, like a tuple becoming an array of any of its items.
        // Left open when it already was: there is nothing to widen
        if (
            params.openApi30 &&
            this.#additionalProperties !== null &&
            this.#additionalProperties !== true
        ) {
            const allowed = Object.values(this.#patternProperties)
                .filter(schema => schema !== falseSchema)
                .map(schema => schemaToProperty(schema));
            if (allowed.length > 0) {
                const [only, ...others] =
                    this.#additionalProperties === false
                        ? allowed
                        : [schemaToProperty(this.#additionalProperties), ...allowed];
                base.additionalProperties = others.length > 0 ? { anyOf: [only, ...others] } : only;
            }
        }

        const propertyEntries = Object.entries(this.#properties);
        if (propertyEntries.length > 0) {
            base.properties = Object.fromEntries(
                propertyEntries.map(([key, val]) => [key, schemaToProperty(val)])
            );
        }

        if (this.#required.length > 0) {
            base.required = [...new Set(this.#required)];
        }

        const dependentRequiredEntries = Object.entries(this.#dependentRequired);
        const compositionParams = {
            ...params,
            composition: {
                type: this.schemaType,
                nullable: false,
            },
        };
        const dependentSchemasEntries = Object.entries(this.#dependentSchemas).map(
            ([key, schema]) =>
                // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- Any schema, cast only to call its protected `getChildSchema`, which TypeScript allows here through `ObjectSchema` alone
                [key, (schema as ObjectSchema).getChildSchema(compositionParams)] as const
        );
        if (params.openApi30) {
            // `required` holds for whatever isn't an object, so `null` needs its `type` checked to skip the dependents.
            // A schema inside a composition leaves its `type` out when that has the same
            const isNullable =
                base.type === undefined ? params.composition!.nullable : base.nullable === true;
            const [anyOf, ...anyOfs] = [
                ...dependentRequiredEntries.map(([key, dependent]) => ({
                    anyOf: [{ not: { required: [key] } }, { required: dependent }],
                })),
                ...dependentSchemasEntries.map(([key, dependent]) => ({
                    anyOf: [
                        {
                            not: isNullable
                                ? { type: 'object', required: [key] }
                                : { required: [key] },
                        },
                        dependent,
                    ],
                })),
            ];
            if (anyOf) {
                const extraAnyOfs = base.anyOf ? [anyOf, ...anyOfs] : anyOfs;
                base.anyOf ??= anyOf.anyOf;
                mergeAllOf(base, extraAnyOfs, params);
            }
        } else {
            if (dependentRequiredEntries.length > 0) {
                base.dependentRequired = this.#dependentRequired;
            }
            if (dependentSchemasEntries.length > 0) {
                base.dependentSchemas = Object.fromEntries(dependentSchemasEntries);
            }

            if (this.#propertyNames !== null) {
                base.propertyNames = ObjectSchema.getSchema(this.#propertyNames, params);
            }

            if (this.#unevaluatedProperties !== ignoreUnevaluatedProperties) {
                base.unevaluatedProperties = this.#unevaluatedProperties;
            }

            const patternEntries = Object.entries(this.#patternProperties);
            if (patternEntries.length > 0) {
                base.patternProperties = Object.fromEntries(
                    patternEntries.map(([key, val]) => [key, schemaToProperty(val)])
                );
            }
        }

        return base;
    }

    /**
     * Params that add the compositions of `other` and what it sets by key: `dependentRequired`, `dependentSchemas` and
     * `patternProperties`. Where both schemas set the same key, both apply: required properties are joined, and a
     * different schema goes in an `allOf`. Pass to `clone()`.
     *
     * @param other - schema to add
     * @returns partial schema params
     */
    #getKeyedParams(other: AnyObjectSchema): Partial<ObjectParams<any, any, any, any, any, any>> {
        const patterns = splitByKey(this.#patternProperties, other.#patternProperties);
        const dependents = splitByKey(this.#dependentSchemas, other.#dependentSchemas);
        const dependentRequired = new Map(Object.entries(this.#dependentRequired));
        for (const [key, required] of Object.entries(other.#dependentRequired)) {
            dependentRequired.set(key, [
                ...new Set([...(dependentRequired.get(key) ?? []), ...required]),
            ]);
        }

        return {
            ...this.getMergedCompositionParams(other, [
                ...patterns.overlapping.map(
                    overlap => new ObjectSchema({ [patternPropertiesSym]: overlap })
                ),
                ...dependents.overlapping.map(
                    overlap => new ObjectSchema({ [dependentSchemasSym]: overlap })
                ),
            ]),
            [dependentRequiredSym]: Object.fromEntries(dependentRequired),
            [dependentSchemasSym]: dependents.merged,
            [patternPropertiesSym]: patterns.merged,
        };
    }

    /**
     * Clone with only the properties (and `required` entries) whose key passes `filter`.
     *
     * @param shouldKeep - whether to keep the property
     * @returns cloned object schema
     */
    #withProperties(shouldKeep: (key: string) => boolean): this {
        return this.clone({
            properties: Object.fromEntries(
                Object.entries(this.#properties).filter(([key]) => shouldKeep(key))
            ) as P,
            required: this.#required.filter(key => shouldKeep(key)),
        });
    }
}
