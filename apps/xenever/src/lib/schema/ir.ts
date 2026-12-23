import type { XmlAttribute, XmlNode } from './infer.js';

/**
 * The schema IR: plain, JSON-serializable data tagged by `kind`, which the `x` builders return and `parse`
 * reads. A hand-written `as const` literal of the same shape works too. The only functions are getters read when
 * the schema is first used: `x.lazy`'s, for recursion, a wildcard's `declarations`, and the `types` of an element
 * or wildcard.
 */

/**
 * Upper bound of a particle's occurrences: a positive integer, or `'unbounded'`.
 */
export type MaxOccurs = 'unbounded' | number;

/**
 * How many times a particle occurs. Both default to 1.
 */
export interface Occurs {
    /**
     * Non-negative integer. `0` makes the particle optional.
     */
    readonly minOccurs?: number;
    /**
     * Positive integer at least `minOccurs`, or `'unbounded'`. Above 1, the value is always an array.
     */
    readonly maxOccurs?: MaxOccurs;
}

/**
 * Built-in types whose value is a `string`, validated by their lexical rules.
 */
export type StringKind =
    | 'anyURI'
    | 'ENTITY'
    | 'ID'
    | 'IDREF'
    | 'language'
    | 'Name'
    | 'NCName'
    | 'NMTOKEN'
    | 'normalizedString'
    | 'string'
    | 'token';

/**
 * Built-in integer types whose whole range is a safe `number`.
 */
export type IntKind = 'byte' | 'int' | 'short' | 'unsignedByte' | 'unsignedInt' | 'unsignedShort';

/**
 * Built-in integer types whose range goes past `Number.MAX_SAFE_INTEGER`: a `number` (a value outside the
 * safe range is an error), or a `bigint` when flagged.
 */
export type BigIntegerKind =
    | 'integer'
    | 'long'
    | 'negativeInteger'
    | 'nonNegativeInteger'
    | 'nonPositiveInteger'
    | 'positiveInteger'
    | 'unsignedLong';

/**
 * Built-in floating point types: a `number`, including `INF`, `-INF` and `NaN`.
 */
export type FloatKind = 'double' | 'float';

/**
 * Built-in date, time and duration types: a `string`, validated lexically. The timezone is optional in XSD,
 * so a `Date` would lose it.
 */
export type DateKind =
    | 'date'
    | 'dateTime'
    | 'duration'
    | 'gDay'
    | 'gMonth'
    | 'gMonthDay'
    | 'gYear'
    | 'gYearMonth'
    | 'time';

/**
 * Built-in binary types: a `string` of the encoded value, validated.
 */
export type BinaryKind = 'base64Binary' | 'hexBinary';

/**
 * Every built-in (atomic) type.
 */
export type AtomicKind =
    | 'boolean'
    | 'decimal'
    | 'QName'
    | BigIntegerKind
    | BinaryKind
    | DateKind
    | FloatKind
    | IntKind
    | StringKind;

/**
 * The `pattern` facet: XSD regular expressions
 * ([XSD 1.1 Part 2 §G](https://www.w3.org/TR/xmlschema11-2/#regexs)), matched against the whole value after
 * whitespace processing. An array needs every pattern to match, as patterns from successive restrictions do;
 * alternatives of one restriction are one pattern joined with `|`.
 */
export interface PatternFacet {
    readonly pattern?: string | readonly string[];
}

/**
 * Length facets: characters for strings, octets for binary types, items for lists.
 */
export interface LengthFacets {
    readonly length?: number;
    readonly minLength?: number;
    readonly maxLength?: number;
}

/**
 * Range facets, in the type's value space.
 *
 * @template Value - a value in the type's value space
 */
export interface RangeFacets<Value> {
    readonly minInclusive?: Value;
    readonly maxInclusive?: Value;
    readonly minExclusive?: Value;
    readonly maxExclusive?: Value;
}

/**
 * Digit facets of decimal and integer types
 * ([XSD 1.1 Part 2 §4.3.11](https://www.w3.org/TR/xmlschema11-2/#rf-totalDigits)).
 */
export interface DigitsFacets {
    readonly totalDigits?: number;
    readonly fractionDigits?: number;
}

/**
 * A decimal number in the value space of decimal and integer types: a `number`, or a decimal string for a
 * value a `number` can't hold exactly.
 */
export type DecimalLiteral = number | string;

