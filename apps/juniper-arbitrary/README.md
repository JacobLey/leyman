<div style="text-align:center">

# Juniper Arbitrary

Generate typed test data from Juniper schemas, as fast-check arbitraries for property-based tests.

[![npm package](https://badge.fury.io/js/juniper-arbitrary.svg)](https://www.npmjs.com/package/juniper-arbitrary)
[![License](https://img.shields.io/npm/l/juniper-arbitrary.svg)](https://github.com/JacobLey/leyman/blob/main/apps/juniper-arbitrary/LICENSE)

</div>

A property-based test runs against many generated values instead of a few hand-picked ones, and [fast-check](https://www.npmjs.com/package/fast-check) builds those values from "arbitraries". When the input is already described by a schema, the generated values should be ones that schema accepts, and writing an arbitrary by hand repeats the schema.

`juniper-arbitrary` makes a fast-check arbitrary from a [Juniper](https://www.npmjs.com/package/juniper) schema. `makeArbitrary(schema)` aims a generator at each keyword, then checks every value with a validator, so each value it produces validates against the schema. The arbitrary is typed as the schema's `SchemaType`.

If nothing can match a schema, it throws with the path to the part responsible, where a plain `.filter()` would hang. Values also survive a JSON round trip unchanged, so you won't get `-0`, `undefined` or null-prototype objects.

It is a poor fit for a schema random values rarely satisfy, such as a `pattern` with a backreference (see [Usage](#usage)).

Guides and the full reference are on the [docs site](https://jacobley.github.io/leyman/packages/juniper-arbitrary/).

## Contents

- [Install](#install)
- [Example](#example)
- [Usage](#usage)
- [API](#api)
- [Also See](#also-see)

## Install

```sh
npm i --save-dev juniper-arbitrary fast-check juniper
```

`fast-check` (`^4.11.0 || ^5.0.0`) and `juniper` (`^2.6.0`) are required peer dependencies. Requires Node.js 22.13 or later. `ajv`, `ajv-formats` and `pure-rand` are installed with this package.

## Example

<!-- twoslash
declare function encode(value: { email: string; age?: number }): string;
declare function decode(text: string): { email: string; age?: number };
-->
```ts
import * as fc from 'fast-check';
import { numberSchema, objectSchema, stringSchema } from 'juniper';
import { makeArbitrary } from 'juniper-arbitrary';

const user = objectSchema({
    properties: {
        email: stringSchema().format('email'),
        age: numberSchema().type('integer').minimum(0),
    },
    required: ['email'],
});

await fc.assert(
    fc.property(makeArbitrary(user), value => {
        // value is typed { email: string; age?: number }
        return decode(encode(value)).email === value.email;
    })
);
```

## Usage

Every JSON Schema keyword Juniper emits is covered. How a keyword is handled only affects how quickly values are generated, since every value is checked by the validator either way:

| Keywords                                                                                                                                                                                                                                                                                                                                     | Handling                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`, `enum`, `const`, numeric bounds, `multipleOf`, `minLength`, `maxLength`, `minItems`, `maxItems`, `uniqueItems`, `items`, `prefixItems`, `contains`, `minContains`, `properties`, `required`, `additionalProperties`, `patternProperties`, `propertyNames`, `minProperties`, `maxProperties`, `dependentRequired`, `dependentSchemas` | Generated directly.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `pattern`                                                                                                                                                                                                                                                                                                                                    | Generated from the regular expression. Several combine when their matches can follow one another (`startsWith()`, `contains()`, `endsWith()`). Each is also generated from alone, as is a `format` beside them, and text that `startsWith()` or `endsWith()` fixes is written over the ends of those values. Whichever of these most often satisfies the schema, in a sample from a fixed seed, is drawn the most. Lookaround is removed first, since fast-check can't generate from it. |
| `format`                                                                                                                                                                                                                                                                                                                                     | Generated for every format Juniper knows by name. Any other is a plain string. With `minLength` or `maxLength`, a format or `pattern` value is drawn mostly at the fast-check sizes whose values fit them. A URI, email address, hostname or JSON pointer shorter than a length picked between them is lengthened to it, and `byte` is drawn in whole base64 groups.                                                                                                                     |
| `allOf`, `anyOf`, `$ref`, recursion                                                                                                                                                                                                                                                                                                          | Resolved, then generated directly. `anyOf` reaches every branch. A `$ref` is resolved as JSON Schema 2020-12 does, through `$id`s and `$anchor`s.                                                                                                                                                                                                                                                                                                                                        |
| `oneOf`, `if`/`then`/`else`                                                                                                                                                                                                                                                                                                                  | Each branch is generated, and values matching too many are dropped.                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `not`, `unevaluatedItems`, `unevaluatedProperties`, `maxContains`, `$dynamicRef`                                                                                                                                                                                                                                                             | Values that don't match are dropped.                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

Some shapes are deliberately limited:

- Objects get a few undeclared properties unless `additionalProperties` says otherwise, since a real payload can have them.
- Recursion stops a few levels deep, as each level multiplies the size of a value.
- Numbers mix doubles with integers, since doubles alone are nearly all huge or tiny.
- Strings are mostly printable ASCII, mixed with control characters and any other Unicode character, since Unicode alone almost never gives the punctuation that parsing and escaping trip on.
- A schema with a great many conditionals only reaches its first 64 combinations.

A value is rejected up to 1000 times in a row before generation gives up, which only happens for a schema random values rarely satisfy, such as a backreference in a `pattern`. Use a simpler schema, or a hand-written arbitrary with `.chain()`, for that part.

## API

### `makeArbitrary(schema)`

| Parameter | Type        | Description         |
| --------- | ----------- | ------------------- |
| `schema`  | `Schema<T>` | Any Juniper schema. |

Returns `Arbitrary<T>`. Values are generated from the same seed the same way, so a fast-check failure replays. Its shrinking stays valid.

Throws while building, and while generating when the schema can only be found out by trying. A value is never generated with more than 100,000 items, characters or properties, so building throws when a type the schema allows needs more (`minItems`, `minContains`, `minLength`, `minProperties`): one value that large already takes seconds, and much larger ones run out of memory.

### Errors

Each has `path`, a JSON Pointer to the part of the schema responsible (`#/properties/name`), and extends `JuniperArbitraryError`. When nothing can match, `path` is the deepest part that rules out every value on its own, such as `#/properties/a/items` for a required array of at least one item that can't exist. When different parts each rule out some ways of matching, like every `anyOf` branch failing on its own property, it is the schema that holds them.

| Error                      | Thrown when                                                                                                                                                                                                                                                                          |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `UnsatisfiableSchemaError` | Nothing matches (`neverSchema()`, `minimum` above `maximum`, recursion with no way out), no valid value turned up in time, a `uniqueItems` array's items have too few distinct values, an object is allowed fewer names than `minProperties`, or a value would have to be too large. |
| `UnsupportedSchemaError`   | The schema doesn't compile, such as a `$ref` from `.ref()` to something outside it. Use `.define()` for definitions a schema should carry.                                                                                                                                           |

## Also See

- [`juniper`](https://www.npmjs.com/package/juniper): builds the schemas.
- [`juniper-validator`](https://www.npmjs.com/package/juniper-validator): validates values against them.
- [`fast-check`](https://www.npmjs.com/package/fast-check): runs the properties.
