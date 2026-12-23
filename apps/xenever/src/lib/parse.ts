import type {
    XeneverInvalidSchemaError,
    XeneverUnsupportedError,
    XeneverXmlError,
    XmlErrorLocation,
} from './errors.js';
import type {
    CompiledAttribute,
    CompiledComplex,
    CompiledElement,
    CompiledElementWildcard,
    CompiledType,
    CompiledWildcard,
    FixedValue,
} from './schema/compile.js';
import type { Infer, QNameValue, XmlAttribute, XmlNode } from './schema/infer.js';
import type { Element, ProcessContents } from './schema/ir.js';
import type { Namespaces } from './simple/builtins.js';
import type { CompiledSimple } from './simple/compile-simple.js';
import type { StandardSchemaV1 } from './standard-schema.js';
import type { XmlAttributeNode, XmlElementNode } from './xml/nodes.js';
import { XeneverDocumentError, XeneverValidationError } from './errors.js';
import { IdentityScope } from './identity.js';
import { quoted } from './quoted.js';
import { rethrowUnless } from './rethrow-unless.js';
import { builtinNames, builtinType, xsdNamespace } from './schema/builtin-types.js';
import { anyKey, anyTypeName, compileRoot, describeName, expandedName } from './schema/compile.js';
import { InvalidValueError } from './simple/builtins.js';
import { compileSimple } from './simple/compile-simple.js';
import { NamespaceScope } from './xml/namespace-scope.js';
import { at, written } from './xml/nodes.js';
import { readXml } from './xml/read-xml.js';

/**
 * Namespace name of the `xsi` attributes ([XSD 1.1 Part 1 §2.7](https://www.w3.org/TR/xmlschema11-1/#xsi-attr)).
 */
const xsiNamespace = 'http://www.w3.org/2001/XMLSchema-instance';

/**
 * `xsi` attributes `readAttributes` skips: hints for finding a schema, `nil`, which `isNil` reads, and `type`,
 * which `selectType` reads.
 */
const xsiAttributes: ReadonlySet<string> = new Set([
    'schemaLocation',
    'noNamespaceSchemaLocation',
    'nil',
    'type',
]);

/**
 * Types of `xsi:nil` and `xsi:type`.
 */
const nilType = compileSimple({ kind: 'boolean' }, '/');
const typeNameType = compileSimple({ kind: 'QName' }, '/');

/**
 * Key of text entries in ordered `children`.
 */
const textKey = '#text';

/**
 * Whitespace as XML defines it ([XML 1.0 §2.3](https://www.w3.org/TR/xml/#NT-S)).
 */
const whitespaceOnly = /^[\t\n\r ]*$/v;

/**
 * Lists labels for an error: `` `a`, `b` or `c` ``.
 *
 * @param labels - what to list
 * @returns them in one phrase
 */
const listLabels = (labels: readonly string[]): string =>
    labels.length === 1 ? labels[0]! : `${labels.slice(0, -1).join(', ')} or ${labels.at(-1)!}`;

/**
 * Reads the text of an element with a simple type, or with text content.
 *
 * @param node - node of the XML tree
 * @returns its text
 * @throws {XeneverValidationError} when it has a child element
 */
const textOf = (node: XmlElementNode): string => {
    let text = '';
    for (const child of node.children) {
        if (child.kind === 'element') {
            throw new XeneverValidationError(
                `Element ${written(child)} is not allowed: ${written(node)} has text content only`,
                at(child)
            );
        }
        text += child.text;
    }
    return text;
};

/**
 * The `ID`s and `IDREF`s of one document: each `ID` is bound to one element, and each `IDREF` must name an
 * `ID` somewhere in the document ([XSD 1.1 Part 1 §3.17.5.2](https://www.w3.org/TR/xmlschema11-1/#cvc-id)).
 * An element may have one `ID` more than once (two `ID` attributes with one value), as XSD 1.1 allows.
 */
class IdTable {
    readonly #bound = new Map<string, XmlElementNode>();
    readonly #references: { readonly id: string; readonly location: XmlErrorLocation }[] = [];

    /**
     * Records the `ID`s and `IDREF`s of a value.
     *
     * @param found - each `ID` and `IDREF` of the value
     * @param element - the element the value is the text or an attribute of, to which an `ID` is bound
     * @param location - where the value is written
     * @throws {XeneverValidationError} when an `ID` is already bound to another element
     */
    public add(
        found: readonly (readonly [kind: 'ID' | 'IDREF', id: string])[],
        element: XmlElementNode,
        location: XmlErrorLocation
    ): void {
        for (const [kind, id] of found) {
            if (kind === 'IDREF') {
                this.#references.push({ id, location });
                continue;
            }
            const bound = this.#bound.get(id);
            if (bound !== undefined && bound !== element) {
                throw new XeneverValidationError(
                    `ID ${quoted(id)} is already the ID of \`${bound.path}\``,
                    location
                );
            }
            this.#bound.set(id, element);
        }
    }

    /**
     * Checks every `IDREF` names an `ID`, once the whole document is read.
     *
     * @throws {XeneverValidationError} at the first `IDREF`, in document order, that names no `ID`
     */
    public checkReferences(): void {
        for (const { id, location } of this.#references) {
            if (!this.#bound.has(id)) {
                throw new XeneverValidationError(
                    `IDREF ${quoted(id)} is not the ID of any element in the document`,
                    location
                );
            }
        }
    }
}

/**
 * What reading one document keeps track of: its `ID`s and `IDREF`s, and the identity constraints being
 * checked, `null` outside any element that has some.
 */