/**
 * Facets of string types. `enumeration` makes the value a literal union: each value must already be what
 * parsing it returns, i.e. valid for the type and unchanged by its whitespace processing.
 */
export interface StringFacets extends LengthFacets, PatternFacet {
    readonly enumeration?: readonly string[];
    /**
     * Whitespace processing ([XSD 1.1 Part 2 §4.3.6](https://www.w3.org/TR/xmlschema11-2/#rf-whiteSpace)),
     * only ever stricter than the type's own: `preserve` for `string`, `replace` for `normalizedString`,
     * `collapse` for the rest.
     */
    readonly whiteSpace?: 'collapse' | 'preserve' | 'replace';
}

/**
 * Facets of integer types whose value is a `number`.
 */
export interface IntFacets extends DigitsFacets, PatternFacet, RangeFacets<DecimalLiteral> {
    readonly enumeration?: readonly number[];
}

/**
 * Facets of integer types whose value is a `bigint`. JSON has no bigint, so enumeration values are integer
 * strings in canonical form (`'-5'`, not `'-05'` or `'+5'`).
 */
export interface BigIntFacets extends DigitsFacets, PatternFacet, RangeFacets<DecimalLiteral> {
    readonly enumeration?: readonly `${bigint}`[];
}

/**
 * Facets of `decimal`. Enumeration values are decimal strings in canonical form (`'1.5'`, `'2'`).
 */
export interface DecimalFacets extends DigitsFacets, PatternFacet, RangeFacets<DecimalLiteral> {
    readonly enumeration?: readonly string[];
}

/**
 * Facets of `float` and `double`. A `float` enumeration value must be exactly representable as a float.
 */
export interface FloatFacets extends PatternFacet, RangeFacets<number> {
    readonly enumeration?: readonly number[];
}

/**
 * Facets of date, time and duration types. Values are lexical strings, checked against the type when the
 * schema is built, and compare in its value space: on the timeline, a value without a timezone placed 14
 * hours either side of one with a timezone
 * ([XSD 1.1 Part 2 §3.3.7.3](https://www.w3.org/TR/xmlschema11-2/#dateTime-order)), and durations by the four
 * reference dateTimes ([§3.3.6.2](https://www.w3.org/TR/xmlschema11-2/#duration-order)). A comparison that
 * is indeterminate fails a range facet. An enumeration doesn't narrow the value's type, as `2026-11-12Z`
 * matches `2026-11-12+00:00`.
 */
export interface DateFacets extends PatternFacet, RangeFacets<string> {
    readonly enumeration?: readonly string[];
}

/**
 * The prefixes `enumeration` values may use, to resolve a `QName` in them as a document's are: prefix to
 * namespace name, the default namespace under `''`, which an unprefixed `QName` takes. A `QName` the
 * document writes resolves against the document. Not a facet of XSD's, where an enumeration value resolves
 * against the namespaces in scope where it is written.
 */
export interface EnumerationNamespaces {
    readonly namespaces?: Readonly<Record<string, string>>;
}

/**
 * Facets of a binary type. Lengths count octets. Enumeration values are lexical forms, matched by their
 * octets, so an enumeration doesn't narrow the value's type: `0a` matches an enumerated `0A`.
 */
export interface BinaryFacets extends LengthFacets, PatternFacet {
    readonly enumeration?: readonly string[];
}

/**
 * Facets of `QName`. Enumeration values are lexical forms, matched by namespace name and local name, their
 * prefixes resolved against `namespaces`, so an enumeration doesn't narrow the value's type. Every value passes
 * the length facets, which XSD 1.0 deprecates on `QName`
 * ([XSD 1.0 Part 2 §4.3.1.3 clause 1.3](https://www.w3.org/TR/xmlschema-2/#cvc-length-valid)): they are
 * accepted so an XSD that has them loads.
 */
export interface QNameFacets extends EnumerationNamespaces, LengthFacets, PatternFacet {
    readonly enumeration?: readonly string[];
}

/**
 * Facets of a list. Enumeration values are lexical lists, matched item by item in the item type's value
 * space, a `QName` in them resolved against `namespaces`.
 */
export interface ListFacets extends EnumerationNamespaces, LengthFacets, PatternFacet {
    readonly enumeration?: readonly string[];
}

