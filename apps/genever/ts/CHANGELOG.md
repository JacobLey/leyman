# genever

## 0.14.1

### Patch Changes

- Updated dependencies [df6a09a]
- Updated dependencies [f8f567d]
- Updated dependencies [7b35b27]
- Updated dependencies [52ded8d]
- Updated dependencies [f8f567d]
- Updated dependencies [ed903da]
  - populate-files@3.1.0
  - generated-signature@0.5.0

## 0.14.0

### Minor Changes

- b87da23: genever only writes its output file with the new `--write` flag. A command without it used to write on your machine. It now writes nothing there, and fails if the file is out of date, with a message that ends with how to write it. Add `--write`:
  
  ```sh
  genever user.json --name User --write
  ```
  
  `geneverFile` only writes with `check: false`. It used to write unless `check` was `true`, in CI too, and now rejects with a `PopulateFilesCheckError` when the file is out of date.
  
  The command used to check in CI and write anywhere else, so it did different things on different machines. It now checks everywhere. In CI, a command without a flag still checks, and `--no-ci` still writes. The exception is `--dry-run` without `--ci`, which used to check in CI and now prints the path of a file it would change and passes. `--check` is another name for `--ci`, and `--write` fails together with either. `--output -` still prints the types.
  
  For one command that writes on your machine and checks in CI, end it with `$(test -n "$CI" || echo --write)` in a POSIX shell.

### Patch Changes

- Updated dependencies [a1e91bd]
- Updated dependencies [80994fe]
- Updated dependencies [672457c]
- Updated dependencies [0af602e]
- Updated dependencies [cd567d3]
  - populate-files@3.0.0
  - parse-cwd@2.1.7

## 0.13.0

### Minor Changes

- 0907c55: A `required` property may be declared by any schema of the same value. Strict mode refused `{ "allOf": [{ "$ref": "#/components/schemas/Base" }, { "type": "object", "required": ["id"] }] }`, the usual way to tighten a base type, as `id` isn't in the member's own `properties`. A `$ref`, a member of `allOf`, `anyOf` or `oneOf`, a pattern of `patternProperties` and an `additionalProperties` schema now count too. A key nothing declares still fails.
  
  A schema without a `type` has that of the `$ref` or `allOf` beside it, so the member above needs no `"type": "object"`.
  
  `{ "additionalProperties": { "type": "string" }, "required": ["a"] }` types `a` as `string` rather than `unknown`, and with `openObjects`, an object of only `dependentRequired` or `dependentSchemas` accepts any other keys.
- bb174b2: Strict mode reports every mistake in one run, rather than the first. `GeneverStrictModeError` has them all as `violations`, and its message lists up to 20. Its constructor takes the violations.
  
  `--allow-keyword markdownDescription` (or `allowKeywords: ['markdownDescription']`) allows an unknown keyword, once for each, so a schema with an editor's own keywords doesn't need `--no-strict`.
  
  `--fetch-host example.com schema.json` no longer reads `schema.json` as another host.
- 9b30832: genever only overwrites its own files. `genever config.json` replaced a hand-written `config.ts` beside it. An output with content genever didn't write now fails with a `PopulateFilesOwnershipError`, unless `--force` (or `force: true`). An output that is the input, or a file it references, always fails, with a `GeneverOutputError`.
  
  `genever schema.json -o -` prints the types, and writes nothing.
- f20c33f: `OperationInput`, `OperationResult` and `OperationRequest` have the body of any JSON media type: `application/json` with parameters, such as `; charset=utf-8`, and those with a `+json` suffix, such as `application/problem+json` and `application/vnd.api+json`. They only read `application/json`, so a problem response's `body` was `undefined`, and a required body of another type could be left out.
- 58a018b: In OpenAPI, a `discriminator`'s `mapping` narrows its union. Each `oneOf` or `anyOf` branch the `mapping` names gets the values mapped to it, as `Cat & { petType: "cat" }`, where its property is a plain `string`, or an `enum` with other values too. Checking `petType` then tells the branches apart.
  
  The result can be narrower than what a validator accepts, which no other type is: a `Cat` whose `petType` isn't a mapped value passes validation, as `discriminator` is only a hint to a validator, but isn't in the type. Nothing changes for a branch the `mapping` doesn't name, or in plain JSON Schema.
