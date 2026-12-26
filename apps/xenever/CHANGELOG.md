# xenever

## 0.8.2

### Patch Changes

- Updated dependencies [df6a09a]
- Updated dependencies [f8f567d]
- Updated dependencies [7b35b27]
- Updated dependencies [52ded8d]
- Updated dependencies [f8f567d]
- Updated dependencies [ed903da]
  - populate-files@3.1.0
  - generated-signature@0.5.0

## 0.8.1

### Patch Changes

- dcbfb04: Loading an XSD no longer takes the square of its number of types. To find which types an `xsi:type` may select, every element's type was compared with every other type. An XSD of 3,000 types that took 1 to 2.5 seconds now takes under half a second.
- Updated dependencies [98e5f5e]
  - entry-script@4.4.1

## 0.8.0

### Minor Changes

- 29a1099: xenever only writes its output file with the new `--write` flag. A command without it used to write on your machine. It now writes nothing there, and fails if the file is out of date, with a message that ends with how to write it. Add `--write`:
  
  ```sh
  xenever schemas/order.xsd --write
  ```
  
  `xeneverFile` only writes with `check: false`. It used to write unless `check` was `true`, in CI too, and now rejects with a `PopulateFilesCheckError` when the file is out of date.
  
  The command used to check in CI and write anywhere else, so it did different things on different machines. It now checks everywhere. In CI, a command without a flag still checks, and `--no-check` and `--no-ci` still write. The exception is `--dry-run` without `--check`, which used to check in CI and now prints the path of a file it would change and passes. `--write` fails together with `--check` or `--ci`.
  
  For one command that writes on your machine and checks in CI, end it with `$(test -n "$CI" || echo --write)` in a POSIX shell.

### Patch Changes

- Updated dependencies [a1e91bd]
- Updated dependencies [80994fe]
- Updated dependencies [672457c]
- Updated dependencies [0af602e]
- Updated dependencies [cd567d3]
  - populate-files@3.0.0
  - parse-cwd@2.1.7

## 0.7.0

### Minor Changes

- 9dffdc3: `parseNode(node, element)` reads an element a wildcard kept as an `x.XmlNode` against its declaration, and returns a typed value, as `parse` does for a document. Until now the payload of an envelope, such as a SOAP body, could be validated but only read untyped.
  
  An `x.XmlNode` now has a `location`: the `line`, `column` and `offset` of its start tag, and its `path`. Values compared with a whole node in tests need it too.
- 4fa37f2: Schemas of real size generate a TypeScript file that is about as large as they are, and that TypeScript can check. A type or list used in several places was printed in each of them, one inside another, so an XSD of 13 elements that hold each other gave a file of 1.1 MB, and 40 ran out of memory. The same two now give 17 KB and 130 KB.
  
  - An anonymous type used in more than one place, such as that of a global element others refer to, gets a type and a const of its own, named after the first element or attribute that has it. An anonymous type that contains itself through a named group no longer throws `XeneverUnsupportedError`.
  - So do the types derived from one (`derivedFromBase`, and `AnyBase` for the value), and the types and declarations wildcards validate against.
  - The const of each complex type is annotated with `x.ComplexOf`, whose value `x.Infer` now reads. Its key is `never` for a type without a name.
  - Choices beside each other multiply: ten of three branches gave a file of 29 MB. Past 64 combinations, the value of a content model is now one object in which every key a choice may leave out is optional, in generated files and in `x.Infer` alike. A single choice of more than 64 branches is one too.
  - Types may nest as deep as a schema likes. A chain of 800 types overflowed the stack, in `loadXsd` and in `parse`.
  
  Regenerate your files to get the new output.
- a6f4d32: An XSD may have a DOCTYPE, as the W3C's schema of XML Signature does, which SAML and WS-Security schemas import. It is skipped, and nothing in it is read, expanded or fetched. What would then change the meaning of the schema fails: a reference to an entity it declares, a parameter entity reference, and a default for any attribute but a namespace declaration. Documents with a DOCTYPE are rejected as before.
- be6e778: XSDs are read in the encoding they are written in: by their byte order mark, else by the encoding their XML declaration names, else as UTF-8. They were always read as UTF-8, so a name or enumeration value with an accent in an ISO-8859-1 file was silently generated with a replacement character. Bytes that aren't of the encoding now throw `XeneverInvalidSchemaError`. The `readFile` option of `loadXsd` may return bytes too.
  
  The new `decodeXml(bytes)` does the same for documents: `parse(decodeXml(await readFile('order.xml')), order)`.
  
  The message of an error in the XML of an XSD no longer starts with "The schema is not well-formed XML:", which the rest of it says.

