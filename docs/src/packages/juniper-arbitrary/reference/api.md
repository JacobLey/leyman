---
description: makeArbitrary and the errors of juniper-arbitrary.
---

# API

## `makeArbitrary(schema)`

Creates a fast-check arbitrary of the values a schema accepts.

| Parameter | Type        | Description         |
| --------- | ----------- | ------------------- |
| `schema`  | `Schema<T>` | Any Juniper schema. |

**Returns** `Arbitrary<T>`, typed by the schema. Values are generated from the same seed the same way, so a fast-check failure replays. Its shrinking stays valid.

Throws while building, and while generating when the schema can only be found out by trying.

## Errors

Each has `path`, a JSON Pointer to the part of the schema responsible (`#/properties/name`), and extends `JuniperArbitraryError`. When nothing can match, `path` is the deepest part that rules out every value on its own, such as `#/properties/a/items` for a required array of at least one item that can't exist. When different parts each rule out some ways of matching, like every `anyOf` branch failing on its own property, it is the schema that holds them.

| Error                      | Thrown when                                                                                                                                                                                                                                                                                                                                                                  |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `UnsatisfiableSchemaError` | Nothing matches (`neverSchema()`, `minimum` above `maximum`, recursion with no way out), no valid value turned up in time, a [`uniqueItems`](/packages/juniper-arbitrary/guides/how-values-are-generated#when-generation-gives-up) array's items have too few distinct values, an object is allowed fewer names than `minProperties`, or a value would have to be too large. |
| `UnsupportedSchemaError`   | The schema doesn't compile, such as a `$ref` from `.ref()` to something outside it. Use `.define()` for definitions a schema should carry.                                                                                                                                                                                                                                   |
