import type {
    AsyncSupplier,
    Deferred,
    GenericClass,
    InstanceOfClass,
    Invalid,
    InvalidInput,
    IsClass,
    LiteralStringType,
    MultiList,
    Names,
    Supplier,
} from '#types';

declare const abstractPrivateId: unique symbol;
export interface AbstractPrivateClass {
    [abstractPrivateId]: true;
    new (...args: any): any;
}
export type ClassToConstructable<T extends IsClass> =
    T extends GenericClass<infer U>
        ? HaywireId<U, T, null, false, false, false, false, false>
        : HaywireId<
              InstanceOfClass<T>,
              AbstractPrivateClass,
              null,
              false,
              false,
              false,
              false,
              false
          >;

const classToIdCache = new WeakMap<
    GenericClass,
    HaywireId<any, any, any, any, any, any, any, any>
>();

type AllAnnotations = 'deferred' | 'list' | 'nullable' | 'supplier' | 'undefinable';
type StripNullable<T, A extends AllAnnotations = 'nullable'> = 'nullable' extends A
    ? [T] extends [infer U | null]
        ? U
        : T
    : T;
type StripUndefinable<T, A extends AllAnnotations = 'undefinable'> = 'undefinable' extends A
    ? [T] extends [infer U | undefined]
        ? U
        : T
    : T;
type StripList<T, A extends AllAnnotations = 'list'> = 'list' extends A
    ? [T] extends [MultiList<infer U>]
        ? U
        : T
    : T;
type StripSupplier<T, A extends AllAnnotations = 'supplier'> = 'supplier' extends A
    ? [T] extends [Supplier<infer U>]
        ? U
        : [T] extends [AsyncSupplier<infer U>]
          ? U
          : T
    : T;
type StripDeferred<T, A extends AllAnnotations = 'deferred'> = 'deferred' extends A
    ? [T] extends [Deferred<infer U>]
        ? U
        : T
    : T;
export type StripAnnotations<T, A extends AllAnnotations = AllAnnotations> = StripNullable<
    StripUndefinable<StripList<StripSupplier<StripDeferred<T, A>, A>, A>, A>,
    A
>;

export type ExtraAnnotations<T> = [T] extends [StripAnnotations<T>]
    ? []
    : [InvalidInput<'ExtraAnnotations'>];

interface UnsafeIdentifierGenerator {
    // Idempotent
    <T extends GenericHaywireId>(id: T): T;
    <T extends IsClass>(clazz: T): ClassToConstructable<T>;
    <T>(
        name?: string
    ): HaywireId<StripAnnotations<T>, null, null, false, false, false, false, false>;
}

type SupplierProp<T extends 'async' | boolean> = T extends false
    ? T
    : {
          sync: T extends 'async' ? false : true;
          propagateScope: boolean;
      };

interface Annotations<
    Named extends Names,
    List extends 'multi' | boolean,
    Nullable extends boolean,
    Undefinable extends boolean,
    Supply extends 'async' | boolean,
    Defer extends boolean,
> {
    /**
     * Discriminator for different types that look the same (e.g. two different config strings need different names)
     */
    readonly named: Named;
    /**
     * If true or 'multi', generated type will be an array.
     * 'multi' indicates the binding provides multiple values at once.
     */
    readonly list: List;
    /**
     * If true, generated type can be null
     */
    readonly nullable: Nullable;
    /**
     * If true, generated type can be undefined
     */
    readonly undefinable: Undefinable;
    /**
     * If true, generated type will be returned by a parameter-less function
     */
    readonly supplier: SupplierProp<Supply>;
    /**
     * If true, generated type will be wrapped in a promise
     */
    readonly deferred: Defer;
}

declare const idType: unique symbol;
const unsafeIdSym = Symbol('unsafeIdentifier');

