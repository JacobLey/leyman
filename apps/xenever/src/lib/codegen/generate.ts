import type {
    Any,
    AnyAttribute,
    AtomicKind,
    AtomicType,
    Attribute,
    BinaryKind,
    ComplexType,
    DateKind,
    Element,
    IdentityConstraint,
    ModelGroup,
    Particle,
    SimpleType,
    Type,
} from '#internal/lib/schema/ir.js';
import type { XsdNamedType, XsdSchemaSet } from '#internal/lib/xsd/build.js';
import { xsdNamespace } from '#internal/lib/schema/builtin-types.js';
import { allocate, camelCase, Names, pascalCase } from './names.js';

/**
 * What {@link generate} returns.
 */
export interface Generated {
    /**
     * The TypeScript source: a module importing `x` from `xenever`, unformatted.
     */
    readonly text: string;
}

/**
 * Builder of each built-in type in the `x` namespace.
 */
const builders: Readonly<Record<AtomicKind, string>> = {
    anyURI: 'anyUri',
    base64Binary: 'base64Binary',
    boolean: 'boolean',
    byte: 'byte',
    date: 'date',
    dateTime: 'dateTime',
    decimal: 'decimal',
    double: 'double',
    duration: 'duration',
    ENTITY: 'entity',
    float: 'float',
    gDay: 'gDay',
    gMonth: 'gMonth',
    gMonthDay: 'gMonthDay',
    gYear: 'gYear',
    gYearMonth: 'gYearMonth',
    hexBinary: 'hexBinary',
    ID: 'id',
    IDREF: 'idref',
    int: 'int',
    integer: 'integer',
    language: 'language',
    long: 'long',
    Name: 'name',
    NCName: 'ncName',
    negativeInteger: 'negativeInteger',
    NMTOKEN: 'nmtoken',
    nonNegativeInteger: 'nonNegativeInteger',
    nonPositiveInteger: 'nonPositiveInteger',
    normalizedString: 'normalizedString',
    positiveInteger: 'positiveInteger',
    QName: 'qname',
    short: 'short',
    string: 'string',
    time: 'time',
    token: 'token',
    unsignedByte: 'unsignedByte',
    unsignedInt: 'unsignedInt',
    unsignedLong: 'unsignedLong',
    unsignedShort: 'unsignedShort',
};

/**
 * TypeScript type of each built-in type's value, without enumeration (as `BaseValue` in `infer.ts`).
 */
const baseValues: Readonly<Record<AtomicKind, string>> = {
    ...(Object.fromEntries(Object.keys(builders).map(kind => [kind, 'string'])) as Record<
        AtomicKind,
        string
    >),
    boolean: 'boolean',
    byte: 'number',
    double: 'number',
    float: 'number',
    int: 'number',
    integer: 'number',
    long: 'number',
    negativeInteger: 'number',
    nonNegativeInteger: 'number',
    nonPositiveInteger: 'number',
    positiveInteger: 'number',
    QName: 'x.QNameValue',
    short: 'number',
    unsignedByte: 'number',
    unsignedInt: 'number',
    unsignedLong: 'number',
    unsignedShort: 'number',
};

/**
 * Most times a key occurs in keyed children: once, or more than once (an array).
 */
type Count = 1 | 2;

/**
 * Keys present in one possible shape of keyed children, each `true` when always present.
 */
type Shape = ReadonlyMap<string, boolean>;

/**
 * A particle that stands for one element: an element declaration, a lazy reference or a wildcard.
 */
type ElementParticle = Exclude<Particle, ModelGroup>;

/**
 * A function in the IR: the `types` of an element, or the `declarations`, `types` or `anyType` of a wildcard.
 */
type Getter = () => unknown;

/**
 * What a wildcard's getter returns, which names its const when it is shared.
 */
type GetterName = 'anyType' | 'attributeDeclarations' | 'elementDeclarations' | 'namedTypes';

/**
 * What a wildcard's getter returns.
 *
 * @param wildcard - an `xs:any` or `xs:anyAttribute` in the IR
 * @param key - the property holding the getter
 * @returns the name of what it returns
 */
const getterName = (wildcard: Any | AnyAttribute, key: string): GetterName => {
    if (key === 'declarations') {
        return wildcard.kind === 'any' ? 'elementDeclarations' : 'attributeDeclarations';
    }
    return key === 'types' ? 'namedTypes' : 'anyType';
};

/**
 * Identifiers of a JavaScript property name that needs no quotes.
 */
const plainProperty = /^[\p{ID_Start}$_][\p{ID_Continue}$]*$/v;

/**
 * A property name as written in source.
 *
 * @param key - name of the property, as in the value
 * @returns it bare when it is an identifier, quoted otherwise, and computed when it is `__proto__`, which would
 * otherwise set the object's prototype
 */
const property = (key: string): string => {
    if (key === '__proto__') {
        return '["__proto__"]';
    }
    return plainProperty.test(key) ? key : JSON.stringify(key);
};

/**
 * A number as a JavaScript expression: `NaN`, the infinities and `-0` have no plain literal.
 *
 * @param value - a facet value
 * @returns the expression
 */
const numberLiteral = (value: number): string => {
    if (Number.isNaN(value)) {
        return 'Number.NaN';
    }
    if (!Number.isFinite(value)) {
        return value > 0 ? 'Number.POSITIVE_INFINITY' : 'Number.NEGATIVE_INFINITY';
    }
    return Object.is(value, -0) ? '-0' : String(value);
};

/**
 * A value of the IR (a facet, an option) as a JavaScript expression.
 *
 * @param value - plain data: a string, number, boolean, array or object
 * @returns the expression
 */
const literal = (value: unknown): string => {
    if (typeof value === 'number') {
        return numberLiteral(value);
    }
    if (Array.isArray(value)) {
        return `[${value.map(item => literal(item)).join(', ')}]`;
    }
    if (typeof value === 'object' && value !== null) {
        const entries = Object.entries(value).map(
            ([key, item]) => `${property(key)}: ${literal(item)}`
        );
        return `{ ${entries.join(', ')} }`;
    }
    return JSON.stringify(value);
};

/**
 * The options object a builder takes after its other arguments: the properties of an IR value they don't
 * cover, in the order the IR has them.
 *
 * @param record - an IR value
 * @param omit - properties the builder takes as arguments
 * @returns `{ ... }`, or `null` when no properties are left
 */
