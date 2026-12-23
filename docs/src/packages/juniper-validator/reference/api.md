---
description: makeValidator, standaloneModule, JuniperValidator, the juniper-validator/standalone entry point and the utility types of juniper-validator.
---

# API

## `makeValidator(schema, options?)`

Compiles a schema into a validator. Compiling is the slow part, so make each validator once and reuse it.

| Parameter | Type                         | Default | Description                                                                                      |
| --------- | ---------------------------- | ------- | ------------------------------------------------------------------------------------------------ |
| `schema`  | `Schema<T> \| JsonSchema<T>` | —       | A Juniper schema, or a rendered JSON Schema object. Juniper schemas are rendered with `$schema`. |
| `options` | `ValidatorOptions`           | `{}`    | [Ajv options](https://ajv.js.org/options.html), except `jsPropertySyntax` and `strict`.          |

**Returns** `JuniperValidator<T>`, typed by the schema.

Validation uses Ajv's JSON Schema 2020-12 validator ([`Ajv2020`](https://ajv.js.org/json-schema.html#draft-2020-12)), which matches Juniper's output.

- **Always strict.** [Strict mode](https://ajv.js.org/strict-mode.html) is always on, and `strict` can't be passed. Keywords added with [`.metadata()`](/packages/juniper/reference/api#metadata-key-value-metadata-record) are registered as annotations. A rendered JSON Schema with an unknown keyword is rejected; register it with Ajv's `keywords` option. Three of Ajv's strict checks are off by default, because they reject valid JSON Schema: `strictTuples` rejects open tuples (`arraySchema().prefixItem(...)`), `allowMatchingProperties: false` rejects a property in `properties` that a `patternProperties` pattern also matches (it must match both), and `strictRequired` rejects a `required` property that `properties` doesn't name. Pass `strictTuples: true`, `allowMatchingProperties: false` or `strictRequired: true` to turn one on. The other checks reject a part of a schema that can never apply, such as the `null` branch of `objectSchema().anyOf([foo, nullSchema()])`, and the error says what to change.
- **`discriminator` is on.** Ajv's `discriminator` option defaults to `true`, for Juniper's [discriminated unions](/packages/juniper/guides/openapi#discriminated-unions). Pass `discriminator: false` to turn it off.
- **`ownProperties` is on.** Ajv's [`ownProperties`](https://ajv.js.org/options.html#ownproperties) option defaults to `true`, so only an object's own properties are checked. Without it, `properties`, `dependentRequired` and `dependentSchemas` also see what every object inherits: `{}` would fail `objectSchema({ properties: { constructor: numberSchema() } })`, since its `constructor` is a function. Pass `ownProperties: false` to turn it off.
- **JSON Pointer paths.** `jsPropertySyntax` can't be passed, so each issue's `instancePath` is a [JSON Pointer](https://datatracker.ietf.org/doc/html/rfc6901), which its [`path`](/packages/juniper-validator/guides/standard-schema#issues) is read from.
- **`__proto__` keys Ajv mishandles throw.** Ajv skips a `__proto__` key in `properties`, `patternProperties` and `dependencies`, so it would never be checked. With `useDefaults`, a property's `default` holding a `__proto__` key is inserted with its prototype set instead of the property ([ajv#2679](https://github.com/ajv-validator/ajv/issues/2679)). `makeValidator` throws for either, in any schema Ajv compiles for the validator: the schema itself, and every schema a `$ref` reaches, wherever it is (Ajv's `schemas` option included). Anywhere else a `__proto__` key is fine: in data such as a `const`, an `enum` or an annotation, in a definition no `$ref` reaches, or in `dependentRequired`, which Ajv validates correctly.
- **Objects are compared by their properties.** `const`, `enum` and `uniqueItems` use a comparison of this package's own, by an object's own properties, whatever they are named. Ajv's throws for a value with a property named `valueOf` or `toString`, which any JSON body may hold ([ajv#2624](https://github.com/ajv-validator/ajv/issues/2624)).
- **Limit untrusted strings.** Checking a `pattern` or `format` on a string of megabytes can take long, or overflow the regular expression engine's stack. A `maxLength` stops it from getting that far, unless `allErrors` is on, which checks every keyword regardless.
- **Schemas must be trusted.** Ajv compiles a schema to code, and one from someone else can hold a `pattern` that takes exponential time. With Ajv's `code.source` or `code.process` option, an `$id` holding `*/` throws, since it would end the comment Ajv writes it into and run as code.
- **`$async` schemas throw.** Ajv validates an [`$async` schema](https://ajv.js.org/guide/async-validation.html) asynchronously, returning a Promise, but a validator answers synchronously: `is()` would take the Promise for `true`. Ajv itself rejects an `$async` subschema, or a `$ref` to one, under a root that isn't `$async`.
- **Options that change the value.** `coerceTypes`, `useDefaults` and `removeAdditional` change the value passed in, and `validate()` returns it. They change an object or array in place, but `coerceTypes` replaces a value that is a string, number, boolean or `null` (`'10'` becomes `10`, and with `coerceTypes: 'array'`, `'a'` becomes `['a']`), so only `validate()` can return it. `is()` and `assert()` can't change the value they were given, so for a value that only matches once replaced, `is()` returns `false` and `assert()` throws, pointing to `validate()`.
- **Startup cost.** Most of the time `makeValidator` takes is Ajv compiling its metaschema, once per validator: 20 validators took about 130 ms with it and 20 ms without. To build many at startup, pass `validateSchema: false` to skip it. It is what rejects a mistake like `.multipleOf(0)`, so keep it on in a test that builds the same schemas.
- **Formats.** `email`, `uuid`, `date-time` and the other formats of [ajv-formats](https://www.npmjs.com/package/ajv-formats) are validated, and so are `iri` and `iri-reference`, which it lacks, against RFC 3987's grammar. `idn-hostname` and `idn-email` are opt-in, from [`juniper-validator/idn`](#idn-hostname-and-idn-email). Add your own with Ajv's `formats` option, where one named like a built-in format replaces it:

```ts
import { stringSchema } from 'juniper';
import { makeValidator } from 'juniper-validator';

const skuValidator = makeValidator(stringSchema().format('sku'), {
    formats: { sku: /^[A-Z]{3}-\d{4}$/v },
});
```

## `idn-hostname` and `idn-email`

Validating these two formats needs about 14 kB (gzipped) of Unicode tables, so they come from their own entry point, `juniper-validator/idn`, and only a validator that passes them loads the tables. Pass its `idnFormats` as Ajv's `formats` option:

```ts
import { stringSchema } from 'juniper';
import { makeValidator } from 'juniper-validator';
import { idnFormats } from 'juniper-validator/idn';

const hostValidator = makeValidator(stringSchema().format('idn-hostname'), {
    formats: idnFormats,
});
```

Without it, `makeValidator` rejects a schema using either format, as strict mode rejects any unknown format, and the error says to pass `idnFormats`. To add formats of your own too, spread it: `{ formats: { ...idnFormats, sku: /^[A-Z]{3}-\d{4}$/v } }`.

- An `idn-hostname` is mapped as browsers map one (UTS #46: `ＥＸＡＭＰＬＥ。com` is `example.com`), then each label must be valid by IDNA2008: its characters, contextual rules, the Bidi rule, hyphens and lengths. Symbols such as `☃` are rejected, though browsers accept them.
- An `idn-email` is RFC 6531's: its local part may be quoted and hold any Unicode, and its domain is an `idn-hostname` with at least two labels, or an IPv4 or IPv6 address literal.
- The Unicode 18.0 tables are built into the package, so which characters a label may hold doesn't depend on the runtime's Unicode version. Only normalizing a hostname to NFC uses the runtime's own Unicode data (Unicode 16 on Node 22), so a hostname with characters newer than that may normalize, and so validate, differently from one runtime to the next.

## `standaloneModule(params)`

Generates the source of a module exporting a `JuniperValidator` for each schema, and its declarations, for runtime to import instead of compiling with Ajv. See [Pre-built validators](/packages/juniper-validator/guides/pre-built-validators).

| Parameter          | Type                                   | Default | Description                                                                                                                                                                                                                                                       |
| ------------------ | -------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `params.schemas`   | `Record<string, Schema \| JsonSchema>` | —       | The schemas, by export name. Each key must be a JavaScript identifier that isn't a reserved word or `__proto__`, and each schema an object.                                                                                                                       |
| `params.typesFrom` | `string`                               | —       | A module specifier, relative to the generated file, of a module exporting each schema under its key. The declarations type each validator by that module's export of the same name, not by the schema passed. Without it, each is `JuniperValidator<unknown>`.    |
| `params.ajv`       | `ValidatorOptions`                     | `{}`    | The same options as `makeValidator`'s. A format that is a function or an object (other than `idnFormats`), a keyword with a `validate` or `compile` function, and `code.source`, `code.esm`, `code.formats`, `code.process`, `code.regExp` and `$comment`, throw. |

**Returns** `{ js: string; dts: string }`, the module's JavaScript and its declarations, to write side by side (`validators.js` and `validators.d.ts`).

Each schema is compiled on an Ajv instance of its own, as `makeValidator` compiles it, so a `$ref` to another key's schema fails and two keys may share an `$id`.

It throws for a key that can't name an export, an option generated code can't honour, a schema that isn't an object, an `$id` holding `*/`, a `__proto__` key in a schema, an `$async` schema, or a schema Ajv rejects (with the same hints as `makeValidator`).

## `juniper-validator/standalone`

The entry point generated modules import. It never loads Ajv's compiler or Juniper. Only generated code should need it, but its exports are covered by semver, since generated modules depend on their names.

| Export              | Description                                                                                                                                                             |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fromStandalone`    | `fromStandalone<T>(validate, jsonSchema)` wraps one of Ajv's standalone validate functions, and the draft 2020-12 JSON Schema it validates, as a `JuniperValidator<T>`. |
| `isDeepEqual`       | Deep equality, for `const`, `enum` and `uniqueItems`, by an object's own properties.                                                                                    |
| `ucs2length`        | Ajv's string length in code points, for `minLength` and `maxLength`.                                                                                                    |
| `formats`           | The formats of ajv-formats, typed `Readonly<Record<string, unknown>>`. Generated code reads those that are functions from it.                                           |
| `JuniperValidator`  | The same type as the main entry point's.                                                                                                                                |
| `StandaloneType<S>` | The type a Juniper schema or typed `JsonSchema` accepts, `unknown` for a plain object, and `never` for `any`. The declarations type each validator with it.             |
| `AjvValidate`       | The type of a validate function `fromStandalone` takes: called with a value, it returns whether it's valid, and sets `errors` when it isn't.                            |
| `AjvDataContext`    | The context `AjvValidate` takes as its second argument, which says where to put a value `coerceTypes` replaces.                                                         |
| `AjvError`          | The type of an error in `AjvValidate`'s `errors`: the `keyword`, `instancePath`, `params` and `message` that issues are made from.                                      |

## `JuniperValidator<T>`

Returned by `makeValidator`, and implements [`StandardSchemaV1<T>`](/packages/juniper-validator/guides/standard-schema) and [`StandardJSONSchemaV1<T>`](/packages/juniper-validator/guides/standard-schema#json-schema).

| Member      | Type                                                        | Description                                                                                                                                                                                            |
| ----------- | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `is`        | `(value: unknown) => value is T`                            | Returns whether the value matches, narrowing it to `T`.                                                                                                                                                |
| `assert`    | `(value: unknown) => asserts value is T`                    | Throws when the value doesn't match, and narrows it to `T` after the call.                                                                                                                             |
| `validate`  | `(value: unknown) => StandardSchemaV1.Result<T>`            | Returns `{ value }` when the value matches, or `{ issues }` when it doesn't.                                                                                                                           |
| `~standard` | `StandardJSONSchemaV1.Props<T> & StandardSchemaV1.Props<T>` | The [Standard Schema](/packages/juniper-validator/guides/standard-schema#the-standard-property) and [Standard JSON Schema](/packages/juniper-validator/guides/standard-schema#json-schema) interfaces. |

`assert` throws an `Error` whose message is `Value does not match schema:` followed by each issue `validate` would return, one per line as `  <path>: <message>` (the path a JSON Pointer such as `/users/0/name`, or `(root)`), with Ajv's [error objects](https://ajv.js.org/api.html#error-objects) as its `cause`. To narrow with it, its type must be written out. See [`assert()`](/packages/juniper-validator/getting-started#assert-throw).

## Utility types

| Type               | Example                           | Description                                                              |
| ------------------ | --------------------------------- | ------------------------------------------------------------------------ |
| `ValidatorType`    | `ValidatorType<typeof validator>` | The type a validator checks for. The same as `SchemaType` of its schema. |
| `AssertionType`    | `AssertionType<typeof validator>` | The type of a validator's `assert`, to annotate it with.                 |
| `ValidatorOptions` | `ValidatorOptions`                | The options `makeValidator` and `standaloneModule` take.                 |

```ts
import { numberSchema } from 'juniper';
import { makeValidator, type AssertionType, type ValidatorType } from 'juniper-validator';

const validator = makeValidator(numberSchema().minimum(0));

type Amount = ValidatorType<typeof validator>;
//   ^?

const assertAmount: AssertionType<typeof validator> = validator.assert;
```