const defaultAnnotations: Annotations<null, false, false, false, false, false> = {
    named: null,
    list: false,
    nullable: false,
    undefinable: false,
    supplier: false,
    deferred: false,
};
const MAX_NUMBER_RADIX = 36;

/**
 * Class to contain a reference to a "type".
 * This may be as straightforward as another class (indicated by the constructor), or may use unique indicators like a symbol
 * to help point to a type-only construct (which does not exist at runtime).
 *
 * The type itself cannot be `null` or `undefined`, but may be indicated that these are acceptable values
 * (generally when a real instance cannot be created).
 *
 * Additionally can indicate the type should be a `supplier` (a function that accepts no parameters and returns the instance)
 * or `deferred` (a promise that will _eventually_ resolve into the requested value, or reject if issues arise).
 * Note that the implementation of both these annotations is internal to Haywire. If the requested value is in fact a function or a promise,
 * declare that on the type itself.
 *
 * @template T
 * @template Constructor
 * @template Named
 * @template List
 * @template Nullable
 * @template Undefinable
 * @template Supply
 * @template Defer
 */
export class HaywireId<
    T,
    Constructor extends GenericClass<T> | null,
    Named extends Names,
    List extends 'multi' | boolean,
    Nullable extends boolean,
    Undefinable extends boolean,
    Supply extends 'async' | boolean,
    Defer extends boolean,