const optionsOf = (record: object, omit: readonly string[]): string | null => {
    const rest = Object.entries(record).filter(([key]) => !omit.includes(key));
    return rest.length === 0 ? null : literal(Object.fromEntries(rest));
};

/**
 * A builder call.
 *
 * @param builder - which of the `x` builders
 * @param args - its arguments, `null` for an options object left out
 * @returns `x.builder(...)`
 */
const call = (builder: string, args: readonly (string | null)[]): string =>
    `x.${builder}(${args.filter(arg => arg !== null).join(', ')})`;

/**
 * Code building an identity constraint.
 *
 * @param constraint - an identity constraint of an element declaration
 * @returns `x.key(...)`, `x.unique(...)` or `x.keyref(...)`
 */
const identityCode = (constraint: IdentityConstraint): string =>
    call(constraint.kind, [
        JSON.stringify(constraint.name),
        constraint.kind === 'keyref' ? literal(constraint.refer) : null,
        JSON.stringify(constraint.selector),
        literal(constraint.fields),
        optionsOf(constraint, ['kind', 'name', 'refer', 'selector', 'fields']),
    ]);

/**
 * Whether an element is read as the type its `xsi:type` selects, so its value has a `type` when it has
 * `types`: its type is complex, and not `xs:anyType`, which every type derives from.
 *
 * @param element - an element declaration
 * @returns whether it is
 */
const isReadAsTypes = (element: Element): boolean =>
    element.type.kind === 'complex' &&
    !(element.type.name === 'anyType' && element.type.namespace === xsdNamespace);

/**
 * The options object of an element builder, in the order the IR has them, its identity constraints built by
 * their builders.
 *
 * @param element - an element declaration
 * @param typesCode - prints its `types` getter, or names its const
 * @returns `{ ... }`, or `null` when it has no options
 */
const elementOptions = (
    element: Element,
    typesCode: (getter: NonNullable<Element['types']>) => string
): string | null => {
    const entries = Object.entries(element)
        .filter(([key]) => !['kind', 'name', 'type'].includes(key))
        .map(([key, value]) => {
            if (key === 'identity') {
                const constraints = (value as readonly IdentityConstraint[]).map(constraint =>
                    identityCode(constraint)
                );
                return `identity: [${constraints.join(', ')}]`;
            }
            return key === 'types'
                ? `types: ${typesCode(value as NonNullable<Element['types']>)}`
                : `${property(key)}: ${literal(value)}`;
        });
    return entries.length === 0 ? null : `{ ${entries.join(', ')} }`;
};

/**
 * A union of TypeScript types, each once.
 *
 * @param types - the members
 * @returns the union, `never` when empty
 */
const unionOf = (types: readonly string[]): string => {
    const distinct = [...new Set(types)];
    return distinct.length === 0 ? 'never' : distinct.join(' | ');
};

/**
 * An array of a TypeScript type, wrapped in parentheses when it is a union or intersection.
 *
 * @param type - type of the items
 * @returns the array type
 */
const arrayOf = (type: string): string =>
    type.includes('|') || type.includes('&') ? `(${type})[]` : `${type}[]`;

/**
 * An object type.
 *
 * @param members - its members, as `key: type` or `key?: type`
 * @returns the type, `x.NoProperties` when it has none
 */
const objectOf = (members: readonly string[]): string =>
    members.length === 0 ? 'x.NoProperties' : `{ ${members.join('; ')} }`;

/**
 * Whether a particle may occur more than once (`IsMany` in `infer.ts`).
 *
 * @param particle - an element, wildcard or model group
 * @returns whether its `maxOccurs` is above 1
 */
const isMany = (particle: Particle): boolean =>
    particle.maxOccurs !== undefined && particle.maxOccurs !== 0 && particle.maxOccurs !== 1;

/**
 * Whether a particle may be absent (`IsOptional` in `infer.ts`).
 *
 * @param particle - an element, wildcard or model group
 * @returns whether its `minOccurs` is 0
 */
const isOptional = (particle: Particle): boolean => particle.minOccurs === 0;

/**
 * Whether a particle is a model group.
 *
 * @param particle - an element, wildcard or model group
 * @returns whether it is a sequence, choice or all group
 */
const isGroup = (particle: Particle): particle is ModelGroup =>
    particle.kind === 'sequence' || particle.kind === 'choice' || particle.kind === 'all';

/**
 * Each combination of two lists of shapes, merged: a key is always present when it is in either.
 *
 * @param left - shapes of one particle
 * @param right - shapes of another
 * @returns the combined shapes
 */
const product = (left: readonly Shape[], right: readonly Shape[]): Shape[] =>
    left.flatMap(a =>
        right.map(b => {
            const merged = new Map(a);
            for (const [key, isRequired] of b) {
                merged.set(key, isRequired || merged.get(key) === true);
            }
            return merged;
        })
    );

/**
 * Key of a particle that stands for one element (`ParticleKey` in `infer.ts`).
 *
 * @param particle - an element, lazy reference or wildcard
 * @returns its key in children
 */
const particleKey = (particle: ElementParticle): string => {
    if (particle.kind === 'any') {
        return '#any';
    }
    const element = particle.kind === 'lazy' ? particle.get() : particle;
    return element.key ?? element.name;
};

/**
 * Most times each key occurs in a content model (`Counts` in `infer.ts`, `counts` in `content.ts`): in a choice
 * the larger count of its branches, elsewhere more than once for a key in two particles, and always more than
 * once in a group that repeats.
 *
 * @param particle - an element, wildcard or model group
 * @returns the count of each key
 */
const countsOf = (particle: Particle): Map<string, Count> => {
    if (!isGroup(particle)) {
        return new Map([
            [particleKey(particle), particle.kind === 'any' || isMany(particle) ? 2 : 1],
        ]);
    }
    const counts = new Map<string, Count>();
    for (const child of particle.particles) {
        for (const [key, count] of countsOf(child)) {
            const current = counts.get(key);
            let merged: Count = 2;
            if (current === undefined) {
                merged = count;
            } else if (particle.kind === 'choice') {
                merged = Math.max(current, count) as Count;
            }
            counts.set(key, merged);
        }
    }
    if (isMany(particle)) {
        for (const key of counts.keys()) {
            counts.set(key, 2);
        }
    }
    return counts;
};

