# genever-go

Generate Go types from JSON Schema files and OpenAPI documents, with the same strict schema checks as [genever](../ts/).

genever-go is a port of genever's converter. Both are held to the [shared vectors](../test-vectors/), so they accept the same schemas and reject the same mistakes, at the same JSON Pointers.

The types hold every valid value. Unions, tuples, `null` and absent properties each get a Go type that tells them apart, and the `MarshalJSON`/`UnmarshalJSON` methods they need are written into the file, along with the few helpers the types use (`Optional`, `Null`, `Never`). So the generated code has no runtime dependency.

Like genever, it loads what a schema references: files and URLs (with a host allowlist), in JSON or YAML. That includes OpenAPI 3.0 and 3.1 documents, and the files that an OpenAPI document's path items, parameters and responses refer to. It writes through the [Go populate-files](../../populate-files/go/), so the output can be signed and listed in a manifest, compatible with the TypeScript tools.

A schema from a URL can't refer to files, nor have a `file:` `$id`: it fails, so whoever serves it can't have your files written into the types.

## Contents

- [Install](#install)
- [Command line](#command-line)
- [API](#api)
- [Types](#types)
  - [Operations](#operations)
    - [Results](#results)
- [Compared to genever](#compared-to-genever)
- [Development](#development)

## Install

It needs Go 1.24 or later, as does the code it generates. As a tool of your module, at a version recorded in its `go.mod`:

```sh
go get -tool github.com/JacobLey/leyman/apps/genever/go/cmd/genever@latest
go tool genever api/openapi.yaml --package api --signed --write
```

`go install …@latest` doesn't work, since this module's `go.mod` points its workspace dependencies at their copies in this repository. As a library:

```sh
go get github.com/JacobLey/leyman/apps/genever/go@latest
```

Versions are listed in the [changelog](./CHANGELOG.md).

## Command line

```go
//go:generate go tool genever openapi.yaml --signed --write
```

Writes `openapi.go` beside the input, and prints its path when it changed. Flags may come before or after the input:

| Flag                   | Default                         | Description                                                                                                                                       |
| ---------------------- | ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-o`, `--output`       | input path, with `.go`          | Path of the Go file to write, or `-` to print it                                                                                                  |
| `--name`               | `Schema`                        | Name of the root schema type. Not used for an OpenAPI document                                                                                    |
| `--package`            | the line's package              | Package of the Go file. Defaults to that of the file with the `go:generate` line (`$GOPACKAGE`), or else to `schema`                              |
| `--no-strict`          |                                 | Accept likely mistakes in the schema, such as unknown keywords                                                                                    |
| `--open-api-30`        |                                 | Read the schema as an OpenAPI 3.0 schema. An OpenAPI document's own version is used instead                                                       |
| `--parameter-defaults` |                                 | With an OpenAPI document, also write each operation's [`<Id>Request`](#operations): what a handler gets once a validator fills in defaults        |
| `--no-fetch`           |                                 | Load only files the schema references, not URLs                                                                                                   |
| `--fetch-host`         | every host                      | Load only URLs of this host, e.g. `example.com`, `localhost:8080` or `*.example.com`. Repeat for more                                             |
| `--write`              |                                 | Write the output. Without it, nothing is written, and an output that is out of date fails                                                         |
| `--check`, `--ci`      | unless `--write` or `--dry-run` | Write nothing, and fail if the output is out of date. `--check=false` and `--ci=false` are the same as `--write`. Fails together with `--write`   |
| `--dry-run`            |                                 | Print the path of the output if it would change, without writing it or failing, unless `--check` is given                                         |
| `--signed`             |                                 | Sign the output, and refuse to overwrite it if it was edited or is not signed                                                                     |
| `--force`              |                                 | Overwrite the output even if genever didn't write it or, with `--signed` or `--manifest`, if it was edited                                        |
| `--manifest`           |                                 | Record the output, and hashes of its inputs, in this manifest. Without `--write`, an output still matching it is up to date without fetching URLs |
| `--cwd`                | `.`                             | Directory the paths are relative to                                                                                                               |

It only overwrites its own files: an output with other content, such as a `config.go` written by hand beside `config.json`, is left as it is and fails, unless `--force`. The input, and the files it refers to, are never overwritten. With `--output -`, the types are printed instead of written, and the options about the output file (`--write`, `--check`, `--dry-run`, `--force`, `--manifest` and `--signed`) are errors.

It exits with 1 on any error, printed to stderr.

### Checking in CI

Without `--write`, the command writes nothing, and fails when the output is out of date, wherever it runs. So CI can run the same command without the flag.

`go generate` doesn't run its lines in a shell, but it replaces variables in them. So for one line that can do both, give the flag a value from a variable of your own:

```go
//go:generate go tool genever openapi.yaml --signed --write=$GENEVER_WRITE
```

```sh
GENEVER_WRITE=true go generate ./...     # write
GENEVER_WRITE=false go generate ./...    # fail if any output is out of date, e.g. in CI
```

Without the variable, the line fails, as `--write=` is neither true nor false.

## API

```go
import genever "github.com/JacobLey/leyman/apps/genever/go"

source, err := genever.Generate(schema, genever.Options{Name: "Pet", Package: "api"})
```

`Generate(schema, options)` converts one JSON document, and loads nothing. `GenerateSource(schema, options)` returns the same source with where each name is: each type the document names (the root, its definitions and its operations' types) and each field of a property under `properties`, with its byte `Offset` and the JSON `Pointer` it is generated from (e.g. `#/$defs/Note/properties/body`), such as for an editor to go from a name to its schema. `GenerateFile(ctx, input, options)` is the command line as a function: it reads a file, loads what it references, and fails when the output is out of date, or with `Write: true` writes it, returning its path and whether it changed. `GenerateFileSource(ctx, input, options)` returns that source, as `GenerateSource` does, without writing it. `Version()` is the module's version, as `--version` prints it.

Errors match with `errors.Is`: `ErrInvalidSchema`, `ErrStrictMode`, `ErrUnsupported` and `ErrLoad`, each an `*Error` with the JSON Pointer of the problem, and `ErrSyntax` (input that isn't JSON) and `ErrYAML` (a `.yaml` or `.yml` input that isn't YAML JSON can hold), which have no pointer, `ErrPackage` for a `Package` that Go doesn't take as a name, and `ErrOutput` for an `Output` that is one of the schemas read. `GenerateFile` also fails with [populate-files'](../../populate-files/go/) `ErrCheck` and `ErrOwnership`.

A `Pointer`, of an error or a name, is in the same form as the TypeScript genever's ([Errors](../ts/README.md#errors)): a URI fragment, with each key's `~` and `/` escaped as `~0` and `~1` and then percent-encoded ([RFC 6901 §6](https://www.rfc-editor.org/rfc/rfc6901#section-6)), so it is also a `$ref` to the same place, e.g. `#/properties/50%25%20off` for the property `50% off`. Of several mistakes, the one reported is the first found there too: keywords are checked in a fixed order, and the members of every object (properties, definitions, paths and the rest) in the UTF-16 code unit order of their keys ([RFC 8785 §3.2.3](https://www.rfc-editor.org/rfc/rfc8785#section-3.2.3)), not the order they are written in. Generated code lists them in the order a JavaScript object keeps them, as the TypeScript genever does: keys that are array indices (`0` or `12`, not `012`) first, by value, then the rest in the order they are written.

## Types

The root schema is a type named `--name`, and each definition in its `$defs` (or draft 7 `definitions`), or an OpenAPI document's `components.schemas`, is a type named after its key. An OpenAPI document's operations have [types of their own](#operations).

| Schema                                                         | Go                                                                                                                                                       |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `string`, `boolean`, `integer`, `number`                       | `string`, `bool`, `int64`, `float64`                                                                                                                     |
| `null`                                                         | `Null`                                                                                                                                                   |
| string or number `enum`, string `const`                        | a `string`, `int64` (only integers) or `float64` type, with a constant per value                                                                         |
| object with `properties`                                       | a struct; a required property is a field, an optional one a pointer, or `Optional[T]` where a pointer can't tell absent from `null`                      |
| other properties (`additionalProperties`, `patternProperties`) | an `AdditionalProperties` map on the struct. Without any (`additionalProperties: false`, or `{ "not": {} }`), an object with another key fails to decode |
| array                                                          | a slice; a tuple (`prefixItems`) is a struct written as a JSON array                                                                                     |
| `oneOf`/`anyOf`, or several `type`s                            | a struct holding one of its variants                                                                                                                     |
| `true`, `{}`                                                   | `json.RawMessage`                                                                                                                                        |
| `false`                                                        | `Never`                                                                                                                                                  |
| a type that holds itself by value                              | a pointer, so the type is finite                                                                                                                         |

As `additionalProperties` only reads the `properties` and `patternProperties` beside it, an object it closes also closes the struct of an intersection it is in, such as an `allOf` with a member closed by it, or a `$ref` to one: the struct has no field for a key that object doesn't allow. So of `{ "allOf": [{ "properties": { "a": { "type": "string" } }, "additionalProperties": false }, { "properties": { "b": { "type": "number" } } }] }`, `{"b": 1}` fails to decode. A part that requires such a key leaves no value, which strict mode reports. Closed by `unevaluatedProperties`, an object keeps the fields of the members beside it instead, and once they are merged into it, closes a struct it is part of to them.

In a schema whose `$schema` is draft-04, draft-06 or draft-07, or inside one, and in OpenAPI 3.0, a `$ref` replaces the whole schema, so the keywords beside it are ignored, as in the [TypeScript genever](../ts/README.md#how-schemas-become-types). So of `{ "$ref": "#/definitions/Open", "properties": { "a": { "type": "string" } }, "additionalProperties": false }`, an object with other keys decodes. In 2019-09 and 2020-12, they apply too.

`unevaluatedProperties: false` (or `{ "not": {} }`, which JSON Schema defines to behave the same) closes an object as `additionalProperties: false` does when the keys other keywords evaluate are known from the schema alone: those of `properties`, in the schema, its `allOf` members and the schemas its `$ref`s refer to, at any depth, each a field of the struct, and of the schema's own `patternProperties`. So with `{ "allOf": [{ "properties": { "a": { "type": "string" } } }], "unevaluatedProperties": false }`, `{"a": "x"}` decodes and `{"b": 1}` fails. Beside a keyword that evaluates keys only for some values (`anyOf`, `oneOf`, `if`, `dependentSchemas` or a schema in `dependencies`), one that evaluates every key (`additionalProperties` or `unevaluatedProperties` of a member), or a member's `patternProperties`, whose keys the struct has no field for, other keys go to `AdditionalProperties`, as without it. A dependent (`dependentSchemas`, `dependentRequired` or `dependencies`) of an object that `additionalProperties` closes adds no field for a key the object rejects, as `additionalProperties` only reads the `properties` and `patternProperties` beside it. So of `{ "properties": { "a": {} }, "dependentSchemas": { "a": { "properties": { "b": {} } } }, "additionalProperties": false }`, `{"a": 1, "b": 2}` fails to decode. The same goes for a `dependentRequired` (or draft 7 `dependencies` array) beside `unevaluatedProperties: false` (or `{ "not": {} }`) without `allOf` or `$ref`, whose keys it also allows. Beside a `dependentSchemas`, `unevaluatedProperties` leaves the object open, as above.

A value of a `oneOf` or `anyOf` decodes into the variant of its kind. Of several objects, a property each requires with values of its own, such as a `kind`, names the variant. Where nothing does, it is the one the value's shape fits, at any depth: with every required key, no key a closed object doesn't declare, a `null` only where the schema has one, and only an `enum`'s or `const`'s values. Of the variants that fit, it is the one that declares the most of an object's keys, or the first of those. So of `{ "anyOf": [{ "properties": { "a": { "type": "string" } }, "additionalProperties": false }, { "properties": { "b": { "type": "number" } } }] }`, `{"a": 1}` is the second. A value that fits none fails, with a JSON Pointer to what doesn't fit the closest one. A `oneOf` is read as an `anyOf`: a value two variants hold goes to the one picked first.

An `integer` is an `int64`, so a value outside its range (from -2^63 to 2^63 - 1), such as `1e20`, fails to decode, as does one written with a fraction or exponent, such as `1.0` or `1e2`, though JSON Schema counts each as an integer. Such a value is never rounded. So is a type narrowed from an `integer`, such as `{ "$ref": "#/$defs/Id", "minimum": 1 }`, and an `enum` or `const` of only integers in that range.

### Operations

Each operation of an OpenAPI document has these types, named after its `operationId`, or else (or when it has no letter or digit) its method and path (`post /users/{id}` is `PostUsersId`). Operations with an `operationId` are named first, so a derived name never takes theirs:

| Type                                                                        | Holds                                                                                                                                                                                                              |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `<Id>Input`, e.g. `GetUserInput`                                            | What a call sends: `Body`, its `<Id>Body`, and `Path`, `Query`, `Header` and `Cookie`, each a struct of its parameters. A field is left out when the operation has none of it, and is a pointer when it's optional |
| `<Id>Request`, e.g. `GetUserRequest`, only with `--parameter-defaults`      | What a handler gets, once a validator filled in parameters' defaults: the input, with each parameter whose schema has a `default` always set. An alias of `<Id>Input` when none has one                            |
| `<Id>Body`, e.g. `UpdateUserBody`                                           | The JSON request body, when the operation has one                                                                                                                                                                  |
| `<Id>Response<Status>`, e.g. `GetUserResponse200`, `GetUserResponseDefault` | The JSON body of each response that has one                                                                                                                                                                        |
| `<Id>Result`, e.g. `GetUserResult`                                          | What a handler answers with, or a client gets back: a pointer field per response, of which exactly one is set. See [Results](#results)                                                                             |

A JSON body is the content of `application/json`, or of a media type with its suffix, such as `application/problem+json`, with or without parameters. With several, it is any of them.

They are the TypeScript genever's `OperationInput`, `OperationRequest` and `OperationResult`, as Go can't key a type by an `operationId`. Results are named after every other type, so another type never takes a numbered name (`GetUserInput2`) because of one. A path item's parameters apply to each of its operations, and an operation's own parameter replaces one of the same name and location. Other content and response headers have no types, but their schemas are checked like any other.

The types only decide which Go value holds a JSON value. They don't validate: check values against the schema with a validator. So outside a union, `encoding/json` leaves the field of a missing required key, or of a `null` its type can't hold, at its zero value.

A nil slice or map in a field is written as `[]` or `{}`, since a field that may be `null` is a pointer. So is a nil value of a definition that is an array, but not a nil slice inside another slice or a map, which `encoding/json` writes as `null`. A union without a value, and an additional property a field already declares, fail to encode.

Decoding reads an object once for every level it is in, so a value nested thousands of levels deep takes seconds. Limit the size of a body you don't trust before decoding it, such as with `http.MaxBytesReader`, and its depth if a type refers to itself.

#### Results

`<Id>Result` has a field for each response the operation documents, in status order: each range after the codes in it, and `default` last. A field is named after its status's reason phrase, as the [IANA registry](https://www.iana.org/assignments/http-status-codes) gives it ([RFC 9110 §15](https://www.rfc-editor.org/rfc/rfc9110#section-15)'s names, such as `ContentTooLarge`, not those of older RFCs that `net/http`'s `StatusText` keeps). A status without one is `Status<Code>`, a range `Status4XX` and `default` `Default`. Each field is tagged with its status:

```go
type GetUserResult struct {
	OK        *GetUserResponse200   `status:"200"`
	NoContent *struct{}             `status:"204"`
	NotFound  *GetUserResponse404   `status:"404"`
	Status4XX *GetUserResult4XX     `status:"4XX"`
	Default   *GetUserResultDefault `status:"default"`
}

// A range or default could be any of several statuses, so its field holds the one answered with
type GetUserResultDefault struct {
	Status int
	Body   GetUserResponseDefault
}
```

A response without JSON content has no body type, so its field is a `*struct{}`, and a range's or default's struct has only `Status`. A key of `responses` that is no status, such as `600`, `4xx` or an `x-` extension, has no field, as no response can have it.

A server answers with `Response()`, and a client reads what it got with `UnmarshalResponse`, so neither needs reflection:

```go
status, body, ok := api.GetUserResult{NotFound: &problem}.Response() // 404, problem, true

var result api.GetUserResult
ok, err := result.UnmarshalResponse(response.StatusCode, data)
```

`Response` returns the status and body of the one field set, the body `nil` for a response without JSON content. `ok` is false when no field or more than one is set, or the `Status` of a range or default is not one its field documents: outside the range, outside RFC 9110's 100 to 599, or a status another field documents, as OpenAPI picks the most specific of a code, its range and `default`. `UnmarshalResponse` sets the field of that same pick, and only it, decoding the body into it (the data of a response without JSON content isn't read). It returns false, leaving the result as it was, when no field documents the status or the body doesn't decode, with the error of decoding.

## Compared to genever

Go can't express every type TypeScript can, so some types are wider:

- A `pattern`, or a template of strings, is a `string`. Patterns are still checked for strict mode, by a lenient parser, as Go's regexp doesn't read ECMAScript's lookarounds and backreferences. So a pattern of Go's own syntax, which ECMAScript (and genever) rejects, is still accepted: `\A` and `\z`, `\Q...\E`, POSIX classes such as `[[:alpha:]]`, `\pL` without braces, `\x{41}` and `\C`. JSON Schema patterns are ECMA-262 regular expressions, so write schemas in that dialect: a validator in another language reads these differently, or rejects them.
- An enum's constants don't restrict its type, except to tell the variants of a union apart.
- A struct reads each key exactly, as JSON Schema does, but for those `encoding/json` reads alone, which match keys case-insensitively, so `{"A": 1}` fills the field for `"a"`: the parameters of an operation's input, which take keys they don't declare as a request holds more (other headers).
- A JSON string with an escaped lone surrogate, such as `"\ud800"`, fails with `ErrSyntax`, as a Go string can't hold one: `encoding/json` would read it as U+FFFD, merging keys that differ only there. genever reads it, though I-JSON ([RFC 7493 §2.1](https://www.rfc-editor.org/rfc/rfc7493#section-2.1)) forbids it.
- An OpenAPI document has no `Paths` or `Operations` types, only each operation's types (see [Operations](#operations)), and `--typed-min-items` doesn't apply.
- Strict mode reports the first mistake, where genever lists them all, and there is no `--allow-keyword`.
- `OperationResult` is a union of `{ status, body }`, with a member for any key of `responses`. Go has no unions, so `<Id>Result` is a struct with a field per response, of which one is set, and a key that is no status has none (see [Results](#results)).
- Manifests record the generator as `genever-go`, so the Go and TypeScript genever never take each other's output as up to date. They are written unformatted. Runs that share a manifest have to follow one another, as each writes the whole file.

## Development

Run through Nx, like any other project:

```sh
nx run @leyman/genever-go:verify
```

It has no `package.json`. generated-signature and populate-files are Go dependencies: `go.mod` requires their modules, with `replace` directives pointing at the workspace copies, and Nx (through the gonx plugin) infers the dependencies from the imports. The tests read the [vectors](../test-vectors/) by path, an implicit dependency in `project.json`, so `go test ./...` also works directly.
