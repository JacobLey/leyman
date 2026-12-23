import type { XmlErrorLocation } from '#internal/lib/errors.js';
import type {
    Any,
    AnyAttribute,
    AtomicType,
    Attribute,
    BigIntegerKind,
    BinaryKind,
    ComplexOf,
    ComplexType,
    DateKind,
    ElementOf,
    FloatKind,
    IntKind,
    ListType,
    ModelGroup,
    Particle,
    SimpleType,
    Type,
    UnionType,
} from './ir.js';

/**
 * Flattens an intersection into one object type, so it reads (and compares) as one.
 *
 * @template T - intersection to flatten
 */
type Simplify<T> = { [K in keyof T]: T[K] } & {};

/**
 * An object without properties: the `attributes` of an element that declares none.
 */
// eslint-disable-next-line @typescript-eslint/no-generated-empty-object-type -- intentionally declares no keys
export type NoProperties = Record<never, never>;

/**
 * Text in an {@link XmlNode}: character data, CDATA sections and references, adjacent runs merged.
 */
export interface XmlText {
    kind: 'text';
    text: string;
}

/**
 * An attribute that a wildcard allowed, as written: no type, so its value is the normalized text. Namespace
 * declarations aren't attributes.
 */
export interface XmlAttribute {
    namespace: string | null;
    localName: string;
    value: string;
}

/**
 * An element that a wildcard allowed, as written, children included. Prefixes are cosmetic, so only the
 * namespace name is kept; comments and processing instructions are dropped, and all text is kept.
 */
export interface XmlNode {
    kind: 'element';
    namespace: string | null;
    localName: string;
    attributes: XmlAttribute[];
    children: (XmlNode | XmlText)[];
    /**
     * Namespaces in scope at this element, its own declarations included: prefix to namespace name, the
     * default namespace under `''` (absent when there is none), and always `xml`. For resolving QNames written
     * in text or attribute values, such as `xsi:type="p:t"`, which the prefixes alone can't. A plain object, so
     * the node stays JSON; frozen, as elements with the same namespaces in scope share one.
     */
    readonly inScopeNamespaces: Readonly<Record<string, string>>;
    /**
     * Where its start tag is in the document, and the path to it: for errors, such as those of `parseNode`.
     */
    readonly location: XmlErrorLocation;
}

/**
 * Value of a `QName`: the namespace name its prefix (or the default namespace) is bound to, and its local name.
 */
export interface QNameValue {
    namespace: string | null;
    localName: string;
}

/**
 * Value of a built-in type, without enumeration.
 *
 * @template T - the type
 */
type BaseValue<T extends AtomicType> = T['kind'] extends 'boolean'
    ? boolean
    : T['kind'] extends 'QName'
      ? QNameValue
      : T['kind'] extends FloatKind | IntKind
        ? number
        : T['kind'] extends BigIntegerKind
          ? T extends { readonly bigint: true }
              ? bigint
              : number
          : string;

/**
 * Enumeration value as it is parsed: bigint enumerations are written as strings.
 *
 * @template T - the type
 * @template E - enumeration value as written
 */
type EnumerationValue<T extends AtomicType, E> = T extends { readonly bigint: true }
    ? E extends `${infer N extends bigint}`
        ? N
        : never
    : E;

/**
 * Value of a built-in type: a literal union when enumerated, except dates, binary values and QNames, which
 * match their enumeration by value rather than as written.
 *
 * @template T - the type
 */
type AtomicValue<T extends AtomicType> = T['kind'] extends 'QName' | BinaryKind | DateKind
    ? BaseValue<T>
    : T extends {
            readonly facets: { readonly enumeration: readonly (infer E)[] };
        }
      ? EnumerationValue<T, E>
      : BaseValue<T>;

/**
 * Value of a simple type: `unknown` for the whole `SimpleType` union, whose recursion through union members
 * has no end.
 *
 * @template T - the type
 */
export type SimpleValue<T extends SimpleType> = SimpleType extends T
    ? unknown
    : T extends ListType
      ? SimpleValue<T['item']>[]
      : T extends UnionType
        ? SimpleValue<T['members'][number]>
        : T extends AtomicType
          ? AtomicValue<T>
          : never;

/**
 * Key of a declaration: its `key`, else its name.
 *
 * @template D - a declaration
 */