/**
 * The most shapes a content model may have before its keys are no longer told apart by shape (`MostShapes` in
 * `infer.ts`).
 */
const maxShapes = 64;

/**
 * How many shapes {@link shapesOf} gives a particle (`ShapeCount` in `infer.ts`): those of a choice's branches
 * added up, those of a sequence's or `all`'s particles multiplied, and one for what repeats.
 *
 * @param particle - an element, wildcard or model group
 * @returns the length of what `shapesOf` returns, unless a group around the particle repeats
 */
const shapeCountOf = (particle: Particle): number => {
    if (!isGroup(particle) || isMany(particle)) {
        return 1;
    }
    const counts = particle.particles.map(child => shapeCountOf(child));
    return particle.kind === 'choice'
        ? counts.reduce((total, count) => total + count, 0)
        : counts.reduce((total, count) => total * count, 1);
};

/**
 * Possible shapes of keyed children (`Shapes` in `infer.ts`): a choice is one shape per branch, unless it
 * repeats (itself or through a group around it), when every key is optional.
 *
 * @param particle - an element, wildcard or model group
 * @param isInOptional - whether a group around it may be absent
 * @param isInRepeated - whether a group around it repeats
 * @returns one map of keys per possible shape
 */
const shapesOf = (particle: Particle, isInOptional: boolean, isInRepeated: boolean): Shape[] => {
    if (!isGroup(particle)) {
        return [new Map([[particleKey(particle), !isInOptional && !isOptional(particle)]])];
    }
    const isAbsentable = isInOptional || isOptional(particle);
    const isRepeated = isInRepeated || isMany(particle);
    if (!isRepeated && particle.kind === 'choice') {
        return particle.particles.flatMap(child => shapesOf(child, isAbsentable, false));
    }
    const isAllOptional = particle.kind === 'choice' || isAbsentable;
    let shapes: Shape[] = [new Map()];
    for (const child of particle.particles) {
        shapes = product(shapes, shapesOf(child, isAllOptional, isRepeated));
    }
    return shapes;
};

/**
 * Name of a component in Clark notation, as the `ordered` option takes it.
 *
 * @param namespace - its namespace, if any
 * @param name - its local name
 * @returns `{namespace}name`, or `name`
 */
const clark = (namespace: string | undefined, name: string): string =>
    namespace === undefined ? name : `{${namespace}}${name}`;

/**
 * A doc comment. Names in it come from the XSD, and a namespace may be any text, so what would end the comment,
 * and leave the rest of the name as code, is escaped. Everything else from the XSD is printed as a string
 * literal by `JSON.stringify`, or as an identifier by `pascalCase` and `camelCase`, which keep only the
 * characters of one.
 *
 * @param text - what it says, on one line
 * @returns the text in a JSDoc block
 */
const docComment = (text: string): string => {
    const line = text.replaceAll('*/', String.raw`*\/`).replaceAll(/\s+/gv, ' ');
    return `/**\n * ${line}\n */`;
};

/**
 * Literal type of an enumeration value.
 *
 * @param value - the value, as the IR writes it
 * @param isBigint - whether the type's values are `bigint`, whose enumeration values the IR writes as strings
 * @returns the literal type
 */
const enumerationLiteral = (value: number | string, isBigint: boolean): string => {
    if (isBigint) {
        return `${value}n`;
    }
    return typeof value === 'number' ? String(value) : JSON.stringify(value);
};

/**
 * Date, time, duration, binary and `QName` types, which match their enumeration by value rather than as
 * written, so it doesn't narrow their type.
 */
const valueMatchedKinds: ReadonlySet<string> = new Set<'QName' | BinaryKind | DateKind>([
    'base64Binary',
    'hexBinary',
    'QName',
    'date',
    'dateTime',
    'duration',
    'gDay',
    'gMonth',
    'gMonthDay',
    'gYear',
    'gYearMonth',
    'time',
]);

/**
 * TypeScript type of a built-in type's value: a literal union when enumerated, except dates, binary values and
 * QNames (`AtomicValue` in `infer.ts`). An enumerated `INF`, `-INF` or `NaN` has no literal type, so makes it
 * `number`.
 *
 * @param type - a built-in type with its facets
 * @returns the TypeScript type
 */
const atomicValue = (type: AtomicType): string => {
    const isBigint = 'bigint' in type && type.bigint;
    const enumeration = (
        type.facets as { readonly enumeration?: readonly (number | string)[] } | undefined
    )?.enumeration;
    if (enumeration === undefined || valueMatchedKinds.has(type.kind)) {
        return isBigint ? 'bigint' : baseValues[type.kind];
    }
    if (enumeration.some(value => typeof value === 'number' && !Number.isFinite(value))) {
        return 'number';
    }
    return unionOf(enumeration.map(value => enumerationLiteral(value, isBigint)));
};

/**
 * The options object of a wildcard builder, in the order the IR has them. The loader always writes
 * `processContents`, so there is one.
 *
 * @param wildcard - an `xs:any` or `xs:anyAttribute` in the IR
 * @param getterCode - prints its `declarations`, `types` or `anyType` getter, or names its const
 * @returns the object literal, `{ ... }`
 */
const wildcardOptions = (
    wildcard: Any | AnyAttribute,
    getterCode: (name: GetterName, getter: Getter) => string
): string => {
    const fields = Object.entries(wildcard)
        .filter(([key]) => key !== 'kind')
        .map(
            ([key, value]) =>
                `${property(key)}: ${typeof value === 'function' ? getterCode(getterName(wildcard, key), value as Getter) : literal(value)}`
        );
    return `{ ${fields.join(', ')} }`;
};

/**
 * Code building a built-in type.
 *
 * @param type - a built-in type with its facets
 * @returns the builder call
 */
