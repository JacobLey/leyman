# genever-go

## 0.3.2

- An `additionalProperties` no value is valid for closes the object as `additionalProperties: false` does: `{ "not": {} }`, `{ "not": true }`, or a schema whose keywords contradict each other. So of `{ "properties": { "a": { "type": "string" } }, "additionalProperties": { "not": {} } }`, `{"a": "x", "b": 1}` fails to decode and `{"A": "x"}` no longer fills `a`, where both were read, dropping the other key.
- An object without other properties whose `patternProperties` are all of schemas no value is valid for, such as `{ "^x-": false }` beside `additionalProperties: false`, has a closed struct: an object with a key no field has fails to decode, where it was dropped.

## 0.3.1

- A `$ref` to the root of an OpenAPI document (`#`) no longer panics. Read as a schema, the document's members are unknown keywords, as the TypeScript genever reads them: a strict mode error, and otherwise a type like any other.
- A property that holds the type it is in, such as `{ "type": "object", "$ref": "#" }` of the root's `properties`, refers to its own struct, held by pointer where it is required, where `Generate` never returned, declaring the struct within itself.
- An empty tuple, such as `"const": []`, builds: its `UnmarshalJSON` no longer declares the items it doesn't read.
- An object with `dependentRequired`, `dependentSchemas` or `dependencies` and no `properties` keeps the keys its dependents don't name, in `AdditionalProperties`, instead of dropping them on decoding. So `{ "dependentSchemas": { "a": false } }` reads `{ "b": 1 }` and writes it back.
- A struct with additional properties reads each field by its exact key, as JSON Schema and the TypeScript genever do, where `encoding/json` also read a key that differs only in case into the field. So with the property `a`, the key `A` is an additional property, instead of overwriting `a` or failing to decode as its type. A closed object's struct still reads with `encoding/json` alone, which prefers the field of the exact key, as a valid value has no other key.
- A `pattern` or `patternProperties` key that sets flags in a way ECMAScript can't, which JSON Schema patterns are written in, is an invalid regular expression, as in the TypeScript genever: flags for the rest of the pattern, `(?i)a`, the flag `U`, or one flag twice. A modifier group, `(?i:a)`, is still read.
- A `not` narrows a type only by a schema the type is exact for, as in the TypeScript genever. A `not` of a schema it only approximates, such as `oneOf` (read as `anyOf`), a `$ref`, or `pattern` beside a string `const`, leaves the type as it is, where `{ "not": { "oneOf": [{}, {}] } }`, which accepts every value, was `Never`.
- An optional property whose type is an intersection of members that each include null, such as a schema without a `type` beside an `anyOf`, is an `Optional`, so `null` comes back as `null` instead of being dropped as absent.
- A union variant whose Go type reads and writes JSON with methods of its own (`json.RawMessage`, `Null`, `Never`, `Optional`) is a struct holding a value of it, instead of a type defined from it, which has none of those methods. So a variant of null, as of a `$ref` to a definition of any value beside other keywords, no longer reads an object as an empty struct and writes it back as `{}`.
- The README says how an `integer` beyond an `int64` decodes: it fails, and is never rounded.
- The README lists the Go regular expression syntax a `pattern` may still use, which ECMAScript and the TypeScript genever reject, such as `\z`, `\Q...\E` and `[[:alpha:]]`, and says to write patterns in ECMA-262's dialect, as JSON Schema does.
- A struct of an object without other properties (`additionalProperties: false`, or a `const` object) fails to decode an object with a key none of its fields has, instead of dropping the key. So in a union, a value goes on to the variant that holds it, where the first variant holding such a struct took every object: of `"enum": [[{}], [{"B": "b"}]]`, `[{"B": "b"}]` came back as `[{}]`. An object that the variant declaring the most of its keys fails to decode goes to the next variant that may hold its keys, in the order they are written, instead of failing with that variant's error: of `{ "anyOf": [{ "properties": { "a": { "type": "string" } }, "additionalProperties": false }, { "properties": { "b": { "type": "number" } } }] }`, `{"a": 1}` decodes into the second. An operation's input and its locations still take keys they don't declare, such as other headers.
- A property only some members of a union declare, merged into one struct, also takes the values the other members allow as any other key: of `{ "dependentSchemas": { "card": { "properties": { "cvv": { "type": "number" } } } } }`, `{"cvv": "x"}` decodes, as without `card`, `cvv` may be anything. A part of an intersection without other properties (`additionalProperties: false`) closes the struct, though another part allows other keys, so the struct of a closed object with dependents stays closed.
- `unevaluatedProperties: false` closes an object as `additionalProperties: false` does, where the keys other keywords evaluate are known from the schema alone: those of `properties` and `patternProperties`, in the schema, its `allOf` members and the schemas its `$ref`s refer to. So of `{ "properties": { "a": { "type": "string" } }, "unevaluatedProperties": false }`, `{"b": 1}` fails to decode and `{"A": "x"}` no longer fills `a`, where both were read, dropping the other key. Beside `anyOf`, `oneOf`, `if`, `dependentSchemas` or a schema in `dependencies`, which evaluate keys only for some values, other keys go to `AdditionalProperties`, as without it.