type DeclarationKey<D> = D extends { readonly key: infer K extends string }
    ? K
    : D extends { readonly name: infer N extends string }
      ? N
      : never;

/**
 * `true` for an attribute that is always present: with `use: 'required'`, a `default` or a `fixed`.
 *
 * @template A - an attribute declaration
 */
type IsRequiredAttribute<A> = A extends { readonly use: 'required' }
    ? true
    : A extends { readonly default: string }
      ? true
      : A extends { readonly fixed: string }
        ? true
        : false;

/**
 * The `attributes` object of a complex type: each declaration's key, optional unless always present, and
 * `#any` for attributes a wildcard allowed.
 *
 * @template A - attribute declarations and wildcards
 */
type AttributesValue<A extends readonly (AnyAttribute | Attribute)[]> = Simplify<
    {
        [D in Extract<A[number], Attribute> as IsRequiredAttribute<D> extends true
            ? DeclarationKey<D>
            : never]: SimpleValue<D['type']>;
    } & {
        [D in Extract<A[number], Attribute> as IsRequiredAttribute<D> extends true
            ? never
            : DeclarationKey<D>]?: SimpleValue<D['type']>;
    } & (Extract<A[number], AnyAttribute> extends never
            ? NoProperties
            : Partial<Record<'#any', XmlAttribute[]>>)
>;

/**
 * Whether a particle may occur more than once: `boolean` for a `maxOccurs` widened to `number`.
 *
 * @template P - a particle
 */
type IsMany<P> = P extends { readonly maxOccurs: infer M }
    ? M extends 0 | 1 | undefined
        ? false
        : number extends M
          ? boolean
          : true
    : false;

/**
 * How often a particle occurs at most, when it may (`true`) or may not occur more than once, or it isn't known
 * (`boolean`, for a `maxOccurs` typed `number`).
 *
 * @template Many - whether it may occur more than once
 */
type CountOf<Many extends boolean> = [Many] extends [false]
    ? 'once'
    : [Many] extends [true]
      ? 'many'
      : 'either';

/**
 * Whether a particle may be absent. A `minOccurs` widened to `number` counts as absent.
 *
 * @template P - a particle
 */
type IsOptional<P> = P extends { readonly minOccurs: infer M }
    ? M extends 0
        ? true
        : number extends M
          ? true
          : false
    : false;

/**
 * Particles that stand for one element: an element declaration or a lazy reference to one.
 */
type ElementParticle = Exclude<Particle, ModelGroup>;

/**
 * The declaration a lazy reference's getter returns.
 *
 * @template P - a particle
 */
type Referenced<P> = P extends { readonly kind: 'lazy'; readonly get: () => infer E } ? E : P;

/**
 * Brand of {@link ElementOf}.
 */
type ElementOfBrand = '~element';

/**
 * Key an element particle has in `children`.
 *
 * @template P - a particle
 */
type ParticleKey<P> = P extends Any
    ? '#any'
    : Referenced<P> extends infer E
      ? ElementOfBrand extends keyof E
          ? NonNullable<E[ElementOfBrand]> extends { readonly key: infer K }
              ? K
              : never
          : DeclarationKey<E>
      : never;

/**
 * Value of an element declaration: the one its {@link ElementOf} annotation gives, else inferred from it.
 *
 * @template E - an element declaration
 */
type DeclarationValue<E> = ElementOfBrand extends keyof E
    ? NonNullable<E[ElementOfBrand]> extends { readonly value: infer V }
        ? V
        : never
    : ElementValue<E>;

/**
 * Value an element particle has in `children`, once per occurrence.
 *
 * @template P - a particle
 */
type ParticleValue<P> = P extends Any
    ? XmlNode
    : Referenced<P> extends infer E
      ? DeclarationValue<E>
      : never;

/**
 * Element particles of a content model, whatever groups they are in, as a union.
 *
 * The types from here on read a group's particles as a union, or a mapped tuple, wherever they can, rather than
 * one by one: TypeScript copies the rest of the tuple at each step, so a content model of hundreds of elements
 * would pass its limits on nested and total instantiations.
 *
 * @template P - particles, as a union; a group whose particles aren't a tuple has none known
 */
type Leaves<P> = P extends ModelGroup
    ? number extends P['particles']['length']
        ? never
        : Leaves<P['particles'][number]>
    : P;

/**
 * Values of each key in a content model.
 *
 * @template G - the content model
 */
