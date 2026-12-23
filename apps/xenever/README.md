<div style="text-align:center">

# xenever

Parse XML into typed objects, validated against a schema written in TypeScript or generated from an XSD.

[![npm package](https://badge.fury.io/js/xenever.svg)](https://www.npmjs.com/package/xenever)
[![License](https://img.shields.io/npm/l/xenever.svg)](https://github.com/JacobLey/leyman/blob/main/apps/xenever/LICENSE)

</div>

Most XML an application reads has a schema. An invoice, a Maven POM or a bank statement comes with an XSD that says which elements repeat, which are optional, which attributes are required and what type each value is. XML parsers for JavaScript mostly leave it out: they turn the document into a tree of objects and guess its shape from the data, so an element that occurs once is an object and the same element occurring twice is an array. The result is typed as `any`, or with a type written by hand that nothing checks.

Ideally the schema decides the shape. A repeatable element is always an array, an optional one is a key that may be missing, and a decimal keeps all of its digits. The document is checked against the schema as it is read, and the TypeScript type of the result comes from the same schema.

`xenever` is a library that does this. You describe the schema with its `x` builders, or generate them from an XSD with its CLI, and `parse(xml, element)` validates the document and returns a value whose type follows the schema.

- Attributes and child elements are kept apart, in `attributes` and `children`, so an attribute and a child of the same name never collide.
- Elements match on namespace and local name, so prefixes don't matter.
- Children are keyed by name. Mixed content, and any element you choose, keep text and elements in document order instead.
- `xs:decimal` is a string, and `xs:integer` and the other big integer types are a `number` only within the safe range, or `bigint` when you ask for it. Nothing is rounded.
- A document that breaks the schema throws with the line, column and path of the problem. DTDs are rejected, so entities are never expanded.

It doesn't write XML yet, and some XSD constructs are not supported: `xs:redefine` and XSD 1.1 among them. Those fail when the schema is loaded, with the construct's location. See [Limits](#limits).

Guides and the comparison with other XML tools are on the [docs site](https://jacobley.github.io/leyman/packages/xenever/).

## Contents

- [Install](#install)
- [Example](#example)
- [Values](#values)
- [Identity constraints](#identity-constraints)
- [Errors](#errors)
- [`xenever/xsd`](#xeneverxsd)
- [Generating TypeScript](#generating-typescript)
- [Limits](#limits)
- [Compared to alternatives](#compared-to-alternatives)

## Install

```sh
npm i xenever
```

It is ESM only, and needs Node.js 24 or later. The runtime (`xenever`) also runs in browsers; the XSD loader and CLI (`xenever/xsd`) need Node.js.

## Example

```ts
import { parse, x } from 'xenever';

const order = x.element(
    'order',
    x.complex({
        attributes: [x.attribute('id', x.token(), { use: 'required' })],
        content: x.sequence([
            x.element('note', x.string(), { minOccurs: 0 }),
            x.element(
                'item',
                x.complex({
                    attributes: [x.attribute('sku', x.string(), { use: 'required' })],
                    content: x.sequence([
                        x.element('quantity', x.int()),
                        x.element('price', x.decimal()),
                    ]),
                }),
                { maxOccurs: 'unbounded' }
            ),
        ]),
    })
);

const value = parse(
    '<order id="A-17"><item sku="ABC-1"><quantity>2</quantity><price>9.50</price></item></order>',
    order
);
// {
//     attributes: { id: 'A-17' },
//     children: { item: [{ attributes: { sku: 'ABC-1' }, children: { quantity: 2, price: '9.5' } }] },
// }
```

`value` is typed from the schema: `children.note` is an optional `string`, and `children.item` an array, even though the document has one item. `x.Infer<typeof order>` is the same type.

`parse` takes text. The bytes of a file or a response may be in any encoding, which the document says itself, so `decodeXml` reads them as XML has it: by the byte order mark, or the encoding the XML declaration names, or as UTF-8. Bytes that aren't of that encoding throw `XeneverXmlError`:

<!-- twoslash
import { x } from 'xenever';
declare const order: x.Element;
declare const readFile: (path: string) => Promise<Uint8Array>;
-->
```ts
import { decodeXml, parse } from 'xenever';

// With `readFile` from `node:fs/promises`, called without an encoding
const value = parse(decodeXml(await readFile('order.xml')), order);
```

## Values

The schema decides the shape of a value, whatever the document holds:

- An element of a simple type is its value: `string`, `number`, `boolean`, a literal union for an enumeration of strings or numbers, an array for a list. A QName is `{ namespace, localName }` (`namespace` is `null` for no namespace), and binary values are strings as written.
- An element of a complex type is `{ attributes }`, plus `children` when it has child elements or `text` when it has simple content. `attributes` is always there, `{}` when the type has none, so adding an attribute to a type doesn't change its shape.
- Children are keyed by local name, in declaration order. `maxOccurs` above 1 is an array, even for one occurrence, and `minOccurs="0"` is an optional key, absent when the element is. A `choice` is a union of objects, one per branch, and choices beside each other are a union of their combinations. Past 64 combinations the value is one object instead, with every key a choice may leave out optional.
- With `ordered: true` on the complex type, and always for `mixed`, children are a list of `{ name, value }` in document order, with `{ name: '#text', value }` for text in mixed content.
- An empty element (no text or children at all) with a `default` or `fixed` reads as that value. In mixed content, whose content must then be able to be empty, that is a list of one `#text` entry, and `fixed` is compared as written: the element may have no child elements, and its text must be the value exactly.
- `xs:decimal` is a canonical string (`9.50` reads as `'9.5'`). Big integer types are a `number`, and a value past `Number.MAX_SAFE_INTEGER` is an error, unless the type is `x.integer({ bigint: true })`. `float` and `double` read `INF`, `-INF` and `NaN`. Dates, times and durations stay strings as written, even when enumerated: their facets compare values, so `2026-11-12Z` matches an enumerated `2026-11-12+00:00`. A value without a timezone may be up to 14 hours either side of one with a timezone, so a range facet rejects it when that could put it on either side of the bound, and `P1M` neither is nor isn't below `P30D`. Two durations are equal, in enumerations, `fixed` values and keys, when their months and their seconds are, as in XSD 1.1 and libxml2: `P1Y` equals `P12M`, but `P1Y` doesn't equal `P365D`, nor `P400Y` `P146097D`, even though 400 years are always 146097 days. Range facets compare durations from XSD 1.0's four reference dateTimes, so `P11M` is neither below nor above `P10M31D`, but neither are they equal.
- An element declared `abstract: true` is never in a document. It is an error as the root, matches nothing in a content model, and its value's type is `never`.
- `xsi:nil="true"` on a `nillable` element is `null`. Elements an `x.any()` wildcard matches are kept as untyped `XmlNode` trees under `'#any'`, and attributes an `x.anyAttribute()` matches as `XmlAttribute`s under `attributes['#any']`.

Unknown elements and attributes are errors. Comments and processing instructions are skipped, and whitespace between child elements is ignored. No two elements may have the same `xs:ID`, and each `xs:IDREF`, including each item of an `xs:IDREFS`, must be the ID of an element somewhere in the document.

A `default` or `fixed` value is written as text, as in an XSD, and a `fixed` value is compared as a value (except in mixed content, above), so `01` matches `1` for an integer. A QName in one resolves against the declaration's `namespaces` option rather than the document: `x.attribute('kind', x.qname(), { default: 'p:item', namespaces: { p: 'urn:shop' } })` reads as `urn:shop`'s `item` whatever the document binds `p` to, with `''` for the default namespace. The XSD importer fills it in from the namespaces in scope where the value is written.

An enumeration of binary values, QNames or a union compares values too, so it doesn't narrow the type. A binary value matches by its octets, so `0a` matches an enumerated `0A`. A QName in an enumeration resolves against the type's `namespaces`, as a `default` does against its declaration's: `x.qname({ enumeration: ['p:item'], namespaces: { p: 'urn:shop' } })`. `namespaces` without an `enumeration` binds nothing, so it throws `XeneverInvalidSchemaError`. A union reads each enumeration value as it reads a document's, with the first member that accepts it, and two values are equal only in the value space of one primitive type, as XSD has it: with `x.union([x.int(), x.float()])`, the float `1.0` doesn't match an enumerated int `1`, while `x.union([x.int(), x.decimal()])` matches `1` to an enumerated `1.0`, as both are decimals. `fixed` values of unions compare the same way.

A QName takes `length`, `minLength` and `maxLength`, but every value passes them, as XSD 1.0 has it: it deprecates them on QNames ([Part 2 §4.3.1.3](https://www.w3.org/TR/xmlschema-2/#cvc-length-valid)).

A wildcard validates what it matches as its `processContents` says, as XSD does, while the value keeps its untyped shape. The default is `'strict'`: each element needs one of the wildcard's `declarations`, the global declarations it may match by name, and is validated against it. `'lax'` validates only the elements that have a declaration, and `'skip'` validates nothing:

<!-- twoslash
import { x } from 'xenever';
-->
```ts
const note = x.element('note', x.string());
const extensible = x.element(
    'doc',
    x.complex({
        content: x.sequence([
            x.any({ processContents: 'lax', declarations: () => [note], maxOccurs: 'unbounded' }),
        ]),
    })
);
```

`declarations` is a function, so it can name elements declared further down. An `x.anyAttribute()` takes `processContents` and `declarations` the same way. A `'skip'` wildcard validates nothing, so it can't have `declarations`, nor an element wildcard's `types` or `anyType` (below): given one, it throws `XeneverInvalidSchemaError`.

An element a lax or strict wildcard matches that no declaration declares may still have an `xsi:type`, as in XSD, and is then validated as the type it names: one of the wildcard's `types`, a built-in type, or `xs:anyType` (below). That satisfies even a strict wildcard, and the element is kept as an `XmlNode` all the same. With no declaration, the element has no `nillable`, so an `xsi:nil` on it is ignored, whatever its value.

In XSD, a lax wildcard validates an element it has no declaration for, and no `xsi:type`, as `xs:anyType`, whose own lax wildcards then validate the element's attributes and children against the global declarations of their names, and so on down ([XSD 1.0 Part 1 §3.3.4](https://www.w3.org/TR/xmlschema-1/#cvc-assess-elt), lax assessment). Give the wildcard `anyType`, a function returning `xs:anyType` (below), to do the same, and a declared element is validated however deep it is, whatever namespaces the wildcard allows. `loadXsd` always does, except on a `'skip'` wildcard. Without `anyType`, what such an element holds is not validated.

### Reading what a wildcard kept

An envelope such as SOAP's says nothing of what is in it: its schema has a wildcard there, so the payload is an `XmlNode`, even where it was validated. Once its name says what it is, `parseNode` reads it as `parse` reads a document, against the declaration of that element:

```ts
import { parse, parseNode, x } from 'xenever';

const body = x.element(
    'Body',
    x.complex({ content: x.sequence([x.any({ processContents: 'skip' })]) })
);
const quote = x.element(
    'Quote',
    x.complex({ content: x.sequence([x.element('price', x.decimal())]) })
);

const [payload] = parse('<Body><Quote><price>9.50</price></Quote></Body>', body).children['#any'];
if (payload?.localName === 'Quote') {
    const { price } = parseNode(payload, quote).children; // '9.5'
}
```

It throws the same `XeneverValidationError`, with the place in the document, which each node has as its `location`. An `xs:IDREF` in the element may refer to an `xs:ID` elsewhere in the document, so it isn't resolved: only `parse` does that, for what the wildcard validated.

### Types the document chooses

In XSD, a document may give an element a type derived from its own, with an `xsi:type` attribute. An element's `types` lists the named types it may be given, besides its own. On an element of a complex type, they are complex types, and its value then has a `type`, the name of the type it was read as, and is typed as a union to narrow on:

<!-- twoslash
import { parse, x } from 'xenever';
-->
```ts
const Shape = x.complex({ name: 'Shape', attributes: [x.attribute('id', x.token())] });
const Circle = x.complex({
    name: 'Circle',
    attributes: [x.attribute('id', x.token()), x.attribute('radius', x.decimal())],
});
const shape = x.element('shape', Shape, { types: () => [Circle] });

parse('<shape id="a"/>', shape);
// { type: 'Shape', attributes: { id: 'a' } }

const value = parse(
    '<shape xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="Circle" radius="2.50"/>',
    shape
);
// { type: 'Circle', attributes: { radius: '2.5' } }
if (value.type === 'Circle') {
    value.attributes.radius; // string | undefined
}
```

An element without `types` keeps the shapes above, with no `type`. An `xsi:type` may always name the element's own type. Any other type must be one of its `types`, or the document is invalid. The name is a QName, resolved against the namespaces in scope where it is written, so a type with a `namespace` needs its prefix, or to be in the default namespace.

An element's `default` or `fixed` value is read by the type the element is read as. With `fixed: '1'` on an element of decimal text, an `xsi:type` of integer text reads `1` as the number `1`, which matches, and a `fixed` value that isn't valid for the type selected matches nothing. In XSD, a restriction of mixed content may allow only elements, or nothing at all: an empty element read as such a type is invalid, as the type can't hold the text it then reads as, unless the value is whitespace that only-elements content ignores, or empty.

A type with `abstract: true` is never what an element is read as: an element of that type needs an `xsi:type` naming one of its `types`, and the abstract type is left out of the union. When two types an element may have differ only by namespace, give one a `key`, which is then its `type`.

An element of a simple type keeps its value's shape whatever `xsi:type` names: it is validated as the type named, and read as its own type. It may be given a built-in type derived from its own, such as `xs:token` on an element of `xs:string`, unless it has `blockBuiltins: true`. Its `types` may list named simple types derived from its own, which `x.named` names, and named complex types with `text` that extend it with attributes. A simple type with neither a name nor facets is the built-in type of its kind, so `x.string()` is `xs:string`. One with empty facets, such as `x.string({})` or `x.integer({})`, is a type of its own with no name (`bigint` is no facet, so `x.integer({ bigint: true })` is still `xs:integer`), which no `xsi:type` names, as XSD has an `xs:restriction` with no facets, and as `loadXsd` reads one.

<!-- twoslash
import { parse, x } from 'xenever';
-->
```ts
const Code = x.named('Code', x.token({ maxLength: 4 }));
const code = x.element('code', x.string(), { types: () => [Code] });

parse(
    '<code xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="Code"> AB </code>',
    code
);
// ' AB ': valid as a `Code`, and read as an `xs:string`
```

An element of `xs:anyType` (the complex type named `anyType` in the XML Schema namespace) keeps its untyped value the same way. Every type derives from `xs:anyType`, so it may be given any built-in type, unless it has `blockBuiltins: true`, and any type its `types` lists, simple or complex. What the type named validates isn't validated again by the global declarations its wildcards have. `parse` knows `xs:anyType` by its name alone, so when you write it with the builders, give it XSD's shape, as `loadXsd` does: not abstract, mixed, a lax attribute wildcard, and a sequence of one lax element wildcard, any number of times, with `declarations`, `types` and `anyType` on the wildcards for what they should validate. A type of that name with another shape would drop what the type `xsi:type` names validated, so it throws `XeneverInvalidSchemaError`:

<!-- twoslash
import { x } from 'xenever';
-->
```ts
const anyType: x.ComplexType = x.complex({
    name: 'anyType',
    namespace: 'http://www.w3.org/2001/XMLSchema',
    mixed: true,
    attributes: [x.anyAttribute({ processContents: 'lax' })],
    content: x.sequence([
        x.any({
            processContents: 'lax',
            anyType: () => anyType,
            minOccurs: 0,
            maxOccurs: 'unbounded',
        }),
    ]),
});
```

`types` is a function, so it can list types declared further down. A type that holds an element it may itself be the type of, such as a group of shapes that is a shape, can't be inferred from its own initializer: annotate the getter's return type with `x.ComplexOf<Key, Value>`, as `x.ElementOf` does for `x.lazy`. Generated files always do. A getter typed `x.ComplexType[]` or `x.Type[]` may return any type, so its value may be read as one it doesn't name, with a `string` as `type` and attributes and content that aren't known. That's a limit of TypeScript: it has no type for any string but `'Shape'` (`Exclude<string, 'Shape'>` is just `string`), so checking `value.type === 'Shape'` doesn't narrow that member away. Annotate the getter with a tuple, as generated files do, or let TypeScript infer it, and `type` stays a union of the names.

Each element built with `x.element` also implements [Standard Schema](https://standardschema.dev/) (`StandardSchemaV1<string, T>`), so a library that takes one can validate an XML string with it. Its `validate` returns the document's problems as issues, and throws the schema value's own errors as `parse` does.

## Identity constraints

An element can declare keys, as XSD's `xs:key`, `xs:unique` and `xs:keyref` do. Each constraint selects elements below the one declaring it, with an XPath selector, and reads fields from each, which are attributes or elements of a simple type:

- `x.unique(name, selector, fields, options?)`: the selected elements that have every field have distinct values.
- `x.key(name, selector, fields, options?)`: the same, and every selected element has every field.
- `x.keyref(name, key, selector, fields, options?)`: the fields of each selected element that has them all match an element the key or unique selected, in the element declaring the keyref or below it.

`options` takes a `namespace` for the constraint's name, and `namespaces`, the prefixes its paths use, mapped to namespace names.

<!-- twoslash
import { parse, x } from 'xenever';
-->
```ts
const sku = x.key('sku', 'item', ['@sku']);
const order = x.element(
    'order',
    x.complex({
        content: x.sequence([
            x.element('item', x.complex({ attributes: [x.attribute('sku', x.int())] }), {
                maxOccurs: 'unbounded',
            }),
            x.element('line', x.complex({ attributes: [x.attribute('sku', x.int())] }), {
                maxOccurs: 'unbounded',
            }),
        ]),
    }),
    { identity: [sku, x.keyref('lineSku', sku, 'line', ['@sku'])] }
);

parse('<order><item sku="1"/><item sku="2"/><line sku="02"/></order>', order); // valid
parse('<order><item sku="1"/><item sku="01"/><line sku="1"/></order>', order); // throws
```

Values are compared by the field's type, not as text: as `xs:int`, `01` and `1` are the same value, so the second document has a duplicate key. Paths are the XPath subset XSD allows: child steps, `.`, `*`, a leading `.//` and `|` between paths, and in a field an `@` step last. A prefixed name needs its prefix in the `namespaces` option, as unprefixed names are in no namespace. The constraints are checked once the element declaring them is read, and don't change the value's type.

As in XSD, a constraint is known by its name and namespace. `x.keyref` keeps only the name and namespace of the key it is given, so `{ name: 'sku' }` works as well, and it refers to whichever key of that name the root holds. So among the elements a root may hold, through its content, `x.lazy`, wildcards' `declarations` and `types`, two constraints with one name must be the same constraint, the same object or one written the same way twice. Each keyref must refer to one of them, a key or unique with as many fields. `parse` checks this once per root, before reading a document, and throws `XeneverInvalidSchemaError` when it doesn't hold.

## Errors

Every error extends `XeneverError`:

- `XeneverXmlError`: the document isn't well-formed XML, has a DTD, uses an undeclared prefix, or is not of the encoding it says.
- `XeneverValidationError`: the document doesn't match the schema.
- `XeneverInvalidSchemaError`: the schema value or XSD breaks the XML Schema rules.
- `XeneverUnsupportedError`: the XSD or schema value uses a construct xenever doesn't support (see [Limits](#limits)).
- `XeneverLoadError`: an XSD file couldn't be read.
- `XeneverOptionError`: an option names something the schema doesn't have, such as an `ordered` name that is no complex type.

Document errors have `line`, `column`, `offset` and `path` (such as `/order/item[2]/quantity`), also repeated at the end of the message. `parse` throws the first problem it finds. Schema errors have a `path`: a JSON Pointer into the schema value (such as `/type/facets/minInclusive`), or for an XSD the path to the construct, with its `filePath`, `line` and `column`. `XeneverDocumentError` and `XeneverSchemaError` are the base classes of the two kinds, so one `instanceof` covers each.

## `xenever/xsd`

`loadXsd` reads an XSD, along with every file it includes and imports, into the same schema values the `x` builders make. Each global element is ready for `parse`, and each named type is one shared object wherever it's used. TypeScript can't see the schema of a file read at runtime, so `parse` returns `unknown` for a loaded element: [generate TypeScript](#generating-typescript) for typed values.

<!-- twoslash
declare const xml: string;
-->
```ts
import { parse } from 'xenever';
import { loadXsd } from 'xenever/xsd';

const { elements, types } = await loadXsd('schemas/order.xsd', {
    catalog: { 'https://example.com/common.xsd': 'schemas/common.xsd' },
});
const order = parse(xml, elements[0]!);
```

Elements and types come back in document order. The first file comes first, then the files it includes and imports, depth first. An element whose type contains itself becomes an `x.lazy` reference. Groups and attribute groups are inlined.

A reference to the head of a substitution group becomes an `x.choice`, with the reference's `minOccurs` and `maxOccurs`, of the head and every member of its group that may stand for it, in document order. An abstract head or member is left out, as are the members its `block` rules out. Each member keeps its own name as its key in `children`, so the value says which element the document used. As with any repeated `choice`, keyed `children` don't keep how members interleave: `<circle/><square/><circle/>` reads as two `circle`s and a `square`. When the order matters, list the type holding them in the `ordered` option (`--ordered` in the CLI), and its children are a list in document order. A member must have a type derived from its head's, by a method the head's `final` allows.

Each named type keeps its `name` and `namespace`, and a complex type `abstract` when it is. An element whose type has other types derived from it gets them as its [`types`](#types-the-document-chooses), in document order, so the value of an element of a complex type other than `xs:anyType` has a `type`. An element of `xs:anyType` gets every named type. Abstract types are left out, as are those derived by a method that the element's `block`, or its type's, rules out. An element of a simple type or of `xs:anyType` whose `block` lists `restriction` gets `blockBuiltins`, as every built-in type derives by restriction.

Files are only ever read from local paths, through `readFile`, which defaults to the file system. A `schemaLocation` that is a URL needs a `catalog` entry, and nothing is fetched. The XML namespace (`xml:lang` and the rest) is built in. An XSD may have a DOCTYPE, which is skipped rather than read (see [Limits](#limits)); a document may not.

The options:

- `readFile`: reads a file, as bytes, which are decoded as `decodeXml` does, or as text.
- `onRead`: is called with the text of each file read, for example to hash the inputs.
- `catalog`: maps a location or namespace to a local path.
- `bigint`: makes `xs:integer`, `xs:long` and the other big integer types `bigint`.
- `ordered`: lists the complex types, or elements with an anonymous type, whose children keep their order. Names use Clark notation, `{namespace}local`. A name that matches no such type throws `XeneverOptionError`.
- `unsafeIgnoreDerivedTypes`: gives no element of a complex type other than `xs:anyType` `types`, so values keep the shape they had in xenever 0.2.0, with no `type`, and an `xsi:type` on such an element may name only its own type. Named types keep their names, elements of simple types and of `xs:anyType` (whose values never change shape) keep their `types`, and substitution groups and abstract declarations load as without it.

The loader is strict. A construct outside the supported subset throws `XeneverUnsupportedError`. Unsupported constructs include `xs:redefine`, notations, chameleon includes and XSD 1.1. A schema that breaks the XML Schema rules throws `XeneverInvalidSchemaError`. Both errors carry the `filePath`, `line`, `column` and `path` of the construct. Each wildcard keeps its `processContents`, and a lax or strict one gets the schema set's global declarations as its `declarations`, its named types as its `types` and `xs:anyType` as its `anyType`, so it validates what it matches, and a lax one the declared elements and attributes inside an element it has no declaration for. An element declared without a type is `xs:anyType`, whose content is lax. A schema whose target namespace is the XML Schema namespace may define types of its own there, and `anyType` with exactly the built-in type's content, which then is `xs:anyType`; defining it otherwise (other content, or a `final` or `block` of its own) throws `XeneverInvalidSchemaError`, as every schema already has it. Such a schema may be included, or imported from a local file or a catalog entry; an import of the XML Schema namespace from a remote location without a catalog entry is skipped, as its types are built in. Identity constraints keep the prefixes their paths use, from where they are written, in `namespaces`, as do the enumerations of types whose values may be QNames, in their `namespaces` facet.

## Generating TypeScript

Loading an XSD at runtime gives you a schema, but not types: the compiler can't see inside a file read while the program runs. So xenever can also turn an XSD into a TypeScript file, written once and committed like any other generated code. The file holds the same schema values `loadXsd` would build, written with the `x` builders, and a named type for each value, so `parse` returns a type you can import.

```sh
npx xenever schemas/order.xsd --write
```

That writes `schemas/order.ts`, next to the XSD, formatted with the project's Biome or Prettier when it has one (through [`format-file`](https://www.npmjs.com/package/format-file)). For a schema like this one:

```xml
<xs:element name="order" type="Order"/>
<xs:complexType name="Order">
  <xs:sequence>
    <xs:element name="item" type="xs:string" maxOccurs="unbounded"/>
  </xs:sequence>
  <xs:attribute name="id" type="xs:token" use="required"/>
</xs:complexType>
```

the file has roughly:

```ts
import { x } from 'xenever';

export interface Order {
    attributes: { id: string };
    children: { item: string[] };
}
export const Order: x.ComplexOf<'Order', Order> = x.complex({
    name: 'Order',
    attributes: [x.attribute('id', x.token(), { use: 'required' })],
    content: x.sequence([x.element('item', x.string(), { maxOccurs: 'unbounded' })]),
});

export type Order_2 = Order;
export const order: x.ElementSchema<'order', Order_2> = x.element('order', Order);
```

and `parse(xml, order)` returns an `Order`. Types are printed rather than left for TypeScript to infer from the builders. That keeps large schemas quick to type-check, and lets a recursive schema type-check at all.

Names come from the XSD. Types are PascalCase and element consts camelCase. When two names would collide (above, the element `order` and the type `Order`), or a name is a reserved word, later ones get `_2`, `_3` and so on, in document order. The same XSD always gives the same file.

What the XSD leaves without a name is written where it is used, unless that is in more than one place. Then it gets a type and a const of its own, so the file grows with the XSD and not with how often its parts are used. An anonymous type is named after the first element or attribute that has it (`ItemType` for the element `item`), and the types derived from `Base`, which every element of that type accepts, are the list `derivedFromBase`.

The options:

- `-o <path>`: where to write the file, instead of next to the XSD.
- `--write`: write the file. Without it, xenever writes nothing, and fails if the file is out of date, so CI can run the same command as a check. For one command, such as an npm script, that writes on your machine and checks in CI, end it with `$(test -n "$CI" || echo --write)` in a POSIX shell.
- `--check` (or `--ci`): what happens without `--write`, and an error together with it. `--no-check` and `--no-ci` are the same as `--write`.
- `--dry-run`: print the path of the file if it would change, without writing it or failing, unless `--check` is given.
- `--signed`: sign the file with [`generated-signature`](https://www.npmjs.com/package/generated-signature), and refuse to overwrite it once someone edits it. `--force` overwrites it anyway.
- `--manifest <path>`: record the file in a manifest, with a hash of every XSD read. As with `--signed`, a file the manifest doesn't list, or that was edited, isn't overwritten without `--force`.
- `--cwd <path>`: the directory the input, `-o`, `--manifest` and `--catalog` paths resolve from, instead of the current one.
- `--bigint` and `--ordered <name>`: the `loadXsd` options of the same name. Repeat `--ordered` for each type.
- `--unsafe-ignore-derived-types`: the `loadXsd` option `unsafeIgnoreDerivedTypes`.
- `--catalog <location>=<path>`: a local path for a `schemaLocation` or import namespace. Repeat it for each one.

The same is available as an API, from `xenever/xsd`: `xeneverFile(path, { check: false })` writes the file and resolves to `{ output, updated }` (without `check: false`, a stale file rejects with `PopulateFilesCheckError`, which you import from `populate-files`, not xenever), and `generate(set)` returns the TypeScript for a schema set without touching the disk.

## Limits

Each of these fails with `XeneverUnsupportedError` when the XSD is loaded, at the construct, rather than reading documents more loosely:

- A reference inside `xs:all` to an element whose substitution group has members, as `xs:all` holds elements only.
- Two declarations whose values would share a key, which the XSD gives no way to rename: elements of one content model (members of a substitution group included), attributes of one type, or types one element may be given by `xsi:type`, whose names differ only by namespace; and an element declared twice in one content model with the same type but a different `default`, `fixed` or `nillable`.
- An identity constraint whose selector and fields bind one prefix to different namespaces.
- `xs:redefine` and `xs:override`, notations, chameleon includes and XSD 1.1.
- A definition of a built-in type other than `anyType` in the XML Schema namespace, as the normative schema for schemas has: redefining built-in types isn't supported.
- Enumeration values of one restriction that bind one prefix to different namespaces, as a type's `namespaces` binds each prefix once.
- Unicode block escapes in patterns, such as `\p{IsBasicLatin}`, as JavaScript regular expressions have no Unicode blocks.
- A DOCTYPE that gives an attribute other than a namespace declaration a default, or refers to a parameter entity. Nothing in a DOCTYPE is read, so a reference to an entity it declares is an error too (`XeneverInvalidSchemaError`).
- `minOccurs` or `maxOccurs` past `Number.MAX_SAFE_INTEGER`, which a number can't count exactly.

## Compared to alternatives

The [comparison](https://jacobley.github.io/leyman/packages/xenever/comparison) runs xenever, `@abapify/ts-xsd`, `xml-xsd-engine` and `fast-xml-parser` (with hand-written types) through the same schemas and documents every night.