> {
    static readonly #symToRand = new WeakMap<symbol, string>();
    // eslint-disable-next-line sonarjs/public-static-readonly -- Private (`#`), and incremented for each new symbol
    static #pseudoRandTracker = 0;

    declare public readonly [idType]: T;
    #baseId: HaywireId<
        T,
        Constructor,
        Named,
        List extends 'multi' | true ? true : false,
        false,
        false,
        false,
        false
    > | null = null;
    readonly #childIds: Map<string, HaywireId<any, any, any, any, any, any, any, any>>;

    public readonly id: string;
    public readonly construct: Constructor;
    public readonly annotations: Annotations<Named, List, Nullable, Undefinable, Supply, Defer>;

    private constructor(
        id: string,
        construct: Constructor,
        annotations: Annotations<
            Named,
            List,
            Nullable,
            Undefinable,
            Supply,
            Defer
        > = defaultAnnotations as typeof annotations,
        childIds = new Map<string, HaywireId<any, any, any, any, any, any, any, any>>()
    ) {
        this.id = id;
        this.construct = construct;
        this.annotations = annotations;
        this.#childIds = childIds;
        this.#childIds.set(HaywireId.#annotationKey(annotations), this);
    }

    public toString(): string {
        let text = this.id;
        const { annotations } = this;
        const annotationsText = [
            annotations.named === null ? null : (`named: ${String(annotations.named)}` as const),
            annotations.list !== false &&
                (annotations.list === 'multi' ? ('list(multi)' as const) : ('list' as const)),
            annotations.nullable && ('nullable' as const),
            annotations.undefinable && ('undefinable' as const),
            typeof annotations.supplier === 'object' &&
                (`supplier(${[
                    annotations.supplier.sync ? 'sync' : 'async',
                    annotations.supplier.propagateScope && 'propagating',
                ]
                    .filter(Boolean)
                    .join(', ')})` as const),
            annotations.deferred && ('deferred' as const),
        ].filter(Boolean);
        if (annotationsText.length > 0) {
            text += `(${annotationsText.join(', ')})`;
        }
        return text;
    }

    /**
     * Show the id by name when Node inspects it (`console.log()`, or an error's properties in a crash),
     * rather than every field. Uses the shared symbol, so works without importing `node:util`.
     *
     * @returns readable form of the id
     */
    public [Symbol.for('nodejs.util.inspect.custom')](): string {
        return `HaywireId<${this.toString()}>`;
    }

    /**
     * Get the most generic form of the identifier, which is just the unique identifier instance,
     * possibly with the class constructor attached.
     *
     * Any annotations like `nullable` or `supplier` are removed.
     * The `list` annotation is preserved but normalized ('multi' → `true`).
     *
     * @example
     * const id = identifier();
     * id.nullable().deferred().baseId() === id; // true
     * id.list('multi').baseId() === id.list(); // true
     *
     * @returns generic form of identifier
     */
    public baseId(): BaseHaywireId<this> {
        if (!this.#baseId) {
            this.#baseId = this.#extend({
                ...this.annotations,
                list: this.annotations.list !== false,
                nullable: false,
                undefinable: false,
                supplier: false,
                deferred: false,
            }) as HaywireId<
                T,
                Constructor,
                Named,
                List extends 'multi' | true ? true : false,
                false,
                false,
                false,
                false
            >;
        }
        return this.#baseId;
    }

    /**
     * Create a new identifier with the set name. Useful to discriminate between different
     * values that have the same underlying type.
     *
     * Does not mutate existing immutable id, but creates a new id that internally references the same base id.
     *
     * @example
     * const databaseUsernameId = identifier<string>().named('database-username');
     * const adminEmail = identifier<string>().named('admin-email');
     *
     * @param [name=null] - discriminator to identify id. Can be a string or a _unique_ symbol. Defaults to null (unsets value).
     * @returns new identifier with discriminitor set
     */
    public named(
        name?: null
    ): HaywireId<T, Constructor, null, List, Nullable, Undefinable, Supply, Defer>;
    public named<NewName extends string | symbol>(
        named: Invalid<LiteralStringType<NewName>> & NewName
    ): HaywireId<T, Constructor, NewName, List, Nullable, Undefinable, Supply, Defer>;
    public named(named: string | symbol | null = null): GenericHaywireId {
        if (this.annotations.named === named) {
            return this;
        }
        return this.#extend({
            ...this.annotations,
            named,
        });
    }

    /**
     * Create a new identifier with typed unioned with `null`.
     *
     * Does not mutate existing immutable id, but creates a new id that internally references the same base id.
     *
     * @param [isNullable=true] - whether to (un)set the nullable value. Defaults to true (sets value).
     * @returns new identifier with nullable set
     */
    public nullable(
        isNullable: false
    ): HaywireId<T, Constructor, Named, List, false, Undefinable, Supply, Defer>;
    public nullable(
        isNullable?: true
    ): HaywireId<T, Constructor, Named, List, true, Undefinable, Supply, Defer>;
    public nullable(isNullable = true): GenericHaywireId {
        if (this.annotations.nullable === isNullable) {
            return this;
        }
        return this.#extend({
            ...this.annotations,
            nullable: isNullable,
        });
    }

    /**
     * Create a new identifier with typed unioned with `undefined`.
     *
     * Does not mutate existing immutable id, but creates a new id that internally references the same base id.
     *
     * @param [isUndefinable=true] - whether to (un)set the undefinable value. Defaults to true (sets value).
     * @returns new identifier with undefinable set
     */
    public undefinable(
        isUndefinable: false
    ): HaywireId<T, Constructor, Named, List, Nullable, false, Supply, Defer>;
    public undefinable(
        isUndefinable?: true
    ): HaywireId<T, Constructor, Named, List, Nullable, true, Supply, Defer>;
    public undefinable(isUndefinable = true): GenericHaywireId {
        if (this.annotations.undefinable === isUndefinable) {
            return this;
        }
        return this.#extend({
            ...this.annotations,
            undefinable: isUndefinable,
        });
    }

    /**
     * Mark identifier as a supplier.
     * Should only be used when declaring a dependency for a provider (instead of an output or requested value from container).
     *
     * It will create a new identifier with the annotation set, rather than mutate the existing.
     *
     * @param [supplier=true] - if boolean, (un)sets the supplier.
     * As an object, also can indicate whether supplier should propagate ("continue")
     * the scope of the request that generated the supplier, rather than initializing a brand new request.
     * @returns a new identifier with annotation
     */
    public supplier(
        // eslint-disable-next-line unicorn/consistent-boolean-name -- One of the overloads of `supplier(supplier)`, which also takes `'async'` or an object
        supplier: false
    ): HaywireId<T, Constructor, Named, List, Nullable, Undefinable, false, Defer>;
    public supplier(
        supplier?:
            | true
            | {
                  sync: true;
                  propagateScope: boolean;
              }
    ): HaywireId<T, Constructor, Named, List, Nullable, Undefinable, true, Defer>;
    public supplier(
        supplier:
            | 'async'
            | {
                  sync: false;
                  propagateScope: boolean;
              }
    ): HaywireId<T, Constructor, Named, List, Nullable, Undefinable, 'async', Defer>;
    public supplier(
        supplier:
            | 'async'
            | boolean
            | {
                  sync: boolean;
                  propagateScope: boolean;
              } = true
    ): GenericHaywireId {
        let supplierContext: SupplierProp<'async' | boolean>;
        if (supplier === false) {
            supplierContext = false;
        } else if (typeof supplier === 'object') {
            supplierContext = supplier;
        } else {
            supplierContext = {
                sync: supplier === true,
                propagateScope: false,
            };
        }

        if (this.annotations.supplier === supplier) {
            return this;
        }
        return this.#extend({
            ...this.annotations,
            supplier:
                typeof supplierContext === 'object'
                    ? {
                          sync: supplierContext.sync,
                          propagateScope: supplierContext.propagateScope,
                      }
                    : supplierContext,
        });
    }

    /**
     * Mark identifier as deferred.
     * Should only be used when declaring a dependency for a provider (instead of an output or requested value from container).
     *
     * It will create a new identifier with the annotation set, rather than mutate the existing.
     *
     * @param [isDeferred=true] - (un)sets the deferred annotation
     * @returns new identifier with annotation
     */
    public deferred(
        isDeferred: false
    ): HaywireId<T, Constructor, Named, List, Nullable, Undefinable, Supply, false>;
    public deferred(
        isDeferred?: true
    ): HaywireId<T, Constructor, Named, List, Nullable, Undefinable, Supply, true>;
    public deferred(isDeferred = true): GenericHaywireId {
        if (this.annotations.deferred === isDeferred) {
            return this;
        }
        return this.#extend({
            ...this.annotations,
            deferred: isDeferred,
        });
    }

    /**
     * Mark identifier as a list.
     * When true, the resolved type will be an array. Multiple bindings for the same list id
     * will be collected into a single array.
     *
     * When 'multi', the binding provides multiple values at once (returns an array that gets
     * spread into the collected list). A nullable/undefinable 'multi' provider returning `null`/`undefined`
     * contributes a single `null`/`undefined` element.
     *
     * Elements come in the order their bindings were added (`mergeModule()` appends the other module's,
     * and a container factory's `bindInstance()` elements follow the module's). A 'multi' binding's elements keep the
     * order its provider returned them in.
     *
     * @param [list=true] - (un)sets the ability to depend on a list of values (from multiple providers),
     * 'multi' allows providers to return an array themselves.
     * @returns new identifier with annotation
     */
    public list(
        // eslint-disable-next-line unicorn/consistent-boolean-name -- One of the overloads of `list(list)`, which also takes `'multi'`
        list: false
    ): HaywireId<T, Constructor, Named, false, Nullable, Undefinable, Supply, Defer>;
    public list(
        // eslint-disable-next-line unicorn/consistent-boolean-name -- One of the overloads of `list(list)`, which also takes `'multi'`
        list?: true
    ): HaywireId<T, Constructor, Named, true, Nullable, Undefinable, Supply, Defer>;
    public list(
        list: 'multi'
    ): HaywireId<T, Constructor, Named, 'multi', Nullable, Undefinable, Supply, Defer>;
    public list(list: 'multi' | boolean = true): GenericHaywireId {
        if (this.annotations.list === list) {
            return this;
        }
        return this.#extend({
            ...this.annotations,
            list,
        });
    }

    public static readonly [unsafeIdSym]?: UnsafeIdentifierGenerator = <
        T2,
        Constructor2 extends GenericClass<T2> | null = null,
        Named2 extends Names = null,
    >(
        idOrNameOrClass?:
            | string
            | GenericClass<T2>
            | HaywireId<T2, Constructor2, Named2, false, false, false, false, false>
    ): HaywireId<T2, Constructor2, Named2, false, false, false, false, false> => {
        // Idempotency
        if (idOrNameOrClass instanceof HaywireId) {
            return idOrNameOrClass;
        }

        if (typeof idOrNameOrClass === 'string') {
            if (idOrNameOrClass) {
                return new HaywireId<T2, Constructor2, Named2, false, false, false, false, false>(
                    idOrNameOrClass,
                    null as Constructor2
                );
            }
        } else if (idOrNameOrClass) {
            const cachedId = classToIdCache.get(idOrNameOrClass);
            if (cachedId) {
                return cachedId;
            }
            const id = new HaywireId<T2, Constructor2, Named2, false, false, false, false, false>(
                idOrNameOrClass.name,
                idOrNameOrClass as Constructor2
            );
            classToIdCache.set(idOrNameOrClass, id);
            return id;
        }

        return new HaywireId<T2, Constructor2, Named2, false, false, false, false, false>(
            'haywire-id',
            null as Constructor2
        );
    };

    /**
     * Return a unique + "random" string assigned to the name attribute of the id.
     * Necessary to consistently calculate a value for symbols that cannot be trivially stringified.
     *
     * @example
     * Symbol('abc') !== Symbol('abc') // different symbols
     * Symbol('abc').toString() === Symbol('abc').toString() // same stringified values, so need unique values for each
     *
     * @param named - name attribute of id
     * @returns randomly assigned string to symbol. Will be cached, and consistently returned on future calls.
     */
    static #getSymRand(named: symbol): string {
        const symFor = Symbol.keyFor(named);
        if (typeof symFor === 'string') {
            // If value is not "unique" (e.g. Symbol.for('abc'), not allowed in WeakMap) then
            // use its value with characters that are not part of normal number encoding
            return `sym:${symFor}`;
        }
        const existing = this.#symToRand.get(named);
        if (existing !== undefined) {
            return existing;
        }
        // Increment a global val and transform to a string, and save for future uses
        ++this.#pseudoRandTracker;
        const val = this.#pseudoRandTracker.toString(MAX_NUMBER_RADIX);
        this.#symToRand.set(named, val);
        return val;
    }

    /**
     * The name's part of an annotation key. Each kind of name has its own form, so a string never shares a key with a
     * symbol (e.g. `'1'` with the first unique symbol, or `'sym:a'` with `Symbol.for('a')`) or with `null`: a string is
     * quoted, a symbol starts with `@`, and `null` is bare.
     *
     * @param named - name attribute of id
     * @returns key part for the name
     */
    static #nameKey(named: Names): string {
        if (named === null) {
            return 'null';
        }
        if (typeof named === 'symbol') {
            return `@${this.#getSymRand(named)}`;
        }
        return `"${named}"`;
    }

    /**
     * Generate a key that uniquely representing the unique combination of annotation settings.
     * Can be used to look up previously generated instances of ids to ensure proper re-use and references.
     *
     * Since all methods on the identifier return a new instance (identifiers themselves are immutable) we need to rely on a
     * cache to make sure that for any unique combination of base id + annotations, at most a single instance exists.
     *
     * @example
     * const id = identifier();
     * id.nullable().nullable(false) === id; // This is _necessary_ behavior
     *
     * @param annotations - annotations from the identifier
     * @returns string representing annotation settings
     */
    static #annotationKey({
        named,
        list,
        nullable,
        undefinable,
        supplier,
        deferred,
    }: Annotations<
        string | symbol | null,
        'multi' | boolean,
        boolean,
        boolean,
        'async' | boolean,
        boolean
    >): string {
        const name = this.#nameKey(named);
        const supply = supplier === false ? 'false' : `${supplier.propagateScope}:${supplier.sync}`;
        return `${name}|${list}|${nullable}|${undefinable}|${supply}|${deferred}`;
    }

    /**
     * Create a new identifier based on annotations, or use an existing if it was created before.
     * All ids forked from a base id are stored in a map, with a unique key per combination.
     *
     * @param annotations - annotations from the identifier
     * @returns new id with supplied annotation properties
     */
    #extend<
        Named2 extends Names,
        Nullable2 extends boolean,
        Undefinable2 extends boolean,
        Supply2 extends 'async' | boolean,
        Defer2 extends boolean,
        List2 extends 'multi' | boolean,
    >(
        annotations: Annotations<Named2, List2, Nullable2, Undefinable2, Supply2, Defer2>
    ): HaywireId<T, Constructor, Named2, List2, Nullable2, Undefinable2, Supply2, Defer2> {
        const existing = this.#childIds.get(HaywireId.#annotationKey(annotations));
        // eslint-disable-next-line @typescript-eslint/no-unsafe-return -- Children are stored untyped, under a key from their annotations, so it is this type
        return existing ?? new HaywireId(this.id, this.construct, annotations, this.#childIds);
    }
}