interface DocumentState {
    readonly ids: IdTable;
    identity: IdentityScope | null;
    /**
     * Whether wildcards validate nothing they match, as when reading the value of an element of `xs:anyType`
     * that the type its `xsi:type` names already validated.
     */
    readonly skipsWildcards: boolean;
}

/**
 * Reads a simple value, rethrowing an invalid value where it was written, and records its `ID`s and
 * `IDREF`s.
 *
 * @param type - its simple type
 * @param text - as written
 * @param node - the element whose text or attribute it is
 * @param location - where the text is
 * @param ids - the document's `ID`s and `IDREF`s, or `null` for a value that has none (`xsi:nil`)
 * @param namespaces - namespaces a `QName` in it resolves against: those in scope at the element, or those of
 * the declaration for its `default` or `fixed`
 * @returns its value
 * @throws {XeneverValidationError} when the text isn't valid, or holds an `ID` another element has
 */
const readValue = (
    type: CompiledSimple,
    text: string,
    node: XmlElementNode,
    location: XmlErrorLocation,
    ids: IdTable | null,
    namespaces: Namespaces = node.inScopeNamespaces
): unknown => {
    const found: [kind: 'ID' | 'IDREF', id: string][] = [];
    let value: unknown;
    try {
        value = type.parse(
            text,
            namespaces,
            ids && type.hasIds
                ? (kind, id) => {
                      found.push([kind, id]);
                  }
                : undefined
        );
    } catch (error) {
        rethrowUnless(error, InvalidValueError);
        throw new XeneverValidationError(error.message, { ...location, cause: error });
    }
    ids?.add(found, node, location);
    return value;
};

/**
 * An object with a property for each entry. Assigning to a property named `__proto__`, which a declaration may be,
 * would set the object's prototype instead.
 *
 * @param entries - each key and value
 * @returns the object
 */
const ownProperties = (
    entries: readonly (readonly [key: string, value: unknown])[]
): Record<string, unknown> => Object.fromEntries(entries);

/**
 * An attribute a wildcard allowed, as written.
 *
 * @param attribute - attribute of the XML tree
 * @returns its public shape
 */
const toXmlAttribute = ({ namespace, localName, value }: XmlAttributeNode): XmlAttribute => ({
    namespace,
    localName,
    value,
});

/**
 * An element a wildcard allowed, as written.
 *
 * @param node - node of the XML tree
 * @returns its public shape, children included
 */
const toXmlNode = (node: XmlElementNode): XmlNode => {
    const { inScopeNamespaces } = node;
    return {
        kind: 'element',
        namespace: node.namespace,
        localName: node.localName,
        attributes: node.attributes.map(attribute => toXmlAttribute(attribute)),
        children: node.children.map(child =>
            child.kind === 'text' ? { kind: 'text', text: child.text } : toXmlNode(child)
        ),
        // A getter, as the namespaces around an element are in scope at each one inside it: built for all of
        // them, a document's could take far more memory than the document.
        get inScopeNamespaces() {
            return inScopeNamespaces.toRecord();
        },
        location: at(node),
    };
};

/**
 * An element a wildcard allowed, as part of the XML tree again. Its attributes and text are where it is.
 *
 * @param node - the element as {@link toXmlNode} made it
 * @param parent - the element around it, `null` for the outermost one
 * @returns node of the XML tree, children included
 */
const fromXmlNode = (
    node: XmlNode,
    parent: { readonly node: XmlNode; readonly namespaces: NamespaceScope } | null
): XmlElementNode => {
    const { namespace, localName, inScopeNamespaces } = node;
    const { path, ...location } = node.location;
    const namespaces =
        parent?.node.inScopeNamespaces === inScopeNamespaces
            ? parent.namespaces
            : NamespaceScope.root.declare(new Map(Object.entries(inScopeNamespaces)));
    return {
        namespace,
        localName,
        location,
        path,
        kind: 'element',
        // Not kept, as it is cosmetic: errors name the element by its local name.
        prefix: null,
        attributes: node.attributes.map(attribute => ({
            ...attribute,
            prefix: null,
            location,
            path: `${path}/@${attribute.localName}`,
        })),
        children: node.children.map(child =>
            child.kind === 'text'
                ? { kind: 'text', text: child.text, location }
                : fromXmlNode(child, { node, namespaces })
        ),
        inScopeNamespaces: namespaces,
    };
};

/**
 * Reads an attribute's value as its declaration says.
 *
 * @param attribute - attribute of the XML tree
 * @param declaration - what declares it
 * @param node - its element
 * @param ids - the document's `ID`s and `IDREF`s
 * @returns its value
 * @throws {XeneverValidationError} when it isn't valid, or isn't the fixed value
 */
const readAttribute = (
    attribute: XmlAttributeNode,
    declaration: CompiledAttribute,
    node: XmlElementNode,
    ids: IdTable
): unknown => {
    const value = readValue(declaration.type, attribute.value, node, at(attribute), ids);
    if (
        declaration.fixed &&
        declaration.type.identityKey(attribute.value, node.inScopeNamespaces) !==
            declaration.fixed.key
    ) {
        throw new XeneverValidationError(
            `Attribute ${written(attribute)} must be ${JSON.stringify(declaration.fixed.lexical)}`,
            at(attribute)
        );
    }
    return value;
};

/**
 * Validates an attribute an attribute wildcard allowed, as its `processContents` says
 * ([XSD 1.0 Part 1 §3.10.4](https://www.w3.org/TR/xmlschema-1/#cvc-wildcard)).
 *
 * @param attribute - attribute of the XML tree
 * @param wildcard - the attribute wildcard that allowed it
 * @param node - its element
 * @param ids - the document's `ID`s and `IDREF`s
 * @throws {XeneverValidationError} when it isn't valid for its declaration, or a strict wildcard has none
 */