const atomicCode = (type: AtomicType): string => {
    const isBigint = 'bigint' in type && type.bigint;
    if (type.facets === undefined) {
        return call(builders[type.kind], [isBigint ? '{ bigint: true }' : null]);
    }
    if (Object.keys(type.facets).length > 0) {
        return call(builders[type.kind], [
            literal(isBigint ? { bigint: true, ...type.facets } : type.facets),
        ]);
    }
    // Empty facets: an anonymous restriction, which has no name, unlike the built-in type (see
    // `SimpleTypeName`). The big integer builders take `bigint` among the facets, and read options of only
    // `bigint` as no facets, so a `bigint` one has its empty facets added.
    return isBigint
        ? `{ ...${call(builders[type.kind], ['{ bigint: true }'])}, facets: {} }`
        : call(builders[type.kind], ['{}']);
};

/**
 * Whether a type is anonymous: neither named nor a built-in type, which is named by its kind when it has no
 * facets (see `SimpleTypeName`).
 *
 * @param type - a simple or complex type
 * @returns whether it is
 */
const isAnonymous = (type: Type): boolean =>
    type.name === undefined &&
    (type.kind === 'complex' ||
        type.kind === 'list' ||
        type.kind === 'union' ||
        type.facets !== undefined);

/**
 * Whether an element may be read as a type.
 *
 * @param type - a simple or complex type
 * @returns whether it isn't an abstract complex type
 */
const isConcrete = (type: Type): boolean => type.kind !== 'complex' || type.abstract !== true;

/**
 * Simple types a type is made of: the item of a list, the members of a union, or the text of a complex type.
 *
 * @param type - a simple or complex type
 * @returns the types
 */
const simplePartsOf = (type: Type): readonly SimpleType[] => {
    if (type.kind === 'list') {
        return [type.item];
    }
    if (type.kind === 'union') {
        return type.members;
    }
    return type.kind === 'complex' && type.text ? [type.text] : [];
};

/**
 * Types a type's const uses directly: the types of its attributes, text, list items, union members and
 * elements, but not those behind lazy references.
 *
 * @param type - a simple or complex type
 * @returns the types it uses
 */
const usedTypes = (type: Type): readonly Type[] => {
    if (type.kind !== 'complex') {
        return simplePartsOf(type);
    }
    const particleTypes = (particle: Particle): Type[] => {
        if (isGroup(particle)) {
            return particle.particles.flatMap(child => particleTypes(child));
        }
        return particle.kind === 'element' ? [particle.type] : [];
    };
    return [
        ...(type.attributes ?? []).flatMap(attribute =>
            attribute.kind === 'attribute' ? [attribute.type] : []
        ),
        ...simplePartsOf(type),
        ...(type.content ? particleTypes(type.content) : []),
    ];
};

/**
 * A name in the XSD: of the declaration or type something anonymous is found in.
 */
type Owner = Pick<XsdNamedType, 'name' | 'namespace'>;

/**
 * What a schema set uses in more than one place without a name of its own, which is printed once, as a const.
 */
interface Shared {
    /**
     * Anonymous types, each with the first element, attribute or named type found to use it.
     */
    readonly types: ReadonlyMap<Type, Owner>;
    /**
     * `types` getters of elements, each with an element that has it.
     */
    readonly derived: ReadonlyMap<Getter, Element>;
    /**
     * `declarations` and `types` getters of wildcards, each with the name to give it.
     */
    readonly wildcards: ReadonlyMap<Getter, GetterName>;
}

/**
 * Finds what a schema set uses in more than one place: the anonymous type of a global element others refer to, or
 * of an element in a named group or a base type, and the lists of types and declarations that every element of
 * one type, or every wildcard, has. Printed in each place, one inside another, they would multiply.
 */
class SharingFinder {
    readonly #types = new Map<Type, { readonly owner: Owner; count: number }>();
    readonly #getters = new Map<Getter, { readonly owner: Element | GetterName; count: number }>();
    readonly #rest: (() => void)[] = [];
    readonly #set: XsdSchemaSet;
    readonly #globals: ReadonlySet<Element>;

    /**
     * @param set - global elements and named types
     */
    public constructor(set: XsdSchemaSet) {
        this.#set = set;
        this.#globals = new Set(set.elements);
    }

    /**
     * Finds what the schema set shares.
     *
     * @returns what is used in more than one place, in the order found
     */
    public find(): Shared {
        // Global elements first, so the anonymous type of one is named after it.
        for (const element of this.#set.elements) {
            this.#element(element);
        }
        for (const named of this.#set.types) {
            this.#type(named.type, named);
        }
        // Types are left for later, as they nest as deep as a schema likes; the loop reaches those they add.
        for (const visit of this.#rest) {
            visit();
        }
        const getters = [...this.#getters].filter(([, { count }]) => count > 1);
        return {
            types: new Map(
                [...this.#types]
                    .filter(([type, { count }]) => count > 1 && isAnonymous(type))
                    .map(([type, { owner }]) => [type, owner])
            ),
            derived: new Map(
                getters.flatMap(([getter, { owner }]) =>
                    typeof owner === 'string' ? [] : [[getter, owner]]
                )
            ),
            wildcards: new Map(
                getters.flatMap(([getter, { owner }]) =>
                    typeof owner === 'string' ? [[getter, owner]] : []
                )
            ),
        };
    }

    /**
     * Counts a use of a type, and the first time, what it uses.
     *
     * @param type - a simple or complex type
     * @param owner - what uses it
     */
    #type(type: Type, owner: Owner): void {
        const found = this.#types.get(type);
        if (found) {
            found.count++;
            return;
        }
        this.#types.set(type, { owner, count: 1 });
        this.#rest.push(() => {
            this.#inside(type, type.name === undefined ? owner : (type as Owner));
        });
    }

    /**
     * Counts what a type uses.
     *
     * @param type - a simple or complex type
     * @param owner - its own name, else what uses it
     */
    #inside(type: Type, owner: Owner): void {
        for (const used of simplePartsOf(type)) {
            this.#type(used, owner);
        }
        if (type.kind !== 'complex') {
            return;
        }
        const { attributes = [], content } = type;
        for (const attribute of attributes) {
            this.#attribute(attribute);
        }
        if (content) {
            this.#particle(content);
        }
    }

    /**
     * Counts a use of a getter.
     *
     * @param getter - the getter, if there is one
     * @param owner - the element it is of, or for a wildcard's, the name to give it
     * @returns whether it is the first
     */
    #getter(getter: Getter | undefined, owner: Element | GetterName): boolean {
        if (!getter) {
            return false;
        }
        const found = this.#getters.get(getter);
        if (found) {
            found.count++;
            return false;
        }
        this.#getters.set(getter, { owner, count: 1 });
        return true;
    }

    /**
     * Counts what an attribute declaration or wildcard uses.
     *
     * @param attribute - an attribute declaration or wildcard
     */
    #attribute(attribute: AnyAttribute | Attribute): void {
        if (attribute.kind === 'attribute') {
            this.#type(attribute.type, attribute);
        } else if (this.#getter(attribute.declarations, 'attributeDeclarations')) {
            const declarations = attribute.declarations!();
            for (const declaration of declarations) {
                this.#attribute(declaration);
            }
        }
    }

    /**
     * Counts what an element declaration uses. What its `types` lists are named types, so always consts.
     *
     * @param element - an element declaration
     */
    #element(element: Element): void {
        this.#type(element.type, element);
        this.#getter(element.types, element);
    }

    /**
     * Counts what a particle uses. A wildcard's declarations are global elements, so always consts.
     *
     * @param particle - an element, lazy reference, wildcard or model group
     */
    #particle(particle: Particle): void {
        if (isGroup(particle)) {
            for (const child of particle.particles) {
                this.#particle(child);
            }
        } else if (particle.kind === 'any') {
            this.#getter(particle.declarations, 'elementDeclarations');
            this.#getter(particle.types, 'namedTypes');
            const anyType = particle.anyType?.();
            if (anyType) {
                this.#type(anyType, anyType as Owner);
            }
        } else if (particle.kind === 'element') {
            this.#element(particle);
        } else if (!this.#globals.has(particle.get())) {
            // A lazy reference to a global element is to its const.
            this.#element(particle.get());
        }
    }
}