export const unsafeIdentifier = HaywireId[unsafeIdSym]!;
// eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- Its key is a module-private symbol: this hides the static from every other module
delete (HaywireId as Record<typeof unsafeIdSym, unknown>)[unsafeIdSym];

export type RawType<T extends GenericHaywireId> = T[typeof idType];

export type GenericHaywireId = HaywireId<
    unknown,
    GenericClass | null,
    string | symbol | null,
    'multi' | boolean,
    boolean,
    boolean,
    'async' | boolean,
    boolean
>;
export type GenericOutputHaywireId = HaywireId<
    unknown,
    GenericClass | null,
    string | symbol | null,
    boolean,
    boolean,
    boolean,
    false,
    false
>;
export type GenericBaseHaywireId = HaywireId<
    unknown,
    GenericClass | null,
    string | symbol | null,
    boolean,
    false,
    false,
    false,
    false
>;

type HaywireIdTypeNullable<Id extends GenericHaywireId> = Id['annotations']['nullable'] extends true
    ? Id[typeof idType] | null
    : Id[typeof idType];
type HaywireIdTypeUndefinable<Id extends GenericHaywireId> =
    Id['annotations']['undefinable'] extends true
        ? HaywireIdTypeNullable<Id> | undefined
        : HaywireIdTypeNullable<Id>;