const checkWildcardAttribute = (
    attribute: XmlAttributeNode,
    wildcard: CompiledWildcard<CompiledAttribute>,
    node: XmlElementNode,
    ids: IdTable
): void => {
    if (wildcard.processContents === 'skip') {
        return;
    }
    const declaration = wildcard.declarations.get(
        expandedName(attribute.namespace, attribute.localName)
    );
    if (declaration) {
        readAttribute(attribute, declaration, node, ids);
    } else if (wildcard.processContents === 'strict') {
        throw new XeneverValidationError(
            `Attribute ${written(attribute)} is not declared, which the strict attribute wildcard of ${written(node)} needs`,
            at(attribute)
        );
    }
};

/**
 * Reads an element's attributes.
 *
 * @param node - node of the XML tree
 * @param type - its complex type, or `null` for a simple type, which has no attributes
 * @param state - what reading the document keeps track of
 * @returns the value of `attributes`, keys in declaration order, then `#any`
 * @throws {XeneverValidationError} when an attribute isn't allowed or valid, or a required one is missing
 */
const readAttributes = (
    node: XmlElementNode,
    type: CompiledComplex | null,
    state: DocumentState
): Record<string, unknown> => {
    const { ids } = state;
    const values = new Map<string, unknown>();
    const wildcardMatches: XmlAttribute[] = [];
    for (const attribute of node.attributes) {
        // Hints for finding a schema, which `parse` is already given, and `nil`, which `readElement` read.
        if (attribute.namespace === xsiNamespace && xsiAttributes.has(attribute.localName)) {
            continue;
        }
        const declaration = type?.attributes.get(
            expandedName(attribute.namespace, attribute.localName)
        );
        if (declaration) {
            values.set(declaration.key, readAttribute(attribute, declaration, node, ids));
        } else if (type?.anyAttribute?.allows(attribute.namespace) === true) {
            if (!state.skipsWildcards) {
                checkWildcardAttribute(attribute, type.anyAttribute, node, ids);
            }
            wildcardMatches.push(toXmlAttribute(attribute));
        } else {
            throw new XeneverValidationError(
                `Attribute ${written(attribute)} is not declared on ${written(node)}`,
                at(attribute)
            );
        }
    }
    if (!type) {
        return {};
    }
    const attributes: [key: string, value: unknown][] = [];
    for (const declaration of type.attributes.values()) {
        if (values.has(declaration.key)) {
            attributes.push([declaration.key, values.get(declaration.key)]);
        } else if (declaration.required) {
            // Even with a `fixed` value, which only fills in an optional attribute
            // ([XSD 1.0 Part 1 §3.4.4](https://www.w3.org/TR/xmlschema-1/#cvc-complex-type), clause 4).
            throw new XeneverValidationError(
                `Element ${written(node)} is missing attribute ${describeName(declaration.namespace, declaration.name)}`,
                at(node)
            );
        } else if (declaration.absent !== null) {
            // A default `IDREF` still needs its `ID`.
            attributes.push([
                declaration.key,
                readValue(
                    declaration.type,
                    declaration.absent,
                    node,
                    at(node),
                    ids,
                    declaration.absentNamespaces
                ),
            ]);
        }
    }
    if (wildcardMatches.length > 0) {
        attributes.push([anyKey, wildcardMatches]);
    }
    return ownProperties(attributes);
};

/**
 * The `xsi:type` attribute of an element.
 *
 * @param node - node of the XML tree
 * @returns the attribute, if it has one
 */
const xsiTypeOf = (node: XmlElementNode): XmlAttributeNode | undefined =>
    node.attributes.find(
        attribute => attribute.namespace === xsiNamespace && attribute.localName === 'type'
    );

/**
 * The type an element's `xsi:type` selects, before anything else about the element is read: it decides what is
 * valid ([XSD 1.0 Part 1 §3.3.4](https://www.w3.org/TR/xmlschema-1/#cvc-elt), clause 4). It may name the
 * declared type, one of the declaration's `types`, or a built-in type derived from its type.
 *
 * @param node - node of the XML tree
 * @param xsiType - its `xsi:type` attribute
 * @param declaration - what declares it
 * @returns the type to validate the element as
 * @throws {XeneverValidationError} when it isn't a QName, or names a type the declaration doesn't allow
 */
const selectType = (
    node: XmlElementNode,
    xsiType: XmlAttributeNode,
    declaration: CompiledElement
): CompiledType => {
    const { type } = declaration;
    const { namespace, localName } = readValue(
        typeNameType,
        xsiType.value,
        node,
        at(xsiType),
        null
    ) as QNameValue;
    const name = expandedName(namespace, localName);
    if (name === declaration.typeName) {
        return type;
    }
    const selected =
        declaration.types?.get(name) ??
        (namespace === xsdNamespace && declaration.builtins?.has(localName) === true
            ? builtinType(localName)
            : undefined);
    if (selected) {
        return selected;
    }
    throw new XeneverValidationError(
        `\`xsi:type\` names ${describeName(namespace, localName)}, which is not a type ${written(node)} may have`,
        at(xsiType)
    );
};

/**
 * How strong each `processContents` is, to pick the strongest of several wildcards.
 */
const processStrength: Readonly<Record<ProcessContents, number>> = { skip: 0, lax: 1, strict: 2 };

/**
 * Declarations of elements no declaration declares, by the type they are validated as.
 */