type Values<G extends ModelGroup> = {
    [P in Leaves<G> as ParticleKey<P>]: ParticleValue<P>;
};

/**
 * What one particle of a group counts for one key: which particle, the key and its count.
 */
type CountEntry = readonly [particle: unknown, key: PropertyKey, count: string];

/**
 * What one particle of a group counts for each of its keys, as a union.
 *
 * @template Index - which particle
 * @template P - the particle
 */
type CountEntriesOf<Index, P> = P extends Any
    ? readonly [Index, '#any', 'many']
    : P extends ElementParticle
      ? readonly [Index, ParticleKey<P>, CountOf<IsMany<P>>]
      : Counts<P> extends infer C extends Record<PropertyKey, string>
        ? { [K in keyof C]: readonly [Index, K, C[K]] }[keyof C]
        : never;

/**
 * What every particle of a group counts for each of its keys, as a union.
 *
 * @template Ps - particles
 */
type CountEntries<Ps extends readonly unknown[]> = {
    [Index in keyof Ps]: CountEntriesOf<Index, Ps[Index]>;
}[number];

/**
 * Whether a type is a union of more than one.
 *
 * @template T - the type
 * @template Whole - the same type
 */
type IsUnion<T, Whole = T> = T extends unknown ? ([Whole] extends [T] ? false : true) : never;

/**
 * Largest of some counts.
 *
 * @template C - the counts, as a union
 */
type Largest<C> = 'many' extends C ? 'many' : 'either' extends C ? 'either' : 'once';

/**
 * Maximum count of each key in a content model, which decides whether its value is an array
 * (see `counts` in `content.ts`, which computes the same at runtime): the largest of its particles' counts, or
 * more than once for a key of two particles that may both occur. Every key may occur more than once in a group
 * that repeats.
 *
 * @template G - a model group
 */
type Counts<G> = G extends ModelGroup
    ? MergeCounts<CountEntries<G['particles']>, G['kind'], IsMany<G>>
    : never;

/**
 * Counts of a group's keys, from what each of its particles counts for them.
 *
 * @template Entry - what the particles count, as a union
 * @template Kind - kind of the group
 * @template Many - whether the group may occur more than once
 */
type MergeCounts<
    Entry extends CountEntry,
    Kind extends ModelGroup['kind'],
    Many extends boolean,
> = {
    [E in Entry as E[1]]: [Many] extends [true]
        ? 'many'
        : [Kind, IsUnion<E[0]>] extends ['all' | 'sequence', true]
          ? 'many'
          : Largest<CountOf<Many> | E[2]>;
};

/**
 * One possible shape of `children`: the keys it always has, and those it may have. A key may be in both, and is
 * then always present.
 *
 * @template Always - keys always present, as a union
 * @template Sometimes - keys that may be missing, as a union
 */
type Shape<Always, Sometimes> = readonly [Always, Sometimes];

/**
 * Shape of particles that all occur, but for the groups among them.
 *
 * @template P - particles, as a union
 * @template Optional - whether a group around them may be absent
 */
type ElementShape<P, Optional extends boolean> = Shape<
    P extends ElementParticle
        ? (Optional extends true ? true : IsOptional<P>) extends true
            ? never
            : ParticleKey<P>
        : never,
    P extends ElementParticle ? ParticleKey<P> : never
>;

/**
 * Shapes a particle gives `children`, as a union. A choice has the shapes of each of its branches, unless
 * repeated (itself, or by a group around it), when each branch may occur and every key is optional.
 *
 * @template P - a particle
 * @template Optional - whether a group around it may be absent
 * @template Repeated - whether a group around it repeats
 */
type Shapes<P, Optional extends boolean, Repeated extends boolean> = P extends ElementParticle
    ? ElementShape<P, Optional>
    : P extends { readonly kind: 'choice'; readonly particles: infer Ps extends readonly unknown[] }
      ? (Repeated extends true ? true : IsMany<P>) extends true
          ? ProductShapes<Ps, true, true>
          : Shapes<Ps[number], Optional extends true ? true : IsOptional<P>, false>
      : P extends ModelGroup
        ? ProductShapes<
              P['particles'],
              Optional extends true ? true : IsOptional<P>,
              Repeated extends true ? true : IsMany<P>
          >
        : never;