type HaywireIdTypeList<Id extends GenericHaywireId> = Id['annotations']['list'] extends
    | 'multi'
    | true
    ? MultiList<HaywireIdTypeUndefinable<Id>>
    : HaywireIdTypeUndefinable<Id>;
type HaywireIdTypeSupplier<Id extends GenericHaywireId> = Id['annotations']['supplier'] extends {
    sync: infer U;
}
    ? U extends true
        ? Supplier<HaywireIdTypeList<Id>>
        : AsyncSupplier<HaywireIdTypeList<Id>>
    : HaywireIdTypeList<Id>;
export type HaywireIdType<Id extends GenericHaywireId> = Id['annotations']['deferred'] extends true
    ? Deferred<HaywireIdTypeSupplier<Id>>
    : HaywireIdTypeSupplier<Id>;

/**
 * What a binding's provider should return for a given id.
 * Differs from {@link HaywireIdType} for `list: true` ids:
 * - `list: false` → T (same as HaywireIdType)
 * - `list: true` → T (single element; container collects into T[])
 * - `list: 'multi'` → T[] (provider returns multiple elements at once).
 *   If nullable/undefinable, the provider may also return `null`/`undefined` directly,
 *   which is treated as a single `null`/`undefined` element. Return `[]` to contribute nothing.
 *
 * @template Id
 */