const undeclaredElements = new WeakMap<CompiledType, CompiledElement>();

/**
 * Declarations made up for elements no declaration declares (see {@link undeclaredAs}), which ignore
 * `xsi:nil`.
 */
const madeUp = new WeakSet<CompiledElement>();

/**
 * What declares an element a wildcard matched that none of its declarations declares, to validate it as a type:
 * one its `xsi:type` names, or `xs:anyType`. The declaration has no value constraint, and the type is its own,
 * so reading the element validates it as that type. With no element declaration, XSD validates the element
 * by its type alone ([XSD 1.0 Part 1 §3.3.4](https://www.w3.org/TR/xmlschema-1/#cvc-assess-elt), clause 1.2
 * and the lax assessment after clause 2), as [Element Locally Valid (Type)](https://www.w3.org/TR/xmlschema-1/#cvc-type)
 * says, which reads no `xsi:nil`: only an element declaration gives it a meaning
 * ([Element Locally Valid (Element)](https://www.w3.org/TR/xmlschema-1/#cvc-elt), clause 3), so it is ignored,
 * whatever its value, and an empty element is validated as the type.
 *
 * @param type - what the element is validated as
 * @param namespace - namespace name of the type, `null` for none
 * @param localName - local name of the type
 * @returns the declaration, one per type
 */
const undeclaredAs = (
    type: CompiledType,
    namespace: string | null,
    localName: string
): CompiledElement => {
    let declaration = undeclaredElements.get(type);
    if (!declaration) {
        const typeName = expandedName(namespace, localName);
        declaration = {
            type,
            typeName,
            name: localName,
            namespace: null,
            key: localName,
            nillable: false,
            empty: null,
            emptyNamespaces: new Map(),
            fixed: null,
            identity: null,
            abstract: false,
            types: null,
            typesFixed: null,
            validatesOnly: false,
            builtins: null,
        };
        madeUp.add(declaration);
        undeclaredElements.set(type, declaration);
    }
    return declaration;
};

/**
 * What declares an element a wildcard matched that none of its declarations declares, as `xs:anyType`: the
 * first of the wildcards' `anyType`, in model order.
 *
 * @param wildcards - the wildcards that may have matched it, in model order
 * @returns the declaration, `null` when none has `anyType`, which leaves the element unvalidated
 */
const undeclaredAsAnyType = (
    wildcards: readonly CompiledElementWildcard[]
): CompiledElement | null => {
    const anyType = wildcards
        .values()
        .map(wildcard => wildcard.anyType)
        .find(found => found !== null);
    return anyType === undefined ? null : undeclaredAs(anyType, xsdNamespace, 'anyType');
};

/**
 * What declares an element a wildcard matched that none of its declarations declares, but whose `xsi:type`
 * names a type: the element is validated as that type
 * ([XSD 1.0 Part 1 §3.3.4](https://www.w3.org/TR/xmlschema-1/#cvc-assess-elt), clause 1.2), which may be one of
 * the wildcards' `types`, a built-in type, or `xs:anyType`, as the wildcards' `anyType` gives it.
 *
 * @param child - node of the XML tree
 * @param xsiType - its `xsi:type` attribute
 * @param wildcards - the wildcards that may have matched it, in model order
 * @returns the declaration, `null` for `xs:anyType` when no wildcard has `anyType`
 * @throws {XeneverValidationError} when it isn't a QName, or names a type the wildcards don't allow
 */
const undeclared = (
    child: XmlElementNode,
    xsiType: XmlAttributeNode,
    wildcards: readonly CompiledElementWildcard[]
): CompiledElement | null => {
    const { namespace, localName } = readValue(
        typeNameType,
        xsiType.value,
        child,
        at(xsiType),
        null
    ) as QNameValue;
    const name = expandedName(namespace, localName);
    if (name === anyTypeName) {
        return undeclaredAsAnyType(wildcards);
    }
    const type =
        wildcards
            .values()
            .map(wildcard => wildcard.types.get(name))
            .find(found => found !== undefined) ??
        (namespace === xsdNamespace && builtinNames.has(localName)
            ? builtinType(localName)
            : undefined);
    if (!type) {
        throw new XeneverValidationError(
            `\`xsi:type\` names ${describeName(namespace, localName)}, which is not a type ${written(child)} may have`,
            at(xsiType)
        );
    }
    return undeclaredAs(type, namespace, localName);
};

/**
 * Validates an element a wildcard matched, as its `processContents` says
 * ([XSD 1.0 Part 1 §3.10.4](https://www.w3.org/TR/xmlschema-1/#cvc-wildcard)). When several wildcards may have
 * matched it (a model breaking Unique Particle Attribution), the strongest `processContents` applies, and the
 * first declaration of its name. A lax wildcard validates an element with neither a declaration nor an
 * `xsi:type` as `xs:anyType`, when one of the wildcards has `anyType`
 * ([§3.3.4](https://www.w3.org/TR/xmlschema-1/#cvc-assess-elt), lax assessment), so the declared elements and
 * attributes it holds are validated too.
 *
 * @param child - node of the XML tree
 * @param wildcards - the wildcards that may have matched it, in model order
 * @param state - what reading the document keeps track of
 * @throws {XeneverValidationError} when it isn't valid for its declaration or the type its `xsi:type` names,
 * or a strict wildcard has neither
 */
