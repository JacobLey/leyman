import type { CompiledType } from './compile.js';
import type { SimpleType } from './ir.js';
import { builtins } from '#internal/lib/simple/builtins.js';
import { bigIntegerKinds, compileSimple } from '#internal/lib/simple/compile-simple.js';

/**
 * Namespace name of XML Schema's built-in types.
 */
export const xsdNamespace = 'http://www.w3.org/2001/XMLSchema';

/**
 * Built-in list types, by their item type: each holds at least one item
 * ([XSD 1.1 Part 2 §3.4.6](https://www.w3.org/TR/xmlschema11-2/#NMTOKENS)).
 */
export const listKinds: ReadonlyMap<string, 'ENTITY' | 'IDREF' | 'NMTOKEN'> = new Map([
    ['NMTOKENS', 'NMTOKEN'],
    ['IDREFS', 'IDREF'],
    ['ENTITIES', 'ENTITY'],
] as const);

/**
 * The built-in type each built-in simple type restricts, when that isn't `xs:anySimpleType`
 * ([XSD 1.0 Part 2 §3](https://www.w3.org/TR/xmlschema-2/#built-in-datatypes)).
 */
export const builtinBases: ReadonlyMap<string, string> = new Map([
    ['normalizedString', 'string'],
    ['token', 'normalizedString'],
    ['language', 'token'],
    ['NMTOKEN', 'token'],
    ['Name', 'token'],
    ['NCName', 'Name'],
    ['ID', 'NCName'],
    ['IDREF', 'NCName'],
    ['ENTITY', 'NCName'],
    ['integer', 'decimal'],
    ['nonPositiveInteger', 'integer'],
    ['negativeInteger', 'nonPositiveInteger'],
    ['long', 'integer'],
    ['int', 'long'],
    ['short', 'int'],
    ['byte', 'short'],
    ['nonNegativeInteger', 'integer'],
    ['unsignedLong', 'nonNegativeInteger'],
    ['unsignedInt', 'unsignedLong'],
    ['unsignedShort', 'unsignedInt'],
    ['unsignedByte', 'unsignedShort'],
    ['positiveInteger', 'nonNegativeInteger'],
]);

/**
 * The local name of `xs:anySimpleType`, which every other built-in simple type derives from.
 */
const anySimpleType = 'anySimpleType';

/**
 * Every built-in simple type an `xsi:type` may name, by local name: the atomic ones, the lists and
 * `xs:anySimpleType`.
 */
export const builtinNames: ReadonlySet<string> = new Set([
    ...Object.keys(builtins),
    ...listKinds.keys(),
    anySimpleType,
]);

/**
 * The name of a simple type (see {@link SimpleType}'s `name`): its own, or that of the built-in type it is.
 *
 * @param type - a simple type of the schema value
 * @returns its namespace and local name, `null` when it has no name
 */
export const simpleTypeName = (
    type: SimpleType
): { readonly namespace: string | null; readonly localName: string } | null => {
    if (type.name !== undefined) {
        return { namespace: type.namespace ?? null, localName: type.name };
    }
    return type.kind !== 'list' && type.kind !== 'union' && type.facets === undefined
        ? { namespace: xsdNamespace, localName: type.kind }
        : null;
};

/**
 * Whether one built-in type derives from another, the type itself included.
 *
 * @param localName - the built-in type
 * @param ancestor - the built-in type it may derive from
 * @returns whether it is `ancestor`, or one of its base types is
 */
const isBuiltinFrom = (localName: string, ancestor: string): boolean => {
    if (ancestor === anySimpleType) {
        return true;
    }
    for (
        let current: string | undefined = localName;
        current !== undefined;
        current = builtinBases.get(current)
    ) {
        if (current === ancestor) {
            return true;
        }
    }
    return false;
};

/**
 * The built-in types an `xsi:type` may select for an element of a simple type, besides that type itself:
 * those validly derived from it ([XSD 1.0 Part 1 §3.14.6](https://www.w3.org/TR/xmlschema-1/#cos-st-derived-ok)).
 * They derive from a built-in type by its base types, and from a union by deriving from one of its members
 * (clause 2.2.4); a type the schema defines has none, as no built-in type has it as a base.
 *
 * @param type - a simple type of the schema value
 * @returns the local names of the built-in types
 */