export type HaywireIdProviderType<Id extends GenericHaywireId> =
    Id['annotations']['list'] extends 'multi'
        ? Extract<HaywireIdTypeUndefinable<Id>, null | undefined> | HaywireIdTypeUndefinable<Id>[]
        : HaywireIdTypeUndefinable<Id>;

export type OutputHaywireId<Id extends GenericHaywireId> = HaywireId<
    Id[typeof idType],
    Id['construct'],
    Id['annotations']['named'],
    Id['annotations']['list'] extends 'multi' | true ? true : false,
    Id['annotations']['nullable'],
    Id['annotations']['undefinable'],
    false,
    false
>;

export type BaseHaywireId<Id extends GenericHaywireId> = HaywireId<
    Id[typeof idType],
    Id['construct'],
    Id['annotations']['named'],
    Id['annotations']['list'] extends 'multi' | true ? true : false,
    false,
    false,
    false,
    false
>;

export type HaywireIdConstructor<Id extends GenericHaywireId> = Id['construct'] extends GenericClass
    ? Id['construct'] extends AbstractPrivateClass
        ? null
        : Id['construct']
    : null;

/**
 * Given the output id of a declared binding, produce the set of all output ids.
 *
 * e.g. If the provided output is `A + nullable + deferred`,
 * then the output ids would be:
 * > `A + nullable`
 * > `A + nullable + undefinable`
 *
 * It would omit the deferred (and supplier) totally.
 * It would also not be able to produce _just_ `A` or `A + undefinable`
 *
 * @template OutputId output declared binding
 */
