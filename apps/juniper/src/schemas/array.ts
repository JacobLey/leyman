import type {
    ConditionalResult,
    SchemaGenerics,
    SchemaParams,
    SerializationParams,
} from '#internal/lib/schema.js';
import type {
    ConditionalNullable,
    IsAny,
    IsNever,
    JsonSchema,
    NotNullParameter,
    Nullable,
    Schema,
    SchemaType,
    ToBaseType,
} from '#internal/lib/types.js';
import type { NullSchema } from './null.js';
import { maxInt } from '#internal/lib/constants.js';
import { AbstractSchema } from '#internal/lib/schema.js';
import { checkCount } from '#internal/lib/utils.js';
import { NeverSchema } from './never.js';

const containsSym = Symbol('contains');
export const prefixItemsSym = Symbol('prefixItems');

/**
 * `I` copies of `T`, for `minItems` up to 3. Longer (or non-literal) `minItems` are left out of the type,
 * as long tuples are hard to read and to construct.
 *
 * @template T type of each array item
 * @template I value of `minItems`
 */
type MinItemsTuple<T, I extends number> = number extends I
    ? []
    : I extends 1
      ? [T]
      : I extends 2
        ? [T, T]
        : // eslint-disable-next-line @typescript-eslint/no-magic-numbers -- The cap on `minItems` in the type
          I extends 3
          ? [T, T, T]
          : [];

/**
 * Elements of `R` beyond the length of `P`.
 *
 * @template R elements required by `minItems`
 * @template P prefix items
 */
type BeyondPrefix<R extends unknown[], P extends unknown[]> = P extends [unknown, ...infer PRest]
    ? R extends [unknown, ...infer RRest]
        ? BeyondPrefix<RRest, PRest>
        : []
    : R;

type ArrayItem<T> = IsAny<T> extends true ? unknown : T;

/**
 * The `minItems` of a tuple, which is its length whatever that is: no count of items ever equals it,
 * so every prefix item is required.
 */
export type RequiredPrefixItems = -1;

/**
 * Prefix items, optional beyond `minItems`, since `prefixItems` alone doesn't require any item to exist.
 *
 * @template P types of the prefix items
 * @template I value of `minItems`
 * @template Seen one element for each item already required
 */
type PrefixItems<P extends unknown[], I extends number, Seen extends unknown[] = []> = P extends [
    infer First,
    ...infer Rest,
]
    ? number extends I
        ? Partial<P>
        : Seen['length'] extends I
          ? Partial<P>
          : [First, ...PrefixItems<Rest, I, [...Seen, unknown]>]
    : P;

/**
 * Items `minItems` requires, after the prefix items.
 *
 * @template T type of each array item
 * @template P types of the prefix items
 * @template I value of `minItems`
 */
type MinItemsRequired<T, P extends unknown[], I extends number> = BeyondPrefix<
    MinItemsTuple<ArrayItem<T>, I>,
    P
>;

export type ArrayType<T, P extends any[], M, N extends boolean, I extends number = 0> = Nullable<
    M &
        (IsNever<T> extends true
            ? // Without items, an array can't reach `minItems` beyond its prefix items
              MinItemsRequired<T, P, I> extends []
                ? PrefixItems<P, I>
                : never
            : [...PrefixItems<P, I>, ...MinItemsRequired<T, P, I>, ...ArrayItem<T>[]]),
    N
>;

export interface ArrayParams<
    T,
    P extends any[],
    C extends P[number] | T,
    M,
    N extends boolean,
    I extends number = 0,
> extends SchemaParams<ArrayType<T, P, M, N, I>> {
    items?: AbstractSchema<SchemaGenerics<T>> | null;
    maxContains?: number;
    maxItems?: number;
    minContains?: number;
    minItems?: I;
    uniqueItems?: boolean;
    [containsSym]?: AbstractSchema<SchemaGenerics<C>> | null;
    [prefixItemsSym]?: AbstractSchema<SchemaGenerics<P[number]>>[];
}

interface ArrayGenerics<
    T,
    P extends any[],
    C extends P[number] | T,
    M,
    N extends boolean,
    I extends number,
> extends SchemaGenerics<ArrayType<T, P, M, N, I>> {
    params: ArrayParams<T, P, C, M, N, I>;
}

export type AnyArraySchema = ArraySchema<any, any[], any, unknown, boolean, any>;