/**
 * Facets of a union. Enumeration values are lexical forms, each read by the first member that accepts it,
 * as a document's value is, a `QName` in them resolved against `namespaces`. A value matches an enumeration
 * value when they are equal in the value spaces of the members that read them, so values of members whose
 * primitive types differ never match ([XSD 1.0 Part 2 §4.2.1](https://www.w3.org/TR/xmlschema-2/#equal)):
 * with an `int` and a `float` member, `1.0` doesn't match an enumerated `1`. An enumeration doesn't narrow
 * the value's type.
 */
export interface UnionFacets extends EnumerationNamespaces, PatternFacet {
    readonly enumeration?: readonly string[];
}

/**
 * The name of a simple type, what an `xsi:type` attribute names it by. A simple type with neither `name` nor
 * `facets` of a built-in kind is that built-in type in the XML Schema namespace, so `x.int()` is `xs:int`,
 * and `x.int({ minInclusive: 1 })` has no name. Nor does a type with empty `facets`, such as `x.int({})`: an
 * anonymous restriction, which `loadXsd` makes of an `xs:restriction` with no facets, as XSD makes it a type of
 * its own that `xsi:type` can't name.
 */
export interface SimpleTypeName {
    /**
     * Local name, an NCName.
     */
    readonly name?: string;
    /**
     * Namespace name of `name`. Absent for a type in no namespace.
     */
    readonly namespace?: string;
}

/**
 * A string type.
 */
export interface StringType extends SimpleTypeName {
    readonly kind: StringKind;
    readonly facets?: StringFacets;
}

/**
 * An integer type whose value is always a `number`.
 */
export interface IntType extends SimpleTypeName {
    readonly kind: IntKind;
    readonly facets?: IntFacets;
}

/**
 * An integer type whose value is a `number` unless `bigint` is set.
 */
export type BigIntegerType = SimpleTypeName &
    (
        | {
              readonly kind: BigIntegerKind;
              readonly bigint: true;
              readonly facets?: BigIntFacets;
          }
        | {
              readonly kind: BigIntegerKind;
              readonly bigint?: false;
              readonly facets?: IntFacets;
          }
    );

/**
 * `decimal`, whose value is a string in canonical form
 * ([XSD 1.1 Part 2 §3.3.3.2](https://www.w3.org/TR/xmlschema11-2/#f-decimalCanmap)), so it stays exact.
 */
export interface DecimalType extends SimpleTypeName {
    readonly kind: 'decimal';
    readonly facets?: DecimalFacets;
}

/**
 * `float` or `double`.
 */
export interface FloatType extends SimpleTypeName {
    readonly kind: FloatKind;
    readonly facets?: FloatFacets;
}

/**
 * `boolean`: `true`, `false`, `1` or `0`.
 */
export interface BooleanType extends SimpleTypeName {
    readonly kind: 'boolean';
    readonly facets?: PatternFacet;
}

/**
 * A date, time or duration type.
 */
export interface DateType extends SimpleTypeName {
    readonly kind: DateKind;
    readonly facets?: DateFacets;
}

/**
 * A binary type.
 */
export interface BinaryType extends SimpleTypeName {
    readonly kind: BinaryKind;
    readonly facets?: BinaryFacets;
}

/**
 * `QName`, resolved against the namespaces in scope where it is written.
 */
export interface QNameType extends SimpleTypeName {
    readonly kind: 'QName';
    readonly facets?: QNameFacets;
}

/**
 * A built-in type, optionally restricted by facets.
 */
export type AtomicType =
    | BigIntegerType
    | BinaryType
    | BooleanType
    | DateType
    | DecimalType
    | FloatType
    | IntType
    | QNameType
    | StringType;

/**
 * A whitespace-separated list of an atomic or union type
 * ([XSD 1.1 Part 2 §2.4.1.2](https://www.w3.org/TR/xmlschema11-2/#list-datatypes)). Lengths count items.
 */
export interface ListType extends SimpleTypeName {
    readonly kind: 'list';
    readonly item: AtomicType | UnionType;
    readonly facets?: ListFacets;
}

/**
 * A union of simple types: the value is that of the first member that accepts the text
 * ([XSD 1.1 Part 2 §2.4.1.3](https://www.w3.org/TR/xmlschema11-2/#union-datatypes)).
 */
export interface UnionType extends SimpleTypeName {
    readonly kind: 'union';
    readonly members: readonly SimpleType[];
    readonly facets?: UnionFacets;
}

/**
 * A simple type: the type of an attribute, or of an element with text and no attributes or children.
 */