export type ExpandOutputId<OutputId extends GenericHaywireId> = HaywireId<
    OutputId[typeof idType],
    OutputId['construct'],
    OutputId['annotations']['named'],
    OutputId['annotations']['list'],
    true | OutputId['annotations']['nullable'],
    true | OutputId['annotations']['undefinable'],
    false,
    false
>;

/**
 * Expand an output id (no supplier or deferred) into all possible versions of output id
 * that can be requested and satisfied by the original.
 *
 * @param id - output id that is the _strictest_ of the result set
 * @returns set of output ids
 */
export const expandOutputId = <OutputId extends GenericHaywireId>(
    id: OutputId
): Set<ExpandOutputId<OutputId>> => {
    const expandedIds = new Set<ExpandOutputId<OutputId>>();
    const outputId = id.supplier(false).deferred(false);

    for (const isNullable of [false, true]) {
        for (const isUndefinable of [false, true]) {
            let expandedId = outputId;
            if (isNullable) {
                expandedId = expandedId.nullable();
            }
            if (isUndefinable) {
                expandedId = expandedId.undefinable();
            }
            expandedIds.add(expandedId);
        }
    }
    return expandedIds;
};

/**
 * Calculate the output ids that are satisfied by _every_ provided output id.
 * Used for lists, where each binding contributes elements, so a requested id is only valid
 * if all bindings satisfy it (e.g. a single nullable binding makes the whole list nullable).
 *
 * @param baseId - shared base id of all output ids
 * @param outputIds - output ids of each binding
 * @returns set of output ids that every output id can satisfy
 */
export const expandSharedOutputIds = (
    baseId: GenericBaseHaywireId,
    outputIds: Iterable<GenericHaywireId>
): Set<GenericOutputHaywireId> => {
    let sharedIds: Set<GenericOutputHaywireId> = expandOutputId(baseId);
    for (const outputId of outputIds) {
        sharedIds = sharedIds.intersection(expandOutputId(outputId));
    }
    return sharedIds;
};
