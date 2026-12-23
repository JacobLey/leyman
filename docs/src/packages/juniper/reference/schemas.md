---
description: Every schema class, its JSON Schema and TypeScript equivalents, and the keywords it supports.
---

# Schemas

| Juniper class    | JSON Schema                           | TypeScript                                 |
| ---------------- | ------------------------------------- | ------------------------------------------ |
| `ArraySchema`    | `type: 'array'`                       | `unknown[]`                                |
| `BooleanSchema`  | `type: 'boolean'`                     | `boolean`                                  |
| `CustomSchema`   | Whatever is provided                  | Whatever is provided                       |
| `ImportedSchema` | A `$ref` to the imported document     | The source's type, or whatever is provided |
| `EnumSchema`     | `enum: []`                            | Union of the provided literals             |
| `MergeSchema`    | None (compositional)                  | `unknown`, then `\|` or `&` as appropriate |
| `NeverSchema`    | `not: {}`                             | `never`                                    |
| `NullSchema`     | `type: 'null'`                        | `null`                                     |
| `NumberSchema`   | `type: 'number'` or `type: 'integer'` | `number`                                   |
| `ObjectSchema`   | `type: 'object'`                      | `{}`                                       |
| `StringSchema`   | `type: 'string'`                      | `string`                                   |
| `TupleSchema`    | `type: 'array'`                       | `[unknown]`                                |

- There is no `any` schema. Use `MergeSchema` for `unknown`. If `any` is truly required, use `CustomSchema`, whose default output is an always-valid empty schema.
- In the tables below, **Constructor parameter** means the keyword can be passed to the constructor as well as set with its method. **Can be unset** means the method accepts `undefined` to remove it. **Changes types** means it narrows the inferred TypeScript type.
- A numeric keyword throws a `RangeError` naming it for a value JSON Schema doesn't allow: `multipleOf` takes a finite number above 0, `minimum`, `maximum` and their exclusive forms a finite number, and the counts (`minLength`, `maxItems`, `maxProperties` and the rest) a non-negative integer. A maximum of `Infinity`, or a minimum of `-Infinity`, sets no limit.

## Generic schema methods