const checkWildcardElement = (
    child: XmlElementNode,
    wildcards: readonly CompiledElementWildcard[],
    state: DocumentState
): void => {
    if (state.skipsWildcards) {
        return;
    }
    let processContents: ProcessContents = 'skip';
    for (const wildcard of wildcards) {
        if (processStrength[wildcard.processContents] > processStrength[processContents]) {
            ({ processContents } = wildcard);
        }
    }
    if (processContents === 'skip') {
        return;
    }
    const name = expandedName(child.namespace, child.localName);
    const declared = wildcards
        .values()
        .map(wildcard => wildcard.declarations.get(name))
        .find(found => found !== undefined);
    let declaration: CompiledElement | null;
    if (declared) {
        declaration = declared;
    } else {
        const xsiType = xsiTypeOf(child);
        if (xsiType) {
            // Validated as the type it names instead, which even a strict wildcard accepts for a declaration
            // ([XSD 1.0 Part 1 §3.10.1](https://www.w3.org/TR/xmlschema-1/#Wildcard_details)).
            declaration = undeclared(child, xsiType, wildcards);
        } else if (processContents === 'strict') {
            throw new XeneverValidationError(
                `Element ${written(child)} is not declared, which the strict wildcard matching it needs`,
                at(child)
            );
        } else {
            declaration = undeclaredAsAnyType(wildcards);
        }
    }
    if (declaration) {
        // eslint-disable-next-line @typescript-eslint/no-use-before-define -- `readElement` and this function call each other
        readElement(child, declaration, state);
    }
};

/**
 * Reads the child elements of an element with content, and its text when mixed.
 *
 * @param node - node of the XML tree
 * @param type - its complex type, which has content
 * @param state - what reading the document keeps track of
 * @returns the value of `children`: an object by key, or entries in document order when ordered
 * @throws {XeneverValidationError} when the children don't match the content model
 */
const readChildren = (
    node: XmlElementNode,
    type: CompiledComplex,
    state: DocumentState
): unknown => {
    const { model, elements, keys, wildcards } = type.content!;
    const values = new Map<string, unknown[]>();
    const entries: { readonly name: string; readonly value: unknown }[] = [];
    const add = (key: string, value: unknown): void => {
        if (type.ordered) {
            entries.push({ name: key, value });
            return;
        }
        let list = values.get(key);
        if (!list) {
            list = [];
            values.set(key, list);
        }
        list.push(value);
    };
    let term = model.start;
    for (const child of node.children) {
        if (child.kind === 'text') {
            if (type.mixed) {
                add(textKey, child.text);
            } else if (!whitespaceOnly.test(child.text)) {
                // Whitespace between elements is formatting; any other text has nowhere to go.
                throw new XeneverValidationError(
                    `Text is not allowed in ${written(node)}, which has element-only content`,
                    { ...child.location, path: node.path }
                );
            }
            continue;
        }
        const { namespace } = child;
        const name = expandedName(namespace, child.localName);
        const next = model.derive(term, { name, namespace });
        if (model.isFailed(next.term)) {
            const expected = [
                ...model.expectedLabels(term),
                ...(term.nullable ? [`the end of ${written(node)}`] : []),
            ];
            const hint = expected.length === 0 ? '' : `; expected ${listLabels(expected)}`;
            throw new XeneverValidationError(
                `Element ${written(child)} is not expected here${hint}`,
                at(child)
            );
        }
        const before = term;
        ({ term } = next);
        if (next.isWildcard) {
            checkWildcardElement(
                child,
                model.matchingWildcards(before, { name, namespace }).map(id => wildcards.get(id)!),
                state
            );
            add(anyKey, toXmlNode(child));
        } else {
            const declaration = elements.get(name)!;
            // eslint-disable-next-line @typescript-eslint/no-use-before-define -- `readElement` and this function call each other
            add(declaration.key, readElement(child, declaration, state));
        }
    }
    if (!term.nullable) {
        const expected = model.expectedLabels(term);
        throw new XeneverValidationError(
            expected.length === 0
                ? `Element ${written(node)} can not be valid: its content needs an element that can never occur`
                : `Element ${written(node)} is missing ${listLabels(expected)}`,
            at(node)
        );
    }
    if (type.ordered) {
        return entries;
    }
    const children: [key: string, value: unknown][] = [];
    for (const { key, array } of keys) {
        const list = values.get(key);
        if (list) {
            children.push([key, array ? list : list[0]]);
        }
    }
    return ownProperties(children);
};

/**
 * Reads `xsi:nil`.
 *
 * @param node - node of the XML tree
 * @param declaration - what declares it
 * @returns whether the element is nil: never for a declaration made up for an element no declaration declares
 * @throws {XeneverValidationError} when `xsi:nil` isn't allowed or isn't a boolean, or a nil element isn't
 * empty or has a `fixed` value
 */
const isNil = (node: XmlElementNode, declaration: CompiledElement): boolean => {
    if (madeUp.has(declaration)) {
        // No element declaration: see `undeclaredAs`.
        return false;
    }
    const nil = node.attributes.find(
        attribute => attribute.namespace === xsiNamespace && attribute.localName === 'nil'
    );
    if (!nil) {
        return false;
    }
    if (!declaration.nillable) {
        // Cvc-elt.3.1: only a nillable element may have xsi:nil, whatever its value.
        throw new XeneverValidationError(
            `Element ${written(node)} is not nillable, so must not have \`xsi:nil\``,
            at(nil)
        );
    }
    const isTrue = readValue(nilType, nil.value, node, at(nil), null);
    if (isTrue === false) {
        return false;
    }
    const [first] = node.children;
    if (first) {
        // Cvc-elt.3.2.1: a nil element has no text or children.
        throw new XeneverValidationError(
            `Element ${written(node)} is \`xsi:nil\`, so must be empty`,
            first.kind === 'element' ? at(first) : { ...first.location, path: node.path }
        );
    }
    if (declaration.fixed) {
        // Cvc-elt.3.2.2: a fixed value can't be nil.
        throw new XeneverValidationError(
            `Element ${written(node)} has a fixed value, so must not be \`xsi:nil\``,
            at(nil)
        );
    }
    return true;
};