/**
 * Shapes of particles that all occur: the keys of its elements, with each combination of the shapes of its groups.
 *
 * @template Ps - particles
 * @template Optional - whether a group around them may be absent
 * @template Repeated - whether a group around them repeats
 */
type ProductShapes<
    Ps extends readonly unknown[],
    Optional extends boolean,
    Repeated extends boolean,
> = CombineShapes<
    Ps,
    { [Index in keyof Ps]: Ps[Index] extends ModelGroup ? Index : null },
    Optional,
    Repeated,
    ElementShape<Ps[number], Optional>
>;

/**
 * Each combination of a shape with those of the groups among some particles, a key always present when it is in any.
 *
 * @template Ps - particles
 * @template Indexes - the index of each particle that is a group, and `null` for each other
 * @template Optional - whether a group around them may be absent
 * @template Repeated - whether a group around them repeats
 * @template Combined - the shape
 */
type CombineShapes<
    Ps extends readonly unknown[],
    Indexes extends readonly unknown[],
    Optional extends boolean,
    Repeated extends boolean,
    Combined extends Shape<unknown, unknown>,
> = Indexes extends readonly [infer Index, ...infer Rest]
    ? Index extends keyof Ps
        ? Shapes<Ps[Index], Optional, Repeated> extends infer S
            ? S extends Shape<infer Always, infer Sometimes>
                ? CombineShapes<
                      Ps,
                      Rest,
                      Optional,
                      Repeated,
                      Shape<Always | Combined[0], Combined[1] | Sometimes>
                  >
                : never
            : never
        : CombineShapes<Ps, Rest, Optional, Repeated, Combined>
    : Combined;

/**
 * The most shapes a content model may have before {@link ChildrenValue} gives up on telling them apart, as a tuple
 * of that length: 64, as `maxShapes` in `generate.ts`.
 */
type MostShapes = [
    ...EightShapes,
    ...EightShapes,
    ...EightShapes,
    ...EightShapes,
    ...EightShapes,
    ...EightShapes,
    ...EightShapes,
    ...EightShapes,
];
type EightShapes = [unknown, unknown, unknown, unknown, unknown, unknown, unknown, unknown];

/**
 * A count of shapes, as a tuple of that length, or `'over'` when it is more than {@link MostShapes}.
 *
 * @template Count - a tuple of as many items
 */
type Capped<Count extends readonly unknown[]> = Count extends readonly [
    ...MostShapes,
    unknown,
    ...unknown[],
]
    ? 'over'
    : Count;

/**
 * How many shapes a particle has (see {@link Shapes}), as {@link Capped} gives it: those of a choice's branches
 * added up, those of a sequence's or `all`'s particles multiplied, and one for what repeats, or has an array of
 * particles rather than a tuple.
 *
 * @template P - a particle
 */
type ShapeCount<P> = P extends ModelGroup
    ? (number extends P['particles']['length'] ? true : IsMany<P>) extends true
        ? [0]
        : ShapeCounts<P['particles']> extends infer Counted extends readonly unknown[]
          ? P['kind'] extends 'choice'
              ? AddCounts<Counted>
              : MultiplyCounts<Counted>
          : never
    : [0];

/**
 * How many shapes each particle of a group has.
 *
 * @template Ps - particles
 */
type ShapeCounts<Ps extends readonly unknown[]> = {
    [Index in keyof Ps]: ShapeCount<Ps[Index]>;
};

/**
 * Adds up counts of shapes.
 *
 * @template Counted - what {@link ShapeCounts} gives
 * @template Total - the sum so far
 */
type AddCounts<
    Counted extends readonly unknown[],
    Total extends readonly unknown[] = [],
> = Counted[number] extends readonly [0]
    ? Capped<[...Total, ...Counted]>
    : Counted extends readonly [infer First extends readonly unknown[], ...infer Rest]
      ? Capped<[...Total, ...First]> extends infer Sum extends readonly unknown[]
          ? AddCounts<Rest, Sum>
          : 'over'
      : 'over';

/**
 * Multiplies counts of shapes.
 *
 * @template Counted - what {@link ShapeCounts} gives
 * @template Total - the product so far
 */
type MultiplyCounts<
    Counted extends readonly unknown[],
    Total extends readonly unknown[] = [0],
