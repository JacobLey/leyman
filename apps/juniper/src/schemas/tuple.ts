import type { AbstractSchema, ConditionalResult, SchemaGenerics } from '#internal/lib/schema.js';
import type {
    ConditionalNullable,
    IsNever,
    NotNullParameter,
    Schema,
    SchemaType,
    ToBaseType,
} from '#internal/lib/types.js';
import type { ArrayParams, ArrayType, RequiredPrefixItems } from './array.js';
import type { NullSchema } from './null.js';
import { ArraySchema, ArraySchemaOverride, prefixItemsSym } from './array.js';

type TupleParams<T, P extends any[], C extends P[number], M, N extends boolean> = Omit<
    ArrayParams<T, P, C, M, N, RequiredPrefixItems>,
    'items' | 'maxItems' | 'minItems'
>;

type AnyTupleSchema = TupleSchema<never, any[], any, unknown, boolean>;

/**
 * Schema for defining strict `Tuple` types.
 *
 * "Strict" is [defined by AJV](https://ajv.js.org/options.html#stricttuples)
 * and refers to a Tuple with no extra items and a fixed length.
 *
 * Convenience wrapper around ArraySchema.
 *
 * __Tuples are not supported in OpenAPI 3.0__
 *
 * If generating a schema for OpenApi 3.0, the result will just be an array
 * where any item can be in any location.
 *
 * @template T
 * @template P
 * @template C
 * @template M
 * @template N
 */
export class TupleSchema<
    T = never,
    P extends any[] = [],
    // Contains
    C extends P[number] = never,
    // Merged
    M = unknown,
    // Nullable
    N extends boolean = false,
> extends ArraySchemaOverride<T, P, C, M, N, RequiredPrefixItems> {
    /**
     * Always `false`
     */
    declare public items: never;

    /**
     * Controlled by `prefixItems` size.
     */
    declare public maxItems: never;
    declare public minItems: never;

    declare public allOf: <S extends ArraySchema<any, any[], any, unknown, boolean, any>>(
        this: AnyTupleSchema,
        schema: S
    ) => TupleSchema<
        T,
        P,
        C,
        M & NonNullable<SchemaType<S>>,
        null extends SchemaType<S> ? N : boolean
    >;

    declare public anyOf: <S extends ArraySchema<any, any[], any, unknown, boolean, any>>(
        this: AnyTupleSchema,
        schemas: readonly S[]
    ) => TupleSchema<
        T,
        P,
        C,
        M & NonNullable<SchemaType<S>>,
        null extends SchemaType<S> ? N : boolean
    >;

    declare public if: <
        IfT,
        IfP extends any[],
        IfC extends IfP[number] | IfT,
        IfM,
        IfN extends boolean,
        IfI extends number,
        Then extends Schema<unknown[] | null> = ReturnType<ArraySchema['nullable']>,
        Else extends Schema<unknown[] | null> = ReturnType<ArraySchema['nullable']>,
    >(
        this: AnyTupleSchema,
        schema: ArraySchema<IfT, IfP, IfC, IfM, IfN, IfI>,
        conditionals: ConditionalResult<Then, Else>
    ) => TupleSchema<
        T,
        P,
        C,
        M &
            (
                | NonNullable<SchemaType<Else>>
                | (ArrayType<IfT, IfP, IfM, false, IfI> & NonNullable<SchemaType<Then>>)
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
        this: AnyTupleSchema,
        schema: NotNullParameter<N> & NullSchema
    ) => TupleSchema<T, P, C, unknown, boolean>) &
        (<NotN extends boolean>(
            this: AnyTupleSchema,
            schema:
                | ArraySchema<any, any[], any, unknown, NotN, any>
                | TupleSchema<any, any[], any, unknown, NotN>
        ) => NotN extends true ? TupleSchema<T, P, C, unknown, boolean> : this);

    declare public nullable: (
        this: AnyTupleSchema
    ) => TupleSchema<T, P, C, M, boolean extends N ? boolean : true>;

    declare public oneOf: <S extends ArraySchema<any, any[], any, unknown, boolean, any>>(
        this: AnyTupleSchema,
        schemas: readonly S[]
    ) => TupleSchema<
        T,
        P,
        C,
        M & NonNullable<SchemaType<S>>,
        null extends SchemaType<S> ? N : boolean
    >;

    /**
     * @override
     */
    declare public contains: <C2 extends ToBaseType<P[number]>>(
        this: AnyTupleSchema,
        items: AbstractSchema<SchemaGenerics<C2>> &
            (IsNever<C> extends true ? unknown : { error: 'Error: contains is already set.' })
    ) => TupleSchema<T, P, C2, M, N>;

    /**
     * @override
     */
    declare public prefixItem: <NewP>(
        this: AnyTupleSchema,
        schema: AbstractSchema<SchemaGenerics<NewP>>
    ) => TupleSchema<T, [...P, NewP], C, M, N>;

    /**
     * @override
     */
    declare public prependPrefixItem: <NewP>(
        this: AnyTupleSchema,
        schema: AbstractSchema<SchemaGenerics<NewP>>
    ) => TupleSchema<T, [NewP, ...P], C, M, N>;

    /**
     * @override
     */
    public constructor(options: TupleParams<T, P, C, M, N> = {}) {
        const prefixItemsSize = options[prefixItemsSym]?.length ?? 0;
        super({
            ...options,
            items: ArraySchema.falseItems,
            maxItems: prefixItemsSize,
            minItems: prefixItemsSize as RequiredPrefixItems,
        });
    }

    /**
     * Create a new instance of TupleSchema.
     *
     * @param [options] - options or schema
     * @param [options.uniqueItems] - each item is unique
     * @param [options.minContains] - minimum instances of contained schema (inclusive)
     * @param [options.maxContains] - maximum instances of contained schema (inclusive)
     * @param [options.title] - Add title to schema
     * @param [options.description] - Add description to schema
     * @param [options.deprecated] - flag schema as deprecated
     * @param [options.readOnly] - value should not be modified
     * @param [options.writeOnly] - value should be hidden
     * @returns cloned tuple schema
     */
    public static override create(
        this: void,
        options?: TupleParams<never, [], never, unknown, false>
    ): TupleSchema {
        return new TupleSchema(options);
    }
}