### Patch Changes

- 67ba4f7: Start the README's commands with `npx`, as a CLI installed in a project isn't on the shell's path.
- ead0eb3: Matching a value against a `pattern` takes time in proportion to its length, whatever the pattern. Patterns were matched by JavaScript regular expressions, which backtrack: `([a-zA-Z0-9]+)*` took 3 seconds to reject 28 letters and a `!`, and twice as long for every letter more. They are now matched as the content of elements is, reading each character once. That costs more for a simple pattern, about 20 to 30 ns a character where the regular expression took 1.5 to 3, so 0.03 ms for a value of 1,000 characters.
- ddd24d1: Comparing a time or duration with an enumerated, fixed or key value takes time in proportion to its digits. One with 100,000 zeros as fraction digits took over 4 seconds.
- 8f0e166: Reading a document takes time in proportion to its size however many namespaces it declares. Each declaration copied all of those in scope, so 16,000 of them, a document of 320 KB, took over 5 seconds. The `inScopeNamespaces` of an `XmlNode` is now built when it is first read, so it is a getter, still enumerable, and `JSON.stringify` still includes it.
- 5eaf37a: A project with `declaration: true` can export a schema. TypeScript failed with "The inferred type of 'order' cannot be named", for generated files too, because `x` didn't export the types some builders return: `x.ElementBuilt`, `x.BigInteger`, `x.List` and `x.Union`.
- 8f0e166: Collapsing whitespace removes only what XML calls whitespace: spaces, tabs and line breaks. A no-break space, a byte order mark and the other characters JavaScript's `trim` removes were dropped from both ends of a value, so `&#xA0;5` read as the `xs:int` 5. It is now invalid, and an `xs:token` keeps them.
- 950ceda: The `xenever` command prints what is wrong rather than a stack trace for a `--cwd` that doesn't exist (`Invalid --cwd`), a `--manifest` file that isn't a valid manifest (`Invalid --manifest`), and an output or manifest path that can't be read or written, such as a directory.
- fcac785: Generated files hold only what the generator writes, whatever names the XSD uses. A target namespace containing `*/` ended the comment it was printed in, and the rest of it ran as code. A type named `number` shadowed the global `Number`, which infinite facets are read from. A prefix named `__proto__` lost its namespace.
  
  `parse` also keeps an attribute or element declared with the name `__proto__`, which replaced the prototype of `attributes` or `children` instead of being a property of it.
- 8f0e166: `parse` throws a `TypeError` that says what to do when given something other than a string, such as a `Buffer`. Error messages quote at most the first 100 characters of a value, followed by its length, where a value of 5 MB made a message of 5 MB.
- 55010d0: A schema no longer keeps more in memory the more documents it reads. It remembered every element name it met, those of documents it rejected and those a wildcard matched among them, and every order the children of an `xs:all` came in, so an application reading documents from outside grew with what they sent: 300,000 unknown names took 80 MB. What it remembers now depends on the schema, with a bound on the rest.
  
  The first document of a schema with a long `xs:sequence` of optional elements is read much sooner: 1,000 of them take about 40 ms rather than seconds.
- 5eaf37a: A sequence, choice or `xs:all` of more than 22 elements type-checks, whether its schema is generated or written with the builders. TypeScript failed on one with "Type instantiation is excessively deep and possibly infinite", so the file generated for a Maven POM or a UBL invoice couldn't be compiled. Models of 500 elements now compile, and smaller ones take TypeScript less work than before.
- Updated dependencies [90c7975]
- Updated dependencies [7544026]
- Updated dependencies [ddcc6e2]
- Updated dependencies [cc01ec2]
- Updated dependencies [32886fc]
- Updated dependencies [d753bd7]
- Updated dependencies [32886fc]
- Updated dependencies [8811a78]
- Updated dependencies [611118b]
- Updated dependencies [725e28b]
- Updated dependencies [611118b]
- Updated dependencies [725e28b]
  - populate-files@2.1.4
  - generated-signature@0.4.0
  - format-file@2.2.0
  - parse-cwd@2.1.6
  - entry-script@4.4.0

## 0.6.1

### Patch Changes

- 492312f: Update dependencies: ci-info@4.5.0, fast-equals@6.4.3, ignore@7.0.17, semver@7.8.6, yargs@18.2.1
- Updated dependencies [492312f]
  - populate-files@2.1.3

