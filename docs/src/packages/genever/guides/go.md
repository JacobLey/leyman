---
description: genever-go generates Go types from the same JSON Schema files and OpenAPI documents, with the same strict checks, held to the same test vectors.
---

# Go

genever-go is genever for Go: it reads the same JSON Schema files and OpenAPI documents, accepts and rejects the same schemas (at the same JSON Pointers), and writes Go types instead of TypeScript ones. Both are held to the same [test vectors](https://github.com/JacobLey/leyman/tree/main/apps/genever/test-vectors), not to each other. Go users don't need Node.

## Install

It needs Go 1.24 or later, as does the code it writes. Add it as a tool of your module, so its version is pinned in `go.mod`:

```sh
go get -tool github.com/JacobLey/leyman/apps/genever/go/cmd/genever@latest
```

Then generate from a `go:generate` line:

```go
//go:generate go tool genever openapi.yaml --signed --write
package api
```

Without `--write`, the command writes nothing, and fails when the output is out of date, which is what CI should run. For one line that does both, use `--write=$GENEVER_WRITE`, as `go generate` replaces variables in its lines, and run it with `GENEVER_WRITE=true` on your machine and `GENEVER_WRITE=false` in CI.

`go install …@latest` doesn't work: the module's `go.mod` points its dependencies at their copies in genever's repository, which `go install` refuses and `go get -tool` ignores.

The command takes genever's flags, apart from the TypeScript-only `--typed-min-items`, `--open-objects` and `--allow-keyword`, plus `--package` for the Go package, which defaults to the one of the file with the `go:generate` line. Like genever, it leaves an output it didn't write as it is and fails, unless `--force`, and `-o -` prints the types. As a library:

```go
import genever "github.com/JacobLey/leyman/apps/genever/go"

source, err := genever.Generate(schema, genever.Options{Name: "Pet", Package: "api"})
```

`GenerateSource` also returns where the name of each type the document names, and of each field, is, with the JSON Pointer it is generated from, as `geneverSource` does.

## Types

Every type holds every value the schema accepts, and can tell apart the values the schema tells apart: an absent property from `null`, one branch of a union from another. The `MarshalJSON` and `UnmarshalJSON` methods that takes are written into the generated file, with the few helper types it uses (`Optional`, `Null`, `Never`), so it has no runtime dependency.

| Schema                                      | Go                                                                                                          |
| ------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `string`, `boolean`, `integer`, `number`    | `string`, `bool`, `int64`, `float64`                                                                        |
| string or number `enum`, string `const`     | a `string`, `int64` (only integers) or `float64` type, with a constant per value                            |
| object with `properties`                    | a struct; an optional property is a pointer, or `Optional[T]` where a pointer can't tell absent from `null` |
| `additionalProperties`, `patternProperties` | an `AdditionalProperties` map on the struct                                                                 |
| array, tuple (`prefixItems`)                | a slice; a struct written as a JSON array                                                                   |
| `oneOf`/`anyOf`, several `type`s            | a struct holding one of its variants                                                                        |
| `true`, `false`                             | `json.RawMessage`, `Never`                                                                                  |

The one value a type doesn't hold is an `integer` an `int64` can't: one outside its range, such as `1e20`, or written with a fraction or exponent, such as `1.0` or `1e2`. It fails to decode, rather than being rounded.

Under `additionalProperties: false`, an object with a key its struct has no field for fails to decode. As `additionalProperties` only reads the `properties` and `patternProperties` beside it, the struct of an intersection with such an object, such as an `allOf` with a member closed by it, or a `$ref` to one, has no field for a key that object doesn't allow: of `{ "allOf": [{ "properties": { "a": {} }, "additionalProperties": false }, { "properties": { "b": {} } }] }`, `{"b": 1}` fails to decode. `unevaluatedProperties: false` (or `{ "not": {} }`) closes a struct the same way when the keys other keywords evaluate are known from the schema alone: those of `properties`, in the schema, its `allOf` members and the schemas its `$ref`s refer to, and of the schema's own `patternProperties`. A dependent (`dependentSchemas`, `dependentRequired` or `dependencies`) of an object that `additionalProperties` closes adds no field for a key the object rejects, as `additionalProperties` only reads the `properties` and `patternProperties` beside it. So of `{ "properties": { "a": {} }, "dependentSchemas": { "a": { "properties": { "b": {} } } }, "additionalProperties": false }`, `{"a": 1, "b": 2}` fails to decode. The same goes for a `dependentRequired` (or draft 7 `dependencies` array) beside `unevaluatedProperties: false` (or `{ "not": {} }`) without `allOf` or `$ref`, whose keys it also allows. Beside a `dependentSchemas`, which evaluates keys only for some values, `unevaluatedProperties` leaves the object open. Of a `oneOf` or `anyOf`, an object decodes into the variant that may hold its keys and declares the most of them, or else into the next of those that decodes it, in the order they are written. A `oneOf` is read as an `anyOf`, so a value two variants hold goes to the one picked first.

Each operation gets `<Id>Input`, what a call sends (its JSON body, `<Id>Body`, of `application/json` or a `+json` media type, and its path, query, header and cookie parameters), `<Id>Response<Status>`, each JSON response body, and `<Id>Result`, what a handler answers with or a client gets back. With `--parameter-defaults`, it also gets `<Id>Request`, what a handler gets once a validator filled in defaults. An operation without an `operationId` is named after its method and path: `post /users/{id}` is `PostUsersIdInput`.

`<Id>Result` is the Go form of genever's `OperationResult`: a pointer field per documented response, of which exactly one is set, named after its status's reason phrase from RFC 9110 and tagged with the status. A range's or `default`'s field holds the status with the body, as it could be any of several:

```go
type GetUserResult struct {
	OK        *GetUserResponse200   `status:"200"`
	NoContent *struct{}             `status:"204"` // no JSON content
	NotFound  *GetUserResponse404   `status:"404"`
	Default   *GetUserResultDefault `status:"default"` // {Status int; Body GetUserResponseDefault}
}
```

A server answers with `result.Response()`, the status and body of the field set, and a client reads a response into the field of its status with `result.UnmarshalResponse(status, data)`, so neither needs reflection. The full rules are in the [README](https://github.com/JacobLey/leyman/tree/main/apps/genever/go#results).

Decoding fails only when a value's shape doesn't fit, such as the wrong JSON kind or no branch of a union. The branch is the one of the value's kind, or the one a property such as `kind` names, or else the one whose required keys, `null`s and literals the value has, at any depth. Like genever, it doesn't validate: `pattern`, bounds, lengths and, outside a union, missing required keys are a validator's job. A value is read again for every level it is nested in, so limit the size and depth of a body you don't trust.

Encoding writes a field's nil slice or map as `[]` or `{}`, as a field that may be `null` is a pointer, and fails on a union without a value.

## Compared to genever

Go can't say everything TypeScript can, so some types are wider: a `pattern` is a `string`, an enum's constants don't restrict its type (except to tell the branches of a union apart), and the few structs `encoding/json` reads alone, such as an operation's parameters, match keys case-insensitively. Without unions, a result is a struct of which one field is set, rather than a union of `{ status, body }`. The full list is in the [README](https://github.com/JacobLey/leyman/tree/main/apps/genever/go#compared-to-genever).

Its output is kept in sync the same way, through the Go implementations of [populate-files](/packages/populate-files/guides/go) and [generated-signature](/packages/generated-signature/guides/go). Manifests record it as `genever-go`, so the two genevers never take each other's output as up to date.

How it compares with go-jsonschema and oapi-codegen, run every night, is on the [Go comparison](/packages/genever/go-comparison) page.

Versions are in its [changelog](https://github.com/JacobLey/leyman/blob/main/apps/genever/go/CHANGELOG.md).