export type SimpleType = AtomicType | ListType | UnionType;

/**
 * An attribute declaration.
 */
export interface Attribute {
    readonly kind: 'attribute';
    /**
     * Local name, an NCName.
     */
    readonly name: string;
    readonly type: SimpleType;
    /**
     * Namespace name. Absent for an unqualified attribute, the usual case.
     */
    readonly namespace?: string;
    /**
     * `optional` (the default) makes the key optional, unless there is a `default` or `fixed`.
     */
    readonly use?: 'optional' | 'required';
    /**
     * Key in `attributes`, instead of the local name: for two names that differ only by namespace. Must not
     * start with `#`, which marks synthetic keys.
     */
    readonly key?: string;
    /**
     * Value, as written in XML, of the attribute when absent, so its key is always present
     * ([XSD 1.1 Part 1 §3.2.1](https://www.w3.org/TR/xmlschema11-1/#Attribute_Declaration_details)). Only with
     * `use: 'optional'`; not with `fixed`.
     */
    readonly default?: string;
    /**
     * Value, as written in XML, the attribute must have when present (compared as values, so `01` matches `1`
     * for an integer), and has when absent. Not with `default`.
     */
    readonly fixed?: string;
    /**
     * The prefixes `default` and `fixed` may use, to resolve a `QName` in them as a document's are: prefix to
     * namespace name, the default namespace under `''`, which an unprefixed `QName` takes. Read for nothing
     * else.
     */
    readonly namespaces?: Readonly<Record<string, string>>;
}

/**
 * Which namespaces a wildcard allows: `namespace` lists the allowed namespace names, `notNamespace` the
 * disallowed ones, `null` standing for no namespace; neither allows any. XSD's `##other` is `notNamespace`
 * with the target namespace and `null` ([XSD 1.1 Part 1 §3.10](https://www.w3.org/TR/xmlschema11-1/#Wildcards)).
 * An empty `namespace` allows no namespace, so the wildcard matches nothing, as an XSD wildcard with an empty
 * `namespace` list, or the intersection of two with nothing in common, does: an element wildcard never
 * matches (one that must occur leaves the type no valid content), and an attribute wildcard allows no
 * undeclared attribute.
 */
export interface NamespaceConstraint {
    readonly namespace?: readonly (string | null)[];
    readonly notNamespace?: readonly (string | null)[];
}

/**
 * How a wildcard validates what it matches
 * ([XSD 1.1 Part 1 §3.10.1](https://www.w3.org/TR/xmlschema11-1/#Wildcard_details)): `strict` needs a global
 * declaration of the name among the wildcard's `declarations` and validates against it, `lax` validates
 * against one when there is one, and `skip` validates nothing.
 */
export type ProcessContents = 'lax' | 'skip' | 'strict';

/**
 * An attribute wildcard, in a complex type's `attributes`: undeclared attributes it allows are kept in
 * `attributes['#any']` as {@link XmlAttribute}s, in document order, whatever `processContents` validated;
 * declared attributes always take precedence.
 */
export interface AnyAttribute extends NamespaceConstraint {
    readonly kind: 'anyAttribute';
    /**
     * `strict` (the default, as in XSD), `lax` or `skip`.
     */
    readonly processContents?: ProcessContents;
    /**
     * The global attribute declarations an allowed attribute is validated against, by name. A wildcard whose
     * `processContents` is `skip` validates nothing, so can't have them. A getter, read when the schema is
     * first used, as `x.lazy`'s is.
     */
    readonly declarations?: () => readonly Attribute[];
}

/**
 * An element wildcard, in a content model: elements it allows are kept as {@link XmlNode}s under the `#any`
 * key, whatever `processContents` validated, so the value's shape never depends on it. A child that a
 * declared element in the content model can match at that point is read as that element, as XSD 1.1 prefers
 * element declarations over wildcards ([XSD 1.1 Part 1 §3.8.6.4](https://www.w3.org/TR/xmlschema11-1/#cos-nonambig)).
 */
