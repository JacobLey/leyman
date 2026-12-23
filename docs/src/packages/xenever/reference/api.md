---
description: Every export of xenever and xenever/xsd. The x builders and their options and facets, parse, loadXsd, generate, xeneverFile, the CLI, the exported types, and when each error is thrown.
---

# API and CLI

xenever has two entry points. `xenever` holds the runtime: `parse`, the `x` builders and types, and the errors. It also runs in browsers. `xenever/xsd` holds what reads XSD files, `loadXsd` and the code generator, and needs Node.js.

## `parse(xml, element)`

Parses an XML document, checks it against `element` as its root, and returns the root's value.

| Parameter | Type        | Description                                                                                                                                                                           |
| --------- | ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `xml`     | `string`    | The XML text.                                                                                                                                                                         |
| `element` | `x.Element` | A global element declaration: from [`x.element`](#x-element-name-type-options), a generated file, or [`loadXsd`](#loadxsd-path-options). Its `minOccurs` and `maxOccurs` are ignored. |

`parse` takes no options. Everything that changes how a document is read, such as `ordered` or `bigint`, is part of the schema.

**Returns** `x.Infer<typeof element>`: the value the schema describes. The shapes are listed in the [README](https://github.com/JacobLey/leyman/blob/main/apps/xenever/README.md#values). An element from `loadXsd` returns `unknown`, since its schema is only known at runtime.

**Throws** the first problem it finds:

- [`XeneverXmlError`](#errors) when the document isn't namespace-well-formed XML, uses an undeclared prefix, or has a DTD.
- [`XeneverValidationError`](#errors) when the document doesn't match the schema.
- [`XeneverInvalidSchemaError`](#errors) when the schema value breaks the XML Schema rules, such as a `maxOccurs` below its `minOccurs` or a keyref that refers to no key.
- [`XeneverUnsupportedError`](#errors) when the schema value uses something xenever doesn't support, such as a Unicode block escape in a `pattern`.
- A `TypeError` when `xml` isn't a string. Bytes, such as the `Buffer` that `readFile` returns without an encoding, need [`decodeXml`](#decodexml-bytes) first.

The schema is checked the first time a root is parsed, before the document is read, and only once per root.

```ts
import * as xenever from 'xenever';
import * as xsd from 'xenever/xsd';

// Lists every value each entry point exports, so the docs build fails until this page covers a new export.
({
    XeneverDocumentError: 0,
    XeneverError: 0,
    XeneverInvalidSchemaError: 0,
    XeneverLoadError: 0,
    XeneverOptionError: 0,
    XeneverSchemaError: 0,
    XeneverUnsupportedError: 0,
    XeneverValidationError: 0,
    XeneverXmlError: 0,
    decodeXml: 0,
    parse: 0,
    parseNode: 0,
    x: 0,
}) satisfies Record<keyof typeof xenever, 0>;
({ generate: 0, loadXsd: 0, xeneverFile: 0 }) satisfies Record<keyof typeof xsd, 0>;
({
    all: 0,
    any: 0,
    anyAttribute: 0,
    anyUri: 0,
    attribute: 0,
    base64Binary: 0,
    boolean: 0,
    byte: 0,
    choice: 0,
    complex: 0,
    date: 0,
    dateTime: 0,
    decimal: 0,
    double: 0,
    duration: 0,
    element: 0,
    entity: 0,
    float: 0,
    gDay: 0,
    gMonth: 0,
    gMonthDay: 0,
    gYear: 0,
    gYearMonth: 0,
    hexBinary: 0,
    id: 0,
    idref: 0,
    int: 0,
    integer: 0,
    key: 0,
    keyref: 0,
    language: 0,
    lazy: 0,
    list: 0,
    long: 0,
    name: 0,
    named: 0,
    ncName: 0,
    negativeInteger: 0,
    nmtoken: 0,
    nonNegativeInteger: 0,
    nonPositiveInteger: 0,
    normalizedString: 0,
    positiveInteger: 0,
    qname: 0,
    sequence: 0,
    short: 0,
    string: 0,
    time: 0,
    token: 0,
    union: 0,
    unique: 0,
    unsignedByte: 0,
    unsignedInt: 0,
    unsignedLong: 0,
    unsignedShort: 0,
}) satisfies Record<keyof typeof xenever.x, 0>;
// ---cut---
import { parse, x } from 'xenever';

const item = x.element('item', x.complex({ attributes: [x.attribute('sku', x.token())] }));

const value = parse('<item sku="ABC-1"/>', item);
//    ^?
```

### Standard Schema

Each element built with `x.element`, or loaded with `loadXsd`, also implements [Standard Schema](https://standardschema.dev/) as `StandardSchemaV1<string, T>`, under the non-enumerable `'~standard'` key, so it still serializes as plain data. `validate(xml)` returns `{ value }`, or the document's problem as one issue, with its path split into steps (`['order', 'item[2]', '@sku']`). A value that isn't a string is an issue too. The schema's own errors still throw, as they do from `parse`.

```ts
import { x } from 'xenever';

const quantity = x.element('quantity', x.int());

const result = quantity['~standard'].validate('<quantity>two</quantity>');
```

## How a document is read

- `maxOccurs` above 1 is always an array, `minOccurs="0"` is an optional key, and attributes are kept in `attributes`, apart from child elements in `children`, so the two never collide. An element of a complex type with types derived from it also has a `type`, saying which of them it was read as.
- Elements match on namespace and local name, so the same document with other prefixes reads the same.
- Children are keyed by name. Mixed content, and any type you mark `ordered`, keep text and elements in document order as a list.
- `xs:decimal` is a string that keeps every digit. `xs:integer`, `xs:long` and the other big integer types are a `number` within the safe range and an error past it, or a `bigint` when you ask for one.
- Dates, times and durations stay strings as written. Their range facets compare values as XSD orders them, timezones included, and their enumerations compare values too, so `2026-11-12Z` matches an enumerated `2026-11-12+00:00`. Two durations are equal when their months and their seconds are, as in XSD 1.1 and libxml2, so `P1Y` matches an enumerated `P12M`, but not `P365D`. Enumerations of binary values, QNames and unions compare values too: `0a` matches an enumerated `0A`, a QName matches by namespace whatever its prefix, and a union never matches the int `1` to the float `1.0`.
- A `pattern` is matched without backtracking, so no value makes it take more than time in proportion to its length.
- What a wildcard matches is kept as a tree, and [`parseNode`](#parsenode-node-element) reads it against a declaration once its name says what it is, such as the payload of a SOAP envelope.
- In XSD, a document can give an element a type derived from its own with an `xsi:type` attribute. xenever checks the element may have the type it names, reads the element as that type, and puts its name in the value's `type`, so the value is a union to narrow on. An element of a simple type or of `xs:anyType` is validated as the type named, and keeps its own type's value, as does an element a wildcard matches without a declaration. Abstract types and substitution groups are read from the XSD too.
- An XSD can declare [keys](#identity-constraints) with `xs:key`, `xs:unique` and `xs:keyref`, such as every order line naming an item the order lists. xenever checks them as it reads the document, comparing values by their type, so `01` and `1` are the same `xs:int`, and `x.key`, `x.unique` and `x.keyref` declare them in TypeScript.

The [README](https://github.com/JacobLey/leyman/blob/main/apps/xenever/README.md#values) has every shape a value can have.

## `parseNode(node, element)`

Reads an element that a wildcard kept, such as the payload of an envelope, as `parse` reads a document.

| Parameter | Type        | Description                                                                                       |
| --------- | ----------- | ------------------------------------------------------------------------------------------------- |
| `node`    | `x.XmlNode` | The element, from the `'#any'` of a value `parse` returned.                                       |
| `element` | `x.Element` | The declaration of that element, as for `parse`. It must have the name and namespace of the node. |

**Returns** `x.Infer<typeof element>`, as `parse` does.

**Throws** what `parse` throws, but for `XeneverXmlError`. A `XeneverValidationError` says where in the document the problem is, by the `location` of the nodes. An attribute or text has no location of its own, so it gets that of its element. An `xs:IDREF` that names no `xs:ID` is not an error, as the `xs:ID` may be elsewhere in the document.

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
const value = parseNode(payload!, quote);
//    ^?
```

## `decodeXml(bytes)`

Decodes the bytes of a document to the text `parse` takes.

| Parameter | Type         | Description                       |
| --------- | ------------ | --------------------------------- |
| `bytes`   | `Uint8Array` | The document, such as a `Buffer`. |

An XML document says what encoding it is in. `decodeXml` goes by its byte order mark, else by the encoding its XML declaration names, else reads it as UTF-8. Any encoding `TextDecoder` knows is supported. `TextDecoder` reads ISO-8859-1 as windows-1252, as browsers do, which differ only in characters ISO-8859-1 has for control codes.

**Returns** the text, with its byte order mark if it has one, which `parse` skips.

**Throws** [`XeneverXmlError`](#errors) when the bytes aren't of the encoding, the encoding isn't supported, UTF-16 has no byte order mark, or the byte order mark is of another encoding than the declared one.

```ts
declare const order: x.Element;
import { x } from 'xenever';
// ---cut---
import { readFile } from 'node:fs/promises';
import { decodeXml, parse } from 'xenever';

const value = parse(decodeXml(await readFile('order.xml')), order);
```

## Builders

The `x` namespace builds the schema value. Each builder returns plain data tagged with a `kind`, and keeps the literal types of what it is given, so `x.Infer` can compute the value's type. Nothing is checked until `parse` first uses the schema.

### Simple types

Each built-in XSD type has a builder, which takes its facets. With no facets, the type is the built-in type itself, so `x.string()` is `xs:string`, which an `xsi:type` can name. With facets, even empty ones as in `x.string({})`, it is an anonymous restriction with no name.

| Builders                                                                                                            | Facets                                                 | Value                                                              |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------ |
| `string`, `normalizedString`, `token`, `language`, `nmtoken`, `name`, `ncName`, `id`, `idref`, `entity`, `anyUri`   | lengths, `pattern`, `enumeration`, `whiteSpace`        | `string`, or a union of the `enumeration` values                   |
| `int`, `short`, `byte`, `unsignedInt`, `unsignedShort`, `unsignedByte`                                              | ranges, digits, `pattern`, `enumeration`               | `number`, or a union of the `enumeration` values                   |
| `integer`, `long`, `unsignedLong`, `positiveInteger`, `nonNegativeInteger`, `negativeInteger`, `nonPositiveInteger` | ranges, digits, `pattern`, `enumeration`, and `bigint` | `number`, or `bigint` with `bigint: true`                          |
| `decimal`                                                                                                           | ranges, digits, `pattern`, `enumeration`               | `string` in canonical form, or a union of the `enumeration` values |
| `float`, `double`                                                                                                   | ranges, `pattern`, `enumeration`                       | `number`, or a union of the `enumeration` values                   |
| `boolean`                                                                                                           | `pattern`                                              | `boolean`                                                          |
| `dateTime`, `date`, `time`, `gYear`, `gYearMonth`, `gMonth`, `gMonthDay`, `gDay`, `duration`                        | ranges, `pattern`, `enumeration`                       | `string`, as written                                               |
| `base64Binary`, `hexBinary`                                                                                         | lengths, `pattern`, `enumeration`                      | `string`, as written                                               |
| `qname`                                                                                                             | lengths, `pattern`, `enumeration`, `namespaces`        | [`x.QNameValue`](#types)                                           |

The builder names are camelCase, and the kinds they build keep XSD's spelling: `x.nmtoken()` is `{ kind: 'NMTOKEN' }`, and `x.anyUri()` is `{ kind: 'anyURI' }`.

The facets are XSD's:

| Facet                                                          | Type                                    | Description                                                                                                                                                                                                  |
| -------------------------------------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `length`, `minLength`, `maxLength`                             | `number`                                | Characters for strings, octets for binary types, items for lists. Every QName passes them, as XSD 1.0 deprecates them on `QName`.                                                                            |
| `pattern`                                                      | `string \| readonly string[]`           | An XSD regular expression, matched against the whole value after whitespace processing. With an array, every pattern must match, as patterns from successive restrictions do.                                |
| `minInclusive`, `maxInclusive`, `minExclusive`, `maxExclusive` | depends on the type                     | A `number`, or a decimal string for a value a `number` can't hold exactly, on integer and decimal types. A `number` on `float` and `double`. A lexical string on dates, times and durations.                 |
| `totalDigits`, `fractionDigits`                                | `number`                                | On decimal and integer types.                                                                                                                                                                                |
| `enumeration`                                                  | an array                                | Strings, and numbers on `float`, `double` and the integer types. With `bigint: true`, integer strings in canonical form (`'-5'`), as JSON has no bigint. A decimal's values are canonical strings (`'1.5'`). |
| `whiteSpace`                                                   | `'preserve' \| 'replace' \| 'collapse'` | On string types, and only ever stricter than the type's own.                                                                                                                                                 |
| `namespaces`                                                   | `Record<string, string>`                | On `qname`, `list` and `union`: the prefixes a QName in `enumeration` resolves against, with `''` for the default namespace. Not an XSD facet. Without `enumeration`, it throws `XeneverInvalidSchemaError`. |

An enumeration of dates, times, durations, binary values, QNames, lists or unions compares values rather than text, so it doesn't narrow the value's type: `2026-11-12Z` matches an enumerated `2026-11-12+00:00`. The [README](https://github.com/JacobLey/leyman/blob/main/apps/xenever/README.md#values) has the details of how each kind compares.

```ts
import { x } from 'xenever';

const status = x.token({ enumeration: ['open', 'closed'] });
type Status = x.Infer<typeof status>;
//   ^?

const id = x.unsignedLong({ bigint: true, maxInclusive: '18446744073709551615' });
type Id = x.Infer<typeof id>;
//   ^?
```

### `x.list(item, facets?)`

A whitespace-separated list of an atomic type or a union. Its value is an array of the item type's values. It takes lengths (counting items), `pattern`, `enumeration` (lexical lists, matched item by item) and `namespaces`.

### `x.union(members, facets?)`

A union of simple types. The value is that of the first member that accepts the text, so members are tried in order. It takes `pattern`, `enumeration` and `namespaces`. Each enumeration value is read by the first member that accepts it, and two values only match within one primitive type: with `x.union([x.int(), x.float()])`, the float `1.0` doesn't match an enumerated int `1`.

### `x.named(typeName, type, options?)`

Returns a copy of a simple type with a `name`, and the `namespace` from `options` if given, so an `xsi:type` attribute can name it. Use it to list a simple type in an element's [`types`](#x-element-name-type-options).

```ts
import { x } from 'xenever';

const Code = x.named('Code', x.token({ maxLength: 4 }), { namespace: 'urn:shop' });
const code = x.element('code', x.string(), { types: () => [Code] });
```

### `x.element(name, type, options?)`

An element declaration, of a simple or complex type. Passed to `parse` it is the root, and in a content model it is a child.

| Option          | Type                              | Description                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| --------------- | --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `namespace`     | `string`                          | Namespace name. Absent for an element in no namespace.                                                                                                                                                                                                                                                                                                                                                                                        |
| `minOccurs`     | `number`                          | Default `1`. `0` makes the key optional in `children`.                                                                                                                                                                                                                                                                                                                                                                                        |
| `maxOccurs`     | `number \| 'unbounded'`           | Default `1`. Above 1, the value in `children` is always an array.                                                                                                                                                                                                                                                                                                                                                                             |
| `key`           | `string`                          | Key in `children`, instead of the local name, for two names that differ only by namespace. Must not start with `#`.                                                                                                                                                                                                                                                                                                                           |
| `nillable`      | `boolean`                         | Whether `xsi:nil="true"` is allowed, which reads as `null`.                                                                                                                                                                                                                                                                                                                                                                                   |
| `default`       | `string`                          | Value, as written in XML, of the element when it is empty. Only for a simple type, a complex type with `text`, or mixed content that may be empty. Not with `fixed`.                                                                                                                                                                                                                                                                          |
| `fixed`         | `string`                          | Value, as written in XML, the element must have, and has when empty. Compared as a value, so `01` matches `1` for an integer. Not with `default`.                                                                                                                                                                                                                                                                                             |
| `namespaces`    | `Record<string, string>`          | The prefixes a QName in `default` or `fixed` resolves against, with `''` for the default namespace.                                                                                                                                                                                                                                                                                                                                           |
| `identity`      | `readonly x.IdentityConstraint[]` | Keys checked over each element this declares, from [`x.key`, `x.unique` and `x.keyref`](#identity-constraints).                                                                                                                                                                                                                                                                                                                               |
| `abstract`      | `boolean`                         | Whether the element never occurs in a document, as the head of an XSD substitution group. Its value is `never`.                                                                                                                                                                                                                                                                                                                               |
| `types`         | `() => readonly x.Type[]`         | The named types an `xsi:type` may select, besides the element's own. On an element of a complex type, each is a complex type derived from it, and the value gets a `type` saying which one it was read as. On an element of a simple type or of `xs:anyType`, the type selected only validates the element. See [Types the document chooses](https://github.com/JacobLey/leyman/blob/main/apps/xenever/README.md#types-the-document-chooses). |
| `blockBuiltins` | `boolean`                         | Whether an `xsi:type` may name no built-in type derived from the element's type. Only on an element of a simple type or of `xs:anyType`.                                                                                                                                                                                                                                                                                                      |

**Returns** the declaration, which also implements [Standard Schema](#standard-schema).

`types` is a getter, read when the schema is first used, so it can name types declared further down. A type that holds an element it may itself be the type of can't be inferred from its own initializer: annotate the getter's return type with a tuple of [`x.ComplexOf`](#types).

### `x.attribute(name, type, options?)`

An attribute declaration, of a simple type, for a complex type's `attributes`.

| Option       | Type                       | Description                                                                                                           |
| ------------ | -------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `namespace`  | `string`                   | Namespace name. Absent for an unqualified attribute, the usual case.                                                  |
| `use`        | `'optional' \| 'required'` | Default `'optional'`, which makes the key optional, unless there is a `default` or `fixed`.                           |
| `key`        | `string`                   | Key in `attributes`, instead of the local name, for two names that differ only by namespace. Must not start with `#`. |
| `default`    | `string`                   | Value, as written in XML, of the attribute when absent. Only with `use: 'optional'`, and not with `fixed`.            |
| `fixed`      | `string`                   | Value, as written in XML, the attribute must have when present, and has when absent. Not with `default`.              |
| `namespaces` | `Record<string, string>`   | The prefixes a QName in `default` or `fixed` resolves against, with `''` for the default namespace.                   |

### `x.complex(options?)`

A complex type: attributes, and either child elements (`content`), text (`text`, XSD's simple content), or neither.

| Option       | Type                                         | Description                                                                                                                              |
| ------------ | -------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `name`       | `string`                                     | What an `xsi:type` names the type by, and the `type` of a value read as it.                                                              |
| `namespace`  | `string`                                     | Namespace name of `name`.                                                                                                                |
| `key`        | `string`                                     | The `type` of a value read as this type, instead of `name`, for two types whose names differ only by namespace.                          |
| `abstract`   | `boolean`                                    | Whether no element can be read as this type itself, only as one of its element's `types`.                                                |
| `attributes` | `readonly (x.Attribute \| x.AnyAttribute)[]` | Attribute declarations, and at most one attribute wildcard.                                                                              |
| `content`    | `x.ModelGroup`                               | Child elements, as a `sequence`, `choice` or `all`.                                                                                      |
| `text`       | `x.SimpleType`                               | The type of the element's text, for an element with attributes and text.                                                                 |
| `mixed`      | `boolean`                                    | Whether text may come between the child elements. Mixed content is always ordered, with `{ name: '#text', value }` entries for the text. |
| `ordered`    | `boolean`                                    | Whether `children` is a list of `{ name, value }` entries in document order, rather than an object by key. Only with `content`.          |

A type with `content` reads as `{ attributes, children }`, one with `text` as `{ attributes, text }`, and one with neither as `{ attributes }`.

### `x.sequence(particles, options?)`, `x.choice(particles, options?)` and `x.all(particles, options?)`

Model groups, for a complex type's `content` or inside another group. `options` takes `minOccurs` and `maxOccurs`.

- `x.sequence` is its particles in order.
- `x.choice` is exactly one of them, so its value is a union of objects, one per branch. Choices beside each other multiply, and past 64 combinations the value is one object, in which every key a choice may leave out is optional. Repeated, each branch may occur, and every key is optional instead.
- `x.all` is its elements in any order. It holds only elements, and occurs at most once.

### `x.lazy(get, options?)`

A reference to an element declaration, for a schema that contains itself. `get` is called when the schema is first used, and the reference's own `minOccurs` and `maxOccurs` apply, as on an XSD element reference. TypeScript can't infer the type of a value used in its own initializer, so annotate the getter's return type with [`x.ElementOf`](#types):

```ts
import { x } from 'xenever';

interface Tree {
    attributes: x.NoProperties;
    children: { tree?: Tree[] };
}
const tree = x.element(
    'tree',
    x.complex({
        content: x.sequence([
            x.lazy((): x.ElementOf<'tree', Tree> => tree, { minOccurs: 0, maxOccurs: 'unbounded' }),
        ]),
    })
);
```

### `x.any(options?)`

An element wildcard, in a content model. Elements it matches are kept as untyped [`x.XmlNode`](#types) trees under the `'#any'` key, whatever it validated. [`parseNode`](#parsenode-node-element) reads one with its declaration. A child that a declared element of the content model can match at that point is read as that element instead.

| Option            | Type                          | Description                                                                                                                                                                              |
| ----------------- | ----------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `namespace`       | `readonly (string \| null)[]` | The namespaces allowed, `null` for no namespace. Neither this nor `notNamespace` allows any. An empty list allows none, so the wildcard matches nothing.                                 |
| `notNamespace`    | `readonly (string \| null)[]` | The namespaces not allowed. XSD's `##other` is the target namespace and `null`.                                                                                                          |
| `processContents` | `'strict' \| 'lax' \| 'skip'` | Default `'strict'`, as in XSD: each element needs one of `declarations` and is validated against it. `'lax'` validates those that have one, and `'skip'` validates nothing.              |
| `declarations`    | `() => readonly x.Element[]`  | The global element declarations an element is validated against, matched by name.                                                                                                        |
| `types`           | `() => readonly x.Type[]`     | The named types an `xsi:type` may select for an element no declaration declares.                                                                                                         |
| `anyType`         | `() => x.ComplexType`         | `xs:anyType`, which a lax wildcard validates an element with no declaration and no `xsi:type` as, so the declared elements and attributes inside it are validated however deep they are. |
| `minOccurs`       | `number`                      | Default `1`.                                                                                                                                                                             |
| `maxOccurs`       | `number \| 'unbounded'`       | Default `1`.                                                                                                                                                                             |

A `'skip'` wildcard validates nothing, so with `declarations`, `types` or `anyType` it throws `XeneverInvalidSchemaError`.

### `x.anyAttribute(options?)`

An attribute wildcard, in a complex type's `attributes`. Attributes it matches are kept as [`x.XmlAttribute`](#types)s in `attributes['#any']`. The wildcard only matches attributes the type doesn't declare. It takes `namespace`, `notNamespace`, `processContents` and `declarations` (a getter of global `x.Attribute`s), as `x.any` does.

### Identity constraints

These build XSD's `xs:key`, `xs:unique` and `xs:keyref`, for an element's `identity`. Paths are the XPath subset XSD allows: child steps, `.`, `*`, a leading `.//`, `|` between paths, and in a field an `@` step last. Values compare by their type, so `01` and `1` are the same `xs:int`.

| Builder                                             | Checks                                                                                                                               |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `x.unique(name, selector, fields, options?)`        | The selected elements that have every field have distinct values.                                                                    |
| `x.key(name, selector, fields, options?)`           | The same, and every selected element has every field.                                                                                |
| `x.keyref(name, refer, selector, fields, options?)` | Each selected element that has every field has the values of an element that `refer` selected, in the declaring element or below it. |

`options` takes a `namespace` for the constraint's name, and `namespaces`, the prefixes its paths use. `refer` is a key or unique constraint, or just its `{ name, namespace? }`, since only those are kept. Among the elements one root may hold, two constraints of one name must be the same constraint, and each keyref must refer to a key or unique with as many fields, or `parse` throws `XeneverInvalidSchemaError`.

## `xenever/xsd`

### `loadXsd(path, options?)`

Reads an XSD, with every file it includes and imports, into the same schema values the builders make. Each global element is ready for `parse`, and each named type is one object wherever it is used.

| Option                     | Type                                              | Default         | Description                                                                                                                                                                 |
| -------------------------- | ------------------------------------------------- | --------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `readFile`                 | `(path: string) => Promise<Uint8Array \| string>` | the file system | Reads a file, given its absolute path: its bytes, decoded as [`decodeXml`](#decodexml-bytes) does, or its text.                                                             |
| `onRead`                   | `(path: string, text: string) => void`            | —               | Called once with the text of each file read, in the order they are read, for example to hash the inputs.                                                                    |
| `catalog`                  | `Record<string, string>`                          | —               | Local paths of schemas, by the `schemaLocation` of an include or import as written, or by the namespace of an import. Relative paths resolve against the current directory. |
| `bigint`                   | `boolean`                                         | `false`         | Read `xs:integer`, `xs:long` and the other big integer types as `bigint`.                                                                                                   |
| `ordered`                  | `readonly string[]`                               | —               | Complex types, or global elements with an anonymous complex type, whose children keep their order, in Clark notation: `{namespace}local`, or `local` in no namespace.       |
| `unsafeIgnoreDerivedTypes` | `boolean`                                         | `false`         | Give no element of a complex type other than `xs:anyType` any `types`, so values have no `type`, as in xenever 0.2.0.                                                       |

`path` is relative to the current directory. Files are only read from local paths, and nothing is fetched, so a `schemaLocation` that is a URL needs a `catalog` entry.

A DOCTYPE in an XSD, as the schema of XML Signature has, is skipped: nothing in it is read, expanded or fetched. When it declares what would change the schema, loading fails: with `XeneverUnsupportedError` for a parameter entity reference, or a default for an attribute other than a namespace declaration, and with `XeneverInvalidSchemaError` where the schema refers to an entity it declares.

**Returns** `Promise<XsdSchemaSet>`: `{ elements, types }`, in document order, the file loaded first and then the files it includes and imports, depth first. `elements` are `XsdElement`s, and `types` are `XsdNamedType`s, `{ name, namespace?, type }`.

**Rejects** with:

- `XeneverLoadError` when a file can't be read, or a `schemaLocation` is a URL without a catalog entry.
- `XeneverInvalidSchemaError` when a file isn't a valid XSD.
- `XeneverUnsupportedError` when a file uses a construct outside the supported subset, such as `xs:redefine`. The [README](https://github.com/JacobLey/leyman/blob/main/apps/xenever/README.md#limits) lists them.
- `XeneverOptionError` when `ordered` names something that isn't a complex type with child elements, or a global element with one.

```ts
declare const xml: string;
// ---cut---
import { parse } from 'xenever';
import { loadXsd } from 'xenever/xsd';

const { elements } = await loadXsd('schemas/order.xsd', {
    catalog: { 'https://example.com/common.xsd': 'schemas/common.xsd' },
});
const order = parse(xml, elements[0]!);
//    ^?
```

### `generate(set)`

Returns the TypeScript for a schema set, as `{ text }`, without touching the disk: for each named type, a TypeScript type of its value and a const of the same name built with the `x` builders, and for each global element a const ready for `parse`, annotated with the type of its value. The text isn't formatted. The same schema set always gives the same text.

An anonymous type used in more than one place gets a name of its own, from the first element or attribute that has it. So do the lists of types and declarations that several elements or wildcards share.

```ts
import { generate, loadXsd } from 'xenever/xsd';

const { text } = generate(await loadXsd('schemas/order.xsd'));
```

### `xeneverFile(input, options?)`

Loads an XSD, generates its TypeScript, formats it with the project's Biome or Prettier when it has one, and fails if the file at `output` is out of date. With `check: false`, it writes the file instead. This is what the CLI runs.

| Option                                          | Type                     | Default                          | Description                                                                                                                                    |
| ----------------------------------------------- | ------------------------ | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `output`                                        | `string`                 | the input path, with `.ts`       | Path of the TypeScript file to write, relative to `cwd`.                                                                                       |
| `cwd`                                           | `string \| URL`          | `process.cwd()`                  | Directory that `input`, `output`, `manifest` and `catalog` paths resolve from.                                                                 |
| `check`                                         | `boolean`                | `true`, or `false` with `dryRun` | Fail if the file is out of date, rather than write it. It is only written with `false`.                                                        |
| `dryRun`                                        | `boolean`                | `false`                          | Don't write the file, nor fail if it is out of date, unless `check` is `true`. `updated` says whether it would change.                         |
| `signed`                                        | `boolean`                | `false`                          | Sign the file with [generated-signature](/packages/generated-signature/), and refuse to overwrite it once it is edited, or if it isn't signed. |
| `force`                                         | `boolean`                | `false`                          | With `signed` or `manifest`, overwrite the file even if it was edited.                                                                         |
| `manifest`                                      | `string`                 | —                                | Path of a manifest to record the file in, with hashes of every XSD read, xenever's version and the options.                                    |
| `catalog`                                       | `Record<string, string>` | —                                | As `loadXsd`'s, with paths relative to `cwd`.                                                                                                  |
| `bigint`, `ordered`, `unsafeIgnoreDerivedTypes` |                          |                                  | As [`loadXsd`](#loadxsd-path-options)'s.                                                                                                       |

**Returns** `Promise<{ output: string; updated: boolean }>`: the absolute path of the file, and whether its content changed.

**Rejects** with the errors of `loadXsd` and `generate`, and with two errors from [populate-files](/packages/populate-files/reference/api#errors), which you import from `populate-files`: `PopulateFilesCheckError` when the file is out of date, unless `check` is `false`, and `PopulateFilesOwnershipError` with `signed` or `manifest` when the file was edited, or isn't signed or listed yet.

## CLI

```sh
xenever <input> [options]
```

Runs [`xeneverFile`](#xeneverfile-input-options) on the XSD at `input`, and logs the path of the file when it changed.

| Option                          | Default                                 | Description                                                                                                                              |
| ------------------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `-o`, `--output`                | input path with `.ts`                   | Path of the TypeScript file to write.                                                                                                    |
| `--write`                       | `false`                                 | Write the file. Without it, nothing is written, and a file that is out of date fails.                                                    |
| `--check`, `--ci`               | `true`, unless `--write` or `--dry-run` | Write nothing, and fail if the file is out of date. `--no-check` and `--no-ci` are the same as `--write`. Fails together with `--write`. |
| `--dry-run`                     | `false`                                 | Print the path of the file if it would change, without writing it or failing, unless `--check` is given.                                 |
| `--signed`                      | `false`                                 | Sign the file, and refuse to overwrite it if it was edited or isn't signed.                                                              |
| `--force`                       | `false`                                 | With `--signed` or `--manifest`, overwrite the file even if it was edited.                                                               |
| `--manifest`                    |                                         | Record the file, and hashes of every XSD read, in this manifest.                                                                         |
| `--bigint`                      | `false`                                 | Read the big integer types as `bigint`.                                                                                                  |
| `--ordered`                     |                                         | A complex type, or an element with an anonymous type, whose children keep their order, in Clark notation. Repeat for more.               |
| `--unsafe-ignore-derived-types` | `false`                                 | The `unsafeIgnoreDerivedTypes` option.                                                                                                   |
| `--catalog`                     |                                         | A local path for a `schemaLocation` or import namespace, as `<location>=<path>`. Repeat for more.                                        |
| `--cwd`                         | `.`                                     | Directory relative paths resolve from.                                                                                                   |

For one command, such as an npm script, that writes on your machine and checks in CI, add `--write` only when `CI` is empty. In a POSIX shell:

```sh
xenever schemas/order.xsd $(test -n "$CI" || echo --write)
```

An error caused by the input, such as an invalid XSD, a file that can't be read, an edited output or one that is out of date, prints what to do and the error behind it, without a stack trace, and exits with code 1.

## Types

The `x` namespace exports the types of the schema value and of what `parse` returns.

| Type                                                                                                             | What it is                                                                                                                                                                                        |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `x.Infer<T>`                                                                                                     | The value `parse` returns for an element declaration, or the value of a complex or simple type.                                                                                                   |
| `x.ElementOf<Key, Value>`                                                                                        | An element declaration with the key and value it has in `children`, to annotate an `x.lazy` getter.                                                                                               |
| `x.ComplexOf<Key, Value>`                                                                                        | A complex type with the `type` key and value it has where an element's `types` lists it, to annotate a `types` getter. `Key` is `never` for a type without a name.                                |
| `x.ElementSchema<Key, Value>`                                                                                    | `x.ElementOf<Key, Value>` that also implements Standard Schema with `Value` as its output. Generated files annotate each global element with it.                                                  |
| `x.ElementBuilt`, `x.BigInteger`, `x.List`, `x.Union`                                                            | What `x.element`, the big integer builders, `x.list` and `x.union` return. TypeScript names them in the declarations of a package that exports a schema.                                          |
| `x.Element`, `x.Attribute`, `x.ComplexType`, `x.SimpleType`, `x.AtomicType`, `x.Type`                            | Declarations and types.                                                                                                                                                                           |
| `x.Sequence`, `x.Choice`, `x.All`, `x.ModelGroup`, `x.Lazy`, `x.Any`, `x.Particle`, `x.Occurs`                   | Content models.                                                                                                                                                                                   |
| `x.AnyAttribute`, `x.NamespaceConstraint`                                                                        | Attribute wildcards, and the namespaces a wildcard allows.                                                                                                                                        |
| `x.KeyConstraint`, `x.UniqueConstraint`, `x.KeyrefConstraint`, `x.IdentityConstraint`, `x.IdentityName`          | Identity constraints, and the name a keyref's `refer` holds.                                                                                                                                      |
| `x.AtomicKind`, `x.SimpleTypeName`                                                                               | The `kind` of each built-in type, and the `name` and `namespace` of a simple type.                                                                                                                |
| `x.XmlNode`, `x.XmlText`, `x.XmlAttribute`                                                                       | What a wildcard keeps: an element as written, with `namespace`, `localName`, `attributes`, `children`, `inScopeNamespaces` and `location`; its text; and an attribute, with its normalized value. |
| `x.QNameValue`                                                                                                   | The value of a QName: `{ namespace, localName }`, with `namespace` `null` for no namespace.                                                                                                       |
| `x.NoProperties`                                                                                                 | The `attributes` of a type that declares none.                                                                                                                                                    |
| `x.ElementValue`, `x.ComplexValue`, `x.SimpleValue`, `x.ChildrenValue`, `x.OrderedChildrenValue`, `x.TypedValue` | The parts `x.Infer` is built from, for writing a value's type by hand.                                                                                                                            |

`xenever` also exports `XmlLocation`, `XmlErrorLocation`, `XsdLocation` and `SchemaErrorLocation`, the locations errors carry, and `xenever/xsd` exports `LoadXsdOptions`, `XeneverFileOptions`, `Generated`, `XsdSchemaSet`, `XsdElement` and `XsdNamedType`.

## Errors

Every error extends `XeneverError`, so one `instanceof` catches any of them.

| Error                       | Extends                | Thrown when                                                                                                                                                                                           |
| --------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `XeneverXmlError`           | `XeneverDocumentError` | The document isn't namespace-well-formed XML, such as a missing end tag or an undeclared prefix, has a DTD, or isn't of the encoding it says. The error behind it, if there is one, is the `cause`.   |
| `XeneverValidationError`    | `XeneverDocumentError` | The document is well-formed but doesn't match the schema, such as an unknown element, a missing attribute, a value of the wrong type, a duplicate `xs:ID` or a broken key.                            |
| `XeneverInvalidSchemaError` | `XeneverSchemaError`   | The schema value, or an XSD, breaks the XML Schema rules.                                                                                                                                             |
| `XeneverUnsupportedError`   | `XeneverSchemaError`   | The schema is valid but uses a construct xenever doesn't support, such as `xs:redefine` or a Unicode block escape in a pattern.                                                                       |
| `XeneverLoadError`          | `XeneverError`         | `loadXsd` or `xeneverFile` couldn't read a file, or met a remote `schemaLocation` with no catalog entry. Its `filePath` is the file, and the error from reading it, if there was one, is the `cause`. |
| `XeneverOptionError`        | `XeneverError`         | An option names something the schema doesn't have, or that can't take it, such as an `ordered` name that isn't a complex type with child elements.                                                    |

`XeneverDocumentError` and `XeneverSchemaError` are the abstract base classes of the two kinds:

- A document error has the `line`, `column` and `offset` of the problem in the XML text, and its `path`, such as `/order/item[2]/@sku`. Lines and columns are 1-based, and the offset is 0-based. Columns and offsets count UTF-16 code units, as JavaScript strings do.
- A schema error has a `path`. For a schema value it is a JSON Pointer into it, such as `/type/content/particles/0`. For an XSD it is the path to the construct in its file, such as `/xs:schema/xs:complexType[2]/xs:sequence`, and the error also has the `filePath`, `line` and `column`.

The location is repeated at the end of the message. A value from the document longer than 100 characters is quoted only up to there, followed by its length.