## 0.6.0

### Minor Changes

- cbf1a5e: Support enumerations of binary values, QNames and unions, and of lists of them, which threw `XeneverUnsupportedError`. They compare values rather than text, so they don't narrow the value's type: a binary value matches by its octets (`0a` matches an enumerated `0A`), a QName by namespace name and local name, and a union value in the value space of the member that reads it, so the int `1` and the float `1.0` never match while the int `1` and the decimal `1.0` do. A QName in an enumeration resolves against the type's new `namespaces` facet (prefix to namespace name, `''` for the default namespace), as a `default` does against its declaration's `namespaces`: `x.qname({ enumeration: ['p:item'], namespaces: { p: 'urn:shop' } })`. A `namespaces` facet without an `enumeration` binds nothing, so throws `XeneverInvalidSchemaError`. `loadXsd` and the CLI fill it in from the namespaces in scope where each value is written, and throw `XeneverUnsupportedError` for enumeration values of one restriction that bind one prefix to different namespaces.
- 3d627e9: A lax wildcard validates an element it has no declaration for, and no `xsi:type`, as `xs:anyType`, as XSD's lax assessment does, so the declared elements and attributes inside it are validated, however deep and whatever namespaces the wildcard allows. So is an element a wildcard matches whose `xsi:type` names `xs:anyType`. Both left what the element held unvalidated, so a document XSD rejects could parse. Element wildcards take the new `anyType` option, a function returning `xs:anyType`, which `loadXsd` and the CLI fill in; generated files now declare `xs:anyType` once, as the const `AnyType`. Without `anyType`, such an element and its content stay unvalidated.
  
  A wildcard with `processContents: 'skip'` validates nothing, so it throws `XeneverInvalidSchemaError` if given `declarations` (element or attribute wildcard), `types` or `anyType`, where it ignored them. `loadXsd` never gives a skip wildcard any of them.