export interface Any extends NamespaceConstraint, Occurs {
    readonly kind: 'any';
    /**
     * `strict` (the default, as in XSD), `lax` or `skip`.
     */
    readonly processContents?: ProcessContents;
    /**
     * The global element declarations an allowed element is validated against, by name. A wildcard whose
     * `processContents` is `skip` validates nothing, so can't have them. A getter, read when the schema is
     * first used, as `x.lazy`'s is, so it may name declarations defined later.
     */
    readonly declarations?: () => readonly Element[];
    /**
     * The named types an `xsi:type` may select for an element it allows that none of `declarations` declares.
     * Such an element is validated as the type selected, which may also be any built-in type, and kept as an
     * {@link XmlNode} all the same ([XSD 1.0 Part 1 §3.10.1](https://www.w3.org/TR/xmlschema-1/#Wildcard_details)):
     * even a `strict` wildcard needs no declaration for it. A wildcard whose `processContents` is `skip`
     * validates nothing, so can't have them. A getter, read when the schema is first used.
     */
    readonly types?: () => readonly Type[];
    /**
     * `xs:anyType` (a complex type named `anyType` in the XML Schema namespace, with its content), which an
     * element it allows that none of `declarations` declares is validated as: when the element has no
     * `xsi:type` and `processContents` is `lax`, or its `xsi:type` names `xs:anyType`. That is XSD's lax assessment
     * ([XSD 1.0 Part 1 §3.3.4](https://www.w3.org/TR/xmlschema-1/#cvc-assess-elt), the definition after clause
     * 2): `xs:anyType`'s wildcards then validate the element's attributes and children against their global
     * declarations, and the children no declaration declares in turn, so a declared element is validated
     * however deep it is. Without it, such an element and what it holds are not validated. A wildcard whose
     * `processContents` is `skip` validates nothing, so can't have it. A getter, read when the schema is first
     * used, so `xs:anyType`'s own wildcard may name it.
     */
    readonly anyType?: () => ComplexType;
}

/**
 * An element declaration: a global one passed to `parse`, or a local one in a content model.
 */
export interface Element extends Occurs {
    readonly kind: 'element';
    /**
     * Local name, an NCName.
     */
    readonly name: string;
    readonly type: ComplexType | SimpleType;
    /**
     * Namespace name. Absent for an element in no namespace.
     */
    readonly namespace?: string;
    /**
     * Key in `children`, instead of the local name: for two names that differ only by namespace. Must not
     * start with `#`, which marks synthetic keys.
     */
    readonly key?: string;
    /**
     * Whether the element may be `xsi:nil="true"`, which reads as `null`: its content must then be empty, and
     * its attributes are validated but dropped. `xsi:nil` on an element that isn't nillable is an error
     * ([XSD 1.1 Part 1 §3.3.4.4](https://www.w3.org/TR/xmlschema11-1/#cvc-elt), clause 3.1).
     */
    readonly nillable?: boolean;
    /**
     * Value, as written in XML, of the element when it is empty (no text or children at all, so `<a> </a>`
     * isn't). Only for a simple type, a complex type with `text`, or mixed content that may be empty, which then
     * reads as one text; not with `fixed`.
     */
    readonly default?: string;
    /**
     * Value, as written in XML, the element must have, and has when empty. Compared as values, except in mixed
     * content, which must have no child elements and exactly this text. Only where `default` may be; not with
     * `default`.
     */
    readonly fixed?: string;
    /**
     * The prefixes `default` and `fixed` may use, to resolve a `QName` in them as a document's are: prefix to
     * namespace name, the default namespace under `''`, which an unprefixed `QName` takes. Read for nothing
     * else.
     */
    readonly namespaces?: Readonly<Record<string, string>>;
    /**
     * Identity constraints, checked over each element this declares and its descendants once they are read.
     */
    readonly identity?: readonly IdentityConstraint[];
    /**
     * Whether the element can never occur in a document: it only declares what other elements stand in for
     * (the head of an XSD substitution group). As the root it is an error, and in a content model it matches
     * nothing ([XSD 1.0 Part 1 §3.3.4](https://www.w3.org/TR/xmlschema-1/#cvc-elt), clause 2).
     */
    readonly abstract?: boolean;
    /**
     * The further named types an `xsi:type` attribute may select for the element, besides its own `type`
     * ([XSD 1.0 Part 1 §3.3.4](https://www.w3.org/TR/xmlschema-1/#cvc-elt), clause 4), each derived from it. A
     * getter, read when the schema is first used, as `x.lazy`'s is, so it may name types defined later.
     *
     * On an element of a named complex type, they are named complex types, and the element is read as the type
     * selected: with `types`, even an empty list, its value has a `type` property, the `key`, else the `name`,
     * of the type it was read as.
     *
     * On an element of a simple type, they are named simple types, and named complex types with `text`
     * (derived by extension, adding attributes). On an element of `xs:anyType` (the complex type named
     * `anyType` in the XML Schema namespace), they are any named types, as every type derives from it. On
     * either, the type selected only validates the element: its value is read as its own type, so its shape
     * never changes.
     */
    readonly types?: () => readonly Type[];
    /**
     * Whether an `xsi:type` may name no built-in type derived from the element's type, only its own type and
     * its `types`. Without it, an `xsi:type` on an element of a simple type may name any built-in type derived
     * from it, such as `xs:token` on an element of `xs:string`
     * ([XSD 1.0 Part 1 §3.14.6](https://www.w3.org/TR/xmlschema-1/#cos-st-derived-ok)), and on an element of
     * `xs:anyType` any built-in type. Every built-in type derives by restriction, so it is XSD's
     * `block="restriction"`. Only on an element of a simple type or of `xs:anyType`.
     */
    readonly blockBuiltins?: boolean;
}