- 0907c55: `patternProperties` with a pattern that isn't a literal prefix, suffix or substring no longer rejects the object's other keys. TypeScript can only give such a pattern an index signature of every key, which then rejected each property of another type: `{ "properties": { "name": { "type": "string" } }, "patternProperties": { "^[a-z]+_id$": { "type": "integer" } }, "additionalProperties": false }` was `{ name?: string } & { [key: string]: number }`, which no object with a `name` is. The index signature now allows the values of every key: `string | number` here, and `unknown` without `additionalProperties`. A pattern of any key, such as `.*`, keeps its own type.
- b43ac92: OpenAPI's number formats (`{ "type": "integer", "format": "int64" }`, and `int32`, `float` and `double`) pass strict mode, which refused them, as `format` was only allowed on strings. So did most OpenAPI documents, starting with the Petstore example.
  
  OpenAPI 3.0's `nullable: true` follows its specification beside an `enum`. `{ "type": "string", "nullable": true, "enum": ["a", null] }` is `"a" | null`, where strict mode failed as `null` isn't a string. Without `null` in the `enum`, `null` isn't a valid value, so the type no longer includes it, and strict mode fails, as `nullable` has no effect.

### Patch Changes

- 950ceda: Three mistakes in the input print what is wrong rather than a stack trace. A `--cwd` that doesn't exist fails with `Invalid --cwd`, a `--manifest` file that isn't a valid manifest with `Invalid --manifest`, and a YAML document whose aliases multiply past the `yaml` package's limit throws a `GeneverUnsupportedError`, which was a `ReferenceError`.
- 9b30832: `--ci` with a `--manifest` no longer passes when the output was generated from another input. The manifest entry records the input's path, so an entry written by an earlier version is out of date once: run genever without `--ci` to update it.
- 5d61aad: Inputs that failed in a confusing way, or generated types that don't compile, now work or say what is wrong:
  
  - A definition whose name has a character TypeScript doesn't allow in one, such as `area²`, is left with those it does.
  - A JSON file that starts with a byte order mark is read.
  - A Swagger 2.0 document fails as not supported, rather than as a schema with an unknown keyword, or without strict mode, as the type `unknown`.
  - `openapi: 3.1` in YAML, a number, fails with what to write instead.
- 1008ef6: An object with `additionalProperties: true` (or `patternProperties`) keeps the keys of closed objects beside it when another part of the schema names them too. Strict mode said such a schema has no valid value, and with strict mode off the property was dropped, or the type was `never`. For example, a base schema with `additionalProperties: true` and an `anyOf` of closed branches, extended by an `allOf` member that requires a key of one branch.
- e1bdcdb: Security fix: a schema loaded from a URL can no longer read files on your machine. A `file:` `$ref` in one was followed, so whoever served the schema could choose files to have written into the generated types, which are then committed or published. Any JSON or YAML file that reads as a schema was in reach. A `file:` `$ref` or `$id` in a schema from a URL now fails with a `GeneverLoadError`.
- 00b875b: Without strict mode, definitions that refer to each other through `anyOf` no longer take exponentially long. Ten of them did not finish in minutes, and now take a second or so.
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

## 0.12.3

### Patch Changes

- 492312f: Update dependencies: ci-info@4.5.0, fast-equals@6.4.3, ignore@7.0.17, semver@7.8.6, yargs@18.2.1
- Updated dependencies [492312f]
  - populate-files@2.1.3

## 0.12.2

### Patch Changes

