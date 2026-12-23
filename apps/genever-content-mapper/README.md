<div style="text-align:center">

# genever-content-mapper

A TypeScript 7.1 content mapper that gives an imported OpenAPI document or JSON Schema file genever's types, without a generated file.

</div>

genever normally writes a file of types that you commit and keep in sync with the schema. TypeScript 7.1 adds content mappers, programs the compiler runs to get the types of a file it can't read itself, so the types can come straight from the document instead.

`genever-content-mapper` runs [genever](../genever/) on each document you import, with the same strict checks and options. `import type { Paths } from './api.openapi.yaml'` is typed straight from the document, so nothing is generated, committed or checked for drift, and switching from a generated file doesn't change the types.

A strict mode mistake, or an invalid schema, is reported by `tsc` (and editors) at its line and column in the YAML file. In an editor, go to definition on a type's name leads to its schema's key (`Note:` under `components.schemas`), and on a property (`note.body`) to its key under `properties`. Hover shows the type.

The mapper reads only the text TypeScript sends it, and no other files, network or environment variables. That also means a `$ref` to another file or a URL is an error (see [Limitations](#limitations)), so use genever's CLI for documents split across files.

It requires TypeScript 7.1 (`typescript@7.1.0-beta` or later), whose content mappers are new and may still change before its stable release. The package is private for now, and not on npm yet.

## Contents

- [Example](#example)
- [Usage](#usage)
- [Options](#options)
- [Errors](#errors)
- [Limitations](#limitations)
- [Security](#security)
- [API](#api)
- [Also See](#also-see)

## Example

Register the mapper for the extensions of your documents, in `tsconfig.json` (beside `compilerOptions`, not inside it):

```json
{
    "compilerOptions": { "strict": true, "module": "nodenext" },
    "contentMappers": [
        {
            "package": "genever-content-mapper",
            "extensions": [".openapi.yaml", ".schema.yaml"]
        }
    ]
}
```

Import the types:

<!-- twoslash
// @filename: documents.d.ts
declare module '*/notes.openapi.yaml' {
    export interface Note { readonly id: string; readonly text: string }
    export interface Paths {
        '/notes': { get: { responses: { 200: { content: { 'application/json': Note[] } } } } };
    }
}
declare module '*/user.schema.yaml' {
    export interface Schema { readonly name: string }
}
// @filename: index.ts
-->
```ts
import type { Paths, Note } from './notes.openapi.yaml';
import type { Schema as User } from './user.schema.yaml';
```

And run `tsc` with `--runExternalCode`, which TypeScript requires before it runs any content mapper:

```sh
tsc --runExternalCode -p .
```

Or, to run only the mappers you trust, list it in `trustedContentMappers` in `package.json` and run [trusted-tsc](../trusted-tsc/) instead.

## Usage

The mapper turns each file with one of the registered extensions into genever's types. A document with an `openapi` version is an OpenAPI 3.0 or 3.1 document, with a type per `components.schemas` entry, plus `Paths` and `Operations`. Anything else is a JSON Schema, whose root is the `Schema` type (see the `name` option) and each `$defs` entry a type of its own. See genever's README for how schemas become types.

**Which extensions.** You choose them in `tsconfig.json`. Files are read as YAML 1.2, so a file of JSON works too. Prefer a compound extension (`.openapi.yaml`, `.schema.yaml`): TypeScript gives each file to the mapper with the longest matching extension, so plain `.yaml` stays free for other YAML files, or another mapper. A mapper can't pass a file on once it matches, so with bare `.yaml` registered, every YAML file in the project must be a schema. TypeScript refuses to map an extension ending in one it reads itself, such as `.json` or `.openapi.json`, so a JSON document needs a mapped name like `api.openapi.yaml`. Its contents can stay JSON.

**Type-only imports.** The types exist only for the compiler: nothing at runtime can import the document through the mapper. Use `import type`, which every JavaScript build drops.

## Options

Options go in the `contentMappers` entry's `options`, and apply to every mapped file of the project:

```json
{ "package": "genever-content-mapper", "extensions": [".schema.yaml"], "options": { "name": "Root", "strict": false } }
```

| Option              | Type       | Default    | Description                                                                                                                               |
| ------------------- | ---------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `name`              | `string`   | `'Schema'` | Name of a JSON Schema's root type. Not used for an OpenAPI document.                                                                      |
| `strict`            | `boolean`  | `true`     | Fail on likely mistakes, such as unknown keywords.                                                                                        |
| `allowKeywords`     | `string[]` | none       | Unknown keywords strict mode allows, such as `markdownDescription`.                                                                       |
| `openApi30`         | `boolean`  | `false`    | Read a JSON Schema as an OpenAPI 3.0 schema, which allows `nullable` and `example`. An OpenAPI document's own version is used instead.    |
| `openObjects`       | `boolean`  | `false`    | Give an object schema without `additionalProperties` an index signature, `[key: string]: unknown`, so every value it accepts type-checks. |
| `parameterDefaults` | `boolean`  | `false`    | With an OpenAPI document, also generate `OperationRequest<Id>`, with parameters' defaults filled in.                                      |
| `typedMinItems`     | `number`   | `3`        | Largest `minItems` typed as required items, e.g. `[T, ...T[]]`. `0` turns it off.                                                         |

An unknown or invalid option is an error at that option in `tsconfig.json` (`genever1`).

## Errors

A document with an error has no types (its imports fail too), and the error is reported in the document, as `genever` followed by a code:

| Code         | Error                                                                                                                        |
| ------------ | ---------------------------------------------------------------------------------------------------------------------------- |
| `genever100` | Anything unexpected. The message says what.                                                                                  |
| `genever101` | The file isn't YAML, or uses something JSON can't hold (a duplicate key, a tag beyond YAML's core schema).                   |
| `genever102` | Not a valid schema, e.g. `properties` isn't an object, a `$ref` doesn't resolve, or a value has no JSON equivalent (`.inf`). |
| `genever103` | A [strict mode](../genever/ts/README.md#strict-mode) rule is broken.                                                         |
| `genever104` | genever doesn't support the feature, including a `$ref` to another file or a URL (see below).                                |

Each error covers the entry it is about (its key and value), e.g. `minLenght: 1` for an unknown keyword. Every strict mode error is reported at once. Of the others, only the first is.

## Limitations

- **One file at a time.** TypeScript sends a mapper one file, and never runs it again when another file changes, so a type built from another file would go stale in editors and incremental builds. A `$ref` to another file or a URL is an error (`genever104`): keep each document self-contained, or bundle it first. References within the document (`#/components/schemas/Note`) work as usual.
- **Errors stop type checking.** TypeScript reports a mapper's errors as syntax errors, and doesn't type check a project with syntax errors, so other errors only show up once the document's are fixed.
- **Option errors need a mapped file.** TypeScript only asks the mapper about its options once a mapped file is in the program.
- **Navigation covers schemas' types and properties.** A type defined in the document leads to its schema's key, `Paths` to `paths`, and a property to its key under `properties` (the schema's own when its `allOf` members declare it too, or else the first member's). A key a merge key (`<<: *base`) brings in leads to where the anchor defines it. The root schema's type (`Schema`) and an OpenAPI document's helpers (`Operations`, `OperationInput`...), with their own properties such as an operation's `path` or `query`, lead into the generated types instead.
- **Tools on the TypeScript 6 API don't run mappers**, such as typescript-eslint. To them, an import of a mapped file is unresolved.

## Security

A content mapper is a program TypeScript runs, in the compiler and in editors, whenever a mapped file is in the program. That's why `tsc` needs `--runExternalCode`, and VS Code workspace trust plus its content mapper permission. Pass `--runExternalCode` only where a mapper is used, rather than in a shared config, or use [trusted-tsc](../trusted-tsc/), which passes it only for the mappers a `package.json` trusts.

This mapper is inert: it reads only the text TypeScript sends it, and never another file, the network or the environment. A `$ref` to a file or URL is an error rather than a fetch. It runs in trusted-tsc's sandbox, which allows it to read only its own packages.

## API

The mapper itself needs no code: TypeScript runs the package's `bin.mjs`, named in its `package.json` (`typescript.contentMapper.exec`). These exports are for tools that want the same types or errors without the compiler.

### `mapDocument(text, fileName, options?)`

The types of one document, as the mapper returns them to TypeScript.

| Parameter  | Type            | Default | Description                                                            |
| ---------- | --------------- | ------- | ---------------------------------------------------------------------- |
| `text`     | `string`        | —       | Required. The document's contents, YAML or JSON.                       |
| `fileName` | `string`        | —       | Required. Absolute path of the document, which `$id`s resolve against. |
| `options`  | `MapperOptions` | `{}`    | See [Options](#options).                                               |

**Returns** `MappedDocument`: `{ text, diagnostics, mappings }`. `text` is genever's TypeScript source, or `export {};` if the document has errors. Each diagnostic is `{ messageText, start, length, code }`. Each mapping is TypeScript's span map tuple `[virtualStart, virtualLength, originalStart, originalLength, 2]`, an alias from a type's or property's name in `text` to its schema's key in the document. Offsets are JavaScript string indices.

### `serve(input, output)`

Run the content mapper protocol (JSON-RPC 2.0 with `Content-Length` framing) over a pair of streams. Returns a promise that resolves once `input` ends.

### `diagnosticCodes`, `diagnosticSource`

The [error codes](#errors) by name (`{ unexpected: 100, syntax: 101, invalidSchema: 102, strictMode: 103, unsupported: 104 }`), and the `genever` prefix TypeScript shows before them.

## Also See

- [genever](../genever/): the same types as a generated file, from the CLI or `geneverFile`, for TypeScript before 7.1, or documents that `$ref` other files.