/**
 * Finds what a schema set uses in more than one place (see {@link SharingFinder}).
 *
 * @param set - global elements and named types
 * @returns what to print once, as a const
 */
const findShared = (set: XsdSchemaSet): Shared => {
    const finder = new SharingFinder(set);
    return finder.find();
};

/**
 * Prints a schema set as TypeScript: types and consts in topological order, then elements in document order.
 */
class Printer {
    readonly #set: XsdSchemaSet;
    readonly #shared: Shared;
    /**
     * Identifier of each named type, and each shared anonymous one, for both its TypeScript type and its const.
     */
    readonly #typeNames = new Map<Type, string>();
    /**
     * Identifiers of each global element: its const, and the TypeScript type of its value.
     */
    readonly #elementNames = new Map<Element, { readonly value: string; readonly type: string }>();
    /**
     * Identifier of the const of each shared getter.
     */
    readonly #getterNames = new Map<Getter, string>();
    /**
     * Identifier of the TypeScript type of the value of elements that share a `types` getter, where they are read
     * as the type selected.
     */
    readonly #derivedNames = new Map<Getter, string>();
    /**
     * Identifiers taken by values (consts) and by TypeScript types, for `xs:anyType`'s, allocated once used.
     */
    readonly #valueIdentifiers = new Names('value');
    readonly #typeIdentifiers = new Names('type');
    /**
     * `xs:anyType`, once a type or wildcard uses it: it is printed as a const before every other type, as types
     * and elements may use it, and its own wildcard names it.
     */
    #anyType: ComplexType | null = null;