- d4cb545: A dependent (`dependentSchemas`, `dependentRequired` or `dependencies`) of an object that `additionalProperties` closes can't add a key the object rejects, as `additionalProperties` only reads the `properties` and `patternProperties` beside it (JSON Schema 2020-12 §10.3.2.3). So `{ "properties": { "foo2": {} }, "dependentSchemas": { "foo2": { "properties": { "bar": {} } } }, "additionalProperties": false }` is `{ foo2?: unknown } & ({ foo2?: never } | {})`, where it was `{ foo2?: unknown } & ({ foo2?: never } | { bar?: unknown })`, which accepted `{ foo2: 1, bar: 2 }`. A dependent that requires such a key makes its property `?: never`, which strict mode reports, as the property looks allowed: `{ "properties": { "a": {} }, "additionalProperties": false, "dependentRequired": { "a": ["b"] } }` fails with `Property "a" is never valid, as it requires "b", which the object doesn't allow`. The same goes for a `dependentRequired` (or draft 7 `dependencies` array) beside `unevaluatedProperties: false` (or `{ "not": {} }`) without `allOf` members or a `$ref`, whose keys it also allows. A `dependentSchemas` beside `unevaluatedProperties` leaves the object open, as it evaluates keys only for some values.
- 8823cb6: An object that `additionalProperties` closes, or a `const` or `enum` object, closes an intersection it is in to its own keys, as `additionalProperties` only reads the `properties` and `patternProperties` beside it (JSON Schema 2020-12 §10.3.2.3). The other members of an `allOf`, and the schema beside them, lose each property it doesn't allow, where they only lost the index signatures it had none of. So `{ "allOf": [{ "properties": { "a": { "type": "string" } }, "additionalProperties": false }, { "properties": { "b": { "type": "number" } } }] }` is `{ a?: string }`, where it was `{ a?: string } & { b?: number }`, which accepted `{ b: 1 }`. A part that requires such a key leaves no value: strict mode fails with `Required property "b" is never valid, as another part of the schema doesn't allow it`, and without it the type is `never`. An object closed by `unevaluatedProperties` keeps the properties of the members beside it, and once they are merged into it, closes an intersection it is in to them, so of `{ "properties": { "c": {} }, "allOf": [{ "properties": { "a": {} }, "unevaluatedProperties": false, "allOf": [{ "properties": { "b": {} } }] }] }`, `c` is never present.
- c6b85b0: Strict mode fails on `minProperties` more than the properties of an object closed by any `additionalProperties` no value is valid for, such as `{ "not": {} }`, or by `unevaluatedProperties: false` (or `{ "not": {} }`) without `allOf` members or a `$ref`, where it only recognised `additionalProperties: false`. Without strict mode, the type is `never`, as no value is valid. As whether the object is closed is known once its `propertyNames` and `additionalProperties` are read, a mistake in either is now reported first.
- e994c57: An intersection with a `$ref` is closed as any other: where a closed object, in the named type or beside it, changes a member, the named types are written out, as TypeScript has no closed object types for a reference to keep. So of `{ "$defs": { "A": { "properties": { "a": { "type": "string" } }, "additionalProperties": false } }, "allOf": [{ "$ref": "#/$defs/A" }, { "properties": { "b": { "type": "number" } } }] }`, the root is `{ a?: string }`, where it was `A & { b?: number }`, which accepted `{ b: 1 }`, and a named type beside a closed object loses its index signature, where it kept it. An intersection closing doesn't change keeps its names. A named type's property types are kept as they are in the copy, so a type that refers to itself is written out once, and a required key the closed object rejects makes the type `never` without a strict mode error. An object with no `additionalProperties`, which `openObjects` gives an index signature, no longer counts as closed.
- bbadf16: Document in the README that an optional `requestBody` needs `NonNullable` to look into, that a non-numeric response status (`default`, `2XX`) keeps `status === 200` from narrowing `OperationResult`'s `body`, that `additionalProperties: { "not": {} }` closes an intersection as `false` does, and that under `unevaluatedProperties` only a `dependentRequired` is narrowed to the keys it allows, as a `dependentSchemas` beside it leaves the object open.
- b59a9fc: An `additionalProperties` no value is valid for allows no other key, as `additionalProperties: false` does: `{ "not": {} }` (which JSON Schema defines to behave as `false`), `{ "not": true }`, or a schema whose keywords contradict each other. So `{ "properties": { "a": { "type": "string" } }, "required": ["a"], "additionalProperties": { "not": {} } }` is `{ a: string }`, where it was `{ a: string } & { [key: string]: string }`, which accepted `{ a: 'x', b: 'y' }`. This also applies to Juniper's `neverSchema()`, whose own type still gives other keys the properties' types.
- a5ba0e7: `unevaluatedProperties: { "not": {} }` (or `{ "not": true }`) closes an object as `unevaluatedProperties: false` does, as JSON Schema defines `false` to behave the same as `{ "not": {} }` (JSON Schema 2020-12 §4.3.2). So with `openObjects`, `{ "properties": { "a": { "type": "string" } }, "unevaluatedProperties": { "not": {} } }` is `{ a?: string }`, where it was `{ a?: string; [key: string]: unknown }`, and it closes an intersection it is in as `false` does. An `allOf` member or `$ref` target with an `additionalProperties` or `unevaluatedProperties` of `{ "not": {} }` no longer leaves `unevaluatedProperties: false` open, as a member with `false` already didn't.
- db04bf8: The keywords JSON Schema added in 2019-09 and 2020-12 (`dependentRequired`, `dependentSchemas`, `prefixItems`, `minContains`, `maxContains`, `unevaluatedProperties` and `unevaluatedItems`) are ignored in a schema whose `$schema` is draft-04, draft-06 or draft-07, or inside one, and in OpenAPI 3.0, as validators of those dialects ignore them. So `{ "$schema": "http://json-schema.org/draft-07/schema#", "type": "object", "properties": { "a": { "type": "string" } }, "unevaluatedProperties": false, "minProperties": 2 }` is `{ a?: string }` (with `openObjects`, `{ a?: string; [key: string]: unknown }`), where it was `never`, though a draft-07 validator accepts `{ "a": "x", "b": "y" }`. Strict mode fails on each as an unknown keyword, as it does on `nullable` outside OpenAPI 3.0.
- 3a135e7: The keywords beside a `$ref` are ignored in a schema whose `$schema` is draft-04, draft-06 or draft-07, or inside one, and in OpenAPI 3.0, as the `$ref` replaces the whole schema in those dialects ([draft-07 §8.3](https://json-schema.org/draft-07/draft-handrews-json-schema-01#rfc.section.8.3), [OpenAPI 3.0.3 Reference Object](https://spec.openapis.org/oas/v3.0.3#reference-object)). So of `{ "$schema": "http://json-schema.org/draft-07/schema#", "properties": { "a": { "$ref": "#/definitions/N", "type": "string" } }, "definitions": { "N": { "type": "number" } } }`, `a` is `N`, where it was `never`, though a draft-07 validator accepts `{ "a": 1 }`. In OpenAPI 3.0, `nullable: true` beside a `$ref` no longer adds `null`, as validators ignore it there too; `{ "allOf": [{ "$ref": "#/components/schemas/A" }], "nullable": true }` is still `A | null`. Strict mode fails on each such keyword, as in `Keyword "maxLength" beside "$ref" is ignored in draft-07`, but not on annotations, keywords starting with `x-`, or those that name the schema or hold others (`$schema`, `$id`, `$comment`, `definitions`, `$defs`), as ignoring them changes nothing.
- Updated dependencies [027d356]
- Updated dependencies [6951abc]
  - populate-files@2.1.2

## 0.12.1

### Patch Changes

- c73cef3: A loaded file whose `$id` is the URL of another file loaded, or of the input, throws a `GeneverLoadError`, as two schemas can't identify as the same URI (JSON Schema 2020-12 §9.1.2). It was read as the other file, so its own schema was dropped without a word. A file reached by two URLs, such as through a redirect, is still one type.
- b364f11: An array whose `maxItems` allows no items beyond its `prefixItems` has no rest: `{ "prefixItems": [{ "type": "string" }], "items": { "type": "number" }, "maxItems": 1 }` is `[string?]`, where it was `[string?, ...number[]]`, and `{ "items": { "type": "number" }, "maxItems": 0 }` is `[]`, where it was `number[]`. A `maxItems` below the number of prefix items already left the rest out.
- 838cec1: A key of `propertyNames` (an `enum` or `const`) that a `patternProperties` pattern may match also allows the pattern's values, as the pattern applies to it instead of `additionalProperties`. So of `{ "patternProperties": { "^x": { "type": "string" } }, "propertyNames": { "enum": ["xc"] }, "additionalProperties": { "type": "number" } }`, `{ xc: 'a' }` type-checks, where `xc` was `number & string`. A pattern genever reads as `string` gives way to `propertyNames`' templates and keys, as it already did to an index signature of any key: TypeScript applied it to every key, so of `{ "patternProperties": { "[a-z]{2}": { "type": "number" } }, "propertyNames": { "pattern": "^x" }, "additionalProperties": { "type": "string" } }`, `{ x1: 'a' }` was rejected.
- 871797c: The README's `geneverFile` reference says that `input` may be an OpenAPI document or YAML, that the default `output` replaces `.yaml` and `.yml` as well as `.json`, and that invalid YAML rejects with the `yaml` package's `YAMLError`.
- 0c1af9e: Type-check the README's examples against the package's types.
- 1e90f3a: A relative `$id` at the root of a schema resolves once, against the URI the file was read from (or `baseUri`), as are the references beside it. It was resolved a second time, against its own result, so in `input.json`, `$id: "sub/input.json"` beside `$ref: "b.json"` loaded `sub/sub/b.json` instead of `sub/b.json`.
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

## 0.12.0

### Minor Changes

- 4de8746: - `unevaluatedProperties: false` closes an object like `additionalProperties: false` when the evaluated keys are known from the schema alone. Beside `anyOf`, `oneOf`, `if`, `dependentSchemas` or a schema in `dependencies`, the object stays open.
  - Add the `openObjects` option (`--open-objects`), off by default: an object schema without `additionalProperties` gets an index signature, `[key: string]: unknown`, so every value the schema accepts type-checks.

### Patch Changes

- 4de8746: - An object of only its declared properties (`additionalProperties: false`, or a `const` or `enum` object) keeps an `allOf` or a neighbouring `anyOf` closed, so another member's `additionalProperties: true` no longer allows keys it rejects.
  - A `dependentRequired` (or array `dependencies`) naming a property twice requires it once, instead of writing a duplicate property TypeScript rejects.
  - A `not` narrows a type only by a schema genever types exactly (`type`, `const`, `enum`, `nullable`, annotations). A `not` of an approximated schema, such as `oneOf`, `if` or a `$ref`, leaves the type as it is.
  - A `patternProperties` index signature keyed by any string gives way to the `additionalProperties` one, which TypeScript otherwise applied to every key, rejecting valid values.
  - `patternProperties` and `additionalProperties` that both allow any value under any key give one `[key: string]: unknown` index signature, instead of a duplicate TypeScript rejects.
  - The CLI prints a failure the user caused (an invalid schema, unreadable input, an edited output, a bad `--typed-min-items` or `--fetch-host`, a failed `--ci` check) without a stack trace, and exits with code 1.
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

## 0.11.1

### Patch Changes

- 754dbcc: Bring the WHY file in line with its docs site page, which is now generated from it, and drop its centered header, contents list and horizontal rules.

## 0.11.0

### Minor Changes

- 2b8b987: Pointers, of errors and of `geneverSource` names, are percent-encoded as URI fragments (RFC 6901 §6), so each is also a `$ref` to the same place: the property `a b` is `#/properties/a%20b`, and `{id}` in a path is `%7Bid%7D`. The `$ref` a YAML recursive alias becomes is encoded the same way, so a key with `#` no longer breaks it.
  
  Of several mistakes, the one reported is now the first in a fixed order, the same in every genever implementation: the members of every object (properties, definitions, paths and the rest) are checked in the UTF-16 code unit order of their keys (RFC 8785 §3.2.3), not the order a JavaScript object keeps them in. Generated types keep the input's order, but when two names collide, the suffix (`Address2`) goes to the later one in that order, and referenced files load in it.
  
  A discriminator `mapping` to a component name with `~` or `%` now resolves.

### Patch Changes

- 9c18262: `geneverFile` (and the CLI) gives each URL 30 seconds to load, its redirects and body included, and then fails with a `GeneverLoadError` (`timed out after 30000 ms`), instead of waiting forever on a server that never answers. The bodies of redirects and failed responses are cancelled rather than left unread.
- bab4d70: `GeneverFileOptions` no longer lists `baseUri`, which `geneverFile` always replaced with the input file's own URL.
- 251e140: A definition with only `$id` and `$ref` that the schema itself declares is now a type like any other: `$defs: { B: { $id: 'https://example.com/b', $ref: 'root#/$defs/A' } }` generates `type B = A`, and its `$ref` is checked, so one to a document that isn't loaded fails as unsupported instead of being dropped. Only the aliases `geneverFile` adds itself, when a file's `$id` isn't the URL it was loaded from, are still seen through. So is a referenced file that only holds a `$ref`, which is now a type named after it. Two such definitions referring to each other are now a strict mode error (and `never` outside strict mode), like any other `$ref` back to the same value.
- f530501: `typedMinItems` (and `--typed-min-items`) must be a non-negative integer, and anything else throws a `TypeError` saying so. `NaN` or `-1` used to turn typed `minItems` off without a word.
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

## 0.10.5

### Patch Changes

- 9c82c6d: Rewrite the README (and WHY file, where there is one) to introduce the problem before the package, in plainer prose.
- Updated dependencies [9e82d20]
- Updated dependencies [9c82c6d]
  - entry-script@4.2.2
  - format-file@1.3.2
  - parse-cwd@2.1.2
  - generated-signature@0.3.2
  - populate-files@1.2.4

## 0.10.4

### Patch Changes

- d5cb8bc: Generating from large schemas is about a fifth faster: genever no longer builds a JSON Pointer for every keyword a schema doesn't have while indexing it, nor serializes a type to compare it when it is the only member of a union or intersection. A schema with 200,000 properties went from 1.3 s to 1.0 s.
- Updated dependencies [7537c11]
  - format-file@1.3.1

## 0.10.3

### Patch Changes

- 07a5e4b: An OpenAPI document without `components` can refer to schemas in other files: they're embedded in a new `components.schemas`. They were put in `$defs`, which a document's references don't resolve to, so generating failed as "Only references within the same document are supported".
- c4b4cf7: The README links to genever for Go, which generates Go types from the same schemas with the same strict checks.
- c8d8144: A URL that redirects to a schema already loaded, by another reference or by its `$id`, refers to that schema. It was embedded a second time, which failed as its `$id` "is already declared".
- f864a4f: The package's repository directory is now `apps/genever/ts`, beside the Go implementation and the shared test vectors.
- Updated dependencies [3b36dd0]
- Updated dependencies [fe4dff1]
- Updated dependencies [23eaeee]
  - generated-signature@0.3.1
  - populate-files@1.2.3

## 0.10.2

### Patch Changes

- Updated dependencies [ee0b74b]
  - generated-signature@0.3.0
  - populate-files@1.2.2

## 0.10.1

### Patch Changes

- Updated dependencies [63ab973]
- Updated dependencies [8461cca]
- Updated dependencies [8461cca]
  - format-file@1.3.0
  - generated-signature@0.2.0
  - entry-script@4.2.0
  - parse-cwd@2.1.0
  - populate-files@1.2.1

## 0.10.0

### Minor Changes

- 8985da9: Include the types of `properties` and `patternProperties` in the index signature from a typed `additionalProperties`. `{ a: string } & Record<string, number>` had no values, since `a` would have to be both. It is now `{ a: string } & Record<string, number | string>`, the same as Juniper infers, so undeclared keys read as `number | string`.
- ec67f1a: Export `parseYamlDocument` and `yamlToJson`, the two steps of `parseYaml`, so a tool that needs positions in the text can parse a document once

### Patch Changes

- a87b3aa: Call `fetch` directly rather than through `globalThis`, with no change in behaviour
- fd52c04: A merge key of anything but maps (`<<: 1`) throws a `YAMLError` at its position, as documented, rather than a plain `Error`
- 9c4f7fb: Build the CLI directly with yargs, removing the `haywire` and `haywire-launcher` dependencies. Its commands and options are unchanged.
- Updated dependencies [5932ded]
  - format-file@1.2.1

## 0.9.0

### Minor Changes

- 0b47b54: Add `geneverSource`, which returns the same source as `genever` along with where each type's and property's name is in it and the JSON Pointer of the schema (or `paths`) it comes from, so a tool can link a type or property back to its schema, as a content mapper does for go to definition.

### Patch Changes

- 7185f18: A YAML alias with no anchor before it (`*b` with no `&b`, or one after it) is a `YAMLError` at the alias, with its line and column, rather than a `ReferenceError` from the `yaml` package with no location. So is a merge key that merges a map into itself (`<<: *a` inside the map `&a` names), which `yaml` reported as excessive aliasing.

## 0.8.0

### Minor Changes

- 20f22f6: Export `parseYaml`, which reads a YAML (or JSON) document the way genever reads a `.yaml` file, so a caller with the text in hand gets the same types from `genever` as the CLI.

### Patch Changes

- 8e5bb98: `--fetch-host` with `--no-fetch` now stops the CLI before it writes anything. It printed the error, then generated the file anyway.

## 0.7.1

### Patch Changes

- 1796f85: Docs name `PopulateFilesCheckError` as the error of a failed check.
- 49ca9c1: Correct the README example output, and document the Node version, the errors for missing or invalid input files, YAML parse errors and the CLI exit code.
- 7e4c3b2: `homepage` points at the package's docs site page, which the README links too.
- Updated dependencies [dc1bbaa]
- Updated dependencies [4c6cc67]
- Updated dependencies [d940d01]
- Updated dependencies [067c8d0]
- Updated dependencies [bfbffcf]
- Updated dependencies [7e4c3b2]
- Updated dependencies [7bdadd1]
- Updated dependencies [d8baa7e]
- Updated dependencies [bdde13d]
- Updated dependencies [6f2cb13]
- Updated dependencies [772efd5]
- Updated dependencies [1e84296]
- Updated dependencies [0fe6d69]
  - entry-script@4.1.2
  - haywire@2.0.4
  - parse-cwd@2.0.3
  - format-file@1.1.0
  - haywire-launcher@1.1.1
  - populate-files@1.2.0
  - generated-signature@0.1.3

## 0.7.0

### Minor Changes

- ad35133: Generate types for OpenAPI documents split across files. A path item, parameter, request body, response or header may be a `$ref` to another file (`./paths/pets.yaml`, `./responses.yaml#/NotFound`), and a schema may refer into another OpenAPI document (`./common.yaml#/components/schemas/Error`), whose schemas keep its own OpenAPI version. Only the schemas used from another document become types. An error in another file has a `pointer` that starts with the file's URI.

### Patch Changes

- Updated dependencies [ea484ef]
  - generated-signature@0.1.2

## 0.6.0

### Minor Changes

- b9a82da: Require Node.js 24.22.1 or later. genever fetches remote schemas, and earlier Node.js releases have security flaws in `fetch`.

### Patch Changes

- 3857f4e: An empty `manifest` option is a path like any other, rather than meaning no manifest. Leave it out (or pass `null`, in populate-files) for none.
- Updated dependencies [3857f4e]
- Updated dependencies [2612c29]
  - populate-files@1.1.3
  - haywire@2.0.3

## 0.5.0

### Minor Changes

- cc276b8: `GeneverLoadError` has a `referencedFrom`: the URI of the file or URL with the `$ref` that needed it, which its `pointer` is in. A failure to load something another loaded file references now names that file in its message.

### Patch Changes

- 226d20d: Load the files and URLs referenced by the schemas of an OpenAPI document's operations (parameters, request bodies, responses and headers, in `paths` or `components`), not only by its component schemas. Their `$id`s and `$anchor`s are found too.
- 5ddca83: Resolve relative references in a loaded URL against the URL it redirected to, as RFC 3986 does, rather than the URL that was referenced.

## 0.4.1

### Patch Changes

- 40ad200: Name a schema called `Exclude` `Exclude2`, as is done for `Record`, so it doesn't shadow the global type the OpenAPI operation helpers use. The generated file failed to compile with "Type 'Exclude' is not generic".
- Updated dependencies [c610446]
- Updated dependencies [ba43b54]
- Updated dependencies [16c11b8]
- Updated dependencies [bec61e6]
- Updated dependencies [957ab53]
- Updated dependencies [107dea6]
- Updated dependencies [995c22e]
- Updated dependencies [4cbf98a]
- Updated dependencies [975c05d]
  - entry-script@4.1.1
  - format-file@1.0.3
  - generated-signature@0.1.1
  - haywire@2.0.2
  - haywire-launcher@1.1.0
  - populate-files@1.1.2

## 0.4.0

### Minor Changes

- 9e9a851: A document with operations also gets `OperationInput<Id>` and `OperationResult<Id>`, keyed by `operationId`: what a call to the operation sends (parameters by location, and the JSON body, each only if it has them), and every response it documents as `{ status, body }`, so checking `status` narrows `body`.
- 9ee49db: `--parameter-defaults` (`parameterDefaults: true`) also writes `OperationRequest<Id>`, a server handler's view of an operation: as `OperationInput`, but a parameter whose schema has a `default` is required, as a validator that fills in defaults always sets it.

## 0.3.0

### Minor Changes

- ff23724: Strict mode checks `discriminator`: its property must be required, by the schema or by every `oneOf`/`anyOf` branch, and every `mapping` target must exist.
- 90da64c: `discriminator` is accepted in plain JSON Schema too (Juniper emits it for discriminated unions), and `type: "object"` next to a `oneOf` of objects no longer adds a redundant `Record<string, unknown> &` to the type.
- fae82b7: An OpenAPI document with `paths` also generates `Paths` (by path, then method) and `Operations` (by `operationId`) types, in the shape openapi-typescript generates: each operation's `parameters` by location, `requestBody`, and `responses` by status code with `headers` and `content` by media type. `$ref`s to parameters, request bodies, responses, headers and path items are followed.

### Patch Changes

- Updated dependencies [5ab7f8a]
- Updated dependencies [b40f828]
- Updated dependencies [73bfe20]
  - haywire-launcher@1.0.3
  - haywire@2.0.1
  - populate-files@1.1.1

## 0.2.0

### Minor Changes

- 48176cc: Load URLs from only some hosts: `fetch: ['example.com', '*.example.com']` in `geneverFile`, or `--fetch-host` (repeatable) in the CLI. A host matches on any port unless it names one, and `*.example.com` matches its subdomains. Redirects are only followed to allowed hosts.
- 1353b7a: Add `--manifest` (`manifest`): records the output in a populate-files manifest, with hashes of every file and URL read, genever's version and the options. With `--ci`, an output whose entry still matches is up to date without loading anything, so CI no longer fetches remote schemas, or fails when one changes upstream.
- 0e6854a: Add `--signed` (`signed`) to sign the output file with `generated-signature`, so edits to it are detected, and `--force` (`force`) to overwrite an edited or unsigned output file.

### Patch Changes

- Updated dependencies [c6893ec]
- Updated dependencies [d8aecec]
- Updated dependencies [5018ce7]
- Updated dependencies [d4d116d]
- Updated dependencies [50bf351]
- Updated dependencies [10f37ef]
  - generated-signature@0.1.0
  - populate-files@1.1.0

## 0.1.0

### Minor Changes

- c4dc59b: First release: generate TypeScript types from JSON Schema files and OpenAPI 3.0 and 3.1 documents, in JSON or YAML, from the CLI (`genever <input>`) or the API (`genever`, `geneverFile`). References to other files and URLs are loaded into the same output (`--no-fetch` for files only), with `$id` and `$anchor` resolved as JSON Schema 2020-12 specifies. Supports JSON Schema 2020-12, draft 7 and draft-04, and OpenAPI 3.0 schemas with `openApi30`. Arrays with `minItems` up to 3 type their required items, e.g. `[T, ...T[]]`. Strict mode, on by default, rejects likely mistakes in the schema, such as unknown keywords and contradictions like `minLength` over `maxLength`. Without it, types follow exactly what a validator accepts. `--ci` checks a generated file is up to date.