/**
 * Schema for defining `array` types.
 *
 * Note that some implementations of `uniqueItems=true` may convert to a `Set`
 * but that is not reflected here.
 *
 * Tuples are supported via `prefixItems`.
 *
 * `items` may only be set once.
 * Similarly `contains` may only be set once, after `items`.
 *
 * __Tuples and Contains are not supported in OpenAPI 3.0__
 *
 * If generating a schema for OpenApi 3.0, the result will just be an array
 * where any item can be in any location.
 * `contains` will be ignored altogether.
 *
 * @template T
 * @template P
 * @template C
 * @template M
 * @template N
 * @template I
 */
export class ArraySchema<
    T = any,
    // Prefix
    P extends any[] = [],
    // Contains
    C extends P[number] | T = never,
    // Merged
    M = unknown,
    // Nullable,
    N extends boolean = false,
    // Min items
    I extends number = 0,
> extends AbstractSchema<ArrayGenerics<T, P, C, M, N, I>> {
    /**
     * Specific instance of `NeverSchema`.
     *
     * Pass it to `items` to result in `items: false` rather then `items: { not: {} }`.
     * Required for a "strict" tuple.
     */
    public static readonly falseItems = new NeverSchema();

    readonly #contains: AbstractSchema<SchemaGenerics<C>> | null;
    readonly #items: AbstractSchema<SchemaGenerics<T>> | null;
    readonly #maxContains: number;
    readonly #maxItems: number;
    readonly #minContains: number;
    readonly #minItems: number;
    readonly #prefixItems: AbstractSchema<SchemaGenerics<P[number]>>[];
    readonly #uniqueItems: boolean;

    protected override readonly schemaType = 'array';

    declare public allOf: <S extends ArraySchema<any, any[], any, unknown, boolean, any>>(
        this: AnyArraySchema,
        schema: S
    ) => ArraySchema<
        T,
        P,
        C,
        M & NonNullable<SchemaType<S>>,
        null extends SchemaType<S> ? N : boolean,
        I
    >;

    declare public anyOf: <S extends ArraySchema<any, any[], any, unknown, boolean, any>>(
        this: AnyArraySchema,
        schemas: readonly S[]
    ) => ArraySchema<
        T,
        P,
        C,
        M & NonNullable<SchemaType<S>>,
        null extends SchemaType<S> ? N : boolean,
        I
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
        this: AnyArraySchema,
        schema: ArraySchema<IfT, IfP, IfC, IfM, IfN, IfI>,
        conditionals: ConditionalResult<Then, Else>
    ) => ArraySchema<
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
        >,
        I
    >;

    /**
     * `.not(nullSchema())` makes a nullable schema non-nullable.
     * Any other schema is excluded in JSON Schema, but TypeScript can't express it,
     * so it only removes `null` from the type when the schema is nullable.
     */
    declare public not: ((
        this: AnyArraySchema,
        schema: NotNullParameter<N> & NullSchema
    ) => ArraySchema<T, P, C, unknown, boolean, I>) &
        (<NotN extends boolean>(
            this: AnyArraySchema,
            schema: ArraySchema<any, any[], any, unknown, NotN, any>
        ) => NotN extends true ? ArraySchema<T, P, C, unknown, boolean, I> : this);

    declare public nullable: (
        this: AnyArraySchema
    ) => ArraySchema<T, P, C, unknown, boolean extends N ? boolean : true, I>;

    declare public oneOf: <S extends ArraySchema<any, any[], any, unknown, boolean, any>>(
        this: AnyArraySchema,
        schemas: readonly S[]
    ) => ArraySchema<
        T,
        P,
        C,
        M & NonNullable<SchemaType<S>>,
        null extends SchemaType<S> ? N : boolean,
        I
    >;

    /**
     * @override
     */
    public constructor(items: AbstractSchema<SchemaGenerics<T>>);
    /**
     * @override
     */
    public constructor(options?: ArrayParams<T, P, C, M, N, I>);
    /**
     * @override
     */
    public constructor(
        items: AbstractSchema<SchemaGenerics<T>> | ArrayParams<T, P, C, M, N, I> = {}
    ) {
        const options = items instanceof AbstractSchema ? { items } : items;
        super(options);
        checkCount('maxContains', options.maxContains, true);
        checkCount('maxItems', options.maxItems, true);
        checkCount('minContains', options.minContains, false);
        checkCount('minItems', options.minItems, false);
        this.#items = options.items ?? null;
        this.#maxContains = options.maxContains ?? Number.POSITIVE_INFINITY;
        this.#maxItems = options.maxItems ?? Number.POSITIVE_INFINITY;
        this.#minContains = options.minContains ?? 1;
        this.#minItems = options.minItems ?? 0;
        this.#uniqueItems = options.uniqueItems ?? false;
        this.#contains = options[containsSym] ?? null;
        this.#prefixItems = options[prefixItemsSym] ?? [];
    }

    /**
     * Create a new instance of ArraySchema, with `items` as its only option.
     *
     * @example
     * // The following 3 constructors will create identical types/schemas: `number[]`.
     * const arr = ArraySchema().items(NumberSchema());
     * const arr2 = ArraySchema({ items: NumberSchema() });
     * const arr3 = ArraySchema(NumberSchema());
     *
     * @param [this] - this instance
     * @param items - array items entries
     * @returns array schema instance
     */
    public static override create<T2>(
        this: void,
        items: AbstractSchema<SchemaGenerics<T2>>
    ): ArraySchema<T2>;
    /**
     * Create a new instance of ArraySchema.
     *
     * Conforming to other Schema constructors, all input is optional and can be appended via
     * methods.
     * However the `items` schema may be passed as the only input.
     * If it is not passed, the `items()` method may be used to type the array.
     *
     * @param [this] - this instance
     * @param [options] - constructor parameters
     * @param [options.items] - array items entries
     * @param [options.minItems] - minimum items in array (inclusive)
     * @param [options.maxItems] - maximum items of array (inclusive)
     * @param [options.minContains] - minimum instances of contained schema (inclusive)
     * @param [options.maxContains] - maximum instances of contained schema (inclusive)
     * @param [options.uniqueItems] - each item is unique
     * @param [options.title] - Add title to schema
     * @param [options.description] - Add description to schema
     * @param [options.deprecated] - flag schema as deprecated
     * @param [options.readOnly] - value should not be modified
     * @param [options.writeOnly] - value should be hidden
     * @returns array schema instance
     */
    // Apart from the overload above: `I2` would be inferred from the `minItems` method of a schema
    public static override create<T2 = any, I2 extends number = 0>(
        this: void,
        options?: ArrayParams<T2, [], never, unknown, false, I2>
    ): ArraySchema<T2, [], never, unknown, false, I2>;
    /**
     * @inheritdoc
     */
    public static override create<T2, I2 extends number>(
        this: void,
        options?:
            | AbstractSchema<SchemaGenerics<T2>>
            | ArrayParams<T2, [], never, unknown, false, I2>
    ): ArraySchema<T2, [], never, unknown, false, I2> {
        // Only the constructor's overloads tell the two apart
        return new ArraySchema(options as ArrayParams<T2, [], never, unknown, false, I2>);
    }

    /**
     * Set the `items` of the array.
     *
     * Can only be set once.
     *
     * @see {@link https://json-schema.org/understanding-json-schema/reference/array.html#items}
     *
     * @param this - this instance
     * @param items - items property
     * @returns newly typed array schema
     */
    public items<T2>(
        this: this,
        items: AbstractSchema<SchemaGenerics<T2>> &
            (IsAny<T> extends true ? unknown : { error: 'Error: items is already set.' })
    ): ArraySchema<T2, P, C, unknown, N, I>;
    /**
     * @inheritdoc
     */
    public items<T2>(
        this: this,
        items: AbstractSchema<SchemaGenerics<T2>>
    ): ArraySchema<T2, P, C, unknown, N, I> {
        return (this as unknown as ArraySchema<T2, P, C, unknown, N, I>).clone({
            items,
        });
    }

    /**
     * Set the `maxItems` of the array.
     * Set to `Infinity` to effectively clear restriction.
     *
     * Does not alter typings.
     * Overwrites existing restriction.
     *
     * @see {@link https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.1}
     *
     * @param this - this instance
     * @param maxItems - max items property
     * @returns cloned schema
     * @throws {RangeError} if it is neither a non-negative integer nor `Infinity`
     */
    public maxItems(this: this, maxItems: number): this {
        return this.clone({ maxItems });
    }

    /**
     * Set the `minItems` of the array.
     * Set to `0` to effectively clear restriction.
     *
     * Up to 3, the type requires that many items, e.g. `minItems(1)` types `[T, ...T[]]`.
     * Larger values (or a `number` variable) do not alter typings.
     * Overwrites existing restriction.
     *
     * @see {@link https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.2}
     *
     * @param this - this instance
     * @param minItems - min items property
     * @returns cloned schema
     * @throws {RangeError} if it is not a non-negative integer
     */
    public minItems<I2 extends number>(this: this, minItems: I2): ArraySchema<T, P, C, M, N, I2> {
        return (this as unknown as ArraySchema<T, P, C, M, N, I2>).clone({ minItems });
    }

    /**
     * Set the `uniqueItems` of the array.
     * Set to `false` to effectively clear restriction.
     *
     * Does not alter typings.
     * Overwrites existing restriction.
     *
     * @see {@link https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.3}
     *
     * @param this - this instance
     * @param isUnique - unique items property
     * @returns cloned schema
     */
    public uniqueItems(this: this, isUnique: boolean): this {
        return this.clone({ uniqueItems: isUnique });
    }

    /**
     * Set the `contains` of the array.
     *
     * Can only be set once.
     *
     * __Not supported by OpenApi 3.0__.
     *
     * @see {@link https://json-schema.org/understanding-json-schema/reference/array.html#contains}
     *
     * @param this - this instance
     * @param contains - contains schema property
     * @returns cloned schema
     */
    public contains<C2 extends ToBaseType<P[number] | T>>(
        this: this,
        items: AbstractSchema<SchemaGenerics<C2>> &
            (IsNever<C> extends true ? unknown : { error: 'Error: contains is already set.' })
    ): ArraySchema<T, P, C2, M, N, I>;
    /**
     * @inheritdoc
     */
    public contains<C2 extends ToBaseType<P[number] | T>>(
        this: this,
        contains: AbstractSchema<SchemaGenerics<C2>>
    ): ArraySchema<T, P, C2, M, N, I> {
        return (this as unknown as ArraySchema<T, P, C2, M, N, I>).clone({
            [containsSym]: contains,
        });
    }

    /**
     * Set the `maxContains` of the array.
     * Set to `Infinity` to effectively clear restriction.
     *
     * Does not alter typings.
     * Overwrites existing restriction.
     *
     * @see {@link https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.4}
     *
     * @param this - this instance
     * @param maxContains - max contains property
     * @returns cloned schema
     * @throws {RangeError} if it is neither a non-negative integer nor `Infinity`
     */
    public maxContains(this: this, maxContains: number): this {
        return this.clone({ maxContains });
    }

    /**
     * Set the `minContains` of the array.
     * Set to `1` to effectively clear restriction.
     *
     * Does not alter typings.
     * Overwrites existing restriction.
     *
     * @see {@link https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.5}
     *
     * @param this - this instance
     * @param minContains - min contains property
     * @returns cloned schema
     * @throws {RangeError} if it is not a non-negative integer
     */
    public minContains(this: this, minContains: number): this {
        return this.clone({ minContains });
    }

    /**
     * Append a `prefixItem` to the tuple.
     *
     * __Not supported by OpenApi 3.0__.
     *
     * @param this - this instance
     * @param schema - schema of tuple item
     * @returns cloned schema
     */
    public prefixItem<NewP>(
        this: this,
        schema: AbstractSchema<SchemaGenerics<NewP>>
    ): ArraySchema<T, [...P, NewP], C, M, N, I> {
        return this.clone({
            [prefixItemsSym]: [...this.#prefixItems, schema],
        }) as unknown as ArraySchema<T, [...P, NewP], C, M, N, I>;
    }

    /**
     * Prepend a schema to `prefixItem`.
     *
     * __Not supported by OpenApi 3.0__.
     *
     * @param this - this instance
     * @param schema - schema of tuple item
     * @returns cloned schema
     */
    public prependPrefixItem<NewP>(
        this: this,
        schema: AbstractSchema<SchemaGenerics<NewP>>
    ): ArraySchema<T, [NewP, ...P], C, M, N, I> {
        return this.clone({
            [prefixItemsSym]: [schema, ...this.#prefixItems],
        }) as unknown as ArraySchema<T, [NewP, ...P], C, M, N, I>;
    }

    /**
     * @override
     */
    protected override getCloneParams(): Required<ArrayParams<T, P, C, M, N, I>> {
        return {
            ...super.getCloneParams(),
            items: this.#items,
            maxContains: this.#maxContains,
            maxItems: this.#maxItems,
            minContains: this.#minContains,
            minItems: this.#minItems as I,
            uniqueItems: this.#uniqueItems,
            [containsSym]: this.#contains,
            [prefixItemsSym]: [...this.#prefixItems],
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
            maxContains: maxInt,
            minContains: 1,
            maxItems: maxInt,
            minItems: 0,
            uniqueItems: false,
        };
    }

    /**
     * @override
     */
    protected override isWiderInOpenApi30(): boolean {
        if (this.#contains) {
            return true;
        }
        const [first, ...others] = this.#prefixItems;
        if (!first) {
            return false;
        }
        // The prefix items' positions are lost, which only makes no difference when every item is the same schema
        const isClosed =
            this.#items === ArraySchema.falseItems && this.#maxItems <= this.#prefixItems.length;
        return (isClosed ? others : [...others, this.#items]).some(schema => schema !== first);
    }

    /**
     * @override
     */
    protected override getSubschemas(): readonly AbstractSchema<SchemaGenerics<any>>[] {
        return [
            ...super.getSubschemas(),
            ...this.#prefixItems,
            ...[this.#contains, this.#items].filter(schema => schema !== null),
        ];
    }

    /**
     * @override
     */
    protected override toSchema(
        this: this,
        params: SerializationParams
    ): JsonSchema<SchemaType<this>> {
        const base = super.toSchema(params);

        if (this.#maxItems < Number.POSITIVE_INFINITY) {
            base.maxItems = this.#maxItems;
        }
        if (this.#minItems > 0) {
            base.minItems = this.#minItems;
        }
        if (this.#uniqueItems) {
            base.uniqueItems = true;
        }

        let items: false | JsonSchema<unknown> | null = null;
        if (this.#items) {
            items =
                this.#items === ArraySchema.falseItems
                    ? false
                    : ArraySchema.getSchema(this.#items, params);
        }
        const prefixItems = this.#prefixItems.map(schema => ArraySchema.getSchema(schema, params));

        if (params.openApi30) {
            if (items !== null) {
                if (items === false) {
                    if (prefixItems.length > 0) {
                        base.items =
                            prefixItems.length === 1 ? prefixItems[0] : { anyOf: prefixItems };
                    } else {
                        base.items = ArraySchema.getSchema(ArraySchema.falseItems, params);
                    }
                } else {
                    const allItems = [items, ...prefixItems];
                    base.items = allItems.length === 1 ? allItems[0] : { anyOf: allItems };
                }
            } else if (base.type === 'array') {
                // OpenAPI 3.0 requires `items` whenever `type` is `array`
                base.items = {};
            }
            const minItems = this.#contains
                ? Math.max(this.#minItems, this.#minContains)
                : this.#minItems;
            if (minItems) {
                base.minItems = minItems;
            }
        } else {
            if (items !== null) {
                base.items = items;
            }
            if (prefixItems.length > 0) {
                base.prefixItems = prefixItems;
            }
            if (this.#contains) {
                base.contains = ArraySchema.getSchema(this.#contains, params);
                if (this.#maxContains < Number.POSITIVE_INFINITY) {
                    base.maxContains = this.#maxContains;
                }
                if (this.#minContains !== 1) {
                    base.minContains = this.#minContains;
                }
            }
        }

        return base;
    }
}

/**
 * Used by TupleSchema to allow overriding declarations.
 *
 * @template T
 * @template P
 * @template C
 * @template M
 * @template N
 * @template I
 */
export declare class IArraySchemaOverride<
    T,
    P extends any[],
    C extends P[number] | T,
    M,
    N extends boolean,
    I extends number,
> extends ArraySchema<T, P, C, M, N, I> {
    declare public static readonly create: any;

    declare public allOf: (
        this: any,
        schema: ArraySchema<any, any[], any, unknown, boolean, any>
    ) => any;

    declare public anyOf: (
        this: any,
        schemas: readonly ArraySchema<any, any[], any, unknown, boolean, any>[]
    ) => any;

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
        this: any,
        schema: ArraySchema<IfT, IfP, IfC, IfM, IfN, IfI>,
        conditionals: ConditionalResult<Then, Else>
    ) => any;

    declare public not: any;

    declare public nullable: (this: any) => any;

    declare public oneOf: (
        this: any,
        schemas: readonly ArraySchema<any, any[], any, unknown, boolean, any>[]
    ) => any;

    declare public contains: any;

    declare public prefixItem: any;

    declare public prependPrefixItem: any;
}

// eslint-disable-next-line @typescript-eslint/naming-convention -- Holds a class, so it is named like one
export const ArraySchemaOverride: typeof IArraySchemaOverride = ArraySchema;