    /**
     * @param set - global elements and named types to print
     */
    public constructor(set: XsdSchemaSet) {
        this.#set = set;
        this.#shared = findShared(set);
        const values = this.#valueIdentifiers;
        const types = this.#typeIdentifiers;
        for (const { name, type } of set.types) {
            this.#typeNames.set(type, allocate(pascalCase(name), [values, types]));
        }
        for (const element of set.elements) {
            this.#elementNames.set(element, {
                value: allocate(camelCase(element.name), [values]),
                type: allocate(pascalCase(element.name), [types]),
            });
        }
        // What the XSD doesn't name comes last, so takes no name from what it does.
        for (const [type, { name }] of this.#shared.types) {
            this.#typeNames.set(type, allocate(`${pascalCase(name)}Type`, [values, types]));
        }
        for (const [getter, element] of this.#shared.derived) {
            const name = pascalCase(element.type.name ?? element.type.kind);
            this.#getterNames.set(getter, allocate(`derivedFrom${name}`, [values]));
            if (isReadAsTypes(element)) {
                this.#derivedNames.set(getter, allocate(`Any${name}`, [types]));
            }
        }
        for (const [getter, name] of this.#shared.wildcards) {
            this.#getterNames.set(getter, allocate(name, [values]));
        }
    }

    /**
     * Prints the module.
     *
     * @returns its source
     */
    public print(): string {
        const declarations: string[] = [];
        for (const type of this.#ordered()) {
            const identifier = this.#typeNames.get(type)!;
            const owner = this.#shared.types.get(type);
            const { name, namespace } = owner ?? (type as Owner);
            const declaration =
                type.kind === 'complex'
                    ? `export interface ${identifier} ${this.#complexValue(type)}`
                    : `export type ${identifier} = ${this.#simpleValue(type)};`;
            declarations.push(
                [
                    docComment(
                        owner
                            ? `An anonymous type in \`${clark(namespace, name)}\`, used in more than one place.`
                            : `The type \`${clark(namespace, name)}\`.`
                    ),
                    declaration,
                    `export const ${identifier}${this.#annotation(type)} = ${this.#typeCode(type, false)};`,
                ].join('\n')
            );
        }
        for (const element of this.#set.elements) {
            const { value, type } = this.#elementNames.get(element)!;
            const annotation = `x.ElementSchema<${JSON.stringify(element.name)}, ${type}>`;
            declarations.push(
                [
                    docComment(`The element \`${clark(element.namespace, element.name)}\`.`),
                    `export type ${type} = ${this.#elementValue(element)};`,
                    `export const ${value}: ${annotation} = ${this.#elementCode(element)};`,
                ].join('\n')
            );
        }
        // Getters are read once every const is there, so they can come first, as the rest uses them.
        const getters = this.#getterDeclarations();
        // Printed last, once the rest has used it, and placed before it, as the rest may use it.
        const anyType = this.#anyType;
        const anyTypeDeclarations = anyType
            ? [
                  [
                      docComment(`The type \`${clark(xsdNamespace, 'anyType')}\`.`),
                      `export interface ${this.#typeNames.get(anyType)!} ${this.#complexValue(anyType)}`,
                      `export const ${this.#typeNames.get(anyType)!} = ${this.#typeCode(anyType, false)};`,
                  ].join('\n'),
              ]
            : [];
        const printed = [...getters, ...anyTypeDeclarations, ...declarations];
        return `import { x } from 'xenever';\n\n${printed.join('\n\n')}\n`;
    }

    /**
     * The annotation of a complex type's const, with the type of its value, so TypeScript doesn't work the value
     * out again, through every type inside it, wherever the const is used.
     *
     * @param type - a named or shared type
     * @returns `: x.ComplexOf<...>`, or nothing for a simple type
     */
    #annotation(type: Type): string {
        if (type.kind !== 'complex') {
            return '';
        }
        const key = type.name === undefined ? 'never' : JSON.stringify(type.key ?? type.name);
        const annotation = `: x.ComplexOf<${key}, ${this.#typeNames.get(type)!}>`;
        // An element of an abstract type has no value.
        return type.abstract === true ? `${annotation} & { readonly abstract: true }` : annotation;
    }

    /**
     * Prints the getters used in more than one place, each as a const.
     *
     * @returns their declarations
     */
    #getterDeclarations(): string[] {
        const derived = [...this.#shared.derived].map(([getter, element]) => {
            const { type } = element;
            const name = `\`${clark(type.namespace ?? xsdNamespace, type.name ?? type.kind)}\``;
            const declaration = `const ${this.#getterNames.get(getter)!} = ${this.#typesCode(element)};`;
            const value = this.#derivedNames.get(getter);
            return [
                ...(value === undefined
                    ? []
                    : [
                          docComment(`A value of the type ${name}, or of one derived from it.`),
                          `export type ${value} = ${unionOf(this.#typedValues(element))};`,
                      ]),
                docComment(`The types \`xsi:type\` may select in place of ${name}.`),
                declaration,
            ].join('\n');
        });
        const wildcards = [...this.#shared.wildcards].map(([getter, name]) => {
            const isTypes = name === 'namedTypes';
            return [
                docComment(
                    isTypes
                        ? 'The types `xsi:type` may select for what a wildcard matches.'
                        : 'The declarations wildcards validate what they match against.'
                ),
                `const ${this.#getterNames.get(getter)!} = ${this.#arrowCode(getter, name)};`,
            ].join('\n');
        });
        return [...derived, ...wildcards];
    }

    /**
     * Types printed as consts, each after those its const uses, as a const can't be read before it is declared.
     * Lazy references and getters are read later, so don't count. Otherwise named types are in document order,
     * and an anonymous type is before the first that uses it.
     *
     * @returns the types
     */
    #ordered(): Type[] {
        const ordered: Type[] = [];
        const visited = new Set<Type>();
        // The types being visited are a list rather than calls in calls, as they nest as deep as a schema likes.
        const steps: { readonly type: Type; readonly uses: Iterator<Type> }[] = [];
        const enter = (type: Type): void => {
            if (visited.has(type)) {
                return;
            }

            visited.add(type);
            steps.push({ type, uses: usedTypes(type).values() });
        };
        const roots = [
            ...this.#set.types.map(({ type }) => type),
            ...this.#set.elements.map(({ type }) => type),
            // Those only lazy references lead to.
            ...this.#shared.types.keys(),
        ];
        for (const root of roots) {
            enter(root);
            let step = steps.at(-1);
            while (step) {
                const next = step.uses.next();
                if (next.done === true) {
                    if (this.#typeNames.has(step.type)) {
                        ordered.push(step.type);
                    }
                    steps.pop();
                } else {
                    enter(next.value);
                }
                step = steps.at(-1);
            }
        }
        return ordered;
    }

    /**
     * The identifier of a type's const and TypeScript type: a named or shared type's, or `xs:anyType`'s, which the loader
     * builds as it is used rather than listing it among the named types, so it is given one when first used.
     *
     * @param type - a simple or complex type
     * @returns the identifier, `undefined` for an anonymous type used once
     */
    #nameOf(type: Type): string | undefined {
        const named = this.#typeNames.get(type);
        if (
            named !== undefined ||
            type.kind !== 'complex' ||
            type.name !== 'anyType' ||
            type.namespace !== xsdNamespace
        ) {
            return named;
        }
        const identifier = allocate('AnyType', [this.#valueIdentifiers, this.#typeIdentifiers]);
        this.#typeNames.set(type, identifier);
        this.#anyType = type;
        return identifier;
    }

    /**
     * Code building a type: its builder, or the const of a named type used inside another.
     *
     * @param type - a simple or complex type
     * @param isReference - whether it is used inside another, where a named type is its const
     * @returns the expression
     */
    #typeCode(type: Type, isReference: boolean): string {
        const named = this.#nameOf(type);
        if (isReference && named !== undefined) {
            return named;
        }
        if (type.kind === 'complex') {
            return this.#complexCode(type);
        }
        if (type.name !== undefined) {
            const { name, namespace, ...unnamed } = type;
            return call('named', [
                JSON.stringify(name),
                this.#typeCode(unnamed, false),
                namespace === undefined ? null : literal({ namespace }),
            ]);
        }
        if (type.kind === 'list') {
            return call('list', [
                this.#typeCode(type.item, true),
                type.facets ? literal(type.facets) : null,
            ]);
        }
        if (type.kind === 'union') {
            const members = type.members.map(member => this.#typeCode(member, true));
            return call('union', [
                `[${members.join(', ')}]`,
                type.facets ? literal(type.facets) : null,
            ]);
        }
        return atomicCode(type);
    }

    /**
     * Code building a complex type, its properties in the order the IR has them.
     *
     * @param type - a complex type
     * @returns the builder call
     */
    #complexCode(type: ComplexType): string {
        const fields = Object.entries(type)
            .filter(([key]) => key !== 'kind')
            .map(([key, value]): string => {
                if (key === 'attributes') {
                    const attributes = (value as NonNullable<ComplexType['attributes']>).map(
                        attribute => this.#attributeCode(attribute)
                    );
                    return `attributes: [${attributes.join(', ')}]`;
                }
                if (key === 'content') {
                    return `content: ${this.#particleCode(value as ModelGroup)}`;
                }
                if (key === 'text') {
                    return `text: ${this.#typeCode(value as SimpleType, true)}`;
                }
                return `${key}: ${literal(value)}`;
            });
        return call('complex', [fields.length === 0 ? null : `{ ${fields.join(', ')} }`]);
    }

    /**
     * Code building an attribute declaration or wildcard.
     *
     * @param attribute - an attribute declaration or wildcard
     * @returns the builder call
     */
    #attributeCode(attribute: AnyAttribute | Attribute): string {
        if (attribute.kind === 'anyAttribute') {
            return call('anyAttribute', [
                wildcardOptions(attribute, (name, getter) => this.#getterCode(getter, name)),
            ]);
        }
        return call('attribute', [
            JSON.stringify(attribute.name),
            this.#typeCode(attribute.type, true),
            optionsOf(attribute, ['kind', 'name', 'type']),
        ]);
    }

    /**
     * Code building a particle. A lazy reference's getter returns the const of a global element, or a declaration
     * built where it is (which `parse` reads once).
     *
     * @param particle - an element, lazy reference, wildcard or model group
     * @returns the builder call
     */
    #particleCode(particle: Particle): string {
        if (particle.kind === 'element') {
            return this.#elementCode(particle);
        }
        if (particle.kind === 'lazy') {
            const target = particle.get();
            const [key, value] = this.#entry(particle);
            const getter = `(): x.ElementOf<${JSON.stringify(key)}, ${value}> => ${this.#elementNames.get(target)?.value ?? this.#elementCode(target)}`;
            return call('lazy', [getter, optionsOf(particle, ['kind', 'get'])]);
        }
        if (particle.kind === 'any') {
            return call('any', [
                wildcardOptions(particle, (name, getter) => this.#getterCode(getter, name)),
            ]);
        }
        const particles = particle.particles.map(child => this.#particleCode(child));
        return call(particle.kind, [
            `[${particles.join(', ')}]`,
            optionsOf(particle, ['kind', 'particles']),
        ]);
    }

    /**
     * Code building an element declaration.
     *
     * @param element - a global or local element declaration
     * @returns the builder call
     */
    #elementCode(element: Element): string {
        return call('element', [
            JSON.stringify(element.name),
            this.#typeCode(element.type, true),
            elementOptions(
                element,
                getter => this.#getterNames.get(getter) ?? this.#typesCode(element)
            ),
        ]);
    }

    /**
     * Code of an element's `types` getter: an arrow function returning them. Its return type is annotated, as a
     * lazy reference's is: a type may contain an element it is itself one of the `types` of, and TypeScript can't
     * infer a const from its own initializer. Where the element is read as the type selected, the annotation has
     * the key and printed value of each type; otherwise it is `x.Type[]`.
     *
     * @param element - an element declaration with `types`
     * @returns the arrow function
     */
    #typesCode(element: Element): string {
        const types = element.types!();
        const code = `[${types.map(type => this.#typeCode(type, true)).join(', ')}]`;
        if (!isReadAsTypes(element)) {
            // A type listed may hold the element, which `x.Type` breaks the cycle of.
            return `(): x.Type[] => ${code}`;
        }
        const annotations = (types as readonly ComplexType[]).map(
            type =>
                `x.ComplexOf<${JSON.stringify(type.key ?? type.name)}, ${this.#typeValue(type)}>`
        );
        return `(): [${annotations.join(', ')}] => ${code}`;
    }

    /**
     * Code of a wildcard's getter: the const it is printed as when it is shared, else an arrow function.
     *
     * @param getter - the `declarations`, `types` or `anyType` of a wildcard
     * @param name - what it returns
     * @returns the expression
     */
    #getterCode(getter: Getter, name: GetterName): string {
        return this.#getterNames.get(getter) ?? this.#arrowCode(getter, name);
    }

    /**
     * Code of a wildcard's getter: an arrow function returning what it does. Its return type is annotated, as what
     * it returns may hold the wildcard.
     *
     * @param getter - the `declarations`, `types` or `anyType` of a wildcard
     * @param name - what it returns
     * @returns the arrow function
     */
    #arrowCode(getter: Getter, name: GetterName): string {
        const result = getter();
        if (name === 'anyType') {
            return `(): x.ComplexType => ${this.#typeCode(result as ComplexType, true)}`;
        }
        if (name === 'namedTypes') {
            const types = (result as readonly Type[]).map(type => this.#typeCode(type, true));
            return `(): x.Type[] => [${types.join(', ')}]`;
        }
        if (name === 'attributeDeclarations') {
            const attributes = (result as readonly Attribute[]).map(attribute =>
                this.#attributeCode(attribute)
            );
            return `(): x.Attribute[] => [${attributes.join(', ')}]`;
        }
        // The loader's wildcards validate against global elements, each a const.
        const elements = (result as readonly Element[]).map(
            element => this.#elementNames.get(element)!.value
        );
        return `(): x.Element[] => [${elements.join(', ')}]`;
    }

    /**
     * TypeScript type of a type's value: the name of a named type, or the type printed.
     *
     * @param type - a simple or complex type
     * @returns the TypeScript type
     */
    #typeValue(type: Type): string {
        const named = this.#nameOf(type);
        if (named !== undefined) {
            return named;
        }
        return type.kind === 'complex' ? this.#complexValue(type) : this.#simpleValue(type);
    }

    /**
     * TypeScript type of an element's value (`ElementValue` in `infer.ts`): `null` too when it is nillable. With
     * `types`, a union over its type and each of them, each with its key as `type`. An abstract element has no
     * value, and an abstract type is no part of one.
     *
     * @param element - a global or local element declaration
     * @returns the TypeScript type
     */
    #elementValue(element: Element): string {
        if (element.abstract === true) {
            return 'never';
        }
        let values: readonly string[];
        // An element of a simple type or of `xs:anyType` keeps its type's value whatever `xsi:type` selects.
        if (element.types && isReadAsTypes(element)) {
            const shared = this.#derivedNames.get(element.types);
            values = shared === undefined ? this.#typedValues(element) : [shared];
        } else {
            values = isConcrete(element.type) ? [this.#typeValue(element.type)] : [];
        }
        return unionOf(element.nillable === true ? [...values, 'null'] : values);
    }

    /**
     * TypeScript types of the values of an element read as the type its `xsi:type` selects (`TypedValue` in
     * `infer.ts`): its type and each of its `types`, each with its key as `type`, but for abstract ones.
     *
     * @param element - an element declaration with `types`
     * @returns the TypeScript types
     */
    #typedValues(element: Element): string[] {
        return [element.type as ComplexType, ...(element.types!() as readonly ComplexType[])]
            .filter(type => isConcrete(type))
            .map(
                type =>
                    `(${this.#typeValue(type)} & { type: ${JSON.stringify(type.key ?? type.name)} })`
            );
    }

    /**
     * TypeScript type of a simple type's value (`SimpleValue` in `infer.ts`).
     *
     * @param type - an atomic, list or union type
     * @returns the TypeScript type
     */
    #simpleValue(type: SimpleType): string {
        if (type.kind === 'list') {
            return arrayOf(this.#typeValue(type.item));
        }
        if (type.kind === 'union') {
            return unionOf(type.members.map(member => this.#typeValue(member)));
        }
        return atomicValue(type);
    }

    /**
     * TypeScript type of a complex type's value (`ComplexValue` in `infer.ts`).
     *
     * @param type - a complex type
     * @returns the object type
     */
    #complexValue(type: ComplexType): string {
        const members = [`attributes: ${this.#attributesValue(type.attributes ?? [])}`];
        if (type.content) {
            const isMixed = type.mixed === true;
            const children =
                isMixed || type.ordered === true
                    ? this.#orderedValue(type.content, isMixed)
                    : this.#keyedValue(type.content);
            members.push(`children: ${children}`);
        } else if (type.text) {
            members.push(`text: ${this.#typeValue(type.text)}`);
        }
        return objectOf(members);
    }

    /**
     * TypeScript type of a complex type's `attributes` (`AttributesValue` in `infer.ts`).
     *
     * @param attributes - attribute declarations and wildcard
     * @returns the object type
     */
    #attributesValue(attributes: readonly (AnyAttribute | Attribute)[]): string {
        return objectOf(
            attributes.map(attribute => {
                if (attribute.kind === 'anyAttribute') {
                    return "'#any'?: x.XmlAttribute[]";
                }
                const isRequired =
                    attribute.use === 'required' ||
                    attribute.default !== undefined ||
                    attribute.fixed !== undefined;
                return `${property(attribute.key ?? attribute.name)}${isRequired ? '' : '?'}: ${this.#typeValue(attribute.type)}`;
            })
        );
    }

    /**
     * TypeScript type of each key's value in a content model, once per occurrence (`Values` in `infer.ts`).
     * Element Declarations Consistent, which compiling the schema checks, makes every element of one key alike,
     * so the first one gives the value.
     *
     * @param particle - an element, wildcard or model group
     * @param values - types by key, added to
     * @returns the types by key, in declaration order
     */
    #values(particle: Particle, values = new Map<string, string>()): Map<string, string> {
        if (isGroup(particle)) {
            for (const child of particle.particles) {
                this.#values(child, values);
            }
            return values;
        }
        const [key, value] = this.#entry(particle);
        if (!values.has(key)) {
            values.set(key, value);
        }
        return values;
    }

    /**
     * Key and value type of a particle that stands for one element.
     *
     * @param particle - an element, lazy reference or wildcard
     * @returns its key in children and the TypeScript type of one occurrence
     */
    #entry(particle: ElementParticle): readonly [key: string, value: string] {
        if (particle.kind === 'any') {
            return ['#any', 'x.XmlNode'];
        }
        const element = particle.kind === 'lazy' ? particle.get() : particle;
        // A lazy reference to a global element names its type: printing it could loop back to the reference.
        const global = particle.kind === 'lazy' ? this.#elementNames.get(element) : undefined;
        return [particleKey(particle), global?.type ?? this.#elementValue(element)];
    }

    /**
     * TypeScript type of keyed children (`ChildrenValue` in `infer.ts`): a union of one object per shape, where
     * keys of other shapes are `?: never`, or one object with optional keys past {@link maxShapes}.
     *
     * @param group - the content model
     * @returns the TypeScript type
     */
    #keyedValue(group: ModelGroup): string {
        const values = this.#values(group);
        const counts = countsOf(group);
        const objects = shapesOf(group, false, shapeCountOf(group) > maxShapes).map(shape =>
            objectOf(
                [...values].map(([key, value]) => {
                    const isRequired = shape.get(key);
                    if (isRequired === undefined) {
                        return `${property(key)}?: never`;
                    }
                    const typed = counts.get(key) === 2 ? arrayOf(value) : value;
                    return `${property(key)}${isRequired ? '' : '?'}: ${typed}`;
                })
            )
        );
        return unionOf(objects);
    }

    /**
     * TypeScript type of ordered children (`OrderedChildrenValue` in `infer.ts`).
     *
     * @param group - the content model
     * @param isMixed - whether text entries come between elements
     * @returns the TypeScript type
     */
    #orderedValue(group: ModelGroup, isMixed: boolean): string {
        const entries = [...this.#values(group)].map(
            ([key, value]) => `{ name: ${JSON.stringify(key)}; value: ${value} }`
        );
        return arrayOf(
            unionOf(isMixed ? ["{ name: '#text'; value: string }", ...entries] : entries)
        );
    }
}

/**
 * Generates TypeScript from a schema set: for each named type, a TypeScript type of its value and a const of
 * the same name building it with the `x` builders, and for each global element, a const ready for `parse`,
 * annotated with the type of its value. Printing the types, rather than leaving them to `x.Infer`, keeps large
 * schemas fast to type-check, and lets recursive ones type-check at all.
 *
 * The same schema set always generates the same text. Identifiers come from the XSD names: types PascalCase,
 * element consts camelCase, with `_2`, `_3`... added in document order when two would collide, or one is a
 * reserved word. An anonymous type used in more than one place is printed as a named one is, after the first element
 * or attribute that has it, and so are the lists of types and declarations several elements or wildcards have.
 *
 * @param set - global elements and named types, as `loadXsd` returns them
 * @returns the TypeScript source, unformatted
 */
export const generate = (set: XsdSchemaSet): Generated => {
    const printer = new Printer(set);
    return { text: printer.print() };
};