- 4669046: Accept the length facets (`length`, `minLength` and `maxLength`) on QNames, which threw `XeneverUnsupportedError`. Every value passes them, as XSD 1.0 deprecates them there and makes any QName facet-valid ([Part 2 §4.3.1.3](https://www.w3.org/TR/xmlschema-2/#cvc-length-valid)). Their values are still checked: `length` can't be combined with `minLength` or `maxLength`, and in an XSD a restriction can't loosen its base's.

### Patch Changes

- a315924: An anonymous `xs:restriction` with no facets is a type of its own, as in XSD, rather than its base built-in type: `loadXsd` gives it empty `facets` (generated files print `x.string({})` or `x.integer({})`), and a simple type with empty `facets` has no name. The big integer builders keep empty facets as the others do, so `x.integer({})` has no name, where it was `xs:integer`; options of only `bigint`, as in `x.integer({ bigint: true })`, still give the built-in type. So an `xsi:type` naming the base, or a built-in type derived from it, on an element of that type, or on one of a union with it as a member, is rejected, where it was accepted.
- cac436a: A complex type named `anyType` in the XML Schema namespace without the shape XSD 1.0 gives `xs:anyType` (not abstract, `mixed: true`, a lax attribute wildcard as its only attribute, and a sequence of one lax element wildcard with `minOccurs: 0` and `maxOccurs: 'unbounded'`, neither wildcard limited to namespaces) throws `XeneverInvalidSchemaError`, as a schema of the XML Schema namespace that defines `anyType` otherwise does in `loadXsd`. An abstract one, which failed every element it was given, now throws when the schema is first used. `parse` reads such a type as `xs:anyType`, so an element of it with an `xsi:type` was validated as the type named, then read back without its text or elements.
- 98a7132: An element of a complex type whose `types` getter returns a list of the whole `x.ComplexType` or `x.Type`, such as one typed `x.Type[]`, now infers that its value may be read as any type, with a `string` as `type` and loose attributes and content, besides the members of the specific types it lists. Before, a getter typed `x.Type[]` gave no `type`, and one typed `x.ComplexType[]` only the declared type's, though `parse` returns the name of whichever type the document chose. A getter whose type is inferred, or annotated with a tuple as generated files are, keeps the union of literal names. An element whose type is known only as `x.ComplexType` now infers loose attributes and content too, rather than none.
- a315924: `xsi:nil` on an element a wildcard matches without a declaration is ignored, as XSD gives it a meaning only with an element declaration. It threw that the element is not nillable; the element is now validated as the type its `xsi:type` names, or as `xs:anyType`.
- f3b2647: A `fixed` value of a union type is compared in the value space of the member type that reads it, as XSD compares values. Two values read by members of different primitive types are never equal: with `x.union([x.int(), x.float()])` and `fixed: '1'`, the float `1.0` no longer matches the int `1`, while a value an int member reads still matches a `fixed` value a decimal member reads, as in `x.union([x.int({ maxInclusive: 5 }), x.decimal()])`.
  
  Durations are equal in identity constraints, `fixed` values and enumerations when their months and their seconds are, as XSD 1.1 defines and libxml2 compares them: `P1Y` and `P12M` are one value in a key, while `P1Y` and `P365D` stay distinct, as do `P400Y` and `P146097D`, and an enumerated `P11M` no longer matches `P10M31D`.
- 241c3bc: Document in the README the value of a QName (`{ namespace, localName }`) and of binary types, when two durations are equal, that `parse` returns `unknown` for an element `loadXsd` loaded, and, for the CLI, the `--cwd` option, that `--manifest` refuses to overwrite an edited or unlisted file without `--force`, and that the file is formatted with the project's Biome or Prettier. `xeneverFile`'s result and its check error are documented too.
- 1bb4a59: A schema whose target namespace is the XML Schema namespace throws `XeneverUnsupportedError` when it defines a built-in type other than `anyType`, as the normative schema for schemas does, since redefining built-in types isn't supported. It throws `XeneverInvalidSchemaError` when it defines `anyType` with other content than the built-in type's, or with a `final` or `block` of its own, as every schema already has `xs:anyType` and XSD forbids two type definitions of one name. It loaded a second type of that name, which an `xsi:type` could select instead of the built-in one.
- 1bb4a59: A schema whose target namespace is the XML Schema namespace loads when it defines `anyType` with exactly the built-in type's content (mixed, with a lax wildcard of any element and a lax wildcard of any attribute), which then is `xs:anyType`. It threw `XeneverInvalidSchemaError` saying the type was listed twice. Types such a schema defines besides the built-in ones can be referred to, where they threw that they are not built-in types, and an `xs:import` of the XML Schema namespace from a local file or a catalog entry loads that file like any other, where it was skipped. An import from a remote location without a catalog entry, the normative schema for schemas, is still skipped, as its types are built in.
- Updated dependencies [027d356]
- Updated dependencies [6951abc]
  - populate-files@2.1.2

## 0.5.0

### Minor Changes

- ead68b6: `xsi:type` naming another type on an element of `xs:anyType` is supported, where it threw `XeneverUnsupportedError`. The element is validated as the type named, and its value stays untyped, as it reads without `xsi:type`: what the type named validated isn't validated again by the global declarations its wildcards have. It may name any built-in type, unless the element has `blockBuiltins: true`, and any type its `types` lists, simple or complex. `loadXsd` gives an element of `xs:anyType` every named type that isn't abstract as its `types`, leaving out those its `block` rules out.
- d83e343: `xsi:type` on an element of a simple type is supported, where it threw `XeneverUnsupportedError`. The element is validated as the type named, and read as its own type, so its value keeps its shape. It may name the element's own type, a built-in type derived from it (such as `xs:token` on an element of `xs:string`), or one of its `types`: named simple types derived from it, and named complex types with `text` that extend it with attributes. `blockBuiltins: true` rules out the built-in types, as XSD's `block="restriction"` does.
  
  Simple types have a `name` and `namespace` for `xsi:type` to name them by, which the new `x.named` builder gives. A simple type with neither a name nor facets is the built-in type of its kind, so `x.int()` is `xs:int`. `loadXsd` names each global simple type, `xs:anySimpleType` and the built-in list types, and gives an element of a simple type the named types derived from it as its `types`, and `blockBuiltins` when its `block` lists `restriction`. Generated files name their simple types with `x.named`.
  
  `unsafeIgnoreDerivedTypes` leaves out only the `types` of elements of complex types, as those of simple types never change a value's shape.
- 32c4a9b: `xsi:type` on an element a lax or strict wildcard matched without a declaration is supported, where it threw `XeneverUnsupportedError`. The element is validated as the type named, which satisfies even a strict wildcard, and is kept as an `XmlNode` all the same. It may name one of the wildcard's new `types`, or a built-in type, and `xs:anyType` validates nothing. `loadXsd` gives each lax or strict wildcard the schema set's named types that aren't abstract as its `types`. No document makes `parse` throw `XeneverUnsupportedError` any more.

### Patch Changes

- c892bfe: A schema value that failed to compile throws again when parsed again, where an element declaration inside it was kept half compiled and the next `parse` threw a `TypeError`.
- 1fbc6e3: The README shows how to write `xs:anyType` with the builders, since `parse` knows it by its name alone, says that Standard Schema's `validate` returns a document's problems as issues but throws a schema value's errors, and lists the fields of schema errors and the `XeneverDocumentError` and `XeneverSchemaError` base classes. `XeneverUnsupportedError`'s JSDoc no longer gives substitution groups, which are supported, as its example, and the schema IR's JSDoc lists `types` among its getters.
- 4144ba3: The README's `loadXsd` example passes `elements[0]`, which is possibly `undefined` under `noUncheckedIndexedAccess`, to `parse`; it now passes `elements[0]!`.
- 46bec35: `package.json` `types` names the declaration file (`.d.ts`), rather than the JavaScript file beside it. TypeScript resolved both to the same declarations, so nothing changes for consumers.
- Updated dependencies [5093e4b]
- Updated dependencies [34563a8]
- Updated dependencies [e592faa]
- Updated dependencies [807b5f9]
- Updated dependencies [957e121]
- Updated dependencies [4eacba9]
- Updated dependencies [05047cd]
- Updated dependencies [f9ac922]
- Updated dependencies [5710406]
- Updated dependencies [103161c]
- Updated dependencies [46bec35]
  - entry-script@4.3.1
  - format-file@2.1.1
  - generated-signature@0.3.5
  - parse-cwd@2.1.5
  - populate-files@2.1.1

## 0.4.1

### Patch Changes

- 4de8746: - The CLI prints a failure the user caused (an invalid XSD, an unreadable file, an edited output, a bad `--catalog` or `--ordered`, a failed `--ci` check) without a stack trace, and exits with code 1.
  - An `ordered` name matching no complex type with child elements throws `XeneverOptionError` rather than a `TypeError`, and suggests names with the same local name.
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
- Updated dependencies [4de8746]
  - entry-script@4.3.0
  - format-file@2.1.0
  - generated-signature@0.3.4
  - parse-cwd@2.1.4
  - populate-files@2.1.0

## 0.4.0

### Minor Changes

- df0c15d: Support `default` and `fixed` on an element with mixed content, which `loadXsd` and the CLI used to reject with `XeneverUnsupportedError`. The content must be able to be empty, or the schema is invalid. An empty element reads as a list of one `#text` entry holding the value, and with `fixed` the element may have no child elements and its text must be the value exactly, compared as written. An element with a `default` or `fixed` may now list types without `text` in `types`: an empty element read as one is checked as though it held the value as text, so it is invalid unless the type can hold it (mixed content, or whitespace in content that allows only elements).
  
  Support wildcards that allow no namespace. `namespace: []` on `x.any` or `x.anyAttribute`, which was an invalid schema, now allows nothing: an element wildcard never matches, and an attribute wildcard allows no undeclared attribute. `loadXsd` and the CLI write an XSD wildcard with an empty `namespace` list, or attribute wildcards with nothing in common, this way instead of throwing `XeneverUnsupportedError`.
- ac29b42: Support `default` and `fixed` values of types that may be a QName. Element and attribute declarations take a new `namespaces` option, the prefixes their `default` or `fixed` may use (prefix to namespace name, `''` for the default namespace), and a QName in the value resolves against it rather than against the document. A `fixed` QName is compared by namespace name and local name, whatever prefix the document writes it with, and a prefix `namespaces` doesn't bind is a `XeneverInvalidSchemaError`. `loadXsd` and the CLI fill `namespaces` in from the namespaces in scope where the value is written, instead of throwing `XeneverUnsupportedError`. They also now compare the fixed value of an attribute reference with its declaration's as values, as they already did for a restriction, so `fixed="01"` keeps an integer attribute fixed to `1`.

### Patch Changes

- 7e5c32f: Elements nested deeper than 256 are now caught by parse-xml's own depth limit instead of a separate scan of the document. The `XeneverXmlError` keeps its message and location, now has parse-xml's error as its `cause`, and a document with an earlier well-formedness error reports that one first.
- 85b7a2e: `loadXsd` and the CLI reject four more invalid schemas with `XeneverInvalidSchemaError`, as XML Schema requires: an `xml:lang` on an XSD element that is neither a language nor empty (such as `xml:lang=" "` on `xs:documentation`), a local attribute qualified by the `xsi` namespace, a `mixed` extension of an element-only type that adds no particle, and facets in a simple content restriction whose base type's text is `xs:anySimpleType`.
- 5137376: Update dependencies: @rgrove/parse-xml@5.2.0. An XML declaration with no whitespace before `standalone`, or with an empty or incomplete `encoding` or `standalone`, is now a `XeneverXmlError`, as XML 1.0 requires, and text with many carriage returns no longer parses in quadratic time.

## 0.3.0

### Minor Changes

- a802073: Support `xsi:type` and abstract types. A complex type takes a `name`, `namespace`, `key` and `abstract`, and an element a `types` option: the named complex types an `xsi:type` in the document may give it besides its own. Such an element's value has a `type`, the name of the type it was read as, and is typed as a union over them in `x.Infer` and in generated types; `x.ComplexOf` annotates the getter where a type holds an element it may be the type of. An element's `default` and `fixed` are read, and compared, as the type selected reads them, so each of its `types` needs `text`. An `xsi:type` naming a type the element doesn't list is a `XeneverValidationError`, and an element of an abstract type needs one. `loadXsd` and the CLI name every global complex type, read `abstract` instead of throwing `XeneverUnsupportedError`, and give each element the types derived from its own, honouring `block`. Elements whose type nothing derives from keep their shape; generated files gain the `name` of each named type. `xsi:type` on an element of a simple type, or naming another type on an element of `xs:anyType`, is still unsupported.
- f129fa5: Support substitution groups and abstract elements. `loadXsd` and the CLI turn a reference to the head of a substitution group into a choice of the head and the members that may stand for it, honouring `abstract`, `block` and `final`, instead of throwing `XeneverUnsupportedError`. Each member keeps its own key in `children`. An element declaration takes a new `abstract` option: such an element is an error as the root and matches nothing in a content model, and its value's type is `never`. A reference inside `xs:all` to a head with members is still unsupported.
- 83b14dd: Support identity constraints. `x.key`, `x.unique` and `x.keyref` build them, for an element's new `identity` option, and `loadXsd` and the CLI read `xs:key`, `xs:unique` and `xs:keyref` instead of throwing `XeneverUnsupportedError`. Values are compared by their type, so `01` and `1` are the same `xs:int`, and keyrefs match keys of the same element or its descendants, as XSD's node tables do. A selector or field outside the XPath subset XSD allows, or with an unbound prefix, is a `XeneverInvalidSchemaError`, and so, when `parse` first compiles a root, are two different constraints of one name among the elements it may hold, and a keyref whose `refer` names no key or unique among them with as many fields. Schemas without constraints parse as fast as before.
- 0f02347: Breaking: `loadXsd` and the CLI now give an element whose named complex type has types derived from it in the XSD those types as its `types`. Its value gains `type`, the name of the type it was read as, and its generated type becomes a union over them. Elements whose type nothing derives from keep their shape. To keep the shapes of 0.2.0, pass `unsafeIgnoreDerivedTypes: true` to `loadXsd` or `xeneverFile`, or `--unsafe-ignore-derived-types` to the CLI: elements then get no `types`, and an `xsi:type` may name only the element's own type. Either way, generated files and the loaded schema now give each named complex type its `name` and `namespace`. That changes the TypeScript type of the generated schema consts, not of the values `parse` returns, and lets an `xsi:type` name the element's own type, which 0.2.0 rejected as unsupported.

## 0.2.0

### Minor Changes

- 887057d: The CLI's check flag is now `--ci`, as in barrelify, load-populate-files and nx-lifecycle, with `--check` kept as an alias. Both, and `--no-ci`/`--no-check`, work as before.

### Patch Changes

- Updated dependencies [7951a62]
- Updated dependencies [76a52d7]
- Updated dependencies [ff005f4]
- Updated dependencies [61f7f7d]
- Updated dependencies [b250760]
- Updated dependencies [d3786ed]
- Updated dependencies [d3462ff]
  - format-file@2.0.0
  - generated-signature@0.3.3
  - parse-cwd@2.1.3
  - populate-files@2.0.0

## 0.1.0

### Minor Changes

- a62dafe: First release. `parse` checks an XML document against a schema built with the `x` builders and returns a value typed by it, and `xenever/xsd` with the `xenever` CLI generates those builders from an XSD.