Available on every schema, except where the result would be nonsensical (for example, `EnumSchema` can't be `nullable`). All methods return a new instance.

| Method                                                                                                       | Constructor parameter | Can be unset | Changes types |
| ------------------------------------------------------------------------------------------------------------ | :-------------------: | :----------: | :-----------: |
| [`title`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.1)                 |          ✅           |      ✅      |      ❌       |
| [`description`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.1)           |          ✅           |      ✅      |      ❌       |
| [`default`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.2)               |          ✅           |      ✅      |      ❌       |
| [`deprecated`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.3)            |          ✅           |      ✅      |      ❌       |
| [`example(s)`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.5)            |          ❌           |      ❌      |      ❌       |
| [`readOnly`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.4)              |          ✅           |      ✅      |      ❌       |
| [`writeOnly`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.9.4)             |          ✅           |      ✅      |      ❌       |
| [`allOf`](https://json-schema.org/understanding-json-schema/reference/combining.html#allof)                  |          ❌           |      ❌      |      ✅       |
| [`anyOf`](https://json-schema.org/understanding-json-schema/reference/combining.html#anyof)                  |          ❌           |      ❌      |      ✅       |
| [`oneOf`](https://json-schema.org/understanding-json-schema/reference/combining.html#oneof)                  |          ❌           |      ❌      |      ✅       |
| [`not`](https://json-schema.org/understanding-json-schema/reference/combining.html#not)                      |          ❌           |      ❌      |      ✅       |
| [`if then else`](https://json-schema.org/understanding-json-schema/reference/conditionals.html#if-then-else) |          ❌           |      ❌      |      ✅       |
| [`nullable`](https://swagger.io/docs/specification/data-models/data-types/#null)                             |          ❌           |      ❌      |      ✅       |

`not(schema)` rejects everything `schema` accepts, including `null` when `schema` is nullable. To make a nullable schema non-nullable, pass `nullSchema()`:

```ts
import { nullSchema, stringSchema } from 'juniper';

// string, emitted as { type: 'string' }
const name = stringSchema().nullable().not(nullSchema());
```

By contrast, `.not(stringSchema().nullable())` rejects every string as well as `null`, so nothing passes.

Each `if` doubles the members of the inferred type, as a value either matches its condition or doesn't. For objects, TypeScript checks 8 of them on one schema in about a second, but takes about ten seconds for 12. To choose between many shapes, use `oneOf` with a `discriminator` instead: its union grows by one member per shape.

## `ArraySchema`

Represents `type: 'array'`. TypeScript type: `unknown[]`.

| Method                                                                                                           | Constructor Parameter | Can be Unset | Changes Types | OpenAPI 3.0 |
| ---------------------------------------------------------------------------------------------------------------- | :-------------------: | :----------: | :-----------: | :---------: |
| [`items`](https://json-schema.org/understanding-json-schema/reference/array.html#items)                          |          ✅           |      ❌      |      ✅       |     ✅      |
| [`maxItems`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.1)                |          ✅           |      ✅      |      ❌       |     ✅      |
| [`minItems`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.2)                |          ✅           |      ✅      |      ✅       |     ✅      |
| [`uniqueItems`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.3)             |          ✅           |      ✅      |      ❌       |     ✅      |
| [`contains`](https://json-schema.org/understanding-json-schema/reference/array.html#contains)                    |          ❌           |      ❌      |      ✅       |     ❌      |
| [`maxContains`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.4)             |          ✅           |      ✅      |      ❌       |     ❌      |
| [`minContains`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.5)             |          ✅           |      ✅      |      ❌       |     ❌      |
| [`(prepend)prefixItem`](https://json-schema.org/understanding-json-schema/reference/array.html#tuple-validation) |          ❌           |      ❌      |      ✅       |     ❌      |

`minItems` up to 3 makes those items required in the type, so an empty array is rejected where the schema rejects it:

```ts
import { arraySchema, stringSchema, type SchemaType } from 'juniper';

const tags = arraySchema(stringSchema()).minItems(1);
type Tags = SchemaType<typeof tags>;
//   ^?
```

Prefix items are optional in the type beyond `minItems`, since `prefixItems` alone doesn't require any item to exist:

```ts
import { arraySchema, numberSchema, stringSchema, type SchemaType } from 'juniper';

const open = arraySchema(stringSchema()).prefixItem(numberSchema());
// [number?, ...string[]]
type Open = SchemaType<typeof open>;

const required = open.minItems(1);
// [number, ...string[]]
type Required = SchemaType<typeof required>;
```

`tupleSchema()` sets `minItems` itself, so all of its items are required.

Larger values, or a `number` variable, leave the type as an array. To build a value from an array of unknown length, narrow it first, as a length check alone does not:

```ts
const isNonEmpty = <T>(array: T[]): array is [T, ...T[]] => array.length > 0;
```

## `EnumSchema`

Represents `enum: []`. TypeScript type: union of provided literals.

| Method                                                                                           | Constructor Parameter | Can be Unset | Changes Types | OpenAPI 3.0 |
| ------------------------------------------------------------------------------------------------ | :-------------------: | :----------: | :-----------: | :---------: |
| [`enum(s)`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.1.2) |          ✅           |      ❌      |      ✅       |     ✅      |

## `NumberSchema`

Represents `type: 'number'` (the default) or `type: 'integer'`, set with `type`. TypeScript type: `number` for both.

| Method                                                                                                    | Constructor Parameter | Can be Unset | Changes Types | OpenAPI 3.0 |
| --------------------------------------------------------------------------------------------------------- | :-------------------: | :----------: | :-----------: | :---------: |
| [`type`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.1.1)             |          ✅           |      ✅      |      ❌       |     ✅      |
| [`multipleOf`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.2.1)       |          ✅           |      ❌      |      ❌       |     ✅      |
| [`maximum`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.2.2)          |          ✅           |      ✅      |      ❌       |     ✅      |
| [`exclusiveMaximum`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.2.3) |          ✅           |      ✅      |      ❌       |     ✅      |
| [`minimum`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.2.4)          |          ✅           |      ✅      |      ❌       |     ✅      |
| [`exclusiveMinimum`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.2.5) |          ✅           |      ✅      |      ❌       |     ✅      |

## `ObjectSchema`

Represents `type: 'object'`. TypeScript type: `{}`.

| Method                                                                                                                    | Constructor Parameter | Can be Unset | Changes Types | OpenAPI 3.0 |
| ------------------------------------------------------------------------------------------------------------------------- | :-------------------: | :----------: | :-----------: | :---------: |
| [`properties`](https://json-schema.org/understanding-json-schema/reference/object.html#properties)                        |          ✅           |      ✅      |      ✅       |     ✅      |
| [`maxProperties`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.5.1)                    |          ✅           |      ✅      |      ❌       |     ✅      |
| [`minProperties`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.5.2)                    |          ✅           |      ✅      |      ❌       |     ✅      |
| [`required`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.5.3)                         |          ✅           |      ✅      |      ✅       |     ✅      |
| [`additionalProperties`](https://json-schema.org/understanding-json-schema/reference/object.html#additional-properties)   |          ✅           |      ✅      |      ✅       |     ✅      |
| [`patternProperties`](https://json-schema.org/understanding-json-schema/reference/object.html#pattern-properties)         |          ❌           |      ✅      |      ✅       |     ❌      |
| [`propertyNames`](https://json-schema.org/understanding-json-schema/reference/object.html#propertyNames)                  |          ✅           |      ❌      |      ❌       |     ❌      |
| [`dependentRequired`](https://json-schema.org/understanding-json-schema/reference/conditionals.html#dependentrequired)    |          ❌           |      ❌      |      ✅       |     ✅      |
| [`dependentSchemas`](https://json-schema.org/understanding-json-schema/reference/conditionals.html#dependentschemas)      |          ❌           |      ❌      |      ✅       |     ✅      |
| [`unevaluatedProperties`](https://json-schema.org/understanding-json-schema/reference/object.html#unevaluated-properties) |          ✅           |      ❌      |      ❌       |     ❌      |

**`additionalProperties` beside other keys:** TypeScript applies an index signature to every key, where the schema only applies `additionalProperties` to keys nothing else covers. So the index signature also allows the types of `properties` and `patternProperties`: `{ properties: { a: stringSchema() }, additionalProperties: numberSchema() }` is `{ a?: string; [key: string]: number | string }`. Declared keys keep their own type when read.

**Note on `additionalProperties`:** JSON Schema interprets omitting `additionalProperties` as `additionalProperties: true`. The emitted TypeScript type includes the index signature only when `additionalProperties` is explicitly set to `true`:

```ts
import { objectSchema, type SchemaType } from 'juniper';

const empty = objectSchema();
type EmptyObject = SchemaType<typeof empty>;
//   ^?

const indexed = empty.additionalProperties(true);
type IndexedObject = SchemaType<typeof indexed>;
//   ^?
```

**In OpenAPI 3.0**, which has no `patternProperties`, a set `additionalProperties` also allows the pattern schemas' values, for any key, so nothing the pattern covers is rejected: `additionalProperties: false` becomes the pattern's schema, and a schema becomes an `anyOf` with it. An unset or `true` `additionalProperties` stays as it is.

**Note on `propertyNames`:** Every name must match its schema, including those in `properties`. It doesn't change the type. To type the names too, use `patternProperties`. OpenAPI 3.0 has no `propertyNames`, so it is left out there.

**Note on `patternProperties`:** The key is a regular expression pattern and cannot be interpreted directly as a TypeScript string type. Wrap the key with the `PatternProperties` helper type:

```ts
import { numberSchema, objectSchema, type PatternProperties, type SchemaType } from 'juniper';

const startsOrEndsWith = objectSchema()
    .patternProperties(
        '^abc' as PatternProperties<`abc${string}`>,
        true
    )
    .patternProperties(
        'xyz$' as PatternProperties<`${string}xyz`>,
        numberSchema()
    );

type Output = SchemaType<typeof startsOrEndsWith>;
//   ^?
```

**Discriminated unions:** `oneOf(schemas, { discriminator: 'kind' })` checks that every branch requires `kind` as a single, unique string value, and emits OpenAPI's `discriminator` keyword. See [Discriminated unions](/packages/juniper/guides/openapi#discriminated-unions).

To derive variants of an object schema with `pick`, `omit`, `partial`, `required` and `extend`, see [Deriving object schemas](/packages/juniper/guides/deriving-object-schemas).

## `StringSchema`

Represents `type: 'string'`. TypeScript type: `string`.

| Method                                                                                                                | Constructor Parameter | Can be Unset | Changes Types | OpenAPI 3.0 |
| --------------------------------------------------------------------------------------------------------------------- | :-------------------: | :----------: | :-----------: | :---------: |
| [`format`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.7)                           |          ✅           |      ✅      |      ❌       |     ✅      |
| [`maxLength`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.3.1)                    |          ✅           |      ✅      |      ❌       |     ✅      |
| [`minLength`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.3.1)                    |          ✅           |      ✅      |      ❌       |     ✅      |
| [`pattern`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.3.3)                      |          ✅           |      ❌      |      ❌       |     ✅      |
| `startsWith`                                                                                                          |          ❌           |      ❌      |      ✅       |     ✅      |
| `endsWith`                                                                                                            |          ❌           |      ❌      |      ✅       |     ✅      |
| `contains`                                                                                                            |          ❌           |      ❌      |      ✅       |     ✅      |
| [`contentEncoding`](https://json-schema.org/understanding-json-schema/reference/non_json_data.html#contentencoding)   |          ✅           |      ✅      |      ❌       |     ❌      |
| [`contentMediaType`](https://json-schema.org/understanding-json-schema/reference/non_json_data.html#contentmediatype) |          ✅           |      ✅      |      ❌       |     ❌      |

OpenAPI 3.0 has no `contentEncoding` or `contentMediaType`, so they are left out of its output. Use `format('byte')` (base64) or `format('binary')` instead.

`startsWith`, `endsWith`, and `contains` are wrappers around the `pattern` property with special TypeScript handling to narrow the inferred string type (e.g. `startsWith('abc')` produces `` `abc${string}` ``).

`format` autocompletes the formats defined by JSON Schema and OpenAPI 3.0 (`date-time`, `email`, `uuid`, `uri`, ..., exported as the `KnownFormat` type), and accepts any other string as a custom format.

## `TupleSchema`

Represents `type: 'array'` with strict tuple semantics. TypeScript type: `[unknown]`. A convenience wrapper around `ArraySchema` that prevents editing `items` directly. Every `TupleSchema` is an `ArraySchema`.

Items are added in order with `prefixItem`, or in front with `prependPrefixItem`. The constructor has no option for them, and `minItems`, `maxItems` and `items` are set for you, so the length is fixed:

```ts
import { numberSchema, stringSchema, tupleSchema, type SchemaType } from 'juniper';

const pair = tupleSchema().prefixItem(stringSchema()).prefixItem(numberSchema());
type Pair = SchemaType<typeof pair>;
//   ^?

pair.toJSON();
// { type: 'array', minItems: 2, maxItems: 2, items: false, prefixItems: [{ type: 'string' }, { type: 'number' }] }
```

| Method                                                                                                           | Constructor Parameter | Can be Unset | Changes Types | OpenAPI 3.0 |
| ---------------------------------------------------------------------------------------------------------------- | :-------------------: | :----------: | :-----------: | :---------: |
| [`uniqueItems`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.3)             |          ✅           |      ✅      |      ❌       |     ✅      |
| [`contains`](https://json-schema.org/understanding-json-schema/reference/array.html#contains)                    |          ❌           |      ❌      |      ✅       |     ❌      |
| [`maxContains`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.4)             |          ✅           |      ✅      |      ❌       |     ❌      |
| [`minContains`](https://json-schema.org/draft/2020-12/json-schema-validation.html#rfc.section.6.4.5)             |          ✅           |      ✅      |      ❌       |     ❌      |
| [`(prepend)prefixItem`](https://json-schema.org/understanding-json-schema/reference/array.html#tuple-validation) |          ❌           |      ❌      |      ✅       |     ❌      |

## `BooleanSchema`

Represents `type: 'boolean'`. TypeScript type: `boolean`.

Exposes all [generic schema methods](#generic-schema-methods). Does not expose `not` (use `EnumSchema` to restrict boolean values).

## `NullSchema`

Represents `type: 'null'`. TypeScript type: `null`.

OpenAPI 3.0 has no `null` type, so there it is `{ enum: [null] }`, as a schema with no `type` allows `null`. A nullable reference becomes `anyOf` the reference and that schema, since `nullable` only adds `null` to a `type` in the same schema.

Exposes all [generic schema methods](#generic-schema-methods).

## `NeverSchema`

Represents `not: {}`. TypeScript type: `never`.

Exposes all [generic schema methods](#generic-schema-methods).

## `MergeSchema`

A compositional schema with no inherent type constraint. TypeScript type: `unknown` initially, narrowed to `|` or `&` via `anyOf`/`allOf`. Use this for generic `unknown` types or to combine unrelated schemas.

Exposes all [generic schema methods](#generic-schema-methods).

## `CustomSchema`

Accepts arbitrary JSON Schema content. TypeScript type is provided via the generic parameter.

```ts
import { customSchema } from 'juniper';

const mySchema = customSchema<{ foo: string }>({
    type: 'object',
    properties: { foo: { type: 'string' } },
    required: ['foo'],
});
```

Use `CustomSchema` when integrating with pre-existing JSON Schemas or adopting Juniper incrementally. Its use is discouraged in greenfield code.

The JSON is inserted as it is, wherever the schema is used, so a `$ref` in it is resolved against the document it ends up in: `#` is that document's root, and `#/$defs/User` is one of Juniper's definitions. A document that references itself breaks when nested, so import it with `importedSchema` instead.

Its methods besides `toJSON`, `cast` and `['~standard']` are typed `never`. Calling one anyway (through a cast) throws, rather than returning a schema that has lost the JSON.

## `ImportedSchema`

A schema from another library, or a JSON Schema document, made with [`standardSchema`](/packages/juniper/reference/api#standardschema-source-name-options) or [`importedSchema`](/packages/juniper/reference/api#importedschema-t-document-name). It is always emitted as a `$ref` to its definition. See [Importing schemas](/packages/juniper/guides/importing-schemas).

Like `CustomSchema`, it has no methods besides `toJSON`, `cast` and `['~standard']`.

`ImportedSchema.create({ name, document })` is what both functions are built on. `document(target)` returns the document for `'draft-2020-12'` or `'openapi-3.0'`. It is called for `'draft-2020-12'` when the schema is created, and for `'openapi-3.0'` the first time the schema is serialized with `openApi30: true`, and each document is copied as soon as it is returned. Use it for a source that has documents in both dialects but doesn't implement Standard JSON Schema.

Calling a method it doesn't have anyway (through a cast) throws, as it does for `CustomSchema`.