export const builtinsDerivedFrom = (type: SimpleType): ReadonlySet<string> => {
    const derived = new Set<string>();
    const add = (member: SimpleType): void => {
        const name = simpleTypeName(member);
        if (name?.namespace === xsdNamespace) {
            for (const localName of builtinNames) {
                if (isBuiltinFrom(localName, name.localName)) {
                    derived.add(localName);
                }
            }
        }
        if (member.kind === 'union') {
            for (const nested of member.members) {
                add(nested);
            }
        }
    };
    add(type);
    const own = simpleTypeName(type);
    if (own?.namespace === xsdNamespace) {
        derived.delete(own.localName);
    }
    return derived;
};

/**
 * Each built-in type compiled, by local name.
 */
const compiledBuiltins = new Map<string, CompiledType>();

/**
 * A built-in simple type, compiled to validate what an `xsi:type` names it for. Big integer types read as
 * `bigint`, so no valid value is out of range.
 *
 * @param localName - one of {@link builtinNames}
 * @returns the type, one object per name
 */
export const builtinType = (localName: string): CompiledType => {
    let compiled = compiledBuiltins.get(localName);
    if (!compiled) {
        const item = listKinds.get(localName);
        let type: SimpleType;
        if (localName === anySimpleType) {
            type = { kind: 'string' };
        } else if (item) {
            type = { kind: 'list', item: { kind: item }, facets: { minLength: 1 } };
        } else {
            type = {
                kind: localName,
                ...(bigIntegerKinds.has(localName) && { bigint: true }),
            } as SimpleType;
        }
        compiled = { kind: 'simple', simple: compileSimple(type, '/') };
        compiledBuiltins.set(localName, compiled);
    }
    return compiled;
};

/**
 * A wildcard of the schema value, its properties already checked.
 */
type WildcardRecord = Readonly<Record<string, unknown>>;

/**
 * Whether a wildcard is lax and allows any namespace.
 *
 * @param wildcard - the wildcard, if any
 * @param kind - `any` or `anyAttribute`
 * @returns whether it is of that kind, lax and of any namespace
 */
const isAnyLax = (wildcard: WildcardRecord | undefined, kind: string): boolean =>
    wildcard?.kind === kind &&
    wildcard.processContents === 'lax' &&
    wildcard.namespace === undefined &&
    wildcard.notNamespace === undefined;

/**
 * Whether a `minOccurs` or `maxOccurs` is 1.
 *
 * @param occurs - its value, `undefined` for the default
 * @returns whether it is 1
 */
const isOnce = (occurs: unknown): boolean => occurs === undefined || occurs === 1;

/**
 * Whether a complex type has the shape of `xs:anyType`, the ur-type
 * ([XSD 1.0 Part 1 §3.4.7](https://www.w3.org/TR/xmlschema-1/#ur-type-itself)): not abstract, mixed, one lax
 * wildcard of any attribute as its only attribute, and a sequence occurring once of one lax wildcard of any
 * element, any number of times. `parse` knows `xs:anyType` by its name alone, and once a type an `xsi:type`
 * names has validated an element, reads the element as `xs:anyType` again, which must hold all it may have; a
 * type of that name with any other shape would also differ from the `xs:anyType` of the XSD it stands for.
 * The wildcards' `declarations`, `types` and `anyType` only say what they validate, so may be any. Both the
 * schema compiler and the XSD loader check a type named `anyType` in the XML Schema namespace with this.
 *
 * @param type - the complex type, its properties already checked
 * @returns whether it has that shape
 */
export const hasAnyTypeShape = (type: object): boolean => {
    const record = type as Readonly<Record<string, unknown>>;
    const attributes = (record.attributes ?? []) as readonly WildcardRecord[];
    const content = record.content as
        | (WildcardRecord & { readonly particles?: readonly WildcardRecord[] })
        | undefined;
    const particles = content?.kind === 'sequence' ? content.particles! : [];
    const [particle] = particles;
    return (
        record.abstract !== true &&
        record.mixed === true &&
        attributes.length === 1 &&
        isAnyLax(attributes[0], 'anyAttribute') &&
        isOnce(content?.minOccurs) &&
        isOnce(content?.maxOccurs) &&
        particles.length === 1 &&
        isAnyLax(particle, 'any') &&
        particle!.minOccurs === 0 &&
        particle!.maxOccurs === 'unbounded'
    );
};