/**
 * The text of an element with a simple type or text content, and the namespaces a `QName` in it resolves
 * against: an empty element has its declaration's `default` or `fixed` text, read with the declaration's
 * `namespaces`.
 *
 * @param node - node of the XML tree
 * @param declaration - what declares it
 * @returns its text and namespaces
 */
const textAndNamespaces = (
    node: XmlElementNode,
    declaration: CompiledElement
): { readonly text: string; readonly namespaces: Namespaces } =>
    declaration.empty !== null && node.children.length === 0
        ? { text: declaration.empty, namespaces: declaration.emptyNamespaces }
        : { text: textOf(node), namespaces: node.inScopeNamespaces };

/**
 * Reads the text of an element with a simple type or text content as its own type once the type its
 * `xsi:type` names has validated it, recording no `ID`s: those of the type named are already recorded.
 *
 * @param node - node of the XML tree
 * @param declaration - what declares it
 * @param type - its simple type, or the type of its text
 * @returns what the type reads the text as
 * @throws {XeneverValidationError} when the text isn't valid
 */
const readTextValue = (
    node: XmlElementNode,
    declaration: CompiledElement,
    type: CompiledSimple
): unknown => {
    const { text, namespaces } = textAndNamespaces(node, declaration);
    return readValue(type, text, node, at(node), null, namespaces);
};

/**
 * Reads the text of an element with a simple type or text content, checking a `fixed` value.
 *
 * @param node - node of the XML tree
 * @param declaration - what declares it
 * @param type - its simple type, or the type of its text
 * @param fixed - the declaration's `fixed` value as `type` reads it, `null` when it has none or it isn't valid
 * for `type`, which no value then matches
 * @param ids - the document's `ID`s and `IDREF`s
 * @returns the value
 * @throws {XeneverValidationError} when the text isn't valid, or isn't the fixed value
 */
const readText = (
    node: XmlElementNode,
    declaration: CompiledElement,
    type: CompiledSimple,
    fixed: FixedValue | null,
    ids: IdTable
): unknown => {
    const { text, namespaces } = textAndNamespaces(node, declaration);
    const value = readValue(type, text, node, at(node), ids, namespaces);
    if (declaration.fixed && fixed?.key !== type.identityKey(text, namespaces)) {
        throw new XeneverValidationError(
            `Element ${written(node)} must be ${JSON.stringify(declaration.fixed.lexical)}`,
            at(node)
        );
    }
    return value;
};

/**
 * A declaration's `fixed` value as a simple type `xsi:type` selected reads it, compared in that type's value
 * space ([XSD 1.0 Part 1 §3.3.4](https://www.w3.org/TR/xmlschema-1/#cvc-elt), clause 5.2.2.2.2).
 *
 * @param declaration - what declares the element
 * @param type - the type selected
 * @returns the value, `null` without a `fixed` value or when it isn't valid for the type, which no value then
 * matches
 */
const fixedAs = (declaration: CompiledElement, type: CompiledSimple): FixedValue | null => {
    if (!declaration.fixed) {
        return null;
    }
    const { lexical } = declaration.fixed;
    try {
        type.parse(lexical, declaration.emptyNamespaces);
        return { lexical, key: type.identityKey(lexical, declaration.emptyNamespaces) };
    } catch (error) {
        rethrowUnless(error, InvalidValueError);
        return null;
    }
};

/**
 * An element of a complex type without text as it is validated: an empty one holds its `default` or `fixed`
 * text, checked against the type it is read as
 * ([XSD 1.0 Part 1 §3.3.4](https://www.w3.org/TR/xmlschema-1/#cvc-elt), clause 5.1.2), so mixed content reads
 * it as one text. `readText` fills in the text of the other types itself, as it reads the value against the
 * namespaces the declaration gives it.
 *
 * @param node - node of the XML tree
 * @param declaration - what declares it
 * @returns the node, with the text as its child when it is empty and the declaration has a non-empty one
 */
const withFallback = (node: XmlElementNode, declaration: CompiledElement): XmlElementNode =>
    declaration.empty === null || declaration.empty === '' || node.children.length > 0
        ? node
        : {
              ...node,
              children: [{ kind: 'text', text: declaration.empty, location: node.location }],
          };

/**
 * Checks the content of an element with content against its declaration's `fixed` value: it has no child
 * elements, and with mixed content its text is the value as written, not compared as a value
 * ([XSD 1.0 Part 1 §3.3.4](https://www.w3.org/TR/xmlschema-1/#cvc-elt), clause 5.2.2). Element-only content
 * compares no text, as all it may hold is whitespace.
 *
 * @param node - node of the XML tree, with its `fixed` text when empty (see {@link withFallback})
 * @param type - its complex type, which has content
 * @param fixed - the declaration's `fixed` value
 * @throws {XeneverValidationError} when it has a child element, or mixed content with other text
 */
const checkContentFixed = (
    node: XmlElementNode,
    type: CompiledComplex,
    fixed: FixedValue
): void => {
    let text = '';
    for (const child of node.children) {
        if (child.kind === 'element') {
            throw new XeneverValidationError(
                `Element ${written(child)} is not allowed: ${written(node)} has a fixed value`,
                at(child)
            );
        }
        text += child.text;
    }
    if (type.mixed && text !== fixed.lexical) {
        throw new XeneverValidationError(
            `Element ${written(node)} must be ${JSON.stringify(fixed.lexical)}`,
            at(node)
        );
    }
};