> = Counted[number] extends readonly [0]
    ? Total
    : Counted extends readonly [infer First extends readonly unknown[], ...infer Rest]
      ? Times<Total, First> extends infer Product extends readonly unknown[]
          ? MultiplyCounts<Rest, Product>
          : 'over'
      : 'over';

/**
 * Multiplies two counts of shapes, by adding one up as many times as the other.
 *
 * @template Left - one count
 * @template Right - the other
 * @template Total - the sum so far
 */
type Times<
    Left extends readonly unknown[],
    Right extends readonly unknown[],
    Total extends readonly unknown[] = [],
> = Left extends readonly [unknown, ...infer Rest]
    ? Capped<[...Total, ...Right]> extends infer Sum extends readonly unknown[]
        ? Times<Rest, Right, Sum>
        : 'over'
    : Total;

/**
 * Value of a key: an array when it may occur more than once.
 *
 * @template V - value of one occurrence
 * @template C - count of the key
 */
type KeyValue<V, C> = C extends 'many' ? V[] : C extends 'either' ? V | V[] : V;

/**
 * Turns each shape into an object type; keys of other shapes are `?: never`, so a union of them discriminates.
 *
 * @template S - union of shapes, one per branch
 * @template V - values of each key
 * @template C - counts of each key
 */
type ShapesToObjects<S, V, C> =
    S extends Shape<infer Always, infer Sometimes>
        ? Simplify<
              Partial<Record<Exclude<keyof V, Always | Sometimes>, never>> & {
                  [K in Always & keyof V]: KeyValue<V[K], C[K & keyof C]>;
              } & {
                  [K in Exclude<Sometimes, Always> & keyof V]?: KeyValue<V[K], C[K & keyof C]>;
              }
          >
        : never;

/**
 * Whether a particle has a model group whose particles are an array rather than a tuple, so the type can't know
 * their count or order.
 *
 * @template P - a particle
 */
type IsWide<P> = P extends ModelGroup
    ? P['particles'] extends readonly [] | readonly [unknown, ...unknown[]]
        ? IsWide<P['particles'][number]>
        : true
    : false;

/**
 * Value of `children`: a record of unknown values when the particles aren't tuples (builders and `as const`
 * always make tuples). It is a union of one object per shape, up to {@link MostShapes} of them: they multiply with
 * each choice, so past that it is one object, in which every key a choice may leave out is optional, as if the
 * model repeated.
 *
 * @template G - the content model
 */
export type ChildrenValue<G extends ModelGroup> =
    true extends IsWide<G>
        ? Record<string, unknown>
        : ShapesToObjects<
              Shapes<G, false, ShapeCount<G> extends 'over' ? true : false>,
              Simplify<Values<G>>,
              Counts<G>
          >;

/**
 * An entry of ordered `children`, per key.
 *
 * @template V - values of each key
 */
type Entries<V> = { [K in keyof V]: { name: K; value: V[K] } }[keyof V];

/**
 * Value of ordered `children`: entries in document order, with text entries for mixed content.
 *
 * @template G - the content model
 * @template Mixed - whether it is mixed
 */
export type OrderedChildrenValue<G extends ModelGroup, Mixed extends boolean> = (
    | (Mixed extends true ? { name: '#text'; value: string } : never)
    | (true extends IsWide<G> ? { name: string; value: unknown } : Entries<Simplify<Values<G>>>)
)[];

/**
 * Value of `mixed` or `ordered` in a complex type, `false` when absent.
 *
 * @template T - the type
 * @template K - `mixed` or `ordered`
 */
type FlagOf<T, K extends 'mixed' | 'ordered'> =
    T extends Readonly<Record<K, infer V extends boolean>> ? V : false;

/**
 * Value of `children`, keyed or ordered.
 *
 * @template G - the content model
 * @template Mixed - whether it is mixed
 * @template Ordered - whether it is ordered
 */
type ContentValue<
    G extends ModelGroup,
    Mixed extends boolean,
    Ordered extends boolean,
> = Mixed extends true
    ? OrderedChildrenValue<G, true>
    : Ordered extends true
      ? OrderedChildrenValue<G, false>
      : ChildrenValue<G>;

/**
 * Value of a complex type known only as `ComplexType`: any attributes, and children (keyed or ordered), text,
 * or neither.
 */
interface AnyComplexValue {
    attributes: Record<string, unknown>;
    children?: Record<string, unknown> | { name: string; value: unknown }[];
    text?: unknown;
}

