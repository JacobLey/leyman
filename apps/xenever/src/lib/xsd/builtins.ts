import type { Attribute, ComplexType, Element, SimpleType, Type } from '#internal/lib/schema/ir.js';
import { builtins } from '#internal/lib/simple/builtins.js';
import { xmlNamespace } from '#internal/lib/xml/nodes.js';
import { xsdNamespace } from './located.js';

/**
 * Built-in types the IR has as a kind of its own, by local name in the XML Schema namespace.
 */
export const atomicKinds: ReadonlySet<string> = new Set(Object.keys(builtins));

/**
 * Built-in types XSD 1.1 added.
 */
export const xsd11Types: ReadonlySet<string> = new Set([
    'anyAtomicType',
    'dateTimeStamp',
    'dayTimeDuration',
    'error',
    'yearMonthDuration',
]);

/**
 * Builds `xs:anyType`, the type of an element declared without one: any attributes, and mixed content of any
 * elements, kept as nodes and validated laxly, against the global declarations of their names when there are
 * any, or the named types their `xsi:type` names, or as `xs:anyType` itself, so a declared element is validated
 * however deep it is
 * ([XSD 1.1 Part 1 §3.4.7](https://www.w3.org/TR/xmlschema11-1/#builtin-ctd)). It has its name, which `parse`
 * knows it by: every type derives from it, so the type an `xsi:type` names only validates an element of it.
 *
 * @param elements - the global element declarations of the schema set
 * @param attributes - its global attribute declarations
 * @param namedTypes - its named types that aren't abstract
 * @returns the type, a new object each call, so no two schema sets share one
 */
export const createAnyType = (
    elements: () => readonly Element[],
    attributes: () => readonly Attribute[],
    namedTypes: () => readonly Type[]
): ComplexType => {
    const anyType: ComplexType = {
        kind: 'complex',
        name: 'anyType',
        namespace: xsdNamespace,
        mixed: true,
        attributes: [{ kind: 'anyAttribute', processContents: 'lax', declarations: attributes }],
        content: {
            kind: 'sequence',
            particles: [
                {
                    kind: 'any',
                    processContents: 'lax',
                    declarations: elements,
                    types: namedTypes,
                    anyType: () => anyType,
                    minOccurs: 0,
                    maxOccurs: 'unbounded',
                },
            ],
        },
    };
    return anyType;
};

/**
 * Whether a complex type defines `xs:anyType` as {@link createAnyType} builds it, as the schema for schemas
 * does: mixed, with one lax wildcard of any element, any number of times, as its sequence, and one lax wildcard
 * of any attribute as its only attribute ([XSD 1.0 Part 1 §3.4.7](https://www.w3.org/TR/xmlschema-1/#ur-type-itself)).
 *
 * @param type - the type, as the loader built it
 * @returns whether it does
 */
export const isAnyTypeDefinition = (type: ComplexType): boolean => {
    const [attribute, ...otherAttributes] = type.attributes ?? [];
    const { content } = type;
    const [particle, ...otherParticles] = content?.kind === 'sequence' ? content.particles : [];
    return (
        type.mixed === true &&
        type.abstract === undefined &&
        otherAttributes.length === 0 &&
        attribute?.kind === 'anyAttribute' &&
        attribute.processContents === 'lax' &&
        attribute.namespace === undefined &&
        attribute.notNamespace === undefined &&
        content?.minOccurs === undefined &&
        content?.maxOccurs === undefined &&
        otherParticles.length === 0 &&
        particle?.kind === 'any' &&
        particle.processContents === 'lax' &&
        particle.namespace === undefined &&
        particle.notNamespace === undefined &&
        particle.minOccurs === 0 &&
        particle.maxOccurs === 'unbounded'
    );
};

/**
 * Builds the attributes of the XML namespace, as `xml.xsd` declares them
 * ([XML namespace document](https://www.w3.org/2001/xml.xsd)), so importing that namespace needs no file.
 *
 * @returns the declarations by local name, new objects each call
 */
export const createXmlAttributes = (): ReadonlyMap<string, Attribute> =>
    new Map(
        (
            [
                [
                    'lang',
                    {
                        kind: 'union',
                        members: [
                            { kind: 'language' },
                            { kind: 'string', facets: { enumeration: [''] } },
                        ],
                    },
                ],
                ['space', { kind: 'NCName', facets: { enumeration: ['default', 'preserve'] } }],
                ['base', { kind: 'anyURI' }],
                ['id', { kind: 'ID' }],
            ] as const satisfies readonly (readonly [string, SimpleType])[]
        ).map(([name, type]) => [name, { kind: 'attribute', namespace: xmlNamespace, name, type }])
    );

/**
 * Local names of the attributes in `xml:specialAttrs`, the attribute group of `xml.xsd`.
 */
export const xmlSpecialAttributes: readonly string[] = ['lang', 'space', 'base'];