/**
 * Reads an element as a type: the declared one, or the one its `xsi:type` selects.
 *
 * @param node - node of the XML tree
 * @param declaration - what declares it
 * @param type - the type to read it as
 * @param state - what reading the document keeps track of
 * @returns its value
 * @throws {XeneverValidationError} when it doesn't match the declaration and type
 */
const readAs = (
    node: XmlElementNode,
    declaration: CompiledElement,
    type: CompiledType,
    state: DocumentState
): unknown => {
    const { ids } = state;
    const complex = type.kind === 'complex' ? type : null;
    const isNilled = isNil(node, declaration);
    state.identity?.record(node, declaration, type, isNilled);
    if (isNilled) {
        // Validated, but a nil element's value is `null` alone.
        readAttributes(node, complex, state);
        return null;
    }
    if (type.kind === 'simple') {
        readAttributes(node, null, state);
        return readText(
            node,
            declaration,
            type.simple,
            type === declaration.type ? declaration.fixed : fixedAs(declaration, type.simple),
            ids
        );
    }
    const attributes = readAttributes(node, type, state);
    // An element that `xsi:type` may select the type of says which it was read as.
    const value: Record<string, unknown> =
        declaration.types && !declaration.validatesOnly
            ? { type: type.key, attributes }
            : { attributes };
    const content = withFallback(node, declaration);
    if (type.content) {
        if (declaration.fixed) {
            checkContentFixed(content, type, declaration.fixed);
        }
        value.children = readChildren(content, type, state);
    } else if (type.text) {
        // Compared in the value space of the type the element was read as, as `xsi:type` may select another.
        value.text = readText(
            node,
            declaration,
            type.text,
            type === declaration.type
                ? declaration.fixed
                : (declaration.typesFixed?.get(type) ?? null),
            ids
        );
    } else {
        // Cvc-complex-type.2.1: empty content allows no children at all, not even whitespace.
        const [first] = content.children;
        if (first) {
            throw new XeneverValidationError(
                `${written(node)} must be empty`,
                first.kind === 'element' ? at(first) : { ...first.location, path: node.path }
            );
        }
    }
    return value;
};

/**
 * Reads an element of `xs:anyType` as its own type once the type its `xsi:type` names has validated it: its
 * attributes and content as they are, unvalidated, with no `ID`s or identity constraints of their own, as
 * the type named may declare what they hold otherwise than the global declarations `xs:anyType` would
 * validate them against.
 *
 * @param node - node of the XML tree
 * @param declaration - what declares it
 * @param declared - its type
 * @returns its value
 */
const readUntyped = (
    node: XmlElementNode,
    declaration: CompiledElement,
    declared: CompiledComplex
): Record<string, unknown> => {
    const state: DocumentState = { ids: new IdTable(), identity: null, skipsWildcards: true };
    // `xs:anyType` always has content: see `hasAnyTypeContent`.
    return {
        attributes: readAttributes(node, declared, state),
        children: readChildren(withFallback(node, declaration), declared, state),
    };
};

/**
 * Reads an element as its declaration says, without its identity constraints. An `xsi:type` on an element of
 * a simple type, or of `xs:anyType`, validates the element, which is then read as its own type, so its value keeps its shape: a
 * type derived from a simple type accepts only what the type itself does
 * ([XSD 1.0 Part 2 §4.1.6](https://www.w3.org/TR/xmlschema-2/#dt-restriction)), but may read it as another
 * value, as `xs:int` reads `01` as the number `1` where `xs:decimal` reads the string `'1'`.
 *
 * @param node - node of the XML tree
 * @param declaration - what declares it
 * @param state - what reading the document keeps track of
 * @returns its value
 * @throws {XeneverValidationError} when it doesn't match the declaration
 */
const readDeclared = (
    node: XmlElementNode,
    declaration: CompiledElement,
    state: DocumentState
): unknown => {
    if (declaration.abstract) {
        // Cvc-elt.2: reached as the root, or through a wildcard, as no content model matches one.
        throw new XeneverValidationError(
            `Element ${written(node)} is abstract, so can not be in a document`,
            at(node)
        );
    }
    const xsiType = xsiTypeOf(node);
    const type: CompiledType = xsiType ? selectType(node, xsiType, declaration) : declaration.type;
    if (type.kind === 'complex' && type.abstract) {
        // Cvc-type.2: also when `xsi:type` names the declared type itself, or the element is nil.
        throw new XeneverValidationError(
            xsiType
                ? `\`xsi:type\` names the type of ${written(node)}, which is abstract`
                : `The type of ${written(node)} is abstract, so it needs an \`xsi:type\` naming the type it has`,
            at(xsiType ?? node)
        );
    }
    const declared = declaration.type;
    const value = readAs(node, declaration, type, state);
    // A nil element is `null` whatever its type.
    if (value === null || type === declared || !declaration.validatesOnly) {
        return value;
    }
    // Its `ID`s and `IDREF`s are those of the type selected, already recorded.
    return declared.kind === 'simple'
        ? readTextValue(node, declaration, declared.simple)
        : readUntyped(node, declaration, declared);
};

/**
 * Reads an element as its declaration says, then checks its identity constraints over its subtree. Elements
 * outside any element with identity constraints skip the bookkeeping.
 *
 * @param node - node of the XML tree
 * @param declaration - what declares it
 * @param state - what reading the document keeps track of
 * @returns its value
 * @throws {XeneverValidationError} when it doesn't match the declaration, or breaks an identity constraint
 */