/**
 * Names an identity constraint: what a keyref's `refer` holds. A `key` or `unique` constraint is one.
 */
export interface IdentityName {
    /**
     * Local name, an NCName.
     */
    readonly name: string;
    /**
     * Namespace name: the target namespace of the schema that declares it. Absent for none.
     */
    readonly namespace?: string;
}

/**
 * What every identity constraint has
 * ([XSD 1.0 Part 1 §3.11](https://www.w3.org/TR/xmlschema-1/#cIdentity-constraint_Definitions)).
 */
export interface IdentityConstraintBase extends IdentityName {
    /**
     * Which elements the constraint applies to, from the element it is declared on: the XPath subset of
     * [§3.11.6](https://www.w3.org/TR/xmlschema-1/#coss-identity-constraint), such as `item`, `.//item` or
     * `a/b | c`. An unprefixed name is in no namespace, as in XPath 1.0.
     */
    readonly selector: string;
    /**
     * The values that identify each selected element, from it: the same subset, whose last step may be an
     * attribute (`@sku`). Each must select at most one element or attribute, with a simple type.
     */
    readonly fields: readonly string[];
    /**
     * The prefixes `selector` and `fields` use, to namespace names.
     */
    readonly namespaces?: Readonly<Record<string, string>>;
}

/**
 * Each selected element has every field, and no two have equal values.
 */
export interface KeyConstraint extends IdentityConstraintBase {
    readonly kind: 'key';
}

/**
 * No two selected elements that have every field have equal values.
 */
export interface UniqueConstraint extends IdentityConstraintBase {
    readonly kind: 'unique';
}

/**
 * Each selected element that has every field has the values of an element its `key` or `unique` constraint
 * selected, among those of the element declaring the keyref and its descendants
 * ([§3.11.5](https://www.w3.org/TR/xmlschema-1/#sic-key)).
 */
export interface KeyrefConstraint extends IdentityConstraintBase {
    readonly kind: 'keyref';
    readonly refer: IdentityName;
}

/**
 * An identity constraint. Field values compare in the XSD value space, so `1.0` equals `1` for a decimal, but
 * the string `1` doesn't equal the number.
 */
export type IdentityConstraint = KeyConstraint | KeyrefConstraint | UniqueConstraint;

/**
 * An element declaration with the key and value it has in `children`, to annotate the getter of `x.lazy`:
 * TypeScript can't infer the type of a value referenced in its own initializer. `'~element'` is only for types,
 * and never there at runtime. Its name is a string, as TypeScript can't write out a type with a unique symbol a
 * module doesn't export.
 *
 * @example
 * ```ts
 * interface Tree { attributes: x.NoProperties; children: { tree?: Tree[] } }
 * const tree = x.element('tree', x.complex({
 *     content: x.sequence([
 *         x.lazy((): x.ElementOf<'tree', Tree> => tree, { minOccurs: 0, maxOccurs: 'unbounded' }),
 *     ]),
 * }));
 * ```
 *
 * @template Key - key in `children`
 * @template Value - value in `children`
 */
export type ElementOf<Key extends string, Value> = Element & {
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Marked as Standard Schema marks its own
    readonly '~element'?: { readonly key: Key; readonly value: Value };
} & ({ readonly key: Key } | { readonly key?: never; readonly name: Key });