/**
 * Whether a complex type is the whole `ComplexType` (as an annotation such as `x.ComplexType[]` gives) rather
 * than one written with the builders: it has every property `ComplexType` may have, so its attributes,
 * content and name aren't known. A type written with the builders never has both `content` and `text`.
 *
 * @template T - the type
 */
type IsWideComplex<T> = keyof ComplexType extends keyof T ? true : false;

/**
 * Value of a complex type: the one its {@link ComplexOf} annotation gives, else inferred from it, and loose for the
 * whole `ComplexType`, whose attributes and content aren't known.
 *
 * @template T - the type
 */
export type ComplexValue<T extends ComplexType> = ComplexOfBrand extends keyof T
    ? NonNullable<T[ComplexOfBrand]> extends { readonly value: infer V }
        ? V
        : never
    : IsWideComplex<T> extends true
      ? AnyComplexValue
      : Simplify<
            {
                attributes: T extends {
                    readonly attributes: infer A extends readonly (AnyAttribute | Attribute)[];
                }
                    ? AttributesValue<A>
                    : NoProperties;
            } & (T extends { readonly content: infer G extends ModelGroup }
                ? { children: ContentValue<G, FlagOf<T, 'mixed'>, FlagOf<T, 'ordered'>> }
                : T extends { readonly text: infer S extends SimpleType }
                  ? { text: SimpleValue<S> }
                  : NoProperties)
        >;

/**
 * Brand of {@link ComplexOf}.
 */
type ComplexOfBrand = '~complex';

/**
 * Value of an element read as one of the complex types its `xsi:type` may select: the type's value (the one
 * its `x.ComplexOf` annotation gives, if any), with the type's key as `type`. The whole `ComplexType`, from a
 * getter typed `x.ComplexType[]` or `x.Type[]`, stands for any other type, so its `type` is a `string`. An
 * abstract type is never what an element is read as.
 *
 * @template T - the declared type and those of `types`, as a union
 */
export type TypedValue<T> = T extends ComplexType
    ? T extends { readonly abstract: true }
        ? never
        : ComplexOfBrand extends keyof T
          ? NonNullable<T[ComplexOfBrand]> extends { readonly key: infer K }
              ? ComplexValue<T> & { type: K }
              : never
          : IsWideComplex<T> extends true
            ? ComplexValue<T> & { type: string }
            : ComplexValue<T> & { type: DeclarationKey<T> }
    : never;

/**
 * The name of `xs:anyType`, which every type derives from.
 */
interface AnyTypeName {
    readonly name: 'anyType';
    readonly namespace: 'http://www.w3.org/2001/XMLSchema';
}

/**
 * What `parse` returns for an element: its simple value, or an object of attributes and content; `null`
 * too when nillable. With `types` on an element of a complex type, a union over its type and each of them,
 * told apart by `type`: the complex types its getter returns. A getter typed with a list of the whole
 * `x.ComplexType` or `x.Type` may return any type, so its value's `type` is a `string`; a tuple, as generated
 * files annotate, or the getter's inferred type keeps the union of literals. An element of a simple type or of
 * `xs:anyType` keeps its own type's value whatever `xsi:type` selects. An abstract element is never in a
 * document, and an element of an abstract type without `types` never valid, so they have no value.
 *
 * @template E - an element declaration
 */
export type ElementValue<E> = E extends { readonly abstract: true }
    ? never
    : E extends { readonly type: infer T }
      ?
            | (E extends { readonly nillable: infer N } ? (true extends N ? null : never) : never)
            | (T extends ComplexType
                  ? E extends { readonly types: () => infer A extends readonly Type[] }
                      ? T extends AnyTypeName
                          ? ComplexValue<T>
                          : TypedValue<Extract<A[number], ComplexType> | T>
                      : T extends { readonly abstract: true }
                        ? never
                        : ComplexValue<T>
                  : T extends SimpleType
                    ? SimpleValue<T>
                    : never)
      : never;

/**
 * The value `parse` returns for a declaration: of an element (the value its `x.ElementOf` annotation gives,
 * if any), a complex type or a simple type.
 *
 * @template T - a declaration or type
 */
export type Infer<T> = T extends { readonly kind: 'element' }
    ? DeclarationValue<T>
    : T extends ComplexType
      ? ComplexValue<T>
      : T extends SimpleType
        ? SimpleValue<T>
        : never;