const readElement = (
    node: XmlElementNode,
    declaration: CompiledElement,
    state: DocumentState
): unknown => {
    if (declaration.identity === null && state.identity === null) {
        return readDeclared(node, declaration, state);
    }
    state.identity ??= new IdentityScope();
    const scope = state.identity;
    const siblings = scope.enter(declaration);
    const value = readDeclared(node, declaration, state);
    scope.exit(node, declaration, siblings);
    if (scope.isDone) {
        state.identity = null;
    }
    return value;
};

/**
 * Reads an element the compiled declaration declares, as the root of what is read.
 *
 * @param node - node of the XML tree
 * @param root - what declares it
 * @param what - how an error calls it
 * @returns its value, and the `ID`s and `IDREF`s found in it
 * @throws {XeneverValidationError} when it doesn't match the declaration, or an `ID` in it is not unique
 */
const readRoot = (
    node: XmlElementNode,
    root: CompiledElement,
    what: 'element' | 'root element'
): { readonly value: unknown; readonly ids: IdTable } => {
    if (node.namespace !== root.namespace || node.localName !== root.name) {
        throw new XeneverValidationError(
            `Expected the ${what} ${describeName(root.namespace, root.name)}, not ${describeName(node.namespace, node.localName)}`,
            at(node)
        );
    }
    const state: DocumentState = { ids: new IdTable(), identity: null, skipsWildcards: false };
    return { value: readElement(node, root, state), ids: state.ids };
};

/**
 * Reads a document whose root the compiled declaration declares.
 *
 * @param xml - XML text
 * @param root - what declares the root element
 * @returns the root's value
 * @throws {XeneverXmlError} when the document is not namespace-well-formed XML
 * @throws {XeneverValidationError} when the document doesn't match the declaration, or an `ID` is not
 * unique, or an `IDREF` names no `ID`
 */
const readDocument = (xml: string, root: CompiledElement): unknown => {
    const { value, ids } = readRoot(readXml(xml), root, 'root element');
    ids.checkReferences();
    return value;
};

/**
 * Parses an XML document, validated against an element declaration as its root. The first problem found
 * throws: a {@link XeneverXmlError} or {@link XeneverValidationError} with its location in the document, or a
 * {@link XeneverInvalidSchemaError} or {@link XeneverUnsupportedError} with its path in the declaration.
 *
 * @param xml - XML text
 * @param element - declaration of its root element (its `minOccurs` and `maxOccurs` are ignored)
 * @returns the root's value, shaped by the declaration
 * @throws {TypeError} when `xml` is not a string, such as a `Buffer`, which needs decoding first
 * @throws {XeneverXmlError} when the document is not namespace-well-formed XML, or has a DOCTYPE
 * @throws {XeneverValidationError} when the document doesn't match the declaration
 * @throws {XeneverInvalidSchemaError} when the declaration is not a valid schema value
 * @throws {XeneverUnsupportedError} when the declaration uses something xenever doesn't support, such as a
 * facet it has no value comparison for
 */
export const parse = <const E extends Element>(xml: string, element: E): Infer<E> => {
    if (typeof xml !== 'string') {
        throw new TypeError(
            'The XML to parse must be a string; decode bytes first, such as with `buffer.toString()`'
        );
    }
    return readDocument(xml, compileRoot(element)) as Infer<E>;
};

/**
 * Reads an element a wildcard kept as an {@link XmlNode}, validated against an element declaration, as
 * {@link parse} reads a document: such as the payload of an envelope, once its name says what it is.
 *
 * An `IDREF` in it may name an `ID` anywhere in the document, which only {@link parse} sees, so none is looked for.
 *
 * @param node - the element, from the value {@link parse} returned
 * @param element - its declaration (its `minOccurs` and `maxOccurs` are ignored)
 * @returns its value, shaped by the declaration
 * @throws {XeneverValidationError} when it doesn't match the declaration. For an attribute or text, the location is
 * that of its element.
 * @throws {XeneverInvalidSchemaError} when the declaration is not a valid schema value
 * @throws {XeneverUnsupportedError} when the declaration uses something xenever doesn't support
 */
export const parseNode = <const E extends Element>(node: XmlNode, element: E): Infer<E> => {
    const root = compileRoot(element);
    return readRoot(fromXmlNode(node, null), root, 'element').value as Infer<E>;
};

/**
 * Standard Schema issue path of a document path: its steps, `/order/item[2]/@sku` as
 * `['order', 'item[2]', '@sku']`.
 *
 * @param path - document path
 * @returns its steps, or `undefined` for the document itself
 */
const issuePath = (path: string): readonly string[] | undefined =>
    path === '/' ? undefined : path.slice(1).split('/');

/**
 * Standard Schema properties of an element declaration: `validate` parses an XML string with it as the root.
 * The schema value's own errors still throw; the document's are returned as issues.
 *
 * @param element - the declaration
 * @returns the `'~standard'` properties
 */
export const standardProps = <E extends Element>(
    element: E
): StandardSchemaV1.Props<string, Infer<E>> => ({
    version: 1,
    vendor: 'xenever',
    validate: (value: unknown): StandardSchemaV1.Result<Infer<E>> => {
        if (typeof value !== 'string') {
            return { issues: [{ message: 'Expected an XML string' }] };
        }
        const root = compileRoot(element);
        try {
            return { value: readDocument(value, root) as Infer<E> };
        } catch (error) {
            rethrowUnless(error, XeneverDocumentError);
            return { issues: [{ message: error.message, path: issuePath(error.path) }] };
        }
    },
});