/**
 * A reference to an element declaration, read when the schema is first used, for recursion. Like an XSD
 * element reference, its own `minOccurs` and `maxOccurs` apply, not those of the declaration.
 */
export interface Lazy extends Occurs {
    readonly kind: 'lazy';
    readonly get: () => Element;
}

/**
 * Elements in this order ([XSD 1.1 Part 1 §3.8](https://www.w3.org/TR/xmlschema11-1/#Model_Groups)).
 */
export interface Sequence extends Occurs {
    readonly kind: 'sequence';
    readonly particles: readonly Particle[];
}

/**
 * Exactly one of these particles.
 */
export interface Choice extends Occurs {
    readonly kind: 'choice';
    readonly particles: readonly Particle[];
}

/**
 * These elements in any order. Holds only elements (not groups); occurs at most once, optionally.
 */
export interface All extends Occurs {
    readonly kind: 'all';
    readonly particles: readonly Particle[];
}

/**
 * A model group.
 */
export type ModelGroup = All | Choice | Sequence;

/**
 * Something in a content model.
 */
export type Particle = Any | Element | Lazy | ModelGroup;

/**
 * A complex type: attributes, and either child elements (`content`), text (`text`, XSD's simpleContent), or
 * neither (empty).
 */
export interface ComplexType {
    readonly kind: 'complex';
    /**
     * Local name, an NCName: what `xsi:type` names the type by, and the `type` of a value read as it where an
     * element has `types`.
     */
    readonly name?: string;
    /**
     * Namespace name of `name`. Absent for a type in no namespace.
     */
    readonly namespace?: string;
    /**
     * The `type` of a value read as this type, instead of the local name: for two types an element allows
     * whose names differ only by namespace.
     */
    readonly key?: string;
    /**
     * Whether no element can be read as this type itself, only as a type listed in its `types`: an element
     * of an abstract type needs an `xsi:type`
     * ([XSD 1.0 Part 1 §3.3.4](https://www.w3.org/TR/xmlschema-1/#cvc-elt), clause 5 and
     * [§3.4.4](https://www.w3.org/TR/xmlschema-1/#cvc-type), clause 2).
     */
    readonly abstract?: boolean;
    /**
     * Attribute declarations, and at most one attribute wildcard.
     */
    readonly attributes?: readonly (AnyAttribute | Attribute)[];
    readonly content?: ModelGroup;
    readonly text?: SimpleType;
    /**
     * Whether text may come between the child elements of `content`. Mixed content is always ordered, as the
     * text has nowhere to go in keyed children; each run of text, whitespace included, is a `#text` entry.
     */
    readonly mixed?: boolean;
    /**
     * Whether `children` is an array of `{ name, value }` entries in document order, `name` being the key,
     * rather than an object by key, which loses how different elements interleave. Only with `content`.
     */
    readonly ordered?: boolean;
}

/**
 * A complex type with the key and value it has where an element's `types` lists it, to annotate that getter:
 * TypeScript can't infer the type of a value referenced in its own initializer, as a type that contains an
 * element it may itself be the type of is. Generated files also annotate the const of each complex type with it, so
 * its value isn't worked out again wherever it is used. `'~complex'` is only for types, as `'~element'` is.
 *
 * @example
 * ```ts
 * interface Group { attributes: x.NoProperties; children: { item?: Item[] } }
 * type Item = ({ attributes: x.NoProperties } & { type: 'Item' }) | (Group & { type: 'Group' });
 * const Item = x.complex({ name: 'Item' });
 * const Group = x.complex({
 *     name: 'Group',
 *     content: x.sequence([
 *         x.element('item', Item, {
 *             types: (): [x.ComplexOf<'Group', Group>] => [Group],
 *             minOccurs: 0,
 *             maxOccurs: 'unbounded',
 *         }),
 *     ]),
 * });
 * ```
 *
 * @template Key - the `type` of a value read as it: its `key`, else its `name`; `never` for a type without a name
 * @template Value - that value, without its `type`
 */
export type ComplexOf<Key extends string, Value> = ComplexType & {
    // eslint-disable-next-line @typescript-eslint/naming-convention -- Marked as Standard Schema marks its own
    readonly '~complex'?: { readonly key: Key; readonly value: Value };
} & ([Key] extends [never]
        ? { readonly name?: never }
        : { readonly key: Key } | { readonly key?: never; readonly name: Key });

/**
 * The type of an element.
 */
export type Type = ComplexType | SimpleType;