## 0.3.0

- Each operation of an OpenAPI document also gets `<Id>Result`, what a handler answers with or a client gets back, as the TypeScript genever's `OperationResult`: a pointer field per documented response, in status order (each range after every code in it, `default` last), named after its status's reason phrase (`OK`, `NotFound`, `Status4XX`, `Default`) and tagged with its status, of which exactly one is set. A range's or default's field holds the status with the body. Its `Response()` method gives the status and body a server answers with, and `UnmarshalResponse(status, data)` reads the response a client got into the field OpenAPI picks for its status. Results are named after every other type, so no existing type's name changes.

## 0.2.1

- Requires populate-files/go v0.2.0. GenerateFile never cleans, so its new UnsafeCleanUnlisted option changes nothing here.
- GenerateFile gives each URL 30 seconds to load, its redirects and body included, and then fails with ErrLoad, instead of waiting forever on a server that never answers.
- A definition with only `$id` and `$ref` that the schema itself declares is a type like any other, and its `$ref` is checked, so one to a document that isn't loaded fails with ErrUnsupported instead of being dropped. Only the aliases GenerateFile adds itself, when a file's `$id` isn't the URL it was loaded from, are still seen through. So a referenced file that only holds a `$ref` is a type named after it, and two such definitions referring to each other are a strict mode error, like any other `$ref` back to the same value.
- An integer `const` or `enum` value too large for an int64, such as `1e20`, is that value, not `Never`. Every float64 that large is an integer.
- `FileOptions.Client` may follow redirects: GenerateFile fetches through a copy of it that doesn't, so a redirect to a host `FetchHosts` doesn't allow fails with ErrLoad instead of being followed. The caller's client is left as it was.
- An `enum` of only numbers, such as `[2, 3]`, is a `float64` type with a constant per value, as an enum of only strings is a `string` type, instead of a union of one variant. One of `true` and `false` is a `bool` type.
- Generated code lists properties, definitions and operations in the order the TypeScript genever does, a JavaScript object's: keys that are array indices (`0` or `12`, not `012`) first, by value, then the rest in the order they are written. So `{"b", "2", "1"}` is `F1`, `F2`, `B`, in both.
- A JSON string with an escaped lone surrogate, such as `"\ud800"`, fails with ErrSyntax, saying where, instead of being read as U+FFFD, which merged two keys that differed only there and dropped one of them. A Go string can't hold a lone surrogate.
- A property whose key a struct tag can't name, such as `-`, `a,b`, `q'r`, the empty key or one with a quote or backtick, is read and written by the struct's `MarshalJSON` and `UnmarshalJSON`, instead of `encoding/json` cutting the tag at the comma, skipping the field, or using the field's name, which lost its value. A backtick no longer makes the output fail to compile.

## 0.2.0

- Pointers, of errors and of `GenerateSource` names, are percent-encoded as URI fragments (RFC 6901 §6), so each is also a `$ref` to the same place: the property `a b` is `#/properties/a%20b`. The `$ref` a YAML recursive alias becomes is encoded the same way, so a key with `#` no longer breaks it.
- Of several mistakes, the one reported is the first in a fixed order, the same as the TypeScript genever's: the members of every object (properties, definitions, paths and the rest) are checked in the UTF-16 code unit order of their keys (RFC 8785 §3.2.3), not the order they are written in. Generated code keeps the input's order, but when two names collide, the suffix (`Address2`) goes to the later one in that order, and referenced files load in it.
- A value a YAML merge key merges but the map's own key replaces is no longer read, so it can't fail.
- A discriminator `mapping` to a component name with `~` or `%` resolves.

## 0.1.0

- First release: Go types from JSON Schema files and OpenAPI documents, held to the same test vectors as the TypeScript genever, and a `genever` command that writes them through populate-files.
